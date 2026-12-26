// The search for deposits and preimages, against stand-ins for the three chains that it reads.
// What it makes of the state is tested in `deposits.test.ts`. This checks what it reads, from
// which chain, and what it does when a chain cannot be read.

import { beforeEach, describe, expect, it, vi } from "vitest"
import { fromHex } from "polkadot-api/utils"

const ALICE = "13TRAXTALwNp5vApqwiE74fg8G8ypMyaF9TxRfs4RwrCwxUE"
const BOB = "16a357f5Sxab3V2ne4emGQvqJaCLeYpTMx3TCjnQhmJQ71DX"
const HASH_A = `0x${"a1".repeat(32)}`
const HASH_B = `0x${"b2".repeat(32)}`
const HASH_C = `0x${"c3".repeat(32)}`
// `System.remark` with one byte, which the first pallet and call of each chain are.
const REMARK = "0x0000042a"

type Entry<K, V> = { keyArgs: [K]; value: V }
interface FakeChain {
  referenda: Record<string, Entry<number, unknown>[]>
  statuses: Entry<string, unknown>[]
  oldStatuses: Entry<string, unknown>[]
  preimages: Map<string, Uint8Array>
  /** `Referenda.MetadataOf` of each referenda pallet. */
  metadata: Record<string, Entry<number, string>[]>
  /** `Whitelist.DeferredDispatch`: the block at which each deferral expires, by call hash. */
  deferred: Entry<string, number>[]
  /** The old format of preimage statuses cannot be read, though the runtime has it. */
  oldFormatFails?: boolean
  /** `Scheduler.Agenda`: the tasks of each block. */
  agenda: Entry<number, ({ call: unknown } | undefined)[]>[]
  fails?: boolean
  /** The chain never answers. */
  hangs?: boolean
  /** The runtime no longer has `Preimage.StatusFor`. */
  noOldFormat?: boolean
}

const fake = vi.hoisted(() => ({
  chains: {} as Record<string, FakeChain>,
  preimageReads: [] as string[],
  /** Hashes of the preimages whose read fails. */
  preimageFails: new Set<string>(),
  /** Hashes of the preimages whose read never answers. */
  preimageHangs: new Set<string>(),
  /** The chain and block of every read, as "chain@block". */
  reads: [] as string[],
  held: 0,
  released: 0,
}))

// The block that each stand-in chain reports as finalized.
const blockOf = (chain: string) => `0xblock-of-${chain}`

vi.mock("../src/chains", async (original) => {
  const stateOf = async (chain: string) => {
    if (fake.chains[chain].hangs) await new Promise(() => {})
    if (fake.chains[chain].fails) throw new Error("No connection")
    return fake.chains[chain]
  }
  const api = (chain: string) => {
    // The state of the chain for a read, which is noted with the block that it asks for.
    const state = async (options?: { at?: string }) => {
      fake.reads.push(`${chain}@${options?.at}`)
      return stateOf(chain)
    }
    type At = { at?: string }
    const pallet = (name: string) => ({
      ReferendumInfoFor: {
        getEntries: async (at?: At) => (await state(at)).referenda[name] ?? [],
      },
      MetadataOf: { getEntries: async (at?: At) => (await state(at)).metadata[name] ?? [] },
    })
    return {
      getStaticApis: async () => ({
        compat: {
          query: {
            Preimage: { StatusFor: { isCompatible: () => !fake.chains[chain].noOldFormat } },
          },
        },
      }),
      query: {
        // Collectives has no whitelist pallet.
        ...(chain === "collectives"
          ? {}
          : {
              Whitelist: {
                DeferredDispatch: { getEntries: async (at?: At) => (await state(at)).deferred },
              },
            }),
        Referenda: pallet("Referenda"),
        FellowshipReferenda: pallet("FellowshipReferenda"),
        AmbassadorReferenda: pallet("AmbassadorReferenda"),
        Scheduler: { Agenda: { getEntries: async (at?: At) => (await state(at)).agenda } },
        Preimage: {
          RequestStatusFor: { getEntries: async (at?: At) => (await state(at)).statuses },
          StatusFor: {
            getEntries: async (at?: At) => {
              const found = await state(at)
              if (found.noOldFormat) throw new Error("No such storage item")
              if (found.oldFormatFails) throw new Error("Request failed")
              return found.oldStatuses
            },
          },
          PreimageFor: {
            getValue: async ([hash, len]: [string, number], at?: At) => {
              fake.preimageReads.push(`${chain}:${hash}:${len}`)
              const found = await state(at)
              if (fake.preimageFails.has(hash)) throw new Error("Request failed")
              if (fake.preimageHangs.has(hash)) await new Promise(() => {})
              return found.preimages.get(hash)
            },
          },
        },
      },
    }
  }
  return {
    ...(await original<typeof import("../src/chains")>()),
    ...(await import("./offline")),
    holdClients: () => {
      fake.held++
      return () => fake.released++
    },
    assetHubApi: (network: string) => api(network === "kusama" ? "kusamaAssetHub" : "assetHub"),
    collectivesApi: () => api("collectives"),
    // Without this, the search would ask a live chain for its finalized block.
    getClient: (chain: string) => ({
      getFinalizedBlock: async () => {
        await stateOf(chain)
        return { hash: blockOf(chain) }
      },
    }),
  }
})

const { loadDeposits } = await import("../src/gov/deposits")

const empty = (): FakeChain => ({
  referenda: {},
  statuses: [],
  oldStatuses: [],
  preimages: new Map(),
  metadata: {},
  agenda: [],
  deferred: [],
})
const unrequested = (hash: string, who: string, len = 4): Entry<string, unknown> => ({
  keyArgs: [hash],
  value: { type: "Unrequested", value: { ticket: [who, 5n], len } },
})
const ongoing = (index: number, proposal: unknown): Entry<number, unknown> => ({
  keyArgs: [index],
  value: { type: "Ongoing", value: { proposal } },
})

beforeEach(() => {
  fake.chains = { assetHub: empty(), collectives: empty(), kusamaAssetHub: empty() }
  fake.preimageReads = []
  fake.preimageFails = new Set()
  fake.preimageHangs = new Set()
  fake.reads = []
  fake.held = 0
  fake.released = 0
})

describe("loadDeposits", () => {
  it("reads refunds and preimages of each chain, and decodes the account's own", async () => {
    fake.chains.assetHub.referenda.Referenda = [
      {
        keyArgs: [7],
        value: { type: "Rejected", value: [100, undefined, { who: ALICE, amount: 10n }] },
      },
    ]
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_B, BOB)]
    fake.chains.assetHub.preimages.set(HASH_A, fromHex(REMARK))
    fake.chains.collectives.referenda.FellowshipReferenda = [
      {
        keyArgs: [3],
        value: { type: "Approved", value: [100, { who: ALICE, amount: 2n }, undefined] },
      },
    ]
    // The Ambassador Program's deposits are not looked for.
    fake.chains.collectives.referenda.AmbassadorReferenda = [
      {
        keyArgs: [4],
        value: { type: "Approved", value: [100, { who: ALICE, amount: 2n }, undefined] },
      },
    ]
    fake.chains.kusamaAssetHub.oldStatuses = [
      {
        keyArgs: [HASH_C],
        value: { type: "Unrequested", value: { deposit: [ALICE, 9n], len: 4 } },
      },
    ]

    const found = await loadDeposits([ALICE])
    expect(found.accounts.map((a) => a.chain)).toEqual([
      "assetHub",
      "collectives",
      "kusamaAssetHub",
    ])
    expect(found.unread).toEqual([])
    const [hub, collectives, kusama] = found.accounts
    expect(hub.refunds.map((r) => [r.kind, r.body, r.index, r.amount])).toEqual([
      ["decision", "open", 7, 10n],
    ])
    expect(hub.preimages.map((p) => p.hash)).toEqual([HASH_A])
    expect(hub.preimages[0].call).toMatchObject({ pallet: "System", name: "remark" })
    expect(hub.preimages[0].uses).toEqual([])
    expect(collectives.refunds.map((r) => [r.kind, r.body, r.index])).toEqual([
      ["submission", "fellowship", 3],
    ])
    expect(kusama.preimages.map((p) => [p.hash, p.amount, p.call])).toEqual([[HASH_C, 9n, null]])
    // Only the account's own preimages are read, each from its own chain.
    expect(fake.preimageReads).toEqual([`assetHub:${HASH_A}:4`, `kusamaAssetHub:${HASH_C}:4`])
    expect(fake.held).toBe(1)
    expect(fake.released).toBe(1)
  })

  it("marks a preimage that an open referendum of any body or chain needs", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_B, ALICE)]
    fake.chains.assetHub.referenda.Referenda = [
      ongoing(11, { type: "Lookup", value: { hash: HASH_A, len: 4 } }),
    ]
    fake.chains.assetHub.preimages.set(HASH_A, fromHex(REMARK))
    // An inline call on Collectives that contains the hash of the second preimage.
    fake.chains.collectives.referenda.AmbassadorReferenda = [
      ongoing(2, { type: "Inline", value: new Uint8Array([1, ...fromHex(HASH_B), 2]) }),
    ]

    const [hub] = (await loadDeposits([ALICE])).accounts
    expect(hub.preimages.map((p) => [p.hash, p.uses])).toEqual([
      [HASH_A, [{ chain: "assetHub", body: "open", index: 11, how: "proposal" }]],
      [HASH_B, [{ chain: "collectives", body: "ambassador", index: 2, how: "named" }]],
    ])
  })

  it("marks a preimage that a call in the scheduler names, reading that call by hash", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_B, ALICE)]
    // The scheduled call is preimage C, which names preimage A. Preimage B is a scheduled call
    // itself, which the scheduler holds a request for.
    fake.chains.assetHub.agenda = [
      {
        keyArgs: [900],
        value: [
          undefined,
          { call: { type: "Lookup", value: { hash: HASH_C, len: 34 } } },
          { call: { type: "Lookup", value: { hash: HASH_B, len: 4 } } },
        ],
      },
    ]
    fake.chains.assetHub.preimages.set(HASH_C, new Uint8Array([7, ...fromHex(HASH_A), 8]))
    const [hub] = (await loadDeposits([ALICE])).accounts
    expect(hub.preimages.map((p) => [p.hash, p.uses])).toEqual([
      [HASH_A, [{ chain: "assetHub", body: "scheduler", index: 900, how: "named" }]],
      [HASH_B, []],
    ])
  })

  it("marks the description of an open referendum, and not of one that has ended", async () => {
    fake.chains.collectives.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_B, ALICE)]
    fake.chains.collectives.referenda.FellowshipReferenda = [
      ongoing(11, { type: "Inline", value: new Uint8Array([1]) }),
      { keyArgs: [10], value: { type: "Approved", value: [100, undefined, undefined] } },
    ]
    fake.chains.collectives.metadata.FellowshipReferenda = [
      { keyArgs: [11], value: HASH_A },
      { keyArgs: [10], value: HASH_B },
    ]
    const [collectives] = (await loadDeposits([ALICE])).accounts
    expect(collectives.preimages.map((p) => [p.hash, p.uses])).toEqual([
      [HASH_A, [{ chain: "collectives", body: "fellowship", index: 11, how: "metadata" }]],
      [HASH_B, []],
    ])
  })

  it("reads a call named by its hash alone, with the length that the chain records", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_C, BOB, 34)]
    // The call of the referendum is preimage C, which names preimage A.
    fake.chains.assetHub.referenda.Referenda = [
      ongoing(11, { type: "Legacy", value: { hash: HASH_C } }),
    ]
    fake.chains.assetHub.preimages.set(HASH_C, new Uint8Array([7, ...fromHex(HASH_A), 8]))
    const [hub] = (await loadDeposits([ALICE])).accounts
    expect(hub.preimages[0].uses).toEqual([
      { chain: "assetHub", body: "open", index: 11, how: "named" },
    ])
    expect(fake.preimageReads).toContain(`assetHub:${HASH_C}:34`)
  })

  it("marks a preimage that waits to be dispatched once it is whitelisted", async () => {
    fake.chains.kusamaAssetHub.statuses = [unrequested(HASH_A, ALICE)]
    fake.chains.kusamaAssetHub.deferred = [{ keyArgs: [HASH_A], value: 7_000 }]
    const [kusama] = (await loadDeposits([ALICE])).accounts
    expect(kusama.preimages[0].uses).toEqual([
      { chain: "kusamaAssetHub", body: "whitelist", index: 7_000, how: "deferred" },
    ])
  })

  it("marks a preimage that a call names through another preimage, on another chain", async () => {
    // A Fellowship referendum names preimage C of Asset Hub, which names preimage A.
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_C, BOB, 34)]
    fake.chains.assetHub.preimages.set(HASH_C, new Uint8Array([7, ...fromHex(HASH_A), 8]))
    fake.chains.collectives.referenda.FellowshipReferenda = [
      ongoing(3, { type: "Inline", value: new Uint8Array([1, ...fromHex(HASH_C)]) }),
    ]
    const [hub] = (await loadDeposits([ALICE])).accounts
    expect(hub.preimages[0].uses).toEqual([
      { chain: "collectives", body: "fellowship", index: 3, how: "named" },
    ])
  })

  it("marks a preimage that a deferred dispatch names through its call", async () => {
    // The dispatch of preimage C is deferred, and C names preimage A.
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_C, BOB, 34)]
    fake.chains.assetHub.preimages.set(HASH_C, new Uint8Array([7, ...fromHex(HASH_A), 8]))
    fake.chains.assetHub.deferred = [{ keyArgs: [HASH_C], value: 7_000 }]
    const [hub] = (await loadDeposits([ALICE])).accounts
    expect(hub.preimages[0].uses).toEqual([
      { chain: "assetHub", body: "whitelist", index: 7_000, how: "named" },
    ])
  })

  it("marks a preimage named by a scheduled call that is itself named by hash alone", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_C, BOB, 34)]
    fake.chains.assetHub.preimages.set(HASH_C, new Uint8Array([7, ...fromHex(HASH_A), 8]))
    fake.chains.assetHub.agenda = [
      { keyArgs: [900], value: [undefined, { call: { type: "Legacy", value: { hash: HASH_C } } }] },
    ]
    const [hub] = (await loadDeposits([ALICE])).accounts
    expect(hub.preimages[0].uses).toEqual([
      { chain: "assetHub", body: "scheduler", index: 900, how: "named" },
    ])
  })

  it("marks the call of an open referendum whose preimage is not on chain", async () => {
    fake.chains.kusamaAssetHub.statuses = [unrequested(HASH_A, ALICE)]
    fake.chains.kusamaAssetHub.referenda.Referenda = [
      ongoing(5, { type: "Lookup", value: { hash: HASH_A, len: 4 } }),
    ]
    const found = await loadDeposits([ALICE])
    const [kusama] = found.accounts
    expect(kusama.preimages[0].uses).toEqual([
      { chain: "kusamaAssetHub", body: "open", index: 5, how: "proposal" },
    ])
    expect(kusama.preimages[0].call).toBeNull()
    // What the referendum would dispatch is unknown, so what it names is too.
    expect(found.unknown).toEqual([{ chain: "kusamaAssetHub", body: "open", index: 5 }])
  })

  it("says of no call that its content is unknown when all of it is read", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_C, BOB)]
    fake.chains.assetHub.preimages.set(HASH_C, fromHex(REMARK))
    fake.chains.assetHub.referenda.Referenda = [
      ongoing(11, { type: "Lookup", value: { hash: HASH_C, len: 4 } }),
      ongoing(12, { type: "Inline", value: new Uint8Array([1, ...fromHex(HASH_C)]) }),
    ]
    expect((await loadDeposits([ALICE])).unknown).toEqual([])
  })

  it("fails if the call of an open referendum is on chain and cannot be read", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_C, BOB)]
    fake.chains.assetHub.referenda.Referenda = [
      ongoing(11, { type: "Lookup", value: { hash: HASH_C, len: 4 } }),
    ]
    fake.preimageFails.add(HASH_C)
    await expect(loadDeposits([ALICE])).rejects.toThrow("Request failed")
    expect(fake.released).toBe(1)
  })

  it("fails if a preimage that a call names cannot be read", async () => {
    // Preimage C may name the account's preimage A. Unread, it must not pass for naming nothing.
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_C, BOB, 34)]
    fake.chains.collectives.referenda.FellowshipReferenda = [
      ongoing(3, { type: "Inline", value: new Uint8Array([1, ...fromHex(HASH_C)]) }),
    ]
    fake.preimageFails.add(HASH_C)
    await expect(loadDeposits([ALICE])).rejects.toThrow("Request failed")
    expect(fake.released).toBe(1)
  })

  it("fails if a preimage that a call names is not read in time", async () => {
    vi.useFakeTimers()
    try {
      fake.chains.assetHub.statuses = [unrequested(HASH_C, BOB, 34)]
      fake.chains.collectives.referenda.FellowshipReferenda = [
        ongoing(3, { type: "Inline", value: new Uint8Array([1, ...fromHex(HASH_C)]) }),
      ]
      fake.preimageHangs.add(HASH_C)
      const search = loadDeposits([ALICE])
      const outcome = expect(search).rejects.toThrow("A preimage on Asset Hub was not read in time")
      await vi.advanceTimersByTimeAsync(20_000)
      await outcome
    } finally {
      vi.useRealTimers()
    }
  })

  it("reads a preimage that a call names however long it is", async () => {
    fake.chains.assetHub.statuses = [
      unrequested(HASH_A, ALICE),
      unrequested(HASH_C, BOB, 2_000_000),
    ]
    fake.chains.assetHub.preimages.set(HASH_C, new Uint8Array([7, ...fromHex(HASH_A), 8]))
    fake.chains.assetHub.referenda.Referenda = [
      ongoing(11, { type: "Inline", value: new Uint8Array([1, ...fromHex(HASH_C)]) }),
    ]
    const [hub] = (await loadDeposits([ALICE])).accounts
    expect(fake.preimageReads).toContain(`assetHub:${HASH_C}:2000000`)
    expect(hub.preimages[0].uses).toEqual([
      { chain: "assetHub", body: "open", index: 11, how: "named" },
    ])
  })

  it("does not read an account's own preimage that is too long to show", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE, 2_000_000)]
    const [hub] = (await loadDeposits([ALICE])).accounts
    expect(hub.preimages[0].call).toBeNull()
    expect(fake.preimageReads).toEqual([])
  })

  it("reads everything of a chain at the block that was finalized when it began", async () => {
    for (const chain of ["assetHub", "collectives", "kusamaAssetHub"]) {
      fake.chains[chain].statuses = [unrequested(HASH_A, ALICE), unrequested(HASH_C, BOB, 34)]
      fake.chains[chain].preimages.set(HASH_A, fromHex(REMARK))
      fake.chains[chain].preimages.set(HASH_C, new Uint8Array([7, ...fromHex(HASH_B), 8]))
    }
    // A call by lookup, and one that names a preimage, so that preimages are read too.
    fake.chains.assetHub.referenda.Referenda = [
      ongoing(11, { type: "Lookup", value: { hash: HASH_C, len: 34 } }),
    ]
    fake.chains.collectives.referenda.FellowshipReferenda = [
      ongoing(3, { type: "Inline", value: new Uint8Array([1, ...fromHex(HASH_C)]) }),
    ]
    await loadDeposits([ALICE])
    expect(fake.preimageReads.length).toBeGreaterThan(3)
    expect([...new Set(fake.reads)].sort()).toEqual([
      `assetHub@${blockOf("assetHub")}`,
      `collectives@${blockOf("collectives")}`,
      `kusamaAssetHub@${blockOf("kusamaAssetHub")}`,
    ])
  })

  it("dates what it found from before the reads", async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_000_000)
      fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE)]
      fake.chains.kusamaAssetHub.hangs = true
      const search = loadDeposits([ALICE])
      await vi.advanceTimersByTimeAsync(30_000)
      expect((await search).loadedAt).toBe(1_000_000)
    } finally {
      vi.useRealTimers()
    }
  })

  it("fails as a whole if a chain of Polkadot cannot be read, and frees connections", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE)]
    fake.chains.collectives.fails = true
    await expect(loadDeposits([ALICE])).rejects.toThrow("No connection")
    expect(fake.held).toBe(1)
    expect(fake.released).toBe(1)

    fake.chains.collectives.fails = false
    fake.chains.assetHub.fails = true
    await expect(loadDeposits([ALICE])).rejects.toThrow("No connection")
  })

  it("goes on without Kusama if it cannot be read, and says so", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE)]
    fake.chains.kusamaAssetHub.statuses = [unrequested(HASH_B, ALICE)]
    fake.chains.kusamaAssetHub.fails = true
    const found = await loadDeposits([ALICE])
    expect(found.unread).toEqual(["kusamaAssetHub"])
    expect(found.accounts.map((a) => a.chain)).toEqual(["assetHub"])
  })

  it("stops waiting for Kusama after half a minute, and for Polkadot after a minute", async () => {
    vi.useFakeTimers()
    try {
      fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE)]
      fake.chains.kusamaAssetHub.hangs = true
      const search = loadDeposits([ALICE])
      await vi.advanceTimersByTimeAsync(30_000)
      expect((await search).unread).toEqual(["kusamaAssetHub"])

      fake.chains.collectives.hangs = true
      const failing = loadDeposits([ALICE])
      const outcome = expect(failing).rejects.toThrow("Collectives did not answer in time")
      await vi.advanceTimersByTimeAsync(60_000)
      await outcome
    } finally {
      vi.useRealTimers()
    }
  })

  it("reads a chain whose runtime no longer has the old format of preimage statuses", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE)]
    fake.chains.assetHub.noOldFormat = true
    const [hub] = (await loadDeposits([ALICE])).accounts
    expect(hub.preimages.map((p) => p.hash)).toEqual([HASH_A])
  })

  it("fails if the old format is there and cannot be read", async () => {
    fake.chains.assetHub.statuses = [unrequested(HASH_A, ALICE)]
    fake.chains.assetHub.oldFormatFails = true
    await expect(loadDeposits([ALICE])).rejects.toThrow("Request failed")
  })
})
