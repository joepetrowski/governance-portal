import { useCallback, useEffect, useRef, useState } from "react"
import { closeClients, resumeClients } from "./chains"
import { carryWhitelisters, loadSnapshot, type Snapshot, withWhitelisters } from "./gov/load"
import { errorMessage, orNothing } from "./util"

const REFRESH_MS = 60_000
/**
 * How long a read waits for the search for passed Fellowship referenda before it is shown with
 * what the last search found. Once they have been found, finding them again takes a fraction of
 * this.
 */
const WHITELISTERS_MS = 2_000
/** How long the page may be in the background before it stops reading and disconnects. */
const IDLE_MS = 5 * 60_000

/**
 * The current snapshot, reloaded every minute and whenever `refresh` is called. The first one
 * covers Polkadot alone. Kusama is added in the background, and then the passed Fellowship
 * referenda that whitelisted calls, which can take much longer to find. A failed reload keeps
 * the previous snapshot and reports the error.
 *
 * `read` is the snapshot as it was first shown. It stays the same object when those Fellowship
 * referenda are added to `snapshot`, so that what is read once for every snapshot, such as votes
 * and balances, is not read again for them.
 *
 * A page that has been in the background for five minutes closes its connections and stops
 * reloading, so that a forgotten tab does not keep 13 chains streaming blocks to it. It reloads
 * when it is shown again.
 */
export function useSnapshot() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [read, setRead] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  // What the page shows, for the reads to look at.
  const shown = useRef<Snapshot | null>(null)

  // Bumping this restarts the polling loop, which loads immediately.
  const [generation, setGeneration] = useState(0)
  const refresh = useCallback(() => setGeneration((g) => g + 1), [])
  const first = useRef(true)
  const asleep = useRef(false)
  // How often the page has woken up. A search that began before it last slept lost its
  // connections, so what it did not find says nothing.
  const wakes = useRef(0)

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
        wakes.current += 1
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
    const show = (next: Snapshot) => {
      shown.current = next
      setSnapshot(next)
      setRead(next)
    }
    // Adds the passed Fellowship referenda to what the page shows, once a search has found them.
    // This outlives the read that started the search: A snapshot that says it is looking for
    // them stays on the page when the next read fails. A read may also have replaced the
    // snapshot by then, and what the search found of the calls that are still there holds for
    // the new one too.
    const fill = (search: Promise<Snapshot>) => {
      const began = wakes.current
      return search.then((whole) => {
        const page = shown.current
        if (asleep.current || wakes.current !== began || !page) return
        const filled = carryWhitelisters(page, whole)
        if (filled === page) return
        shown.current = filled
        setSnapshot(filled)
      })
    }
    // Polkadot is the focus, so the very first read is of Polkadot alone and is shown as soon as
    // it is there. Every read after it includes Kusama.
    const tick = async () => {
      // The loop ends when the page goes to sleep, and restarts when the page is shown. A read
      // that was under way when the connections closed is cut short, so its result is dropped and
      // its failure is not reported.
      const stopped = () => canceled || asleep.current
      if (stopped()) return
      try {
        if (first.current) {
          const polkadot = await loadSnapshot(["polkadot"])
          if (stopped()) return
          setError(null)
          first.current = false
          if (shown.current === null) {
            show(polkadot)
            void fill(withWhitelisters(polkadot))
          }
        }
        const loaded = await loadSnapshot()
        if (stopped()) return
        setError(null)
        // What the page already shows of the passed Fellowship referenda is kept, so that they
        // do not go away and come back with every read.
        const next = carryWhitelisters(loaded, shown.current)
        const search = withWhitelisters(next)
        // A search that has found them all before takes a moment, so a read that has nothing new
        // to show is shown once, with the result. Otherwise the read is shown now, and again
        // when the search is done, which can take much longer.
        const page = shown.current
        const patient = !next.whitelistersPending && page !== null && page.pending.length === 0
        const whole = patient ? await orNothing(search, WHITELISTERS_MS) : undefined
        if (stopped()) return
        show(whole ?? next)
        if (!whole) void fill(search)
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
  }, [generation])

  return { snapshot, read, error, refresh }
}
