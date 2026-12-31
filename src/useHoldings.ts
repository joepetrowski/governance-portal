import { useCallback, useEffect, useRef, useState } from "react"
import { type Holdings, loadHoldings } from "./gov/convert"
import type { Snapshot } from "./gov/load"

/** What an account holds on Asset Hub, for the panel of the salary. */
export interface HoldingsView {
  /** What was last read for the account. Null before then. */
  holdings: Holdings | null
  /** Whether the last read failed. What was read before it is kept. */
  failed: boolean
  /** Reads again now, without waiting for the next snapshot. */
  reload: () => void
}

/**
 * What an account holds on Asset Hub of DOT and of the assets that salaries are paid in. Nothing
 * is read until `wanted` is set, so that a panel that is folded costs nothing. From then on it is
 * read again with every snapshot and on `reload`.
 */
export function useHoldings(
  address: string | undefined,
  wanted: boolean,
  snapshot: Snapshot | null,
): HoldingsView {
  const [read, setRead] = useState<Holdings | null>(null)
  const [failedFor, setFailedFor] = useState<string | null>(null)
  const [reloads, setReloads] = useState(0)
  const reload = useCallback(() => setReloads((n) => n + 1), [])

  // Whether the panel is still on the page. A read is not dropped because a later one started:
  // If reads were slower than they are asked for, none would ever be kept.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!wanted || address === undefined) return
    loadHoldings(address).then(
      (holdings) => {
        if (!mounted.current) return
        // Reads can finish out of order. The one that was made last is kept.
        setRead((current) =>
          current && current.address === address && current.loadedAt > holdings.loadedAt
            ? current
            : holdings,
        )
        setFailedFor(null)
      },
      () => {
        if (mounted.current) setFailedFor(address)
      },
    )
  }, [address, wanted, snapshot, reloads])

  return {
    // What was read for another account says nothing of this one.
    holdings: read !== null && read.address === address ? read : null,
    failed: failedFor !== null && failedFor === address,
    reload,
  }
}
