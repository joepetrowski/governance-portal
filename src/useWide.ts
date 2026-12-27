import { useSyncExternalStore } from "react"

// The width from which the page has two columns. It must be the `xl` breakpoint of Tailwind, which
// the classes of the layout in `App.tsx` use.
const WIDE = "(min-width: 80rem)"

const subscribe = (onChange: () => void) => {
  const query = window.matchMedia(WIDE)
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

/**
 * Whether the window is wide enough for the page to have two columns: the referenda, and beside
 * them the panels of the wallet's accounts.
 */
export const useWide = (): boolean =>
  useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches)
