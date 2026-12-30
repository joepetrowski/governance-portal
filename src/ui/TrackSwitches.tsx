import { type CSSProperties, useEffect, useId, useRef, useState } from "react"
import { NETWORKS } from "../chains"
import {
  type Body,
  type Enabled,
  type GroupTrack,
  TRACK_GROUPS,
  type TrackGroupId,
  type TrackRef,
  tracksOf,
} from "../gov/groups"
import { formatList } from "./format"

/** The groups under the heading of who votes on them. */
const SECTIONS: { body: Body; heading: string }[] = [
  { body: "open", heading: "Public" },
  { body: "fellowship", heading: "Fellowship" },
]

/** The track of a switch and its thumb: on, off, or between the two when only some are on. */
const LOOKS = {
  on: ["bg-sky-500/50 dark:bg-sky-400/50", "translate-x-3.5 bg-sky-600 dark:bg-sky-300"],
  off: [
    "bg-zinc-400 dark:bg-zinc-600",
    "-translate-x-0.5 bg-white ring-1 ring-zinc-500 dark:bg-zinc-300 dark:ring-0",
  ],
  some: ["bg-sky-500/30 dark:bg-sky-400/30", "translate-x-1.5 bg-sky-600 dark:bg-sky-300"],
}

/** Where the list of a switch's tracks is put, against the window. */
interface Place {
  /** The edges of the list that are fixed, and how wide it may be, in pixels. */
  box: CSSProperties
  /** How tall the list may be before it scrolls, in pixels. */
  maxHeight: number
}

/** Room that is left between the list and the edge of the window, in pixels. */
const MARGIN = 20
/** Width of a switch that the list leaves free in a panel, so that it can still be clicked. */
const KEPT = 96

/**
 * Where the list goes for a switch that is at `rect`. It opens downward from the top of the
 * switch, or upward from its bottom if the switch is in the lower half of the window. In a column
 * it is to the right of the switch. In a panel it is over the right of the switch itself, so that
 * it does not cover the switches below.
 */
function placeOf(rect: DOMRect, column: boolean): Place {
  const { innerHeight, innerWidth } = window
  const low = rect.top > innerHeight / 2
  const across = column
    ? { left: rect.right, maxWidth: Math.max(innerWidth - rect.right, 0) }
    : { right: innerWidth - rect.right, maxWidth: Math.max(rect.width - KEPT, 0) }
  return {
    box: { ...across, ...(low ? { bottom: innerHeight - rect.bottom } : { top: rect.top }) },
    maxHeight: Math.max((low ? rect.bottom : innerHeight - rect.top) - MARGIN, 0),
  }
}

/**
 * The list of a group's tracks, shown by its switch while a mouse is over the switch or the
 * keyboard is on it. It is placed against the window, so that the column of the switches, which
 * scrolls, does not cut it off. Without a place it is hidden, and still describes the switch to
 * a screen reader.
 */
function TrackList(props: { id: string; tracks: GroupTrack[]; place: Place | null }) {
  const { place } = props
  return (
    <div
      id={props.id}
      role="tooltip"
      hidden={!place}
      className="fixed z-20 p-1.5"
      style={place?.box}
    >
      {/* A list that scrolls would else take the keyboard on its way to the next switch. */}
      <div
        tabIndex={-1}
        className="overflow-y-auto rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        style={{ maxHeight: place?.maxHeight }}
      >
        {props.tracks.length === 0 ? (
          <p className="text-zinc-500 dark:text-zinc-400">No tracks on chain yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {props.tracks.map((track) => (
              <li key={`${track.id}:${track.title}`}>
                {track.title}
                {track.only.length > 0 && (
                  <span className="text-zinc-500 dark:text-zinc-400">
                    {` (${formatList(track.only.map((network) => NETWORKS[network].name))} only)`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/**
 * A switch with its label, and under the label what it switches. With `tracks`, it lists them
 * while a mouse is over it or the keyboard is on it. See `placeOf` for where.
 */
function Switch(props: {
  label: string
  about: string
  /** Whether it is on, or "some" if it stands for several switches and only some are on. */
  on: boolean | "some"
  /** Whether it stands for several switches. It is then a checkbox, which can be partly on. */
  several?: boolean
  onToggle: () => void
  tracks?: GroupTrack[]
  column: boolean
}) {
  const { column, on, tracks } = props
  const label = useId()
  const about = useId()
  const list = useId()
  const box = useRef<HTMLDivElement>(null)
  // Where the list is, while it is shown.
  const [place, setPlace] = useState<Place | null>(null)
  const show = () => {
    const rect = box.current?.getBoundingClientRect()
    if (rect && tracks) setPlace(placeOf(rect, column))
  }
  const hide = () => setPlace(null)
  // While the list is shown, it follows the switch when the page scrolls or the window changes,
  // as when the browser scrolls a switch into view that the keyboard came to. Escape hides it,
  // wherever the keyboard is.
  const shown = place !== null
  useEffect(() => {
    if (!shown) return
    const follow = () => {
      const rect = box.current?.getBoundingClientRect()
      if (rect) setPlace(placeOf(rect, column))
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPlace(null)
    }
    window.addEventListener("scroll", follow, true)
    window.addEventListener("resize", follow)
    document.addEventListener("keydown", escape)
    return () => {
      window.removeEventListener("scroll", follow, true)
      window.removeEventListener("resize", follow)
      document.removeEventListener("keydown", escape)
    }
  }, [shown, column])

  const [track, thumb] = LOOKS[on === "some" ? "some" : on ? "on" : "off"]
  return (
    // A finger that taps the switch is not a mouse that rests on it, and gets no list.
    <div
      ref={box}
      onPointerEnter={(event) => event.pointerType === "mouse" && show()}
      onPointerLeave={hide}
    >
      <button
        type="button"
        role={props.several ? "checkbox" : "switch"}
        aria-checked={on === "some" ? "mixed" : on}
        aria-labelledby={label}
        aria-describedby={tracks ? `${about} ${list}` : about}
        className="flex w-full items-start gap-2.5 rounded-md p-1 text-left"
        onClick={props.onToggle}
        onFocus={(event) => event.currentTarget.matches(":focus-visible") && show()}
        onBlur={hide}
      >
        <span
          aria-hidden="true"
          className={`relative mt-1 h-3.5 w-8 shrink-0 rounded-full transition-colors motion-reduce:transition-none ${track}`}
        >
          <span
            className={`absolute -top-[0.1875rem] h-5 w-5 rounded-full shadow transition-transform motion-reduce:transition-none ${thumb}`}
          />
        </span>
        <span className="min-w-0">
          <span id={label} className="block font-medium">
            {props.label}
          </span>
          <span id={about} className="block text-xs text-zinc-500 dark:text-zinc-400">
            {props.about}
          </span>
        </span>
      </button>
      {tracks && <TrackList id={list} tracks={tracks} place={place} />}
    </div>
  )
}

/**
 * The switches that choose which tracks are shown: one for each group of tracks, and one above
 * them for all the groups. `column` says whether they are a column beside the referenda, or else
 * a panel above them.
 */
export function TrackSwitches(props: {
  /** The groups that are on. */
  enabled: Enabled
  /** The tracks that the chains have, which each group's switch lists. */
  tracks: TrackRef[]
  /** Switches a group on if it is off, and off if it is on. */
  onToggle: (id: TrackGroupId) => void
  /** Switches every group on, or every group off. */
  onAll: (on: boolean) => void
  /** Whether the switches are in a column of their own. */
  column: boolean
}) {
  const { column, enabled } = props
  const all = TRACK_GROUPS.every((group) => enabled.has(group.id))
  return (
    <div
      role="group"
      aria-label="Tracks shown"
      className={
        column
          ? "space-y-5 text-sm"
          : "mb-4 grid gap-x-6 gap-y-4 rounded-lg border border-zinc-200 p-2 text-sm sm:grid-cols-2 dark:border-zinc-800"
      }
    >
      <div className={column ? "" : "sm:col-span-2"}>
        <Switch
          label="All Tracks"
          about="Every group below"
          on={all ? true : enabled.size > 0 ? "some" : false}
          several
          // From all on, it switches everything off. From some or none, it switches everything on.
          onToggle={() => props.onAll(!all)}
          column={column}
        />
      </div>
      {SECTIONS.map(({ body, heading }) => (
        <section key={body}>
          <h2 className="mb-1 px-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
            {heading}
          </h2>
          <div className="space-y-1">
            {TRACK_GROUPS.filter((group) => group.body === body).map((group) => (
              <Switch
                key={group.id}
                label={group.label}
                about={group.about}
                on={enabled.has(group.id)}
                onToggle={() => props.onToggle(group.id)}
                tracks={tracksOf(group, props.tracks)}
                column={column}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
