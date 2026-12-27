import { toHex } from "polkadot-api/utils"
import { type ReactNode, useState } from "react"
import { type FellowshipActor, useFellowship } from "../actor"
import { type Snapshot, stageAnchor } from "../gov/load"
import {
  collectivesTime,
  demotionTone,
  EVALUATIONS_REPO,
  evaluationLink,
  evaluationPr,
  evidenceText,
  evidenceTx,
  firstWish,
  hasReferendum,
  type Member,
  type MemberAction,
  type MemberReferendum,
  type OpenOn,
  panelTone,
  referendaOn,
  referendumCall,
  referendumRank,
  referendumTrack,
  referendumTx,
  relayTime,
  type SalaryAsset,
  salaryAction,
  salaryOf,
  type SalaryStep,
  salaryStep,
  salaryTx,
  setActiveTx,
  type Wish,
  wishesOf,
} from "../gov/member"
import { asMember } from "../gov/proxy"
import { FELLOWSHIP_SUBMIT_RANK } from "../gov/release"
import { useMember } from "../useMember"
import { useWide } from "../useWide"
import { type Account, useWallet } from "../wallet"
import { AccountName } from "./AccountName"
import { Fold } from "./Fold"
import { formatDate, formatDateTime, formatUnits, relativeTime, shortHex } from "./format"
import { OpenReferendum } from "./OpenReferendum"
import { choice, useSubmit } from "./tx"
import { TxStatus } from "./TxStatus"

const field =
  "rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
const muted = "text-zinc-600 dark:text-zinc-400"

/** How urgent a deadline is, which colors its bar and the frame of the panel. */
type Tone = "calm" | "soon" | "overdue" | "done"

const FILL: Record<Tone, string> = {
  calm: "bg-sky-600 dark:bg-sky-500",
  soon: "bg-amber-500",
  overdue: "bg-red-600 dark:bg-red-500",
  done: "bg-emerald-500",
}

/** An amount of the salary asset. Null if the asset could not be read, so that it is left out. */
const amountOf = (amount: bigint, asset: SalaryAsset | null) =>
  asset ? formatUnits(amount, asset.decimals, asset.symbol) : null

/** A bar that fills as a period passes, with a line above it and one below. */
function Meter(props: {
  label: string
  headline: string
  detail?: string
  fraction: number
  tone: Tone
}) {
  const pct = Math.round(Math.min(1, Math.max(0, props.fraction)) * 100)
  return (
    <div>
      <p className="text-sm">
        <span className="font-medium">{props.label}:</span> {props.headline}
      </p>
      <div
        role="progressbar"
        aria-label={props.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={props.headline}
        className="mt-1 h-2 rounded-full bg-zinc-200 dark:bg-zinc-800"
      >
        <div className={`h-2 rounded-full ${FILL[props.tone]}`} style={{ width: `${pct}%` }} />
      </div>
      {props.detail && <p className={`mt-1 text-xs ${muted}`}>{props.detail}</p>}
    </div>
  )
}

const fractionOf = (from: number, at: number, now: number) =>
  at <= from ? 1 : (now - from) / (at - from)

function DemotionMeter({ member }: { member: Member }) {
  const { demotion, rank, relayNow } = member
  const label = rank === 0 ? "Candidacy" : `Retention at rank ${rank}`
  if (!demotion)
    return (
      <p className="text-sm">
        <span className="font-medium">{label}:</span> Rank {rank} is never demoted.
      </p>
    )
  const at = relayTime(member, demotion.at)
  const tone = demotionTone(member)
  const what = rank === 0 ? "Removal" : "Demotion"
  const since = tone === "overdue" ? "since" : "from"
  const headline = `${what} possible ${since} ${formatDate(at)}, ${relativeTime(at)}`
  return (
    <Meter
      label={label}
      headline={headline}
      detail={
        rank === 0
          ? `Inducted ${formatDate(relayTime(member, demotion.from))}`
          : `Last proven ${formatDate(relayTime(member, demotion.from))}`
      }
      fraction={fractionOf(demotion.from, demotion.at, relayNow)}
      tone={tone}
    />
  )
}

function PromotionMeter({ member }: { member: Member }) {
  const { promotion, relayNow } = member
  if (!promotion) return null
  const at = relayTime(member, promotion.at)
  const eligible = relayNow >= promotion.at
  // A member that was imported into the pallet has never been promoted in it. A demotion does not
  // count as a promotion, so this is not when the member reached its current rank.
  const since = promotion.from > 0 ? relayTime(member, promotion.from) : null
  return (
    <Meter
      label={`Promotion to rank ${promotion.toRank}`}
      headline={
        eligible
          ? promotion.at === promotion.from || promotion.from === 0
            ? "Eligible"
            : `Eligible since ${formatDate(at)}`
          : `Eligible from ${formatDate(at)}, ${relativeTime(at)}`
      }
      detail={since === null ? undefined : `Last promoted ${formatDate(since)}`}
      fraction={eligible ? 1 : fractionOf(promotion.from, promotion.at, relayNow)}
      tone={eligible ? "done" : "calm"}
    />
  )
}

/** Says why an action cannot be taken by proxy, or nothing when it can. */
function NotPermitted(props: { permitted: Set<MemberAction> | null; action: MemberAction }) {
  if (props.permitted?.has(props.action) ?? true) return null
  return (
    <p className={`mt-1 text-xs ${muted}`}>
      {props.permitted === null
        ? "Asking the chain what the proxy permits…"
        : "The kind of proxy that the selected account has does not permit this."}
    </p>
  )
}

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
          `${amount(step.amount) ?? "The salary"} was sent in this cycle. If it has not arrived ` +
          "on Asset Hub, check the payment: A failed one can then be claimed again, until the " +
          "next cycle starts. A check made while the payment is still under way fails, and " +
          "then costs a fee."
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
          It is paid to the member&apos;s account on Asset Hub.{" "}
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
      <p className={`mt-1 text-xs ${muted}`}>
        The switch calls <code>FellowshipCore.set_active</code> with <code>is_active</code> set to{" "}
        <code>{String(next)}</code>. It applies to salary that is not yet registered.
        {!asset && " The salary asset could not be read, so amounts are not shown."}
      </p>
      <NotPermitted permitted={props.permitted} action="setActive" />
      <TxStatus state={state} />
    </div>
  )
}

const wishName = (member: Member, wish: Wish) =>
  wish === "Retention"
    ? `retention at rank ${member.rank}`
    : `promotion to rank ${member.promotion?.toRank ?? member.rank + 1}`

/** The choice between asking for retention and asking for promotion. */
function WishChoice(props: { member: Member; wish: Wish; onChange: (wish: Wish) => void }) {
  const { member, wish } = props
  const wishes = wishesOf(member)
  if (wishes.length < 2) return <p className="text-sm">Ask for {wishName(member, wish)}.</p>
  return (
    <fieldset>
      <legend className="text-sm font-medium">Ask for</legend>
      <div className="mt-1 grid gap-2 @lg:grid-cols-2">
        {wishes.map((option) => (
          <label
            key={option}
            className={`flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm ${
              option === wish
                ? "border-sky-600 dark:border-sky-500"
                : "border-zinc-300 dark:border-zinc-700"
            }`}
          >
            <input
              type="radio"
              name="member-wish"
              className="mt-1"
              checked={option === wish}
              onChange={() => props.onChange(option)}
            />
            <span>
              <span className="font-medium">{option}</span>
              <span className={`block text-xs ${muted}`}>
                {option === "Retention"
                  ? `Keep rank ${member.rank}`
                  : `Rise to rank ${member.promotion!.toRank}`}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

const encoder = new TextEncoder()

const linkClass = "underline"

/** The evidence on record: a link to its pull request, its text, or the bytes it is. */
function EvidenceOnRecord({ member }: { member: Member }) {
  if (!member.evidence) return <p className={`mt-1 text-sm ${muted}`}>None on record.</p>
  const { wish, bytes } = member.evidence
  const text = evidenceText(bytes)
  const pr = text === null ? null : evaluationPr(text)
  return (
    <div className="mt-1 text-sm">
      <p className={muted}>
        On record, asking for {wish === "Retention" ? "retention" : "promotion"}:
      </p>
      {pr !== null ? (
        <p className="mt-1">
          <a className={linkClass} href={evaluationLink(pr)} target="_blank" rel="noreferrer">
            Pull request #{pr} of polkadot-fellows/Evaluations
          </a>
        </p>
      ) : text !== null ? (
        <p className="mt-1 max-h-40 overflow-y-auto rounded-md border border-zinc-200 p-2 break-words whitespace-pre-wrap dark:border-zinc-800">
          {text}
        </p>
      ) : (
        <p className="mt-1">
          {bytes.length} bytes that are not text, such as the hash of a document kept elsewhere:{" "}
          <code className="text-xs">{shortHex(toHex(bytes))}</code>
        </p>
      )}
    </div>
  )
}

/**
 * The evidence on record, and the form that puts forward new evidence for a wish: the link to a
 * pull request of the Evaluations repository that argues for it.
 */
function Evidence(props: {
  member: Member
  wish: Wish
  account: Account
  actor: FellowshipActor
  permitted: Set<MemberAction> | null
  onChanged: () => void
}) {
  const { member, wish } = props
  const [text, setText] = useState("")
  const { state, busy, submit } = useSubmit(() => {
    setText("")
    props.onChanged()
  })
  const pr = evaluationPr(text)
  // The evidence is the link in the form that the page shows, whatever form it was pasted in.
  const bytes = pr === null ? null : encoder.encode(evaluationLink(pr))
  const fits = bytes !== null && bytes.length <= member.evidenceLimit

  return (
    <div>
      <h3 className="text-sm font-medium">Evidence</h3>
      <EvidenceOnRecord member={member} />
      <p className="mt-2 text-sm">
        Argue for {wishName(member, wish)} in a pull request to{" "}
        <a className={linkClass} href={EVALUATIONS_REPO} target="_blank" rel="noreferrer">
          polkadot-fellows/Evaluations
        </a>
        , following its{" "}
        <a
          className={linkClass}
          href={`${EVALUATIONS_REPO}/blob/main/0000-argument-template.md`}
          target="_blank"
          rel="noreferrer"
        >
          template
        </a>
        . Then put forward the link to the pull request here.
      </p>
      <form
        className="mt-2 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (bytes && fits)
            submit(asMember(evidenceTx(wish, bytes), props.actor.proxy), props.account)
        }}
      >
        <label className="min-w-0 flex-1 text-sm">
          <span className="sr-only">Link to the pull request</span>
          <input
            type="text"
            inputMode="url"
            autoComplete="off"
            className={`${field} w-full`}
            placeholder={`${EVALUATIONS_REPO}/pull/…`}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <button
          type="submit"
          disabled={busy || !fits || !props.permitted?.has("evidence")}
          className={choice(true)}
        >
          {member.evidence ? "Replace evidence" : "Put forward evidence"}
        </button>
      </form>
      <p className={`mt-1 text-xs ${muted}`}>
        {pr !== null ? (
          <>
            The evidence is the text <code>{evaluationLink(pr)}</code>, with the wish for{" "}
            {wish === "Retention" ? "retention" : "promotion"}.{" "}
          </>
        ) : (
          text.trim() !== "" && (
            <span className="text-red-700 dark:text-red-400">
              This is not a link to a pull request of polkadot-fellows/Evaluations.{" "}
            </span>
          )
        )}
        {member.evidence
          ? `It replaces the evidence on record. ${
              props.actor.proxy ? "The selected account" : "The member"
            } pays a fee, since evidence is free only when none is on record.`
          : props.actor.proxy
            ? "The selected account pays the fee of the proxy."
            : "It is free, since no evidence is on record."}
      </p>
      <NotPermitted permitted={props.permitted} action="evidence" />
      <TxStatus state={state} />
    </div>
  )
}

const KIND_NAME: Record<MemberReferendum, string> = { retain: "Retention", promote: "Promotion" }

/** What an open referendum decides, by the rank that its own call names. */
const openName = (open: OpenOn, kind: MemberReferendum) =>
  kind === "retain" ? `retention at rank ${open.rank}` : `promotion to rank ${open.rank}`

/** What can be done about one referendum on the member: follow it, open it, or why neither. */
function ReferendumRow(props: {
  kind: MemberReferendum
  member: Member
  open: OpenOn | undefined
  account: Account
  actor: FellowshipActor
  onChanged: () => void
}) {
  const { kind, member, open, actor } = props
  const { rank, address } = member
  const target = referendumRank(kind, rank)
  const name = kind === "retain" ? `retention at rank ${target}` : `promotion to rank ${target}`
  const line = (text: ReactNode) => (
    <p className="text-sm">
      <span className="font-medium">{KIND_NAME[kind]}:</span> {text}
    </p>
  )
  if (open)
    return line(
      <>
        <a className={linkClass} href={`#${stageAnchor(open.stage)}`}>
          Fellowship referendum #{open.stage.index}
        </a>{" "}
        on the member&apos;s {openName(open, kind)} is open.
      </>,
    )
  if (!hasReferendum(kind, rank))
    return line(`The ${name} is not decided by a Fellowship referendum.`)
  if ((actor.status.rank ?? 0) < FELLOWSHIP_SUBMIT_RANK)
    return line(
      `A member of rank ${FELLOWSHIP_SUBMIT_RANK} or higher can open a referendum on the ${name}.`,
    )
  if (kind === "promote" && member.promotion && member.relayNow < member.promotion.at)
    return line(
      `A referendum on the ${name} can be opened from ` +
        `${formatDate(relayTime(member, member.promotion.at))}.`,
    )
  return (
    <div>
      {line(`Open a referendum on the ${name}.`)}
      <OpenReferendum
        flowKey={`member:${kind}:${address}:${target}`}
        title={`Fellowship referendum on the ${name} of a member`}
        body="fellowship"
        network="polkadot"
        label={`Open ${kind === "retain" ? "retention" : "promotion"} referendum`}
        account={props.account}
        status={actor.status}
        proxy={actor.proxy}
        trackId={referendumTrack(kind, rank)}
        // The member may not vote on it: Its track needs a rank two above the one decided.
        vote={false}
        makeTx={async () =>
          asMember(
            referendumTx(kind, rank, await referendumCall(kind, address, rank).getEncodedData()),
            actor.proxy,
          )
        }
        onDone={props.onChanged}
      />
    </div>
  )
}

/**
 * What the member asks for, its evidence, and the referendum that would grant it. A referendum of
 * the other kind is linked if it is open.
 */
function Wishes(props: {
  member: Member
  referenda: Partial<Record<MemberReferendum, OpenOn>>
  account: Account
  actor: FellowshipActor
  permitted: Set<MemberAction> | null
  onChanged: () => void
}) {
  const { member, referenda, ...shared } = props
  const [chosen, setWish] = useState<Wish>(() => firstWish(member))
  // A change of rank can take away the wish chosen before, such as retention after a demotion to
  // candidate.
  const wish = wishesOf(member).includes(chosen) ? chosen : firstWish(member)
  const kind: MemberReferendum = wish === "Retention" ? "retain" : "promote"
  const other: MemberReferendum = kind === "retain" ? "promote" : "retain"
  const row = { member, account: shared.account, actor: shared.actor, onChanged: shared.onChanged }
  return (
    <div className="space-y-4">
      <WishChoice member={member} wish={wish} onChange={setWish} />
      <Evidence member={member} wish={wish} {...shared} />
      <div className="space-y-3">
        <h3 className="text-sm font-medium">Referendum</h3>
        <ReferendumRow {...row} kind={kind} open={referenda[kind]} />
        {referenda[other] && <ReferendumRow {...row} kind={other} open={referenda[other]} />}
      </div>
    </div>
  )
}

/**
 * The standing of the Fellowship member that the selected account acts as: when its rank may be
 * demoted and when it may be promoted. Folded away below them, so that the panel stays small: the
 * choice between asking for retention and promotion, with the evidence and the referendum for
 * it, and the salary, with the step the member can take in the current cycle and its level.
 * Renders nothing when the account acts for no member.
 *
 * The panel is framed in amber when a demotion is a month away or less, and in red once it is
 * due. In a window that is too narrow for it to stand beside the referenda, it is above them and
 * folded to a line, unless it is framed so. A panel that the visitor folded follows the frame
 * again when the frame changes, or the member does, so that a demotion that comes near is seen.
 */
export function MemberBar(props: { snapshot: Snapshot | null; onChanged: () => void }) {
  const { snapshot, onChanged } = props
  const wallet = useWallet()
  const { actor } = useFellowship()
  const address = actor && actor.status.rank !== null ? actor.status.address : undefined
  const { member, asset, permitted, reload } = useMember(
    address,
    actor?.proxy?.proxyType ?? null,
    snapshot,
  )
  const account = wallet.selected
  const wide = useWide()
  if (!actor || !account || !member) return null

  const referenda = referendaOn(snapshot?.proposals ?? [], member.address, member.rank)
  const kinds = (["retain", "promote"] as const).filter((kind) => referenda[kind])
  const tone = panelTone(member, referenda)
  const frame =
    tone === "overdue"
      ? "border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/30"
      : tone === "soon"
        ? "border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30"
        : "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
  // The member is read again at once, since the snapshot that follows can take a while.
  const changed = () => {
    reload()
    onChanged()
  }
  const shared = { member, account, actor, permitted, onChanged: changed }
  const step = member.salary && salaryStep(member.salary, salaryOf(member), member.collectivesNow)
  const urgent = tone !== "calm" && member.rank > 0
  const open =
    kinds.length > 0 &&
    kinds.map((kind) => {
      const found = referenda[kind]!
      return (
        <span key={kind}>
          <a className={linkClass} href={`#${stageAnchor(found.stage)}`}>
            Fellowship referendum #{found.stage.index}
          </a>{" "}
          on the {openName(found, kind)} is open.{" "}
        </span>
      )
    })
  // Noted only when the selected account can claim it.
  const claimable = step?.type === "payout" && (permitted?.has("payout") ?? false)
  const claimAmount = step?.type === "payout" ? amountOf(step.amount, asset) : null

  // What the folded panel says of the deadline, which the meter gives in full.
  const deadline =
    member.demotion &&
    `${member.rank === 0 ? "Removal" : "Demotion"} is possible ${
      demotionTone(member) === "overdue"
        ? "now"
        : relativeTime(relayTime(member, member.demotion.at))
    }.`

  return (
    <Fold
      title="Fellowship membership"
      note={
        <>
          Rank {member.rank}
          {member.rank > 0 && member.tracked && (member.active ? ", active" : ", passive")}
          {actor.proxy && ", by proxy"}.
        </>
      }
      summary={
        (deadline || claimable) && (
          <>
            {deadline}
            {claimable && (
              <span className="text-emerald-700 dark:text-emerald-400">
                {" "}
                {claimAmount ?? "Salary"} to claim.
              </span>
            )}
          </>
        )
      }
      open={wide || tone !== "calm"}
      about={`${member.address}-${tone}`}
      className={`@container mb-4 rounded-xl border p-4 shadow-sm ${frame}`}
    >
      {actor.proxy && (
        <p className="mb-3 text-sm">
          The membership of <AccountName address={member.address} network="polkadot" />, by proxy.
        </p>
      )}

      {!member.tracked ? (
        <p className={`text-sm ${muted}`}>
          The Fellowship&apos;s core pallet does not track this member, so it has no deadlines,
          evidence, or salary.
        </p>
      ) : (
        <>
          <div className="grid gap-4 @lg:grid-cols-2">
            <DemotionMeter member={member} />
            <PromotionMeter member={member} />
          </div>

          {urgent ? (
            <p
              role={tone === "overdue" ? "alert" : undefined}
              className={`mt-3 text-sm font-medium ${
                tone === "overdue"
                  ? "text-red-800 dark:text-red-300"
                  : "text-amber-900 dark:text-amber-200"
              }`}
            >
              {tone === "overdue"
                ? `Anyone can demote rank ${member.rank} now.`
                : `Rank ${member.rank} can be demoted ` +
                  `${relativeTime(relayTime(member, member.demotion!.at))}.`}{" "}
              {open || "To keep it, put forward evidence and ask for a retention referendum."}
            </p>
          ) : (
            open && <p className="mt-3 text-sm">{open}</p>
          )}

          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Evidence, referendum, and salary
              {claimable && (
                <span className="font-normal text-emerald-700 dark:text-emerald-400">
                  {" "}
                  — {claimAmount ?? "Salary"} to claim
                </span>
              )}
            </summary>
            <div className="mt-3 space-y-3">
              <h3 className="text-sm font-semibold">Retention and promotion</h3>
              <Wishes key={member.address} {...shared} referenda={referenda} />
            </div>
            {((member.salary && step) || member.rank > 0) && (
              <div className="mt-4 space-y-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <h3 className="text-sm font-semibold">Salary</h3>
                {member.salary && step && <SalaryLine {...shared} asset={asset} step={step} />}
                {member.rank > 0 && <ActiveChoice {...shared} asset={asset} />}
              </div>
            )}
          </details>
        </>
      )}
    </Fold>
  )
}
