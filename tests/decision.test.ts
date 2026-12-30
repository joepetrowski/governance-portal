// What a Fellowship referendum decides about one member, and the evidence of that member: when a
// referendum is described as a retention or a promotion, and in which words.

import { readFileSync } from "node:fs"
import { getDynamicBuilder, getLookupFn } from "@polkadot-api/metadata-builders"
import { decAnyMetadata, unifyMetadata } from "@polkadot-api/substrate-bindings"
import { describe, expect, it, vi } from "vitest"
import type { Stage } from "../src/gov/load"
import { encodeCallData } from "./offline"

const MEMBER = "16a357f5Sxab3V2ne4emGQvqJaCLeYpTMx3TCjnQhmJQ71DX"
const OTHER = "16JskuojL6mSp6HNcjiHYa9jqksWbLD8L9YGWU1ppiPWQ9sa"

const fake = vi.hoisted(() => ({
  /** The evidence on record, by address, as the chain gives it. */
  evidence: {} as Record<string, [{ type: string }, Uint8Array]>,
  /** The addresses that each read asked for. */
  asked: [] as string[][],
}))

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
  collectivesApi: () => ({
    query: {
      FellowshipCore: {
        MemberEvidence: {
          getValues: async (keys: [string][]) => {
            fake.asked.push(keys.map(([who]) => who))
            return keys.map(([who]) => fake.evidence[who])
          },
        },
      },
    },
  }),
}))

const { decodeCall } = await import("../src/gov/decode")
const { makeProposal } = await import("../src/gov/load")
const { decisionTitle, decisionTrack, decisionWords, loadEvidence, memberDecision, rankLabel } =
  await import("../src/gov/decision")

type Call = { type: string; value: { type: string; value: unknown } }
const core = (name: string, args: object): Call => ({
  type: "FellowshipCore",
  value: { type: name, value: args },
})
const approve = (who: string, rank: number) => core("approve", { who, at_rank: rank })
const promote = (who: string, rank: number) => core("promote", { who, to_rank: rank })
const fast = (who: string, rank: number) => core("promote_fast", { who, to_rank: rank })

/** A Fellowship referendum on a track, with the call as the page decodes it from the chain. */
async function stage(trackId: number, call: Call, body: Stage["body"] = "fellowship") {
  const decoded = await decodeCall({ id: "collectives" }, encodeCallData("collectives", call))
  expect(decoded.undecoded).toBeUndefined()
  return { body, network: "polkadot", index: 719, trackId, call: decoded } as Stage
}

describe("memberDecision", () => {
  it("reads a retention, a promotion, and a fast promotion on their tracks", async () => {
    expect(memberDecision(await stage(11, approve(MEMBER, 1)))).toEqual({
      kind: "retain",
      who: MEMBER,
      rank: 1,
    })
    expect(memberDecision(await stage(26, promote(OTHER, 6)))).toEqual({
      kind: "promote",
      who: OTHER,
      rank: 6,
    })
    expect(memberDecision(await stage(33, fast(MEMBER, 3)))).toEqual({
      kind: "fastPromote",
      who: MEMBER,
      rank: 3,
    })
  })

  it("reads one on a track of a higher rank of its kind", async () => {
    expect(memberDecision(await stage(13, approve(MEMBER, 1)))?.rank).toBe(1)
    expect(memberDecision(await stage(22, promote(MEMBER, 1)))?.rank).toBe(1)
    expect(memberDecision(await stage(33, fast(MEMBER, 2)))?.rank).toBe(2)
  })

  it("reads none on a track whose origin the chain refuses the call from", async () => {
    // A track of a lower rank.
    expect(memberDecision(await stage(11, approve(MEMBER, 2)))).toBeNull()
    expect(memberDecision(await stage(22, promote(MEMBER, 3)))).toBeNull()
    expect(memberDecision(await stage(31, fast(MEMBER, 3)))).toBeNull()
    // A track of another kind.
    expect(memberDecision(await stage(21, approve(MEMBER, 1)))).toBeNull()
    expect(memberDecision(await stage(11, promote(MEMBER, 1)))).toBeNull()
    expect(memberDecision(await stage(21, fast(MEMBER, 1)))).toBeNull()
    expect(memberDecision(await stage(31, promote(MEMBER, 1)))).toBeNull()
    // The tracks of the ranks, and those past the highest of each kind.
    expect(memberDecision(await stage(3, approve(MEMBER, 1)))).toBeNull()
    expect(memberDecision(await stage(17, approve(MEMBER, 1)))).toBeNull()
    expect(memberDecision(await stage(27, promote(MEMBER, 1)))).toBeNull()
    expect(memberDecision(await stage(34, fast(MEMBER, 1)))).toBeNull()
    expect(memberDecision(await stage(41, fast(MEMBER, 1)))).toBeNull()
    // The kill switch tracks.
    for (const trackId of [41, 42, 43])
      expect(memberDecision(await stage(trackId, approve(MEMBER, 1))), `${trackId}`).toBeNull()
  })

  it("reads none for rank zero, which no member is retained at or promoted to", async () => {
    expect(memberDecision(await stage(11, approve(MEMBER, 0)))).toBeNull()
    expect(memberDecision(await stage(21, promote(MEMBER, 0)))).toBeNull()
    expect(memberDecision(await stage(31, fast(MEMBER, 0)))).toBeNull()
  })

  it("reads none when the call is wrapped or is another call of the pallet", async () => {
    const batch = (calls: Call[]): Call => ({
      type: "Utility",
      value: { type: "batch", value: { calls } },
    })
    expect(memberDecision(await stage(11, batch([approve(MEMBER, 1)])))).toBeNull()
    expect(
      memberDecision(await stage(11, batch([approve(MEMBER, 1), approve(OTHER, 1)]))),
    ).toBeNull()
    expect(memberDecision(await stage(11, core("induct", { who: MEMBER })))).toBeNull()
    expect(memberDecision(await stage(11, core("bump", { who: MEMBER })))).toBeNull()
  })

  it("reads none from a public referendum, another chain, or an undecoded call", async () => {
    const retain = await stage(11, approve(MEMBER, 1))
    expect(memberDecision({ ...retain, body: "open" })).toBeNull()
    expect(
      memberDecision({ ...retain, call: { ...retain.call!, chain: { id: "assetHub" } } }),
    ).toBeNull()
    expect(
      memberDecision({ ...retain, call: { ...retain.call!, chain: { external: "elsewhere" } } }),
    ).toBeNull()
    expect(memberDecision({ ...retain, call: { ...retain.call!, undecoded: "No" } })).toBeNull()
    expect(memberDecision({ ...retain, call: null })).toBeNull()
    expect(memberDecision(undefined)).toBeNull()
    // Arguments of another shape than the runtime's.
    const args = (value: unknown) => ({ ...retain, call: { ...retain.call!, args: value } })
    expect(memberDecision(args({ who: MEMBER, at_rank: "1" }))).toBeNull()
    expect(memberDecision(args({ who: MEMBER, at_rank: 1.5 }))).toBeNull()
    expect(memberDecision(args({ who: 1, at_rank: 1 }))).toBeNull()
    expect(memberDecision(args(undefined))).toBeNull()
  })
})

describe("the tracks of the decisions", () => {
  it("are those that the bundled metadata names for them, and no others", () => {
    const metadata = unifyMetadata(decAnyMetadata(readFileSync(".papi/metadata/collectives.scale")))
    const constant = metadata.pallets
      .find((pallet) => pallet.name === "FellowshipReferenda")
      ?.constants.find((c) => c.name === "Tracks")
    const tracks = getDynamicBuilder(getLookupFn(metadata))
      .buildConstant("FellowshipReferenda", "Tracks")
      .dec(constant!.value) as [number, { name: string }][]
    // The chain pads the names with zeros to a fixed length.
    const named = tracks
      .map(([id, info]) => [id, info.name.replace(/\0+$/, "")] as const)
      .filter(([, name]) => /^(retain at|promote to|fast promote to) /.test(name))
    const roman = ["I", "II", "III", "IV", "V", "VI"]
    const expected = [
      ...roman.map((r, i) => [decisionTrack("retain", i + 1), `retain at ${r} Dan`]),
      ...roman.map((r, i) => [decisionTrack("promote", i + 1), `promote to ${r} Dan`]),
      ...roman
        .slice(0, 3)
        .map((r, i) => [decisionTrack("fastPromote", i + 1), `fast promote to ${r} Dan`]),
    ]
    expect(named).toEqual(expected)
  })
})

describe("the words of a decision", () => {
  it("say what is decided, around the member", () => {
    expect(decisionWords({ kind: "retain", who: MEMBER, rank: 1 })).toEqual([
      "Retain ",
      " at Rank I",
    ])
    expect(decisionWords({ kind: "promote", who: MEMBER, rank: 4 })).toEqual([
      "Promote ",
      " to Rank IV",
    ])
    expect(decisionWords({ kind: "fastPromote", who: MEMBER, rank: 3 })).toEqual([
      "Fast-Promote ",
      " to Rank III",
    ])
    expect(decisionTitle({ kind: "retain", who: MEMBER, rank: 2 })).toBe(
      `Retain ${MEMBER} at Rank II`,
    )
  })

  it("write the ranks as the Fellowship does", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(rankLabel)).toEqual(
      ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"].map((r) => `Rank ${r}`),
    )
    expect(rankLabel(10)).toBe("Rank 10")
  })
})

describe("makeProposal", () => {
  it("titles a Fellowship referendum that only decides on a member by its decision", async () => {
    const fellowship = await stage(11, approve(MEMBER, 1))
    const proposal = makeProposal({ network: "polkadot", fellowship, call: fellowship.call })
    expect(proposal.title).toBe(`Retain ${MEMBER} at Rank I`)
    expect(proposal.decision).toEqual({ kind: "retain", who: MEMBER, rank: 1 })
    expect(proposal.kind).toBe("other")
    // One that has ended is titled the same.
    const ended = makeProposal({
      network: "polkadot",
      endedFellowship: fellowship,
      call: fellowship.call,
    })
    expect(ended.title).toBe(`Retain ${MEMBER} at Rank I`)
    expect(ended.decision).toEqual(proposal.decision)
    // Neither has evidence until it is read, which it is for an active proposal alone.
    expect("evidence" in proposal).toBe(false)
    expect("evidence" in ended).toBe(false)
  })

  it("names no decision where the title is made from something else", async () => {
    const fellowship = await stage(11, approve(MEMBER, 1))
    const titled = makeProposal({
      network: "polkadot",
      endedFellowship: fellowship,
      call: fellowship.call,
      fallbackTitle: "Whitelist a Call on Asset Hub",
    })
    expect(titled.title).toBe("Whitelist a Call on Asset Hub")
    expect(titled.decision).toBeUndefined()
  })

  it("states the call plainly when it is not such a decision", async () => {
    const fellowship = await stage(11, approve(MEMBER, 2))
    const proposal = makeProposal({ network: "polkadot", fellowship, call: fellowship.call })
    expect(proposal.title).toBe("`FellowshipCore.approve` on Collectives")
    expect(proposal.decision).toBeUndefined()
    expect("decision" in proposal).toBe(false)
  })

  it("does not title a proposal that has a public referendum by a decision", async () => {
    const fellowship = await stage(11, approve(MEMBER, 1))
    const open = { ...fellowship, body: "open", index: 1 } as Stage
    const proposal = makeProposal({ network: "polkadot", fellowship, open, call: open.call })
    expect(proposal.decision).toBeUndefined()
    const whitelisting = makeProposal({
      network: "polkadot",
      fellowship,
      whitelist: { hash: "0x00", whitelisted: false },
      call: fellowship.call,
    })
    expect(whitelisting.decision).toBeUndefined()
  })
})

describe("loadEvidence", () => {
  it("gives the evidence of each member in the order asked, and null for none", async () => {
    const bytes = new TextEncoder().encode("https://github.com/polkadot-fellows/Evaluations/pull/1")
    fake.evidence = { [MEMBER]: [{ type: "Retention" }, bytes] }
    fake.asked = []
    expect(await loadEvidence([OTHER, MEMBER])).toEqual([null, { wish: "Retention", bytes }])
    expect(fake.asked).toEqual([[OTHER, MEMBER]])
  })

  it("reads nothing when no member is asked for", async () => {
    fake.asked = []
    expect(await loadEvidence([])).toEqual([])
    expect(fake.asked).toEqual([])
  })
})
