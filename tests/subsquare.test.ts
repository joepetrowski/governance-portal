import { fromHex } from "polkadot-api/utils"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Stage } from "../src/gov/load"
import fixtures from "./fixtures.json"

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
}))

const { decodeCall } = await import("../src/gov/decode")
const { makeProposal } = await import("../src/gov/load")
const { parseReleaseHashes } = await import("../src/gov/versions")
const {
  contextMessage,
  contextSigner,
  contextTemplate,
  contextUrl,
  loadPost,
  parsePost,
  postUrl,
  sendContext,
  signedBytes,
  siteAddress,
  subsquareUrl,
} = await import("../src/gov/subsquare")

// The development accounts Alice and Bob, in the generic format.
const ALICE = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
const BOB = "5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty"
// Alice as Polkadot and Kusama write her.
const ALICE_POLKADOT = "15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5"
const ALICE_KUSAMA = "HNZata7iMYWmk5RvZRTiAsSDhV8366zq2YGb3tLH5Upf74F"

const stage = (over: Partial<Stage> = {}): Stage => ({
  network: "polkadot",
  body: "open",
  index: 1977,
  track: "whitelisted caller",
  trackId: 1,
  submitter: ALICE_POLKADOT,
  submitted: 34194353,
  status: { phase: "awaitingDeposit" },
  approval: { current: null, required: 1 },
  support: { current: 0, required: 1 },
  passing: false,
  ayes: "0",
  nays: "0",
  now: 34194353,
  blockMs: 6000,
  deposit: { required: 0n, placed: null },
  call: null,
  ...over,
})

const fellowship = (over: Partial<Stage> = {}) =>
  stage({ body: "fellowship", index: 699, track: "fellows", trackId: 3, ...over })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("Subsquare addresses", () => {
  it("links each body to its site", () => {
    expect(subsquareUrl(stage())).toBe("https://polkadot.subsquare.io/referenda/1977")
    expect(subsquareUrl(stage({ network: "kusama", index: 600 }))).toBe(
      "https://kusama.subsquare.io/referenda/600",
    )
    // A Fellowship referendum is on Collectives, also when it whitelists a call for Kusama.
    expect(subsquareUrl(fellowship({ network: "kusama" }))).toBe(
      "https://collectives.subsquare.io/fellowship/referenda/699",
    )
  })

  it("reads and writes through the API of each site", () => {
    expect(postUrl(stage())).toBe("https://polkadot-api.subsquare.io/gov2/referendums/1977")
    expect(contextUrl(stage())).toBe("https://polkadot-api.subsquare.io/sima/referenda")
    expect(postUrl(fellowship())).toBe(
      "https://collectives-api.subsquare.io/fellowship/referenda/699",
    )
    expect(contextUrl(fellowship())).toBe(
      "https://collectives-api.subsquare.io/sima/fellowship/referenda",
    )
    expect(contextUrl(stage({ network: "kusama" }))).toBe(
      "https://kusama-api.subsquare.io/sima/referenda",
    )
  })

  it("writes an address with the prefix of the site", () => {
    expect(siteAddress(ALICE, stage())).toBe(ALICE_POLKADOT)
    expect(siteAddress(ALICE, stage({ network: "kusama" }))).toBe(ALICE_KUSAMA)
    expect(siteAddress(ALICE, fellowship({ network: "kusama" }))).toBe(ALICE_POLKADOT)
  })
})

describe("parsePost", () => {
  // As Subsquare answers for Polkadot 1977, trimmed to what the portal reads.
  const answer = {
    referendumIndex: 1977,
    proposer: ALICE_POLKADOT,
    title: "[Whitelisted Caller] Referendum #1977 - Polkadot 2.7.1",
    content: "Notes",
    contentType: "markdown",
    dataSource: "sima",
    refToPost: {
      postType: "referendaReferendum",
      referendumIndex: 1977,
      indexer: { blockHeight: 24068728 },
    },
  }

  it("takes the block in which Subsquare saw the referendum submitted", () => {
    expect(parsePost(answer, stage())).toEqual({
      title: answer.title,
      content: "Notes",
      format: "markdown",
      proposedHeight: 24068728,
      provided: true,
    })
  })

  it("tells a referendum that nobody has described yet", () => {
    const blank = { ...answer, title: null, content: "", dataSource: null }
    expect(parsePost(blank, stage())).toMatchObject({ title: "", content: "", provided: false })
    // Subsquare titles some referenda by itself, as it did Fellowship 702.
    const titled = { ...blank, title: "Retain Nasihudeen at rank 1" }
    expect(parsePost(titled, stage()).provided).toBe(false)
  })

  it("keeps a description in HTML as HTML", () => {
    expect(parsePost({ ...answer, contentType: "html" }, stage()).format).toBe("html")
  })

  it("leaves a referendum that shows a discussion post to Subsquare", () => {
    // As Subsquare answers for Polkadot 1957 and Fellowship 686.
    const linked = { ...answer, refToPost: { postType: "post", dataSource: "sima" } }
    expect(() => parsePost(linked, stage())).toThrow("discussion post")
  })

  it("expects a referendum of the body of the stage", () => {
    expect(() => parsePost(answer, fellowship({ index: 1977 }))).toThrow("other than a referendum")
  })

  it("matches the submitter in any address format", () => {
    expect(() => parsePost({ ...answer, proposer: ALICE }, stage())).not.toThrow()
  })

  it("refuses an answer that does not match the chain", () => {
    expect(() => parsePost({ ...answer, referendumIndex: 1976 }, stage())).toThrow(
      "different referendum",
    )
    const other = { ...answer.refToPost, referendumIndex: 1976 }
    expect(() => parsePost({ ...answer, refToPost: other }, stage())).toThrow(
      "different referendum",
    )
    expect(() => parsePost({ ...answer, proposer: BOB }, stage())).toThrow("different submitter")
    const unplaced = { ...answer.refToPost, indexer: {} }
    expect(() => parsePost({ ...answer, refToPost: unplaced }, stage())).toThrow("in which block")
    expect(() => parsePost(null, stage())).toThrow()
  })
})

describe("talking to Subsquare", () => {
  it("knows a referendum that Subsquare does not list yet", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"message":"Post not found"}', { status: 404 })),
    )
    await expect(loadPost(stage())).resolves.toBeNull()
  })

  it("passes on what Subsquare says, on one line", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"message":"Bad\\nsignature\\u202e"}', { status: 400 })),
    )
    const message = contextMessage(
      stage(),
      1,
      { title: "T", content: "", format: "markdown" as const },
      0,
      null,
    )
    await expect(sendContext(stage(), message, ALICE, "0x00", "talisman")).rejects.toThrow(
      /^Subsquare answered 400 to the new title and description: Bad signature$/,
    )
  })

  it("posts the message, the signer, the signature, and the wallet", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}"))
    vi.stubGlobal("fetch", fetch)
    const message = contextMessage(
      fellowship(),
      10278074,
      { title: "T", content: "", format: "markdown" as const },
      5,
      null,
    )
    await sendContext(fellowship(), message, ALICE, "0xabcd", "polkadot-js")
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe("https://collectives-api.subsquare.io/sima/fellowship/referenda")
    expect(init?.method).toBe("POST")
    expect(JSON.parse(String(init?.body))).toEqual({
      entity: message,
      address: ALICE_POLKADOT,
      signature: "0xabcd",
      signerWallet: "polkadot-js",
    })
  })
})

describe("contextMessage", () => {
  it("writes the action as Subsquare does, field for field and in order", () => {
    const message = contextMessage(
      fellowship(),
      10278074,
      { title: "Title", content: "Body", format: "markdown" as const },
      1765000000000,
      null,
    )
    const json =
      '{"action":"provide_context","indexer":{"pallet":"fellowshipReferenda",' +
      '"object":"referendumInfoFor","proposed_height":10278074,"id":699},"title":"Title",' +
      '"content":"Body","content_format":"subsquare_md","timestamp":1765000000000}'
    expect(JSON.stringify(message)).toBe(json)
    expect(signedBytes(message)).toEqual(new TextEncoder().encode(json))
  })

  it("says when the description is HTML", () => {
    const html = { title: "T", content: "<p>Body</p>", format: "html" as const }
    expect(contextMessage(stage(), 1, html, 0, null).content_format).toBe("HTML")
  })

  it("names the submitter as real when a proxy signs", () => {
    const message = contextMessage(
      fellowship(),
      1,
      { title: "T", content: "", format: "markdown" as const },
      0,
      ALICE,
    )
    expect(message.real).toEqual({ address: ALICE_POLKADOT, section: "proxy" })
    expect(
      JSON.stringify(message).endsWith(
        ',"real":{"address":"' + ALICE_POLKADOT + '","section":"proxy"}}',
      ),
    ).toBe(true)
    expect(
      contextMessage(stage(), 1, { title: "T", content: "", format: "markdown" as const }, 0, null)
        .indexer.pallet,
    ).toBe("referenda")
  })
})

describe("contextSigner", () => {
  const proxy = { delegate: BOB, real: ALICE, proxyType: { type: "Any" }, notesPreimage: true }

  it("lets the submitter sign, in any address format", () => {
    expect(contextSigner(stage(), ALICE, [])).toEqual({ proxy: null })
    expect(contextSigner(stage(), BOB, [])).toBeNull()
  })

  it("lets a proxy of the submitter sign on a Fellowship referendum only", () => {
    const proxies = [proxy] as never[]
    expect(contextSigner(fellowship(), BOB, proxies)).toEqual({ proxy })
    expect(contextSigner(stage(), BOB, proxies)).toBeNull()
    expect(contextSigner(fellowship({ submitter: BOB }), ALICE, proxies)).toBeNull()
  })
})

describe("contextTemplate", () => {
  const release = (tag: string, hashes: string[]) => ({
    tag_name: tag,
    body: hashes.map((h) => `🗳️ Blake2-256 hash:        ${h}\n`).join(""),
  })
  const upgrade = async () => {
    const tree = await decodeCall({ id: "assetHub" }, fromHex(fixtures.polkadotOpen1973))
    const call = tree.name === "dispatch_whitelisted_call_with_preimage" ? tree.children[0] : tree
    const open = stage({ index: 1973 })
    const fellows = fellowship({ index: 681 })
    const proposal = makeProposal({
      network: "polkadot",
      open,
      fellowship: fellows,
      whitelist: { hash: "0x" + "00".repeat(32), whitelisted: false },
      call,
    })
    const hashes = parseReleaseHashes([
      release(
        "v2.6.0",
        proposal.upgrades.map((u) => u.codeHash),
      ),
    ])
    return { proposal, hashes }
  }

  it("describes the public referendum of a system upgrade", async () => {
    const { proposal, hashes } = await upgrade()
    expect(contextTemplate(proposal, proposal.open!, hashes)).toEqual({
      title: "[Whitelisted Caller] Referendum #1973 - System Upgrade Polkadot v2.6.0",
      content:
        "Update the network to [release v2.6.0]" +
        "(https://github.com/polkadot-fellows/runtimes/releases/tag/v2.6.0) from the Polkadot " +
        "Technical Fellowship. See the release notes for details on this release.",
      format: "markdown",
    })
  })

  it("describes the Fellowship referendum that whitelists it, with a link to it", async () => {
    const { proposal, hashes } = await upgrade()
    expect(contextTemplate(proposal, proposal.fellowship!, hashes)).toEqual({
      title: "[Fellows] Referendum #681 - Whitelist System Upgrade Polkadot v2.6.0",
      content:
        "Fellowship referendum to whitelist " +
        "[system upgrade to v2.6.0](https://polkadot.subsquare.io/referenda/1973).",
      format: "markdown",
    })
  })

  it("has none for what it cannot name with certainty", async () => {
    const { proposal, hashes } = await upgrade()
    // No release found for the runtimes.
    expect(contextTemplate(proposal, proposal.open!, {})).toBeNull()
    // Only some chains of the network are upgraded.
    const partial = { ...proposal, upgrades: proposal.upgrades.slice(0, 2) }
    expect(contextTemplate(partial, partial.open!, hashes)).toBeNull()
    // The Fellowship referendum does more than whitelist the call.
    const extra = { ...proposal, fellowshipExtra: 1 }
    expect(contextTemplate(extra, extra.fellowship!, hashes)).toBeNull()
    // A Fellowship referendum without its public one.
    const alone = { ...proposal, open: undefined }
    expect(contextTemplate(alone, alone.fellowship!, hashes)).toBeNull()
  })
})
