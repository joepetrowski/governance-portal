// Subsquare, the discussion forum for referenda at subsquare.io. The portal links each referendum
// to its page there, and lets the account that submitted a referendum set the title and
// description that Subsquare shows for it. It is the one service besides GitHub that the portal
// talks to, and only when someone opens the editor.
//
// How Subsquare takes a title and description, from its source (`opensquare-network/subsquare`,
// `packages/next-common/sima/actions/provideContext.js`) and its spec
// (`opensquare-network/sima-spec`, `governance/v1/actions/proposal.md`):
//
// - The wallet signs a message: a `provide_context` action, written as JSON. It signs it as bytes,
//   which wallets wrap in `<Bytes>…</Bytes>`. The message is no transaction and costs nothing.
// - The message, the address, and the signature are posted to `/sima/referenda` (or
//   `/sima/fellowship/referenda`) of the API of the network's Subsquare site. The latest valid
//   message for a referendum replaces the earlier ones.
// - Only the account that submitted the referendum may send one, or a proxy of that account, which
//   names it as `real`.
// - Subsquare finds the referendum by the block in which it was submitted. On Polkadot and Kusama
//   that is a block of Asset Hub, while the chain records a block of the Relay Chain. So the
//   block is read from Subsquare, from `refToPost`, which is where its site reads it.
// - A referendum whose page shows a discussion post (`refToPost` is a `post`) is edited by editing
//   that post. Subsquare's site sends no `provide_context` for it, and neither does the portal.
// - A description is Markdown or HTML, and the message says which (`content_format`).

import { AccountId } from "polkadot-api"
import type { Network } from "../chains"
import { NETWORKS } from "../chains"
import type { Proposal, Stage } from "./load"
import { type MemberProxy, sameAccount } from "./proxy"
import { type ReleaseHashes, upgradeVersion } from "./versions"

/** What locates a referendum: its body, its network, and its index. */
type Place = Pick<Stage, "network" | "body" | "index">

/** The Subsquare site of a referendum. Fellowship referenda are on that of Collectives. */
const site = (place: Place) => (place.body === "fellowship" ? "collectives" : place.network)

/** The API of each Subsquare site that the portal uses. The content security policy lists them. */
export const SUBSQUARE_APIS = ["polkadot", "kusama", "collectives"].map(
  (name) => `https://${name}-api.subsquare.io`,
)

const api = (place: Place) => `https://${site(place)}-api.subsquare.io`

/** The page of a referendum on Subsquare, such as `https://kusama.subsquare.io/referenda/600`. */
export const subsquareUrl = (place: Place): string =>
  place.body === "fellowship"
    ? `https://collectives.subsquare.io/fellowship/referenda/${place.index}`
    : `https://${place.network}.subsquare.io/referenda/${place.index}`

/** Where the API of Subsquare serves a referendum, with its title and description. */
export const postUrl = (place: Place): string =>
  place.body === "fellowship"
    ? `${api(place)}/fellowship/referenda/${place.index}`
    : `${api(place)}/gov2/referendums/${place.index}`

/** Where the API of Subsquare takes a signed title and description. */
export const contextUrl = (place: Place): string =>
  `${api(place)}/sima/${place.body === "fellowship" ? "fellowship/referenda" : "referenda"}`

/** A title and a description. */
export interface Context {
  /** The title. */
  title: string
  /** The description. */
  content: string
  /** Whether the description is Markdown or HTML. */
  format: "markdown" | "html"
}

/** What Subsquare has of a referendum. */
export interface SubsquarePost extends Context {
  /** The block in which Subsquare saw the referendum submitted, by which it locates it. */
  proposedHeight: number
  /**
   * Whether anyone has given it a title or description yet. Subsquare gives some referenda a title
   * of its own, so a title alone does not count.
   */
  provided: boolean
}

const record = (value: unknown) =>
  (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>

/**
 * Read what Subsquare answered for a referendum. It is checked against the chain: The index and
 * the submitter must be those of `stage`, so that a message is never signed for some other
 * referendum. Throws if the answer is not as expected, or if the referendum's page shows a
 * discussion post, which is edited on Subsquare.
 */
export function parsePost(json: unknown, stage: Stage): SubsquarePost {
  const post = record(json)
  const ref = record(post.refToPost)
  if (ref.postType === "post")
    throw new Error(
      "On Subsquare, this referendum shows a discussion post. Edit that post on Subsquare.",
    )
  const kind = stage.body === "fellowship" ? "fellowshipReferendum" : "referendaReferendum"
  if (ref.postType !== kind)
    throw new Error("Subsquare answered with something other than a referendum.")
  const height = record(ref.indexer).blockHeight
  if (typeof height !== "number" || !Number.isSafeInteger(height) || height <= 0)
    throw new Error("Subsquare did not say in which block the referendum was submitted.")
  if (post.referendumIndex !== stage.index || ref.referendumIndex !== stage.index)
    throw new Error("Subsquare answered with a different referendum.")
  if (typeof post.proposer !== "string" || !sameAccount(post.proposer, stage.submitter))
    throw new Error("Subsquare names a different submitter than the chain.")
  const title = typeof post.title === "string" ? post.title : ""
  const content = typeof post.content === "string" ? post.content : ""
  return {
    title,
    content,
    format: post.contentType === "html" ? "html" : "markdown",
    proposedHeight: height,
    provided: post.dataSource === "sima" || content !== "",
  }
}

/** Text from Subsquare, such as an error, fit to show: one line, at most 200 characters. */
const plain = (text: string) =>
  text
    .replace(/\p{C}+/gu, " ")
    .trim()
    .slice(0, 200)

/** Why a request to Subsquare failed, from the message it answered with, if any. */
async function failure(response: Response, what: string): Promise<Error> {
  let message = ""
  try {
    const body: unknown = await response.json()
    if (typeof body === "object" && body !== null && "message" in body)
      message = plain(String(body.message))
  } catch {
    // No message in the answer.
  }
  return new Error(`Subsquare answered ${response.status} ${what}${message && `: ${message}`}`)
}

/**
 * What Subsquare has of a referendum, or null if it does not know it yet. It sees a referendum a
 * short time after it is submitted.
 */
export async function loadPost(stage: Stage): Promise<SubsquarePost | null> {
  const response = await fetch(postUrl(stage))
  if (response.status === 404) return null
  if (!response.ok) throw await failure(response, "when asked for the referendum")
  return parsePost(await response.json(), stage)
}

/**
 * The message that sets a referendum's title and description on Subsquare, as the wallet signs
 * it. The fields are in the order in which Subsquare writes them.
 */
export interface ContextMessage {
  /** The action, which is always this one. */
  action: "provide_context"
  /** Which referendum it is about. */
  indexer: {
    /** The pallet of the referendum. */
    pallet: "referenda" | "fellowshipReferenda"
    /** The storage item that holds it. */
    object: "referendumInfoFor"
    /** The block in which Subsquare saw it submitted. See `SubsquarePost.proposedHeight`. */
    proposed_height: number
    /** Its index. */
    id: number
  }
  /** The title. */
  title: string
  /** The description. */
  content: string
  /** The format of the description: Markdown as Subsquare reads it, or HTML. */
  content_format: "subsquare_md" | "HTML"
  /** When it was written, in milliseconds since 1970. The latest message wins. */
  timestamp: number
  /** The account that submitted the referendum, when its proxy signs. */
  real?: { address: string; section: "proxy" }
}

/** The SS58 prefix of addresses on the site of a referendum. */
const prefix = (place: Place) => (place.body === "fellowship" ? 0 : NETWORK_PREFIX[place.network])
const NETWORK_PREFIX: Record<Network, number> = { polkadot: 0, kusama: 2 }

/** An address written with the prefix of the site of a referendum, as Subsquare writes it. */
export const siteAddress = (address: string, place: Place): string =>
  AccountId(prefix(place)).dec(AccountId().enc(address))

/**
 * The message that sets the title and description of `stage`. `real` is the submitter, when it is
 * a proxy of the submitter that signs.
 */
export function contextMessage(
  stage: Stage,
  proposedHeight: number,
  context: Context,
  timestamp: number,
  real: string | null,
): ContextMessage {
  return {
    action: "provide_context",
    indexer: {
      pallet: stage.body === "fellowship" ? "fellowshipReferenda" : "referenda",
      object: "referendumInfoFor",
      proposed_height: proposedHeight,
      id: stage.index,
    },
    title: context.title,
    content: context.content,
    content_format: context.format === "html" ? "HTML" : "subsquare_md",
    timestamp,
    ...(real === null ? {} : { real: { address: siteAddress(real, stage), section: "proxy" } }),
  }
}

/** The bytes that the wallet signs for a message: its JSON, as Subsquare checks it. */
export const signedBytes = (message: ContextMessage): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(message))

/**
 * Send a signed message to Subsquare. `signer` is the address that signed it and `wallet` the name
 * under which the wallet injected itself, which Subsquare asks for. Throws if Subsquare refuses
 * it.
 */
export async function sendContext(
  stage: Stage,
  message: ContextMessage,
  signer: string,
  signature: string,
  wallet: string,
): Promise<void> {
  const response = await fetch(contextUrl(stage), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      entity: message,
      address: siteAddress(signer, stage),
      signature,
      signerWallet: wallet,
    }),
  })
  if (!response.ok) throw await failure(response, "to the new title and description")
}

/**
 * Who may set the title and description of `stage` when `selected` signs. The submitter itself,
 * with `proxy` null. On a Fellowship referendum also a proxy of the submitter, from `proxies`,
 * which are those that the portal can use for the selected account. Null if neither.
 */
export function contextSigner(
  stage: Stage,
  selected: string,
  proxies: MemberProxy[],
): { proxy: MemberProxy | null } | null {
  if (sameAccount(selected, stage.submitter)) return { proxy: null }
  if (stage.body !== "fellowship") return null
  const proxy = proxies.find(
    (p) => sameAccount(p.delegate, selected) && sameAccount(p.real, stage.submitter),
  )
  return proxy ? { proxy } : null
}

/** Where the Fellowship publishes its releases, by tag. */
const RELEASES = "https://github.com/polkadot-fellows/runtimes/releases/tag"

/** A track name such as "whitelisted caller" in title case, as Subsquare titles name it. */
const titleCase = (track: string) => track.replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase())

/**
 * A title and description to start from, for referenda whose purpose the portal knows for
 * certain. Today that is a system upgrade to a Fellowship release, recognized by its runtime
 * hashes, and the Fellowship referendum that whitelists it and does nothing else. Null for
 * anything else.
 */
export function contextTemplate(
  proposal: Proposal,
  stage: Stage,
  hashes: ReleaseHashes,
): Context | null {
  const release = upgradeVersion(proposal, hashes)
  if (!release?.whole) return null
  const version = `v${release.version}`
  const network = NETWORKS[proposal.network].name
  const lead = `[${titleCase(stage.track)}] Referendum #${stage.index} - `
  if (stage === proposal.open)
    return {
      title: `${lead}System Upgrade ${network} ${version}`,
      format: "markdown",
      content:
        `Update the network to [release ${version}](${RELEASES}/${version}) from the Polkadot ` +
        `Technical Fellowship. See the release notes for details on this release.`,
    }
  // The release is known only from the call of the public referendum, so a Fellowship referendum
  // has a template only when it is paired with one, which its description links to.
  if (
    stage !== proposal.fellowship ||
    !proposal.open ||
    !proposal.whitelist ||
    proposal.fellowshipExtra > 0
  )
    return null
  return {
    title: `${lead}Whitelist System Upgrade ${network} ${version}`,
    content:
      `Fellowship referendum to whitelist [system upgrade to ${version}]` +
      `(${subsquareUrl(proposal.open)}).`,
    format: "markdown",
  }
}
