// `decodeCallData` and `reencodeCallData` of `src/chains.ts`, over a connection that is faked. The
// fake decodes with the codec that the client uses, against the bundled metadata.

import { fromHex, toHex } from "polkadot-api/utils"
import { describe, expect, it, vi } from "vitest"
import fixtures from "./fixtures.json"
import { callCodec } from "./offline"

vi.mock("polkadot-api/ws", async (original) => {
  const { callCodec } = await import("./offline")
  const api = {
    txFromCallData: async (bytes: Uint8Array) => {
      const codec = callCodec("assetHub")
      const decodedCall = codec.dec(bytes)
      return { decodedCall, getEncodedData: async () => codec.enc(decodedCall) }
    },
  }
  return {
    ...(await original<typeof import("polkadot-api/ws")>()),
    createWsClient: () => ({
      getFinalizedBlock: async () => ({}),
      getTypedApi: () => api,
      getUnsafeApi: () => api,
      switch: () => {},
      destroy: () => {},
    }),
  }
})

const { decodeCallData, reencodeCallData } = await import("../src/chains")

// A transfer on Polkadot Asset Hub, after the two bytes that begin a `System.remark`, and a view
// of the transfer alone. Read from the start of the buffer, the transfer is the text of the remark.
const TRANSFER = fromHex(fixtures.craftedTransfer)
const buffer = new Uint8Array([0, 0, ...TRANSFER])
const view = buffer.subarray(2)

describe("call data that is a view of part of a buffer", () => {
  it("is misread by the codec, which starts at the start of the buffer", () => {
    // What the functions guard against. If the codec stops doing this, they need not copy.
    expect(callCodec("assetHub").dec(view)).toMatchObject({
      type: "System",
      value: { type: "remark" },
    })
  })

  it("is decoded as the bytes in view", async () => {
    const decoded = await decodeCallData("assetHub", view)
    expect(decoded).toMatchObject({ type: "Balances", value: { type: "force_transfer" } })
    expect(decoded).toEqual(await decodeCallData("assetHub", TRANSFER))
  })

  it("is encoded again as the bytes in view", async () => {
    expect(toHex(await reencodeCallData("assetHub", view))).toBe(fixtures.craftedTransfer)
  })

  it("ends where the view ends", async () => {
    // The codec also reads past the end of a view, to the end of the buffer.
    const start = buffer.subarray(2, 12)
    await expect(decodeCallData("assetHub", start)).rejects.toThrow()
    await expect(reencodeCallData("assetHub", start)).rejects.toThrow()
  })

  it("may be a `Buffer`, of which `slice` gives another view", async () => {
    // A short `Buffer` is a view of part of a pool that Node shares between them.
    const pooled = Buffer.from(fixtures.craftedTransfer.slice(2), "hex")
    expect(pooled.buffer.byteLength).toBeGreaterThan(pooled.length)
    expect(await decodeCallData("assetHub", pooled)).toEqual(
      await decodeCallData("assetHub", TRANSFER),
    )
    expect(toHex(await reencodeCallData("assetHub", pooled))).toBe(fixtures.craftedTransfer)
  })

  it("is left as it was", async () => {
    await decodeCallData("assetHub", view)
    await reencodeCallData("assetHub", view)
    expect(toHex(view)).toBe(fixtures.craftedTransfer)
    expect(buffer.subarray(0, 2)).toEqual(new Uint8Array([0, 0]))
  })
})
