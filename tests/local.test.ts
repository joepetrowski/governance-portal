import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import * as lib from "opengov"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { ChainId } from "../src/chains"

/** What the mocked chains answer, and what was asked of them. */
const live = vi.hoisted(() => ({
  /** The live version of every chain, or undefined when the chains cannot be reached. */
  version: undefined as { spec_name: string; spec_version: number } | undefined,
  /** The chains whose version was read. */
  versionReads: [] as string[],
  /** What was handed to `submitAndWatch`. */
  submitted: [] as unknown[],
  /** The upgrade that each chain has authorized, if any. */
  authorized: {} as Record<string, { code_hash: string; check_version: boolean }>,
  /** The chains that cannot be reached, so that nothing decodes on them. */
  unreachable: new Set<string>(),
  /** The tracks of the Asset Hub's referenda, as the `Tracks` constant gives them. */
  tracks: [] as [number, { name: string; min_enactment_period: number }][],
}))

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
  decodeCallData: async (chain: ChainId, bytes: Uint8Array) => {
    if (live.unreachable.has(chain)) throw new Error("Not reached")
    return (await import("./offline")).decodeCallData(chain, bytes)
  },
  // What building, planning, and applying read from the live chains, besides decoding.
  assetHubApi: () => ({
    constants: {
      Referenda: { SubmissionDeposit: async () => 10n ** 11n, Tracks: async () => live.tracks },
    },
  }),
  systemApi: (chain: string) => ({
    constants: {
      System: {
        Version: async () => {
          live.versionReads.push(chain)
          if (!live.version) throw new Error("Not reached")
          return live.version
        },
      },
    },
    query: {
      System: { AuthorizedUpgrade: { getValue: async () => live.authorized[chain] } },
    },
    tx: {
      System: {
        apply_authorized_upgrade: ({ code }: { code: Uint8Array }) => ({
          getBareTx: async () => ({ bare: code }),
        }),
      },
    },
  }),
  relayApi: () => ({
    query: {
      Paras: {
        FutureCodeHash: { getValue: async () => undefined },
        FutureCodeUpgrades: { getValue: async () => undefined },
      },
    },
  }),
  getClient: () => ({
    getFinalizedBlock: async () => ({ number: 100 }),
    submitAndWatch: (tx: unknown) => {
      live.submitted.push(tx)
      return { subscribe: () => {} }
    },
  }),
}))

const {
  formatRuntimeHashes,
  HASHES_REQUEST,
  parseRuntimeHashes,
  readRuntimeFile,
  readRuntimeFiles,
} = await import("../src/gov/local")
const { buildUpgrade, planLocal, recheckUpgrade, submissionTerms } =
  await import("../src/gov/release")
const { PUBLIC_TRACKS } = await import("../src/gov/tracks")
const { applyFile, loadChainUpgrades } = await import("../src/gov/apply")
const { blake2Hex } = await import("../src/gov/decode")
const { CHAIN_IDS, CHAINS } = await import("../src/chains")
const { shareQuery, sharedFrom } = await import("../src/ui/wizard")

const LIVE_VERSION = 2_007_002

beforeAll(async () => {
  const require = createRequire(import.meta.url)
  await lib.default({ module_or_path: readFileSync(require.resolve("opengov/opengov_bg.wasm")) })
})

beforeEach(() => {
  live.version = { spec_name: "polkadot", spec_version: LIVE_VERSION }
  live.versionReads = []
  live.submitted = []
  live.authorized = {}
  live.unreachable = new Set()
  // The chain pads a track's name with null bytes to a fixed length.
  live.tracks = [[1, { name: "whitelisted_caller\0\0\0\0\0\0\0", min_enactment_period: 100 }]]
})

const text = (s: string) => [...new TextEncoder().encode(s)]
const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24]
/** An unsigned LEB128 number, as Wasm writes sizes. */
function leb128(n: number): number[] {
  const out: number[] = []
  do {
    const byte = n & 0x7f
    n >>>= 7
    out.push(n === 0 ? byte : byte | 0x80)
  } while (n !== 0)
  return out
}
/** A Wasm custom section. */
const custom = (name: string, contents: number[]) => {
  const payload = [...leb128(name.length), ...text(name), ...contents]
  return [0, ...leb128(payload.length), ...payload]
}

/**
 * A compressed runtime that declares the given name and version: a Wasm module with the version
 * section and enough padding to be as large as a runtime, in a zstd frame of one raw block, after
 * Substrate's prefix. The version is in a section of another name, if one is given.
 */
function runtime(specName: string, specVersion: number, section = "runtime_version"): Uint8Array {
  // `sp_version::RuntimeVersion`, as `#[sp_version::runtime_version]` embeds it.
  const scaleText = (s: string) => [text(s).length << 2, ...text(s)]
  const version = [
    ...scaleText(specName),
    ...scaleText(specName),
    ...u32(1),
    ...u32(specVersion),
    ...u32(0),
    0,
    ...u32(26),
    1,
  ]
  const wasm = [
    ...[0, ...text("asm"), 1, 0, 0, 0],
    ...custom(section, version),
    ...custom("padding", new Array<number>(100 * 1024).fill(0)),
  ]
  // A raw block that is the last: its size, then the type (0) in two bits, then the last bit.
  const block = (wasm.length << 3) | 1
  return Uint8Array.from([
    ...[82, 188, 83, 118, 70, 219, 142, 5],
    ...[0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x88],
    ...[block & 0xff, (block >> 8) & 0xff, (block >> 16) & 0xff],
    ...wasm,
  ])
}

/** A file as the browser gives it. */
const file = (name: string, bytes: Uint8Array) => ({
  name,
  size: bytes.length,
  arrayBuffer: vi.fn(async () => bytes.slice().buffer),
})

const HASH_A = `0x${"ab".repeat(32)}`
const HASH_B = `0x${"cd".repeat(32)}`

describe("readRuntimeFile", () => {
  it("hashes a runtime and finds its chain by the name it declares", () => {
    const bytes = runtime("statemint", 2_007_003)
    expect(readRuntimeFile(lib, "a.wasm", bytes)).toEqual({
      chain: "assetHub",
      codeHash: blake2Hex(bytes),
      specVersion: 2_007_003,
    })
    // Kusama's Asset Hub has a name of its own, whatever the file is called.
    expect(
      readRuntimeFile(lib, "asset-hub-polkadot.wasm", runtime("statemine", 2_007_003)).chain,
    ).toBe("kusamaAssetHub")
    expect(readRuntimeFile(lib, "e.wasm", runtime("encointer-parachain", 1)).chain).toBe(
      "kusamaEncointer",
    )
  })

  it("refuses a runtime of another chain, naming the file", () => {
    expect(() => readRuntimeFile(lib, "glutton.wasm", runtime("glutton", 1))).toThrow(
      "glutton.wasm: It is a runtime of glutton, which is not a chain that this page upgrades.",
    )
    // Control and formatting characters in what the file declares are not shown.
    expect(() => readRuntimeFile(lib, "x‮.wasm", runtime("evil‮mint", 1))).toThrow(
      "x .wasm: It is a runtime of evil mint,",
    )
    // Nor are line breaks, which could pass for a line of their own among the errors.
    expect(() => readRuntimeFile(lib, "a\u2028b\u2029c.wasm", runtime("glutton", 1))).toThrow(
      "a b c.wasm: It is a runtime",
    )
  })

  it("refuses what is not a compressed runtime, in the words of the library", () => {
    expect(() => readRuntimeFile(lib, "a.txt", new Uint8Array(200 * 1024))).toThrow(
      "a.txt: Runtime is not a zstd-compressed Substrate runtime blob",
    )
    // A compressed runtime without a version. The backticks of the message are dropped.
    expect(() => readRuntimeFile(lib, "b.wasm", runtime("statemint", 1, "version"))).toThrow(
      "b.wasm: The runtime has no runtime_version section",
    )
  })
})

describe("readRuntimeFiles", () => {
  it("reads every file, of either network", async () => {
    const relay = runtime("polkadot", 2_007_003)
    const people = runtime("people-kusama", 2_007_003)
    expect(
      await readRuntimeFiles(lib, [file("relay.wasm", relay), file("people.wasm", people)]),
    ).toEqual([
      { chain: "relay", codeHash: blake2Hex(relay), specVersion: 2_007_003 },
      { chain: "kusamaPeople", codeHash: blake2Hex(people), specVersion: 2_007_003 },
    ])
  })

  it("names every file that cannot be read, and does not read one that is too large", async () => {
    const huge = { name: "huge.wasm", size: 11 * 1024 * 1024, arrayBuffer: vi.fn() }
    const reading = readRuntimeFiles(lib, [
      huge,
      file("glutton.wasm", runtime("glutton", 1)),
      file("ok.wasm", runtime("polkadot", 1)),
    ])
    await expect(reading).rejects.toThrow(
      "huge.wasm: It is too large to be a compressed runtime.\nglutton.wasm: It is a runtime of",
    )
    expect(huge.arrayBuffer).not.toHaveBeenCalled()
  })

  it("refuses two runtimes for one chain, the same file twice, and no runtime at all", async () => {
    await expect(
      readRuntimeFiles(lib, [
        file("a.wasm", runtime("statemint", 1)),
        file("b.wasm", runtime("statemint", 2)),
      ]),
    ).rejects.toThrow("There is more than one runtime for Polkadot Asset Hub.")
    const same = runtime("statemint", 1)
    await expect(
      readRuntimeFiles(lib, [file("a.wasm", same), file("copy.wasm", same)]),
    ).rejects.toThrow("There is more than one runtime for Polkadot Asset Hub.")
    await expect(readRuntimeFiles(lib, [])).rejects.toThrow("Choose at least one runtime file.")
  })
})

describe("parseRuntimeHashes", () => {
  it("reads the output of b2sum for release files, with paths and without 0x", () => {
    const output = [
      `${HASH_A.slice(2)}  ./target/asset-hub-polkadot_runtime-v2007003.compact.compressed.wasm`,
      "",
      `${HASH_B.slice(2)} *polkadot_runtime-v2007003.compact.compressed.wasm`,
    ].join("\n")
    expect(parseRuntimeHashes(output)).toEqual([
      { chain: "assetHub", codeHash: HASH_A, specVersion: null },
      { chain: "relay", codeHash: HASH_B, specVersion: null },
    ])
  })

  it("reads the output of b2sum for the files of a local build, named after the crates", () => {
    const wbuild = "target/srtool/production/wbuild/staging-kusama-runtime"
    const output = [
      `${HASH_A.slice(2)}  ${wbuild}/staging_kusama_runtime.compact.compressed.wasm`,
      `${HASH_B.slice(2)}  asset_hub_polkadot_runtime.compact.compressed.wasm`,
    ].join("\n")
    expect(parseRuntimeHashes(output)).toEqual([
      { chain: "kusama", codeHash: HASH_A, specVersion: null },
      { chain: "assetHub", codeHash: HASH_B, specVersion: null },
    ])
  })

  it("reads runtime names with hashes in either order and case", () => {
    const upper = HASH_A.toUpperCase().replace("0X", "0x")
    const pasted = `asset-hub-kusama: ${upper}\r\n| ${HASH_B} | kusama |`
    expect(parseRuntimeHashes(pasted)).toEqual([
      { chain: "kusamaAssetHub", codeHash: HASH_A, specVersion: null },
      { chain: "kusama", codeHash: HASH_B, specVersion: null },
    ])
  })

  it("reads a Markdown table, or lines in a code block, skipping what cannot be a runtime", () => {
    const table = [
      "| Runtime | Hash |",
      "|---------|------|",
      `| \`asset-hub-polkadot\` | \`${HASH_A}\` |`,
      `| **people-polkadot** | ${HASH_B} |`,
    ].join("\n")
    expect(parseRuntimeHashes(table).map((r) => [r.chain, r.codeHash])).toEqual([
      ["assetHub", HASH_A],
      ["people", HASH_B],
    ])
    const block = ["Hashes of the build:", "```", `polkadot ${HASH_A}`, "```", "Done."].join("\n")
    expect(parseRuntimeHashes(block).map((r) => r.chain)).toEqual(["relay"])
    // A table without a runtime is still nothing.
    expect(() => parseRuntimeHashes("| Runtime | Hash |\n|---|---|")).toThrow(
      "Give the hash of at least one runtime.",
    )
  })

  it("refuses, and does not skip, a line that may have been meant as a runtime", () => {
    for (const line of [
      // A mistyped name with a hash, or with a hash that is cut short or shortened for display.
      `asset-hub ${HASH_A}`,
      `assethub ${HASH_A.slice(0, -2)}`,
      "assethub 0xabababab…abababab",
      "assethub ababababababababab",
      // A file that is not a runtime of a chain here.
      "glutton_kusama_runtime.compact.compressed.wasm 0x…",
      // The example of the instructions, copied as it is.
      "polkadot 0x<64 hex digits>",
    ])
      expect(() => parseRuntimeHashes(`kusama ${HASH_B}\n${line}`), line).toThrow(
        "Line 2 should name one runtime",
      )
  })

  it("instructs another tool to write what it reads, naming every runtime", () => {
    for (const chain of CHAIN_IDS) expect(HASHES_REQUEST).toContain(CHAINS[chain].runtime)
    expect(HASHES_REQUEST).toContain("b2sum -l 256")
    // What the instructions ask for, with real hashes in place of the example's.
    const example = HASHES_REQUEST.slice(HASHES_REQUEST.indexOf("```"))
    const answer = example.replace("0x<64 hex digits>", HASH_A).replace("0x<64 hex digits>", HASH_B)
    expect(parseRuntimeHashes(answer).map((r) => [r.chain, r.codeHash])).toEqual([
      ["relay", HASH_A],
      ["assetHub", HASH_B],
    ])
  })

  it("refuses a line that is not one runtime and one hash", () => {
    for (const line of [
      `statemint ${HASH_A}`,
      `polkadot ${HASH_A} ${HASH_B}`,
      `polkadot kusama ${HASH_A}`,
      `polkadot ${HASH_A} extra`,
      `polkadot ${HASH_A.slice(0, -2)}`,
      `polkadot_runtime-v1.compact.wasm ${HASH_A}`,
      `polkadot_runtime.compact.wasm ${HASH_A}`,
      `glutton_kusama_runtime.compact.compressed.wasm ${HASH_A}`,
      `polkadot-runtime ${HASH_A}`,
    ])
      expect(() => parseRuntimeHashes(`kusama ${HASH_B}\n${line}`), line).toThrow(
        "Line 2 should name one runtime",
      )
  })

  it("refuses a chain named twice, a hash given twice, and nothing at all", () => {
    expect(() => parseRuntimeHashes(`polkadot ${HASH_A}\npolkadot ${HASH_B}`)).toThrow(
      "There is more than one runtime for Polkadot Relay Chain.",
    )
    expect(() => parseRuntimeHashes(`polkadot ${HASH_A}\nkusama ${HASH_A}`)).toThrow(
      "Polkadot Relay Chain and Kusama Relay Chain are given the same runtime, which cannot be.",
    )
    expect(() =>
      parseRuntimeHashes(`polkadot ${HASH_A}\nkusama ${HASH_A}\npeople-polkadot ${HASH_A}`),
    ).toThrow(
      "Polkadot Relay Chain, Kusama Relay Chain, and Polkadot People are given the same runtime",
    )
    expect(() => parseRuntimeHashes(" \n\n")).toThrow("Give the hash of at least one runtime.")
  })

  it("reads what formatRuntimeHashes writes", () => {
    const runtimes = [
      { chain: "collectives", codeHash: HASH_A, specVersion: null },
      { chain: "kusamaCoretime", codeHash: HASH_B, specVersion: null },
    ] as const
    expect(formatRuntimeHashes([...runtimes])).toBe(
      `collectives-polkadot ${HASH_A}\ncoretime-kusama ${HASH_B}`,
    )
    expect(parseRuntimeHashes(formatRuntimeHashes([...runtimes]))).toEqual(runtimes)
  })
})

describe("planLocal", () => {
  it("offers each given runtime with its version, and reads only those chains", async () => {
    const plans = await planLocal([
      { chain: "people", codeHash: HASH_A, specVersion: 2_007_003 },
      { chain: "kusama", codeHash: HASH_B, specVersion: null },
    ])
    expect(plans.filter((p) => p.offer !== null)).toEqual([
      {
        chain: "people",
        offer: {
          from: "local",
          runtime: { chain: "people", codeHash: HASH_A, specVersion: 2_007_003 },
        },
        newVersion: 2_007_003,
        currentVersion: LIVE_VERSION,
      },
      {
        chain: "kusama",
        offer: { from: "local", runtime: { chain: "kusama", codeHash: HASH_B, specVersion: null } },
        newVersion: null,
        currentVersion: LIVE_VERSION,
      },
    ])
    expect(live.versionReads.sort()).toEqual(["kusama", "people"])
    for (const plan of plans.filter((p) => p.offer === null))
      expect([plan.newVersion, plan.currentVersion]).toEqual([null, null])
  })
})

/** A plan for a runtime given by its hash, or with a version when one is given. */
const localPlan = (
  chain: "relay" | "assetHub" | "people" | "kusama",
  codeHash: string,
  versions: { newVersion: number; currentVersion: number | null } | null = null,
) => ({
  chain,
  offer: {
    from: "local" as const,
    runtime: { chain, codeHash, specVersion: versions?.newVersion ?? null },
  },
  newVersion: versions?.newVersion ?? null,
  currentVersion: versions?.currentVersion ?? null,
})

describe("buildUpgrade from local runtimes", () => {
  const noDownloads = vi.fn(async (): Promise<Uint8Array> => {
    throw new Error("Local runtimes are not downloaded")
  })

  it("authorizes exactly the given hashes, in the order of the chains", async () => {
    const built = await buildUpgrade(
      lib,
      { kind: "hashes" },
      "polkadot",
      [localPlan("people", HASH_B), localPlan("relay", HASH_A)],
      noDownloads,
    )
    expect(noDownloads).not.toHaveBeenCalled()
    expect(built.tag).toBeNull()
    expect(built.source).toBe("hashes")
    expect(built.runtimes).toEqual([
      { chain: "relay", codeHash: HASH_A },
      { chain: "people", codeHash: HASH_B },
    ])
    const expected = lib.build_upgrade({
      relay: "polkadot",
      runtimes: [
        { network: "polkadot", code_hash: HASH_A },
        { network: "people-polkadot", code_hash: HASH_B },
      ],
    })
    expect(built.proposal).toEqual(expected)
    expect(built.calls.whitelisted_call_hash).toBe(expected.hash)
  })

  it("says when the call is dispatched, which the track can make later than asked", async () => {
    const build = () =>
      buildUpgrade(lib, { kind: "hashes" }, "polkadot", [localPlan("relay", HASH_A)], noDownloads)
    const built = await build()
    expect(built.enactsAfter).toBe(100)
    expect(built.submissionDeposit).toBe(10n ** 11n)
    // A track that allows less than the referendum asks for leaves what it asks for.
    live.tracks = [[1, { name: "whitelisted_caller", min_enactment_period: 5 }]]
    expect((await build()).enactsAfter).toBe(10)
  })

  it("reads the terms of the track that is asked for", async () => {
    const stakingAdmin = PUBLIC_TRACKS.find((track) => track.name === "staking_admin")!
    live.tracks.push([10, { name: "staking_admin", min_enactment_period: 300 }])
    expect(await submissionTerms("kusama", stakingAdmin)).toEqual({
      submissionDeposit: 10n ** 11n,
      enactsAfter: 300,
    })
    live.tracks = [[1, { name: "staking_admin", min_enactment_period: 300 }]]
    await expect(submissionTerms("kusama", stakingAdmin)).rejects.toThrow(
      /Kusama Asset Hub does not have the Staking Admin track under ID 10/,
    )
    // A track that only Polkadot has is refused on Kusama, whose runtime has no track 16.
    const maintenance = PUBLIC_TRACKS.find((track) => track.name === "technical_maintenance")!
    live.tracks = [[10, { name: "staking_admin", min_enactment_period: 300 }]]
    await expect(submissionTerms("kusama", maintenance)).rejects.toThrow(
      /Kusama Asset Hub does not have the Technical Maintenance track under ID 16/,
    )
  })

  it("refuses when the live runtime does not have the track as the portal knows it", async () => {
    const build = () =>
      buildUpgrade(lib, { kind: "hashes" }, "polkadot", [localPlan("relay", HASH_A)], noDownloads)
    live.tracks = [[1, { name: "staking_admin", min_enactment_period: 100 }]]
    await expect(build()).rejects.toThrow(/does not have the Whitelisted Caller track under ID 1/)
    live.tracks = [[2, { name: "whitelisted_caller", min_enactment_period: 100 }]]
    await expect(build()).rejects.toThrow(/does not have the Whitelisted Caller track under ID 1/)
  })

  it("builds from files, end to end", async () => {
    const relay = runtime("polkadot", LIVE_VERSION + 1)
    const people = runtime("people-polkadot", LIVE_VERSION + 1)
    const runtimes = await readRuntimeFiles(lib, [file("p.wasm", people), file("r.wasm", relay)])
    const plans = (await planLocal(runtimes)).filter((p) => p.offer !== null)
    const built = await buildUpgrade(lib, { kind: "files" }, "polkadot", plans, noDownloads)
    expect(built.source).toBe("files")
    expect(built.runtimes).toEqual([
      { chain: "relay", codeHash: blake2Hex(relay) },
      { chain: "people", codeHash: blake2Hex(people) },
    ])
  })

  it("builds the same call again from the hashes in the link that it gives", async () => {
    const relay = runtime("polkadot", LIVE_VERSION + 1)
    const kusama = runtime("kusama", LIVE_VERSION + 1)
    const people = runtime("people-polkadot", LIVE_VERSION + 1)
    const runtimes = await readRuntimeFiles(lib, [
      file("k.wasm", kusama),
      file("p.wasm", people),
      file("r.wasm", relay),
    ])
    const plans = (await planLocal(runtimes)).filter((p) => p.offer !== null)
    const polkadot = plans.filter((p) => p.chain !== "kusama")
    const built = await buildUpgrade(lib, { kind: "files" }, "polkadot", polkadot, noDownloads)

    const shared = sharedFrom(shareQuery(built))
    if (shared?.kind !== "hashes") throw new Error(`Not a link with hashes: ${shareQuery(built)}`)
    expect(shared.network).toBe("polkadot")
    const fromLink = (await planLocal(parseRuntimeHashes(shared.text))).filter(
      (p) => p.offer !== null,
    )
    // The link names the runtimes of its network only, and not their versions.
    expect(fromLink.map((p) => [p.chain, p.newVersion])).toEqual([
      ["relay", null],
      ["people", null],
    ])
    const again = await buildUpgrade(lib, { kind: "hashes" }, "polkadot", fromLink, noDownloads)
    expect(again.proposal.hash).toBe(built.proposal.hash)
    expect(again.calls).toEqual(built.calls)
  })

  it("refuses a runtime that the chain would refuse for its version", async () => {
    const same = localPlan("relay", HASH_A, {
      newVersion: LIVE_VERSION,
      currentVersion: LIVE_VERSION,
    })
    await expect(
      buildUpgrade(lib, { kind: "files" }, "polkadot", [same], noDownloads),
    ).rejects.toThrow(
      `The runtime given for Relay Chain has version ${LIVE_VERSION}, which is not higher than ` +
        `the chain's ${LIVE_VERSION}. The chain would refuse it.`,
    )
    // When the live version is not known, nothing is refused for it.
    const unknown = localPlan("relay", HASH_A, { newVersion: 1, currentVersion: null })
    await expect(
      buildUpgrade(lib, { kind: "files" }, "polkadot", [unknown], noDownloads),
    ).resolves.toBeDefined()
  })

  it("refuses a runtime that does not come from where the page says", async () => {
    const withVersion = localPlan("relay", HASH_A, { newVersion: 1, currentVersion: null })
    const asset = { name: "polkadot.wasm", size: 1, digest: null }
    const release = { tag: "v2.7.1", url: "", publishedAt: "", assets: [asset] }
    for (const [source, plan] of [
      [{ kind: "release", release }, localPlan("relay", HASH_A)],
      [{ kind: "files" }, localPlan("relay", HASH_A)],
      [{ kind: "hashes" }, withVersion],
    ] as const)
      await expect(
        buildUpgrade(lib, source, "polkadot", [plan], noDownloads),
        source.kind,
      ).rejects.toThrow("does not come from where the runtimes are said to come from")
  })

  it("refuses a runtime of the other network, or one that is not usable", async () => {
    await expect(
      buildUpgrade(lib, { kind: "hashes" }, "polkadot", [localPlan("kusama", HASH_A)], noDownloads),
    ).rejects.toThrow("Not every selected chain belongs to Polkadot.")
    await expect(
      buildUpgrade(
        lib,
        { kind: "hashes" },
        "polkadot",
        [localPlan("relay", "0x1234")],
        noDownloads,
      ),
    ).rejects.toThrow("The runtime given for Relay Chain is not usable.")
    const mismatched = { ...localPlan("relay", HASH_A), chain: "assetHub" as const }
    await expect(
      buildUpgrade(lib, { kind: "hashes" }, "polkadot", [mismatched], noDownloads),
    ).rejects.toThrow("The runtime given for Asset Hub is not usable.")
  })

  it("refuses a runtime of a release without the release", async () => {
    const asset = { name: "polkadot.wasm", size: 1, digest: null }
    const fromRelease = {
      chain: "relay" as const,
      offer: { from: "release" as const, file: "polkadot.wasm", asset },
      newVersion: 1,
      currentVersion: null,
    }
    await expect(
      buildUpgrade(lib, { kind: "hashes" }, "polkadot", [fromRelease], noDownloads),
    ).rejects.toThrow("A runtime of a release was offered without the release.")
    expect(noDownloads).not.toHaveBeenCalled()
  })
})

describe("recheckUpgrade", () => {
  const noDownloads = async (): Promise<Uint8Array> => {
    throw new Error("Local runtimes are not downloaded")
  }
  const build = (hash: string) =>
    buildUpgrade(lib, { kind: "hashes" }, "polkadot", [localPlan("relay", hash)], noDownloads)
  const stale = "no longer decodes to what this page shows"
  const unchecked = "could not be checked again against the live runtimes. A chain could not be"

  it("accepts an upgrade that would be built the same now", async () => {
    await expect(recheckUpgrade(lib, await build(HASH_A))).resolves.toBeUndefined()
    const two = await buildUpgrade(
      lib,
      { kind: "hashes" },
      "polkadot",
      [localPlan("people", HASH_B), localPlan("relay", HASH_A)],
      noDownloads,
    )
    await expect(recheckUpgrade(lib, two)).resolves.toBeUndefined()
    // Kusama's call is whitelisted by the Polkadot Fellowship, over the bridge.
    const kusama = await buildUpgrade(
      lib,
      { kind: "hashes" },
      "kusama",
      [localPlan("kusama", HASH_A)],
      noDownloads,
    )
    await expect(recheckUpgrade(lib, kusama)).resolves.toBeUndefined()
  })

  it("refuses one whose call decodes to something else now", async () => {
    const built = await build(HASH_A)
    // As if the page showed what the bytes meant under an earlier runtime.
    const renamed = { ...built.tree, name: "remark" }
    await expect(recheckUpgrade(lib, { ...built, tree: renamed })).rejects.toThrow(stale)
    const other = await build(HASH_B)
    await expect(recheckUpgrade(lib, { ...built, tree: other.tree })).rejects.toThrow(stale)
  })

  it("refuses one whose call or referenda would be built otherwise now", async () => {
    const built = await build(HASH_A)
    const other = await build(HASH_B)
    await expect(recheckUpgrade(lib, { ...built, calls: other.calls })).rejects.toThrow(stale)
    await expect(recheckUpgrade(lib, { ...built, proposal: other.proposal })).rejects.toThrow(stale)
    // The hashes that the page lists are what the upgrade is rebuilt from.
    await expect(recheckUpgrade(lib, { ...built, runtimes: other.runtimes })).rejects.toThrow(stale)
  })

  it("refuses one whose referenda no longer pass the checks", async () => {
    const built = await build(HASH_A)
    const other = await build(HASH_B)
    // As if the library built referenda for another call than the one it is given.
    const wrong = { ...lib, referendum_calls: () => other.calls } as typeof lib
    const failed = await recheckUpgrade(wrong, built).catch((error: Error) => error)
    expect(failed).toMatchObject({ message: expect.stringContaining(unchecked) })
    expect((failed as Error).cause).toMatchObject({
      message: "The generated Fellowship referendum does not whitelist the proposal.",
    })
    // As if it built the call for other runtimes than the ones it is given.
    const others = { ...lib, build_upgrade: () => other.proposal } as typeof lib
    await expect(recheckUpgrade(others, built)).rejects.toThrow(unchecked)
  })

  it("refuses when a chain cannot be reached, and says so", async () => {
    const built = await build(HASH_A)
    for (const chain of ["relay", "assetHub", "collectives"]) {
      live.unreachable = new Set([chain])
      await expect(recheckUpgrade(lib, built), chain).rejects.toThrow(unchecked)
    }
    live.unreachable = new Set()
    await expect(recheckUpgrade(lib, built)).resolves.toBeUndefined()
  })
})

describe("buildUpgrade from a release", () => {
  const bytes = runtime("polkadot", LIVE_VERSION + 1)
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  const file = "polkadot_runtime-v2007003.compact.compressed.wasm"
  const plan = (asset: { size: number; digest: string | null } | null) => ({
    chain: "relay" as const,
    offer: asset && { from: "release" as const, file, asset: { name: file, ...asset } },
    newVersion: asset && LIVE_VERSION + 1,
    currentVersion: LIVE_VERSION,
  })
  const source = (asset: { size: number; digest: string | null }) => ({
    kind: "release" as const,
    release: { tag: "v2.7.3", url: "", publishedAt: "", assets: [{ name: file, ...asset }] },
  })
  const fetchAsset = vi.fn(async () => bytes)

  it("downloads a runtime that matches the release, and names the release", async () => {
    const asset = { size: bytes.length, digest: `sha256:${sha256}` }
    const built = await buildUpgrade(lib, source(asset), "polkadot", [plan(asset)], fetchAsset)
    expect(fetchAsset).toHaveBeenCalledWith("v2.7.3", file)
    expect(built.tag).toBe("v2.7.3")
    expect(built.source).toBe("release")
    expect(built.runtimes).toEqual([{ chain: "relay", codeHash: blake2Hex(bytes) }])
  })

  it("refuses a download of another size or digest than the release lists", async () => {
    const short = { size: bytes.length + 1, digest: `sha256:${sha256}` }
    await expect(
      buildUpgrade(lib, source(short), "polkadot", [plan(short)], fetchAsset),
    ).rejects.toThrow(
      `${file} is ${bytes.length} bytes, but the release lists ${bytes.length + 1}.`,
    )
    const other = { size: bytes.length, digest: `sha256:${"0".repeat(64)}` }
    await expect(
      buildUpgrade(lib, source(other), "polkadot", [plan(other)], fetchAsset),
    ).rejects.toThrow(`${file} does not match the SHA-256 digest of the release asset.`)
  })

  it("reads the version from the runtime, and refuses one that the chain refuses", async () => {
    const check = async (code: Uint8Array) => {
      const asset = {
        size: code.length,
        digest: `sha256:${createHash("sha256").update(code).digest("hex")}`,
      }
      return buildUpgrade(lib, source(asset), "polkadot", [plan(asset)], async () => code)
    }
    // The tag says 2007003, but the runtime is what the chain goes by.
    await expect(check(runtime("polkadot", LIVE_VERSION))).rejects.toThrow(
      `${file} has version ${LIVE_VERSION}, which is not higher than the chain's ${LIVE_VERSION}.`,
    )
    await expect(check(runtime("kusama", LIVE_VERSION + 1))).rejects.toThrow(
      `${file} is not a runtime of Relay Chain.`,
    )
  })

  it("names the file of a runtime whose version cannot be read", async () => {
    const unversioned = runtime("polkadot", LIVE_VERSION + 1, "version")
    const digest = `sha256:${createHash("sha256").update(unversioned).digest("hex")}`
    const asset = { size: unversioned.length, digest }
    await expect(
      buildUpgrade(lib, source(asset), "polkadot", [plan(asset)], async () => unversioned),
    ).rejects.toThrow(`${file}: The runtime has no runtime_version section`)
  })

  it("refuses a chain that the release has no runtime for", async () => {
    const asset = { size: bytes.length, digest: `sha256:${sha256}` }
    await expect(
      buildUpgrade(lib, source(asset), "polkadot", [plan(null)], fetchAsset),
    ).rejects.toThrow("There is no runtime for Relay Chain.")
  })
})

describe("applyFile", () => {
  const upgrade = (codeHash: string, checkVersion = true) => ({
    chain: "relay" as const,
    codeHash,
    state: "authorized" as const,
    enactsAt: null,
    checkVersion,
    now: 1,
  })

  it("submits the authorized runtime, exactly as it is in the file", async () => {
    const bytes = runtime("polkadot", LIVE_VERSION + 1)
    await applyFile(lib, upgrade(blake2Hex(bytes)), bytes)
    expect(live.submitted).toEqual([{ bare: bytes }])
  })

  it("refuses a file that is not the authorized runtime, before it reads the chain", async () => {
    await expect(applyFile(lib, upgrade(HASH_A), runtime("polkadot", 1))).rejects.toThrow(
      "This file is not the authorized runtime: Its hash is different.",
    )
    expect(live.versionReads).toEqual([])
    expect(live.submitted).toEqual([])
  })

  it("refuses a runtime that the chain would refuse and drop", async () => {
    const older = runtime("polkadot", LIVE_VERSION)
    await expect(applyFile(lib, upgrade(blake2Hex(older)), older)).rejects.toThrow(
      `The authorized runtime has version ${LIVE_VERSION}, which is not higher than the chain's`,
    )
    const other = runtime("kusama", LIVE_VERSION + 1)
    await expect(applyFile(lib, upgrade(blake2Hex(other)), other)).rejects.toThrow(
      "The authorized runtime is not one of this chain",
    )
    live.version = undefined
    const newer = runtime("polkadot", LIVE_VERSION + 1)
    await expect(applyFile(lib, upgrade(blake2Hex(newer)), newer)).rejects.toThrow(
      "The version of Relay Chain could not be read",
    )
    expect(live.submitted).toEqual([])
  })

  it("refuses a runtime whose version cannot be read, in the words of the library", async () => {
    const unversioned = runtime("polkadot", LIVE_VERSION + 1, "version")
    await expect(applyFile(lib, upgrade(blake2Hex(unversioned)), unversioned)).rejects.toThrow(
      "This file: The runtime has no runtime_version section",
    )
    expect(live.submitted).toEqual([])
  })

  it("leaves name and version to the chain for an upgrade authorized without checks", async () => {
    const older = runtime("polkadot", LIVE_VERSION - 1)
    await applyFile(lib, upgrade(blake2Hex(older), false), older)
    expect(live.versionReads).toEqual([])
    expect(live.submitted).toEqual([{ bare: older }])
    // The hash is checked all the same.
    await expect(applyFile(lib, upgrade(HASH_A, false), older)).rejects.toThrow(
      "This file is not the authorized runtime",
    )
  })
})

describe("loadChainUpgrades", () => {
  it("tells whether the chain checks the runtime of each authorized upgrade", async () => {
    live.authorized = {
      relay: { code_hash: HASH_A, check_version: true },
      people: { code_hash: HASH_B, check_version: false },
    }
    const upgrades = await loadChainUpgrades("polkadot")
    expect(upgrades.map((u) => [u.chain, u.codeHash, u.state, u.checkVersion])).toEqual([
      ["relay", HASH_A, "authorized", true],
      ["people", HASH_B, "authorized", false],
    ])
  })
})
