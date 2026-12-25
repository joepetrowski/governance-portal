import { useEffect, useRef, useState } from "react"
import { loadFinished, ownFellowshipCards } from "./gov/finished"
import type { Proposal, Snapshot } from "./gov/load"

/**
 * The proposals that finished in the last day, and the finished one that `linked` names, read
 * after every snapshot. `done` says whether they have been read for this snapshot and link. A read
 * that fails keeps what was shown before.
 */
export function useFinished(snapshot: Snapshot | null, linked: string | null) {
  const [result, setResult] = useState<{
    finished: Proposal[]
    snapshot: Snapshot | null
    linked: string | null
  }>({ finished: [], snapshot: null, linked: null })
  // The Fellowship referenda that the page shows on cards of their own. These stay while the
  // snapshot looks for the referenda that whitelisted its calls.
  const own = useRef<ReadonlySet<number>>(new Set())

  useEffect(() => {
    if (!snapshot) return
    let canceled = false
    loadFinished(snapshot, linked, own.current).then(
      (finished) => {
        if (canceled) return
        own.current = ownFellowshipCards(finished)
        setResult({ finished, snapshot, linked })
      },
      () => !canceled && setResult((last) => ({ ...last, snapshot, linked })),
    )
    return () => {
      canceled = true
    }
  }, [snapshot, linked])

  const done = result.snapshot === snapshot && result.linked === linked
  return { finished: result.finished, done }
}
