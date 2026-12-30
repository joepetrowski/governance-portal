// Turn a Fellowship runtimes release into the referenda that enact it. A release holds the runtimes
// of both networks, and each network is upgraded by its own pair of referenda: a public one on its
// Asset Hub, and one of the Polkadot Fellowship, which whitelists Kusama's call over the bridge.
// The runtimes can also be local ones that are in no release (see `local.ts`).
//
// The calls are built by the `opengov` library (the same code as the `opengov` command line tool,
// compiled to WebAssembly). That library encodes against metadata compiled into it, so every call
// it returns (the proposal, the Fellowship referendum, and the public referendum with its preimage)
// is decoded here against the live runtimes and checked before anything is offered for signing.

import type * as Opengov from "opengov"
import { fromHex, toHex } from "polkadot-api/utils"
import {
  assetHubApi,
  CHAIN_IDS,
  CHAINS,
  type ChainId,
  collectivesApi,
  type Network,
  NETWORKS,
  systemApi,
} from "../chains"
import { loadReleaseHashes } from "./versions"
import {
  blake2Hex,
  type CallNode,
  chainLabel,
  decodeCall,
  effects,
  hexOf,
  isCallTo,
  treeText,
  walk,
} from "./decode"
import { orNothing } from "../util"
import { asMember, type MemberProxy } from "./proxy"
import { type LocalRuntime, readVersion } from "./local"
import { trackName } from "./load"
import { type PublicTrack, WHITELISTED_CALLER } from "./tracks"

/**
 * The `opengov` WebAssembly module, once initialized. Passed in so that the browser and Node can
 * each load it their own way.
 */
export type OpengovLib = typeof Opengov

const REPO = "polkadot-fellows/runtimes"
/**
 * Blocks after approval that a referendum asks for before its call is dispatched, as the command
 * line tool defaults to. A track can make the wait longer: See `SubmissionTerms.enactsAfter`.
 */
export const ENACT_AFTER = 10
const VERSION_TIMEOUT_MS = 15_000
/** Fellowship rank needed to submit a Fellowship referendum (`SubmitOrigin` on Collectives). */
export const FELLOWSHIP_SUBMIT_RANK = 3

/** A file attached to a release. */
export interface ReleaseAsset {
  /** File name. */
  name: string
  /** Size in bytes. */
  size: number
  /** "sha256:…" as reported by GitHub, when available. */
  digest: string | null
}

/** A release of the Fellowship runtimes repository. */
export interface Release {
  /** Tag, such as "v2.6.0". */
  tag: string
  /** Page of the release on GitHub. */
  url: string
  /** Time of publication, as an ISO 8601 string. */
  publishedAt: string
  /** Files attached to the release, runtimes among them. */
  assets: ReleaseAsset[]
}

/** Accepts "v2.6.0", "2.6.0", or a release URL ending in the tag. Returns "v2.6.0". */
export function parseTag(input: string): string | null {
  const match = /(?:^|\/)v?(\d+\.\d+\.\d+)\/?$/.exec(input.trim())
  return match ? `v${match[1]}` : null
}

/** Release details from the GitHub API, which allows cross-origin reads. */
export async function fetchRelease(tag: string | "latest"): Promise<Release> {
  const path = tag === "latest" ? "latest" : `tags/${tag}`
  const response = await fetch(`https://api.github.com/repos/${REPO}/releases/${path}`)
  if (response.status === 404) throw new Error(`There is no release ${tag} of ${REPO}.`)
  if (response.status === 403 || response.status === 429)
    throw new Error("GitHub is limiting requests from this address. Try again in a few minutes.")
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for the release.`)
  const body = await response.json()
  if (parseTag(String(body.tag_name)) !== body.tag_name)
    throw new Error(`The release is tagged ${body.tag_name}, which is not a runtime version.`)
  return {
    tag: body.tag_name,
    url: body.html_url,
    publishedAt: body.published_at,
    assets: (body.assets as { name: string; size: number; digest?: string | null }[]).map((a) => ({
      name: a.name,
      size: a.size,
      digest: a.digest ?? null,
    })),
  }
}

/** Where the runtimes of an upgrade come from. */
export type UpgradeSource =
  | {
      /** A release of the Fellowship runtimes, from which the runtimes are downloaded. */
      kind: "release"
      /** The release. */
      release: Release
    }
  | {
      /**
       * Local files, which were read and hashed in this browser: "files". Hashes alone: "hashes",
       * which nothing on the page can check.
       */
      kind: "files" | "hashes"
    }

/** The runtime offered for one chain. */
export type RuntimeOffer =
  | {
      /** An asset of the release, to be downloaded and checked. */
      from: "release"
      /** File name of the asset. */
      file: string
      /** The asset. */
      asset: ReleaseAsset
    }
  | {
      /** A runtime from a local file or a hash. */
      from: "local"
      /** The runtime. */
      runtime: LocalRuntime
    }

/** What an upgrade would do to one chain. */
export interface ChainPlan {
  /** The chain. */
  chain: ChainId
  /** The runtime offered for this chain, or null when there is none. */
  offer: RuntimeOffer | null
  /**
   * `spec_version` of the offered runtime, such as 2006000 for release "v2.6.0", or null when it
   * is not known: when the runtime is given by its hash alone, or none is offered.
   */
  newVersion: number | null
  /** `spec_version` of the live runtime, or null if the chain could not be reached. */
  currentVersion: number | null
}

async function liveSpecVersion(chain: ChainId): Promise<number | null> {
  try {
    const version = await orNothing(systemApi(chain).constants.System.Version(), VERSION_TIMEOUT_MS)
    return version?.spec_version ?? null
  } catch {
    return null
  }
}

/**
 * For each chain of both networks: the runtime the release offers and the version it runs now.
 */
export async function planRelease(lib: OpengovLib, release: Release): Promise<ChainPlan[]> {
  const [major, minor, patch] = release.tag.slice(1).split(".").map(Number)
  const version = major * 1_000_000 + minor * 1_000 + patch
  return Promise.all(
    CHAIN_IDS.map(async (chain) => {
      const file = lib.runtime_file_name(CHAINS[chain].runtime, release.tag)
      const asset = release.assets.find((a) => a.name === file)
      return {
        chain,
        offer: asset ? { from: "release", file, asset } : null,
        newVersion: asset ? version : null,
        currentVersion: await liveSpecVersion(chain),
      }
    }),
  )
}

/**
 * For each chain of both networks: the local runtime given for it, if any, and the version it runs
 * now. The version is read only from chains that a runtime is given for. At most one runtime may
 * be given for a chain.
 */
export async function planLocal(runtimes: LocalRuntime[]): Promise<ChainPlan[]> {
  return Promise.all(
    CHAIN_IDS.map(async (chain) => {
      const runtime = runtimes.find((r) => r.chain === chain)
      return {
        chain,
        offer: runtime ? { from: "local", runtime } : null,
        newVersion: runtime?.specVersion ?? null,
        currentVersion: runtime ? await liveSpecVersion(chain) : null,
      }
    }),
  )
}

/**
 * Whether the chain is known to refuse the runtime offered in a plan: one whose version is not
 * higher than the chain's. The chain then drops the upgrade when it is applied. The version of a
 * release is that of its tag until the runtime is downloaded, when `buildUpgrade` reads it from
 * the runtime itself.
 */
export const refusedByChain = (plan: ChainPlan): boolean =>
  plan.offer !== null &&
  plan.newVersion !== null &&
  plan.currentVersion !== null &&
  plan.newVersion <= plan.currentVersion

/** How to read a release asset. In the browser this goes through the stateless proxy. */
export type FetchAsset = (tag: string, file: string) => Promise<Uint8Array>

/**
 * Read a release asset through the `/release-asset` proxy, since GitHub does not allow cross-origin
 * downloads.
 */
export const fetchAssetViaProxy: FetchAsset = async (tag, file) => {
  const response = await fetch(`/release-asset/${tag}/${file}`)
  if (!response.ok) {
    const reason = (await response.text().catch(() => "")).slice(0, 80)
    throw new Error(`Could not download ${file}: ${reason || `status ${response.status}`}.`)
  }
  return new Uint8Array(await response.arrayBuffer())
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)
  return toHex(new Uint8Array(digest)).slice(2)
}

/**
 * An upgrade proposal and its referenda, built from a release or local runtimes and checked
 * against the live runtimes.
 */
export interface BuiltUpgrade extends SubmissionTerms {
  /** The network being upgraded. */
  network: Network
  /** Where the runtimes come from. */
  source: UpgradeSource["kind"]
  /** Tag of the release the runtimes come from, or null for local runtimes. */
  tag: string | null
  /** The chains being upgraded and the hash of each new runtime. */
  runtimes: { chain: ChainId; codeHash: string }[]
  /**
   * The call on the network's Asset Hub that the Fellowship whitelists and the public referendum
   * dispatches.
   */
  proposal: Opengov.NetworkCall
  /** The proposal, decoded against the live runtimes. */
  tree: CallNode
  /** The referendum submissions and preimages, as `opengov` built them. */
  calls: Opengov.ReferendumCalls
}

/** What a network's Asset Hub says of submitting a public referendum on one of its tracks. */
export interface SubmissionTerms {
  /** What submitting the public referendum reserves on the Asset Hub, besides the preimage. */
  submissionDeposit: bigint
  /**
   * Relay Chain blocks between the approval of the public referendum and the dispatch of the
   * call: the delay that the referendum asks for, or the least that its track allows if that is
   * longer (`schedule_enactment` in `pallet-referenda`).
   */
  enactsAfter: number
}

/**
 * Read what submitting a public referendum on a track takes. Throws unless the live runtime has
 * the track under the ID and name that the portal knows it by, since the origin that the
 * referendum is submitted with rests on those.
 */
export async function submissionTerms(
  network: Network,
  track: PublicTrack,
): Promise<SubmissionTerms> {
  const api = assetHubApi(network)
  const [tracks, submissionDeposit] = await Promise.all([
    api.constants.Referenda.Tracks(),
    api.constants.Referenda.SubmissionDeposit(),
  ])
  const live = tracks.find(([id]) => id === track.id)?.[1]
  if (!live || trackName(live.name) !== trackName(track.name))
    throw new Error(
      `${chainLabel({ id: NETWORKS[network].assetHub })} does not have the ${track.label} ` +
        `track under ID ${track.id}. The portal is probably out of date with the runtime.`,
    )
  return { submissionDeposit, enactsAfter: Math.max(ENACT_AFTER, live.min_enactment_period) }
}

const hexArg = (node: CallNode, key: string) => hexOf((node.args as Record<string, unknown>)[key])

/**
 * Throws unless the Fellowship referendum in `calls`, decoded on the live Collectives runtime,
 * whitelists the call with the given hash on the network's Asset Hub.
 */
export async function checkFellowshipCalls(
  calls: Opengov.ReferendumCalls,
  hash: string,
  network: Network,
): Promise<void> {
  if (!calls.fellowship_referendum || calls.whitelisted_call_hash !== hash)
    throw new Error("The generated Fellowship referendum does not whitelist the proposal.")
  const submit = await decodeCall(
    { id: "collectives" },
    fromHex(calls.fellowship_referendum.encoded),
  )
  // What the Fellowship votes on is inside the submission: inline, or as the preimage noted with
  // it.
  // A call that could not be decoded, as when Collectives cannot be reached, has no arguments.
  const bounded = (submit.args as { proposal?: { type: string; value: unknown } } | undefined)
    ?.proposal
  let voted: Uint8Array | null = null
  if (bounded?.type === "Inline" && bounded.value instanceof Uint8Array) {
    // Nothing needs to be noted for an inline proposal, and a preimage would be signed along
    // with the submission without being part of what was checked.
    if (calls.fellowship_preimage)
      throw new Error("The generated Fellowship referendum notes a preimage that it does not use.")
    voted = bounded.value
  } else if (bounded?.type === "Lookup" && calls.fellowship_preimage) {
    const note = await decodeCall({ id: "collectives" }, fromHex(calls.fellowship_preimage.encoded))
    const noted = (note.args as { bytes?: unknown }).bytes
    if (isCallTo(note, "Preimage", "note_preimage") && noted instanceof Uint8Array) voted = noted
  }
  // It must do exactly one thing: whitelist this hash on the network's Asset Hub.
  const done = voted === null ? [] : effects(await decodeCall({ id: "collectives" }, voted))
  const [only] = done
  const whitelists =
    done.length === 1 &&
    isCallTo(only, "Whitelist", "whitelist_call") &&
    "id" in only.chain &&
    only.chain.id === NETWORKS[network].assetHub &&
    hexArg(only, "call_hash") === hash
  // A proposal given by hash must be the preimage that is noted with it.
  const lookup = bounded?.type === "Lookup" ? (bounded.value as { hash?: unknown }).hash : null
  const hashMatches = lookup === null || (voted !== null && hexOf(lookup) === blake2Hex(voted))
  // And it must be submitted on the track that may whitelist.
  const origin = (submit.args as { proposal_origin?: { type?: string; value?: { type?: string } } })
    .proposal_origin
  const fellows = origin?.type === "FellowshipOrigins" && origin.value?.type === "Fellows"
  if (!isCallTo(submit, "FellowshipReferenda", "submit") || !whitelists || !hashMatches || !fellows)
    throw new Error(
      "The generated Fellowship referendum does not decode as expected on Collectives.",
    )
}

/**
 * Throws unless the public referendum in `calls`, decoded on the network's live Asset Hub,
 * submits on the given track a preimage that dispatches exactly `proposal`, and the preimage to
 * be noted is that same preimage. On a track that dispatches through the whitelist, as the
 * Whitelisted Caller track does, the preimage is the whitelist's dispatch of `proposal`. On any
 * other track it is `proposal` itself.
 */
export async function checkPublicCalls(
  calls: Opengov.ReferendumCalls,
  proposal: Opengov.NetworkCall,
  network: Network,
  track: PublicTrack = WHITELISTED_CALLER,
): Promise<void> {
  const chain = { id: NETWORKS[network].assetHub }
  const wrong = new Error(
    "The generated public referendum does not decode as expected on Asset Hub. " +
      "The opengov library is probably out of date with the runtime.",
  )
  if (blake2Hex(fromHex(proposal.encoded)) !== proposal.hash) throw wrong

  const preimage = fromHex(calls.public_preimage_bytes)
  if (track.whitelisted) {
    // The preimage: `Whitelist.dispatch_whitelisted_call_with_preimage(proposal)`.
    const dispatch = await decodeCall(chain, preimage)
    if (
      !isCallTo(dispatch, "Whitelist", "dispatch_whitelisted_call_with_preimage") ||
      // The call is the only argument, so its encoding is everything after the two index bytes.
      toHex(preimage.subarray(2)) !== proposal.encoded
    )
      throw wrong
  } else if (toHex(preimage) !== proposal.encoded) {
    // The preimage: `proposal`, which the referendum dispatches with the origin of its track.
    throw wrong
  }
  if (
    blake2Hex(preimage) !== calls.public_preimage_hash ||
    preimage.length !== calls.public_preimage_len
  )
    throw wrong

  // The call that notes it.
  const note = await decodeCall(chain, fromHex(calls.public_preimage.encoded))
  const noted = (note.args as { bytes?: unknown } | undefined)?.bytes
  if (
    !isCallTo(note, "Preimage", "note_preimage") ||
    !(noted instanceof Uint8Array) ||
    toHex(noted) !== calls.public_preimage_bytes
  )
    throw wrong

  // The submission: that preimage, with the origin of the track, enacting after the delay.
  const submit = await decodeCall(chain, fromHex(calls.public_referendum.encoded))
  const args = submit.args as
    | {
        proposal_origin?: { type?: string; value?: { type?: string } }
        proposal?: { type?: string; value?: { hash?: unknown; len?: unknown } }
        enactment_moment?: { type?: string; value?: unknown }
      }
    | undefined
  if (
    !isCallTo(submit, "Referenda", "submit") ||
    args?.proposal_origin?.type !== track.origin.type ||
    args.proposal_origin.value?.type !== track.origin.value ||
    args.proposal?.type !== "Lookup" ||
    hexOf(args.proposal.value?.hash) !== calls.public_preimage_hash ||
    args.proposal.value?.len !== calls.public_preimage_len ||
    args.enactment_moment?.type !== "After" ||
    args.enactment_moment.value !== ENACT_AFTER
  )
    throw wrong
}

/**
 * The Fellowship referendum that whitelists an existing call on a network's Asset Hub, for a
 * public referendum that is already open without one. `call` is the encoded call that the public
 * referendum dispatches. Throws unless the result, decoded against the live Collectives runtime,
 * whitelists exactly that call.
 */
export async function fellowshipCallsFor(
  lib: OpengovLib,
  network: Network,
  call: Uint8Array,
): Promise<Pick<BuiltUpgrade, "calls">> {
  const calls = lib.referendum_calls({
    proposal: toHex(call),
    network,
    track: "whitelistedcaller",
    dispatch: { after: ENACT_AFTER },
    ...(network === "kusama" ? { fellowship_on_polkadot: true } : {}),
  })
  await checkFellowshipCalls(calls, blake2Hex(call), network)
  return { calls }
}

/**
 * Build the upgrade proposal and its referenda for the selected runtimes of one network. Runtimes
 * of a release are downloaded, checked against the release, and hashed first. The chains are
 * batched in the order of `CHAIN_IDS`, whatever the order of `plans`, so that the same selection
 * always gives the same call hash. Throws unless the result, decoded against the live runtimes,
 * is exactly the intended upgrade, and as `submissionTerms` does.
 */
export async function buildUpgrade(
  lib: OpengovLib,
  source: UpgradeSource,
  network: Network,
  selection: ChainPlan[],
  fetchAsset: FetchAsset,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<BuiltUpgrade> {
  const plans = [...selection].sort(
    (a, b) => CHAIN_IDS.indexOf(a.chain) - CHAIN_IDS.indexOf(b.chain),
  )
  if (plans.some((p) => CHAINS[p.chain].network !== network))
    throw new Error(`Not every selected chain belongs to ${NETWORKS[network].name}.`)
  let done = 0
  onProgress(0, plans.length)
  const runtimes = await Promise.all(
    plans.map(async (plan) => {
      const { chain, offer } = plan
      if (!offer) throw new Error(`There is no runtime for ${CHAINS[chain].name}.`)
      if (offer.from === "local") {
        const { runtime } = offer
        // What the page says of the runtimes follows from the source, so they must agree.
        if (
          source.kind === "release" ||
          (source.kind === "files" && runtime.specVersion === null) ||
          (source.kind === "hashes" && runtime.specVersion !== null)
        )
          throw new Error(
            `The runtime given for ${CHAINS[chain].name} does not come from where the runtimes ` +
              "are said to come from.",
          )
        if (runtime.chain !== chain || !/^0x[0-9a-f]{64}$/.test(runtime.codeHash))
          throw new Error(`The runtime given for ${CHAINS[chain].name} is not usable.`)
        if (refusedByChain(plan))
          throw new Error(
            `The runtime given for ${CHAINS[chain].name} has version ${plan.newVersion}, which ` +
              `is not higher than the chain's ${plan.currentVersion}. The chain would refuse it.`,
          )
        onProgress(++done, plans.length)
        return { chain, codeHash: runtime.codeHash }
      }
      if (source.kind !== "release")
        throw new Error("A runtime of a release was offered without the release.")
      const { release } = source
      const { file, asset } = offer
      const bytes = await fetchAsset(release.tag, file)
      // The proxy is not trusted: The bytes must match what GitHub says the asset is.
      if (bytes.length !== asset.size)
        throw new Error(`${file} is ${bytes.length} bytes, but the release lists ${asset.size}.`)
      const codeHash = lib.check_and_hash_runtime(bytes, false)
      if (asset.digest?.startsWith("sha256:")) {
        if ((await sha256Hex(bytes)) !== asset.digest.slice(7))
          throw new Error(`${file} does not match the SHA-256 digest of the release asset.`)
      } else if ((await loadReleaseHashes())[codeHash] !== release.tag) {
        // Without a digest from GitHub, the hash listed in the release notes must vouch for it.
        throw new Error(`${file} could not be verified against the release.`)
      }
      // The version in the tag and the file name is a convention of the releases. The chain goes
      // by the runtime itself.
      const declared = readVersion(lib, file, bytes)
      if (declared.spec_name !== CHAINS[chain].specName)
        throw new Error(`${file} is not a runtime of ${CHAINS[chain].name}.`)
      if (plan.currentVersion !== null && declared.spec_version <= plan.currentVersion)
        throw new Error(
          `${file} has version ${declared.spec_version}, which is not higher than the chain's ` +
            `${plan.currentVersion}. The chain would refuse it.`,
        )
      onProgress(++done, plans.length)
      return { chain, codeHash }
    }),
  )
  return {
    ...(await upgradeCalls(lib, network, runtimes)),
    ...(await submissionTerms(network, WHITELISTED_CALLER)),
    network,
    source: source.kind,
    tag: source.kind === "release" ? source.release.tag : null,
    runtimes,
  }
}

/**
 * The call that authorizes runtimes on the chains of a network, by their hashes, and its
 * referenda. Throws unless the result, decoded against the live runtimes, is exactly the intended
 * upgrade.
 */
async function upgradeCalls(
  lib: OpengovLib,
  network: Network,
  runtimes: BuiltUpgrade["runtimes"],
): Promise<Pick<BuiltUpgrade, "proposal" | "tree" | "calls">> {
  const assetHub = NETWORKS[network].assetHub
  const proposal = lib.build_upgrade({
    relay: network,
    runtimes: runtimes.map((r) => ({ network: CHAINS[r.chain].runtime, code_hash: r.codeHash })),
  })
  const calls = lib.referendum_calls({
    proposal: proposal.encoded,
    network,
    track: "whitelistedcaller",
    dispatch: { after: ENACT_AFTER },
    // Kusama's call is whitelisted by the Polkadot Fellowship, over the bridge.
    ...(network === "kusama" ? { fellowship_on_polkadot: true } : {}),
  })

  // Check 1: on the live runtimes, the proposal authorizes exactly these upgrades and nothing else.
  const tree = await decodeCall({ id: assetHub }, fromHex(proposal.encoded))
  const nodes = [...walk(tree)]
  const leaves = effects(tree)
  const authorized = leaves
    .filter((n) => !n.undecoded && isCallTo(n, "System", "authorize_upgrade") && "id" in n.chain)
    .map((n) => `${(n.chain as { id: ChainId }).id}:${hexArg(n, "code_hash")}`)
    .sort()
  const intended = runtimes.map((r) => `${r.chain}:${r.codeHash}`).sort()
  if (
    nodes.some((n) => n.undecoded) ||
    leaves.length !== intended.length ||
    authorized.join() !== intended.join()
  )
    throw new Error(
      "The generated proposal does not decode to the intended upgrades on the live runtimes. " +
        "The opengov library is probably out of date with a runtime.",
    )

  // Check 2: the Fellowship referendum whitelists this proposal on the network's Asset Hub.
  await checkFellowshipCalls(calls, proposal.hash, network)

  // Check 3: the public referendum dispatches this proposal, on the Whitelisted Caller track.
  await checkPublicCalls(calls, proposal, network)

  return { proposal, tree, calls }
}

/**
 * Throws unless an upgrade that was built earlier would be built the same now from the hashes of
 * its runtimes: The call and its referenda are what they were, decode to what they did, and are
 * exactly the intended upgrade on the runtimes as they are now. To be run before a transaction is
 * made from the upgrade, since a page can stay open across a runtime upgrade, after which what it
 * shows may no longer be what the bytes do.
 *
 * Nothing is downloaded again, and neither the versions of the runtimes nor what `submissionTerms`
 * gave are read again.
 */
export async function recheckUpgrade(
  lib: OpengovLib,
  built: Pick<BuiltUpgrade, "network" | "runtimes" | "proposal" | "tree" | "calls">,
): Promise<void> {
  const fresh = await upgradeCalls(lib, built.network, built.runtimes).catch((cause) => {
    // A chain that cannot be reached fails the checks as a call that decodes otherwise does, so
    // the message leaves both open.
    throw new Error(
      "The upgrade could not be checked again against the live runtimes. A chain could not be " +
        "reached, or a runtime was upgraded since the upgrade was built. Try again, or build it " +
        "again.",
      { cause },
    )
  })
  if (
    JSON.stringify(fresh.proposal) !== JSON.stringify(built.proposal) ||
    JSON.stringify(fresh.calls) !== JSON.stringify(built.calls) ||
    treeText(fresh.tree) !== treeText(built.tree)
  )
    throw new Error(
      "The upgrade no longer decodes to what this page shows. A runtime may have been upgraded " +
        "since it was built. Build it again.",
    )
}

/**
 * The transaction that opens the Fellowship referendum, on Collectives. It notes the preimage in
 * the same batch when the proposal is too long to be carried inline.
 *
 * With a proxy, the referendum is opened for the member, whose account pays the submission
 * deposit. A proxy that may note a preimage, such as a `NonTransfer` one, notes it for the member
 * as well, in one call that does everything or nothing, and the member's account pays its
 * deposit. A proxy that may not, such as a `Fellowship` one, leaves the preimage to the signer,
 * since anyone may note it. If the submission then fails inside the proxy, the preimage stays
 * noted. So a preimage that is on chain already is not noted again, which would fail, and trying
 * again works.
 */
export async function fellowshipSubmitTx(
  built: Pick<BuiltUpgrade, "calls">,
  proxy: MemberProxy | null = null,
) {
  if (proxy) return fellowshipSubmitAllTx([built], proxy)
  const api = collectivesApi()
  const submit = await api.txFromCallData(fromHex(built.calls.fellowship_referendum!.encoded))
  if (!built.calls.fellowship_preimage) return submit
  const preimage = await api.txFromCallData(fromHex(built.calls.fellowship_preimage.encoded))
  return api.tx.Utility.batch_all({ calls: [preimage.decodedCall, submit.decodedCall] })
}

/**
 * One transaction that opens the Fellowship referenda of several upgrades, on Collectives. It
 * either opens all of them or none. See `fellowshipSubmitTx` for what a proxy changes.
 */
export async function fellowshipSubmitAllTx(
  builts: Pick<BuiltUpgrade, "calls">[],
  proxy: MemberProxy | null = null,
) {
  const api = collectivesApi()
  const decode = (calls: ({ encoded: string } | null | undefined)[]) =>
    Promise.all(calls.filter((c) => c != null).map((c) => api.txFromCallData(fromHex(c.encoded))))
  const batch = (txs: { decodedCall: unknown }[]) =>
    api.tx.Utility.batch_all({ calls: txs.map((tx) => tx.decodedCall) as never })
  if (!proxy)
    return batch(
      await decode(
        builts.flatMap(({ calls }) => [calls.fellowship_preimage, calls.fellowship_referendum]),
      ),
    )
  const [notes, submissions] = await Promise.all([
    decode(builts.map(({ calls }) => calls.fellowship_preimage)),
    decode(builts.map(({ calls }) => calls.fellowship_referendum)),
  ])
  // The preimage is on chain only if its bytes are. No runtime API or view function tells, so
  // storage is read.
  const noted = await Promise.all(
    notes.map(async (note) => {
      const { bytes } = (note.decodedCall.value as { value: { bytes?: unknown } }).value
      if (!(bytes instanceof Uint8Array)) return false
      const key: [string, number] = [blake2Hex(bytes), bytes.length]
      return (await api.query.Preimage.PreimageFor.getValue(key)) !== undefined
    }),
  )
  const preimages = notes.filter((_, i) => !noted[i])
  if (submissions.length === 0) throw new Error("There is no Fellowship referendum to open")
  // What the proxy makes is one call, so that it makes all of it or none.
  const one = (txs: ReturnType<typeof batch>[]) => (txs.length === 1 ? txs[0] : batch(txs))
  if (proxy.notesPreimage) return asMember(one([...preimages, ...submissions]), proxy)
  const submit = asMember(one(submissions), proxy)
  return preimages.length === 0 ? submit : batch([...preimages, submit])
}

/**
 * The transaction that opens the public referendum, on the network's Asset Hub. It notes the
 * preimage in the same batch, unless the preimage is already on chain.
 */
export async function publicSubmitTx(built: Pick<BuiltUpgrade, "network" | "calls">) {
  const api = assetHubApi(built.network)
  const submit = await api.txFromCallData(fromHex(built.calls.public_referendum.encoded))
  // The preimage is on chain only if its bytes are; a request for it alone is not enough.
  const { public_preimage_hash: hash, public_preimage_len: len } = built.calls
  const noted = await api.query.Preimage.PreimageFor.getValue([hash, len])
  if (noted !== undefined) return submit
  const preimage = await api.txFromCallData(fromHex(built.calls.public_preimage.encoded))
  return api.tx.Utility.batch_all({ calls: [preimage.decodedCall, submit.decodedCall] })
}
