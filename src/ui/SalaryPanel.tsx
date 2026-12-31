import { type ComponentProps, useContext, useEffect, useState } from "react"
import type { FellowshipActor } from "../actor"
import type { Snapshot } from "../gov/load"
import {
  collectivesTime,
  type Member,
  type MemberAction,
  type SalaryAsset,
  salaryAction,
  salaryOf,
  type SalaryStep,
  salaryStep,
  salaryTx,
  setActiveTx,
} from "../gov/member"
import { asMember } from "../gov/proxy"
import { useWide } from "../useWide"
import type { Account } from "../wallet"
import { AccountName } from "./AccountName"
import type { SalaryHoldings } from "./ConvertSalary"
import { Fold } from "./Fold"
import { FoldedContext } from "./folded"
import { formatDateTime, formatUnits, relativeTime } from "./format"
import { NotPermitted } from "./NotPermitted"
import { choice, useSubmit } from "./tx"
import { TxStatus } from "./TxStatus"

const muted = "text-zinc-600 dark:text-zinc-400"

/** An amount of the salary asset. Null if the asset could not be read, so that it is left out. */
const amountOf = (amount: bigint, asset: SalaryAsset | null) =>
  asset ? formatUnits(amount, asset.decimals, asset.symbol) : null

/** The text of a salary step, and its button if it has one. */
function SalaryLine(props: {
  member: Member
  asset: SalaryAsset | null
  step: SalaryStep
  account: Account
  actor: FellowshipActor
  permitted: Set<MemberAction> | null
  onChanged: () => void
}) {
  const { member, asset, step } = props
  const cycle = member.salary!
  const { state, busy, submit } = useSubmit(props.onChanged)
  const when = (block: number) => {
    const at = collectivesTime(member, block)
    return `${formatDateTime(at)}, ${relativeTime(at)}`
  }
  const amount = (value: bigint) => amountOf(value, asset)
  // The amount after a space, and a word, or nothing if it is not known.
  const spaced = (value: bigint, word?: string) => {
    const shown = amount(value)
    return shown === null ? "" : ` ${word ? `${word} ` : ""}${shown}`
  }
  const level = member.active ? "active" : "passive"
  const text = (() => {
    switch (step.type) {
      case "induct":
        return "Not on the payroll. Join it to claim a salary from the next cycle."
      case "register":
        return (
          `Registration is open until ${when(cycle.payoutFrom)}. Register to be paid` +
          `${spaced(step.amount, "up to")} when payouts open.`
        )
      case "waitPayout":
        return `Registered${spaced(step.amount, "for")}. Payouts open ${when(step.at)}.`
      case "payout":
        return step.registered
          ? `Payouts are open. ${amount(step.amount) ?? "The registered salary"} is ready to claim.`
          : "Payouts are open. The member did not register in this cycle, but can claim " +
              `${amount(step.amount) ?? "its salary"} from what is left of the budget.`
      case "checkPayment":
        return (
          `${amount(step.amount) ?? "The salary"} was sent in this cycle. If it has not ` +
          "arrived, check the payment: A failed one can then be claimed again, until the next " +
          "cycle starts. A check made while the payment is still under way fails, and then " +
          "costs a fee."
        )
      case "startCycle":
        return "Nothing is left to claim in this cycle. Anyone may start the next one."
      case "waitCycle":
        return (
          {
            done: "Nothing is left to claim in this cycle.",
            empty:
              "The budget of this cycle is spent. Nothing is left to claim without a registration.",
            zero: `The ${level} salary of rank ${member.rank} is zero.`,
          }[step.reason] + ` The next cycle can start ${when(step.at)}.`
        )
    }
  })()
  const action = salaryAction(step)
  const tx = salaryTx(step)
  const label = {
    induct: "Join the payroll",
    register: "Register",
    payout: "Claim",
    checkPayment: "Check payment",
    startCycle: "Start the next cycle",
  }
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          <span className="font-medium">Cycle {cycle.index}:</span> {text}
        </p>
        {action && tx && (
          <button
            type="button"
            disabled={busy || !props.permitted?.has(action)}
            className={choice(true)}
            onClick={() => submit(asMember(tx, props.actor.proxy), props.account)}
          >
            {label[action as keyof typeof label]}
          </button>
        )}
      </div>
      {step.type === "payout" && (
        <p className={`mt-1 text-xs ${muted}`}>
          It is paid to the member&apos;s account.{" "}
          {member.collectivesNow < cycle.end
            ? "The payout period ends when someone starts the next cycle, which can be " +
              `${when(cycle.end)}.`
            : "The payout period is over, but claims stay open until someone starts the next " +
              "cycle."}
        </p>
      )}
      {action && <NotPermitted permitted={props.permitted} action={action} />}
      <TxStatus state={state} />
    </div>
  )
}

/** The salary level of the member, active or passive, and the button that switches it. */
function ActiveChoice(props: {
  member: Member
  asset: SalaryAsset | null
  account: Account
  actor: FellowshipActor
  permitted: Set<MemberAction> | null
  onChanged: () => void
}) {
  const { member, asset } = props
  const { state, busy, submit } = useSubmit(props.onChanged)
  const next = !member.active
  const name = (active: boolean) => (active ? "active" : "passive")
  const pay = (active: boolean) => amountOf(active ? member.pay.active : member.pay.passive, asset)
  const now = pay(member.active)
  const then = pay(next)
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          <span className="font-medium">Level:</span> {member.active ? "Active" : "Passive"}
          {now && `, ${now} per cycle at rank ${member.rank}`}.
          {then && ` As ${name(next)}, ${then}.`}
        </p>
        <button
          type="button"
          disabled={busy || !props.permitted?.has("setActive")}
          className={choice(true)}
          onClick={() => submit(asMember(setActiveTx(next), props.actor.proxy), props.account)}
        >
          Switch to {name(next)}
        </button>
      </div>
      {!asset && (
        <p className={`mt-1 text-xs ${muted}`}>
          The salary asset could not be read, so amounts are not shown.
        </p>
      )}
      <NotPermitted permitted={props.permitted} action="setActive" />
      <TxStatus state={state} />
    </div>
  )
}

/**
 * What the member's account holds on Asset Hub, and the conversion of it. The code for both is
 * loaded only once the panel that this is in has been unfolded, so that it is no part of what
 * every visit loads. It then stays, also while the panel is folded, so that a conversion that is
 * under way keeps its state.
 */
function Holdings(props: ComponentProps<typeof SalaryHoldings>) {
  const folded = useContext(FoldedContext)
  const [Loaded, setLoaded] = useState<typeof SalaryHoldings | null>(null)
  const [failed, setFailed] = useState(false)
  const wanted = !folded && Loaded === null
  useEffect(() => {
    if (!wanted) return
    let canceled = false
    import("./ConvertSalary").then(
      (module) => {
        if (!canceled) setLoaded(() => module.SalaryHoldings)
      },
      // The file is gone once a newer version of the page is published.
      () => {
        if (!canceled) setFailed(true)
      },
    )
    return () => {
      canceled = true
    }
  }, [wanted])
  if (Loaded) return <Loaded {...props} />
  return (
    <div>
      <h3 className="text-sm font-semibold">Account&apos;s assets</h3>
      <p className={`mt-1 text-sm ${muted}`}>
        {failed
          ? "This part of the page could not be loaded. Reload the page to try again."
          : "Reading the balances…"}
      </p>
    </div>
  )
}

/** The steps of the salary that the member takes itself, and that the panel unfolds for. */
const OWN_STEPS: SalaryStep["type"][] = ["induct", "register", "payout", "checkPayment"]

/**
 * The salary of the Fellowship member that the selected account acts as: the step that the
 * member can take in the current cycle, its level, and what its account holds on Asset Hub of
 * the assets that salaries are paid in, with the conversion to DOT. Renders nothing for a member
 * that has no salary: one that the core pallet does not track, or a candidate before the payroll
 * has started.
 *
 * The panel is unfolded while the member has a step to take, in a window that is wide enough for
 * it to stand beside the referenda. Otherwise it is folded to a line that says where the salary
 * is. What the account holds is read only once the panel is unfolded.
 */
export function SalaryPanel(props: {
  /** The member whose salary it is. */
  member: Member
  /** The asset that the salary is paid in, or null if it could not be read. */
  asset: SalaryAsset | null
  /** The account that signs. */
  account: Account
  /** The member that the account acts as, with the proxy that it acts through, if any. */
  actor: FellowshipActor
  /** What the account may do as the member, or null while that is not known. */
  permitted: Set<MemberAction> | null
  /** The state of the chains, which the balances are read again with. */
  snapshot: Snapshot | null
  /** Called once a transaction of the panel is finalized. */
  onChanged: () => void
}) {
  const { member, asset, actor, permitted, snapshot, ...rest } = props
  const wide = useWide()
  const step = member.salary && salaryStep(member.salary, salaryOf(member), member.collectivesNow)
  if (!member.tracked || !((member.salary && step) || member.rank > 0)) return null

  const shared = { ...rest, member, asset, actor, permitted }
  const action = step ? salaryAction(step) : null
  // A step counts only when the selected account can take it.
  const own =
    step !== null &&
    OWN_STEPS.includes(step.type) &&
    action !== null &&
    (permitted?.has(action) ?? false)
  const amount = step && "amount" in step ? amountOf(step.amount, asset) : null
  const relative = (block: number) => relativeTime(collectivesTime(member, block))
  const summary = (() => {
    switch (step?.type) {
      case "induct":
        return "Not on the payroll."
      case "register":
        return "Registration is open."
      case "waitPayout":
        return `Registered. Payouts open ${relative(step.at)}.`
      case "payout":
        // Noted as a claim only when the selected account can make it.
        return own ? (
          <span className="text-emerald-700 dark:text-emerald-400">
            {amount ?? "Salary"} to claim.
          </span>
        ) : (
          "Payouts are open."
        )
      case "checkPayment":
        return `${amount ?? "The salary"} was sent in this cycle.`
      case "startCycle":
        return "Nothing is left to claim in this cycle."
      case "waitCycle":
        return `Nothing to claim. The next cycle can start ${relative(step.at)}.`
      default:
        return null
    }
  })()

  return (
    <Fold
      title="Fellowship salary"
      note={
        <>
          {member.rank > 0 && (member.active ? "Active" : "Passive")}
          {member.rank > 0 && actor.proxy && ", by proxy"}
          {member.rank > 0 && "."}
        </>
      }
      summary={summary}
      open={wide && own}
      about={`${member.address}-${own}`}
      className="@container mb-4 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
    >
      {actor.proxy && (
        <p className="mb-3 text-sm">
          The salary of <AccountName address={member.address} network="polkadot" />, by proxy.
        </p>
      )}
      <div className="space-y-3">
        {member.salary && step && <SalaryLine {...shared} step={step} />}
        {member.rank > 0 && <ActiveChoice {...shared} />}
      </div>
      <div className="mt-4 border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <Holdings
          address={member.address}
          account={props.account}
          own={actor.proxy === null}
          snapshot={snapshot}
        />
      </div>
    </Fold>
  )
}
