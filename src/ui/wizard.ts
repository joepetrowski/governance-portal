// What the release wizard shows of an upgrade and its plans, and the links that reopen it. Kept
// apart from the components so that it can be tested.

import { type ChainId, chainsOf, type Network, NETWORK_IDS } from "../chains"
import { formatRuntimeHashes } from "../gov/local"
import {
  type BuiltUpgrade,
  type ChainPlan,
  parseTag,
  refusedByChain,
  type UpgradeSource,
} from "../gov/release"
import { shortHex } from "./format"

/**
 * Whether a chain is selected at first: when a runtime is offered for it that is not known to be
 * there already.
 */
export const upgradable = (plan: ChainPlan): boolean =>
  plan.offer !== null &&
  (plan.newVersion === null ||
    plan.currentVersion === null ||
    plan.currentVersion < plan.newVersion)

/** Whether a chain can be selected: when a runtime is offered that the chain would not refuse. */
export const selectable = (plan: ChainPlan): boolean => plan.offer !== null && !refusedByChain(plan)

/** What the runtime offered for a chain would change, in a few words. */
export function planNote(plan: ChainPlan, source: UpgradeSource["kind"]): string {
  const { offer, newVersion, currentVersion } = plan
  if (!offer) return source === "release" ? "not in this release" : "no runtime given"
  // A local runtime is shown with its hash, to compare with the build.
  const hash = offer.from === "local" ? ` · ${shortHex(offer.runtime.codeHash)}` : ""
  if (newVersion === null) return `${currentVersion ?? "current version unknown"} → ?${hash}`
  if (currentVersion === null)
    return `current version unknown (chain not reached) → ${newVersion}${hash}`
  // A release of the version that a chain runs is most likely what it runs. A local runtime with
  // the same version may well not be.
  if (offer.from === "release" && currentVersion === newVersion)
    return `already at ${currentVersion}`
  if (refusedByChain(plan))
    return `${newVersion}, not higher than ${currentVersion}: The chain would refuse it${hash}`
  return `${currentVersion} → ${newVersion}${hash}`
}

/** What an upgrade upgrades to, in words: the release tag, or "local runtimes". */
export const upgradeName = (built: BuiltUpgrade): string => built.tag ?? "local runtimes"

/**
 * The query of a link that reopens the wizard on the same upgrade: the same release, network, and
 * chains, or for local runtimes the same network and runtime hashes.
 */
export const shareQuery = (built: BuiltUpgrade): string =>
  new URLSearchParams(
    built.tag === null
      ? {
          network: built.network,
          runtimes: formatRuntimeHashes(built.runtimes.map((r) => ({ ...r, specVersion: null })))
            .split("\n")
            .join(","),
        }
      : {
          release: built.tag,
          network: built.network,
          chains: built.runtimes.map((r) => r.chain).join(","),
        },
  ).toString()

/** What a shared link names: a release and its chains, or the hashes of local runtimes. */
export type Shared =
  | {
      /** A release. */
      kind: "release"
      /** Its tag. */
      tag: string
      /** The network that the link is for. */
      network: Network
      /** The chains to select at first. */
      chains: ChainId[]
    }
  | {
      /** Runtime hashes. */
      kind: "hashes"
      /** The network that the link is for. */
      network: Network
      /** The hashes as text that `parseRuntimeHashes` reads, which may be wrong. */
      text: string
    }

/** What the query of a page's address names, if it is a shared link. */
export function sharedFrom(query: string): Shared | null {
  const params = new URLSearchParams(query)
  const network = NETWORK_IDS.find((n) => n === params.get("network"))
  if (!network) return null
  const runtimes = params.get("runtimes")
  if (runtimes !== null) return { kind: "hashes", network, text: runtimes.split(",").join("\n") }
  const tag = parseTag(params.get("release") ?? "")
  if (!tag) return null
  const named = (params.get("chains") ?? "").split(",")
  return {
    kind: "release",
    tag,
    network,
    chains: chainsOf(network).filter((c) => named.includes(c)),
  }
}

/**
 * The chains to select at first in a network, when the runtimes come from a shared link: those
 * that a link to a release names. A link with hashes selects none, so that the visitor chooses
 * what to submit. Null when the default applies (see `upgradable`).
 */
export function preselectFor(
  shared: Shared | null,
  fromLink: boolean,
  network: Network,
): ChainId[] | null {
  if (!fromLink || !shared) return null
  if (shared.network !== network || shared.kind === "hashes") return []
  return shared.chains
}
