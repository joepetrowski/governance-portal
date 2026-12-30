// What the panels that open referenda share besides their components: what was submitted from the
// page already, and what stands in the way of a submission.

import { createContext } from "react"
import type { FellowshipActor } from "../actor"
import { type Network, NETWORKS } from "../chains"
import { chainLabel } from "../gov/decode"
import { trackRead } from "../gov/groups"
import { type Proposal, type Snapshot, stageAnchor } from "../gov/load"
import { openOn } from "../gov/propose"
import { FELLOWSHIP_SUBMIT_RANK } from "../gov/release"
import type { PublicTrack } from "../gov/tracks"
import type { AccountStatus } from "../gov/votes"
import { formatBalance } from "./format"

/**
 * How a call on the whitelist of a network's Asset Hub is named: by the network and its hash. The
 * same bytes can be a call of both networks, where each must be whitelisted by a referendum of
 * its own.
 */
export const whitelistKey = (network: Network, hash: string): string => `${network}:${hash}`

/**
 * The key of the flow that opens the Fellowship referenda which whitelist the given calls, each
 * named by its `whitelistKey`. Every control that opens the same referenda uses it, so that they
 * are not opened twice. See `Flow.key`.
 */
export const fellowshipFlowKey = (...calls: string[]): string => `fellowship:${calls.join("+")}`

/**
 * The key of the flow that opens the public referendum for a call on a track of a network. See
 * `fellowshipFlowKey`.
 */
export const publicFlowKey = (network: Network, track: PublicTrack, hash: string): string =>
  `open:${network}:${track.id}:${hash}`

/**
 * The calls whose Fellowship referendum was submitted from this page, each named by its
 * `whitelistKey`, and the way to add to them. Several steps can open the same referendum, and the
 * list of proposals only shows it after finality, so the steps tell each other. See
 * `SentProvider`.
 */
export const SentContext = createContext<{
  /** The calls, by their keys. */
  sent: ReadonlySet<string>
  /** Add calls to them, by their keys. */
  markSent: (calls: string[]) => void
}>({ sent: new Set(), markSent: () => {} })

/**
 * Why whoever acts in the Fellowship for the selected account should not open the Fellowship
 * referendum that whitelists a call, if anything. `existing` is the proposal on the page that
 * already carries the call, if there is one.
 */
export function fellowshipBlock(
  existing: Proposal | undefined,
  actor: FellowshipActor | null,
  snapshot: Snapshot,
  /** Whether it was submitted from this page already, by this step or another. */
  sent: boolean,
): string | null {
  if (existing?.fellowship)
    return `Already open as Fellowship referendum #${existing.fellowship.index}.`
  if (sent) return "Submitted from this page. It appears in the list below once it is finalized."
  if (existing?.whitelist?.whitelisted) return "The Fellowship has already whitelisted this call."
  if (existing?.whitelist?.whitelisted === null)
    return "Whether the Fellowship has whitelisted this call could not be read. Try again shortly."
  if (snapshot.fellowshipUncertain)
    return (
      "Cannot tell whether a Fellowship referendum for this call is already open, because an " +
      "open Fellowship referendum could not be read in full. Try again shortly."
    )
  const status = actor?.status
  if (status && (status.rank ?? -1) < FELLOWSHIP_SUBMIT_RANK)
    return (
      `Needs a Fellowship member of rank ${FELLOWSHIP_SUBMIT_RANK} or higher. ` +
      (status.rank === null
        ? "The selected account is not a member."
        : actor.proxy
          ? `The member that the selected account acts for has rank ${status.rank}.`
          : `The selected account has rank ${status.rank}.`)
    )
  return null
}

/**
 * The anchors of the referenda of `existing` that are open already, by the step that would open
 * each: the Fellowship one, and the public one on `track`. A step that is blocked because its
 * referendum is open links to the card with its anchor. See `fellowshipBlock` and `publicBlock`.
 */
export function openAnchors(
  existing: Proposal | undefined,
  track: PublicTrack,
): { fellowship?: string; open?: string } {
  const open = openOn(existing, track)
  return {
    fellowship: existing?.fellowship && stageAnchor(existing.fellowship),
    open: open && stageAnchor(open),
  }
}

/**
 * What happens to a call on the Whitelisted Caller track when its public referendum is approved
 * before the Fellowship has whitelisted it (`dispatch_whitelisted_call_with_preimage` in
 * `pallet-whitelist`). It follows the sentence that says when the call is dispatched.
 */
export const DEFERRED_NOTE =
  "If the Fellowship has not whitelisted the call by then, the dispatch is deferred. Once the " +
  "call is whitelisted, any account can make it."

/**
 * Why the selected account should not open a public referendum on a track of a network, if
 * anything. `existing` is the proposal on the page that already carries the call, if there is one,
 * and `status` what is known of the selected account. `submissionDeposit` is what the submission
 * reserves besides the preimage.
 */
export function publicBlock(
  network: Network,
  track: PublicTrack,
  existing: Proposal | undefined,
  snapshot: Snapshot,
  status: AccountStatus | undefined,
  submissionDeposit: bigint,
): string | null {
  const { assetHub, name } = NETWORKS[network]
  const hub = chainLabel({ id: assetHub })
  // A public referendum for the call on another track is not this one.
  const open = openOn(existing, track)
  if (open) return `Already open as public referendum #${open.index}.`
  if (snapshot.pending.includes(network) || snapshot.unreachable.includes(network))
    return (
      `Cannot tell whether this referendum is already open, because the referenda of ${name} ` +
      "are not read yet. Try again shortly."
    )
  // The referenda on a track whose group is switched off are read once a referendum is built on
  // it, which takes a moment, or longer if the read fails. See `withProposed`.
  if (!trackRead(track.id, snapshot.groups))
    return (
      "Cannot tell whether this referendum is already open until the referenda on the " +
      `${track.label} track are read.`
    )
  if (status?.unread.includes(network))
    return `Unable to read the balance of the selected account on ${hub}. Try again shortly.`
  if (status && status.free[assetHub] < submissionDeposit)
    return (
      `Needs ${formatBalance(submissionDeposit, network)} free on ${hub} for the submission ` +
      "deposit, and a little more for the preimage. The selected account has " +
      `${formatBalance(status.free[assetHub], network)}.`
    )
  return null
}
