// The standing of a Fellowship member: when its rank must next be proven, when it may be promoted,
// the evidence it has put forward, and its salary. Also the transactions that a member makes on
// these, and the referenda that decide its retention and promotion.
//
// How the chain behaves, from `pallet-core-fellowship` and `pallet-salary` in `polkadot-sdk`, and
// from the configuration of Collectives in `polkadot-fellows/runtimes`:
//
// - The core pallet counts Relay Chain blocks (its `BlockNumberProvider` is the Relay Chain).
//   Anyone may demote a member of rank r once `demotion_period[r - 1]` blocks have passed since
//   its `last_proof`. A period of zero means that the rank is never demoted. A candidate, of rank
//   0, may be removed after `offboard_timeout` instead.
// - A member of rank r may be promoted once `min_promotion_period[r]` blocks have passed since its
//   `last_promotion`. `approve` and `promote` both set `last_proof` again.
// - Referenda with the origins `RetainAt{r}Dan` and `PromoteTo{r}Dan` decide `approve` and
//   `promote`. They exist for ranks 1 to 6. A member opens them from rank 3. (A list of allowed
//   proposers and the voice origins may also open them, which the page does not offer.)
// - The salary pallet counts Collectives blocks. A cycle is a registration period and then a
//   payout period. A member that registered is paid what it registered. One that did not may
//   still claim in the payout period, from what is left of the budget. A payout period has no
//   end of its own: It ends when someone starts the next cycle. A payment is sent over XCM and
//   can fail on Asset Hub. `check_payment` then lets the member claim it again in the same cycle.
// - The salary is paid in an asset on Asset Hub that a parameter of Collectives names.
//
// No runtime API or view function of Collectives gives any of this, so it is read from storage.
// The metadata of the salary asset is asked of a view function of Asset Hub.

import {
  assetHubApi,
  collectivesApi,
  COLLECTIVES_BLOCK_MS,
  getClient,
  RELAY_BLOCK_MS,
} from "../chains"
import { orNothing, orReject } from "../util"
import { isCallTo, walk } from "./decode"
import type { Proposal, Stage } from "./load"
import { type ProxyType, sameAccount } from "./proxy"

type Api = ReturnType<typeof collectivesApi>

/** What a member asks for with its evidence. */
export type Wish = "Retention" | "Promotion"

/** A span of blocks on one clock: from when it began to the block at which it is due. */
export interface Span {
  /** The block at which it began. */
  from: number
  /** The block at which it is due. */
  at: number
}

/** Where the salary cycle is, and what the member has done in it. Blocks are of Collectives. */
export interface SalaryCycle {
  /** Index of the cycle. */
  index: number
  /** The block at which the cycle began, and with it its registration period. */
  start: number
  /** The first block of its payout period. */
  payoutFrom: number
  /** The block from which anyone may start the next cycle. */
  end: number
  /** The budget of the cycle. */
  budget: bigint
  /** What all members together have registered for in this cycle. */
  registered: bigint
  /** What has been paid to members that did not register. */
  unregisteredPaid: bigint
  /** The member's claim. */
  claim: Claim
}

/** The member's claim in the current salary cycle. */
export type Claim =
  /** The member has not joined the payroll. */
  | { type: "notInducted" }
  /**
   * Nothing is left to claim in this cycle: The member joined the payroll in it, or was paid and
   * the payment was checked. The chain records both the same way.
   */
  | { type: "done" }
  /** The member has neither registered nor been paid in this cycle. */
  | { type: "open" }
  /** The member registered for this amount in this cycle. */
  | { type: "registered"; amount: bigint }
  /**
   * This amount was sent to the member in this cycle. Whether it arrived is known only once the
   * payment is checked.
   */
  | { type: "sent"; amount: bigint }

/** What is known of a Fellowship member, as read at one moment. */
export interface Member {
  /** The member's account. */
  address: string
  /** Its rank. Zero for a candidate. */
  rank: number
  /** Whether the core pallet tracks the member. Without that, it has no deadlines or salary. */
  tracked: boolean
  /** Whether the member is active, which sets its salary. */
  active: boolean
  /**
   * Since when the rank was last proven, and from when anyone may demote the member, in Relay
   * Chain blocks. For a candidate, from when it may be removed. Null if the rank is never demoted.
   */
  demotion: Span | null
  /**
   * Since when the member was last promoted, and from when it may be promoted again, in Relay
   * Chain blocks. A demotion does not change when it was last promoted. Null if there is no rank
   * above.
   */
  promotion:
    | (Span & {
        /** The rank to which the member may be promoted. */
        toRank: number
      })
    | null
  /** What the member has put forward, and what it asks for. Null if nothing. */
  evidence: {
    /** What the member asks for. */
    wish: Wish
    /** The evidence as the chain has it. */
    bytes: Uint8Array
  } | null
  /** The most bytes that evidence may have. */
  evidenceLimit: number
  /** The salary of the member's rank per cycle, when active and when passive. */
  pay: {
    /** The salary when active. */
    active: bigint
    /** The salary when passive. */
    passive: bigint
  }
  /** The salary cycle. Null if the payroll has not started. */
  salary: SalaryCycle | null
  /** Current block of the Relay Chain, as Collectives last saw it. */
  relayNow: number
  /** Current block of Collectives. */
  collectivesNow: number
  /** Wall-clock time of the read, in milliseconds. */
  loadedAt: number
}

/** Ranks whose retention and promotion the Fellowship decides with its own referenda. */
const RETAIN_ORIGINS = {
  1: "RetainAt1Dan",
  2: "RetainAt2Dan",
  3: "RetainAt3Dan",
  4: "RetainAt4Dan",
  5: "RetainAt5Dan",
  6: "RetainAt6Dan",
} as const
const PROMOTE_ORIGINS = {
  1: "PromoteTo1Dan",
  2: "PromoteTo2Dan",
  3: "PromoteTo3Dan",
  4: "PromoteTo4Dan",
  5: "PromoteTo5Dan",
  6: "PromoteTo6Dan",
} as const

/** A referendum on a member: to retain it at its rank, or to promote it by one. */
export type MemberReferendum = "retain" | "promote"

/**
 * The rank that a referendum of this kind is about: the member's own rank for a retention, and
 * the next one for a promotion.
 */
export const referendumRank = (kind: MemberReferendum, rank: number) =>
  kind === "retain" ? rank : rank + 1

/** The origin of the referendum, if the Fellowship decides it with its own referenda. */
function referendumOrigin(kind: MemberReferendum, rank: number) {
  const target = referendumRank(kind, rank)
  const origins: Record<number, string> = kind === "retain" ? RETAIN_ORIGINS : PROMOTE_ORIGINS
  return origins[target] ?? null
}

/** Whether the Fellowship decides a referendum of this kind for a member of this rank. */
export const hasReferendum = (kind: MemberReferendum, rank: number) =>
  referendumOrigin(kind, rank) !== null

/**
 * The track of the referendum: "retain at {rank}" is 10 plus the rank, and "promote to {rank}" is
 * 20 plus the rank. A test checks these against the names of the tracks in the bundled metadata.
 */
export const referendumTrack = (kind: MemberReferendum, rank: number) =>
  (kind === "retain" ? 10 : 20) + referendumRank(kind, rank)

/** The call that a referendum of this kind dispatches for the member. */
export function referendumCall(kind: MemberReferendum, who: string, rank: number) {
  const core = collectivesApi().tx.FellowshipCore
  return kind === "retain"
    ? core.approve({ who, at_rank: rank })
    : core.promote({ who, to_rank: rank + 1 })
}

type SubmitArgs = Parameters<Api["tx"]["FellowshipReferenda"]["submit"]>[0]

/**
 * The transaction that opens the referendum, given the encoded call of `referendumCall`. The call
 * is small, so it is carried in the referendum itself and needs no preimage. It is dispatched in
 * the block after the referendum passes, the earliest that the referenda pallet allows. Throws if
 * the Fellowship does not decide such a referendum.
 */
export function referendumTx(kind: MemberReferendum, rank: number, call: Uint8Array) {
  const origin = referendumOrigin(kind, rank)
  if (origin === null)
    throw new Error(`The Fellowship has no referendum to ${kind} a member of rank ${rank}`)
  return collectivesApi().tx.FellowshipReferenda.submit({
    proposal_origin: {
      type: "FellowshipOrigins",
      value: { type: origin, value: undefined },
    } as SubmitArgs["proposal_origin"],
    proposal: { type: "Inline", value: call },
    enactment_moment: { type: "After", value: 1 },
  })
}

/** An open Fellowship referendum on the member, and the rank that its call names. */
export interface OpenOn {
  /** The referendum. */
  stage: Stage
  /** The rank retained, or the rank promoted to. */
  rank: number
}

/**
 * The open Fellowship referenda that would retain or promote the member of rank `rank`, by kind.
 * A retention counts only at the member's rank, and a promotion only to a higher one, since the
 * chain refuses the others. Fast promotions count as promotions.
 */
export function referendaOn(
  proposals: Proposal[],
  address: string,
  rank: number,
): Partial<Record<MemberReferendum, OpenOn>> {
  const found: Partial<Record<MemberReferendum, OpenOn>> = {}
  for (const proposal of proposals) {
    const stage = proposal.fellowship
    if (!stage?.call) continue
    for (const node of walk(stage.call)) {
      const args = node.args as { who?: unknown; at_rank?: unknown; to_rank?: unknown } | null
      if (typeof args?.who !== "string" || !sameAccount(args.who, address)) continue
      if (isCallTo(node, "FellowshipCore", "approve") && args.at_rank === rank)
        found.retain ??= { stage, rank }
      else if (
        (isCallTo(node, "FellowshipCore", "promote") ||
          isCallTo(node, "FellowshipCore", "promote_fast")) &&
        typeof args.to_rank === "number" &&
        args.to_rank > rank
      )
        found.promote ??= { stage, rank: args.to_rank }
    }
  }
  return found
}

/** The parameters of the core pallet, as far as the deadlines need them. */
interface Params {
  demotion_period: number[]
  min_promotion_period: number[]
  offboard_timeout: number
}

/**
 * From when anyone may demote a member of this rank, given when it last proved its rank. Null if
 * the rank is never demoted.
 */
export function demotionOf(rank: number, lastProof: number, params: Params): Span | null {
  const period = rank === 0 ? params.offboard_timeout : params.demotion_period[rank - 1]
  if (!period) return null
  return { from: lastProof, at: lastProof + period }
}

/**
 * From when a member of this rank may be promoted, given when it was last promoted. Null if there
 * is no rank above.
 */
export function promotionOf(
  rank: number,
  lastPromotion: number,
  params: Params,
  maxRank: number,
): (Span & { toRank: number }) | null {
  const period = params.min_promotion_period[rank]
  if (rank >= maxRank || period === undefined) return null
  return { from: lastPromotion, at: lastPromotion + period, toRank: rank + 1 }
}

/** The member's claim, from its entry in `FellowshipSalary.Claimant`. */
export function claimOf(
  claimant:
    | {
        last_active: number
        status: { type: string; value?: unknown }
      }
    | undefined,
  cycle: number,
): Claim {
  if (!claimant) return { type: "notInducted" }
  if (claimant.last_active < cycle) return { type: "open" }
  const { status } = claimant
  if (status.type === "Registered") return { type: "registered", amount: status.value as bigint }
  if (status.type === "Attempted")
    return { type: "sent", amount: (status.value as { amount: bigint }).amount }
  return { type: "done" }
}

/** What the member can do about its salary now, or why it cannot do anything. */
export type SalaryStep =
  /** Join the payroll, to claim from the next cycle. */
  | { type: "induct" }
  /** Register for this amount, to be paid it in the payout period. */
  | { type: "register"; amount: bigint }
  /** Wait for the payout period, at this block, to claim what was registered. */
  | { type: "waitPayout"; amount: bigint; at: number }
  /** Claim this amount. `registered` says whether it was registered. */
  | { type: "payout"; amount: bigint; registered: boolean }
  /**
   * Check a payment of this amount that was sent, so that it can be claimed again if it failed.
   * It must be done before the next cycle starts, which anyone may from block `end`.
   */
  | { type: "checkPayment"; amount: bigint; end: number }
  /** Start the next cycle. Anyone may. */
  | { type: "startCycle" }
  /** Nothing to do until the next cycle, which anyone may start from this block. */
  | { type: "waitCycle"; at: number; reason: "done" | "empty" | "zero" }

/** The parts in a whole of a `Perbill`. */
const PERBILL = 1_000_000_000n

/**
 * What the member can do about its salary now. `salary` is what its rank and activity give per
 * cycle, and `now` the current block of Collectives.
 */
export function salaryStep(cycle: SalaryCycle, salary: bigint, now: number): SalaryStep {
  const { claim } = cycle
  const over = now >= cycle.end
  if (claim.type === "notInducted") return { type: "induct" }
  // A payment that was sent is checked before the cycle ends, since a failed one can be claimed
  // again only in its own cycle.
  if (claim.type === "sent") return { type: "checkPayment", amount: claim.amount, end: cycle.end }
  if (claim.type === "done")
    return over ? { type: "startCycle" } : { type: "waitCycle", at: cycle.end, reason: "done" }
  if (now < cycle.payoutFrom) {
    if (claim.type === "registered")
      return { type: "waitPayout", amount: claim.amount, at: cycle.payoutFrom }
    return salary === 0n
      ? { type: "waitCycle", at: cycle.end, reason: "zero" }
      : { type: "register", amount: salary }
  }
  if (claim.type === "registered") {
    // When the registrations exceed the budget, each is paid in proportion, as the pallet
    // computes it: `Perbill::from_rational(budget, registered).mul_floor(amount)`, which rounds
    // down both the ratio and the product.
    const amount =
      cycle.registered <= cycle.budget
        ? claim.amount
        : (claim.amount * ((cycle.budget * PERBILL) / cycle.registered)) / PERBILL
    return { type: "payout", amount, registered: true }
  }
  const left = cycle.budget - cycle.registered - cycle.unregisteredPaid
  const amount = salary < left ? salary : left > 0n ? left : 0n
  if (amount > 0n) return { type: "payout", amount, registered: false }
  if (over) return { type: "startCycle" }
  return { type: "waitCycle", at: cycle.end, reason: salary === 0n ? "zero" : "empty" }
}

/** The wall-clock time of a block, given the current block and the time it was read. */
export const relayTime = (member: Pick<Member, "relayNow" | "loadedAt">, block: number) =>
  member.loadedAt + (block - member.relayNow) * RELAY_BLOCK_MS

/** The wall-clock time of a block of Collectives, given when the member was read. */
export const collectivesTime = (
  member: Pick<Member, "collectivesNow" | "loadedAt">,
  block: number,
) => member.loadedAt + (block - member.collectivesNow) * COLLECTIVES_BLOCK_MS

/** A month of Relay Chain blocks: Within it, a demotion is close. */
export const DEMOTION_WARNING = (30 * 86_400_000) / RELAY_BLOCK_MS

/** How close a demotion is: not yet near, within `DEMOTION_WARNING`, or possible now. */
export type DemotionTone = "calm" | "soon" | "overdue"

/** How close the member's demotion is. A rank that is never demoted is calm. */
export function demotionTone(member: Pick<Member, "demotion" | "relayNow">): DemotionTone {
  const { demotion, relayNow } = member
  if (!demotion) return "calm"
  if (relayNow >= demotion.at) return "overdue"
  return demotion.at - relayNow <= DEMOTION_WARNING ? "soon" : "calm"
}

/**
 * How alarmed the panel of the member is. A referendum on its retention or promotion keeps the
 * rank if it passes, so while one is open, a demotion that is near needs nothing more of the
 * member. One that is possible now still alarms: Anyone may demote the member before the
 * referendum ends.
 */
export function panelTone(
  member: Pick<Member, "demotion" | "relayNow">,
  referenda: Partial<Record<MemberReferendum, OpenOn>>,
): DemotionTone {
  const tone = demotionTone(member)
  return tone === "soon" && (referenda.retain || referenda.promote) ? "calm" : tone
}

/** What the member can ask for: to keep a rank it has, and to rise if there is a rank above. */
export function wishesOf(member: Pick<Member, "rank" | "promotion">): Wish[] {
  const wishes: Wish[] = []
  if (member.rank > 0) wishes.push("Retention")
  if (member.promotion) wishes.push("Promotion")
  return wishes
}

/**
 * The wish to offer first: the one on record, if the member can still ask for it. Otherwise
 * promotion once it is possible, unless the rank is about to be lost.
 */
export function firstWish(
  member: Pick<Member, "rank" | "promotion" | "evidence" | "demotion" | "relayNow">,
): Wish {
  const wishes = wishesOf(member)
  if (member.evidence && wishes.includes(member.evidence.wish)) return member.evidence.wish
  if (!wishes.includes("Retention")) return "Promotion"
  if (!wishes.includes("Promotion")) return "Retention"
  return member.relayNow >= member.promotion!.at && demotionTone(member) === "calm"
    ? "Promotion"
    : "Retention"
}

/**
 * Read what is known of a Fellowship member. Null if the account has no rank. Storage is read
 * since no runtime API or view function gives any of it.
 */
export async function loadMember(address: string): Promise<Member | null> {
  const api = collectivesApi()
  const [
    rank,
    params,
    status,
    evidence,
    evidenceLimit,
    maxRank,
    registration,
    payout,
    cycle,
    claimant,
    relayNow,
    collectivesNow,
  ] = await Promise.all([
    api.query.FellowshipCollective.Members.getValue(address),
    api.query.FellowshipCore.Params.getValue(),
    api.query.FellowshipCore.Member.getValue(address),
    api.query.FellowshipCore.MemberEvidence.getValue(address),
    api.constants.FellowshipCore.EvidenceSize(),
    api.constants.FellowshipCore.MaxRank(),
    api.constants.FellowshipSalary.RegistrationPeriod(),
    api.constants.FellowshipSalary.PayoutPeriod(),
    api.query.FellowshipSalary.Status.getValue(),
    api.query.FellowshipSalary.Claimant.getValue(address),
    // The core pallet counts the blocks of the Relay Chain, as Collectives last saw them.
    api.query.ParachainSystem.LastRelayChainBlockNumber.getValue(),
    getClient("collectives")
      .getFinalizedBlock()
      .then((b) => b.number),
  ])
  if (rank === undefined) return null
  const index = rank - 1
  return {
    address,
    rank,
    tracked: status !== undefined,
    active: status?.is_active ?? false,
    demotion: status ? demotionOf(rank, status.last_proof, params) : null,
    promotion: status ? promotionOf(rank, status.last_promotion, params, maxRank) : null,
    evidence: evidence ? { wish: evidence[0].type, bytes: evidence[1] } : null,
    evidenceLimit,
    pay: {
      active: params.active_salary[index] ?? 0n,
      passive: params.passive_salary[index] ?? 0n,
    },
    salary: cycle
      ? {
          index: cycle.cycle_index,
          start: cycle.cycle_start,
          payoutFrom: cycle.cycle_start + registration,
          end: cycle.cycle_start + registration + payout,
          budget: cycle.budget,
          registered: cycle.total_registrations,
          unregisteredPaid: cycle.total_unregistered_paid,
          claim: claimOf(claimant, cycle.cycle_index),
        }
      : null,
    relayNow,
    collectivesNow,
    loadedAt: Date.now(),
  }
}

/** The salary per cycle that the member is paid now, given whether it is active. */
export const salaryOf = (member: Pick<Member, "active" | "pay">) =>
  member.active ? member.pay.active : member.pay.passive

/** The asset in which the salary is paid, as far as showing amounts needs it. */
export interface SalaryAsset {
  /** Its symbol, such as "USDT". */
  symbol: string
  /** Its decimal places. */
  decimals: number
}

/** An XCM location, as far as the salary asset needs it. */
export type Location = { parents: number; interior: { type: string; value?: unknown } }

/** Whether `location` is the Asset Hub of Polkadot, as Collectives locates it. */
export const isAssetHub = (location: Location) =>
  location.parents === 1 &&
  location.interior.type === "X1" &&
  (location.interior.value as { type?: string; value?: unknown })?.type === "Parachain" &&
  (location.interior.value as { value?: unknown }).value === 1000

/**
 * The index of an asset of Asset Hub's `Assets` pallet (instance 50), given its location from
 * Asset Hub. Null if it is in another pallet, such as `ForeignAssets`.
 */
export function localAsset(location: Location): bigint | null {
  if (location.parents !== 0 || location.interior.type !== "X2") return null
  const [pallet, index] = location.interior.value as { type: string; value: unknown }[]
  return pallet.type === "PalletInstance" && pallet.value === 50 && index.type === "GeneralIndex"
    ? BigInt(index.value as bigint | number)
    : null
}

/**
 * The text of a symbol, without control and formatting characters, which could reorder or hide
 * what is around it. Null if nothing is left.
 */
export function symbolText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    const clean = text.replace(/[\p{C}\s]/gu, "").slice(0, 12)
    return clean === "" ? null : clean
  } catch {
    return null
  }
}

const ASSET_TIMEOUT_MS = 20_000
let salaryAsset: Promise<SalaryAsset | null> | null = null

/**
 * The asset in which the salary is paid, from the parameter of Collectives that names it, and its
 * symbol and decimals from Asset Hub. Null if that cannot be told: The parameter may not be set,
 * in which case the runtime uses a default that the metadata does not give, or the asset may not
 * be on Asset Hub. Read once; a failed read is tried again on the next call.
 */
export function loadSalaryAsset(): Promise<SalaryAsset | null> {
  salaryAsset ??= readSalaryAsset().then(
    (asset) => {
      if (asset === null) salaryAsset = null
      return asset
    },
    () => {
      salaryAsset = null
      return null
    },
  )
  return salaryAsset
}

async function readSalaryAsset(): Promise<SalaryAsset | null> {
  const stored = await orNothing(
    collectivesApi().query.Parameters.Parameters.getValue({
      type: "FellowshipSalary",
      value: { type: "SalaryConfig", value: undefined },
    }),
    ASSET_TIMEOUT_MS,
  )
  if (stored?.type !== "FellowshipSalary" || stored.value.type !== "SalaryConfig") return null
  const asset = stored.value.value.asset
  if (asset.type !== "V4" && asset.type !== "V5") return null
  const { location, asset_id } = asset.value as { location: Location; asset_id: Location }
  if (!isAssetHub(location)) return null
  const api = assetHubApi("polkadot")
  const local = localAsset(asset_id)
  const metadata = await orNothing(
    local === null
      ? // Locations of XCM version 5 are the same on both chains. Asset Hub checks the argument.
        api.view.ForeignAssets.get_metadata(asset_id as never)
      : api.view.Assets.get_metadata(Number(local)),
    ASSET_TIMEOUT_MS,
  )
  const symbol = metadata && symbolText(metadata.symbol)
  return metadata && symbol ? { symbol, decimals: metadata.decimals } : null
}

/**
 * Evidence as text, if it is text: valid UTF-8 without control or formatting characters, other
 * than line breaks and tabs. Null if it is not, such as when it is the hash of a document.
 */
export function evidenceText(bytes: Uint8Array): string | null {
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  return /[\p{Cc}\p{Cf}]/u.test(text.replace(/[\n\t\r]/g, "")) || text.trim() === "" ? null : text
}

/** The repository where members argue for their retention and promotion, in pull requests. */
export const EVALUATIONS_REPO = "https://github.com/polkadot-fellows/Evaluations"

/** The link to pull request `pr` of the Evaluations repository. */
export const evaluationLink = (pr: number) => `${EVALUATIONS_REPO}/pull/${pr}`

/**
 * The number of the pull request of the Evaluations repository that `text` links to, or null if
 * it is not such a link and nothing else. A link to a page of the pull request, such as its files,
 * counts.
 */
export function evaluationPr(text: string): number | null {
  const match =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/polkadot-fellows\/evaluations\/pull\/(\d{1,9})(?:[/?#][^\s]*)?$/i.exec(
      text.trim(),
    )
  const pr = match ? Number(match[1]) : 0
  return pr > 0 ? pr : null
}

/** The transaction that sets whether the member is active, which sets its salary. */
export const setActiveTx = (active: boolean) =>
  collectivesApi().tx.FellowshipCore.set_active({ is_active: active })

/** The transaction that puts forward evidence and a wish, replacing any evidence on record. */
export const evidenceTx = (wish: Wish, evidence: Uint8Array) =>
  collectivesApi().tx.FellowshipCore.submit_evidence({
    wish: { type: wish, value: undefined },
    evidence,
  })

/** The transaction that takes the salary step, if it is one that a transaction takes. */
export function salaryTx(step: SalaryStep) {
  const salary = collectivesApi().tx.FellowshipSalary
  switch (step.type) {
    case "induct":
      return salary.induct()
    case "register":
      return salary.register()
    case "payout":
      return salary.payout()
    case "checkPayment":
      return salary.check_payment()
    case "startCycle":
      return salary.bump()
    default:
      return null
  }
}

/** What a member can do on its own, which a proxy may or may not permit. */
export type MemberAction =
  "setActive" | "evidence" | "induct" | "register" | "payout" | "checkPayment" | "startCycle"

const permits = new Map<string, Promise<Set<MemberAction>>>()
/** How long the chain is given to say what a kind of proxy permits, in milliseconds. */
const PERMITS_TIMEOUT_MS = 20_000

/**
 * The member actions that a kind of proxy permits, asked of the chain's view function as in
 * `permissions` of `proxy.ts`. The runtime decides by the pallet and the call, so the arguments of
 * the calls asked about do not matter. Asked once for each kind; a failed answer is asked again on
 * the next call, and an answer that does not come in time counts as failed.
 */
export function proxyPermits(proxyType: ProxyType): Promise<Set<MemberAction>> {
  let answer = permits.get(proxyType.type)
  if (!answer) {
    answer = askPermits(proxyType)
    answer.catch(() => permits.delete(proxyType.type))
    permits.set(proxyType.type, answer)
  }
  return answer
}

async function askPermits(proxyType: ProxyType): Promise<Set<MemberAction>> {
  const api = collectivesApi()
  const salary = api.tx.FellowshipSalary
  const calls: [MemberAction, { decodedCall: unknown }][] = [
    ["setActive", setActiveTx(true)],
    ["evidence", evidenceTx("Retention", new Uint8Array())],
    ["induct", salary.induct()],
    ["register", salary.register()],
    ["payout", salary.payout()],
    ["checkPayment", salary.check_payment()],
    ["startCycle", salary.bump()],
  ]
  const answers = await orReject(
    Promise.all(
      calls.map(([, tx]) => api.view.Proxy.check_permissions(tx.decodedCall as never, proxyType)),
    ),
    PERMITS_TIMEOUT_MS,
    "Timed out asking what the proxy permits",
  )
  return new Set(calls.filter((_, i) => answers[i]).map(([action]) => action))
}

/** The action of a salary step, for asking whether a proxy permits it. */
export const salaryAction = (step: SalaryStep): MemberAction | null =>
  step.type === "induct" ||
  step.type === "register" ||
  step.type === "payout" ||
  step.type === "checkPayment" ||
  step.type === "startCycle"
    ? step.type
    : null
