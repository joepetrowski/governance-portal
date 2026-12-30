// The tracks of public referenda that the portal opens referenda on. A referendum is put on a
// track by the origin that it is submitted with, so each track is listed with its origin.
//
// No runtime API, view function, or constant gives the origin of a track: The runtime maps one to
// the other in code (`TracksInfo::track_for` in `governance/tracks.rs` of each Asset Hub runtime
// in `polkadot-fellows/runtimes`). So the pairs below are copied from there, and are the same on
// Polkadot and Kusama. A test checks the ID and name of each against the bundled metadata, and
// `submissionTerms` in `release.ts`, which every referendum is built through, checks them against
// the live runtime.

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

/** Every track that the portal can open a referendum on, in the order of their IDs. */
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
  {
    id: 10,
    name: "staking_admin",
    label: "Staking Admin",
    opengov: "stakingadmin",
    origin: { type: "Origins", value: "StakingAdmin" },
    whitelisted: false,
    dispatchedAs: "Staking Admin",
  },
]
