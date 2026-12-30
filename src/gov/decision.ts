// What a Fellowship referendum decides about one member: to retain it at its rank, or to promote
// it. Such a referendum is described by what it asks, as in "Retain {member} at Rank I", only when
// its whole call is one of the three calls below, on a track whose origin may make that call.
//
// The calls are `approve`, `promote`, and `promote_fast` of `pallet-core-fellowship`. From an
// origin of the Fellowship's referenda, each is refused unless the origin carries a rank of at
// least the rank that the call names. The origins and the ranks that they carry are those of the
// Collectives runtime (`EnsureCanRetainAt`, `EnsureCanPromoteTo`, and `EnsureCanFastPromoteTo` in
// `fellowship/origins.rs` of `collectives-polkadot` in `polkadot-fellows/runtimes`). The track
// "retain at {r} Dan" is 10 plus r, "promote to {r} Dan" is 20 plus r, and "fast promote to {r}
// Dan" is 30 plus r. A test checks these against the names of the tracks in the bundled metadata.
// Root may make the calls too, and so may the public's Fellowship Admin track for `approve` and
// `promote`, but neither is an origin of a Fellowship referendum.
//
// The description says what the referendum asks, not that the chain will grant it. Each call also
// fails unless the core pallet tracks the member. Beyond that, `approve` fails unless the member
// holds the rank, `promote` unless the member holds the rank below and has waited long enough
// since its last promotion, and `promote_fast` unless the member's rank is lower than the one
// named.

import { collectivesApi } from "../chains"
import { isCallTo } from "./decode"
import type { Stage } from "./load"
import type { Wish } from "./member"

/**
 * What is decided about a member: to retain it at its rank, to promote it by one rank, or to
 * promote it without the wait between promotions, by one rank or more.
 */
export type DecisionKind = "retain" | "promote" | "fastPromote"

/** What a Fellowship referendum decides about one member. */
export interface MemberDecision {
  /** Whether the member is retained, promoted, or promoted without the wait. */
  kind: DecisionKind
  /** Address of the member. */
  who: string
  /** The rank that the member is retained at, or promoted to. */
  rank: number
}

/**
 * Each kind of decision: its call of `FellowshipCore`, the argument that names the rank, the ID
 * that its tracks count up from, and the highest rank that it has a track for.
 */
const KINDS = [
  { kind: "retain", call: "approve", rankArg: "at_rank", tracks: 10, highest: 6 },
  { kind: "promote", call: "promote", rankArg: "to_rank", tracks: 20, highest: 6 },
  { kind: "fastPromote", call: "promote_fast", rankArg: "to_rank", tracks: 30, highest: 3 },
] as const

/**
 * The track on which the Fellowship decides a decision of this kind about this rank. A track of
 * a higher rank of the same kind may decide it too.
 */
export const decisionTrack = (kind: DecisionKind, rank: number): number =>
  KINDS.find((k) => k.kind === kind)!.tracks + rank

/**
 * What the referendum decides about a member, if that is all that it does. Null unless it is a
 * Fellowship referendum whose call is `approve`, `promote`, or `promote_fast` itself, with nothing
 * around it, and whose track is of that kind and of the call's rank or a higher one. The chain
 * refuses the call from any other track, so such a referendum is not described as a decision.
 */
export function memberDecision(stage: Stage | undefined): MemberDecision | null {
  const call = stage?.call
  if (stage?.body !== "fellowship" || !call) return null
  if (!("id" in call.chain) || call.chain.id !== "collectives" || call.children.length > 0)
    return null
  const found = KINDS.find((k) => isCallTo(call, "FellowshipCore", k.call))
  if (!found) return null
  const args = (call.args ?? {}) as Record<string, unknown>
  const who = args.who
  const rank = args[found.rankArg]
  if (typeof who !== "string" || typeof rank !== "number" || !Number.isInteger(rank)) return null
  const trackRank = stage.trackId - found.tracks
  if (rank < 1 || rank > trackRank || trackRank > found.highest) return null
  return { kind: found.kind, who, rank }
}

/** The ranks as the Fellowship writes them, from rank 1. */
const NUMERALS = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"]

/**
 * A rank by its name, with the numeral that the Fellowship writes: "Rank III" for 3. It is
 * capitalized for the title of a card, which is in title case.
 */
export const rankLabel = (rank: number): string => `Rank ${NUMERALS[rank - 1] ?? rank}`

/**
 * The words of a decision before and after the member, so that the interface can put the member's
 * name between them: "Retain " and " at Rank I". They make a title, so they are in title case.
 */
export function decisionWords(decision: MemberDecision): [before: string, after: string] {
  const rank = rankLabel(decision.rank)
  if (decision.kind === "retain") return ["Retain ", ` at ${rank}`]
  return [decision.kind === "promote" ? "Promote " : "Fast-Promote ", ` to ${rank}`]
}

/** A decision in a line, with the member by its address: "Retain 16Xj… at Rank I". */
export function decisionTitle(decision: MemberDecision): string {
  const [before, after] = decisionWords(decision)
  return `${before}${decision.who}${after}`
}

/** What a member has put forward to argue for its retention or promotion. */
export interface Evidence {
  /** What the member asks for with it. */
  wish: Wish
  /** The evidence as the chain has it. */
  bytes: Uint8Array
}

/**
 * The evidence that each of the members has on record, in the order given. Null for a member that
 * has none. The chain drops a member's evidence when the member is retained or promoted, so what
 * is on record was put forward since.
 *
 * This is a storage read. No runtime API or view function of Collectives gives evidence.
 */
export async function loadEvidence(members: string[]): Promise<(Evidence | null)[]> {
  if (members.length === 0) return []
  const found = await collectivesApi().query.FellowshipCore.MemberEvidence.getValues(
    members.map((member) => [member] as [string]),
  )
  return found.map((entry) => (entry ? { wish: entry[0].type, bytes: entry[1] } : null))
}
