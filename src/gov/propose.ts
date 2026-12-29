// Turn a call that was built elsewhere, and given here as hex, into the referenda that put it to
// a vote: a public one on a track of the network's Asset Hub, and on the Whitelisted Caller track
// also the Fellowship referendum that whitelists the call.
//
// The referenda are built by the `opengov` library, as those of an upgrade are (see `release.ts`),
// and every call that it returns is decoded against the live runtimes and checked before anything
// is offered for signing. What the call itself does is not judged: The page shows it decoded, and
// whoever proposes it answers for it.

import type * as Opengov from "opengov"
import { fromHex, toHex } from "polkadot-api/utils"
import { assetHubApi, CHAINS, type Network, NETWORKS, reencodeCallData } from "../chains"
import { blake2Hex, type CallNode, chainLabel, decodeCall } from "./decode"
import { type Proposal, trackName } from "./load"
import { checkFellowshipCalls, checkPublicCalls, ENACT_AFTER, type OpengovLib } from "./release"
import type { PublicTrack } from "./tracks"

/**
 * The bytes of call data given as hex, with or without the `0x` prefix. White space is ignored
 * wherever it is, since a long call is often wrapped where it is copied from. Null if what is left
 * is empty, or is not the hex of whole bytes.
 */
export function parseCallHex(input: string): Uint8Array | null {
  const hex = input.replace(/\s+/g, "").replace(/^0x/i, "").toLowerCase()
  if (hex === "" || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null
  return fromHex(`0x${hex}`)
}

/** A call and the referenda that put it to a vote, checked against the live runtimes. */
export interface ProposalCalls {
  /** The network whose Asset Hub dispatches the call. */
  network: Network
  /** The track of the public referendum. */
  track: PublicTrack
  /** The call, which is one of the network's Asset Hub. */
  proposal: Opengov.NetworkCall
  /**
   * The call, decoded against the live runtimes. A call that it sends to a place outside the
   * system chains is in it as a node that is not decoded.
   */
  tree: CallNode
  /** The referendum submissions and preimages, as `opengov` built them. */
  calls: Opengov.ReferendumCalls
}

/**
 * Build the referenda that put a call to a vote on a track, and check them. `bytes` is the encoded
 * call, which must be one of the network's Asset Hub.
 *
 * Throws unless the bytes are exactly one call of the live Asset Hub runtime, and the referenda,
 * decoded against the live runtimes, dispatch exactly that call on that track. On a track that
 * dispatches through the whitelist, that includes the Fellowship referendum, which must whitelist
 * the call. On any other track there must be no Fellowship referendum.
 */
export async function proposalCalls(
  lib: OpengovLib,
  network: Network,
  track: PublicTrack,
  given: Uint8Array,
): Promise<ProposalCalls> {
  // The decoder reads from the start of the buffer that it is given a view of, whatever part of
  // the buffer the view covers. A copy has a buffer of its own, so that what is decoded is what
  // is hashed and noted.
  const bytes = given.slice()
  const { assetHub } = NETWORKS[network]
  const hub = chainLabel({ id: assetHub })
  const tree = await decodeCall({ id: assetHub }, bytes)
  // The reason may also be that the chain could not be reached, so the message leaves that open.
  if (tree.undecoded)
    throw new Error(
      `This could not be decoded as a call of ${hub} (${tree.undecoded}). Public referenda ` +
        "dispatch calls of that chain, so a call for another chain must be sent from there by XCM.",
    )
  // Decoding stops at the end of the call and passes over whatever follows. The chain does the
  // same when it dispatches a preimage, so bytes after the call would be noted and voted on
  // without the page showing them. The call must therefore encode back to exactly what was given.
  const encoded = toHex(bytes)
  if (toHex(await reencodeCallData(assetHub, bytes)) !== encoded)
    throw new Error(
      `The call data does not encode back to itself on ${hub}. It probably holds bytes after ` +
        "the end of the call, which the page would not show. Give the encoded call alone.",
    )

  const proposal = { network: CHAINS[assetHub].runtime, encoded, hash: blake2Hex(bytes) }
  const calls = lib.referendum_calls({
    proposal: encoded,
    network,
    track: track.opengov,
    dispatch: { after: ENACT_AFTER },
    // Kusama's call is whitelisted by the Polkadot Fellowship, over the bridge.
    ...(track.whitelisted && network === "kusama" ? { fellowship_on_polkadot: true } : {}),
  })
  if (track.whitelisted) await checkFellowshipCalls(calls, proposal.hash, network)
  else if (calls.fellowship_referendum || calls.fellowship_preimage || calls.whitelisted_call_hash)
    throw new Error(
      `The generated referenda involve the Fellowship, which the ${track.label} track does not.`,
    )
  await checkPublicCalls(calls, proposal, network, track)
  return { network, track, proposal, tree, calls }
}

/** A decoded call as text, by which two decodings are told apart. */
const treeText = (tree: CallNode): string =>
  JSON.stringify(tree, (_, value) =>
    typeof value === "bigint" ? `${value}n` : value instanceof Uint8Array ? toHex(value) : value,
  )

/**
 * Throws unless a proposal that was built earlier would be built the same now: The call decodes
 * to what it did, and its referenda pass the checks of `proposalCalls` against the runtimes as
 * they are now. To be run before a transaction is made from the proposal, since a page can stay
 * open across a runtime upgrade, after which what it shows may no longer be what the bytes do.
 */
export async function recheckProposal(lib: OpengovLib, built: ProposalCalls): Promise<void> {
  const { network, track, proposal } = built
  const fresh = await proposalCalls(lib, network, track, fromHex(proposal.encoded))
  if (
    JSON.stringify(fresh.calls) !== JSON.stringify(built.calls) ||
    treeText(fresh.tree) !== treeText(built.tree)
  )
    throw new Error(
      "The call no longer decodes to what this page shows. A runtime may have been upgraded " +
        "since it was built, or a chain could not be reached. Build it again.",
    )
}

/** A proposed call and its referenda, with what the chain says of submitting them. */
export interface BuiltProposal extends ProposalCalls {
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
 * Build and check the referenda for a call as `proposalCalls` does, and read what submitting them
 * takes. Throws as `proposalCalls` does, and also unless the live runtime has the track under the
 * ID and name that the portal knows it by, since the origin that the referendum is submitted with
 * rests on those.
 */
export async function buildProposal(
  lib: OpengovLib,
  network: Network,
  track: PublicTrack,
  bytes: Uint8Array,
): Promise<BuiltProposal> {
  const built = await proposalCalls(lib, network, track, bytes)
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
  return {
    ...built,
    submissionDeposit,
    enactsAfter: Math.max(ENACT_AFTER, live.min_enactment_period),
  }
}

/**
 * The proposal on the page that already carries a call on a track, if there is one.
 *
 * On a track that dispatches through the whitelist, proposals are matched by the hash of the
 * whitelisted call, so that one with only a Fellowship referendum counts too. Its public
 * referendum may be on another track, where it is not the referendum that would be built here:
 * A proposal whose public referendum is on the track is preferred, and `openOn` tells.
 *
 * On any other track, a public referendum is matched by its track and by the call that it
 * dispatches.
 */
export function existingProposal(
  built: Pick<ProposalCalls, "network" | "track" | "proposal">,
  proposals: Proposal[],
): Proposal | undefined {
  const { network, track, proposal } = built
  const onNetwork = proposals.filter((p) => p.network === network)
  if (track.whitelisted) {
    const matches = onNetwork.filter((p) => p.whitelist?.hash === proposal.hash)
    return matches.find((p) => openOn(p, track)) ?? matches[0]
  }
  return onNetwork.find((p) => {
    const bytes = openOn(p, track)?.call?.bytes
    return bytes !== undefined && toHex(bytes) === proposal.encoded
  })
}

/** The public referendum of a proposal, if it has one on the given track. */
export const openOn = (proposal: Proposal | undefined, track: PublicTrack) =>
  proposal?.open?.trackId === track.id ? proposal.open : undefined
