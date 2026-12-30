import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { getDynamicBuilder, getLookupFn } from "@polkadot-api/metadata-builders"
import { decAnyMetadata, unifyMetadata } from "@polkadot-api/substrate-bindings"
import * as lib from "opengov"
import { fromHex, toHex } from "polkadot-api/utils"
import { beforeAll, describe, expect, it, vi } from "vitest"
import fixtures from "./fixtures.json"

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
}))

const { NETWORK_IDS, NETWORKS } = await import("../src/chains")
const { blake2Hex, decodeCall } = await import("../src/gov/decode")
const { makeProposal, trackName } = await import("../src/gov/load")
const { existingProposal, openOn, parseCallHex, proposalCalls, recheckProposal } =
  await import("../src/gov/propose")
const { decodeCallData, encodeCallData } = await import("./offline")
const { checkPublicCalls, ENACT_AFTER } = await import("../src/gov/release")
const { hasTrack, PUBLIC_TRACKS, publicTracks, WHITELISTED_CALLER } =
  await import("../src/gov/tracks")

beforeAll(async () => {
  const require = createRequire(import.meta.url)
  await lib.default({ module_or_path: readFileSync(require.resolve("opengov/opengov_bg.wasm")) })
})

const track = (name: string) => PUBLIC_TRACKS.find((t) => t.name === name)!
const ROOT = track("root")
const STAKING_ADMIN = track("staking_admin")

// Calls of Polkadot Asset Hub: a transfer, and the call that referendum 1972 dispatched through
// the whitelist, which is its preimage without the two index bytes of the dispatch.
const TRANSFER = fromHex(fixtures.craftedTransfer)
const PARAMETERS = fromHex(fixtures.polkadotOpen1972).subarray(2)

describe("parseCallHex", () => {
  it("reads hex with or without the prefix, in either case, and wrapped", () => {
    expect(parseCallHex("0x0a02")).toEqual(new Uint8Array([10, 2]))
    expect(parseCallHex("0A02")).toEqual(new Uint8Array([10, 2]))
    expect(parseCallHex("  0x0a\n02 \t")).toEqual(new Uint8Array([10, 2]))
    expect(toHex(parseCallHex(fixtures.craftedTransfer)!)).toBe(fixtures.craftedTransfer)
  })

  it("refuses what is not the hex of whole bytes", () => {
    for (const input of ["", "  ", "0x", "0xa", "0x0g", "0a,02", "0x0x0a", "call"])
      expect(parseCallHex(input), input).toBeNull()
  })
})

/** The tracks of a network's public referenda in the bundled metadata, as IDs and names. */
function bundledTracks(network: (typeof NETWORK_IDS)[number]): [number, string][] {
  const chain = NETWORKS[network].assetHub
  const metadata = unifyMetadata(decAnyMetadata(readFileSync(`.papi/metadata/${chain}.scale`)))
  const constant = metadata.pallets
    .find((pallet) => pallet.name === "Referenda")
    ?.constants.find((c) => c.name === "Tracks")
  expect(constant, chain).toBeDefined()
  const tracks = getDynamicBuilder(getLookupFn(metadata))
    .buildConstant("Referenda", "Tracks")
    .dec(constant!.value) as [number, { name: string }][]
  return tracks.map(([id, { name }]) => [id, trackName(name)])
}

describe("the tracks", () => {
  it("are every track in the bundled metadata of each network, by ID and name", () => {
    for (const network of NETWORK_IDS)
      expect(
        publicTracks(network).map(({ id, name }) => [id, trackName(name)]),
        network,
      ).toEqual(bundledTracks(network))
  })

  it("are each of a network, and all but those of one network are of every network", () => {
    expect(NETWORK_IDS.flatMap((network) => publicTracks(network))).toEqual(
      expect.arrayContaining(PUBLIC_TRACKS),
    )
    expect(PUBLIC_TRACKS.filter((t) => t.only).map((t) => [t.name, t.only])).toEqual([
      ["technical_maintenance", "polkadot"],
      ["prosperity_emergency", "polkadot"],
    ])
    for (const on of PUBLIC_TRACKS) {
      expect(hasTrack("polkadot", on), on.name).toBe(true)
      expect(hasTrack("kusama", on), on.name).toBe(!on.only)
      expect(publicTracks("kusama").includes(on), on.name).toBe(!on.only)
    }
  })

  it("are the tracks that the library builds a referendum for, and no others", () => {
    for (const network of NETWORK_IDS) {
      const built = bundledTracks(network).filter(([, name]) => {
        try {
          lib.referendum_calls({
            proposal: fixtures.craftedTransfer,
            network,
            track: name.replaceAll(" ", ""),
            dispatch: { after: ENACT_AFTER },
            ...(name === "whitelisted caller" && network === "kusama"
              ? { fellowship_on_polkadot: true }
              : {}),
          })
          return true
        } catch {
          return false
        }
      })
      expect(
        built.map(([id]) => id),
        network,
      ).toEqual(publicTracks(network).map((t) => t.id))
      // Each is named to the library as it was here.
      for (const [id, name] of built)
        expect(PUBLIC_TRACKS.find((t) => t.id === id)?.opengov).toBe(name.replaceAll(" ", ""))
    }
  })

  it("are refused by the library on a network that lacks them", () => {
    for (const network of NETWORK_IDS)
      for (const on of PUBLIC_TRACKS.filter((t) => !publicTracks(network).includes(t)))
        expect(
          () =>
            lib.referendum_calls({
              proposal: fixtures.craftedTransfer,
              network,
              track: on.opengov,
              dispatch: { after: ENACT_AFTER },
            }),
          `${network} ${on.name}`,
        ).toThrow("Unsupported track")
  })

  it("are labeled as the chain names them", () => {
    for (const { name, label } of PUBLIC_TRACKS)
      expect(label.toLowerCase(), name).toBe(trackName(name))
  })

  it("have distinct IDs, names, and origins", () => {
    for (const key of ["id", "name", "label", "opengov"] as const)
      expect(new Set(PUBLIC_TRACKS.map((t) => t[key])).size, key).toBe(PUBLIC_TRACKS.length)
    const origins = PUBLIC_TRACKS.map((t) => `${t.origin.type}.${t.origin.value}`)
    expect(new Set(origins).size).toBe(PUBLIC_TRACKS.length)
    expect(PUBLIC_TRACKS.filter((t) => t.whitelisted)).toEqual([WHITELISTED_CALLER])
  })
})

describe("proposalCalls", () => {
  it.each(
    NETWORK_IDS.flatMap((network) => publicTracks(network).map((t) => [network, t] as const)),
  )("builds the referenda of a call on %s, on the track %o", async (network, on) => {
    // The transfer has the same encoding on both Asset Hubs.
    const built = await proposalCalls(lib, network, on, TRANSFER)
    expect(built.proposal.encoded).toBe(fixtures.craftedTransfer)
    expect(built.proposal.hash).toBe(blake2Hex(TRANSFER))
    expect(built.tree.pallet).toBe("Balances")
    const { calls } = built
    if (on.whitelisted) {
      // The public referendum dispatches the call through the whitelist, and the Fellowship
      // whitelists its hash.
      expect(calls.public_preimage_bytes.slice(6)).toBe(fixtures.craftedTransfer.slice(2))
      expect(calls.whitelisted_call_hash).toBe(built.proposal.hash)
      expect(calls.fellowship_referendum?.network).toBe("collectives-polkadot")
    } else {
      // The public referendum dispatches the call itself, and there is nothing else.
      expect(calls.public_preimage_bytes).toBe(fixtures.craftedTransfer)
      expect(calls.public_preimage_hash).toBe(built.proposal.hash)
      expect(calls.fellowship_referendum).toBeNull()
    }
    // The submission names the origin of the track and no other.
    const submit = await decodeCall(
      { id: NETWORKS[network].assetHub },
      fromHex(calls.public_referendum.encoded),
    )
    const args = submit.args as {
      proposal_origin: { type: string; value: { type: string } }
      enactment_moment: { type: string; value: number }
    }
    expect(`${submit.pallet}.${submit.name}`).toBe("Referenda.submit")
    expect(args.proposal_origin.type).toBe(on.origin.type)
    expect(args.proposal_origin.value.type).toBe(on.origin.value)
    expect(args.enactment_moment).toEqual({ type: "After", value: ENACT_AFTER })
  })

  it("builds the referenda of a call that sends to another chain", async () => {
    // The bytes are a view of part of a buffer, of which only the part in view is the call.
    expect(PARAMETERS.byteOffset).toBe(2)
    const built = await proposalCalls(lib, "polkadot", WHITELISTED_CALLER, PARAMETERS)
    expect(built.proposal.encoded).toBe(`0x${fixtures.polkadotOpen1972.slice(6)}`)
    expect(built.calls.public_preimage_bytes).toBe(fixtures.polkadotOpen1972)
    expect(makeProposal({ network: "polkadot", call: built.tree }).title).toBe(
      "`Staking.set_validator_count`, `Dap.set_budget_allocation`, and 2 more on Asset Hub and " +
        "Relay Chain",
    )
  })

  it("refuses bytes that are not a call of Asset Hub", async () => {
    await expect(proposalCalls(lib, "polkadot", ROOT, fromHex("0xffff"))).rejects.toThrow(
      "could not be decoded as a call of Asset Hub",
    )
    await expect(proposalCalls(lib, "kusama", ROOT, fromHex("0xffff"))).rejects.toThrow(
      "could not be decoded as a call of Kusama Asset Hub",
    )
  })

  it("builds a call that sends outside the system, and says what is not shown", async () => {
    // The fixture sends a program to the Relay Chain. Here it goes to a parachain that the
    // portal has no runtime of, so the call that it carries there cannot be decoded.
    const send = await decodeCallData("assetHub", fromHex(fixtures.craftedXcmWithAppendix))
    const args = send.value.value as { dest: { value: { interior: unknown } } }
    args.dest.value.interior = { type: "X1", value: { type: "Parachain", value: 2000 } }
    const bytes = encodeCallData("assetHub", send)
    expect(toHex(bytes)).not.toBe(fixtures.craftedXcmWithAppendix)

    const built = await proposalCalls(lib, "polkadot", ROOT, bytes)
    expect(built.calls.public_preimage_bytes).toBe(toHex(bytes))
    expect(makeProposal({ network: "polkadot", call: built.tree }).undecoded).toEqual([
      "Polkadot parachain 2000",
    ])
  })

  it("refuses bytes after the end of the call, on every track", async () => {
    const padded = new Uint8Array([...TRANSFER, 0])
    for (const on of PUBLIC_TRACKS)
      await expect(proposalCalls(lib, "polkadot", on, padded), on.name).rejects.toThrow(
        "does not encode back to itself",
      )
  })

  // A library that answers every request with the calls for something else.
  const answering = (calls: (asked: lib.ReferendumInput) => lib.ReferendumCalls) =>
    ({ ...lib, referendum_calls: calls }) as typeof lib

  it("refuses referenda that the library built for another call", async () => {
    const other = answering((asked) =>
      lib.referendum_calls({ ...asked, proposal: toHex(PARAMETERS) }),
    )
    await expect(proposalCalls(other, "polkadot", ROOT, TRANSFER)).rejects.toThrow(
      "does not decode as expected",
    )
    await expect(proposalCalls(other, "polkadot", WHITELISTED_CALLER, TRANSFER)).rejects.toThrow(
      "does not whitelist the proposal",
    )
  })

  it("refuses referenda that the library built for another track", async () => {
    const onRoot = answering((asked) => lib.referendum_calls({ ...asked, track: "root" }))
    await expect(proposalCalls(onRoot, "polkadot", STAKING_ADMIN, TRANSFER)).rejects.toThrow(
      "does not decode as expected",
    )
    const treasurer = answering((asked) => lib.referendum_calls({ ...asked, track: "treasurer" }))
    await expect(proposalCalls(treasurer, "polkadot", ROOT, TRANSFER)).rejects.toThrow(
      "does not decode as expected",
    )
    // The Whitelisted Caller track wraps the call, and brings a Fellowship referendum.
    const whitelisted = answering((asked) =>
      lib.referendum_calls({ ...asked, track: "whitelistedcaller" }),
    )
    await expect(proposalCalls(whitelisted, "polkadot", ROOT, TRANSFER)).rejects.toThrow(
      "involve the Fellowship",
    )
    await expect(proposalCalls(onRoot, "polkadot", WHITELISTED_CALLER, TRANSFER)).rejects.toThrow(
      "does not whitelist the proposal",
    )
  })

  it("refuses referenda on a track that the network lacks", async () => {
    for (const on of PUBLIC_TRACKS.filter((t) => !hasTrack("kusama", t))) {
      await expect(proposalCalls(lib, "kusama", on, TRANSFER), on.name).rejects.toThrow(
        "Unsupported track",
      )
      // Nor does a library that builds them on a track that the network has get them through.
      const onAnother = answering((asked) =>
        lib.referendum_calls({ ...asked, track: "stakingadmin" }),
      )
      await expect(proposalCalls(onAnother, "kusama", on, TRANSFER), on.name).rejects.toThrow(
        "does not decode as expected",
      )
    }
  })

  it("refuses referenda that the library built for the other network", async () => {
    const kusama = answering((asked) => lib.referendum_calls({ ...asked, network: "kusama" }))
    await expect(proposalCalls(kusama, "polkadot", ROOT, TRANSFER)).rejects.toThrow(
      "does not decode as expected",
    )
  })
})

describe("recheckProposal", () => {
  it("accepts a proposal that would be built the same now", async () => {
    for (const on of PUBLIC_TRACKS) {
      const built = await proposalCalls(lib, "polkadot", on, PARAMETERS)
      await expect(recheckProposal(lib, built), on.name).resolves.toBeUndefined()
    }
  })

  it("refuses one whose call decodes to something else now", async () => {
    const built = await proposalCalls(lib, "polkadot", ROOT, PARAMETERS)
    // As if the page showed what the bytes meant under an earlier runtime.
    const [first, ...rest] = built.tree.children
    const shown = { ...built.tree, children: [{ ...first, args: { new: 1n } }, ...rest] }
    await expect(recheckProposal(lib, { ...built, tree: shown })).rejects.toThrow(
      "no longer decodes to what this page shows",
    )
    const renamed = { ...built.tree, name: "batch" }
    await expect(recheckProposal(lib, { ...built, tree: renamed })).rejects.toThrow(
      "no longer decodes to what this page shows",
    )
  })

  it("refuses one whose referenda would be built otherwise now", async () => {
    const built = await proposalCalls(lib, "polkadot", ROOT, TRANSFER)
    const other = await proposalCalls(lib, "polkadot", STAKING_ADMIN, TRANSFER)
    await expect(recheckProposal(lib, { ...built, calls: other.calls })).rejects.toThrow(
      "no longer decodes to what this page shows",
    )
  })

  it("refuses one whose referenda no longer pass the checks", async () => {
    const built = await proposalCalls(lib, "polkadot", ROOT, TRANSFER)
    const stale = { ...lib, referendum_calls: () => built.calls } as typeof lib
    const onOther = { ...built, track: STAKING_ADMIN }
    await expect(recheckProposal(stale, onOther)).rejects.toThrow("does not decode as expected")
  })
})

describe("checkPublicCalls on a track without the whitelist", () => {
  const encoded = fixtures.craftedTransfer
  const proposal = { network: "asset-hub-polkadot", encoded, hash: blake2Hex(TRANSFER) }
  const callsFor = (changes: Partial<lib.ReferendumInput> = {}) =>
    lib.referendum_calls({
      proposal: encoded,
      network: "polkadot",
      track: "root",
      dispatch: { after: ENACT_AFTER },
      ...changes,
    })

  it("accepts the referendum that the library builds", async () => {
    await expect(checkPublicCalls(callsFor(), proposal, "polkadot", ROOT)).resolves.toBeUndefined()
  })

  it("refuses another enactment delay, or an enactment at a block", async () => {
    const later = callsFor({ dispatch: { after: ENACT_AFTER + 1 } })
    await expect(checkPublicCalls(later, proposal, "polkadot", ROOT)).rejects.toThrow(
      "does not decode",
    )
    const at = callsFor({ dispatch: { at: ENACT_AFTER } })
    await expect(checkPublicCalls(at, proposal, "polkadot", ROOT)).rejects.toThrow(
      "does not decode",
    )
  })

  it("refuses a noted preimage that is not the one the referendum names", async () => {
    const good = callsFor()
    const swapped = {
      ...good,
      public_preimage: callsFor({ proposal: toHex(PARAMETERS) }).public_preimage,
    }
    await expect(checkPublicCalls(swapped, proposal, "polkadot", ROOT)).rejects.toThrow(
      "does not decode",
    )
  })
})

describe("existingProposal", () => {
  const stage = async (trackId: number, bytes: Uint8Array) => ({
    trackId,
    call: await decodeCall({ id: "assetHub" }, bytes),
  })
  const proposalOf = (parts: object) =>
    ({ network: "polkadot", ...parts }) as Parameters<typeof existingProposal>[1][number]
  const built = (on: typeof ROOT, bytes: Uint8Array, network: "polkadot" | "kusama" = "polkadot") =>
    ({
      network,
      track: on,
      proposal: { network: "", encoded: toHex(bytes), hash: blake2Hex(bytes) },
    }) as const

  it("finds a public referendum with the same call on the same track", async () => {
    const open = proposalOf({ open: await stage(ROOT.id, TRANSFER) })
    expect(existingProposal(built(ROOT, TRANSFER), [open])).toBe(open)
    expect(existingProposal(built(STAKING_ADMIN, TRANSFER), [open])).toBeUndefined()
    expect(existingProposal(built(ROOT, PARAMETERS), [open])).toBeUndefined()
    expect(existingProposal(built(ROOT, TRANSFER, "kusama"), [open])).toBeUndefined()
    // A Fellowship referendum alone carries no call on a public track.
    expect(existingProposal(built(ROOT, TRANSFER), [proposalOf({})])).toBeUndefined()
  })

  it("prefers a whitelisted call's public referendum on the track to one on another", async () => {
    const whitelist = { hash: blake2Hex(TRANSFER), whitelisted: false }
    // Anyone can open a referendum that dispatches the call through the whitelist on a track
    // where it cannot pass.
    const elsewhere = proposalOf({ whitelist, open: { trackId: STAKING_ADMIN.id, index: 7 } })
    const onTrack = proposalOf({ whitelist, open: { trackId: WHITELISTED_CALLER.id, index: 8 } })
    const wanted = built(WHITELISTED_CALLER, TRANSFER)
    expect(existingProposal(wanted, [elsewhere, onTrack])).toBe(onTrack)
    // Alone, the other one still tells of the Fellowship referendum that goes with the hash.
    expect(existingProposal(wanted, [elsewhere])).toBe(elsewhere)
    expect(openOn(elsewhere, WHITELISTED_CALLER)).toBeUndefined()
    expect(openOn(onTrack, WHITELISTED_CALLER)?.index).toBe(8)
    expect(openOn(undefined, WHITELISTED_CALLER)).toBeUndefined()
  })

  it("finds a whitelisted call by its hash, whichever referendum carries it", async () => {
    const hash = blake2Hex(TRANSFER)
    const fellowshipOnly = proposalOf({ whitelist: { hash, whitelisted: false } })
    expect(existingProposal(built(WHITELISTED_CALLER, TRANSFER), [fellowshipOnly])).toBe(
      fellowshipOnly,
    )
    expect(existingProposal(built(WHITELISTED_CALLER, PARAMETERS), [fellowshipOnly])).toBe(
      undefined,
    )
    // The same call on the Root track is another proposal.
    expect(existingProposal(built(ROOT, TRANSFER), [fellowshipOnly])).toBeUndefined()
  })
})
