import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"
import { type FellowshipActor, useFellowship } from "../actor"
import { CHAINS, type ChainId, type Network, NETWORK_IDS, NETWORKS } from "../chains"
import type { Proposal, Snapshot, Stage } from "../gov/load"
import {
  type BuiltUpgrade,
  buildUpgrade,
  ENACT_AFTER,
  type ChainPlan,
  FELLOWSHIP_SUBMIT_RANK,
  fellowshipSubmitAllTx,
  fellowshipSubmitTx,
  fetchAssetViaProxy,
  fetchRelease,
  parseTag,
  planLocal,
  planRelease,
  publicSubmitTx,
  type UpgradeSource,
} from "../gov/release"
import {
  HASHES_REQUEST,
  type LocalRuntime,
  parseRuntimeHashes,
  readRuntimeFiles,
} from "../gov/local"
import type { AccountStatus } from "../gov/votes"
import { useWallet } from "../wallet"
import { CallTree } from "./CallTree"
import { formatBalance, formatList } from "./format"
import { Short } from "./Short"
import { loadOpengov } from "./opengov"
import { flowActive, flowSubmitted, useFlow } from "./flows"
import { FlowStatus } from "./FlowStatus"
import { Fold } from "./Fold"
import { OpenReferendum } from "./OpenReferendum"
import { choice, type Submittable } from "./tx"
import {
  planNote,
  preselectFor,
  selectable,
  shareQuery,
  sharedFrom,
  upgradable,
  upgradeName,
} from "./wizard"
import { errorMessage } from "../util"

const field =
  "rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"

/** The runtimes to choose from, and where they come from. */
type Loaded = {
  source: UpgradeSource
  plans: ChainPlan[]
  /** Whether they were given by the link that opened the page, not by the visitor. */
  fromLink: boolean
  /** For hashes that the visitor gave, the text that they were read from. */
  text?: string
}

/**
 * The hashes of the calls whose Fellowship referendum was submitted from this page, and the way to
 * add to them. Several steps can open the same referendum, and the list of proposals only shows it
 * after finality, so the steps tell each other.
 */
const SentContext = createContext<{
  sent: ReadonlySet<string>
  markSent: (hashes: string[]) => void
}>({ sent: new Set(), markSent: () => {} })

/** One of the two transactions, with its submit button and what stands in the way of it. */
function SubmitStep(props: {
  title: string
  detail: string
  /** Names what the step opens, the same in every control that can open it. See `Flow.key`. */
  flowKey: string
  /** What the step opens, in words, for when its progress is shown away from the step. */
  flowTitle: string
  /** Whose referenda it opens. */
  body: Stage["body"]
  /** The network whose chain hosts them. */
  network: Network
  /** How many referenda it opens. One if left out. */
  count?: number
  /** What the submission reserves from the account, besides fees. */
  reserves?: bigint
  /** Why it should not be submitted, if anything. */
  blocked: string | null
  /** For a Fellowship step, the hashes of the calls that its referenda whitelist. */
  whitelists?: string[]
  status: AccountStatus | undefined
  /** For a Fellowship step, the member that it is submitted for by proxy, if any. */
  proxy?: FellowshipActor["proxy"]
  makeTx: () => Promise<Submittable>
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
  const hashes = (props.whitelists ?? []).join(",")
  useEffect(() => {
    if (submitted && hashes !== "") markSent(hashes.split(","))
  }, [submitted, hashes, markSent])
  return (
    <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h4 className="font-medium">{props.title}</h4>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{props.detail}</p>
      {active && flow ? (
        <FlowStatus flow={flow} />
      ) : props.blocked ? (
        <p className="mt-3 text-sm text-amber-700 dark:text-amber-400">{props.blocked}</p>
      ) : !account ? (
        <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">Connect a wallet to submit.</p>
      ) : (
        <OpenReferendum
          flowKey={props.flowKey}
          title={props.flowTitle}
          body={props.body}
          network={props.network}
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

/** Address of this page that reopens the wizard on the same upgrade. */
function shareLink(built: BuiltUpgrade): string {
  const url = new URL(window.location.href)
  url.search = shareQuery(built)
  return url.toString()
}

/** The proposal that already carries a built upgrade's call, matched by the whitelisted hash. */
const existingFor = (built: BuiltUpgrade, proposals: Proposal[]) =>
  proposals.find((p) => p.network === built.network && p.whitelist?.hash === built.proposal.hash)

/**
 * Why whoever acts in the Fellowship for the selected account should not open the Fellowship
 * referendum, if anything.
 */
function fellowshipBlock(
  existing: Proposal | undefined,
  actor: FellowshipActor | null,
  snapshot: Snapshot,
  /** Whether it was submitted from this page already, by this step or another. */
  sent: boolean,
): string | null {
  if (existing?.fellowship)
    return `Already open as Fellowship referendum #${existing.fellowship.index}.`
  if (sent) return "Submitted from this page. It appears in the list below once it is finalized."
  if (existing?.whitelist?.whitelisted) return "The Fellowship has already whitelisted this call."
  if (existing?.whitelist?.whitelisted === null)
    return "Whether the Fellowship has whitelisted this call could not be read. Try again shortly."
  if (snapshot.fellowshipUncertain)
    return (
      "Cannot tell whether a Fellowship referendum for this call is already open, because an " +
      "open Fellowship referendum could not be read in full. Try again shortly."
    )
  const status = actor?.status
  if (status && (status.rank ?? -1) < FELLOWSHIP_SUBMIT_RANK)
    return (
      `Needs a Fellowship member of rank ${FELLOWSHIP_SUBMIT_RANK} or higher. ` +
      (status.rank === null
        ? "The selected account is not a member."
        : actor.proxy
          ? `The member that the selected account acts for has rank ${status.rank}.`
          : `The selected account has rank ${status.rank}.`)
    )
  return null
}

/**
 * Offered when upgrades for more than one network are built and none of their Fellowship
 * referenda is open yet: One signature opens them all.
 */
function AllFellowship(props: {
  builts: BuiltUpgrade[]
  snapshot: Snapshot
  statuses: AccountStatus[]
  onSubmitted: () => void
}) {
  const { actor } = useFellowship()
  const proxy = actor?.proxy ?? null
  const { sent } = useContext(SentContext)
  const flowKey = `fellowship:${props.builts.map((b) => b.proposal.hash).join("+")}`
  const active = flowActive(useFlow(flowKey))
  const blocks = props.builts.map((b) =>
    fellowshipBlock(
      existingFor(b, props.snapshot.proposals),
      actor,
      props.snapshot,
      sent.has(b.proposal.hash),
    ),
  )
  // If any of them is open already, the remaining one is submitted from its own section. A
  // submission from this step that is under way stays in view, though its referenda are open.
  if (
    props.builts.length < 2 ||
    (!active &&
      props.builts.some((b) => {
        const existing = existingFor(b, props.snapshot.proposals)
        return existing?.fellowship || existing?.whitelist?.whitelisted
      }))
  )
    return null
  const names = props.builts.map((b) => NETWORKS[b.network].name)
  const versions = props.builts.map((b) => `${NETWORKS[b.network].name} to ${upgradeName(b)}`)
  return (
    <SubmitStep
      title={`Fellowship referenda for ${formatList(names)}`}
      detail={
        `On Collectives, in one transaction, for the upgrades of ${formatList(versions)}. It ` +
        "does the same as the Fellowship step of each network above, so use one or the other."
      }
      flowKey={flowKey}
      flowTitle={`Fellowship referenda for the upgrades of ${formatList(versions)}`}
      body="fellowship"
      network="polkadot"
      count={props.builts.length}
      status={actor?.status}
      proxy={proxy}
      blocked={blocks.find((b) => b !== null) ?? null}
      whitelists={props.builts.map((b) => b.proposal.hash)}
      makeTx={() => fellowshipSubmitAllTx(props.builts, proxy)}
      onSubmitted={props.onSubmitted}
    />
  )
}

function Result(props: {
  built: BuiltUpgrade
  snapshot: Snapshot
  statuses: AccountStatus[]
  onSubmitted: () => void
}) {
  const { built } = props
  const { network } = built
  const { assetHub } = NETWORKS[network]
  const hub = `${network === "kusama" ? "Kusama " : ""}Asset Hub`
  const wallet = useWallet()
  const [copied, setCopied] = useState(false)
  const status = props.statuses.find((s) => s.address === wallet.selected?.address)
  // The same upgrade may already be on its way: Referenda are matched by the whitelisted hash.
  const existing = existingFor(built, props.snapshot.proposals)
  const names = built.runtimes.map((r) => CHAINS[r.chain].name)
  const upgradeOf = `the upgrade of ${NETWORKS[network].name} to ${upgradeName(built)}`
  const runtimesWere = names.length === 1 ? "runtime was" : "runtimes were"

  const { sent } = useContext(SentContext)
  const { actor } = useFellowship()
  const proxy = actor?.proxy ?? null
  const fellowshipBlocked = fellowshipBlock(
    existing,
    actor,
    props.snapshot,
    sent.has(built.proposal.hash),
  )
  const unread =
    props.snapshot.pending.includes(network) || props.snapshot.unreachable.includes(network)
  const publicBlocked = existing?.open
    ? `Already open as public referendum #${existing.open.index}.`
    : unread
      ? `Cannot tell whether this referendum is already open, because the referenda of ${
          NETWORKS[network].name
        } are not read yet. Try again shortly.`
      : status?.unread.includes(network)
        ? `Unable to read the balance of the selected account on ${hub}. Try again shortly.`
        : status && status.free[assetHub] < built.submissionDeposit
          ? `Needs ${formatBalance(built.submissionDeposit, network)} free on ${hub} for the ` +
            "submission deposit, and a little more for the preimage. The selected account has " +
            `${formatBalance(status.free[assetHub], network)}.`
          : null

  return (
    <div className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
      <h4 className="font-semibold">
        Runtime upgrade of {names.length === 1 ? names[0] : `${names.length} chains`} to{" "}
        {upgradeName(built)}
      </h4>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        {`Authorizes ${names.length === 1 ? "a new runtime" : "new runtimes"} on ` +
          `${formatList(names)}. `}
        {built.source === "release"
          ? `The ${runtimesWere} downloaded and hashed in this browser, and the calls below were ` +
            "checked against the live chains."
          : built.source === "files"
            ? `The ${runtimesWere} read from local files and hashed in this browser, and the ` +
              "calls below were checked against the live chains."
            : "The calls below were checked against the live chains. The runtimes are given by " +
              "their hashes alone, so nothing here shows what they are."}
      </p>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <SubmitStep
          title="Fellowship referendum"
          detail={
            network === "kusama"
              ? "On Collectives, for the Polkadot Fellowship to whitelist the upgrade on Kusama " +
                "over the bridge."
              : "On Collectives, for the Fellowship to whitelist the upgrade."
          }
          flowKey={`fellowship:${built.proposal.hash}`}
          flowTitle={`Fellowship referendum for ${upgradeOf}`}
          body="fellowship"
          network="polkadot"
          status={actor?.status}
          proxy={proxy}
          blocked={fellowshipBlocked}
          whitelists={[built.proposal.hash]}
          makeTx={() => fellowshipSubmitTx(built, proxy)}
          onSubmitted={props.onSubmitted}
        />
        <SubmitStep
          title="Public referendum"
          detail={
            `On ${hub}, on the Whitelisted Caller track. ` +
            "Notes the preimage if it is not on chain yet."
          }
          flowKey={`open:${network}:${built.proposal.hash}`}
          flowTitle={`Public referendum for ${upgradeOf}`}
          body="open"
          network={network}
          reserves={built.submissionDeposit}
          status={status}
          blocked={publicBlocked}
          makeTx={() => publicSubmitTx(built)}
          onSubmitted={props.onSubmitted}
        />
      </div>
      <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
        The two referenda are independent: Different accounts can submit them, in either order.
        {built.tag === null
          ? " Whoever builds from the same hashes gets the same call, so you can submit one and " +
            "send this link, which carries the hashes, to someone who can submit the other. "
          : " Whoever builds the same release and chains gets the same call, so you can submit " +
            "one and send this link to someone who can submit the other. "}
        <button
          type="button"
          className="font-medium underline"
          onClick={() =>
            navigator.clipboard
              .writeText(shareLink(built))
              .then(() => setCopied(true))
              .catch(() => setCopied(false))
          }
        >
          Copy link
        </button>
        <span role="status">{copied && " Link copied."}</span>
      </p>
      <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
        Once submitted, each referendum appears in the list below, where its decision deposit can be
        placed. The call is dispatched {ENACT_AFTER} blocks after the public referendum is approved,
        and each chain's upgrade then waits to be applied.
      </p>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium text-zinc-700 dark:text-zinc-300">
          What it does
        </summary>
        <div className="mt-2 overflow-x-auto">
          <CallTree call={built.tree} />
        </div>
        <dl className="mt-2 space-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          {built.runtimes.map((r) => (
            <div key={r.chain}>
              <dt className="inline">{CHAINS[r.chain].name} code hash </dt>
              <dd className="inline">
                <Short value={r.codeHash} />
              </dd>
            </div>
          ))}
          <div>
            <dt className="inline">Whitelisted call hash </dt>
            <dd className="inline">
              <Short value={built.proposal.hash} />
            </dd>
          </div>
        </dl>
      </details>
    </div>
  )
}

/** The chains of one network in an upgrade: which to upgrade, and the referenda once built. */
function NetworkUpgrade(props: {
  network: Network
  loaded: Loaded
  /** Chains to select at first, from a shared link. The default is every chain that is behind. */
  preselect: ChainId[] | null
  /** Told whenever the built upgrade changes, with null when it is discarded. */
  onBuilt: (built: BuiltUpgrade | null) => void
  snapshot: Snapshot
  statuses: AccountStatus[]
  onSubmitted: () => void
}) {
  const { network, loaded } = props
  const plans = loaded.plans.filter((p) => CHAINS[p.chain].network === network)
  const [selected, setSelected] = useState<Set<ChainId>>(
    () =>
      new Set(
        plans
          .filter((p) => (props.preselect ? props.preselect.includes(p.chain) : upgradable(p)))
          .filter(selectable)
          .map((p) => p.chain),
      ),
  )
  const [built, setBuiltHere] = useState<BuiltUpgrade | null>(null)
  const { onBuilt } = props
  const setBuilt = (next: BuiltUpgrade | null) => {
    setBuiltHere(next)
    onBuilt(next)
  }
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // A build that finishes after the runtimes were changed belongs to a section that is gone, and
  // must not be reported as built.
  // The flag is set again on every mount: In development, React mounts a component twice.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const build = async () => {
    setBuilt(null)
    setError(null)
    const release = loaded.source.kind === "release"
    setBusy(release ? "Downloading runtimes…" : "Building referenda…")
    try {
      const result = await buildUpgrade(
        await loadOpengov(),
        loaded.source,
        network,
        plans.filter((p) => selected.has(p.chain)),
        fetchAssetViaProxy,
        (done, total) =>
          release && setBusy(`Downloading and hashing runtimes: ${done} of ${total}…`),
      )
      if (!mounted.current) return
      setBuilt(result)
    } catch (e) {
      setError(errorMessage(e))
    }
    setBusy(null)
  }

  const toggle = (chain: ChainId) => {
    const next = new Set(selected)
    if (!next.delete(chain)) next.add(chain)
    setSelected(next)
    setBuilt(null)
  }

  return (
    <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h3 className="font-semibold">{NETWORKS[network].name}</h3>
      <ul className="mt-2 space-y-1">
        {plans.map((plan) => (
          <li key={plan.chain}>
            <label className="flex items-baseline gap-2 text-sm">
              <input
                type="checkbox"
                checked={selected.has(plan.chain)}
                disabled={!selectable(plan) || busy !== null}
                onChange={() => toggle(plan.chain)}
              />
              <span className="w-28 font-medium">{CHAINS[plan.chain].name}</span>
              <span className="tabular-nums text-zinc-500 dark:text-zinc-400">
                {planNote(plan, loaded.source.kind)}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <button
        type="button"
        disabled={selected.size === 0 || busy !== null}
        className={`mt-3 ${choice(true)}`}
        onClick={() => void build()}
      >
        Build referenda for {selected.size === 1 ? "1 chain" : `${selected.size} chains`}
      </button>
      {busy && (
        <p role="status" className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
          {busy}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      {built && (
        <Result
          built={built}
          snapshot={props.snapshot}
          statuses={props.statuses}
          onSubmitted={props.onSubmitted}
        />
      )}
    </section>
  )
}

async function readRelease(tag: string, fromLink = false): Promise<Loaded> {
  const [opengov, release] = await Promise.all([loadOpengov(), fetchRelease(tag)])
  return {
    source: { kind: "release", release },
    plans: await planRelease(opengov, release),
    fromLink,
  }
}

async function readLocal(
  kind: "files" | "hashes",
  reading: Promise<LocalRuntime[]>,
  fromLink = false,
): Promise<Loaded> {
  return { source: { kind }, plans: await planLocal(await reading), fromLink }
}

/** Each loading of runtimes counts up, so that the sections built for earlier ones start afresh. */
let loads = 0

/**
 * Where the runtimes come from, above the chains to choose: the release, or a note on the local
 * runtimes and how far they can be trusted.
 */
function SourceNote(props: { loaded: Loaded }) {
  const { source, fromLink } = props.loaded
  const choose = (
    <span className="text-zinc-500 dark:text-zinc-400">
      {" "}
      · each network is upgraded by its own referenda; choose the chains
    </span>
  )
  if (source.kind === "release")
    return (
      <p className="text-sm">
        <a
          className="font-medium underline"
          href={source.release.url}
          target="_blank"
          rel="noreferrer"
        >
          Release {source.release.tag}
        </a>
        {choose}
      </p>
    )
  if (source.kind === "files")
    return (
      <p className="text-sm">
        <span className="font-medium">Local runtime files</span>
        {choose}
        <span className="mt-1 block text-zinc-600 dark:text-zinc-400">
          The files were read in this browser and not sent anywhere. The chain and version of each
          were read from the runtime itself, and the chain checks both when the runtime is applied.
        </span>
      </p>
    )
  return (
    <p className="text-sm">
      <span className="font-medium">Runtime hashes</span>
      {choose}
      <span className="mt-1 block text-amber-800 dark:text-amber-300">
        {fromLink ? "These hashes come from the link that opened this page. " : ""}
        Nothing here can tell what runtimes they belong to. Compare them with the hashes of the
        build before you submit. The full hashes are under “What it does” once the referenda are
        built. Choosing the runtime files instead checks them, and builds the same call.
      </span>
    </p>
  )
}

/**
 * Runtimes that are in no release, such as a local build of a fix that should not be public yet:
 * files, or their hashes.
 */
function LocalRuntimes(props: {
  busy: boolean
  onFiles: (files: File[]) => void
  /** The hashes as the visitor types them. */
  text: string
  onText: (text: string) => void
  onHashes: () => void
}) {
  const { text } = props
  const [copied, setCopied] = useState(false)
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-zinc-200 p-4 text-sm dark:border-zinc-800">
      <div>
        <label className="block font-medium" htmlFor="local-runtime-files">
          Runtime files
        </label>
        <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
          The <code>.compact.compressed.wasm</code> files of the build. They are read and hashed in
          this browser and not sent anywhere, and the chain of each is read from the runtime.
        </p>
        <input
          id="local-runtime-files"
          type="file"
          multiple
          accept=".wasm"
          disabled={props.busy}
          className="mt-2 block text-sm text-zinc-600 file:mr-3 file:rounded-md file:border file:border-zinc-300 file:bg-transparent file:px-3 file:py-1 file:text-sm file:font-medium file:text-zinc-900 hover:file:bg-zinc-100 dark:text-zinc-400 dark:file:border-zinc-700 dark:file:text-zinc-100 dark:hover:file:bg-zinc-800"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            // Choosing the same files again is a new choice.
            e.target.value = ""
            if (files.length > 0) props.onFiles(files)
          }}
        />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!props.busy && text.trim() !== "") props.onHashes()
        }}
      >
        <label className="block font-medium" htmlFor="local-runtime-hashes">
          Or runtime hashes
        </label>
        <p className="mt-0.5 text-zinc-600 dark:text-zinc-400">
          One runtime to a line: its name as in releases, such as <code>asset-hub-polkadot</code>,
          or its file name in a release or a local build, and its Blake2-256 hash.{" "}
          <code>b2sum -l 256 *.compact.compressed.wasm</code> gives them in this form, and a table
          of names and hashes will do too.
        </p>
        <details className="mt-2">
          <summary className="cursor-pointer text-zinc-700 dark:text-zinc-300">
            Instructions for another tool
          </summary>
          <p className="mt-1 text-zinc-600 dark:text-zinc-400">
            Give these to the tool that builds the runtimes, such as an assistant, for it to write
            the hashes in this form.{" "}
            <button
              type="button"
              className="font-medium underline"
              onClick={() =>
                navigator.clipboard
                  .writeText(HASHES_REQUEST)
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false))
              }
            >
              Copy instructions
            </button>
            <span role="status">{copied && " Instructions copied."}</span>
          </p>
          <pre className="mt-2 overflow-x-auto rounded-md bg-zinc-100 p-3 text-xs whitespace-pre-wrap dark:bg-zinc-800">
            {HASHES_REQUEST}
          </pre>
        </details>
        <textarea
          id="local-runtime-hashes"
          className={`${field} mt-2 w-full font-mono`}
          rows={4}
          spellCheck={false}
          placeholder="asset-hub-polkadot 0x…"
          value={text}
          onChange={(e) => props.onText(e.target.value)}
        />
        <button
          type="submit"
          disabled={props.busy || text.trim() === ""}
          className={`mt-2 ${choice(true)}`}
        >
          Use hashes
        </button>
      </form>
    </div>
  )
}

/**
 * From a Fellowship runtimes release, or from local runtimes, to the referenda that enact it, for
 * each network. A link made by the wizard reopens it on the same upgrade. Without such a link the
 * wizard is folded to a line, so that the referenda are near the top of the page.
 */
export function ReleaseWizard(props: {
  snapshot: Snapshot
  statuses: AccountStatus[]
  onSubmitted: () => void
}) {
  const [shared] = useState(() => sharedFrom(window.location.search))
  const [input, setInput] = useState(shared?.kind === "release" ? shared.tag : "")
  const [local, setLocal] = useState(false)
  const [text, setText] = useState("")
  const [loaded, setLoaded] = useState<(Loaded & { id: number }) | null>(null)
  const [builts, setBuilts] = useState<Partial<Record<Network, BuiltUpgrade>>>({})
  // A shared link loads its runtimes right away.
  const [busy, setBusy] = useState(shared !== null)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set())
  // Adding hashes that are all there already changes nothing, so that telling twice is harmless.
  const markSent = useCallback(
    (hashes: string[]) =>
      setSent((all) => (hashes.every((h) => all.has(h)) ? all : new Set([...all, ...hashes]))),
    [],
  )

  const show = (reading: Promise<Loaded>) =>
    reading
      .then((next) => {
        setLoaded({ ...next, id: ++loads })
        if (next.source.kind === "release") setInput(next.source.release.tag)
      })
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setBusy(false))

  const load = (reading: () => Promise<Loaded>) => {
    setBusy(true)
    setError(null)
    setLoaded(null)
    setBuilts({})
    void show(reading())
  }

  useEffect(() => {
    if (shared?.kind === "release") void show(readRelease(shared.tag, true))
    if (shared?.kind === "hashes")
      void show(readLocal("hashes", (async () => parseRuntimeHashes(shared.text))(), true))
  }, [shared])

  const tag = parseTag(input)

  // Hashes that were changed after they were read must be read again before anything is built
  // from them, so that what is built is what the text area shows.
  const changed = loaded?.text !== undefined && loaded.text !== text

  return (
    <Fold
      title="Propose a runtime upgrade"
      open={shared !== null}
      className="mb-4 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
    >
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Give a release of the Fellowship runtimes, and the referenda to enact it on Polkadot and on
        Kusama are built for you. Runtimes that are in no release, such as a fix that should not be
        public yet, can be given as local files or hashes.
      </p>
      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (tag && !busy) load(() => readRelease(tag))
        }}
      >
        <label className="min-w-0 flex-1">
          <span className="sr-only">Release URL or tag</span>
          <input
            className={`${field} w-full`}
            placeholder="Release URL or tag, e.g., v2.6.0"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
        <button type="submit" disabled={!tag || busy} className={choice(true)}>
          Load release
        </button>
        <button
          type="button"
          disabled={busy}
          className={choice(false)}
          onClick={() => load(() => readRelease("latest"))}
        >
          Use latest
        </button>
        <button
          type="button"
          aria-expanded={local}
          className={choice(local)}
          onClick={() => setLocal(!local)}
        >
          Use local runtimes
        </button>
      </form>
      {input !== "" && !tag && (
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Enter a tag such as v2.6.0, or the URL of the release.
        </p>
      )}
      {local && (
        <LocalRuntimes
          busy={busy}
          onFiles={(files) =>
            load(async () => readLocal("files", readRuntimeFiles(await loadOpengov(), files)))
          }
          text={text}
          onText={(next) => {
            setText(next)
            // Builds from the hashes that were read go with the sections that the edit hides, so
            // that nothing built from them can be submitted from the steps that stay.
            if (loaded?.text !== undefined) setBuilts({})
          }}
          onHashes={() =>
            load(async () => ({
              ...(await readLocal("hashes", (async () => parseRuntimeHashes(text))())),
              text,
            }))
          }
        />
      )}
      {busy && (
        <p role="status" className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
          Reading the runtimes and the live runtime versions…
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm whitespace-pre-line text-red-700 dark:text-red-400">
          {error}
        </p>
      )}

      {loaded && changed && (
        <p className="mt-3 text-sm text-amber-800 dark:text-amber-300">
          The hashes were changed. Use them again to build from them.
        </p>
      )}
      {loaded && !changed && (
        <SentContext.Provider value={{ sent, markSent }}>
          <div className="mt-4">
            <SourceNote loaded={loaded} />
            <div className="mt-3 space-y-3">
              {NETWORK_IDS.filter(
                // Local runtimes need not cover both networks.
                (network) =>
                  loaded.source.kind === "release" ||
                  loaded.plans.some((p) => p.offer && CHAINS[p.chain].network === network),
              ).map((network) => (
                <NetworkUpgrade
                  key={`${loaded.id}-${network}`}
                  network={network}
                  loaded={loaded}
                  preselect={preselectFor(shared, loaded.fromLink, network)}
                  onBuilt={(built) =>
                    setBuilts((all) => ({ ...all, [network]: built ?? undefined }))
                  }
                  snapshot={props.snapshot}
                  statuses={props.statuses}
                  onSubmitted={props.onSubmitted}
                />
              ))}
              <AllFellowship
                builts={NETWORK_IDS.flatMap((n) => builts[n] ?? [])}
                snapshot={props.snapshot}
                statuses={props.statuses}
                onSubmitted={props.onSubmitted}
              />
            </div>
          </div>
        </SentContext.Provider>
      )}
    </Fold>
  )
}
