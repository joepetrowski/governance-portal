import { useState } from "react"
import {
  ALL_GROUPS,
  type Enabled,
  formatChoices,
  parseChoices,
  type TrackGroupId,
} from "./gov/groups"

/**
 * Where the visitor's choice of groups is stored, in the browser alone. The name carries a
 * version, to be raised if what is stored ever changes its meaning.
 */
const STORAGE_KEY = "trackGroups.v1"

function stored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    // No usable storage, as in a private window.
    return null
  }
}

/** The visitor's choice of groups, and how it is changed. */
export interface TrackChoice {
  /** The groups that are switched on. */
  enabled: Enabled
  /** Switches a group on if it is off, and off if it is on. */
  toggle: (id: TrackGroupId) => void
  /** Switches every group on, or every group off. */
  setAll: (on: boolean) => void
}

/**
 * The groups of tracks that are switched on, and functions that switch one or all of them. The
 * choice is kept in the browser between visits, and a visitor who has made none gets the
 * defaults.
 */
export function useTrackGroups(): TrackChoice {
  const [enabled, setEnabled] = useState<Enabled>(() => parseChoices(stored()))
  const choose = (next: Enabled) => {
    setEnabled(next)
    try {
      localStorage.setItem(STORAGE_KEY, formatChoices(next))
    } catch {
      // Not stored. The choice holds for this visit.
    }
  }
  const toggle = (id: TrackGroupId) => {
    const next = new Set(enabled)
    if (!next.delete(id)) next.add(id)
    choose(next)
  }
  const setAll = (on: boolean) => choose(on ? ALL_GROUPS : new Set())
  return { enabled, toggle, setAll }
}
