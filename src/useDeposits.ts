import { useCallback, useRef, useState } from "react"
import { type Found, loadDeposits } from "./gov/deposits"
import { errorMessage } from "./util"

/** Where the search for deposits and preimages is. */
export type DepositSearch =
  | { status: "idle" }
  | { status: "looking" }
  | { status: "found"; found: Found }
  | { status: "failed"; reason: string }

/**
 * The search for the deposits and preimages that the wallet's accounts can take back. It reads
 * every referendum and preimage status of three chains, so it runs only when `look` is called. A
 * result is dropped when the accounts change.
 */
export function useDeposits(addresses: string[]): { search: DepositSearch; look: () => void } {
  const key = addresses.join(",")
  const [held, setHeld] = useState<{ key: string; search: DepositSearch }>({
    key,
    search: { status: "idle" },
  })
  // Only the search that was started last may report.
  const latest = useRef(0)

  const look = useCallback(() => {
    if (key === "") return
    const run = ++latest.current
    const report = (search: DepositSearch) => {
      if (latest.current === run) setHeld({ key, search })
    }
    report({ status: "looking" })
    loadDeposits(key.split(",")).then(
      (found) => report({ status: "found", found }),
      (e) => report({ status: "failed", reason: errorMessage(e) }),
    )
  }, [key])

  return { search: held.key === key ? held.search : { status: "idle" }, look }
}
