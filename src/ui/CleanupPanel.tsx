import { useEffect, useRef, useState } from "react"
import { CHAINS, type ChainId, NETWORKS, RELAY_BLOCK_MS } from "../chains"
import {
  type Cleanup,
  cleanupTx,
  MAX_REMOVALS,
  needsCleanup,
  ownerKey,
  stillHolds,
} from "../gov/cleanup"
import {
  type AccountDeposits,
  depositsTx,
  endangers,
  type FoundPreimage,
  FRESH_MS,
  holderLabel,
  isFresh,
  listed,
  type Listed,
  MAX_ITEMS,
  type Refund,
  sameOwner,
  taken,
  tickedByDefault,
  unknownNote,
  warnings,
} from "../gov/deposits"
import { describeCall } from "../gov/load"
import { sameAccount } from "../gov/proxy"
import { errorMessage } from "../util"
import { type DepositSearch, useDeposits } from "../useDeposits"
import { useWide } from "../useWide"
import { type Account, useWallet } from "../wallet"
import { CallTree } from "./CallTree"
import { Fold } from "./Fold"
import {
  formatBalance,
  formatDateTime,
  formatList,
  formatTime,
  shortAddress,
  shortHex,
} from "./format"
import { Prose } from "./Prose"
import { choice, type Submittable, type TxEvents, type TxState, watchTx } from "./tx"
import { TxStatus } from "./TxStatus"

const muted = "text-zinc-600 dark:text-zinc-400"
const card = "rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"

const IDLE: TxState = { step: "idle" }

/**
 * The one transaction that the panel makes at a time. Every card submits through it, so that two
 * batches built from the same votes or deposits are not on their way together.
 *
 * `submit` builds, signs, and follows a transaction for the card with `key`. The panel is busy
 * from the request to sign until the transaction is finalized or was never sent. One that is
 * rejected in a block keeps the panel busy until finality, since another block can still take it.
 *
 * `after` runs with true once the transaction is finalized. It runs with false if the transaction
 * was sent and then lost sight of, for example when the connection breaks for too long. Such a
 * transaction may still be included, so the page must read the chain again.
 *
 * Only the transaction submitted last reports.
 */
function useOneTx() {
  const [current, setCurrent] = useState<{ key: string; state: TxState; open: boolean } | null>(
    null,
  )
  const [finalizedAt, setFinalizedAt] = useState<number | null>(null)
  const latest = useRef(0)
  const busy = current !== null && (current.state.step === "signing" || current.open)

  const submit = (
    key: string,
    build: () => Submittable,
    account: Account,
    after: (finalized: boolean) => void,
  ) => {
    const run = ++latest.current
    const mine = () => latest.current === run
    // Whether the transaction is sent and its events have not ended.
    let open = false
    // Whether its events ended with an error after it was sent.
    let lost = false
    const report = (state: TxState) => {
      if (!mine()) return
      const shown: TxState =
        lost && state.step === "failed"
          ? {
              step: "failed",
              reason: `${state.reason}. The transaction was sent and may still be included.`,
            }
          : state
      setCurrent({ key, state: shown, open })
    }
    setFinalizedAt(null)
    report({ step: "signing" })
    try {
      const events = build().createSubmitAndWatch(account.txCreator)
      const watched: TxEvents = {
        subscribe: (observer) =>
          events.subscribe({
            next: (event) => {
              if (event.type === "broadcasted") open = true
              if (event.type === "finalized") open = false
              observer.next(event)
            },
            error: (e) => {
              lost = open
              open = false
              observer.error(e)
              if (lost && mine()) after(false)
            },
          }),
      }
      watchTx(watched, report, () => {
        if (!mine()) return
        setFinalizedAt(Date.now())
        after(true)
      })
    } catch (e) {
      report({ step: "failed", reason: errorMessage(e) })
    }
  }
  const stateOf = (key: string) => (current?.key === key ? current.state : IDLE)
  return { busy, finalizedAt, submit, stateOf }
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

const OUTCOME: Record<Refund["outcome"], string> = {
  approved: "approved",
  rejected: "rejected",
  canceled: "canceled",
  timedOut: "timed out",
}

/** A network's Asset Hub is named by the network, as elsewhere. Collectives is named itself. */
const chainName = (chain: ChainId) =>
  chain === "collectives" ? "Polkadot Collectives" : NETWORKS[CHAINS[chain].network].name

/** What a line takes back, as the text of its tick. */
function LineLabel({ line, chain }: { line: Listed; chain: ChainId }) {
  const amount = formatBalance(line.amount, CHAINS[chain].network)
  if (line.type === "refund") {
    const { refund } = line
    return (
      <>
        {refund.kind === "decision" ? "Decision" : "Submission"} deposit of{" "}
        {holderLabel({ chain, ...refund })}{" "}
        <span className={muted}>({OUTCOME[refund.outcome]})</span>: {amount}
      </>
    )
  }
  const { preimage } = line
  const decoded = preimage.call && !preimage.call.undecoded ? preimage.call : null
  return (
    <>
      {preimage.requested ? "Deposit of the preimage (" : "Preimage ("}
      {decoded ? (
        <Prose>{describeCall(decoded)}</Prose>
      ) : (
        <>
          <code className="font-mono text-xs">{shortHex(preimage.hash)}</code>
          {preimage.len !== null && ` of ${preimage.len.toLocaleString("en")} bytes`}, not decoded
        </>
      )}
      {"): "}
      {amount}.{" "}
      <span className={muted}>
        {preimage.requested
          ? "The chain holds a request for it, so it stays on chain until that request ends."
          : "It is removed from the chain."}
      </span>
    </>
  )
}

/** What is said of a preimage below its tick: what needs it, its hash, and its call. */
function PreimageDetail({ preimage }: { preimage: FoundPreimage }) {
  const decoded = preimage.call && !preimage.call.undecoded
  const needed = warnings(preimage.uses)
  return (
    <>
      {needed.length > 0 && (
        <p className="mt-0.5 font-medium text-red-700 dark:text-red-400">{needed.join(" ")}</p>
      )}
      <details className="mt-0.5">
        <summary className={`cursor-pointer text-xs ${muted}`}>
          Hash{decoded && " and call"}
        </summary>
        <p className="mt-1 font-mono text-xs break-all">{preimage.hash}</p>
        {preimage.call && (
          <div className="overflow-x-auto">
            <CallTree call={preimage.call} />
          </div>
        )}
      </details>
    </>
  )
}

/**
 * What one account can take back on one chain, each line with a tick, and the button that takes
 * the ticked lines back in one batch. The transaction holds exactly the ticked lines, up to
 * `MAX_ITEMS` of them, and the vote cleanup if that is ticked.
 */
function AccountRefunds(props: {
  found: AccountDeposits
  account: Account
  /** The account's stale votes on the same network, if it has any to clear. */
  votes: Cleanup | null
  /** The state of this card's transaction. Idle if it has none. */
  state: TxState
  /** Whether the batch is to clear the votes too. Kept from one search to the next. */
  withVotes: boolean
  onWithVotes: (withVotes: boolean) => void
  /** Whether nothing may be changed or taken: A transaction is on its way, or the result is old. */
  frozen: boolean
  /** Sign and submit the batch that `build` gives. `votes` is the vote cleanup in it, if any. */
  onSubmit: (build: () => Submittable, votes: Cleanup | null) => void
}) {
  const { found, account, votes, frozen, withVotes } = props
  const lines = listed(found)
  const [ticked, setTicked] = useState(
    () => new Set(lines.filter(tickedByDefault).map((line) => line.key)),
  )
  const network = CHAINS[found.chain].network
  const batch = taken(lines, ticked)
  const total = batch.reduce((sum, line) => sum + line.amount, 0n)
  const takesNeeded = batch.some((line) => line.type === "preimage" && endangers(line.preimage))
  const clearing = votes !== null && withVotes
  const id = (key: string) => `${found.chain}-${found.address}-${key}`
  const toggle = (key: string) =>
    setTicked((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })

  return (
    <li className={card}>
      <p className="text-sm font-medium">
        {account.name ?? shortAddress(account.address)}{" "}
        <span className="font-normal text-zinc-500 dark:text-zinc-400">
          on {chainName(found.chain)}
        </span>
      </p>
      <ul className="mt-2 space-y-1.5 text-sm">
        {lines.map((line) => (
          <li key={line.key} className="flex items-start gap-2">
            <input
              id={id(line.key)}
              type="checkbox"
              className="mt-1"
              disabled={frozen}
              checked={ticked.has(line.key)}
              onChange={() => toggle(line.key)}
            />
            <div className="min-w-0">
              {/* The name of a call can be wider than the panel is beside the referenda. */}
              <label htmlFor={id(line.key)} className="wrap-anywhere">
                <LineLabel line={line} chain={found.chain} />
              </label>
              {line.type === "preimage" && <PreimageDetail preimage={line.preimage} />}
            </div>
          </li>
        ))}
        {votes && (
          <li className="flex items-start gap-2">
            <input
              id={id("votes")}
              type="checkbox"
              className="mt-1"
              disabled={frozen}
              checked={withVotes}
              onChange={() => props.onWithVotes(!withVotes)}
            />
            <label htmlFor={id("votes")}>
              Also clear the finished votes and lower the voting lock, as the button above does
            </label>
          </li>
        )}
      </ul>
      {ticked.size > MAX_ITEMS && (
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          One transaction takes the first {MAX_ITEMS} that are ticked. Repeat it for the rest.
        </p>
      )}
      {takesNeeded && (
        <p className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
          This takes a preimage from a call that is yet to be made.
        </p>
      )}
      <div className="mt-3 flex flex-col items-start">
        <button
          type="button"
          disabled={frozen || batch.length === 0}
          className={choice(true)}
          onClick={() => {
            const items = batch.map((line) => line.item)
            const cleared = clearing ? votes : null
            props.onSubmit(() => depositsTx(found.chain, items, cleared), cleared)
          }}
        >
          {batch.length === 0
            ? "Nothing ticked"
            : `Take back ${formatBalance(total, network)}${clearing ? " and clear votes" : ""}`}
        </button>
        <TxStatus state={props.state} />
      </div>
    </li>
  )
}

/** The button that starts the search, and what the search found. */
function Deposits(props: {
  search: DepositSearch
  look: () => void
  /** The vote cleanups that still hold, to offer with a batch. */
  cleanups: Cleanup[]
  /** Whether a transaction of the panel is on its way. */
  busy: boolean
  /** The state of the transaction of the card with a key. */
  stateOf: (key: string) => TxState
  onSubmit: (key: string, build: () => Submittable, account: Account, votes: Cleanup | null) => void
}) {
  const { search, look } = props
  const wallet = useWallet()
  const loadedAt = search.status === "found" ? search.found.loadedAt : null
  // The result that has grown old, by the time it was read.
  const [expired, setExpired] = useState<number | null>(null)
  useEffect(() => {
    if (loadedAt === null) return
    const timer = setTimeout(
      () => setExpired(loadedAt),
      Math.max(0, loadedAt + FRESH_MS - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [loadedAt])
  const old = loadedAt !== null && expired === loadedAt
  // The accounts and chains whose batch is not to clear the votes.
  const [withoutVotes, setWithoutVotes] = useState<ReadonlySet<string>>(new Set())

  const found =
    search.status === "found"
      ? search.found.accounts.flatMap((deposits) => {
          const account = wallet.accounts.find((a) => sameAccount(a.address, deposits.address))
          return account ? [{ deposits, account }] : []
        })
      : []
  const unread = search.status === "found" ? search.found.unread.map(chainName) : []
  const unknown = search.status === "found" ? unknownNote(search.found.unknown) : null

  return (
    <div className="mt-4 border-t border-zinc-200 pt-3 dark:border-zinc-800">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="text-sm">
          <h3 className="font-semibold">Deposits and preimages</h3>
          <p className={`mt-1 ${muted}`}>
            The deposits of a finished referendum can be refunded, and so can the deposit of a
            preimage that an account noted. Finding them means reading every referendum and preimage
            of Asset Hub and Collectives, so it is done only when asked.
          </p>
        </div>
        <button
          type="button"
          disabled={search.status === "looking" || props.busy}
          className={choice(false)}
          onClick={look}
        >
          {search.status === "found" ? "Look again" : "Look for deposits and preimages"}
        </button>
      </div>
      {search.status === "looking" && (
        <p role="status" className={`mt-2 text-sm ${muted}`}>
          Reading every referendum and preimage…
        </p>
      )}
      {search.status === "failed" && (
        <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">
          Could not look: {search.reason}. Nothing is offered unless Polkadot Asset Hub and
          Collectives are both read, since a call on one can need a preimage on the other.
        </p>
      )}
      {search.status === "found" && (
        <>
          <p className={`mt-2 text-sm ${muted}`}>
            {found.length === 0
              ? "Nothing to take back for the accounts of the wallet."
              : "A preimage that a call yet to be made needs is not ticked."}{" "}
            Read at {formatTime(search.found.loadedAt)}.
            {unread.length > 0 &&
              ` ${formatList(unread)} could not be read, so what is there is not shown.`}
          </p>
          {unknown !== null && found.length > 0 && (
            <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">{unknown}</p>
          )}
          {old && found.length > 0 && (
            <p
              role="status"
              className="mt-2 text-sm font-medium text-amber-800 dark:text-amber-300"
            >
              That was more than five minutes ago. Look again before taking anything back.
            </p>
          )}
          <ul className="mt-3 space-y-3">
            {found.map(({ deposits, account }) => {
              const owner = `${deposits.chain}-${deposits.address}`
              const key = `${owner}-${search.found.loadedAt}`
              return (
                <AccountRefunds
                  key={key}
                  found={deposits}
                  account={account}
                  votes={
                    props.cleanups.find((c) => needsCleanup(c) && sameOwner(deposits, c)) ?? null
                  }
                  withVotes={!withoutVotes.has(owner)}
                  onWithVotes={(withVotes) =>
                    setWithoutVotes((current) => {
                      const next = new Set(current)
                      if (withVotes) next.delete(owner)
                      else next.add(owner)
                      return next
                    })
                  }
                  state={props.stateOf(key)}
                  frozen={props.busy || old}
                  onSubmit={(build, votes) => {
                    // A timer in a tab that was in the background can be late. A wallet that is
                    // left open on the request can still sign it later: That is bounded only
                    // by how long the wallet makes the transaction valid for.
                    if (!isFresh(search.found.loadedAt, Date.now()))
                      return setExpired(search.found.loadedAt)
                    props.onSubmit(key, build, account, votes)
                  }}
                />
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}

/**
 * What the accounts of the wallet can clear: votes on finished public referenda and voting locks
 * that can be lowered, which are read with every snapshot, and deposits and preimages, which are
 * looked for when asked. Shown below the member bar whenever a wallet is connected, and marked
 * when there is something to clear. In a window that is too narrow for it to stand beside the
 * referenda, it is above them and folded to a line. The panel makes one transaction at a time.
 */
export function CleanupPanel(props: { cleanups: Cleanup[]; onCleaned: () => void }) {
  const wallet = useWallet()
  const { search, look } = useDeposits(wallet.accounts.map((a) => a.address))
  const tx = useOneTx()
  // When the votes of an account were last cleared by a finalized transaction, by `ownerKey`.
  const [cleared, setCleared] = useState<ReadonlyMap<string, number>>(new Map())
  const wide = useWide()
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
  const refunds = search.status === "found" && search.found.accounts.length > 0
  const nothing =
    props.cleanups.length === 0
      ? "The votes of the wallet's accounts have not been read."
      : outdated
        ? "The votes are read again after the transaction."
        : "No finished votes or expired locks to clear."

  return (
    <Fold
      title="Account cleanup"
      summary={
        <>
          {pending.length === 0 ? nothing : "There are finished votes or expired locks to clear."}
          {refunds && " There are deposits or preimages to take back."}
        </>
      }
      open={wide}
      className={`mb-4 rounded-xl border p-4 ${
        pending.length > 0 || refunds
          ? "border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30"
          : "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
      }`}
    >
      {tx.finalizedAt !== null && (
        <p role="status" className="mb-2 text-sm text-emerald-700 dark:text-emerald-400">
          The last transaction was finalized at {formatTime(tx.finalizedAt)}.
        </p>
      )}
      <h3 className="text-sm font-semibold">Finished votes and locks</h3>
      {pending.length === 0 ? (
        <p className={`mt-1 text-sm ${muted}`}>{nothing}</p>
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
              // A card that is shown after its transaction was finalized is of votes read since.
              const state = tx.stateOf(key)
              return (
                <AccountCleanup
                  key={key}
                  cleanup={cleanup}
                  account={account}
                  state={state.step === "finalized" ? IDLE : state}
                  frozen={tx.busy}
                  onSubmit={() =>
                    tx.submit(
                      key,
                      () => cleanupTx(cleanup),
                      account,
                      (finalized) => {
                        if (finalized) votesCleared(cleanup)
                        props.onCleaned()
                      },
                    )
                  }
                />
              )
            })}
          </ul>
        </>
      )}
      <Deposits
        search={search}
        look={look}
        cleanups={cleanups}
        busy={tx.busy}
        stateOf={tx.stateOf}
        onSubmit={(key, build, account, votes) =>
          // The chains show a transaction's effect once it is finalized, so they are read again.
          // They are also read again if it was lost sight of, since it may have been included.
          tx.submit(key, build, account, (finalized) => {
            if (finalized && votes) votesCleared(votes)
            look()
            props.onCleaned()
          })
        }
      />
    </Fold>
  )
}
