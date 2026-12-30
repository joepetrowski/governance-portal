import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { CHAINS, type Network, NETWORK_IDS, NETWORKS } from "./chains"
import { covers, proposalShown, withProposed } from "./gov/groups"
import { findByAnchor, linkedPublic, parseAnchor, type Proposal, proposalAnchor } from "./gov/load"
import { type Fellowship, FellowshipContext } from "./actor"
import { NamesContext } from "./names"
import { actorsFor, pickActor, sameAccount } from "./gov/proxy"
import { CleanupPanel } from "./ui/CleanupPanel"
import { formatTime } from "./ui/format"
import { ActingFor } from "./ui/ActingFor"
import { FlowPanel } from "./ui/FlowStatus"
import { MemberBar } from "./ui/MemberBar"
import { ProposalCard } from "./ui/ProposalCard"
import { sharedCallFrom } from "./ui/callLink"
import { ProposeCall } from "./ui/ProposeCall"
import { ReleaseWizard } from "./ui/ReleaseWizard"
import { SentProvider } from "./ui/SubmitStep"
import { TrackSwitches } from "./ui/TrackSwitches"
import { choice } from "./ui/tx"
import { UpgradePanel } from "./ui/UpgradePanel"
import { WalletButton } from "./ui/WalletButton"
import { useAccountStatuses } from "./useAccountStatuses"
import { useAnchor } from "./useAnchor"
import { useFinished } from "./useFinished"
import { useChainUpgrades } from "./useChainUpgrades"
import { useMemberProxies } from "./useMemberProxies"
import { useNames } from "./useNames"
import { useCleanups } from "./useCleanups"
import { useReleaseHashes } from "./useReleaseHashes"
import { useSnapshot } from "./useSnapshot"
import { useTrackGroups } from "./useTrackGroups"
import { useVeryWide, useWide } from "./useWide"
import { useWallet } from "./wallet"

/**
 * The page: header with the wallet and whom it acts for in the Fellowship, and below it up to
 * three columns. The first holds the switches that choose the tracks. The second is about the
 * network: the release wizard, the panel for proposing a call, approved upgrades, and the open
 * proposals. The third is about the accounts of the wallet: the standing of that member, and
 * pending cleanup. In a window that is too narrow for all of them, the accounts are above the
 * network, and the switches are above the proposals.
 */
export default function App() {
  const { enabled, toggle, setAll } = useTrackGroups()
  const anchor = useAnchor()
  // The tracks that the panel for proposing a call has built a referendum on. The referenda on
  // them are read from then on, though not shown, so that a step can tell whether its referendum
  // is open already, and so that a referendum opened from the page is found in the list. A link
  // to a call names the track that the panel builds on first, so the first read covers it.
  const [proposed, setProposed] = useState<number[]>(() => {
    const shared = sharedCallFrom(window.location.search)
    return shared ? [shared.track.id] : []
  })
  const propose = useCallback(
    (trackId: number) => setProposed((ids) => (ids.includes(trackId) ? ids : [...ids, trackId])),
    [],
  )
  const { snapshot, error, refresh } = useSnapshot(withProposed(enabled, proposed), anchor)
  const wallet = useWallet()
  const statuses = useAccountStatuses(
    wallet.accounts.map((a) => a.address),
    snapshot,
  )
  // The Fellowship members that the wallet's accounts act for by proxy, with their ranks and
  // votes. The selected account acts in the Fellowship as itself or as one of them.
  const proxies = useMemberProxies(
    wallet.accounts.map((a) => a.address),
    snapshot,
  )
  const proxied = useAccountStatuses([...new Set(proxies.usable.map((p) => p.real))], snapshot)
  // Whom the visitor chose to act as, for each account that signs.
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const signer = wallet.selected?.address
  const fellowship = useMemo((): Fellowship => {
    const options = actorsFor(signer, statuses, proxies.usable, proxied)
    return {
      options,
      actor: pickActor(options, signer === undefined ? undefined : chosen[signer]),
      choose: (address) =>
        signer !== undefined && setChosen((all) => ({ ...all, [signer]: address })),
      members: wallet.accounts
        .flatMap((account) => actorsFor(account.address, [], proxies.usable, proxied))
        .filter((m, i, all) => all.findIndex((o) => o.status === m.status) === i),
      delayed: proxies.delayed,
    }
  }, [signer, statuses, proxies, proxied, chosen, wallet.accounts])

  const chainUpgrades = useChainUpgrades(snapshot)
  // Release notes are read only when an upgrade is on the page to be named.
  const releaseHashes = useReleaseHashes(
    chainUpgrades.length > 0 || (snapshot?.proposals.some((p) => p.upgrades.length > 0) ?? false),
  )

  const { finished, done: finishedRead } = useFinished(snapshot, anchor)
  const names = useNames(snapshot, finished, proxies)

  // The network that the visitor chose to see, and the link that the page had then.
  const [picked, setPicked] = useState<{ shown: Network | "all"; anchor: string | null }>({
    shown: "polkadot",
    anchor: null,
  })
  // Under "Polkadot", a Fellowship referendum that acts on Kusama is still shown to the members
  // who can vote on it, since that vote is theirs to cast on Polkadot.
  const canVote = (p: Proposal) =>
    p.fellowship !== undefined &&
    [...statuses, ...proxied].some((s) => s.rank !== null && s.rank >= (p.fellowship?.minRank ?? 0))
  const visible = (p: Proposal, under: Network | "all") =>
    under === "all" || p.network === under || (under === "polkadot" && canVote(p))

  // The card that the address of the page links to, among the active and the finished ones. Its
  // network is shown in place of the chosen one, until the visitor chooses again.
  const target =
    snapshot && anchor ? findByAnchor([...snapshot.proposals, ...finished], anchor) : undefined
  const shown =
    target && picked.anchor !== anchor && !visible(target, picked.shown)
      ? target.network
      : picked.shown
  const setShown = (next: Network | "all") => setPicked({ shown: next, anchor })
  // Of the referenda that were read, one that an account of the wallet submitted, or a member
  // that it acts for, is shown though its track is switched off. Whoever opens a referendum from
  // this page so finds it in the list, since the track that it was built on is read for the rest
  // of the visit. One on another track that is switched off is not read, and so not shown. The
  // card that the address of the page links to is shown as well.
  const mine = [
    ...wallet.accounts.map((a) => a.address),
    ...fellowship.members.map((m) => m.status.address),
  ]
  const own = (p: Proposal) =>
    [p.open, p.fellowship, p.endedFellowship].some(
      (stage) => stage && mine.some((address) => sameAccount(address, stage.submitter)),
    )
  const listed = (p: Proposal) =>
    visible(p, shown) && (proposalShown(p, enabled) || p === target || own(p))
  const proposals = snapshot?.proposals.filter(listed) ?? []
  const finishedShown = finished.filter(listed)
  // Switching a group on shows what was read of it at once, and the rest when it has been read.
  const readingTracks = snapshot !== null && !covers(snapshot.groups, enabled)
  // The snapshot on the page may have been read before the address named this referendum.
  const readingLink = snapshot !== null && snapshot.linked !== linkedPublic(anchor)

  // The page scrolls to the card the first time it is there. After that the browser follows links
  // to cards by itself.
  const targetShown =
    target !== undefined && (proposals.includes(target) || finishedShown.includes(target))
  const reached = useRef<string | null>(null)
  // How often a link to the card that the address names already was followed. It changes nothing
  // in the address, so the page hears the click itself, and shows the card as it does when the
  // address comes to name it: on its network, though the visitor chose another since.
  const [again, setAgain] = useState(0)
  useEffect(() => {
    const followed = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null
      const href = link?.getAttribute("href")
      if (!href?.startsWith("#") || href !== window.location.hash) return
      setAgain((count) => count + 1)
      setPicked((current) => ({ ...current, anchor: null }))
    }
    document.addEventListener("click", followed)
    return () => document.removeEventListener("click", followed)
  }, [])
  useEffect(() => {
    const asked = `${anchor}:${again}`
    if (!target || !targetShown || reached.current === asked) return
    reached.current = asked
    document.getElementById(proposalAnchor(target))?.scrollIntoView()
  }, [anchor, again, target, targetShown])
  // A link to a referendum that is not listed is said to be so, once its network and the finished
  // referenda have been read.
  const linked = anchor ? parseAnchor(anchor) : null
  const missing =
    snapshot &&
    finishedRead &&
    linked &&
    !target &&
    !readingLink &&
    (linked.where === "fellowship" ||
      !(snapshot.pending.includes(linked.where) || snapshot.unreachable.includes(linked.where)))
      ? `${linked.where === "fellowship" ? "Fellowship" : NETWORKS[linked.where].name} referendum #${linked.index}`
      : null

  const cleanups = useCleanups(
    wallet.accounts.map((a) => a.address),
    snapshot,
  )

  // The column of the accounts is there only when it has something in it. Both of its panels need
  // a wallet, and the cleanup panel shows for any wallet with accounts.
  const accounts = wallet.accounts.length > 0
  // The switches have a column of their own where there is room for it beside the others.
  const wide = useWide()
  const veryWide = useVeryWide()
  const beside = accounts ? veryWide : wide
  const switches = (
    <TrackSwitches
      enabled={enabled}
      tracks={snapshot?.tracks ?? []}
      onToggle={toggle}
      onAll={setAll}
      column={beside}
    />
  )
  const width = beside
    ? accounts
      ? "max-w-[93rem]"
      : "max-w-[69.5rem]"
    : accounts
      ? "max-w-4xl xl:max-w-[79.5rem]"
      : "max-w-4xl"
  const columns = beside
    ? `grid items-start gap-6 ${
        accounts ? "grid-cols-[12rem_minmax(0,54rem)_22rem]" : "grid-cols-[12rem_minmax(0,54rem)]"
      }`
    : accounts
      ? "xl:grid xl:grid-cols-[minmax(0,54rem)_22rem] xl:items-start xl:gap-6"
      : ""

  return (
    <div className={`mx-auto px-4 py-8 ${width}`}>
      <NamesContext.Provider value={names}>
        <FellowshipContext.Provider value={fellowship}>
          <header className="mb-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <h1 className="text-2xl font-semibold">Polkadot Governance</h1>
              <div className="flex flex-col items-end gap-1">
                <WalletButton />
                <ActingFor />
              </div>
            </div>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Active referenda of the Fellowship and of the public on Polkadot and Kusama, on the
              tracks that are switched on.
            </p>
          </header>

          {/* The network keeps the width that it has alone, and the accounts stay in view. */}
          <div className={columns}>
            {beside && (
              // Above the cards, whose bars would else be drawn over the list of a switch.
              <div className="sticky top-4 z-10 col-start-1 row-start-1 -m-1 max-h-[calc(100dvh-2rem)] overflow-y-auto p-1">
                {switches}
              </div>
            )}
            {/* The column is on the page without a wallet too, so that the cleanup panel keeps
                its state, such as a transaction that is under way, if the wallet is
                disconnected. */}
            <aside
              aria-label="The accounts of the wallet"
              className={
                accounts
                  ? `xl:sticky xl:top-4 xl:row-start-1 xl:max-h-[calc(100dvh-2rem)] xl:overflow-y-auto ${
                      beside ? "col-start-3" : "xl:col-start-2"
                    }`
                  : "hidden"
              }
            >
              <MemberBar snapshot={snapshot} onChanged={refresh} />
              <CleanupPanel cleanups={cleanups} onCleaned={refresh} />
            </aside>

            <main className={`min-w-0 xl:row-start-1 ${beside ? "col-start-2" : "xl:col-start-1"}`}>
              {error && (
                <p className="mb-4 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
                  Could not read chain state: {error}.{" "}
                  {snapshot ? "Showing the last result." : "Retrying."}
                </p>
              )}

              {!snapshot && !error && (
                <p className="text-sm text-zinc-500 dark:text-zinc-400">Reading chain state…</p>
              )}

              <FlowPanel />

              {snapshot && (
                <SentProvider>
                  <ReleaseWizard snapshot={snapshot} statuses={statuses} onSubmitted={refresh} />
                  <ProposeCall
                    snapshot={snapshot}
                    statuses={statuses}
                    enabled={enabled}
                    onTrack={propose}
                    onSubmitted={refresh}
                  />
                </SentProvider>
              )}

              {snapshot && (
                <UpgradePanel
                  upgrades={chainUpgrades.filter(
                    (u) => shown === "all" || CHAINS[u.chain].network === shown,
                  )}
                  releaseHashes={releaseHashes}
                  loadedAt={snapshot.loadedAt}
                  onApplied={refresh}
                />
              )}

              {snapshot?.unreachable.map((network) => (
                <p key={network} className="mb-4 text-sm text-amber-800 dark:text-amber-300">
                  Could not read {NETWORKS[network].name}, so its public referenda are not shown.
                </p>
              ))}

              {snapshot && (
                <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-zinc-600 dark:text-zinc-400">Show</span>
                  {([...NETWORK_IDS, "all"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={shown === option}
                      className={choice(shown === option)}
                      onClick={() => setShown(option)}
                    >
                      {option === "all" ? "All" : NETWORKS[option].name}
                    </button>
                  ))}
                </div>
              )}

              {snapshot && !beside && switches}

              {snapshot?.pending.map((network) => (
                <p key={network} className="mb-3 text-sm text-zinc-500 dark:text-zinc-400">
                  Reading {NETWORKS[network].name}…
                </p>
              ))}

              {/* The element is there before its text, so that the text is announced. */}
              <div role="status">
                {readingTracks && (
                  <p className="mb-3 text-sm text-zinc-500 dark:text-zinc-400">
                    Reading the tracks that were switched on…
                  </p>
                )}
              </div>

              {missing && (
                <p className="mb-3 text-sm text-amber-800 dark:text-amber-300">
                  {missing} is not among the referenda shown here. It may not exist, or it ended and
                  its last state could not be read.
                </p>
              )}

              {/* A referendum of the wallet's, or one that a link names, may still be listed. */}
              {snapshot && enabled.size === 0 && (
                <p className="mb-3 text-sm text-zinc-500 dark:text-zinc-400">
                  Every group of tracks is switched off. Switch one on to see its referenda.
                </p>
              )}

              {snapshot && enabled.size > 0 && proposals.length === 0 && !readingTracks && (
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                  No active referenda{shown === "all" ? "" : ` for ${NETWORKS[shown].name}`} on the
                  tracks that are switched on.
                </p>
              )}

              <div className="space-y-4">
                {proposals.map((proposal) => (
                  <ProposalCard
                    key={proposalAnchor(proposal)}
                    proposal={proposal}
                    fellowshipUncertain={snapshot?.fellowshipUncertain ?? true}
                    releaseHashes={releaseHashes ?? {}}
                    statuses={statuses}
                    linked={proposal === target}
                    onVoted={refresh}
                  />
                ))}
              </div>
              {finishedShown.length > 0 && (
                <section className="mt-8">
                  <h2 className="text-lg font-semibold">Finished</h2>
                  <p className="mt-1 mb-3 text-sm text-zinc-600 dark:text-zinc-400">
                    Referenda that ended in the last 24 hours, or that the address of this page
                    links to, with their final tallies.
                  </p>
                  <div className="space-y-4">
                    {finishedShown.map((proposal) => (
                      <ProposalCard
                        key={proposalAnchor(proposal)}
                        proposal={proposal}
                        fellowshipUncertain={snapshot?.fellowshipUncertain ?? true}
                        releaseHashes={releaseHashes ?? {}}
                        statuses={statuses}
                        linked={proposal === target}
                        onVoted={refresh}
                      />
                    ))}
                  </div>
                </section>
              )}
            </main>
          </div>

          <footer className="mt-6 text-xs text-zinc-500 dark:text-zinc-400">
            {snapshot && <p>Read from chain state at {formatTime(snapshot.loadedAt)}.</p>}
            <p className="mt-1">
              The portal is open source.{" "}
              <a
                className="font-medium underline"
                href="https://github.com/joepetrowski/governance-portal"
                target="_blank"
                rel="noreferrer"
              >
                Contribute or report a problem on GitHub
              </a>
              .
            </p>
          </footer>
        </FellowshipContext.Provider>
      </NamesContext.Provider>
    </div>
  )
}
