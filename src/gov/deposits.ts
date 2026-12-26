// Deposits that an account can take back: the decision and submission deposits of referenda that
// have ended, and the deposits of preimages that it noted. Unlike stale votes, these are not keyed
// by account, so finding them means reading every referendum and every preimage status of a
// chain. That is done only when asked for.
//
// The rules follow the pallets, as read from their source:
//
// - `pallet-referenda`: Anyone may refund a decision deposit once the referendum is approved,
//   rejected, canceled, or timed out. A submission deposit is refunded only if the referendum was
//   approved or canceled. Of a rejected or timed-out one it can only be slashed. A killed
//   referendum has neither. Refunds go to the account that placed the deposit.
// - `pallet-preimage`: Only the account that noted a preimage may `unnote_preimage` it. That
//   returns its deposit. A preimage that the chain holds a request for stays on chain, and one
//   that it holds no request for is removed.
// - A referendum requests nothing while it is open. The scheduler requests its call when the
//   referendum is approved. So the preimage of an open referendum looks unused, and removing it
//   would leave the referendum with no call to enact.
// - A call can name another preimage by its hash and fetch it only when it is dispatched, as
//   `Whitelist.dispatch_whitelisted_call` and `MultiAssetBounties.fund_bounty` do. Such a
//   preimage also looks unused until then, while the call is in an open referendum and while it
//   waits in the scheduler after the referendum is approved.
// - A referendum's description is a preimage that `Referenda.MetadataOf` names and that nothing
//   requests.
// - Taking back the deposit of a preimage that the chain holds a request for leaves it with no
//   owner, and it is removed when the request ends, instead of being kept for its owner.
//
// - `Whitelist.dispatch_whitelisted_call` of a call that the Fellowship has not whitelisted yet
//   is deferred: The hash is kept in `Whitelist.DeferredDispatch`, with no request, until the
//   call is whitelisted and someone dispatches it.
//
// So every preimage is compared with what is yet to be made on Polkadot Asset Hub, Collectives,
// and Kusama Asset Hub: the calls and descriptions of open referenda, the calls in the scheduler,
// the deferred dispatches, and every preimage that one of those calls names in turn. A preimage
// that any of them needs is marked.
//
// What is not compared: referenda and scheduled calls on the Relay Chains, which is where
// Kusama's own Fellowship would whitelist a call. Ambassador referenda are read only for the
// comparison, and their deposits are not looked for. Fellowship votes are not covered either:
// Clearing them returns nothing.

import { fromHex } from "polkadot-api/utils"
import {
  assetHubApi,
  CHAINS,
  type ChainId,
  collectivesApi,
  getClient,
  holdClients,
  NETWORKS,
} from "../chains"
import { formatList } from "../ui/format"
import { orNothing, orReject } from "../util"
import { type Cleanup, cleanupCalls } from "./cleanup"
import { type CallNode, chainLabel, decodeCall, hexOf } from "./decode"
import { type Bounded, proposalBytes } from "./history"
import { accountKey, sameAccount } from "./proxy"

/** The chains that hold referenda and preimages, Polkadot's first. */
export const DEPOSIT_CHAINS: ChainId[] = [
  NETWORKS.polkadot.assetHub,
  "collectives",
  NETWORKS.kusama.assetHub,
]

/** Refunds and preimages per transaction, which keeps the batch well inside a block. */
export const MAX_ITEMS = 25

/** Preimages longer than this, in bytes, are listed by their hash without being decoded. */
const DECODE_MAX = 100_000

/** How long a chain of Polkadot may take to give what the search reads, in milliseconds. */
const SEARCH_MS = 60_000

/** How long a chain of another network may take before the search goes on without it. */
const OTHER_MS = 30_000

/** How long reading and decoding one preimage may take, in milliseconds. */
const DECODE_MS = 20_000

/**
 * How many times a call is followed from a preimage that it names into the preimages that this
 * one names.
 */
const FOLLOW_DEPTH = 3

/**
 * How long a search result may be acted on, in milliseconds. A referendum that was opened since
 * may need a preimage that the result offers to remove, so an older result must be read again.
 */
export const FRESH_MS = 5 * 60_000

/** Whose referenda a pallet holds: the public's, the Fellowship's, or the Ambassador Program's. */
export type Body = "open" | "fellowship" | "ambassador"

/**
 * Where a call that is yet to be made is held: in a body's open referendum, in the scheduler, or
 * among the dispatches that the whitelist pallet has deferred.
 */
export type Holder = Body | "scheduler" | "whitelist"

/** A referendum as a `ReferendumInfoFor` map stores it, with its index. */
export interface ReferendumEntry {
  /** Referendum index. */
  index: number
  /** Its state, and what that state holds. */
  info: { type: string; value: unknown }
}

/** A deposit of a referendum that has ended, which the chain would refund now. */
export interface Refund {
  /** Which of the referendum's two deposits it is. */
  kind: "decision" | "submission"
  /** Whose referendum it is. */
  body: Exclude<Body, "ambassador">
  /** Referendum index. */
  index: number
  /** The account that placed the deposit, and that the refund goes to, as the chain writes it. */
  who: string
  /** The deposit, in planck. */
  amount: bigint
  /** How the referendum ended. */
  outcome: "approved" | "rejected" | "canceled" | "timedOut"
}

/** A preimage whose deposit an account can take back. */
export interface OwnedPreimage {
  /** Hash of the preimage. */
  hash: string
  /** Its length in bytes, or null if the chain does not say. */
  len: number | null
  /** The account that noted it and holds its deposit, as the chain writes it. */
  who: string
  /** The deposit, in planck. */
  amount: bigint
  /**
   * Whether the chain holds a request for the preimage, as the scheduler does for a call that
   * waits to be enacted. Such a preimage stays on chain when its deposit is taken back, and is
   * removed when the request ends. One with no request is removed at once.
   */
  requested: boolean
}

/**
 * A call that is yet to be made: that of an open referendum, one in the scheduler, or one whose
 * dispatch is deferred until it is whitelisted.
 */
export interface PendingCall {
  /** The chain that holds the call. */
  chain: ChainId
  /** What holds it. */
  body: Holder
  /**
   * Referendum index. For a call in the scheduler, the block that it is scheduled for. For a
   * deferred dispatch, the block at which the deferral expires.
   */
  index: number
  /** Hash of the preimage that is named as the call. Null if the call is inline. */
  hash: string | null
  /** The encoded call. Null if it is named by hash and no such preimage is on chain. */
  bytes: Uint8Array | null
  /** Hash of the preimage that an open referendum names as its description, if it names one. */
  metadata: string | null
}

/** A call that is yet to be made and that needs a preimage. */
export interface Use {
  /** The chain that holds the call. */
  chain: ChainId
  /** What holds it. */
  body: Holder
  /** As in `PendingCall`. */
  index: number
  /**
   * How it needs the preimage. "proposal": The preimage is the call of the open referendum.
   * "named": The call contains the hash of the preimage, as a call to dispatch a whitelisted call
   * does, or names a preimage that contains it. "metadata": The preimage is the description of
   * the open referendum. "deferred": The preimage is the call of the deferred dispatch.
   */
  how: "proposal" | "named" | "metadata" | "deferred"
}

/** A preimage of an account, with what removing it would affect. */
export interface FoundPreimage extends OwnedPreimage {
  /** The calls yet to be made that need the preimage, on any chain. */
  uses: Use[]
  /** The preimage decoded as a call of its chain. Null if it was not read or is too long. */
  call: CallNode | null
}

/** Everything that one account can take back on one chain. */
export interface AccountDeposits {
  /** The chain that holds the deposits. */
  chain: ChainId
  /** The account, as the wallet writes its address. */
  address: string
  /** Deposits of ended referenda, newest referendum first. */
  refunds: Refund[]
  /** Preimages that the account noted. */
  preimages: FoundPreimage[]
}

/** The result of a search over all chains. */
export interface Found {
  /** What each account can take back on each chain. A pair with nothing to take is left out. */
  accounts: AccountDeposits[]
  /**
   * Wall-clock time at which the search began, in milliseconds. What it found is no newer than
   * that.
   */
  loadedAt: number
  /** Chains outside Polkadot that could not be read. What is on them is not in `accounts`. */
  unread: ChainId[]
  /**
   * The open referenda and deferred dispatches of which some content is not on chain, such as a
   * referendum whose preimage nobody has noted. A preimage that such a call names cannot be
   * marked.
   */
  unknown: HolderRef[]
}

/** Where a call that is yet to be made is held: the chain, the holder, and its index there. */
export type HolderRef = Pick<PendingCall, "chain" | "body" | "index">

/** A preimage that is on a chain. */
export interface Noted {
  /** The chain. */
  chain: ChainId
  /** Hash of the preimage. */
  hash: string
  /** Its length in bytes. */
  len: number
}

/** What a search reads from one chain, for all accounts. */
export interface ChainState {
  /** The chain. */
  chain: ChainId
  /** Every deposit of an ended referendum that can be refunded. */
  refunds: Refund[]
  /** Every preimage whose deposit its owner can take back. */
  preimages: OwnedPreimage[]
  /** The calls of the chain's open referenda, in its scheduler, and of deferred dispatches. */
  pending: PendingCall[]
  /** Every preimage on the chain whose length the chain records, whoever noted it. */
  noted: Noted[]
}

type Deposit = { who: string; amount: bigint } | undefined

const REFUNDABLE: Record<string, Refund["outcome"]> = {
  Approved: "approved",
  Rejected: "rejected",
  Cancelled: "canceled",
  TimedOut: "timedOut",
}

/**
 * The deposits of ended referenda that the chain would refund, newest referendum first. An ended
 * referendum is stored as the block it ended at, its submission deposit, and its decision deposit,
 * each deposit being there until it is refunded or slashed. A deposit of nothing, as the Fellowship
 * takes for a submission, is left out.
 */
export function refundsIn(body: Refund["body"], entries: ReferendumEntry[]): Refund[] {
  const refunds: Refund[] = []
  for (const { index, info } of entries) {
    const outcome = REFUNDABLE[info.type]
    if (!outcome || !Array.isArray(info.value)) continue
    const [, submission, decision] = info.value as [number, Deposit, Deposit]
    if (decision && decision.amount > 0n)
      refunds.push({ kind: "decision", body, index, outcome, ...decision })
    // `refund_submission_deposit` fails for a referendum that was rejected or timed out.
    if (submission && submission.amount > 0n && (outcome === "approved" || outcome === "canceled"))
      refunds.push({ kind: "submission", body, index, outcome, ...submission })
  }
  return refunds.sort((a, b) => b.index - a.index)
}

/** A preimage's status in `Preimage.RequestStatusFor`. */
export type PreimageStatus =
  | { type: "Unrequested"; value: { ticket: [string, bigint]; len: number } }
  | {
      type: "Requested"
      value: { maybe_ticket?: [string, bigint]; count: number; maybe_len?: number }
    }

/** A preimage's status in `Preimage.StatusFor`, the format that `RequestStatusFor` replaced. */
export type OldPreimageStatus =
  | { type: "Unrequested"; value: { deposit: [string, bigint]; len: number } }
  | { type: "Requested"; value: { deposit?: [string, bigint]; count: number; len?: number } }

/**
 * The preimages whose deposit the account that noted them can take back with `unnote_preimage`.
 *
 * A preimage with no deposit, which the chain itself asked for before it was noted, is left out:
 * Only the chain's manager may remove it. A status in the old format is first converted by the
 * call. One that is requested, holds a deposit, and has no length converts to a status with no
 * deposit, and the call then fails, so it is left out too.
 */
export function preimagesIn(
  statuses: { hash: string; status: PreimageStatus }[],
  oldStatuses: { hash: string; status: OldPreimageStatus }[],
): OwnedPreimage[] {
  const owned: OwnedPreimage[] = []
  for (const { hash, status } of statuses) {
    if (status.type === "Unrequested") {
      const [who, amount] = status.value.ticket
      owned.push({ hash, len: status.value.len, who, amount, requested: false })
    } else if (status.value.maybe_ticket) {
      const [who, amount] = status.value.maybe_ticket
      owned.push({ hash, len: status.value.maybe_len ?? null, who, amount, requested: true })
    }
  }
  for (const { hash, status } of oldStatuses) {
    if (status.type === "Unrequested") {
      const [who, amount] = status.value.deposit
      owned.push({ hash, len: status.value.len, who, amount, requested: false })
    } else if (status.value.deposit && status.value.len !== undefined) {
      const [who, amount] = status.value.deposit
      owned.push({ hash, len: status.value.len, who, amount, requested: true })
    }
  }
  return owned
}

/** The length of every preimage whose status records one, by hash. */
export function lengthsIn(
  statuses: { hash: string; status: PreimageStatus }[],
  oldStatuses: { hash: string; status: OldPreimageStatus }[],
): Map<string, number> {
  const lengths = new Map<string, number>()
  for (const { hash, status } of statuses) {
    const len = status.type === "Unrequested" ? status.value.len : status.value.maybe_len
    if (len !== undefined) lengths.set(hash.toLowerCase(), len)
  }
  for (const { hash, status } of oldStatuses)
    if (status.value.len !== undefined) lengths.set(hash.toLowerCase(), status.value.len)
  return lengths
}

/** The referenda of the entries that are open, each with its proposal. */
export function openIn(entries: ReferendumEntry[]): { index: number; proposal: Bounded }[] {
  return entries.flatMap(({ index, info }) => {
    const proposal = (info.value as { proposal?: Bounded } | undefined)?.proposal
    return info.type === "Ongoing" && proposal ? [{ index, proposal }] : []
  })
}

/** The hash by which a referendum or the scheduler names a call. Null if the call is inline. */
export function proposalHash(proposal: Bounded): string | null {
  if (proposal.type === "Inline") return null
  const hash = (proposal.value as { hash?: unknown } | undefined)?.hash
  return hash === undefined ? null : hexOf(hash).toLowerCase()
}

const contains = (bytes: Uint8Array, part: Uint8Array) => {
  outer: for (let at = bytes.indexOf(part[0]); at !== -1; at = bytes.indexOf(part[0], at + 1)) {
    if (at + part.length > bytes.length) return false
    for (let i = 1; i < part.length; i++) if (bytes[at + i] !== part[i]) continue outer
    return true
  }
  return false
}

/**
 * The calls yet to be made that need a preimage of `chain`.
 *
 * An open referendum on that chain needs it if it names the preimage as its call or as its
 * description. A call on any chain needs it if it contains the hash, since calls name the
 * preimages that they dispatch by hash, also across chains. A hash is 32 bytes, so it is not
 * found in a call by chance.
 *
 * A deferred dispatch on that chain needs the preimage that it is to dispatch. A call in the
 * scheduler that the preimage itself is does not count. The scheduler holds a request for it,
 * and no longer needs it once the request ends.
 */
export function usesOf(hash: string, chain: ChainId, pending: PendingCall[]): Use[] {
  const wanted = hash.toLowerCase()
  const bytes = fromHex(wanted)
  return pending.flatMap((call): Use[] => {
    const at = { chain: call.chain, body: call.body, index: call.index }
    const here = call.chain === chain
    const uses: Use[] = []
    if (here && call.hash === wanted) {
      if (call.body === "whitelist") uses.push({ ...at, how: "deferred" })
      else if (call.body !== "scheduler") uses.push({ ...at, how: "proposal" })
    } else if (call.bytes && contains(call.bytes, bytes)) uses.push({ ...at, how: "named" })
    if (here && call.metadata === wanted) uses.push({ ...at, how: "metadata" })
    return uses
  })
}

/**
 * The calls with, added to them, the preimages that they name. A call can name a preimage whose
 * content names another, as a call to dispatch a whitelisted call does if the whitelisted call
 * funds a bounty. Each preimage that a call contains the hash of is read and added as content of
 * the same holder, and followed in turn, `FOLLOW_DEPTH` times at most.
 *
 * A preimage that `read` does not find is added as content that is unknown. A read that fails
 * fails the whole: What the preimage names would otherwise pass for needed by nothing.
 */
export async function withNamed(
  pending: PendingCall[],
  noted: Noted[],
  read: (preimage: Noted) => Promise<Uint8Array | undefined>,
): Promise<PendingCall[]> {
  const needles = noted.map((preimage) => ({ preimage, bytes: fromHex(preimage.hash) }))
  const all = [...pending]
  const followed = new Set<string>()
  let frontier = pending
  for (let round = 0; round < FOLLOW_DEPTH && frontier.length > 0; round++) {
    const next = frontier.flatMap((call) =>
      needles.flatMap(({ preimage, bytes }) => {
        if (!call.bytes || !contains(call.bytes, bytes)) return []
        const { chain, body, index } = call
        const key = `${chain}:${body}:${index}>${preimage.chain}:${preimage.hash}`
        if (followed.has(key)) return []
        followed.add(key)
        return [
          (async (): Promise<PendingCall> => ({
            chain,
            body,
            index,
            hash: null,
            bytes: (await read(preimage)) ?? null,
            metadata: null,
          }))(),
        ]
      }),
    )
    frontier = await Promise.all(next)
    all.push(...frontier)
  }
  return all
}

/**
 * What each of the accounts can take back on each chain, from what a search read. An account is
 * matched by its public key, since a wallet and a chain write the same account differently.
 * `pending` is what the preimages are compared with, which is the calls of the states unless
 * given, as when the preimages that those calls name have been added. Preimages are not decoded
 * here.
 */
export function depositsOf(
  addresses: string[],
  states: ChainState[],
  pending: PendingCall[] = states.flatMap((s) => s.pending),
): AccountDeposits[] {
  return states.flatMap(({ chain, refunds, preimages }) =>
    addresses.flatMap((address): AccountDeposits[] => {
      const key = accountKey(address)
      if (key === null) return []
      const own = <T extends { who: string }>(items: T[]) =>
        items.filter((item) => accountKey(item.who) === key)
      const found = {
        chain,
        address,
        refunds: own(refunds),
        preimages: own(preimages).map((p) => ({
          ...p,
          uses: usesOf(p.hash, chain, pending),
          call: null,
        })),
      }
      return found.refunds.length + found.preimages.length > 0 ? [found] : []
    }),
  )
}

/**
 * What holds a call, for example "Polkadot referendum #1234", "Fellowship referendum #56", "a
 * call scheduled on Asset Hub", or "a dispatch deferred on Asset Hub".
 */
export const holderLabel = (ref: { chain: ChainId; body: Holder; index: number }) => {
  if (ref.body === "scheduler") return `a call scheduled on ${chainLabel({ id: ref.chain })}`
  if (ref.body === "whitelist") return `a dispatch deferred on ${chainLabel({ id: ref.chain })}`
  const whose =
    ref.body === "open"
      ? NETWORKS[CHAINS[ref.chain].network].name
      : ref.body === "fellowship"
        ? "Fellowship"
        : "Ambassador"
  return `${whose} referendum #${ref.index}`
}

/** The block at which a chain is read. */
type At = { at: string }
type Entries<K, V> = { getEntries: (at: At) => Promise<{ keyArgs: [K]; value: V }[]> }

/** Kusama Asset Hub has the type of Polkadot's, as in `assetHubApi`. */
const apiOf = (chain: ChainId) =>
  chain === "collectives" ? collectivesApi() : assetHubApi(CHAINS[chain].network)

/** A preimage of a chain. Storage read: No runtime API or view function gives a preimage. */
const readPreimage = (chain: ChainId, hash: string, len: number, at: At) =>
  apiOf(chain).query.Preimage.PreimageFor.getValue([hash, len], at)

/**
 * Everything that a search reads from one chain. These are storage reads: No runtime API or view
 * function lists referenda, their descriptions, preimage statuses, scheduled calls, or deferred
 * dispatches. Every read is of the block `at`, so that a call that moves from a referendum to the
 * scheduler between two blocks is in one of the lists.
 */
async function chainState(chain: ChainId, at: At): Promise<ChainState> {
  const collectives = chain === "collectives"
  const { Preimage, Scheduler } = apiOf(chain).query
  // The old format of preimage statuses is deprecated, and a runtime may drop it. Reading an
  // item that the runtime does not have fails, which must not be taken for a chain that
  // cannot be read.
  const { compat } = await (collectives
    ? collectivesApi().getStaticApis()
    : assetHubApi(CHAINS[chain].network).getStaticApis())
  const hasOldFormat = compat.query.Preimage.StatusFor.isCompatible()
  const pallets = (() => {
    if (!collectives) return [["open", assetHubApi(CHAINS[chain].network).query.Referenda]]
    const { FellowshipReferenda, AmbassadorReferenda } = collectivesApi().query
    return [
      ["fellowship", FellowshipReferenda],
      ["ambassador", AmbassadorReferenda],
    ]
  })() as [
    Body,
    { ReferendumInfoFor: Entries<number, unknown>; MetadataOf: Entries<number, string> },
  ][]

  const [found, oldFound, agenda, deferred, ...bodies] = await Promise.all([
    Preimage.RequestStatusFor.getEntries(at),
    hasOldFormat ? Preimage.StatusFor.getEntries(at) : [],
    Scheduler.Agenda.getEntries(at),
    // Only the Asset Hubs have the whitelist pallet.
    collectives
      ? []
      : assetHubApi(CHAINS[chain].network).query.Whitelist.DeferredDispatch.getEntries(at),
    ...pallets.map(async ([body, pallet]) => {
      const [infos, metadata] = await Promise.all([
        pallet.ReferendumInfoFor.getEntries(at),
        pallet.MetadataOf.getEntries(at),
      ])
      return {
        body,
        entries: infos.map(({ keyArgs, value }): ReferendumEntry => ({
          index: keyArgs[0],
          info: value as ReferendumEntry["info"],
        })),
        metadata: new Map(metadata.map(({ keyArgs, value }) => [keyArgs[0], value.toLowerCase()])),
      }
    }),
  ])
  const statuses = found.map(({ keyArgs, value }) => ({ hash: keyArgs[0], status: value }))
  const oldStatuses = oldFound.map(({ keyArgs, value }) => ({ hash: keyArgs[0], status: value }))
  const lengths = lengthsIn(statuses, oldStatuses)

  // A call named by a hash alone is read with the length that its status records.
  const byHash = async (hash: string | null) => {
    const len = hash === null ? undefined : lengths.get(hash)
    return hash !== null && len !== undefined
      ? ((await readPreimage(chain, hash, len, at)) ?? null)
      : null
  }
  const bytesOf = (call: Bounded) =>
    call.type === "Legacy"
      ? byHash(proposalHash(call))
      : proposalBytes(call, ([hash, len]) => readPreimage(chain, hash, len, at))
  const held = async (
    body: Holder,
    index: number,
    call: Bounded,
    metadata: string | null = null,
  ): Promise<PendingCall> => ({
    chain,
    body,
    index,
    hash: proposalHash(call),
    bytes: await bytesOf(call),
    metadata,
  })
  const pending = [
    ...bodies.flatMap(({ body, entries, metadata }) =>
      openIn(entries).map(({ index, proposal }) =>
        held(body, index, proposal, metadata.get(index) ?? null),
      ),
    ),
    ...agenda.flatMap(({ keyArgs, value }) =>
      value.flatMap((task) => (task ? [held("scheduler", keyArgs[0], task.call as Bounded)] : [])),
    ),
    ...deferred.map(async ({ keyArgs, value }): Promise<PendingCall> => {
      const hash = keyArgs[0].toLowerCase()
      return {
        chain,
        body: "whitelist",
        index: value,
        hash,
        bytes: await byHash(hash),
        metadata: null,
      }
    }),
  ]
  return {
    chain,
    refunds: bodies.flatMap(({ body, entries }) =>
      body === "ambassador" ? [] : refundsIn(body, entries),
    ),
    preimages: preimagesIn(statuses, oldStatuses),
    pending: await Promise.all(pending),
    noted: [...lengths].map(([hash, len]) => ({ chain, hash, len })),
  }
}

/** A preimage decoded as a call of its chain. Null if it cannot be read or is too long. */
async function preimageCall(
  chain: ChainId,
  preimage: OwnedPreimage,
  at: At,
): Promise<CallNode | null> {
  const { hash, len } = preimage
  if (len === null || len > DECODE_MAX) return null
  const read = async () => {
    const bytes = await readPreimage(chain, hash, len, at)
    return bytes ? decodeCall({ id: chain }, bytes) : null
  }
  return (await orNothing(read(), DECODE_MS)) ?? null
}

/**
 * Look on every chain for the deposits and preimages that the accounts can take back.
 *
 * Fails if Polkadot Asset Hub or Collectives cannot be read. A call on either may need a preimage
 * on the other, or on Kusama Asset Hub, so nothing can be offered without both. A chain of
 * another network that cannot be read is left out and named in `unread`: Its referenda have no
 * say over Polkadot, so what is on Polkadot's chains can be told without it.
 *
 * Each chain is read at one block, the last that was finalized when the search began. A preimage
 * that a call names is read whatever its length, and the search fails if that read does.
 */
export async function loadDeposits(addresses: string[]): Promise<Found> {
  const release = holdClients()
  try {
    // Before the reads, so that what is found is never taken for newer than it is.
    const loadedAt = Date.now()
    const blocks = new Map<ChainId, At>()
    const stateOf = async (chain: ChainId) => {
      const at = { at: (await getClient(chain).getFinalizedBlock()).hash }
      blocks.set(chain, at)
      return chainState(chain, at)
    }
    const blockOf = (chain: ChainId) => {
      const at = blocks.get(chain)
      if (!at) throw new Error(`${chainLabel({ id: chain })} was not read`)
      return at
    }
    const reads = await Promise.allSettled(
      DEPOSIT_CHAINS.map((chain) =>
        orReject(
          stateOf(chain),
          CHAINS[chain].network === "polkadot" ? SEARCH_MS : OTHER_MS,
          `${chainLabel({ id: chain })} did not answer in time`,
        ),
      ),
    )
    const states: ChainState[] = []
    const unread: ChainId[] = []
    reads.forEach((read, i) => {
      if (read.status === "fulfilled") states.push(read.value)
      else if (CHAINS[DEPOSIT_CHAINS[i]].network === "polkadot") throw read.reason
      else unread.push(DEPOSIT_CHAINS[i])
    })
    const pending = await withNamed(
      states.flatMap((state) => state.pending),
      states.flatMap((state) => state.noted),
      ({ chain, hash, len }) =>
        orReject(
          readPreimage(chain, hash, len, blockOf(chain)),
          DECODE_MS,
          `A preimage on ${chainLabel({ id: chain })} was not read in time`,
        ),
    )
    const accounts = await Promise.all(
      depositsOf(addresses, states, pending).map(async (found) => ({
        ...found,
        preimages: await Promise.all(
          found.preimages.map(async (p) => ({
            ...p,
            call: await preimageCall(found.chain, p, blockOf(found.chain)),
          })),
        ),
      })),
    )
    return { accounts, loadedAt, unread, unknown: unknownIn(pending) }
  } finally {
    release()
  }
}

/** One thing to take back in a transaction: a deposit of a referendum, or a preimage's deposit. */
export type Item =
  { kind: Refund["kind"]; body: Refund["body"]; index: number } | { kind: "preimage"; hash: string }

/**
 * One batch on `chain` that takes back up to `MAX_ITEMS` deposits: `refund_decision_deposit` or
 * `refund_submission_deposit` for a referendum, and `unnote_preimage` for a preimage. With
 * `votes`, the batch also removes that account's stale votes and lowers its voting locks, as
 * `cleanupTx` does.
 *
 * The batch is all or nothing. The account that signs it must be the one that noted the
 * preimages. Refunds go to whoever placed the deposit.
 */
export function depositsTx(chain: ChainId, items: Item[], votes: Cleanup | null = null) {
  if (!DEPOSIT_CHAINS.includes(chain)) throw new Error("The chain holds no deposits")
  if (items.length === 0) throw new Error("Nothing to take back")
  if (items.length > MAX_ITEMS) throw new Error(`A batch takes at most ${MAX_ITEMS} deposits`)
  const body: Refund["body"] = chain === "collectives" ? "fellowship" : "open"
  if (items.some((item) => item.kind !== "preimage" && item.body !== body))
    throw new Error("The referenda are not on the chain of the batch")

  if (chain === "collectives") {
    if (votes) throw new Error("Votes on public referenda are not on Collectives")
    const api = collectivesApi()
    const calls = items.map((item) =>
      item.kind === "preimage"
        ? api.tx.Preimage.unnote_preimage({ hash: item.hash }).decodedCall
        : item.kind === "decision"
          ? api.tx.FellowshipReferenda.refund_decision_deposit({ index: item.index }).decodedCall
          : api.tx.FellowshipReferenda.refund_submission_deposit({ index: item.index }).decodedCall,
    )
    return api.tx.Utility.batch_all({ calls })
  }

  const network = CHAINS[chain].network
  if (votes && votes.network !== network)
    throw new Error("The votes are not on the chain of the batch")
  const api = assetHubApi(network)
  const calls = items.map((item) =>
    item.kind === "preimage"
      ? api.tx.Preimage.unnote_preimage({ hash: item.hash }).decodedCall
      : item.kind === "decision"
        ? api.tx.Referenda.refund_decision_deposit({ index: item.index }).decodedCall
        : api.tx.Referenda.refund_submission_deposit({ index: item.index }).decodedCall,
  )
  return api.tx.Utility.batch_all({ calls: [...calls, ...(votes ? cleanupCalls(votes) : [])] })
}

/**
 * Whether taking back the preimage's deposit takes it from a call that is yet to be made, at once
 * or, if the chain holds a request for it, when that request ends.
 */
export const endangers = (preimage: FoundPreimage) => preimage.uses.length > 0

/** One line of what an account can take back: the item for the transaction, and what it is. */
export type Listed = { key: string; item: Item; amount: bigint } & (
  { type: "refund"; refund: Refund } | { type: "preimage"; preimage: FoundPreimage }
)

/** What an account can take back on a chain, in the order shown: refunds, then preimages. */
export function listed(found: AccountDeposits): Listed[] {
  return [
    ...found.refunds.map((refund): Listed => {
      const { kind, body, index, amount } = refund
      return {
        key: `${kind}-${index}`,
        item: { kind, body, index },
        amount,
        type: "refund",
        refund,
      }
    }),
    ...found.preimages.map((preimage): Listed => {
      const { hash, amount } = preimage
      return {
        key: `preimage-${hash}`,
        item: { kind: "preimage", hash },
        amount,
        type: "preimage",
        preimage,
      }
    }),
  ]
}

/** Whether a line is chosen before the user chooses: all but a preimage that `endangers`. */
export const tickedByDefault = (line: Listed) => line.type === "refund" || !endangers(line.preimage)

/** The lines that one transaction takes: the first `MAX_ITEMS` of those that are ticked. */
export const taken = (lines: Listed[], ticked: ReadonlySet<string>) =>
  lines.filter((line) => ticked.has(line.key)).slice(0, MAX_ITEMS)

/** Whether a search result and a set of stale votes are of the same account and network. */
export const sameOwner = (found: AccountDeposits, votes: Cleanup) =>
  NETWORKS[votes.network].assetHub === found.chain && sameAccount(found.address, votes.address)

/** Whether a result that was read at `loadedAt` may still be acted on at `now`. */
export const isFresh = (loadedAt: number, now: number) => now - loadedAt <= FRESH_MS

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * The holders of the calls of which some content is unknown, each once.
 *
 * Calls in the scheduler are left out. A call whose preimage was missing at its block stays in
 * the agenda for good and is not tried again (`service_agenda` in `pallet-scheduler`), so some
 * would always be listed.
 */
export function unknownIn(pending: PendingCall[]): HolderRef[] {
  const found = new Map<string, HolderRef>()
  for (const { chain, body, index, bytes } of pending)
    if (bytes === null && body !== "scheduler")
      found.set(`${chain}:${body}:${index}`, { chain, body, index })
  return [...found.values()]
}

/**
 * What to say of calls whose content is partly unknown: that a preimage which they name may be
 * offered without a warning. Null if there are none.
 */
export function unknownNote(unknown: HolderRef[]): string | null {
  const holders = [...new Set(unknown.map(holderLabel))]
  if (holders.length === 0) return null
  const one = holders.length === 1
  return (
    `What ${formatList(holders)} would dispatch is not all on chain, so a preimage that ` +
    `${one ? "it names" : "they name"} may not be marked.`
  )
}

/**
 * Why taking back a preimage's deposit would do harm: a sentence for each way in which a call
 * that is yet to be made needs it. Empty if none does.
 */
export function warnings(uses: Use[]): string[] {
  const unique = (how: Use["how"], name: (use: Use) => string) => [
    ...new Set(uses.filter((use) => use.how === how).map(name)),
  ]
  const one = (list: string[]) => list.length === 1
  const proposal = unique("proposal", holderLabel)
  // A referendum names the preimage in its call. A scheduled call is itself the call.
  const named = unique("named", (use) =>
    use.body === "scheduler" || use.body === "whitelist"
      ? holderLabel(use)
      : `the call of ${holderLabel(use)}`,
  )
  const metadata = unique("metadata", holderLabel)
  const deferred = unique("deferred", (use) => chainLabel({ id: use.chain }))
  return [
    ...(proposal.length > 0
      ? [
          `It is the call of ${formatList(proposal)}, which ${one(proposal) ? "is" : "are"} ` +
            "open. Without it, a referendum that passes enacts nothing.",
        ]
      : []),
    ...(deferred.length > 0
      ? [
          `It waits on ${formatList(deferred)} to be dispatched once it is whitelisted. ` +
            "Without it, that dispatch may fail.",
        ]
      : []),
    ...(named.length > 0
      ? [
          `${capitalized(formatList(named))} ${one(named) ? "names" : "name"} it and ` +
            `${one(named) ? "is" : "are"} yet to be made. Without it, ` +
            `${one(named) ? "that call" : "those calls"} may fail.`,
        ]
      : []),
    ...(metadata.length > 0
      ? [
          `It is the description of ${formatList(metadata)}, which ` +
            `${one(metadata) ? "is" : "are"} open.`,
        ]
      : []),
  ]
}
