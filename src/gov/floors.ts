// Remembers how far down the scan for ongoing public referenda has to read. See `scanOngoing` in
// `load.ts` for what a floor is. It is kept in the browser between visits, so that a visit does
// not start with a scan of every referendum when a track counts one as deciding that is not
// there. It is a fact about a chain and says nothing about the visitor.

import type { Network } from "../chains"

/**
 * Where the floors are stored. The name carries a version, to be raised if what a floor means
 * ever changes, so that floors stored under the old meaning are not read.
 */
const STORAGE_KEY = "scanFloors.v1"

// What this visit has found or read from storage. It also serves where there is no storage.
const known = new Map<string, number>()

/**
 * A floor holds for the tracks that its scan was asked about, so it is stored under them: Should
 * the portal come to show another track, the floors of the old ones are not used for it.
 */
const keyOf = (network: Network, tracks: Iterable<number>) =>
  `${network}:${[...tracks].sort((a, b) => a - b).join(",")}`

/**
 * The browser's storage. Undefined outside a browser, where the scripts and tests run: Node has
 * a storage of its own under the same name, which is not meant here.
 */
const storage = () => (typeof window === "undefined" ? undefined : window.localStorage)

function stored(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(storage()?.getItem(STORAGE_KEY) ?? "{}")
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  } catch {
    // No usable storage, as in a private window.
    return {}
  }
}

/**
 * The floor that the last scan of a network's referenda on these tracks gave, on this visit or
 * an earlier one. Undefined if there is none. `count` is how many referenda the network has had:
 * A stored value that is not an index up to it is not a floor of this chain, and is ignored.
 */
export function knownFloor(
  network: Network,
  tracks: Iterable<number>,
  count: number,
): number | undefined {
  const key = keyOf(network, tracks)
  const floor = known.get(key) ?? stored()[key]
  return typeof floor === "number" && Number.isInteger(floor) && floor >= 0 && floor <= count
    ? floor
    : undefined
}

/** Keep the floor that a scan of a network's referenda on these tracks gave, for later scans. */
export function rememberFloor(network: Network, tracks: Iterable<number>, floor: number): void {
  const key = keyOf(network, tracks)
  if (known.get(key) === floor) return
  known.set(key, floor)
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify({ ...stored(), [key]: floor }))
  } catch {
    // Not stored. The next visit scans without a floor.
  }
}
