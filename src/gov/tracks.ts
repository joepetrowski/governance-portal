// The tracks of public referenda that the portal opens referenda on. A referendum is put on a
// track by the origin that it is submitted with, so each track is listed with its origin.
//
// No runtime API, view function, or constant gives the origin of a track: The runtime maps one to
// the other in code (`TracksInfo::track_for` in `governance/tracks.rs` of each Asset Hub runtime
// in `polkadot-fellows/runtimes`). So the pairs below are copied from there, and are the same on
// Polkadot and Kusama where both have the track. A test checks the ID and name of each against
// the bundled metadata, and `submissionTerms` in `release.ts`, which every referendum is built
// through, checks them against the live runtime.

import type { Network } from "../chains"

/** A track of public referenda on which the portal can open a referendum. */
export interface PublicTrack {
  /** ID of the track, as in the `Tracks` constant of `pallet-referenda`. */
  id: number
  /** Name of the track as the chain stores it, such as "whitelisted_caller". */
  name: string
  /** Name of the track as the interface shows it. */
  label: string
  /** Name of the track as the `opengov` library takes it. */
  opengov: string
  /**
   * The origin that puts a referendum on the track, as the `proposal_origin` of `Referenda.submit`
   * decodes: the kind of origin, and the origin within it.
   */
  origin: { type: string; value: string }
  /**
   * Whether a referendum on the track dispatches its call through the whitelist, so that the
   * Fellowship must whitelist the call first.
   */
  whitelisted: boolean
  /**
   * The origin that the call is dispatched with, as the interface names it. A referendum
   * dispatches its call with the origin of its track, and the whitelist dispatches a call as Root
   * (`dispatch_whitelisted_call_with_preimage` in `pallet-whitelist`).
   */
  dispatchedAs: string
  /** The one network that has the track. Not set for a track that every network has. */
  only?: Network
}

/** The Whitelisted Caller track, on which the portal proposes runtime upgrades. */
export const WHITELISTED_CALLER: PublicTrack = {
  id: 1,
  name: "whitelisted_caller",
  label: "Whitelisted Caller",
  opengov: "whitelistedcaller",
  origin: { type: "Origins", value: "WhitelistedCaller" },
  whitelisted: true,
  dispatchedAs: "Root",
}

/**
 * A track that dispatches its call with its own origin. The origin is named as the track is, with
 * each word capitalized: `StakingAdmin` for `staking_admin`.
 */
function direct(id: number, name: string, label: string, only?: Network): PublicTrack {
  const words = name.split("_")
  return {
    id,
    name,
    label,
    // The library takes the name of the track without its underscores.
    opengov: words.join(""),
    origin: {
      type: "Origins",
      value: words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(""),
    },
    whitelisted: false,
    dispatchedAs: label,
    ...(only ? { only } : {}),
  }
}

/**
 * Every track that the portal can open a referendum on, in the order of their IDs. They are all
 * the tracks of public referenda, and the `opengov` library builds a referendum for each
 * (`NetworkTrack::parse` in `opengov-cli`). `publicTracks` gives those of one network.
 */
export const PUBLIC_TRACKS: PublicTrack[] = [
  {
    id: 0,
    name: "root",
    label: "Root",
    opengov: "root",
    origin: { type: "system", value: "Root" },
    whitelisted: false,
    dispatchedAs: "Root",
  },
  WHITELISTED_CALLER,
  direct(2, "wish_for_change", "Wish for Change"),
  direct(10, "staking_admin", "Staking Admin"),
  direct(11, "treasurer", "Treasurer"),
  direct(12, "lease_admin", "Lease Admin"),
  direct(13, "fellowship_admin", "Fellowship Admin"),
  direct(14, "general_admin", "General Admin"),
  direct(15, "auction_admin", "Auction Admin"),
  direct(16, "technical_maintenance", "Technical Maintenance", "polkadot"),
  direct(17, "prosperity_emergency", "Prosperity Emergency", "polkadot"),
  // The chain spells the name of this track and of its origin with two l's.
  direct(20, "referendum_canceller", "Referendum Canceller"),
  direct(21, "referendum_killer", "Referendum Killer"),
  direct(30, "small_tipper", "Small Tipper"),
  direct(31, "big_tipper", "Big Tipper"),
  direct(32, "small_spender", "Small Spender"),
  direct(33, "medium_spender", "Medium Spender"),
  direct(34, "big_spender", "Big Spender"),
]

/** Whether a network has a track. */
export const hasTrack = (network: Network, track: PublicTrack): boolean =>
  !track.only || track.only === network

/** The tracks of a network that the portal can open a referendum on, in the order of their IDs. */
export const publicTracks = (network: Network): PublicTrack[] =>
  PUBLIC_TRACKS.filter((track) => hasTrack(network, track))
