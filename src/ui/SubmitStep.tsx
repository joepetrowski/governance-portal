import { type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react"
import type { FellowshipActor } from "../actor"
import type { Network } from "../chains"
import type { Stage } from "../gov/load"
import type { AccountStatus } from "../gov/votes"
import { useWallet } from "../wallet"
import { flowActive, flowSubmitted, useFlow } from "./flows"
import { FlowStatus } from "./FlowStatus"
import { OpenReferendum } from "./OpenReferendum"
import { SentContext } from "./submit"
import type { Submittable } from "./tx"

/**
 * Keeps the calls whose Fellowship referendum was submitted from the page, for every step inside
 * it. It goes around all the panels that open such referenda, so that a step in
 * one panel knows what a step in another has submitted. See `SentContext`.
 */
export function SentProvider(props: {
  /** The panels whose steps tell each other. */
  children: ReactNode
}) {
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set())
  // Adding calls that are all there already changes nothing, so that telling twice is harmless.
  const markSent = useCallback(
    (calls: string[]) =>
      setSent((all) => (calls.every((c) => all.has(c)) ? all : new Set([...all, ...calls]))),
    [],
  )
  const value = useMemo(() => ({ sent, markSent }), [sent, markSent])
  return <SentContext.Provider value={value}>{props.children}</SentContext.Provider>
}

/**
 * One transaction that opens referenda, with its submit button and what stands in the way of it.
 */
export function SubmitStep(props: {
  /** The heading of the step. */
  title: string
  /** Where the referenda are opened and what the transaction does besides, in a line. */
  detail: string
  /** Names what the step opens, the same in every control that can open it. See `Flow.key`. */
  flowKey: string
  /** What the step opens, in words, for when its progress is shown away from the step. */
  flowTitle: string
  /** Whose referenda it opens. */
  body: Stage["body"]
  /** The network whose chain hosts them. */
  network: Network
  /** The track that they are expected on, by ID. The usual track of the body if left out. */
  trackId?: number
  /** How many referenda it opens. One if left out. */
  count?: number
  /** What the submission reserves from the account, besides fees. */
  reserves?: bigint
  /** Why it should not be submitted, if anything. */
  blocked: string | null
  /**
   * The anchor of the referendum that is already open, when that is why. The step then links to
   * its card, which the page shows though the group of its track is switched off.
   */
  openAs?: string
  /** For a Fellowship step, the calls that its referenda whitelist, by their `whitelistKey`. */
  whitelists?: string[]
  /** What is known of the account that pays the deposits. */
  status: AccountStatus | undefined
  /** For a Fellowship step, the member that it is submitted for by proxy, if any. */
  proxy?: FellowshipActor["proxy"]
  /** Builds the transaction that opens the referenda. */
  makeTx: () => Promise<Submittable>
  /** Runs when no more is to come of the submission. */
  onSubmitted: () => void
}) {
  const wallet = useWallet()
  const account = wallet.selected
  // A submission that is under way or went through is followed here, whatever else has changed:
  // It must not be offered again, and what it asks the wallet to sign must stay on the page.
  const flow = useFlow(props.flowKey)
  const active = flowActive(flow)
  const submitted = flowSubmitted(flow)
  const { markSent } = useContext(SentContext)
  const calls = (props.whitelists ?? []).join(",")
  useEffect(() => {
    if (submitted && calls !== "") markSent(calls.split(","))
  }, [submitted, calls, markSent])
  return (
    <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h4 className="font-medium">{props.title}</h4>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{props.detail}</p>
      {active && flow ? (
        <FlowStatus flow={flow} />
      ) : props.blocked ? (
        <p className="mt-3 text-sm text-amber-700 dark:text-amber-400">
          {props.blocked}
          {props.openAs && (
            <>
              {" "}
              <a className="font-medium underline" href={`#${props.openAs}`}>
                Show it
              </a>
            </>
          )}
        </p>
      ) : !account ? (
        <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">Connect a wallet to submit.</p>
      ) : (
        <OpenReferendum
          flowKey={props.flowKey}
          title={props.flowTitle}
          body={props.body}
          network={props.network}
          trackId={props.trackId}
          count={props.count}
          reserves={props.reserves}
          label="Submit"
          account={account}
          status={props.status}
          proxy={props.proxy}
          makeTx={props.makeTx}
          onDone={props.onSubmitted}
        />
      )}
    </section>
  )
}
