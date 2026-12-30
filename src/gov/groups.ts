// The groups of tracks that a visitor switches on and off. The portal follows a few tracks unless
// asked for more, so the tracks are gathered into groups by what they are for, and each group has
// one switch. A group is of the public or of the Fellowship. It does not say which chain its
// referenda are on.
//
// The groups go by track ID. The IDs are those of the `Tracks` constants of `pallet-referenda` on
// each network's Asset Hub and of the Fellowship's on Collectives, and are the same on Polkadot and
// Kusama where both have a track. A test checks every track in the bundled metadata against the
// group that it is expected in.

import type { Network } from "../chains"
import { isCallTo, walk } from "./decode"
import type { Proposal, Stage } from "./load"
import { WHITELISTED_CALLER } from "./tracks"

/** Who votes in a referendum: the Fellowship, or the token holders of a network. */
export type Body = "fellowship" | "open"

/** The name by which a group is stored and told apart. */
export type TrackGroupId = "core" | "admin" | "treasury" | "fellows" | "members" | "killSwitch"

/** Tracks that are switched on and off together. */
export interface TrackGroup {
  /** The name by which the group is stored and told apart. */
  id: TrackGroupId
  /** Who votes on its tracks. */
  body: Body
  /** Name of the group as the interface shows it. */
  label: string
  /** What is in the group, in a few words, for the interface. */
  about: string
  /** Whether the track with this ID, of the group's body, is in the group. */
  has: (trackId: number) => boolean
  /** Whether the group is on for a visitor who has not chosen. */
  byDefault: boolean
}

const TREASURER = 11
const within = (from: number, to: number) => (id: number) => id >= from && id <= to
/** The Fellowship's tracks of the ranks, from which alone it speaks to the whitelist. */
const isRankTrack = within(1, 9)

/** Every group, in the order in which the interface lists them. */
export const TRACK_GROUPS: TrackGroup[] = [
  {
    id: "core",
    body: "open",
    label: "Core",
    about: "Root, Whitelisted Caller, and Wish for Change",
    has: within(0, 2),
    byDefault: true,
  },
  {
    id: "admin",
    body: "open",
    label: "Network Admin",
    about: "Staking Admin, General Admin, Referendum Canceller, and the other admin tracks",
    has: (id) => within(10, 21)(id) && id !== TREASURER,
    byDefault: false,
  },
  {
    id: "treasury",
    body: "open",
    label: "Treasury",
    about: "Treasurer, the tippers, and the spenders",
    has: (id) => id === TREASURER || within(30, 34)(id),
    byDefault: false,
  },
  {
    id: "fellows",
    body: "fellowship",
    label: "Fellows",
    about: "The tracks of the ranks, such as Members, Fellows, and Architects",
    has: isRankTrack,
    byDefault: true,
  },
  {
    id: "members",
    body: "fellowship",
    label: "Member Management",
    about: "Promotion, fast promotion, and retention",
    has: (id) => within(11, 16)(id) || within(21, 26)(id) || within(31, 33)(id),
    byDefault: false,
  },
  {
    // The tracks are in the runtimes from 2.8.0, and their referenda are rare and urgent.
    id: "killSwitch",
    body: "fellowship",
    label: "Kill Switch",
    about: "The tracks that pause parts of the network in an emergency",
    has: within(41, 43),
    byDefault: true,
  },
]

/** The groups that are on. */
export type Enabled = ReadonlySet<TrackGroupId>

/** A track that a chain has, as its `Tracks` constant names it. */
export interface TrackRef {
  /** Who votes on the track. */
  body: Body
  /** The network whose track it is. The Fellowship's are on Polkadot. */
  network: Network
  /** ID of the track. */
  id: number
  /** Name of the track in readable form, such as "whitelisted caller". */
  name: string
}

/** Words that a title leaves in lower case, unless it begins with one. */
const SMALL_WORDS = new Set(["and", "at", "for", "of", "the", "to"])

/**
 * A track's name as a title, as the names of the groups are written: "wish for change" gives
 * "Wish for Change". Only first letters are raised, so "promote to II Dan" keeps its numeral.
 */
export const trackTitle = (name: string): string =>
  name
    .split(" ")
    .map((word, i) =>
      i > 0 && SMALL_WORDS.has(word) ? word : word.slice(0, 1).toUpperCase() + word.slice(1),
    )
    .join(" ")

/** A track of a group, as the interface lists it. */
export interface GroupTrack {
  /** ID of the track. */
  id: number
  /** Name of the track as a title. */
  title: string
  /** The networks that have the track, if some network among `tracks` does not. Else empty. */
  only: Network[]
}

/**
 * The tracks of a group among `tracks`, which are those that the chains were found to have, in
 * the order of their IDs. A track that networks name differently is listed once for each name.
 */
export function tracksOf(group: TrackGroup, tracks: TrackRef[]): GroupTrack[] {
  const ofBody = tracks.filter((track) => track.body === group.body)
  const networks = new Set(ofBody.map((track) => track.network))
  const found = new Map<string, GroupTrack & { on: Set<Network> }>()
  for (const track of ofBody.filter((track) => group.has(track.id))) {
    const key = `${track.id}:${track.name}`
    const entry = found.get(key) ?? {
      id: track.id,
      title: trackTitle(track.name),
      only: [],
      on: new Set<Network>(),
    }
    entry.on.add(track.network)
    found.set(key, entry)
  }
  return [...found.values()]
    .sort((a, b) => a.id - b.id)
    .map(({ on, ...track }) => ({ ...track, only: on.size < networks.size ? [...on] : [] }))
}

/** Every group, as when all the switches are on. */
export const ALL_GROUPS: Enabled = new Set(TRACK_GROUPS.map((group) => group.id))

/** The groups that are on for a visitor who has not chosen. */
export const DEFAULT_GROUPS: Enabled = new Set(
  TRACK_GROUPS.filter((group) => group.byDefault).map((group) => group.id),
)

/** The group that a track of a body is in. Undefined for a track that is in none. */
export const groupOf = (body: Body, trackId: number): TrackGroup | undefined =>
  TRACK_GROUPS.find((group) => group.body === body && group.has(trackId))

/**
 * Whether the referenda on a track are shown. A track that is in no group has no switch, so it is
 * always shown: A track that a runtime adds must not go unseen because the portal does not know
 * it yet.
 */
export function trackShown(body: Body, trackId: number, enabled: Enabled): boolean {
  const group = groupOf(body, trackId)
  return !group || enabled.has(group.id)
}

/**
 * Whether the public referenda on a track are read. More is read than is shown: The wizard that
 * proposes an upgrade checks what is already open on the Whitelisted Caller track, so that track
 * is read whatever is switched on. The panel that proposes a call has the group of its track read
 * when it builds. See `withProposed`.
 *
 * Only public tracks are left unread. The Fellowship's referenda all come in one read, and the
 * page needs them whatever is shown: A referendum that whitelists a call is paired with the
 * public one that dispatches it, and the panel of a member looks for the referendum that promotes
 * or retains that member.
 */
export const trackRead = (trackId: number, enabled: Enabled): boolean =>
  trackShown("open", trackId, enabled) || trackId === WHITELISTED_CALLER.id

/**
 * The groups to read for a visitor who has the groups in `enabled` switched on and has built a
 * referendum on each of the public tracks in `proposed`: those groups, and the group of each
 * track that would not be read otherwise. A step that opens a referendum first checks that it is
 * not open already, which takes the referenda on its track. The whole group is read, since the
 * groups are what a read is asked for, and none of it is shown.
 */
export function withProposed(enabled: Enabled, proposed: Iterable<number>): Enabled {
  const groups = new Set(enabled)
  for (const trackId of proposed) {
    // A track that is read in any case, as Whitelisted Caller is, takes no group.
    const group = trackRead(trackId, groups) ? undefined : groupOf("open", trackId)
    if (group) groups.add(group.id)
  }
  return groups
}

/**
 * The groups among `enabled` that decide what is read, which are those of the public, as text.
 * Two choices of groups with the same text are served by the same read.
 */
export const readKey = (enabled: Enabled): string =>
  TRACK_GROUPS.filter((group) => group.body === "open" && enabled.has(group.id))
    .map((group) => group.id)
    .join(",")

/** The groups that a text from `readKey` names. */
export const readGroups = (key: string): Set<TrackGroupId> =>
  new Set(
    TRACK_GROUPS.filter((group) => key.split(",").includes(group.id)).map((group) => group.id),
  )

/**
 * Whether a read for the groups in `had` gave everything that the groups in `wanted` show. It did
 * unless a group of the public was switched on since: Switching a group off takes nothing more to
 * read, and neither does a group of the Fellowship.
 */
export const covers = (had: Enabled, wanted: Enabled): boolean =>
  TRACK_GROUPS.every(
    (group) => group.body === "fellowship" || !wanted.has(group.id) || had.has(group.id),
  )

/**
 * Whether a Fellowship referendum whitelists a call, or may for all that could be read of it. One
 * on a track of the ranks whose call is missing, or has a part that was not decoded, may.
 */
function mayWhitelist(stage: Stage): boolean {
  if (!stage.call) return isRankTrack(stage.trackId)
  const nodes = [...walk(stage.call)]
  if (nodes.some((node) => isCallTo(node, "Whitelist", "whitelist_call"))) return true
  return isRankTrack(stage.trackId) && nodes.some((node) => node.undecoded)
}

/**
 * Whether a proposal is shown: It has a referendum on a track that is shown. One switch depends
 * on another here. A Fellowship referendum that whitelists a call is part of how the Whitelisted
 * Caller track decides, so it is shown with that track too, though the Fellowship's own group is
 * off, whether or not the public referendum is open yet, and after it has ended. So is one that
 * may whitelist a call without the page knowing, since it could not be read in full.
 */
export function proposalShown(
  proposal: Pick<Proposal, "open" | "fellowship" | "endedFellowship">,
  enabled: Enabled,
): boolean {
  const { open } = proposal
  const fellowship = proposal.fellowship ?? proposal.endedFellowship
  if (open && trackShown("open", open.trackId, enabled)) return true
  if (!fellowship) return false
  if (trackShown("fellowship", fellowship.trackId, enabled)) return true
  return trackShown("open", WHITELISTED_CALLER.id, enabled) && mayWhitelist(fellowship)
}

/**
 * The groups that are on, from what was stored of the visitor's choices. A group that the stored
 * text does not say is on or off is as it is by default, so that a group added later is neither
 * lost nor forced on. Anything else in the text is ignored, and text that cannot be read gives
 * the defaults.
 */
export function parseChoices(text: string | null): Set<TrackGroupId> {
  let stored: unknown = null
  try {
    stored = JSON.parse(text ?? "null")
  } catch {
    // Not JSON: nothing was stored that can be used.
  }
  const choices =
    typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {}
  return new Set(
    TRACK_GROUPS.filter((group) => {
      const choice = choices[group.id]
      return typeof choice === "boolean" ? choice : group.byDefault
    }).map((group) => group.id),
  )
}

/** The text to store for the groups that are on, which `parseChoices` reads back. */
export const formatChoices = (enabled: Enabled): string =>
  JSON.stringify(Object.fromEntries(TRACK_GROUPS.map((group) => [group.id, enabled.has(group.id)])))
