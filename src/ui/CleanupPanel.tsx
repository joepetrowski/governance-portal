import { useRef, useState } from "react"
import { NETWORKS, RELAY_BLOCK_MS } from "../chains"
import {
  type Cleanup,
  cleanupTx,
  MAX_REMOVALS,
  needsCleanup,
  ownerKey,
  stillHolds,
} from "../gov/cleanup"
import { errorMessage } from "../util"
import { type Account, useWallet } from "../wallet"
import { formatBalance, formatDateTime, shortAddress } from "./format"
import { choice, type Submittable, type TxState, watchTx } from "./tx"
import { TxStatus } from "./TxStatus"

const muted = "text-zinc-600 dark:text-zinc-400"
const card = "rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"

const IDLE: TxState = { step: "idle" }

/**
 * The one transaction that the panel makes at a time. Every card submits through it, so that two
 * batches built from the same votes cannot be on their way together.
 *
 * `submit` signs and follows a transaction for the card with `key`, and runs `onFinalized` once
 * it is finalized. Only the transaction submitted last reports: One that was rejected in a block
 * reports the same again at finality, which must not pass for the state of a retry.
 */
function useOneTx() {
  const [current, setCurrent] = useState<{ key: string; state: TxState } | null>(null)
  const latest = useRef(0)
  const step = current?.state.step
  const busy = step === "signing" || step === "broadcast" || step === "included"

  const submit = (key: string, tx: Submittable, account: Account, onFinalized: () => void) => {
    const run = ++latest.current
    const report = (state: TxState) => {
      if (latest.current === run) setCurrent({ key, state })
    }
    report({ step: "signing" })
    try {
      watchTx(tx.createSubmitAndWatch(account.txCreator), report, () => {
        if (latest.current === run) onFinalized()
      })
    } catch (e) {
      report({ step: "failed", reason: errorMessage(e) })
    }
  }
  const stateOf = (key: string) => (current?.key === key ? current.state : IDLE)
  return { busy, submit, stateOf }
}

/** One account's stale votes and lock, with the button that clears them. */
function AccountCleanup(props: {
  cleanup: Cleanup
  account: Account
  /** The state of this card's transaction. Idle if it has none. */
  state: TxState
  /** Whether a transaction of the panel is on its way. */
  frozen: boolean
  onSubmit: () => void
}) {
  const { cleanup, account } = props
  const when = (block: number) =>
    formatDateTime(cleanup.loadedAt + (block - cleanup.now) * RELAY_BLOCK_MS)
  const count = cleanup.stale.length
  const freed = cleanup.lockedNow - cleanup.lockedAfter
  const amount = (planck: bigint) => formatBalance(planck, cleanup.network)

  return (
    <li className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="text-sm">
          <p className="font-medium">
            {account.name ?? shortAddress(account.address)}{" "}
            <span className="font-normal text-zinc-500 dark:text-zinc-400">
              on {NETWORKS[cleanup.network].name}
            </span>
          </p>
          <p className={`mt-1 ${muted}`}>
            {count === 0
              ? "No votes on finished referenda."
              : `${count} ${count === 1 ? "vote" : "votes"} on finished referenda.`}{" "}
            {cleanup.lockedNow === 0n
              ? "Nothing is locked by voting."
              : `${amount(cleanup.lockedNow)} is locked by voting, and ${
                  freed > 0n ? amount(freed) : "none"
                } of it can be unlocked now.`}
            {cleanup.lockedAfter > 0n &&
              cleanup.nextUnlock !== null &&
              ` The next part of the lock expires around ${when(cleanup.nextUnlock)}.`}
          </p>
        </div>
        <div className="flex flex-col items-end">
          <button
            type="button"
            disabled={props.frozen}
            className={choice(true)}
            onClick={props.onSubmit}
          >
            {count === 0 ? "Unlock" : freed > 0n ? "Clear votes and unlock" : "Clear votes"}
          </button>
          <TxStatus state={props.state} />
        </div>
      </div>
      {count > MAX_REMOVALS && (
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          One transaction clears {MAX_REMOVALS} votes, newest first. Repeat it for the rest; the
          full amount unlocks once all of them are cleared.
        </p>
      )}
      {count > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-sm text-zinc-700 dark:text-zinc-300">
            Votes to clear
          </summary>
          <ul className="mt-2 space-y-0.5 text-sm">
            {cleanup.stale.map((vote) => (
              <li key={`${vote.trackId}-${vote.index}`}>
                <span className="tabular-nums">#{vote.index}</span>{" "}
                <span className="text-zinc-500 dark:text-zinc-400">
                  ({vote.track}, {vote.outcome.toLowerCase()})
                </span>
                : {vote.detail}
                {vote.lockedUntil !== null && (
                  <span className="text-amber-700 dark:text-amber-400">
                    , locked until around {when(vote.lockedUntil)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  )
}

/**
 * What the accounts of the wallet can clear: votes on finished public referenda and voting locks
 * that can be lowered. Shown below the member bar whenever a wallet is connected, and marked when
 * there is something to clear. The panel makes one transaction at a time.
 */
export function CleanupPanel(props: { cleanups: Cleanup[]; onCleaned: () => void }) {
  const wallet = useWallet()
  const tx = useOneTx()
  // When the votes of an account were last cleared by a finalized transaction, by `ownerKey`.
  const [cleared, setCleared] = useState<ReadonlyMap<string, number>>(new Map())
  if (wallet.accounts.length === 0) return null

  // A cleanup that was read before its votes were cleared would offer to clear them again.
  const cleanups = props.cleanups.filter((cleanup) => stillHolds(cleanup, cleared))
  const outdated = cleanups.length < props.cleanups.length
  const votesCleared = (votes: Cleanup) =>
    setCleared((current) => new Map(current).set(ownerKey(votes), Date.now()))
  const pending = cleanups.flatMap((cleanup) => {
    const account = wallet.accounts.find((a) => a.address === cleanup.address)
    return account && needsCleanup(cleanup) ? [{ cleanup, account }] : []
  })
  const marked = pending.length > 0

  return (
    <section
      aria-labelledby="cleanup-heading"
      className={`mb-6 rounded-xl border p-5 ${
        marked
          ? "border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30"
          : "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
      }`}
    >
      <h2 id="cleanup-heading" className="text-lg font-semibold">
        Account cleanup
      </h2>
      <h3 className="mt-2 text-sm font-semibold">Finished votes and locks</h3>
      {pending.length === 0 ? (
        <p className={`mt-1 text-sm ${muted}`}>
          {props.cleanups.length === 0
            ? "The votes of the wallet's accounts have not been read."
            : outdated
              ? "The votes are read again after the transaction."
              : "No finished votes or expired locks to clear."}
        </p>
      ) : (
        <>
          <p className={`mt-1 text-sm ${muted}`}>
            Votes stay on record after a public referendum ends, and they keep their balance locked
            until they are removed. Removing a vote that is still within its conviction lock loses
            nothing: That balance stays locked until the lock expires.
          </p>
          <ul className="mt-3 space-y-3">
            {pending.map(({ cleanup, account }) => {
              const key = `votes-${ownerKey(cleanup)}`
              return (
                <AccountCleanup
                  key={key}
                  cleanup={cleanup}
                  account={account}
                  state={tx.stateOf(key)}
                  frozen={tx.busy}
                  onSubmit={() =>
                    tx.submit(key, cleanupTx(cleanup), account, () => {
                      votesCleared(cleanup)
                      props.onCleaned()
                    })
                  }
                />
              )
            })}
          </ul>
        </>
      )}
    </section>
  )
}
