import { useSyncExternalStore } from "react"

/** A subscription to a media query and a reading of it, for `useSyncExternalStore`. */
function match(media: string) {
  const subscribe = (onChange: () => void) => {
    const query = window.matchMedia(media)
    query.addEventListener("change", onChange)
    return () => query.removeEventListener("change", onChange)
  }
  return { subscribe, matches: () => window.matchMedia(media).matches }
}

// The width from which the page has two columns. It must be the `xl` breakpoint of Tailwind, which
// the classes of the layout in `App.tsx` use.
const WIDE = match("(min-width: 80rem)")
// The width from which the page has room for three. It is the `2xl` breakpoint of Tailwind.
const VERY_WIDE = match("(min-width: 96rem)")

/**
 * Whether the window is wide enough for the page to have two columns: the referenda, and beside
 * them the panels of the wallet's accounts or the switches of the tracks.
 */
export const useWide = (): boolean => useSyncExternalStore(WIDE.subscribe, WIDE.matches)

/**
 * Whether the window is wide enough for the page to have three columns: the switches of the
 * tracks, the referenda, and the panels of the wallet's accounts.
 */
export const useVeryWide = (): boolean =>
  useSyncExternalStore(VERY_WIDE.subscribe, VERY_WIDE.matches)
