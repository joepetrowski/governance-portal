// Remembering how far down the scan for ongoing referenda has to read, between visits.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const SHOWN = new Set([0, 1, 10])
const KEY = "scanFloors.v1"

/** A stand-in for the browser's storage, which can be made to refuse. */
function storage() {
  const items = new Map<string, string>()
  const state = { items, refuses: false }
  const refuse = () => {
    if (state.refuses) throw new Error("Storage is not available")
  }
  const localStorage = {
    getItem: (key: string) => (refuse(), items.get(key) ?? null),
    setItem: (key: string, value: string) => (refuse(), void items.set(key, value)),
  }
  vi.stubGlobal("window", { localStorage })
  return state
}

/** The module as a new visit loads it: with nothing in memory. */
const visit = async () => {
  vi.resetModules()
  return import("../src/gov/floors")
}

describe("floors", () => {
  let store: ReturnType<typeof storage>
  beforeEach(() => {
    store = storage()
  })
  afterEach(() => vi.unstubAllGlobals())

  it("knows no floor before a scan has given one", async () => {
    const { knownFloor } = await visit()
    expect(knownFloor("polkadot", SHOWN, 2000)).toBeUndefined()
  })

  it("remembers a floor for the scans that follow, on a later visit too", async () => {
    const first = await visit()
    first.rememberFloor("kusama", SHOWN, 703)
    expect(first.knownFloor("kusama", SHOWN, 707)).toBe(703)
    const later = await visit()
    expect(later.knownFloor("kusama", SHOWN, 710)).toBe(703)
  })

  it("keeps the floors of the networks apart", async () => {
    const { knownFloor, rememberFloor } = await visit()
    rememberFloor("kusama", SHOWN, 703)
    rememberFloor("polkadot", SHOWN, 1975)
    const later = await visit()
    expect(later.knownFloor("polkadot", SHOWN, 2000)).toBe(1975)
    expect(later.knownFloor("kusama", SHOWN, 2000)).toBe(703)
    expect(knownFloor("polkadot", SHOWN, 2000)).toBe(1975)
  })

  it("does not use a floor for other tracks than those it was found for", async () => {
    const { rememberFloor } = await visit()
    rememberFloor("polkadot", SHOWN, 1975)
    const later = await visit()
    expect(later.knownFloor("polkadot", new Set([0, 1, 10, 33]), 2000)).toBeUndefined()
    // The order in which the tracks are given makes no difference.
    expect(later.knownFloor("polkadot", [10, 1, 0], 2000)).toBe(1975)
  })

  it("takes the newest floor, also when it is lower", async () => {
    const { knownFloor, rememberFloor } = await visit()
    rememberFloor("polkadot", SHOWN, 1975)
    rememberFloor("polkadot", SHOWN, 1960)
    expect(knownFloor("polkadot", SHOWN, 2000)).toBe(1960)
    expect((await visit()).knownFloor("polkadot", SHOWN, 2000)).toBe(1960)
  })

  it("ignores a stored value that cannot be a floor of the chain", async () => {
    for (const value of [2001, -1, 12.5, "1975", null, [1975]]) {
      store.items.set(KEY, JSON.stringify({ "polkadot:0,1,10": value }))
      const { knownFloor } = await visit()
      expect(knownFloor("polkadot", SHOWN, 2000), JSON.stringify(value)).toBeUndefined()
    }
    // A floor may be the count itself, when nothing was ongoing.
    store.items.set(KEY, JSON.stringify({ "polkadot:0,1,10": 2000 }))
    expect((await visit()).knownFloor("polkadot", SHOWN, 2000)).toBe(2000)
  })

  it("ignores storage that does not hold what it stored", async () => {
    for (const text of ["not JSON", "null", "7", '"text"']) {
      store.items.set(KEY, text)
      const { knownFloor, rememberFloor } = await visit()
      expect(knownFloor("polkadot", SHOWN, 2000), text).toBeUndefined()
      // And stores over it.
      rememberFloor("polkadot", SHOWN, 1975)
      expect((await visit()).knownFloor("polkadot", SHOWN, 2000), text).toBe(1975)
    }
  })

  it("keeps the floor for the visit when storage refuses", async () => {
    store.refuses = true
    const { knownFloor, rememberFloor } = await visit()
    expect(knownFloor("polkadot", SHOWN, 2000)).toBeUndefined()
    rememberFloor("polkadot", SHOWN, 1975)
    expect(knownFloor("polkadot", SHOWN, 2000)).toBe(1975)
  })

  it("works outside a browser, and stores nothing there", async () => {
    vi.unstubAllGlobals()
    const { knownFloor, rememberFloor } = await visit()
    rememberFloor("polkadot", SHOWN, 1975)
    expect(knownFloor("polkadot", SHOWN, 2000)).toBe(1975)
    expect((await visit()).knownFloor("polkadot", SHOWN, 2000)).toBeUndefined()
  })
})
