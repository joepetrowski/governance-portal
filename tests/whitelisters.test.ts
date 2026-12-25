// Adding the passed Fellowship referendum that whitelisted a call to a snapshot, after the
// snapshot itself has been read.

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
vi.mock("../src/gov/history", async (original) => ({
  ...(await original<typeof import("../src/gov/history")>()),
  lastOngoingFellowship,
}))

const { decodeCall } = await import("../src/gov/decode")
const { loadFinished, ownFellowshipCards } = await import("../src/gov/finished")
const { carryWhitelisters, endedStage, makeProposal, whitelistDispatch, withWhitelisters } =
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
    whitelistersPending: true,
    loadedAt: 0,
  }
}

describe("withWhitelisters", () => {
  beforeEach(() => {
    last.clear()
    lastOngoingFellowship.mockClear()
    last.set(680, lastOf(fixtures.fellowship680))
    last.set(681, lastOf(fixtures.fellowship681))
    last.set(683, lastOf(fixtures.fellowship679))
  })

  it("adds the passed Fellowship referendum that whitelisted the call", async () => {
    const before = await snapshot()
    const after = await withWhitelisters(before)
    const [proposal, other] = after.proposals
    expect(proposal.endedFellowship?.index).toBe(681)
    expect(proposal.endedFellowship?.status).toEqual({
      phase: "ended",
      outcome: "approved",
      at: 10_100_000,
    })
    expect(after.whitelistersPending).toBe(false)
    // The card is the same one, and nothing else about the snapshot has changed.
    expect(proposal.id).toBe(before.proposals[0].id)
    expect({ ...proposal, endedFellowship: undefined }).toEqual(before.proposals[0])
    expect(other).toBe(before.proposals[1])
    expect(after.ended).toBe(before.ended)
    // The snapshot that was given is left as it was.
    expect(before.whitelistersPending).toBe(true)
    expect(before.proposals[0].endedFellowship).toBeUndefined()
  })

  it("reads only the Fellowship referenda that were approved", async () => {
    await withWhitelisters(await snapshot())
    const read = lastOngoingFellowship.mock.calls.map(([index]) => index).sort()
    expect(read).toEqual([680, 681, 683])
  })

  it("leaves out a referendum that cannot be read, and is then done", async () => {
    last.delete(681)
    const after = await withWhitelisters(await snapshot())
    expect(after.proposals[0].endedFellowship).toBeUndefined()
    expect(after.whitelistersPending).toBe(false)
  })

  it("does not take a Fellowship referendum that whitelisted another call", async () => {
    last.set(681, lastOf(fixtures.fellowship680))
    const after = await withWhitelisters(await snapshot())
    expect(after.proposals[0].endedFellowship).toBeUndefined()
  })

  it("returns a snapshot with no whitelisted call as it is, without reading", async () => {
    const whole = await snapshot()
    const before = { ...whole, proposals: [whole.proposals[1]], whitelistersPending: false }
    expect(await withWhitelisters(before)).toBe(before)
    expect(lastOngoingFellowship).not.toHaveBeenCalled()
  })

  it("looks for nothing when the call is not whitelisted, or that could not be read", async () => {
    const before = await snapshot()
    const [proposal] = before.proposals
    for (const whitelisted of [false, null]) {
      const whitelist = { ...proposal.whitelist!, whitelisted }
      const after = await withWhitelisters({ ...before, proposals: [{ ...proposal, whitelist }] })
      expect(after.proposals[0].endedFellowship).toBeUndefined()
    }
    expect(lastOngoingFellowship).not.toHaveBeenCalled()
  })

  it("keeps the referendum that a proposal came with when it cannot be read again", async () => {
    const found = await withWhitelisters(await snapshot())
    last.delete(681)
    const again = await withWhitelisters(found)
    expect(again.proposals[0].endedFellowship).toBe(found.proposals[0].endedFellowship)
  })

  it("looks for nothing while the Fellowship referendum is still open", async () => {
    const before = await snapshot()
    const [proposal] = before.proposals
    const fellowship = { ...proposal.open!, body: "fellowship" as const, index: 681 }
    const after = await withWhitelisters({
      ...before,
      proposals: [{ ...proposal, fellowship }],
    })
    expect(after.proposals[0].endedFellowship).toBeUndefined()
    expect(lastOngoingFellowship).not.toHaveBeenCalled()
  })
})

describe("carryWhitelisters", () => {
  beforeEach(() => {
    last.clear()
    last.set(680, lastOf(fixtures.fellowship680))
    last.set(681, lastOf(fixtures.fellowship681))
  })

  it("keeps the referendum that the page shows for the same call", async () => {
    const page = await withWhitelisters(await snapshot())
    const read = await snapshot()
    const next = carryWhitelisters(read, page)
    expect(next.proposals[0].endedFellowship).toBe(page.proposals[0].endedFellowship)
    expect(next.proposals[1]).toBe(read.proposals[1])
    // Nothing is left that the page does not know, so it does not say that it is looking.
    expect(next.whitelistersPending).toBe(false)
    // The read itself is left as it was.
    expect(read.proposals[0].endedFellowship).toBeUndefined()
  })

  it("does not say that it is looking for one that the last search did not find", async () => {
    last.delete(681)
    const page = await withWhitelisters(await snapshot())
    const next = carryWhitelisters(await snapshot(), page)
    expect(next.proposals[0].endedFellowship).toBeUndefined()
    expect(next.whitelistersPending).toBe(false)
  })

  it("is still looking for what the page was still looking for", async () => {
    const next = carryWhitelisters(await snapshot(), await snapshot())
    expect(next.proposals[0].endedFellowship).toBeUndefined()
    expect(next.whitelistersPending).toBe(true)
  })

  it("is looking for a call that the page did not have", async () => {
    const whole = await withWhitelisters(await snapshot())
    const page = { ...whole, proposals: [whole.proposals[1]] }
    const next = carryWhitelisters(await snapshot(), page)
    expect(next.whitelistersPending).toBe(true)
  })

  it("does not give a call the referendum of another", async () => {
    const page = await withWhitelisters(await snapshot())
    const read = await snapshot()
    const [proposal] = read.proposals
    const other = { ...proposal, whitelist: { ...proposal.whitelist!, hash: "0x00" } }
    const next = carryWhitelisters({ ...read, proposals: [other] }, page)
    expect(next.proposals[0].endedFellowship).toBeUndefined()
    expect(next.whitelistersPending).toBe(true)
  })

  it("returns the read as it is when there is no page, or nothing to look for", async () => {
    const read = await snapshot()
    expect(carryWhitelisters(read, null)).toBe(read)
    const settled = { ...read, whitelistersPending: false }
    expect(carryWhitelisters(settled, read)).toBe(settled)
  })

  it("is looking for a call whose Fellowship referendum was still open on the page", async () => {
    const whole = await withWhitelisters(await snapshot())
    const [proposal, plain] = whole.proposals
    const voting = { ...proposal, fellowship: proposal.endedFellowship, endedFellowship: undefined }
    const page = { ...whole, proposals: [voting, plain] }
    const next = carryWhitelisters(await snapshot(), page)
    expect(next.proposals[0].endedFellowship).toBeUndefined()
    expect(next.whitelistersPending).toBe(true)
  })
})

describe("carryWhitelisters, when a search ends after a read has replaced its snapshot", () => {
  beforeEach(() => {
    last.clear()
    last.set(680, lastOf(fixtures.fellowship680))
    last.set(681, lastOf(fixtures.fellowship681))
  })

  it("adds what the search found to the snapshot on the page", async () => {
    const found = await withWhitelisters(await snapshot())
    const page = await snapshot()
    const filled = carryWhitelisters(page, found)
    expect(filled.proposals[0].endedFellowship?.index).toBe(681)
    expect(filled.whitelistersPending).toBe(false)
  })

  it("says that a call could not be found when the search did not find it", async () => {
    last.delete(681)
    const found = await withWhitelisters(await snapshot())
    const filled = carryWhitelisters(await snapshot(), found)
    expect(filled.proposals[0].endedFellowship).toBeUndefined()
    expect(filled.whitelistersPending).toBe(false)
  })

  it("stays looking for a call that the search did not cover", async () => {
    const found = await withWhitelisters(await snapshot())
    const page = await snapshot()
    const [proposal] = page.proposals
    const other = { ...proposal, whitelist: { ...proposal.whitelist!, hash: "0x00" } }
    const filled = carryWhitelisters({ ...page, proposals: [proposal, other] }, found)
    expect(filled.proposals[0].endedFellowship?.index).toBe(681)
    expect(filled.proposals[1].endedFellowship).toBeUndefined()
    expect(filled.whitelistersPending).toBe(true)
  })

  it("adds a referendum that an earlier search had not found", async () => {
    const found = await withWhitelisters(await snapshot())
    // The page says that the referendum could not be found.
    const page = { ...(await snapshot()), whitelistersPending: false }
    const filled = carryWhitelisters(page, found)
    expect(filled.proposals[0].endedFellowship?.index).toBe(681)
    expect(filled.whitelistersPending).toBe(false)
  })

  it("does not start looking again for a call that the search did not cover", async () => {
    const found = await withWhitelisters(await snapshot())
    const read = await snapshot()
    const [proposal] = read.proposals
    const other = { ...proposal, whitelist: { ...proposal.whitelist!, hash: "0x00" } }
    const page = { ...read, proposals: [other], whitelistersPending: false }
    expect(carryWhitelisters(page, found)).toBe(page)
  })

  it("returns the page itself when the search adds nothing to it", async () => {
    const found = await withWhitelisters(await snapshot())
    const read = await snapshot()
    const [proposal] = read.proposals
    const other = { ...proposal, whitelist: { ...proposal.whitelist!, hash: "0x00" } }
    const page = { ...read, proposals: [other] }
    expect(carryWhitelisters(page, found)).toBe(page)
  })

  it("leaves a proposal that already has its referendum as it is", async () => {
    const found = await withWhitelisters(await snapshot())
    const read = await snapshot()
    const [proposal] = found.proposals
    const other = { ...read.proposals[0], whitelist: { ...proposal.whitelist!, hash: "0x00" } }
    const page = { ...read, proposals: [proposal, other] }
    const again = await withWhitelisters(await snapshot())
    expect(carryWhitelisters(page, again)).toBe(page)
  })
})

describe("loadFinished, while passed Fellowship referenda are looked for", () => {
  beforeEach(() => {
    last.clear()
    last.set(681, lastOf(fixtures.fellowship681))
    last.set(683, lastOf(fixtures.fellowship679))
  })
  const indexes = (proposals: { endedFellowship?: { index: number } }[]) =>
    proposals.map((p) => p.endedFellowship?.index)

  it("holds back a Fellowship referendum that was approved in the last day", async () => {
    const pending = await snapshot()
    expect(await loadFinished(pending, null)).toEqual([])
    const whole = await withWhitelisters(pending)
    expect(indexes(await loadFinished(whole, null))).toEqual([683])
  })

  it("holds back the one that a link names, which may belong to an active card", async () => {
    const pending = await snapshot()
    expect(await loadFinished(pending, "fellowship-681")).toEqual([])
    // Once it is found to have whitelisted the call, it is on the card of that proposal.
    const whole = await withWhitelisters(pending)
    expect(whole.proposals[0].endedFellowship?.index).toBe(681)
    expect(indexes(await loadFinished(whole, "fellowship-681"))).toEqual([683])
  })

  it("shows one that was rejected, which cannot have whitelisted a call", async () => {
    last.set(684, lastOf(fixtures.fellowship679))
    const pending = await snapshot()
    pending.ended.push(passed(684, 10_184_100, "rejected"))
    expect(indexes(await loadFinished(pending, null))).toEqual([684])
  })

  it("keeps the card of one that the page already shows", async () => {
    const pending = await snapshot()
    expect(indexes(await loadFinished(pending, null, new Set([683])))).toEqual([683])
    // The search then finds that it whitelisted nothing here, and it stays.
    const whole = await withWhitelisters(pending)
    const shown = ownFellowshipCards(await loadFinished(whole, null, new Set([683])))
    expect([...shown]).toEqual([683])
  })

  it("takes the card away once the referendum is found to have whitelisted a call", async () => {
    const pending = await snapshot()
    // 681 is not of the last day, so only a link brings it up.
    const before = await loadFinished(pending, "fellowship-681", new Set([681]))
    expect(indexes(before)).toEqual([681])
    const whole = await withWhitelisters(pending)
    const after = await loadFinished(whole, "fellowship-681", ownFellowshipCards(before))
    expect(indexes(after)).toEqual([683])
  })

  it("shows one that a link names and that the search does not look through", async () => {
    // 600 ended before the referenda that the snapshot lists, so the search cannot claim it.
    last.set(600, lastOf(fixtures.fellowship679))
    const pending = await snapshot()
    expect(indexes(await loadFinished(pending, "fellowship-600"))).toEqual([600])
  })

  it("gives the one that a link names its own card when it whitelisted nothing here", async () => {
    const whole = await snapshot()
    const settled = { ...whole, proposals: [whole.proposals[1]], whitelistersPending: false }
    expect(indexes(await loadFinished(settled, "fellowship-681"))).toEqual([683, 681])
  })
})
