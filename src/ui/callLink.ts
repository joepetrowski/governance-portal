// The links that reopen the panel for proposing a call on the same call and track. Kept apart from
// the components so that it can be tested.

import { type Network, NETWORK_IDS } from "../chains"
import type { ProposalCalls } from "../gov/propose"
import { type PublicTrack, publicTracks } from "../gov/tracks"

/**
 * The longest call that a link carries, in bytes. A link much longer than this may be cut short
 * or refused where it is pasted or served.
 */
export const LINK_MAX_BYTES = 2_048

/**
 * The query of a link that reopens the panel on the same network, track, and call. Null if the
 * call is too long for a link.
 */
export function callShareQuery(
  built: Pick<ProposalCalls, "network" | "track" | "proposal">,
): string | null {
  const { encoded } = built.proposal
  if ((encoded.length - 2) / 2 > LINK_MAX_BYTES) return null
  return new URLSearchParams({
    network: built.network,
    track: built.track.name,
    call: encoded,
  }).toString()
}

/** What a link to a call names. */
export interface SharedCall {
  /** The network whose Asset Hub the call is for. */
  network: Network
  /** The track to propose it on. */
  track: PublicTrack
  /** The call as text that `parseCallHex` reads, which may be wrong. */
  call: string
}

/**
 * What the query of a page's address names, if it is a link to a call: a network, a track of
 * that network that the portal works with, and a call.
 */
export function sharedCallFrom(query: string): SharedCall | null {
  const params = new URLSearchParams(query)
  const network = NETWORK_IDS.find((n) => n === params.get("network"))
  const track = network && publicTracks(network).find((t) => t.name === params.get("track"))
  const call = params.get("call")
  return network && track && call !== null ? { network, track, call } : null
}
