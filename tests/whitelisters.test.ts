// Finding the passed Fellowship referendum that whitelisted a call, and which ended Fellowship
// referenda get cards of their own.

import { fromHex } from "polkadot-api/utils"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { LastState } from "../src/gov/history"
import type { EndedRef, Snapshot } from "../src/gov/load"
import fixtures from "./fixtures.json"

const linear = (ceil: number, floor: number) =>
  ({ type: "LinearDecreasing", value: { length: 1e9, floor, ceil } }) as const
const track = {
  name: "fellows",
  prepare_period: 150,
  decision_period: 200_000,
  confirm_period: 150,
  decision_deposit: 50n,
  min_approval: linear(1e9, 5e8),
  min_support: linear(5e8, 0),
}

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
  // Of Collectives as it is now, the tracks are read, and a referendum that a link names: here
  // always one that was approved at block 10,100,000.
  collectivesApi: () => ({
    constants: { FellowshipReferenda: { Tracks: async () => [[3, track]] } },
    query: {
      FellowshipReferenda: {
        ReferendumInfoFor: {
          getValue: async () => ({ type: "Approved", value: [10_100_000, undefined, undefined] }),
        },
      },
    },
  }),
  // Of an Asset Hub, the tracks are read: here one that is in a group that is off at first.
  assetHubApi: () => ({
    constants: { Referenda: { Tracks: async () => [[33, { ...track, name: "medium_spender" }]] } },
  }),
  getClient: () => ({ getFinalizedBlock: async () => ({ number: 10_184_756 }) }),
}))

// What each ended Fellowship referendum was in its last block, by index. One that is missing
// cannot be read.
const last = new Map<number, LastState>()
const lastOngoingFellowship = vi.fn(async (index: number) => {
  const state = last.get(index)
  if (!state) throw new Error("The node does not keep state that old")
  return state
})
// Every ended public referendum was on the Medium Spender track in its last block.
const lastOngoingPublic = vi.fn(async (): Promise<LastState> => ({
  info: { ...ongoing({ ayes: 30n, nays: 70n, support: 100n }), track: 33 },
  bytes: null,
  voters: 1000n,
}))
vi.mock("../src/gov/history", async (original) => ({
  ...(await original<typeof import("../src/gov/history")>()),
  lastOngoingFellowship,
  lastOngoingPublic,
}))

const { decodeCall } = await import("../src/gov/decode")
const { loadFinished } = await import("../src/gov/finished")
const { DEFAULT_GROUPS } = await import("../src/gov/groups")
const { endedStage, makeProposal, passedWhitelisters, whitelistDispatch } =
  await import("../src/gov/load")

const who = "15DCWHQknBjc5YPFoVj8Pn2KoqrqYywJJ95BYNYJ4Fj3NLqz"
const ongoing = (tally: object) => ({
  track: 3,
  proposal: { type: "Inline" as const, value: new Uint8Array() },
  submitted: 9_990_000,
  submission_deposit: { who },
  decision_deposit: { who, amount: 50n },
  deciding: { since: 10_000_000, confirming: 10_100_000 },
  in_queue: false,
  tally,
})
const lastOf = (call: string): LastState => ({
  info: ongoing({ bare_ayes: 15, ayes: 20, nays: 0 }),
  bytes: fromHex(call),
  voters: 32n,
})
const passed = (
  index: number,
  at: number,
  outcome: EndedRef["outcome"] = "approved",
): EndedRef => ({
  network: "polkadot",
  body: "fellowship",
  index,
  outcome,
  at,
  now: 10_184_756,
})

/**
 * A snapshot with public referendum 1973 open and its call whitelisted, a public referendum
 * that dispatches nothing through the whitelist, and the Fellowship referenda that ended lately.
 */
async function snapshot(): Promise<Snapshot> {
  const ended = endedStage({
    ref: { network: "polkadot", body: "open", index: 1973, outcome: "approved", at: 1, now: 2 },
    last: { info: ongoing({ ayes: 30n, nays: 70n, support: 100n }), bytes: null, voters: 1000n },
    track: { ...track, name: "whitelisted_caller" },
    call: await decodeCall({ id: "assetHub" }, fromHex(fixtures.polkadotOpen1973)),
  })
  const open = { ...ended, status: { phase: "queued" } as const }
  const dispatch = whitelistDispatch(open)
  if (!dispatch) throw new Error("Referendum 1973 dispatches a whitelisted call")
  return {
    proposals: [
      makeProposal({
        network: "polkadot",
        open,
        whitelist: { hash: dispatch.hash, whitelisted: true, call: dispatch.bytes },
        call: dispatch.inner,
      }),
      makeProposal({ network: "polkadot", open: { ...open, index: 1972, call: null }, call: null }),
    ],
    fellowshipUncertain: false,
    // 681 whitelisted the call. 680 whitelisted another, and 682 was rejected. 683 was approved
    // two and a half hours ago, and whitelisted nothing.
    ended: [
      passed(680, 10_090_000),
      passed(681, 10_100_000),
      passed(682, 10_150_000, "rejected"),
      passed(683, 10_184_000),
    ],
    unreachable: [],
    pending: [],
    groups: DEFAULT_GROUPS,
    linked: null,
    tracks: [],
    loadedAt: 0,
  }
}

/** The key of the whitelisted call of the snapshot, as `passedWhitelisters` takes it. */
const wantedOf = (snap: Snapshot) => new Set([`polkadot:${snap.proposals[0].whitelist?.hash}`])

describe("passedWhitelisters", () => {
  beforeEach(() => {
    last.clear()
    lastOngoingFellowship.mockClear()
    last.set(680, lastOf(fixtures.fellowship680))
    last.set(681, lastOf(fixtures.fellowship681))
    last.set(683, lastOf(fixtures.fellowship679))
  })

  it("finds the passed Fellowship referendum that whitelisted the call", async () => {
    const snap = await snapshot()
    const wanted = wantedOf(snap)
    const found = await passedWhitelisters(snap.ended, wanted, [])
    expect([...found.keys()]).toEqual([...wanted])
    const [stage] = found.values()
    expect(stage.index).toBe(681)
    expect(stage.status).toEqual({ phase: "ended", outcome: "approved", at: 10_100_000 })
  })

  it("reads only the Fellowship referenda that were approved", async () => {
    const snap = await snapshot()
    await passedWhitelisters(snap.ended, wantedOf(snap), [])
    const read = lastOngoingFellowship.mock.calls.map(([index]) => index).sort()
    expect(read).toEqual([680, 681, 683])
  })

  it("leaves out a referendum that cannot be read", async () => {
    last.delete(681)
    const snap = await snapshot()
    expect((await passedWhitelisters(snap.ended, wantedOf(snap), [])).size).toBe(0)
  })

  it("does not take a Fellowship referendum that whitelisted another call", async () => {
    last.set(681, lastOf(fixtures.fellowship680))
    const snap = await snapshot()
    expect((await passedWhitelisters(snap.ended, wantedOf(snap), [])).size).toBe(0)
  })

  it("reads nothing when no call is wanted", async () => {
    const snap = await snapshot()
    expect((await passedWhitelisters(snap.ended, new Set(), [])).size).toBe(0)
    expect(lastOngoingFellowship).not.toHaveBeenCalled()
  })
})

describe("loadFinished, when a call of an active proposal is on the whitelist", () => {
  beforeEach(() => {
    last.clear()
    lastOngoingFellowship.mockClear()
    last.set(681, lastOf(fixtures.fellowship681))
    last.set(683, lastOf(fixtures.fellowship679))
  })
  const indexes = (proposals: { endedFellowship?: { index: number } }[]) =>
    proposals.map((p) => p.endedFellowship?.index)

  it("gives a Fellowship referendum that was approved in the last day its own card", async () => {
    expect(indexes(await loadFinished(await snapshot(), null))).toEqual([683])
  })

  it("does not look for the referendum that whitelisted the call", async () => {
    await loadFinished(await snapshot(), null)
    // Only the referendum of the last day is read, as it was when it ended.
    expect(lastOngoingFellowship.mock.calls.map(([index]) => index)).toEqual([683])
  })

  it("gives a linked referendum its own card, though it whitelisted the call", async () => {
    const finished = await loadFinished(await snapshot(), "fellowship-681")
    expect(indexes(finished)).toEqual([683, 681])
    expect(finished.every((p) => p.open === undefined)).toBe(true)
  })
})

describe("loadFinished, of a public referendum on a track that is switched off", () => {
  beforeEach(() => {
    last.clear()
    last.set(683, lastOf(fixtures.fellowship679))
  })
  // Public referendum 1900 was rejected an hour and a quarter ago.
  const withEnded = async (): Promise<Snapshot> => {
    const snap = await snapshot()
    const rejected: EndedRef = {
      network: "polkadot",
      body: "open",
      index: 1900,
      outcome: "rejected",
      at: 10_184_000,
      now: 10_184_756,
    }
    return { ...snap, ended: [...snap.ended, rejected] }
  }
  const publicIndexes = (proposals: { open?: { index: number } }[]) =>
    proposals.flatMap((p) => (p.open ? [p.open.index] : []))

  it("leaves it out", async () => {
    expect(publicIndexes(await loadFinished(await withEnded(), null))).toEqual([])
    expect(publicIndexes(await loadFinished(await withEnded(), "fellowship-683"))).toEqual([])
  })

  it("gives it a card when a link names it", async () => {
    const finished = await loadFinished(await withEnded(), "polkadot-1900")
    expect(publicIndexes(finished)).toEqual([1900])
    expect(finished.find((p) => p.open)?.open?.track).toBe("medium spender")
  })

  it("gives it a card when its group is on", async () => {
    const snap = { ...(await withEnded()), groups: new Set(["treasury"] as const) }
    expect(publicIndexes(await loadFinished(snap, null))).toEqual([1900])
  })
})
