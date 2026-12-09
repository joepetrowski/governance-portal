// Signing and following a transaction, shared by every action on the page.

import { useState } from "react"
import { holdClients } from "../chains"
import { rejectedUpgrade } from "../gov/apply"
import { dispatchErrorName, proxyFailure } from "../gov/proxy"
import type { Account } from "../wallet"
import { errorMessage } from "../util"

/** Where a transaction is on its way to finality. */
export type TxState =
  | { step: "idle" }
  | { step: "signing" }
  | { step: "broadcast" }
  | { step: "included" }
  | { step: "finalized" }
  | { step: "failed"; reason: string }

/** The events of a transaction on its way into a block, as `polkadot-api` reports them. */
export interface TxEvents {
  /** Listen to the events. An error means the transaction was not signed or not accepted. */
  subscribe: (observer: {
    next: (event: {
      type: string
      ok?: boolean
      dispatchError?: unknown
      events?: unknown[]
    }) => void
    error: (e: unknown) => void
  }) => unknown
}

/**
 * The part of a `polkadot-api` transaction that submitting needs, so that transactions of any chain
 * fit.
 */
export interface Submittable {
  /** Sign with the account's signer, submit, and report each step up to finality. */
  createSubmitAndWatch: (creator: Account["txCreator"]) => TxEvents
}

/**
 * Follow a submitted transaction to finality, reporting each state to `report`. `onFinalized` runs
 * once it is finalized, with the events that the transaction emitted. A transaction whose call by
 * proxy failed, or whose runtime the chain refused, counts as failed, and `onFinalized` does not
 * run for it. The connections stay open
 * until the events end, also in a tab that is in the background.
 */
export function watchTx(
  events: TxEvents,
  report: (state: TxState) => void,
  onFinalized: (events: unknown[]) => void,
) {
  // The events end by themselves, at finality or with an error.
  const release = holdClients()
  events.subscribe({
    next: (event) => {
      if (event.type === "broadcasted") report({ step: "broadcast" })
      if (event.type !== "inBestBlock" && event.type !== "finalized") return
      if (event.type === "finalized") release()
      if (event.ok === false) {
        report({
          step: "failed",
          reason: `Rejected by the chain: ${dispatchErrorName(event.dispatchError)}`,
        })
        return
      }
      // A call made by proxy can fail in a transaction that the chain reports as successful.
      const inner = proxyFailure(event.events ?? [])
      if (inner !== null) {
        report({
          step: "failed",
          reason: `The call made by proxy was rejected by the chain: ${inner}`,
        })
        return
      }
      // So can giving a chain a runtime that it then refuses.
      const refused = rejectedUpgrade(event.events ?? [])
      if (refused !== null) {
        report({
          step: "failed",
          reason:
            `The chain refused the runtime and dropped the upgrade: ${refused}. It must be ` +
            "authorized again.",
        })
        return
      }
      report({ step: event.type === "finalized" ? "finalized" : "included" })
      if (event.type === "finalized") onFinalized(event.events ?? [])
    },
    error: (e) => {
      release()
      report({ step: "failed", reason: errorMessage(e) })
    },
  })
}

/**
 * State and triggers for one transaction. `submit` signs with the account and follows the
 * transaction to finality. `follow` does the same for one that is already submitted, such as an
 * unsigned one. `onFinalized` runs once it is finalized, which is when
 * chain state read by this page shows its effect. It is given the events that the transaction
 * emitted.
 */
export function useSubmit(onFinalized: (events: unknown[]) => void) {
  const [state, setState] = useState<TxState>({ step: "idle" })
  const busy = state.step === "signing" || state.step === "broadcast" || state.step === "included"

  const follow = (events: TxEvents) => {
    setState((current) => (current.step === "signing" ? current : { step: "broadcast" }))
    watchTx(events, setState, onFinalized)
  }
  const submit = (tx: Submittable, account: Account) => {
    setState({ step: "signing" })
    follow(tx.createSubmitAndWatch(account.txCreator))
  }
  return { state, busy, submit, follow }
}

/** Class names of a button that is one of a set of choices, filled when it is the active one. */
export const choice = (active: boolean) =>
  `rounded-md border px-3 py-1 text-sm font-medium disabled:opacity-50 ${
    active
      ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
      : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
  }`
