// Finding the ongoing referenda without reading every referendum ever submitted.

import { describe, expect, it } from "vitest"
import { type ScannedInfo, scanOngoing } from "../src/gov/load"

const ROOT = 0
const ended = (at: number): ScannedInfo => ({ type: "Approved", value: [at, undefined, undefined] })
const ongoing = (track: number, deciding: boolean): ScannedInfo => ({
  type: "Ongoing",
  value: { track, deciding: deciding ? { since: 0, confirming: undefined } : undefined },
})

/** A chain of referenda by index, and a record of the indexes that were read from it. */
function chain(referenda: Record<number, ScannedInfo>, count: number) {
  const reads: number[] = []
  return {
    count,
    reads,
    read: async (indexes: number[]) => {
      reads.push(...indexes)
      return indexes.map((i) => (i in referenda ? referenda[i] : ended(1_000_000)))
    },
  }
}

const HORIZON = 500_000
/** Fills the indexes from `from` to `to` with referenda that ended before the horizon. */
const old = (from: number, to: number) =>
  Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [from + i, ended(100)]))

describe("scanOngoing", () => {
  it("finds the ongoing referenda and stops once the rest must have ended", async () => {
    const c = chain({ ...old(0, 799), 990: ongoing(ROOT, true), 950: ongoing(1, false) }, 1000)
    const found = await scanOngoing({ ...c, horizon: HORIZON, deciding: new Map(), queued: [] })
    expect(found.ongoing.map((f) => f.index)).toEqual([990, 950])
    // The ended referenda that it read on the way are reported with how they ended.
    expect(found.ended.every((e) => e.outcome === "approved")).toBe(true)
    expect(found.ended.map((e) => e.index)).toContain(999)
    // It stopped with the first chunk that reached a referendum from before the horizon.
    expect(Math.min(...c.reads)).toBeGreaterThan(700)
  })

  it("reads a referendum that has waited in a queue since before the horizon", async () => {
    const c = chain({ ...old(0, 799), 300: ongoing(ROOT, false), 990: ongoing(ROOT, true) }, 1000)
    const found = await scanOngoing({
      ...c,
      horizon: HORIZON,
      deciding: new Map([[ROOT, 1]]),
      queued: [300],
    })
    expect(found.ongoing.map((f) => f.index)).toEqual([990, 300])
    // It was read directly, without scanning down to it.
    expect(c.reads).not.toContain(301)
  })

  it("scans on for a deciding referendum that left a queue after the horizon passed", async () => {
    const c = chain({ ...old(0, 799), 300: ongoing(ROOT, true) }, 1000)
    const found = await scanOngoing({
      ...c,
      horizon: HORIZON,
      deciding: new Map([[ROOT, 1]]),
      queued: [],
    })
    expect(found.ongoing.map((f) => f.index)).toEqual([300])
    // And stops once it has it.
    expect(Math.min(...c.reads)).toBeGreaterThan(200)
  })

  it("does not list a queued index whose referendum is no longer ongoing", async () => {
    const c = chain(old(0, 99), 100)
    const found = await scanOngoing({ ...c, horizon: HORIZON, deciding: new Map(), queued: [5] })
    expect(found.ongoing).toEqual([])
  })
})

// A track's count stays too high when the call that lowers it is not dispatched. Here track 1
// counts a deciding referendum that is not there.
const OVERCOUNT = new Map([
  [ROOT, 1],
  [1, 1],
])
const overcounted = { ...old(0, 1899), 1990: ongoing(ROOT, true), 1950: ongoing(1, false) }

describe("scanOngoing, when a track counts a deciding referendum that is not there", () => {
  it("reads every referendum once", async () => {
    const c = chain(overcounted, 2000)
    const found = await scanOngoing({ ...c, horizon: HORIZON, deciding: OVERCOUNT, queued: [] })
    expect(found.ongoing.map((f) => f.index)).toEqual([1990, 1950])
    expect(c.reads).toHaveLength(2000)
    expect(new Set(c.reads).size).toBe(2000)
  })

  it("stops early when it is not asked about that track", async () => {
    const c = chain(overcounted, 2000)
    const deciding = new Map([[ROOT, 1]])
    const found = await scanOngoing({ ...c, horizon: HORIZON, deciding, queued: [] })
    expect(found.ongoing.map((f) => f.index)).toEqual([1990, 1950])
    expect(c.reads).toHaveLength(2 * 64)
  })

  it("stops at the floor of an earlier scan", async () => {
    const c = chain(overcounted, 2000)
    const scan = { ...c, horizon: HORIZON, deciding: OVERCOUNT, queued: [] }
    const first = await scanOngoing(scan)
    c.reads.length = 0
    const next = await scanOngoing({ ...scan, floor: first.floor })
    expect(next.ongoing.map((f) => f.index)).toEqual([1990, 1950])
    expect(next.floor).toBe(1950)
    // It read down to the floor and to a referendum from before the horizon, and no further.
    expect(c.reads).toHaveLength(2 * 64)
  })
})

describe("the floor of a scan", () => {
  it("is the oldest ongoing referendum, once the scan has read down to index 0", async () => {
    const c = chain(overcounted, 2000)
    const found = await scanOngoing({ ...c, horizon: HORIZON, deciding: OVERCOUNT, queued: [] })
    expect(c.reads).toContain(0)
    expect(found.floor).toBe(1950)
  })

  it("is held down by an entry that is empty", async () => {
    const c = chain({ ...overcounted, 1200: undefined }, 2000)
    const found = await scanOngoing({ ...c, horizon: HORIZON, deciding: OVERCOUNT, queued: [] })
    expect(found.ongoing.map((r) => r.index)).not.toContain(1200)
    expect(found.floor).toBe(1200)
  })

  it("is held down by a referendum in a state that the portal does not know", async () => {
    const c = chain({ ...overcounted, 1300: { type: "Paused", value: 100 } }, 2000)
    const found = await scanOngoing({ ...c, horizon: HORIZON, deciding: OVERCOUNT, queued: [] })
    expect(found.ended.map((r) => r.index)).not.toContain(1300)
    expect(found.floor).toBe(1300)
  })

  it("is lowered to a queued referendum that is ongoing below what the scan read", async () => {
    const c = chain({ ...overcounted, 700: ongoing(ROOT, false) }, 2000)
    const found = await scanOngoing({
      ...c,
      horizon: HORIZON,
      deciding: OVERCOUNT,
      queued: [700],
      floor: 1950,
    })
    expect(c.reads).not.toContain(701)
    expect(found.floor).toBe(700)
  })

  it("is the count when nothing is ongoing", async () => {
    const c = chain(old(0, 49), 50)
    const found = await scanOngoing({ ...c, horizon: HORIZON, deciding: new Map(), queued: [] })
    expect(found.floor).toBe(50)
  })

  it("is not given by a scan that stopped on the counts", async () => {
    // The count was read before a referendum began deciding at 990, which then stood in for the
    // one that has been deciding at 300 since it left a queue. The scan did not reach that one.
    const referenda = { ...old(0, 799), 300: ongoing(ROOT, true), 990: ongoing(ROOT, true) }
    const c = chain(referenda, 1000)
    const stale = new Map([[ROOT, 1]])
    const first = await scanOngoing({ ...c, horizon: HORIZON, deciding: stale, queued: [] })
    expect(first.ongoing.map((f) => f.index)).toEqual([990])
    expect(first.floor).toBeUndefined()
    // So the next scan, which is told of both, is not kept from finding it.
    const scan = { ...c, horizon: HORIZON, deciding: new Map([[ROOT, 2]]), queued: [] }
    const next = await scanOngoing({ ...scan, floor: first.floor })
    expect(next.ongoing.map((f) => f.index)).toEqual([990, 300])
  })

  it("stays as it was given when the scan stopped on the counts", async () => {
    const c = chain({ ...old(0, 799), 990: ongoing(ROOT, true) }, 1000)
    const deciding = new Map([[ROOT, 1]])
    const found = await scanOngoing({ ...c, horizon: HORIZON, deciding, queued: [], floor: 100 })
    expect(Math.min(...c.reads)).toBeGreaterThan(100)
    expect(found.floor).toBe(100)
  })

  it("moves up when the scan has read down to it", async () => {
    const c = chain(overcounted, 2000)
    const scan = { ...c, horizon: HORIZON, deciding: OVERCOUNT, queued: [], floor: 1900 }
    const found = await scanOngoing(scan)
    expect(found.floor).toBe(1950)
  })

  it("does not end a scan that has not passed the horizon", async () => {
    // Nothing is ongoing, so the floor is the count. 900 to 999 ended after the horizon, and must
    // all be reported, since they may have ended in the last day.
    const c = chain(old(0, 899), 1000)
    const scan = { ...c, horizon: HORIZON, deciding: new Map(), queued: [], floor: 1000 }
    const found = await scanOngoing(scan)
    expect(found.ended.filter((e) => e.at >= HORIZON).map((e) => e.index)).toContain(900)
    expect(found.floor).toBe(1000)
  })

  it("does not end a scan above it, even past the horizon", async () => {
    // The floor is 300, where a referendum is deciding that left a queue lately.
    const c = chain({ ...old(0, 799), 300: ongoing(1, true) }, 1000)
    const scan = { ...c, horizon: HORIZON, deciding: OVERCOUNT, queued: [], floor: 300 }
    const found = await scanOngoing(scan)
    expect(found.ongoing.map((f) => f.index)).toEqual([300])
    expect(Math.min(...c.reads)).toBeGreaterThan(200)
  })

  it("still finds a referendum that was submitted after it", async () => {
    const c = chain({ ...overcounted, 2003: ongoing(ROOT, false) }, 2005)
    const scan = { ...c, horizon: HORIZON, deciding: OVERCOUNT, queued: [], floor: 1950 }
    const found = await scanOngoing(scan)
    expect(found.ongoing.map((f) => f.index)).toEqual([2003, 1990, 1950])
  })
})
