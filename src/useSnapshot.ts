import { useCallback, useEffect, useRef, useState } from "react"
import { closeClients, resumeClients } from "./chains"
import { type Enabled, readGroups, readKey } from "./gov/groups"
import { linkedPublic, loadSnapshot, type Snapshot } from "./gov/load"
import { errorMessage } from "./util"

const REFRESH_MS = 60_000
/** How long the page may be in the background before it stops reading and disconnects. */
const IDLE_MS = 5 * 60_000

/**
 * The current snapshot, reloaded every minute, whenever `refresh` is called, and when the groups
 * of tracks in `enabled` change what is read. The first one covers Polkadot alone, and Kusama is
 * added in the background. A failed reload keeps the previous snapshot and reports the error.
 *
 * `linked` is the anchor of the referendum that the address of the page names, if any. A public
 * one is read whatever is switched on, and the snapshot is reloaded when the address names
 * another.
 *
 * A page that has been in the background for five minutes closes its connections and stops
 * reloading, so that a forgotten tab does not keep 13 chains streaming blocks to it. It reloads
 * when it is shown again.
 */
export function useSnapshot(enabled: Enabled, linked: string | null) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Bumping this restarts the polling loop, which loads immediately.
  const [generation, setGeneration] = useState(0)
  const refresh = useCallback(() => setGeneration((g) => g + 1), [])
  const first = useRef(true)
  const asleep = useRef(false)
  // What is read, as text, so that the loop restarts only when that changes.
  const reads = readKey(enabled)
  // A Fellowship referendum is read in any case, so a link to one changes nothing.
  const also = linkedPublic(linked)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const sleep = () => {
      // A transaction that is being followed holds the connections open, so try again later.
      if (closeClients()) asleep.current = true
      else timer = setTimeout(sleep, IDLE_MS)
    }
    const onVisibility = () => {
      clearTimeout(timer)
      if (document.hidden) timer = setTimeout(sleep, IDLE_MS)
      else if (asleep.current) {
        asleep.current = false
        resumeClients()
        refresh()
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    // A page that is opened in the background never becomes hidden, so start counting now.
    if (document.hidden) timer = setTimeout(sleep, IDLE_MS)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [refresh])

  useEffect(() => {
    let canceled = false
    let timer: ReturnType<typeof setTimeout>
    const groups = readGroups(reads)
    // Polkadot is the focus, so the very first read is of Polkadot alone and is shown as soon as
    // it is there. Every read after it includes Kusama and replaces the result when it is
    // complete.
    const tick = async () => {
      // The loop ends when the page goes to sleep, and restarts when the page is shown. A read
      // that was under way when the connections closed is cut short, so its result is dropped and
      // its failure is not reported.
      const stopped = () => canceled || asleep.current
      if (stopped()) return
      try {
        if (first.current) {
          const polkadot = await loadSnapshot(["polkadot"], groups, also)
          if (stopped()) return
          setSnapshot((current) => current ?? polkadot)
          setError(null)
          first.current = false
        }
        const next = await loadSnapshot(undefined, groups, also)
        if (stopped()) return
        setSnapshot(next)
        setError(null)
      } catch (e) {
        if (!stopped()) setError(errorMessage(e))
      }
      if (!stopped()) timer = setTimeout(tick, REFRESH_MS)
    }
    tick()
    return () => {
      canceled = true
      clearTimeout(timer)
    }
  }, [generation, reads, also])

  return { snapshot, error, refresh }
}
