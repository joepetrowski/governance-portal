import { useState } from "react"
import { NETWORKS } from "../chains"
import { decisionWords } from "../gov/decision"
import { FINISHED_MS, finishedAgo } from "../gov/finished"
import { isFinished, type Proposal, proposalAnchor } from "../gov/load"
import { type ReleaseHashes, upgradeVersion } from "../gov/versions"
import type { AccountStatus } from "../gov/votes"
import { AccountName } from "./AccountName"
import { CallTree } from "./CallTree"
import { DepositButton } from "./DepositButton"
import { EvidenceBody } from "./EvidenceBody"
import { formatList } from "./format"
import { Short } from "./Short"
import { Prose } from "./Prose"
import { StageNote, StagePanel } from "./StagePanel"
import { SubsquareEditor } from "./SubsquareEditor"
import { VotePanel } from "./VotePanel"
import { WhitelistButton } from "./WhitelistButton"

interface Props {
  proposal: Proposal
  /** Whether some open Fellowship referendum could not be read, so that pairing is uncertain. */
  fellowshipUncertain: boolean
  /** Runtime hashes of recent releases, by which an upgrade's version is recognized. */
  releaseHashes: ReleaseHashes
  statuses: AccountStatus[]
  /** Whether the address of the page links to this card, which then stands out. */
  linked: boolean
  onVoted: () => void
}

/**
 * A link to the card. Following it puts the card in the address of the page, and copies that
 * address without what a panel that proposes has put in it, such as the release wizard's
 * selection, which is no part of a link to a referendum.
 */
function CardLink({ anchor }: { anchor: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <a
      href={`#${anchor}`}
      className="text-xs font-medium text-zinc-600 underline dark:text-zinc-400"
      onClick={() => {
        const url = new URL(window.location.href)
        url.search = ""
        url.hash = anchor
        navigator.clipboard
          .writeText(url.toString())
          .then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 3000)
          })
          .catch(() => setCopied(false))
      }}
    >
      <span role="status">{copied ? "Link copied" : "Copy link"}</span>
    </a>
  )
}

function FellowshipStage(props: Props) {
  const { proposal, fellowshipUncertain, statuses, onVoted } = props
  if (proposal.fellowship)
    return (
      <StagePanel
        stage={proposal.fellowship}
        depositAction={
          <DepositButton stage={proposal.fellowship} statuses={statuses} onPlaced={onVoted} />
        }
      >
        <VotePanel stage={proposal.fellowship} statuses={statuses} onVoted={onVoted} />
        <SubsquareEditor
          proposal={proposal}
          stage={proposal.fellowship}
          releaseHashes={props.releaseHashes}
        />
      </StagePanel>
    )
  // A finished proposal shows the referenda it had, and nothing about what is still to do.
  if (isFinished(proposal))
    return proposal.endedFellowship ? <StagePanel stage={proposal.endedFellowship} /> : null
  if (!proposal.whitelist) return null
  // Whatever put the call on the whitelist, as a rule a Fellowship referendum, is over. It is not
  // looked up: There is nothing left to do on it, and a note cannot be taken for a referendum to
  // vote on. The note says only what was read.
  if (proposal.whitelist.whitelisted)
    return (
      <StageNote title="Fellowship" badge="Whitelisted">
        This call is already on the Whitelist.
      </StageNote>
    )
  if (proposal.whitelist.whitelisted === null)
    return (
      <StageNote title="Fellowship">
        Whether the Fellowship has whitelisted this call could not be read.
      </StageNote>
    )
  // An open Fellowship referendum that could not be read may be the one for this call, so
  // neither claim that there is none nor offer to open another.
  if (fellowshipUncertain)
    return (
      <StageNote title="Fellowship">
        Not whitelisted. Whether a Fellowship referendum to whitelist it is open could not be
        determined, because an open Fellowship referendum could not be read in full.
      </StageNote>
    )
  return (
    <StageNote
      title="Fellowship"
      action={<WhitelistButton proposal={proposal} statuses={statuses} onSubmitted={onVoted} />}
    >
      Not whitelisted, and no Fellowship referendum to whitelist it is open. The public referendum
      cannot enact without it.
    </StageNote>
  )
}

function OpenStage({ proposal, statuses, onVoted, releaseHashes }: Props) {
  if (isFinished(proposal)) return proposal.open ? <StagePanel stage={proposal.open} /> : null
  if (proposal.open)
    return (
      <StagePanel
        stage={proposal.open}
        depositAction={
          <DepositButton stage={proposal.open} statuses={statuses} onPlaced={onVoted} />
        }
      >
        <VotePanel stage={proposal.open} statuses={statuses} onVoted={onVoted} />
        <SubsquareEditor proposal={proposal} stage={proposal.open} releaseHashes={releaseHashes} />
      </StagePanel>
    )
  if (!proposal.whitelist) return null
  return (
    <StageNote title="Public referendum">
      No public referendum that dispatches this call is open.
    </StageNote>
  )
}

/**
 * One proposal: its title, the chains it upgrades, its Fellowship and public stages side by side,
 * and its decoded call. A finished proposal shows the final tallies, and has no controls.
 */
export function ProposalCard(props: Props) {
  const { proposal } = props
  // The badge names the network, so the chain labels on the card leave it out.
  const short = (chain: string) =>
    proposal.network === "kusama" ? chain.replace(/^Kusama /, "") : chain
  // An upgrade is named by its release when its runtimes are found in one, and otherwise keeps
  // the title that says only what is on chain.
  const anchor = proposalAnchor(proposal)
  const release = upgradeVersion(proposal, props.releaseHashes)
  const count = new Set(proposal.upgrades.map((u) => u.chain)).size
  const subject = count === 1 ? short(proposal.upgrades[0]?.chain ?? "") : `${count} Chains`
  const title = !release
    ? proposal.title
    : release.whole
      ? `System Upgrade to Version ${release.version}`
      : `Runtime Upgrade of ${subject} to Version ${release.version}`
  const decision = proposal.decision && decisionWords(proposal.decision)
  const { evidence } = proposal
  return (
    <article
      id={anchor}
      className={`scroll-mt-4 rounded-xl border bg-white p-5 shadow-sm dark:bg-zinc-900 ${
        props.linked
          ? "border-pink-500 ring-2 ring-pink-500/40"
          : "border-zinc-200 dark:border-zinc-800"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <h2 className="text-lg font-semibold">
          {decision ? (
            // The member goes by its identity, which the Fellowship has on Polkadot.
            <>
              {decision[0]}
              <AccountName address={proposal.decision!.who} network="polkadot" />
              {decision[1]}
            </>
          ) : (
            <Prose>{title}</Prose>
          )}
        </h2>
        <div className="flex items-center gap-3">
          <CardLink anchor={anchor} />
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
              proposal.network === "kusama"
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "bg-pink-600 text-white"
            }`}
          >
            {NETWORKS[proposal.network].name}
          </span>
        </div>
      </div>
      {proposal.upgrades.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {proposal.upgrades.map((u) => (
            <li
              key={`${u.chain}-${u.codeHash}`}
              className="rounded-full bg-pink-100 px-2.5 py-0.5 text-xs font-medium text-pink-900 dark:bg-pink-950 dark:text-pink-200"
            >
              {short(u.chain)}
              {u.unchecked && " (no version checks)"}
            </li>
          ))}
          {proposal.undecoded.map((chain) => (
            <li
              key={`undecoded-${chain}`}
              className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200"
            >
              {short(chain)} (not decoded)
            </li>
          ))}
        </ul>
      )}
      {proposal.decision && evidence !== undefined && (
        <div className="mt-2 text-sm">
          {evidence === null ? (
            <p className="text-zinc-600 dark:text-zinc-400">
              The member has no evidence on record.
            </p>
          ) : (
            <>
              <p className="text-zinc-600 dark:text-zinc-400">
                The member's evidence on record, which asks for{" "}
                {evidence.wish === "Retention" ? "retention" : "promotion"}:
              </p>
              <EvidenceBody bytes={evidence.bytes} />
            </>
          )}
        </div>
      )}
      {isFinished(proposal) && finishedAgo(proposal) > FINISHED_MS && (
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          This proposal ended more than a day ago. Its call is decoded with the runtimes of today,
          which may differ from those it was written for.
        </p>
      )}
      {proposal.otherEffects > 0 && (
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          This proposal does more than upgrade runtimes. See "What it does" for the{" "}
          {proposal.otherEffects === 1 ? "other call" : `${proposal.otherEffects} other calls`}.
        </p>
      )}
      {proposal.fellowshipExtra > 0 && (
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          The Fellowship referendum does more than whitelist this call. See "What the Fellowship
          referendum does" for the{" "}
          {proposal.fellowshipExtra === 1
            ? "other call"
            : `${proposal.fellowshipExtra} other calls`}
          .
        </p>
      )}
      {proposal.upgrades.some((u) => u.unchecked) && (
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          At least one runtime is authorized without version checks, so the chain would not verify
          that it is a newer version of the same runtime.
        </p>
      )}
      {proposal.undecoded.length > 0 && (
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          Unable to decode the {proposal.undecoded.length === 1 ? "call" : "calls"} on{" "}
          {formatList(proposal.undecoded.map(short))}, so what{" "}
          {proposal.undecoded.length === 1 ? "it does" : "they do"} there is unverified.
        </p>
      )}

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <FellowshipStage {...props} />
        <OpenStage {...props} />
      </div>

      {proposal.call && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-zinc-700 dark:text-zinc-300">
            What it does
          </summary>
          <div className="mt-2 overflow-x-auto">
            <CallTree call={proposal.call} />
          </div>
          {proposal.upgrades.map((u) => (
            <p
              key={`${u.chain}-${u.codeHash}`}
              className="mt-2 text-xs text-zinc-500 dark:text-zinc-400"
            >
              {u.chain} code hash <Short value={u.codeHash} />
            </p>
          ))}
          {proposal.whitelist && (
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
              Whitelisted call hash <Short value={proposal.whitelist.hash} />
            </p>
          )}
        </details>
      )}
      {proposal.fellowshipExtra > 0 && proposal.fellowship?.call && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-zinc-700 dark:text-zinc-300">
            What the Fellowship referendum does
          </summary>
          <div className="mt-2 overflow-x-auto">
            <CallTree call={proposal.fellowship.call} />
          </div>
        </details>
      )}
    </article>
  )
}
