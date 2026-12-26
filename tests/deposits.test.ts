// The deposits and preimages that an account can take back, on hand-built chain state. The
// expectations follow `take_decision_deposit` and `refund_submission_deposit` in
// `pallet-referenda`, and `do_unnote_preimage` and `do_ensure_updated` in `pallet-preimage`.

import { describe, expect, it, vi } from "vitest"
import { fromHex, toHex } from "polkadot-api/utils"
import type { Cleanup } from "../src/gov/cleanup"
import {
  type AccountDeposits,
  type ChainState,
  depositsOf,
  depositsTx,
  endangers,
  FRESH_MS,
  type FoundPreimage,
  type Item,
  listed,
  MAX_ITEMS,
  type Noted,
  type OldPreimageStatus,
  openIn,
  type PendingCall,
  preimagesIn,
  type PreimageStatus,
  proposalHash,
  type ReferendumEntry,
  holderLabel,
  isFresh,
  lengthsIn,
  refundsIn,
  sameOwner,
  taken,
  tickedByDefault,
  type Use,
  unknownIn,
  unknownNote,
  usesOf,
  warnings,
  withNamed,
} from "../src/gov/deposits"
import fixtures from "./fixtures.json"
import { decodeCallData, encodeCallData, isRuntimeCall } from "./offline"

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
  holdClients: () => () => {},
}))

const { decodeCall, effects } = await import("../src/gov/decode")

const ALICE = "13TRAXTALwNp5vApqwiE74fg8G8ypMyaF9TxRfs4RwrCwxUE"
// The same account as `ALICE`, as a wallet writes it, with the generic prefix.
const ALICE_GENERIC = "5EX82CC6VA7LePAJtJfDxuqXGe9L84RSAejUGNshsrpgmTsV"
const BOB = "16a357f5Sxab3V2ne4emGQvqJaCLeYpTMx3TCjnQhmJQ71DX"

const HASH_A = `0x${"a1".repeat(32)}`
const HASH_B = `0x${"b2".repeat(32)}`
const HASH_C = `0x${"c3".repeat(32)}`

const deposit = (who: string, amount: bigint) => ({ who, amount })
const ended = (
  index: number,
  type: string,
  submission?: { who: string; amount: bigint },
  decision?: { who: string; amount: bigint },
): ReferendumEntry => ({ index, info: { type, value: [100, submission, decision] } })
const ongoing = (index: number, proposal: unknown, decision = true): ReferendumEntry => ({
  index,
  info: {
    type: "Ongoing",
    value: {
      proposal,
      submission_deposit: deposit(ALICE, 1n),
      decision_deposit: decision ? deposit(ALICE, 10n) : undefined,
    },
  },
})
const lookup = (hash: string, len = 40) => ({ type: "Lookup", value: { hash, len } })

describe("refundsIn", () => {
  it("refunds a decision deposit however the referendum ended, unless it was killed", () => {
    const entries = [
      ended(1, "Approved", undefined, deposit(ALICE, 10n)),
      ended(2, "Rejected", undefined, deposit(ALICE, 20n)),
      ended(3, "Cancelled", undefined, deposit(BOB, 30n)),
      ended(4, "TimedOut", undefined, deposit(ALICE, 40n)),
      { index: 5, info: { type: "Killed", value: 100 } },
    ]
    expect(refundsIn("open", entries)).toEqual([
      { kind: "decision", body: "open", index: 4, outcome: "timedOut", who: ALICE, amount: 40n },
      { kind: "decision", body: "open", index: 3, outcome: "canceled", who: BOB, amount: 30n },
      { kind: "decision", body: "open", index: 2, outcome: "rejected", who: ALICE, amount: 20n },
      { kind: "decision", body: "open", index: 1, outcome: "approved", who: ALICE, amount: 10n },
    ])
  })

  it("refunds a submission deposit only of an approved or canceled referendum", () => {
    const entries = [
      ended(1, "Approved", deposit(ALICE, 1n)),
      ended(2, "Rejected", deposit(ALICE, 1n)),
      ended(3, "Cancelled", deposit(ALICE, 1n)),
      ended(4, "TimedOut", deposit(ALICE, 1n)),
    ]
    expect(refundsIn("fellowship", entries).map((r) => [r.kind, r.body, r.index])).toEqual([
      ["submission", "fellowship", 3],
      ["submission", "fellowship", 1],
    ])
  })

  it("gives both deposits of one referendum, and none that is already taken", () => {
    const entries = [
      ended(7, "Approved", deposit(ALICE, 1n), deposit(BOB, 10n)),
      ended(8, "Approved"),
    ]
    expect(refundsIn("open", entries).map((r) => [r.kind, r.index, r.who])).toEqual([
      ["decision", 7, BOB],
      ["submission", 7, ALICE],
    ])
  })

  it("leaves out a deposit of nothing", () => {
    expect(
      refundsIn("fellowship", [ended(7, "Approved", deposit(ALICE, 0n), deposit(BOB, 0n))]),
    ).toEqual([])
  })

  it("refunds nothing of a referendum that is open, or in a state it does not know", () => {
    expect(
      refundsIn("open", [
        ongoing(9, lookup(HASH_A)),
        { index: 10, info: { type: "Paused", value: [100, deposit(ALICE, 1n), undefined] } },
      ]),
    ).toEqual([])
  })
})

describe("preimagesIn", () => {
  const unrequested = (who: string, amount: bigint, len = 40): PreimageStatus => ({
    type: "Unrequested",
    value: { ticket: [who, amount], len },
  })

  it("gives a preimage that nothing has requested, to be removed", () => {
    expect(preimagesIn([{ hash: HASH_A, status: unrequested(ALICE, 5n) }], [])).toEqual([
      { hash: HASH_A, len: 40, who: ALICE, amount: 5n, requested: false },
    ])
  })

  it("gives a requested preimage that holds a deposit, to be kept on chain", () => {
    const status: PreimageStatus = {
      type: "Requested",
      value: { maybe_ticket: [ALICE, 5n], count: 1, maybe_len: 40 },
    }
    expect(preimagesIn([{ hash: HASH_A, status }], [])).toEqual([
      { hash: HASH_A, len: 40, who: ALICE, amount: 5n, requested: true },
    ])
  })

  it("gives a requested preimage that holds a deposit even if its length is not recorded", () => {
    const status: PreimageStatus = {
      type: "Requested",
      value: { maybe_ticket: [ALICE, 5n], count: 1 },
    }
    expect(preimagesIn([{ hash: HASH_A, status }], [])).toEqual([
      { hash: HASH_A, len: null, who: ALICE, amount: 5n, requested: true },
    ])
  })

  it("leaves out a requested preimage with no deposit, which only the manager may remove", () => {
    const status: PreimageStatus = { type: "Requested", value: { count: 2, maybe_len: 40 } }
    expect(preimagesIn([{ hash: HASH_A, status }], [])).toEqual([])
  })

  it("gives the preimages of the old format that the call can convert and then clear", () => {
    const old: { hash: string; status: OldPreimageStatus }[] = [
      { hash: HASH_A, status: { type: "Unrequested", value: { deposit: [ALICE, 5n], len: 9 } } },
      {
        hash: HASH_B,
        status: { type: "Requested", value: { deposit: [BOB, 6n], count: 1, len: 8 } },
      },
      // Converts to a status with no deposit, which its owner may not clear.
      { hash: HASH_C, status: { type: "Requested", value: { deposit: [BOB, 7n], count: 1 } } },
      { hash: HASH_C, status: { type: "Requested", value: { count: 1, len: 8 } } },
    ]
    expect(preimagesIn([], old)).toEqual([
      { hash: HASH_A, len: 9, who: ALICE, amount: 5n, requested: false },
      { hash: HASH_B, len: 8, who: BOB, amount: 6n, requested: true },
    ])
  })
})

describe("openIn and proposalHash", () => {
  it("gives the open referenda with their proposals", () => {
    const entries = [
      ended(1, "Approved"),
      ongoing(2, lookup(HASH_A)),
      { index: 3, info: { type: "Killed", value: 100 } },
      ongoing(4, { type: "Inline", value: new Uint8Array([1, 2]) }),
    ]
    expect(openIn(entries).map((o) => [o.index, o.proposal.type])).toEqual([
      [2, "Lookup"],
      [4, "Inline"],
    ])
  })

  it("gives the hash of a call named by hash, and none of an inline call", () => {
    expect(proposalHash({ type: "Lookup", value: { hash: HASH_A.toUpperCase(), len: 3 } })).toBe(
      HASH_A.toUpperCase().toLowerCase(),
    )
    expect(proposalHash({ type: "Legacy", value: { hash: fromHex(HASH_B) } })).toBe(HASH_B)
    expect(proposalHash({ type: "Legacy", value: undefined })).toBeNull()
    expect(proposalHash({ type: "Inline", value: fromHex(HASH_A) })).toBeNull()
  })
})

const openCall = (parts: Partial<PendingCall>): PendingCall => ({
  chain: "assetHub",
  body: "open",
  index: 1,
  hash: null,
  bytes: null,
  metadata: null,
  ...parts,
})
const around = (hash: string) => new Uint8Array([0x40, 0x03, ...fromHex(hash), 0x28, 0x00])

describe("usesOf", () => {
  it("finds the open referendum whose call the preimage is", () => {
    const open = [openCall({ index: 5, hash: HASH_A }), openCall({ index: 6, hash: HASH_B })]
    expect(usesOf(HASH_A, "assetHub", open)).toEqual([
      { chain: "assetHub", body: "open", index: 5, how: "proposal" },
    ])
  })

  it("does not take a referendum of another chain with the same hash for a user", () => {
    const open = [openCall({ chain: "kusamaAssetHub", index: 5, hash: HASH_A })]
    expect(usesOf(HASH_A, "assetHub", open)).toEqual([])
  })

  it("finds an open referendum whose call contains the hash, on any chain", () => {
    const open = [
      openCall({ index: 5, hash: HASH_B, bytes: around(HASH_A) }),
      openCall({ chain: "collectives", body: "fellowship", index: 9, bytes: around(HASH_A) }),
      openCall({ index: 6, hash: HASH_C, bytes: around(HASH_B) }),
    ]
    expect(usesOf(HASH_A, "assetHub", open)).toEqual([
      { chain: "assetHub", body: "open", index: 5, how: "named" },
      { chain: "collectives", body: "fellowship", index: 9, how: "named" },
    ])
  })

  it("finds a hash at the very start and the very end of a call, and not a part of one", () => {
    const hash = fromHex(HASH_A)
    expect(usesOf(HASH_A, "assetHub", [openCall({ bytes: hash })])).toHaveLength(1)
    expect(
      usesOf(HASH_A, "assetHub", [openCall({ bytes: new Uint8Array([0xa1, 0xa1, ...hash]) })]),
    ).toHaveLength(1)
    expect(usesOf(HASH_A, "assetHub", [openCall({ bytes: hash.slice(0, 31) })])).toEqual([])
    expect(
      usesOf(HASH_A, "assetHub", [
        openCall({ bytes: new Uint8Array([...hash.slice(0, 31), 0, ...hash.slice(1)]) }),
      ]),
    ).toEqual([])
  })

  it("finds a scheduled call that contains the hash, but not one that the preimage is", () => {
    const scheduled = { chain: "assetHub", body: "scheduler", index: 900 } as const
    const pending = [
      // The scheduler holds a request for its own call.
      openCall({ ...scheduled, hash: HASH_A }),
      openCall({ ...scheduled, index: 901, hash: HASH_B, bytes: around(HASH_A) }),
      openCall({ ...scheduled, chain: "collectives", index: 902, bytes: around(HASH_A) }),
    ]
    expect(usesOf(HASH_A, "assetHub", pending)).toEqual([
      { chain: "assetHub", body: "scheduler", index: 901, how: "named" },
      { chain: "collectives", body: "scheduler", index: 902, how: "named" },
    ])
  })

  it("finds the open referendum whose description the preimage is, on the same chain", () => {
    const pending = [
      openCall({ index: 5, hash: HASH_B, metadata: HASH_A }),
      openCall({ chain: "kusamaAssetHub", index: 6, metadata: HASH_A }),
      // A referendum can name one preimage as its call and as its description.
      openCall({ index: 7, hash: HASH_A, metadata: HASH_A }),
    ]
    expect(usesOf(HASH_A, "assetHub", pending)).toEqual([
      { chain: "assetHub", body: "open", index: 5, how: "metadata" },
      { chain: "assetHub", body: "open", index: 7, how: "proposal" },
      { chain: "assetHub", body: "open", index: 7, how: "metadata" },
    ])
  })

  it("finds the deferred dispatch that is to dispatch the preimage, on the same chain", () => {
    const deferred = { chain: "assetHub", body: "whitelist", index: 5_000 } as const
    const pending = [
      openCall({ ...deferred, hash: HASH_A }),
      openCall({ ...deferred, chain: "kusamaAssetHub", hash: HASH_A }),
      // What the deferred call would do names another preimage.
      openCall({ ...deferred, hash: HASH_B, bytes: around(HASH_A) }),
    ]
    expect(usesOf(HASH_A, "assetHub", pending)).toEqual([
      { chain: "assetHub", body: "whitelist", index: 5_000, how: "deferred" },
      { chain: "assetHub", body: "whitelist", index: 5_000, how: "named" },
    ])
  })

  // A referendum of the whitelisted caller names `Whitelist.dispatch_whitelisted_call` as its
  // call. The call that it wraps is another preimage, which the referendum names only by the
  // hash inside its own call.
  describe("the call that a whitelisted caller referendum wraps", () => {
    const wrapped = `0x${"5e".repeat(32)}`
    const outer = encodeCallData("assetHub", {
      type: "Whitelist",
      value: {
        type: "dispatch_whitelisted_call",
        value: {
          call_hash: wrapped,
          call_encoded_len: 1_500_000,
          call_weight_witness: { ref_time: 2_000_000_000n, proof_size: 100_000n },
        },
      },
    })

    it("is encoded as the chain reads it", async () => {
      const call = await decodeCallData("assetHub", outer)
      expect([call.type, call.value.type]).toEqual(["Whitelist", "dispatch_whitelisted_call"])
      expect(outer.length).toBeLessThan(128)
    })

    it("is needed by the referendum, whether its own call is inline or a preimage", () => {
      const pending = [
        openCall({ index: 20, bytes: outer }),
        openCall({ index: 21, hash: HASH_B, bytes: outer }),
        openCall({ chain: "kusamaAssetHub", index: 22, bytes: outer }),
      ]
      expect(usesOf(wrapped, "assetHub", pending)).toEqual([
        { chain: "assetHub", body: "open", index: 20, how: "named" },
        { chain: "assetHub", body: "open", index: 21, how: "named" },
        { chain: "kusamaAssetHub", body: "open", index: 22, how: "named" },
      ])
      // The preimage of the outer call is needed as the call itself.
      expect(usesOf(HASH_B, "assetHub", pending)).toEqual([
        { chain: "assetHub", body: "open", index: 21, how: "proposal" },
      ])
    })

    it("is marked and not ticked for the account that noted it", () => {
      const state: ChainState = {
        chain: "assetHub",
        refunds: [],
        preimages: [{ hash: wrapped, len: 1_500_000, who: ALICE, amount: 5n, requested: false }],
        pending: [openCall({ index: 20, bytes: outer })],
        noted: [],
      }
      const [found] = depositsOf([ALICE], [state])
      expect(found.preimages[0].uses).toEqual([
        { chain: "assetHub", body: "open", index: 20, how: "named" },
      ])
      expect(listed(found).map(tickedByDefault)).toEqual([false])
      expect(warnings(found.preimages[0].uses)).toEqual([
        "The call of Polkadot referendum #20 names it and is yet to be made. " +
          "Without it, that call may fail.",
      ])
    })

    it("is needed by an open Fellowship referendum that whitelists it", async () => {
      // A recorded Fellowship referendum, which sends `Whitelist.whitelist_call` to Asset Hub.
      const bytes = fromHex(fixtures.fellowship681)
      const tree = await decodeCall({ id: "collectives" }, bytes)
      const [request] = effects(tree)
      expect([request.pallet, request.name]).toEqual(["Whitelist", "whitelist_call"])
      const hash = (request.args as { call_hash: string | Uint8Array }).call_hash
      const whitelisted = typeof hash === "string" ? hash : toHex(hash)
      const pending = [openCall({ chain: "collectives", body: "fellowship", index: 681, bytes })]
      expect(usesOf(whitelisted, "assetHub", pending)).toEqual([
        { chain: "collectives", body: "fellowship", index: 681, how: "named" },
      ])
    })
  })

  it("counts a preimage that is a scheduled call and the call of an open referendum", () => {
    const pending = [
      openCall({ body: "scheduler", index: 900, hash: HASH_A }),
      openCall({ index: 12, hash: HASH_A }),
    ]
    expect(usesOf(HASH_A, "assetHub", pending)).toEqual([
      { chain: "assetHub", body: "open", index: 12, how: "proposal" },
    ])
  })

  it("compares hashes whatever their case", () => {
    const open = [openCall({ index: 5, hash: HASH_A })]
    expect(usesOf(HASH_A.toUpperCase().replace("0X", "0x"), "assetHub", open)).toHaveLength(1)
  })
})

describe("lengthsIn", () => {
  it("gives the length of every preimage whose status records one, in either format", () => {
    const statuses: { hash: string; status: PreimageStatus }[] = [
      {
        hash: HASH_A.toUpperCase().replace("0X", "0x"),
        status: {
          type: "Unrequested",
          value: { ticket: [ALICE, 5n], len: 40 },
        },
      },
      { hash: HASH_B, status: { type: "Requested", value: { count: 1, maybe_len: 7 } } },
      { hash: HASH_C, status: { type: "Requested", value: { count: 1 } } },
    ]
    const old: { hash: string; status: OldPreimageStatus }[] = [
      { hash: HASH_C, status: { type: "Requested", value: { count: 1, len: 9 } } },
    ]
    expect([...lengthsIn(statuses, old)]).toEqual([
      [HASH_A, 40],
      [HASH_B, 7],
      [HASH_C, 9],
    ])
  })
})

describe("withNamed", () => {
  const noted = (chain: Noted["chain"], hash: string, len = 34): Noted => ({ chain, hash, len })
  const reader = (content: Record<string, Uint8Array>) => {
    const reads: string[] = []
    return {
      reads,
      read: async (p: Noted) => {
        reads.push(`${p.chain}:${p.hash}`)
        return content[`${p.chain}:${p.hash}`]
      },
    }
  }

  it("adds a preimage that a call names as content of its holder, and follows it", async () => {
    // Referendum 5 names A. A names B, on another chain. B names C, which is not on a chain.
    const call = openCall({ index: 5, hash: HASH_C, bytes: around(HASH_A) })
    const { read, reads } = reader({
      [`assetHub:${HASH_A}`]: around(HASH_B),
      [`collectives:${HASH_B}`]: around(HASH_C),
    })
    const all = await withNamed(
      [call, openCall({ index: 6, bytes: new Uint8Array([1, 2]) })],
      [noted("assetHub", HASH_A), noted("collectives", HASH_B)],
      read,
    )
    expect(reads).toEqual([`assetHub:${HASH_A}`, `collectives:${HASH_B}`])
    expect(all.map((c) => [c.chain, c.body, c.index, c.hash])).toEqual([
      ["assetHub", "open", 5, HASH_C],
      ["assetHub", "open", 6, null],
      ["assetHub", "open", 5, null],
      ["assetHub", "open", 5, null],
    ])
    // So B, which no call names directly, is needed by referendum 5.
    expect(usesOf(HASH_B, "collectives", all)).toEqual([
      { chain: "assetHub", body: "open", index: 5, how: "named" },
    ])
  })

  it("stops at preimages that name each other, and after three rounds", async () => {
    const { read, reads } = reader({
      [`assetHub:${HASH_A}`]: around(HASH_B),
      [`assetHub:${HASH_B}`]: around(HASH_A),
    })
    const all = await withNamed(
      [openCall({ index: 5, bytes: around(HASH_A) })],
      [noted("assetHub", HASH_A), noted("assetHub", HASH_B)],
      read,
    )
    expect(reads).toEqual([`assetHub:${HASH_A}`, `assetHub:${HASH_B}`])
    expect(all).toHaveLength(3)

    const chain = Array.from({ length: 6 }, (_, i) => `0x${String(i + 1).repeat(64)}`)
    const content = Object.fromEntries(
      chain.slice(0, 5).map((hash, i) => [`assetHub:${hash}`, around(chain[i + 1])]),
    )
    const deep = reader(content)
    await withNamed(
      [openCall({ index: 5, bytes: around(chain[0]) })],
      chain.map((hash) => noted("assetHub", hash)),
      deep.read,
    )
    expect(deep.reads).toEqual(chain.slice(0, 3).map((hash) => `assetHub:${hash}`))
  })

  it("keeps a named preimage that is not on chain as content that is unknown", async () => {
    const pending = [openCall({ index: 5, bytes: around(HASH_A) })]
    const all = await withNamed(pending, [noted("assetHub", HASH_A)], async () => undefined)
    expect(all.map((c) => c.bytes)).toEqual([around(HASH_A), null])
    expect(unknownIn(all)).toEqual([{ chain: "assetHub", body: "open", index: 5 }])
  })

  it("fails if a named preimage cannot be read, since it may name others", async () => {
    const pending = [openCall({ index: 5, bytes: around(HASH_A) })]
    const failing = withNamed(pending, [noted("assetHub", HASH_A)], async () => {
      throw new Error("No connection")
    })
    await expect(failing).rejects.toThrow("No connection")
  })
})

describe("unknownIn and unknownNote", () => {
  it("names each holder of a call with unknown content once", () => {
    const pending = [
      openCall({ index: 5 }),
      openCall({ index: 5, bytes: null }),
      openCall({ index: 6, bytes: around(HASH_A) }),
      openCall({ chain: "collectives", body: "fellowship", index: 5 }),
      // A call that the scheduler dropped stays in the agenda, and is not listed.
      openCall({ body: "scheduler", index: 900 }),
    ]
    expect(unknownIn(pending)).toEqual([
      { chain: "assetHub", body: "open", index: 5 },
      { chain: "collectives", body: "fellowship", index: 5 },
    ])
  })

  it("says nothing if the content of every call is known", () => {
    expect(unknownIn([openCall({ index: 6, bytes: around(HASH_A) })])).toEqual([])
    expect(unknownNote([])).toBeNull()
  })

  it("says that a preimage which such a call names may not be marked", () => {
    expect(unknownNote([{ chain: "assetHub", body: "open", index: 5 }])).toBe(
      "What Polkadot referendum #5 would dispatch is not all on chain, so a preimage that it " +
        "names may not be marked.",
    )
    expect(
      unknownNote([
        { chain: "assetHub", body: "whitelist", index: 900 },
        { chain: "assetHub", body: "whitelist", index: 901 },
        { chain: "kusamaAssetHub", body: "open", index: 7 },
      ]),
    ).toBe(
      "What a dispatch deferred on Asset Hub and Kusama referendum #7 would dispatch is not all " +
        "on chain, so a preimage that they name may not be marked.",
    )
  })
})

describe("warnings", () => {
  const use = (
    body: Use["body"],
    index: number,
    how: Use["how"],
    chain: Use["chain"] = "assetHub",
  ) => ({ chain, body, index, how }) as Use

  it("says nothing of a preimage that nothing needs", () => {
    expect(warnings([])).toEqual([])
  })

  it("names the open referendum whose call or description the preimage is", () => {
    expect(warnings([use("open", 5, "proposal"), use("open", 5, "metadata")])).toEqual([
      "It is the call of Polkadot referendum #5, which is open. Without it, a referendum that " +
        "passes enacts nothing.",
      "It is the description of Polkadot referendum #5, which is open.",
    ])
  })

  it("tells a referendum's call from a scheduled call, and one holder from several", () => {
    expect(warnings([use("fellowship", 9, "named", "collectives")])).toEqual([
      "The call of Fellowship referendum #9 names it and is yet to be made. Without it, that " +
        "call may fail.",
    ])
    expect(
      warnings([
        use("scheduler", 900, "named"),
        use("scheduler", 901, "named"),
        use("open", 5, "named"),
        use("whitelist", 7_000, "named", "kusamaAssetHub"),
      ]),
    ).toEqual([
      "A call scheduled on Asset Hub, the call of Polkadot referendum #5, and a dispatch " +
        "deferred on Kusama Asset Hub name it and are yet to be made. Without it, those calls " +
        "may fail.",
    ])
    expect(warnings([use("open", 5, "proposal"), use("open", 6, "proposal")])[0]).toBe(
      "It is the call of Polkadot referendum #5 and Polkadot referendum #6, which are open. " +
        "Without it, a referendum that passes enacts nothing.",
    )
  })

  it("says that a deferred dispatch waits for the preimage", () => {
    expect(warnings([use("whitelist", 7_000, "deferred")])).toEqual([
      "It waits on Asset Hub to be dispatched once it is whitelisted. Without it, that " +
        "dispatch may fail.",
    ])
  })
})

describe("isFresh", () => {
  it("lets a result be acted on for five minutes", () => {
    expect(FRESH_MS).toBe(300_000)
    expect(isFresh(1_000, 1_000)).toBe(true)
    expect(isFresh(1_000, 301_000)).toBe(true)
    expect(isFresh(1_000, 301_001)).toBe(false)
  })
})

describe("depositsOf", () => {
  const state = (chain: ChainState["chain"], parts: Partial<ChainState>): ChainState => ({
    chain,
    refunds: [],
    preimages: [],
    pending: [],
    noted: [],
    ...parts,
  })
  const refund = (who: string, index: number) =>
    ({ kind: "decision", body: "open", index, who, amount: 10n, outcome: "rejected" }) as const
  const preimage = (who: string, hash: string) => ({
    hash,
    len: 40,
    who,
    amount: 5n,
    requested: false,
  })

  it("gives each account its own deposits and preimages, per chain", () => {
    const states = [
      state("assetHub", {
        refunds: [refund(ALICE, 3), refund(BOB, 2)],
        preimages: [preimage(BOB, HASH_A)],
      }),
      state("collectives", { preimages: [preimage(ALICE, HASH_B)] }),
      state("kusamaAssetHub", {}),
    ]
    expect(depositsOf([ALICE, BOB], states)).toEqual([
      { chain: "assetHub", address: ALICE, refunds: [refund(ALICE, 3)], preimages: [] },
      {
        chain: "assetHub",
        address: BOB,
        refunds: [refund(BOB, 2)],
        preimages: [{ ...preimage(BOB, HASH_A), uses: [], call: null }],
      },
      {
        chain: "collectives",
        address: ALICE,
        refunds: [],
        preimages: [{ ...preimage(ALICE, HASH_B), uses: [], call: null }],
      },
    ])
  })

  it("matches an account that the wallet writes with another prefix", () => {
    const states = [state("assetHub", { refunds: [refund(ALICE, 3)] })]
    expect(depositsOf([ALICE_GENERIC], states)).toEqual([
      { chain: "assetHub", address: ALICE_GENERIC, refunds: [refund(ALICE, 3)], preimages: [] },
    ])
    expect(depositsOf(["not an address"], states)).toEqual([])
  })

  it("compares with the calls that it is given, in place of those of the states", () => {
    const states = [state("assetHub", { preimages: [preimage(ALICE, HASH_A)] })]
    const [found] = depositsOf([ALICE], states, [openCall({ index: 5, bytes: around(HASH_A) })])
    expect(found.preimages[0].uses).toEqual([
      { chain: "assetHub", body: "open", index: 5, how: "named" },
    ])
  })

  it("marks a preimage with the open referenda of every chain that need it", () => {
    const states = [
      state("assetHub", {
        preimages: [preimage(ALICE, HASH_A), preimage(ALICE, HASH_B)],
        pending: [openCall({ index: 5, hash: HASH_A })],
      }),
      state("collectives", {
        pending: [
          openCall({ chain: "collectives", body: "fellowship", index: 9, bytes: around(HASH_B) }),
        ],
      }),
    ]
    const [found] = depositsOf([ALICE], states)
    expect(found.preimages.map((p) => [p.hash, p.uses])).toEqual([
      [HASH_A, [{ chain: "assetHub", body: "open", index: 5, how: "proposal" }]],
      [HASH_B, [{ chain: "collectives", body: "fellowship", index: 9, how: "named" }]],
    ])
  })
})

describe("holderLabel", () => {
  it("names a referendum by whose it is", () => {
    expect(holderLabel({ chain: "assetHub", body: "open", index: 5 })).toBe(
      "Polkadot referendum #5",
    )
    expect(holderLabel({ chain: "kusamaAssetHub", body: "open", index: 6 })).toBe(
      "Kusama referendum #6",
    )
    expect(holderLabel({ chain: "collectives", body: "fellowship", index: 7 })).toBe(
      "Fellowship referendum #7",
    )
    expect(holderLabel({ chain: "collectives", body: "ambassador", index: 8 })).toBe(
      "Ambassador referendum #8",
    )
    expect(holderLabel({ chain: "kusamaAssetHub", body: "scheduler", index: 9 })).toBe(
      "a call scheduled on Kusama Asset Hub",
    )
  })
})

const call = (pallet: string, name: string, value: unknown) => ({
  type: pallet,
  value: { type: name, value },
})
const batch = (calls: unknown[]) => call("Utility", "batch_all", { calls })
const argsOf = (tx: { decodedCall: unknown }) =>
  (tx.decodedCall as { value: { value: unknown } }).value.value

describe("depositsTx", () => {
  const items: Item[] = [
    { kind: "decision", body: "open", index: 12 },
    { kind: "submission", body: "open", index: 12 },
    { kind: "preimage", hash: HASH_A },
  ]

  it("refunds and removes exactly what it is given, in one batch on Asset Hub", async () => {
    for (const chain of ["assetHub", "kusamaAssetHub"] as const) {
      const tx = depositsTx(chain, items)
      expect(tx.decodedCall).toEqual(
        batch([
          call("Referenda", "refund_decision_deposit", { index: 12 }),
          call("Referenda", "refund_submission_deposit", { index: 12 }),
          call("Preimage", "unnote_preimage", { hash: HASH_A }),
        ]),
      )
      expect(await isRuntimeCall(chain, "Utility", "batch_all", argsOf(tx))).toBe(true)
    }
  })

  it("uses the Fellowship's referenda on Collectives", async () => {
    const tx = depositsTx("collectives", [
      { kind: "decision", body: "fellowship", index: 3 },
      { kind: "submission", body: "fellowship", index: 4 },
      { kind: "preimage", hash: HASH_B },
    ])
    expect(tx.decodedCall).toEqual(
      batch([
        call("FellowshipReferenda", "refund_decision_deposit", { index: 3 }),
        call("FellowshipReferenda", "refund_submission_deposit", { index: 4 }),
        call("Preimage", "unnote_preimage", { hash: HASH_B }),
      ]),
    )
    expect(await isRuntimeCall("collectives", "Utility", "batch_all", argsOf(tx))).toBe(true)
  })

  const votes = (network: Cleanup["network"]): Cleanup => ({
    network,
    address: ALICE,
    stale: [
      {
        index: 40,
        trackId: 1,
        track: "whitelisted caller",
        detail: "",
        outcome: "Approved",
        lockedUntil: null,
      },
    ],
    tracks: [1, 0],
    lockedNow: 10n,
    lockedAfter: 0n,
    nextUnlock: null,
    now: 0,
    loadedAt: 0,
    startedAt: 0,
  })

  it("adds the removal of stale votes and the unlocks after the deposits", async () => {
    const tx = depositsTx("assetHub", [items[2]], votes("polkadot"))
    const target = { type: "Id", value: ALICE }
    expect(tx.decodedCall).toEqual(
      batch([
        call("Preimage", "unnote_preimage", { hash: HASH_A }),
        call("ConvictionVoting", "remove_vote", { class: 1, index: 40 }),
        call("ConvictionVoting", "unlock", { class: 1, target }),
        call("ConvictionVoting", "unlock", { class: 0, target }),
      ]),
    )
    expect(await isRuntimeCall("assetHub", "Utility", "batch_all", argsOf(tx))).toBe(true)
  })

  it("adds the votes of Kusama to a batch on Kusama Asset Hub", async () => {
    const tx = depositsTx("kusamaAssetHub", [items[0]], votes("kusama"))
    const calls = (argsOf(tx) as { calls: { type: string; value: { type: string } }[] }).calls
    expect(calls.map((c) => `${c.type}.${c.value.type}`)).toEqual([
      "Referenda.refund_decision_deposit",
      "ConvictionVoting.remove_vote",
      "ConvictionVoting.unlock",
      "ConvictionVoting.unlock",
    ])
    expect(await isRuntimeCall("kusamaAssetHub", "Utility", "batch_all", argsOf(tx))).toBe(true)
  })

  it("refuses votes of another network, and any votes on Collectives", () => {
    expect(() => depositsTx("assetHub", [items[2]], votes("kusama"))).toThrow()
    expect(() =>
      depositsTx("collectives", [{ kind: "preimage", hash: HASH_A }], votes("polkadot")),
    ).toThrow()
  })

  it("refuses a referendum of another body than the chain's", () => {
    expect(() => depositsTx("collectives", items)).toThrow()
    expect(() =>
      depositsTx("assetHub", [{ kind: "decision", body: "fellowship", index: 3 }]),
    ).toThrow()
  })

  it("refuses an empty batch, one that is too long, and a chain with no deposits", () => {
    expect(() => depositsTx("assetHub", [])).toThrow()
    const many = Array.from({ length: MAX_ITEMS + 1 }, (_, index): Item => ({
      kind: "decision",
      body: "open",
      index,
    }))
    expect(() => depositsTx("assetHub", many)).toThrow()
    expect(depositsTx("assetHub", many.slice(1)).decodedCall).toBeDefined()
    expect(() => depositsTx("relay", [items[2]])).toThrow()
  })
})

describe("listed, tickedByDefault, and taken", () => {
  const preimage = (hash: string, change: Partial<FoundPreimage> = {}): FoundPreimage => ({
    hash,
    len: 40,
    who: ALICE,
    amount: 5n,
    requested: false,
    uses: [],
    call: null,
    ...change,
  })
  const use = { chain: "assetHub", body: "open", index: 5, how: "proposal" } as const
  const found: AccountDeposits = {
    chain: "assetHub",
    address: ALICE,
    refunds: [
      { kind: "decision", body: "open", index: 12, who: ALICE, amount: 10n, outcome: "rejected" },
      { kind: "submission", body: "open", index: 12, who: ALICE, amount: 1n, outcome: "approved" },
    ],
    preimages: [
      preimage(HASH_A),
      preimage(HASH_B, { uses: [use] }),
      preimage(HASH_C, { uses: [use], requested: true }),
    ],
  }

  it("lists refunds before preimages, each with the item that the transaction takes", () => {
    expect(listed(found).map((line) => [line.key, line.item, line.amount])).toEqual([
      ["decision-12", { kind: "decision", body: "open", index: 12 }, 10n],
      ["submission-12", { kind: "submission", body: "open", index: 12 }, 1n],
      [`preimage-${HASH_A}`, { kind: "preimage", hash: HASH_A }, 5n],
      [`preimage-${HASH_B}`, { kind: "preimage", hash: HASH_B }, 5n],
      [`preimage-${HASH_C}`, { kind: "preimage", hash: HASH_C }, 5n],
    ])
  })

  it("leaves unticked only a preimage that a call yet to be made needs", () => {
    // A preimage that the chain holds a request for is removed when the request ends, so one
    // that something else needs is no safer.
    expect(found.preimages.map(endangers)).toEqual([false, true, true])
    expect(listed(found).map(tickedByDefault)).toEqual([true, true, true, false, false])
  })

  it("takes the ticked lines in order, and no more than one batch holds", () => {
    const lines = listed(found)
    const ticked = new Set([`preimage-${HASH_B}`, "decision-12"])
    expect(taken(lines, ticked).map((line) => line.key)).toEqual([
      "decision-12",
      `preimage-${HASH_B}`,
    ])
    const many = listed({
      ...found,
      refunds: [],
      preimages: Array.from({ length: MAX_ITEMS + 5 }, (_, i) =>
        preimage(`0x${i.toString(16).padStart(64, "0")}`),
      ),
    })
    const all = taken(many, new Set(many.map((line) => line.key)))
    expect(all).toHaveLength(MAX_ITEMS)
    expect(all).toEqual(many.slice(0, MAX_ITEMS))
    // What is taken is what `depositsTx` accepts.
    expect(
      depositsTx(
        "assetHub",
        all.map((line) => line.item),
      ).decodedCall,
    ).toBeDefined()
  })
})

describe("sameOwner", () => {
  const found = { chain: "assetHub" as const, address: ALICE_GENERIC, refunds: [], preimages: [] }
  const votes = { network: "polkadot", address: ALICE } as Cleanup

  it("pairs a search result with the votes of the same account on the same network", () => {
    expect(sameOwner(found, votes)).toBe(true)
    expect(sameOwner(found, { ...votes, address: BOB })).toBe(false)
    expect(sameOwner(found, { ...votes, network: "kusama" })).toBe(false)
    expect(sameOwner({ ...found, chain: "collectives" }, votes)).toBe(false)
  })
})
