import { useCallback, useEffect, useState } from "react"
import type { Snapshot } from "./gov/load"
import {
  loadMember,
  loadSalaryAsset,
  type Member,
  type MemberAction,
  proxyPermits,
  type SalaryAsset,
} from "./gov/member"
import type { ProxyType } from "./gov/proxy"

/** What the member bar shows, for the member that the wallet acts as. */
export interface MemberView {
  /** The member as last read. Null before then, and if the account has no rank. */
  member: Member | null
  /** The asset in which the salary is paid. Null if it could not be told. */
  asset: SalaryAsset | null
  /**
   * What the selected account may do for the member. Every action when it acts as itself. Null
   * while the proxy is asked about, or if it could not be.
   */
  permitted: Set<MemberAction> | null
  /**
   * Reads the member again now, without waiting for the next snapshot, such as after one of its
   * transactions is finalized.
   */
  reload: () => void
}

const ALL = new Set<MemberAction>([
  "setActive",
  "evidence",
  "induct",
  "register",
  "payout",
  "checkPayment",
  "startCycle",
])

/**
 * The standing of a Fellowship member, read again with every snapshot and on `reload`.
 * `proxyType` is the kind of proxy through which the selected account acts for it, or null when
 * it acts as itself. A read that fails keeps what was read before for the same member.
 */
export function useMember(
  address: string | undefined,
  proxyType: ProxyType | null,
  snapshot: Snapshot | null,
): MemberView {
  // What was read, with the member that it was read for.
  const [read, setRead] = useState<Member | null>(null)
  const [asset, setAsset] = useState<SalaryAsset | null>(null)
  const [permits, setPermits] = useState<{ kind: string; actions: Set<MemberAction> } | null>(null)
  // Counts the reloads asked for, so that each one reads again.
  const [reloads, setReloads] = useState(0)
  const reload = useCallback(() => setReloads((n) => n + 1), [])

  useEffect(() => {
    if (!snapshot || address === undefined) return
    let canceled = false
    loadMember(address).then(
      (member) => {
        if (!canceled) setRead(member ?? null)
      },
      () => {
        // Keep the previous result. The next snapshot tries again.
      },
    )
    return () => {
      canceled = true
    }
  }, [address, snapshot, reloads])

  // The asset is read once, and again after a failure, which the next snapshot retries.
  const known = asset !== null
  useEffect(() => {
    if (!snapshot || address === undefined || known) return
    let canceled = false
    loadSalaryAsset().then(
      (next) => {
        if (!canceled) setAsset(next)
      },
      () => {},
    )
    return () => {
      canceled = true
    }
  }, [address, snapshot, known])

  // Asked again with every snapshot, which costs nothing once answered, so that a failed answer
  // is retried.
  const kind = proxyType?.type ?? null
  useEffect(() => {
    if (proxyType === null || !snapshot) return
    let canceled = false
    proxyPermits(proxyType).then(
      (actions) => {
        if (!canceled) setPermits({ kind: proxyType.type, actions })
      },
      () => {},
    )
    return () => {
      canceled = true
    }
  }, [proxyType, snapshot])

  return {
    // What was read for another member says nothing of this one.
    member: read !== null && read.address === address ? read : null,
    asset,
    permitted: kind === null ? ALL : permits?.kind === kind ? permits.actions : null,
    reload,
  }
}
