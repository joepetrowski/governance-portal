import { toHex } from "polkadot-api/utils"
import { useContext, useEffect, useRef, useState } from "react"
import { useFellowship } from "../actor"
import { type Network, NETWORK_IDS, NETWORKS, RELAY_BLOCK_MS } from "../chains"
import { chainLabel } from "../gov/decode"
import { type Enabled, groupOf, trackRead } from "../gov/groups"
import { makeProposal, type Snapshot } from "../gov/load"
import {
  type BuiltProposal,
  buildProposal,
  existingProposal,
  parseCallHex,
  recheckProposal,
} from "../gov/propose"
import { fellowshipSubmitTx, publicSubmitTx } from "../gov/release"
import { hasTrack, type PublicTrack, publicTracks } from "../gov/tracks"
import type { AccountStatus } from "../gov/votes"
import { errorMessage } from "../util"
import { useWallet } from "../wallet"
import { callShareQuery, LINK_MAX_BYTES, sharedCallFrom } from "./callLink"
import { CallTree } from "./CallTree"
import { Fold } from "./Fold"
import { duration, formatList } from "./format"
import { loadOpengov } from "./opengov"
import { Prose } from "./Prose"
import { Short } from "./Short"
import {
  DEFERRED_NOTE,
  fellowshipBlock,
  openAnchors,
  fellowshipFlowKey,
  publicBlock,
  publicFlowKey,
  SentContext,
  whitelistKey,
} from "./submit"
import { SubmitStep } from "./SubmitStep"
import { choice } from "./tx"

const field =
  "rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"

/** What a referendum on a track does with its call, in a sentence. */
const trackNote = (track: PublicTrack): string =>
  track.whitelisted
    ? `The call is dispatched with the ${track.dispatchedAs} origin, once the Fellowship has ` +
      "whitelisted it. The Fellowship referendum that whitelists it is built as well."
    : `The call is dispatched with the ${track.dispatchedAs} origin.`

/** A call that was built into referenda: what it does, and the steps that submit them. */
function Built(props: {
  built: BuiltProposal
  /** Whether the call is the one that the link which opened the page gave. */
  fromLink: boolean
  enabled: Enabled
  snapshot: Snapshot
  statuses: AccountStatus[]
  onSubmitted: () => void
}) {
  const { built } = props
  const { network, track } = built
  const { hash } = built.proposal
  const hub = chainLabel({ id: NETWORKS[network].assetHub })
  const wallet = useWallet()
  const [copied, setCopied] = useState(false)
  const status = props.statuses.find((s) => s.address === wallet.selected?.address)
  const { sent } = useContext(SentContext)
  const { actor } = useFellowship()
  const proxy = actor?.proxy ?? null

  // The title and what could not be decoded are those that the card of the referendum will show.
  const { title, undecoded } = makeProposal({ network, call: built.tree })
  const existing = existingProposal(built, props.snapshot.proposals)
  const whitelisted = whitelistKey(network, hash)
  // A page can stay open across a runtime upgrade, so what is shown is checked against the
  // runtimes once more when a transaction is made from it.
  const rechecked = async () => recheckProposal(await loadOpengov(), built)
  const query = callShareQuery(built)
  const on = `on the ${track.label} track of ${NETWORKS[network].name}`
  // The group whose switch is off, if the referenda on the track are read only because a
  // referendum was built on it. That lasts for the visit.
  const off = trackRead(track.id, props.enabled) ? undefined : groupOf("open", track.id)

  return (
    <div className="mt-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
      <h3 className="font-semibold">
        <Prose>{title}</Prose>
      </h3>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        {`A referendum ${on} would dispatch the call below with the ${track.dispatchedAs} origin` +
          (track.whitelisted ? ", once the Fellowship has whitelisted it. " : ". ")}
        The call was decoded with the live runtimes, and the{" "}
        {track.whitelisted ? "referenda were" : "referendum was"} checked against them. Nothing here
        tells whether the call does what you intend, or whether it accepts that origin.
      </p>
      {props.fromLink && (
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          This call comes from the link that opened this page. Read what it does before you submit
          it.
        </p>
      )}
      {undecoded.length > 0 && (
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          Part of the call could not be decoded, on {formatList(undecoded)}. What that part does is
          not shown.
        </p>
      )}
      <div className="mt-3 overflow-x-auto">
        <CallTree call={built.tree} />
      </div>
      <dl className="mt-2 space-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
        <div>
          <dt className="inline">Call hash </dt>
          <dd className="inline">
            <Short value={hash} />
          </dd>
        </div>
        <div>
          <dt className="inline">Call length </dt>
          <dd className="inline">
            {((built.proposal.encoded.length - 2) / 2).toLocaleString("en-US")} bytes
          </dd>
        </div>
      </dl>
      <div className={`mt-3 grid gap-3 ${track.whitelisted ? "md:grid-cols-2" : ""}`}>
        {track.whitelisted && (
          <SubmitStep
            title="Fellowship referendum"
            detail={
              network === "kusama"
                ? "On Collectives, for the Polkadot Fellowship to whitelist the call on Kusama " +
                  "over the bridge."
                : "On Collectives, for the Fellowship to whitelist the call."
            }
            // The release wizard and the card of a public referendum open the same referendum
            // under the same key, so that it is not opened twice.
            flowKey={fellowshipFlowKey(whitelisted)}
            flowTitle={`Fellowship referendum to whitelist a call ${on}: ${title}`}
            body="fellowship"
            network="polkadot"
            status={actor?.status}
            proxy={proxy}
            blocked={fellowshipBlock(existing, actor, props.snapshot, sent.has(whitelisted))}
            openAs={openAnchors(existing, track).fellowship}
            whitelists={[whitelisted]}
            makeTx={() => rechecked().then(() => fellowshipSubmitTx(built, proxy))}
            onSubmitted={props.onSubmitted}
          />
        )}
        <SubmitStep
          title="Public referendum"
          detail={
            `On ${hub}, on the ${track.label} track. ` +
            "Notes the preimage if it is not on chain yet."
          }
          // The release wizard opens its public referendum under the key of this track too.
          flowKey={publicFlowKey(network, track, hash)}
          flowTitle={`Public referendum ${on}: ${title}`}
          body="open"
          network={network}
          trackId={track.id}
          reserves={built.submissionDeposit}
          status={status}
          blocked={publicBlock(
            network,
            track,
            existing,
            props.snapshot,
            status,
            built.submissionDeposit,
          )}
          openAs={openAnchors(existing, track).open}
          makeTx={() => rechecked().then(() => publicSubmitTx(built))}
          onSubmitted={props.onSubmitted}
        />
      </div>
      <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
        {track.whitelisted
          ? "The two referenda are independent: Different accounts can submit them, in either " +
            "order. Once submitted, each appears in the list below, where its decision deposit " +
            "can be placed. "
          : "Once submitted, the referendum appears in the list below, where its decision " +
            "deposit can be placed. "}
        {off && `On a later visit it is listed only while ${off.label} is switched on. `}
        The call is dispatched {built.enactsAfter.toLocaleString("en-US")} blocks (
        {duration(built.enactsAfter, RELAY_BLOCK_MS)}) after the public referendum is approved.
        {track.whitelisted && ` ${DEFERRED_NOTE}`}
      </p>
      <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
        {query === null ? (
          `The call is longer than ${LINK_MAX_BYTES.toLocaleString("en-US")} bytes, which is too ` +
          "long for a link to carry. To have someone else check or submit it, send them the call."
        ) : (
          <>
            Whoever opens this link, which carries the call, gets the same{" "}
            {track.whitelisted ? "referenda" : "referendum"} built, to check or to submit.{" "}
            <button
              type="button"
              className="font-medium underline"
              onClick={() => {
                const url = new URL(window.location.href)
                url.search = query
                url.hash = ""
                navigator.clipboard
                  .writeText(url.toString())
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false))
              }}
            >
              Copy link
            </button>
            <span role="status">{copied && " Link copied."}</span>
          </>
        )}
      </p>
    </div>
  )
}

/**
 * From a call that was built elsewhere, given as hex, to the referenda that put it to a vote on a
 * track of Polkadot or Kusama. A link made by the panel reopens it on the same call and track.
 * Without such a link the panel is folded to a line, so that the referenda are near the top of
 * the page.
 */
export function ProposeCall(props: {
  /** The proposals on the page, among which a referendum for the same call is looked for. */
  snapshot: Snapshot
  /** What is known of the accounts of the wallet. */
  statuses: AccountStatus[]
  /**
   * The groups of tracks that are switched on. A referendum that is opened on a track of another
   * group is in the list only for the rest of the visit, which the panel says.
   */
  enabled: Enabled
  /**
   * Runs with the ID of a track when a build on it starts, so that the referenda on the track
   * are read, among which one that is open already is looked for. It must be the same function
   * from one render to the next: The call of a link is built again when it changes.
   */
  onTrack: (trackId: number) => void
  /** Runs when no more is to come of a submission. */
  onSubmitted: () => void
}) {
  const [shared] = useState(() => sharedCallFrom(window.location.search))
  const [network, setNetwork] = useState<Network>(shared?.network ?? "polkadot")
  const [track, setTrack] = useState<PublicTrack | null>(shared?.track ?? null)
  const [text, setText] = useState(shared?.call ?? "")
  const [result, setResult] = useState<{ built: BuiltProposal; fromLink: boolean } | null>(null)
  // A shared link builds its call right away, so that the visitor sees what it does.
  const [linked] = useState(() => (shared ? parseCallHex(shared.call) : null))
  const [busy, setBusy] = useState(linked !== null)
  const [error, setError] = useState<string | null>(null)
  const { onTrack } = props

  // Each build counts up, and so does each change to what is built from. A build that finishes
  // after either belongs to a form that is gone, and must not be shown as built from this one.
  const latest = useRef(0)
  const run = (on: Network, at: PublicTrack, bytes: Uint8Array, fromLink: boolean) => {
    const mine = ++latest.current
    const current = () => mine === latest.current
    return loadOpengov()
      .then((lib) => buildProposal(lib, on, at, bytes))
      .then((built) => current() && setResult({ built, fromLink }))
      .catch((e) => current() && setError(errorMessage(e)))
      .finally(() => current() && setBusy(false))
  }
  const build = (on: Network, at: PublicTrack, bytes: Uint8Array) => {
    setResult(null)
    setError(null)
    setBusy(true)
    onTrack(at.id)
    // The warning about a call from a link goes with the call, whatever it is built on.
    void run(on, at, bytes, linked !== null && toHex(bytes) === toHex(linked))
  }
  // What is on the page as built is always built from what the form shows.
  const edited = () => {
    latest.current += 1
    setResult(null)
    setError(null)
    setBusy(false)
  }

  useEffect(() => {
    if (!shared || !linked) return
    onTrack(shared.track.id)
    void run(shared.network, shared.track, linked, true)
  }, [shared, linked, onTrack])

  const bytes = parseCallHex(text)
  const referenda = track?.whitelisted ? "referenda" : "referendum"

  return (
    <Fold
      title="Propose a call"
      open={shared !== null}
      className="mb-4 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
    >
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Give a call and choose a track, and the referendum that puts it to a vote is built for you.
        Build the call elsewhere, such as in the PAPI console or Polkadot-JS Apps, and paste its
        encoded call data here. It must be a call of Asset Hub, where public referenda dispatch
        their calls. To act on another chain, give the call of Asset Hub that sends there by XCM.
      </p>
      <form
        className="mt-3 space-y-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault()
          if (track && bytes && !busy) build(network, track, bytes)
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-16 text-zinc-600 dark:text-zinc-400">Network</span>
          {NETWORK_IDS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={network === option}
              className={choice(network === option)}
              onClick={() => {
                setNetwork(option)
                // A track that the other network lacks cannot stay chosen.
                if (track && !hasTrack(option, track)) setTrack(null)
                edited()
              }}
            >
              {NETWORKS[option].name}
            </button>
          ))}
        </div>
        <div>
          {/* The tracks take several lines, which begin under the first track. */}
          <div className="flex items-baseline gap-2">
            <span className="w-16 shrink-0 text-zinc-600 dark:text-zinc-400">Track</span>
            <div className="flex flex-wrap gap-2">
              {publicTracks(network).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={track === option}
                  className={choice(track === option)}
                  onClick={() => {
                    setTrack(option)
                    edited()
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <p role="status" className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {track ? trackNote(track) : "Choose the track to propose the call on."}
          </p>
        </div>
        <div>
          <label className="block font-medium" htmlFor="propose-call-data">
            Encoded call
          </label>
          <textarea
            id="propose-call-data"
            className={`${field} mt-1 w-full font-mono break-all`}
            rows={3}
            spellCheck={false}
            placeholder="0x…"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              edited()
            }}
          />
          {text.trim() !== "" && !bytes && (
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Enter the call as hexadecimal digits, two to a byte, such as <code>0x0000</code>.
            </p>
          )}
        </div>
        <button type="submit" disabled={!track || !bytes || busy} className={choice(true)}>
          Build {referenda}
        </button>
      </form>
      {busy && (
        <p role="status" className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
          Decoding the call and building its {referenda}…
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      {result && (
        <Built
          // A copied link is that of one call and track.
          key={`${result.built.network}:${result.built.track.id}:${result.built.proposal.hash}`}
          built={result.built}
          fromLink={result.fromLink}
          enabled={props.enabled}
          snapshot={props.snapshot}
          statuses={props.statuses}
          onSubmitted={props.onSubmitted}
        />
      )}
    </Fold>
  )
}
