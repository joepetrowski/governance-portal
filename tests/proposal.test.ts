import { fromHex } from "polkadot-api/utils"
import { describe, expect, it, vi } from "vitest"
import fixtures from "./fixtures.json"

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
}))

const { decodeCall } = await import("../src/gov/decode")
const {
  chainInTitle,
  describeCall,
  effectsBesidesWhitelist,
  fellowshipMinRank,
  makeProposal,
  parseAnchor,
  whitelistTitle,
} = await import("../src/gov/load")
const { parseReleaseHashes, upgradeVersion } = await import("../src/gov/versions")

const proposalOf = async (hex: string, chain: "assetHub" | "kusamaAssetHub" = "assetHub") => {
  const tree = await decodeCall({ id: chain }, fromHex(hex))
  // What a card shows for a whitelisted call is the call inside the whitelist dispatch.
  const call = tree.name === "dispatch_whitelisted_call_with_preimage" ? tree.children[0] : tree
  return makeProposal({ network: chain === "assetHub" ? "polkadot" : "kusama", call })
}

describe("proposal titles", () => {
  it("names a plain upgrade by its chains", async () => {
    const proposal = await proposalOf(fixtures.polkadotOpen1973)
    expect(proposal.title).toBe("Runtime Upgrade of 7 Chains")
    expect(proposal.kind).toBe("upgrade")
    expect(proposal.otherEffects).toBe(0)
    expect(proposal.upgrades).toHaveLength(7)
    expect(proposal.upgrades.every((u) => !u.unchecked)).toBe(true)
  })

  it("says so when an upgrade does something else as well", async () => {
    const proposal = await proposalOf(fixtures.craftedUpgradeWithTransfer)
    expect(proposal.title).toBe("Runtime Upgrade of Asset Hub and 1 Other Call")
    expect(proposal.otherEffects).toBe(1)
  })

  it("marks an upgrade that skips the version checks", async () => {
    const proposal = await proposalOf(fixtures.craftedUncheckedUpgrade)
    expect(proposal.upgrades).toEqual([
      { chain: "Asset Hub", codeHash: "0x" + "22".repeat(32), unchecked: true },
    ])
  })

  it("names other proposals by what they do and where", async () => {
    const proposal = await proposalOf(fixtures.polkadotOpen1972)
    expect(proposal.title).toBe(
      "`Staking.set_validator_count`, `Dap.set_budget_allocation`, and 2 More on Asset Hub and " +
        "Relay Chain",
    )
    const xcm = await proposalOf(fixtures.craftedXcmWithAppendix)
    expect(xcm.title).toBe("`System.remark` and XCM `DepositAsset` on Relay Chain")
  })
})

describe("titles", () => {
  it("are in title case, with the names of chains as they are", () => {
    expect(chainInTitle("Asset Hub")).toBe("Asset Hub")
    expect(chainInTitle("Kusama Asset Hub")).toBe("Kusama Asset Hub")
    expect(chainInTitle("Polkadot parachain 2000")).toBe("Polkadot Parachain 2000")
    expect(chainInTitle("an unrecognized location")).toBe("an Unrecognized Location")
    expect(chainInTitle("a chain of Ethereum")).toBe("a Chain of Ethereum")
    // A word with a capital or a digit in it is a name, and stays as it is.
    expect(chainInTitle("a chain of byGenesis 0xab")).toBe("a Chain of byGenesis 0xab")
    expect(whitelistTitle({ id: "assetHub" })).toBe("Whitelist a Call on Asset Hub")
    expect(whitelistTitle({ external: "Kusama parachain 3000" })).toBe(
      "Whitelist a Call on Kusama Parachain 3000",
    )
    expect(describeCall(null)).toBe("Proposal Not Available")
  })

  it("name a call that could not be decoded by where it is", async () => {
    const undecoded = await decodeCall({ external: "Polkadot parachain 2000" }, new Uint8Array(1))
    expect(describeCall(undecoded)).toBe("Undecoded Call")
    const tree = await decodeCall({ id: "assetHub" }, fromHex(fixtures.craftedTransfer))
    expect(describeCall({ ...tree, children: [undecoded] })).toBe("Call on Polkadot Parachain 2000")
  })
})

describe("upgradeVersion", () => {
  const release = (tag: string, hashes: string[]) => ({
    tag_name: tag,
    body: hashes.map((h) => `## Runtime\n~~~\n🗳️ Blake2-256 hash:        ${h}\n~~~\n`).join(""),
  })

  it("reads hashes from release notes, ignoring tags that are not versions", () => {
    const a = "0x" + "aa".repeat(32)
    const b = "0x" + "bb".repeat(32)
    expect(
      parseReleaseHashes([
        release("v2.6.0", [a]),
        release("nightly", [b]),
        { tag_name: "v2.5.0", body: null },
      ]),
    ).toEqual({ [a]: "v2.6.0" })
  })

  it("names a system upgrade only when every runtime is in one release", async () => {
    const proposal = await proposalOf(fixtures.polkadotOpen1973)
    const hashes = proposal.upgrades.map((u) => u.codeHash)
    const all = parseReleaseHashes([release("v2.6.0", hashes)])
    expect(upgradeVersion(proposal, all)).toEqual({ version: "2.6.0", whole: true })

    const split = parseReleaseHashes([
      release("v2.6.0", hashes.slice(1)),
      release("v2.5.3", hashes.slice(0, 1)),
    ])
    expect(upgradeVersion(proposal, split)).toBeNull()
    expect(upgradeVersion(proposal, parseReleaseHashes([release("v2.6.0", hashes.slice(1))]))).toBe(
      null,
    )
    expect(upgradeVersion(proposal, {})).toBeNull()
  })

  it("does not name an upgrade that does something else, or that skips checks", async () => {
    const mixed = await proposalOf(fixtures.craftedUpgradeWithTransfer)
    const unchecked = await proposalOf(fixtures.craftedUncheckedUpgrade)
    const hashes = { ["0x" + "11".repeat(32)]: "v9.9.9", ["0x" + "22".repeat(32)]: "v9.9.9" }
    expect(upgradeVersion(mixed, hashes)).toBeNull()
    expect(upgradeVersion(unchecked, hashes)).toBeNull()
  })

  it("tells a partial upgrade from a whole one", async () => {
    const proposal = await proposalOf(fixtures.polkadotOpen1973)
    const partial = { ...proposal, upgrades: proposal.upgrades.slice(0, 2) }
    const hashes = parseReleaseHashes([
      release(
        "v2.6.0",
        partial.upgrades.map((u) => u.codeHash),
      ),
    ])
    expect(upgradeVersion(partial, hashes)).toEqual({ version: "2.6.0", whole: false })
  })
})

describe("fellowshipMinRank", () => {
  it("follows the track rules of the Collectives runtime", () => {
    // Tracks 1 to 9 are the voice of that rank.
    expect(fellowshipMinRank(1)).toBe(1)
    expect(fellowshipMinRank(3)).toBe(3)
    // Retention, promotion, and fast promotion need two ranks above the rank decided.
    expect(fellowshipMinRank(13)).toBe(5)
    expect(fellowshipMinRank(23)).toBe(5)
    expect(fellowshipMinRank(32)).toBe(4)
    // The kill switch tracks of runtime 2.8.0 need rank 3, whatever their ID ends in.
    for (const track of [41, 42, 43]) expect(fellowshipMinRank(track)).toBe(3)
  })
})

describe("effectsBesidesWhitelist", () => {
  // The hash that Fellowship referendum 681 whitelists on Polkadot Asset Hub.
  const HASH = "0x680f831072c8c3b77dd52407f095e4f2254568ff5b6ba1fd13766f8f1ba981ed"

  it("is zero for a Fellowship referendum that only whitelists the call", async () => {
    const call = await decodeCall({ id: "collectives" }, fromHex(fixtures.fellowship681))
    expect(effectsBesidesWhitelist(call, "polkadot", HASH)).toBe(0)
    expect(effectsBesidesWhitelist(null, "polkadot", HASH)).toBe(0)
  })

  it("counts a whitelist of another hash, or on another network", async () => {
    const call = await decodeCall({ id: "collectives" }, fromHex(fixtures.fellowship681))
    expect(effectsBesidesWhitelist(call, "polkadot", `0x${"00".repeat(32)}`)).toBe(1)
    expect(effectsBesidesWhitelist(call, "kusama", HASH)).toBe(1)
  })

  it("counts everything that is not the whitelist", async () => {
    const batch = await decodeCall({ id: "assetHub" }, fromHex(fixtures.craftedUpgradeWithTransfer))
    expect(effectsBesidesWhitelist(batch, "polkadot", HASH)).toBe(2)
  })
})

describe("parseAnchor", () => {
  it("reads a network or the Fellowship, and an index", () => {
    expect(parseAnchor("polkadot-1973")).toEqual({ where: "polkadot", index: 1973 })
    expect(parseAnchor("kusama-679")).toEqual({ where: "kusama", index: 679 })
    expect(parseAnchor("fellowship-681")).toEqual({ where: "fellowship", index: 681 })
    // An index with leading zeros names the same referendum.
    expect(parseAnchor("polkadot-01973")).toEqual({ where: "polkadot", index: 1973 })
  })

  it("rejects anything else that the address of the page may hold", () => {
    for (const text of ["", "polkadot", "polkadot-", "westend-1", "polkadot-1x", "polkadot--1"])
      expect(parseAnchor(text)).toBeNull()
  })
})
