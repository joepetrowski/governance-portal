import { describe, expect, it } from "vitest"
import type { BuiltUpgrade, ChainPlan } from "../src/gov/release"
import {
  planNote,
  preselectFor,
  selectable,
  shareQuery,
  sharedFrom,
  upgradable,
  upgradeName,
} from "../src/ui/wizard"

const HASH_A = `0x${"ab".repeat(32)}`
const HASH_B = `0x${"cd".repeat(32)}`

/** A plan for the Relay Chain of Polkadot. */
function plan(
  offer: "release" | "file" | "hash" | null,
  newVersion: number | null,
  currentVersion: number | null,
): ChainPlan {
  const asset = { name: "polkadot.wasm", size: 1, digest: null }
  const runtime = { chain: "relay" as const, codeHash: HASH_A, specVersion: newVersion }
  return {
    chain: "relay",
    offer:
      offer === null
        ? null
        : offer === "release"
          ? { from: "release", file: "polkadot.wasm", asset }
          : {
              from: "local",
              runtime: offer === "hash" ? { ...runtime, specVersion: null } : runtime,
            },
    newVersion: offer === "hash" ? null : newVersion,
    currentVersion,
  }
}

describe("planNote", () => {
  it("says what a release would change", () => {
    expect(planNote(plan("release", 2_007_001, 2_007_000), "release")).toBe("2007000 → 2007001")
    expect(planNote(plan("release", 2_007_001, 2_007_001), "release")).toBe("already at 2007001")
    expect(planNote(plan("release", 2_007_001, 2_007_002), "release")).toBe(
      "2007001, not higher than 2007002: The chain would refuse it",
    )
    expect(planNote(plan("release", 2_007_001, null), "release")).toBe(
      "current version unknown (chain not reached) → 2007001",
    )
    expect(planNote(plan(null, null, 2_007_000), "release")).toBe("not in this release")
  })

  it("shows a local runtime with its hash, and says when the chain would refuse it", () => {
    const hash = "0xabababab…abababab"
    expect(planNote(plan("file", 2_007_001, 2_007_000), "files")).toBe(
      `2007000 → 2007001 · ${hash}`,
    )
    expect(planNote(plan("file", 2_007_000, 2_007_000), "files")).toBe(
      `2007000, not higher than 2007000: The chain would refuse it · ${hash}`,
    )
    expect(planNote(plan("file", 2_006_000, 2_007_000), "files")).toBe(
      `2006000, not higher than 2007000: The chain would refuse it · ${hash}`,
    )
    expect(planNote(plan("hash", null, 2_007_000), "hashes")).toBe(`2007000 → ? · ${hash}`)
    expect(planNote(plan("hash", null, null), "hashes")).toBe(
      `current version unknown → ? · ${hash}`,
    )
    expect(planNote(plan(null, null, null), "files")).toBe("no runtime given")
  })
})

describe("upgradable and selectable", () => {
  it("select at first what is not known to be there, and never what the chain would refuse", () => {
    const cases: [ChainPlan, boolean, boolean][] = [
      [plan("release", 2, 1), true, true],
      [plan("release", 1, 1), false, false],
      [plan("release", 1, 2), false, false],
      [plan("release", 2, null), true, true],
      [plan("file", 2, 1), true, true],
      [plan("file", 1, 1), false, false],
      [plan("file", 1, 2), false, false],
      [plan("file", 1, null), true, true],
      [plan("hash", null, 1), true, true],
      [plan(null, null, 1), false, false],
    ]
    for (const [p, first, allowed] of cases) {
      expect(upgradable(p), JSON.stringify(p)).toBe(first)
      expect(selectable(p), JSON.stringify(p)).toBe(allowed)
    }
  })
})

/** A built upgrade with only what the link and the name use. */
const built = (tag: string | null, network: "polkadot" | "kusama", runtimes: string[][]) =>
  ({
    tag,
    network,
    runtimes: runtimes.map(([chain, codeHash]) => ({ chain, codeHash })),
  }) as unknown as BuiltUpgrade

describe("shareQuery and sharedFrom", () => {
  it("carry the hashes of local runtimes", () => {
    const upgrade = built(null, "polkadot", [
      ["relay", HASH_A],
      ["people", HASH_B],
    ])
    expect(upgradeName(upgrade)).toBe("local runtimes")
    const query = shareQuery(upgrade)
    expect(query).toBe(`network=polkadot&runtimes=polkadot+${HASH_A}%2Cpeople-polkadot+${HASH_B}`)
    expect(sharedFrom(query)).toEqual({
      kind: "hashes",
      network: "polkadot",
      text: `polkadot ${HASH_A}\npeople-polkadot ${HASH_B}`,
    })
    // Spaces written as %20, as some tools do, read the same.
    expect(sharedFrom(query.replaceAll("+", "%20"))).toEqual(sharedFrom(query))
  })

  it("carry a release and its chains", () => {
    const upgrade = built("v2.7.1", "kusama", [
      ["kusama", HASH_A],
      ["kusamaPeople", HASH_B],
    ])
    expect(upgradeName(upgrade)).toBe("v2.7.1")
    expect(sharedFrom(shareQuery(upgrade))).toEqual({
      kind: "release",
      tag: "v2.7.1",
      network: "kusama",
      chains: ["kusama", "kusamaPeople"],
    })
  })

  it("prefer hashes to a release, and ignore what is not a link of the wizard", () => {
    expect(sharedFrom(`network=polkadot&release=v2.7.1&runtimes=kusama+${HASH_A}`)?.kind).toBe(
      "hashes",
    )
    expect(sharedFrom("release=v2.7.1&chains=relay")).toBeNull()
    expect(sharedFrom("network=westend&release=v2.7.1")).toBeNull()
    expect(sharedFrom("network=polkadot&release=latest")).toBeNull()
    expect(sharedFrom("")).toBeNull()
    // Chains of the other network, or unknown ones, are not selected.
    expect(sharedFrom("network=polkadot&release=v2.7.1&chains=relay,kusama,nonsense")).toEqual({
      kind: "release",
      tag: "v2.7.1",
      network: "polkadot",
      chains: ["relay"],
    })
  })
})

describe("preselectFor", () => {
  const release = sharedFrom("network=polkadot&release=v2.7.1&chains=relay,people")
  const hashes = sharedFrom(`network=polkadot&runtimes=polkadot+${HASH_A}`)

  it("selects the chains of a link to a release, in its network only", () => {
    expect(preselectFor(release, true, "polkadot")).toEqual(["relay", "people"])
    expect(preselectFor(release, true, "kusama")).toEqual([])
  })

  it("selects nothing for a link with hashes, so that the visitor chooses", () => {
    expect(preselectFor(hashes, true, "polkadot")).toEqual([])
  })

  it("leaves the default for runtimes that the visitor gave", () => {
    expect(preselectFor(release, false, "polkadot")).toBeNull()
    expect(preselectFor(null, false, "polkadot")).toBeNull()
  })
})
