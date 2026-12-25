// Giving up a connection that is open but sends no block.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  closeClients,
  FIRST_BLOCK_MAX_MS,
  FIRST_BLOCK_MS,
  firstBlockWatch,
  getClient,
  resumeClients,
} from "../src/chains"

/** A client that never connects by itself, with what the portal gave it to report to. */
interface FakeClient {
  rpcs: string[]
  status: (status: { type: string }) => void
  block: () => void
  switch: ReturnType<typeof vi.fn>
}
const made = vi.hoisted(() => [] as FakeClient[])
vi.mock("polkadot-api/ws", () => ({
  WsEvent: { CONNECTING: "CONNECTING", CONNECTED: "CONNECTED", ERROR: "ERROR", CLOSE: "CLOSE" },
  createWsClient: (
    rpcs: string[],
    config: { onStatusChanged: (status: { type: string }) => void },
  ) => {
    let block = () => {}
    const finalized = new Promise<void>((resolve) => (block = resolve))
    const fake = { rpcs, status: config.onStatusChanged, block, switch: vi.fn() }
    made.push(fake)
    return { getFinalizedBlock: () => finalized, switch: fake.switch, destroy: () => {} }
  },
}))

describe("firstBlockWatch", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("changes the connection when it has been open too long without a block", () => {
    const change = vi.fn()
    const watch = firstBlockWatch(change)
    watch.connected(true)
    vi.advanceTimersByTime(FIRST_BLOCK_MS - 1)
    expect(change).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(change).toHaveBeenCalledTimes(1)
  })

  it("leaves a connection alone once the chain has sent a block", () => {
    const change = vi.fn()
    const watch = firstBlockWatch(change)
    watch.connected(true)
    vi.advanceTimersByTime(FIRST_BLOCK_MS - 1)
    watch.stop()
    vi.advanceTimersByTime(10 * FIRST_BLOCK_MAX_MS)
    expect(change).not.toHaveBeenCalled()
    // A connection that is made later is not watched either.
    watch.connected(true)
    vi.advanceTimersByTime(10 * FIRST_BLOCK_MAX_MS)
    expect(change).not.toHaveBeenCalled()
  })

  it("does not count the time that a connection takes to open", () => {
    const change = vi.fn()
    const watch = firstBlockWatch(change)
    watch.connected(false)
    vi.advanceTimersByTime(10 * FIRST_BLOCK_MAX_MS)
    expect(change).not.toHaveBeenCalled()
  })

  it("stops counting when the connection closes, and starts again with the next one", () => {
    const change = vi.fn()
    const watch = firstBlockWatch(change)
    watch.connected(true)
    vi.advanceTimersByTime(FIRST_BLOCK_MS - 1)
    watch.connected(false)
    vi.advanceTimersByTime(FIRST_BLOCK_MS)
    expect(change).not.toHaveBeenCalled()
    watch.connected(true)
    vi.advanceTimersByTime(FIRST_BLOCK_MS - 1)
    expect(change).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(change).toHaveBeenCalledTimes(1)
  })

  it("waits twice as long after every change, up to the longest wait", () => {
    const change = vi.fn()
    const watch = firstBlockWatch(change)
    const waits: number[] = []
    for (let i = 0; i < 4; i++) {
      watch.connected(true)
      const before = Date.now()
      const calls = change.mock.calls.length
      while (change.mock.calls.length === calls) vi.advanceTimersByTime(1_000)
      waits.push(Date.now() - before)
      watch.connected(false)
    }
    expect(waits).toEqual([3_000, 6_000, 12_000, FIRST_BLOCK_MAX_MS])
  })

  it("leaves the connection alone that follows the longest wait", () => {
    const change = vi.fn()
    const watch = firstBlockWatch(change)
    for (let i = 0; i < 4; i++) {
      watch.connected(true)
      vi.advanceTimersByTime(FIRST_BLOCK_MAX_MS)
      watch.connected(false)
    }
    expect(change).toHaveBeenCalledTimes(4)
    // A network this slow gets its block from the next connection, however long that takes.
    watch.connected(true)
    vi.advanceTimersByTime(100 * FIRST_BLOCK_MAX_MS)
    expect(change).toHaveBeenCalledTimes(4)
  })

  it("changes a connection once, however long it then stays open", () => {
    const change = vi.fn()
    const watch = firstBlockWatch(change)
    watch.connected(true)
    vi.advanceTimersByTime(10 * FIRST_BLOCK_MAX_MS)
    expect(change).toHaveBeenCalledTimes(1)
  })
})

describe("getClient", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    made.length = 0
  })
  afterEach(() => {
    closeClients()
    resumeClients()
    vi.useRealTimers()
  })

  it("gives up a connection that is open and sends no block", () => {
    getClient("collectives")
    const [client] = made
    client.status({ type: "CONNECTING" })
    vi.advanceTimersByTime(FIRST_BLOCK_MAX_MS)
    expect(client.switch).not.toHaveBeenCalled()
    client.status({ type: "CONNECTED" })
    vi.advanceTimersByTime(FIRST_BLOCK_MS)
    expect(client.switch).toHaveBeenCalledTimes(1)
  })

  it("leaves a connection alone once its chain has sent a block", async () => {
    getClient("collectives")
    const [client] = made
    client.status({ type: "CONNECTED" })
    client.block()
    await vi.advanceTimersByTimeAsync(FIRST_BLOCK_MAX_MS)
    expect(client.switch).not.toHaveBeenCalled()
  })

  it("stops watching when the connections are closed", () => {
    getClient("collectives")
    const [client] = made
    client.status({ type: "CONNECTED" })
    closeClients()
    vi.advanceTimersByTime(FIRST_BLOCK_MAX_MS)
    expect(client.switch).not.toHaveBeenCalled()
  })

  it("watches each chain on its own", () => {
    getClient("collectives")
    getClient("assetHub")
    const [collectives, assetHub] = made
    collectives.status({ type: "CONNECTED" })
    vi.advanceTimersByTime(FIRST_BLOCK_MS)
    expect(collectives.switch).toHaveBeenCalledTimes(1)
    expect(assetHub.switch).not.toHaveBeenCalled()
  })
})
