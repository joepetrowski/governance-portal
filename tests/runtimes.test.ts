// Loading the runtime of old blocks once for each runtime, however many blocks are read at once.

import { describe, expect, it } from "vitest"
import { runtimeLoader } from "../src/gov/history"

/** A promise with the functions that settle it. */
function deferred() {
  let resolve!: () => void
  let reject!: (e: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * A chain on which each block has the code that `codes` says, and a record of the blocks whose
 * runtimes were loaded. A load is done when the test settles it.
 */
function chain(codes: Record<string, string>) {
  const loads: { block: string; resolve: () => void; reject: (e: Error) => void }[] = []
  const loaded = runtimeLoader(
    async (block) => {
      if (!(block in codes)) throw new Error(`No code hash for block ${block}`)
      return codes[block]
    },
    (block) => {
      const { promise, resolve, reject } = deferred()
      loads.push({ block, resolve, reject })
      return promise
    },
  )
  return { loads, loaded }
}

/** Lets the promises that are ready run. */
const settle = () => new Promise((resolve) => setTimeout(resolve))

describe("runtimeLoader", () => {
  it("loads a runtime once for blocks that are read at the same time", async () => {
    const { loads, loaded } = chain({ a: "0x01", b: "0x01", c: "0x01" })
    const all = Promise.all([loaded("a"), loaded("b"), loaded("c")])
    await settle()
    expect(loads.map((l) => l.block)).toEqual(["a"])
    loads[0].resolve()
    await all
  })

  it("makes a block wait for the runtime that another block is loading", async () => {
    const { loads, loaded } = chain({ a: "0x01", b: "0x01" })
    let done = false
    void loaded("a")
    const second = loaded("b").then(() => (done = true))
    await settle()
    expect(done).toBe(false)
    loads[0].resolve()
    await second
    expect(done).toBe(true)
  })

  it("loads each runtime of blocks with different code", async () => {
    const { loads, loaded } = chain({ a: "0x01", b: "0x02", c: "0x01", d: "0x03" })
    const all = Promise.all(["a", "b", "c", "d"].map(loaded))
    await settle()
    expect(loads.map((l) => l.block)).toEqual(["a", "b", "d"])
    loads.forEach((l) => l.resolve())
    await all
  })

  it("does not load again a runtime that was loaded before", async () => {
    const { loads, loaded } = chain({ a: "0x01", b: "0x01" })
    const first = loaded("a")
    await settle()
    loads[0].resolve()
    await first
    await loaded("b")
    expect(loads).toHaveLength(1)
  })

  it("fails every block that waited for a load that failed", async () => {
    const { loads, loaded } = chain({ a: "0x01", b: "0x01" })
    const both = Promise.allSettled([loaded("a"), loaded("b")])
    await settle()
    loads[0].reject(new Error("The node does not keep state that old"))
    expect((await both).map((r) => r.status)).toEqual(["rejected", "rejected"])
  })

  it("tries again after a load that failed", async () => {
    const { loads, loaded } = chain({ a: "0x01", b: "0x01" })
    const first = loaded("a")
    await settle()
    loads[0].reject(new Error("Timed out"))
    await expect(first).rejects.toThrow("Timed out")
    const second = loaded("b")
    await settle()
    expect(loads.map((l) => l.block)).toEqual(["a", "b"])
    loads[1].resolve()
    await second
  })

  it("fails a block whose code hash cannot be read, and loads nothing for it", async () => {
    const { loads, loaded } = chain({})
    await expect(loaded("a")).rejects.toThrow("No code hash")
    expect(loads).toEqual([])
  })
})
