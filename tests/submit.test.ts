import { describe, expect, it } from "vitest"
import type { FellowshipActor } from "../src/actor"
import { DEFAULT_GROUPS, withProposed } from "../src/gov/groups"
import type { Proposal, Snapshot } from "../src/gov/load"
import { PUBLIC_TRACKS, WHITELISTED_CALLER } from "../src/gov/tracks"
import type { AccountStatus } from "../src/gov/votes"
import {
  fellowshipBlock,
  fellowshipFlowKey,
  openAnchors,
  publicBlock,
  publicFlowKey,
  whitelistKey,
} from "../src/ui/submit"

const HASH = `0x${"ab".repeat(32)}`
const ROOT = PUBLIC_TRACKS.find((t) => t.name === "root")!
const DOT = 10_000_000_000n

const snapshot = (changes: Partial<Snapshot> = {}): Snapshot => ({
  proposals: [],
  fellowshipUncertain: false,
  ended: [],
  unreachable: [],
  pending: [],
  groups: DEFAULT_GROUPS,
  linked: null,
  tracks: [],
  loadedAt: 0,
  ...changes,
})
const status = (changes: Partial<AccountStatus> = {}): AccountStatus => ({
  address: "account",
  rank: null,
  balance: { polkadot: 0n, kusama: 0n },
  free: { assetHub: 10n * DOT, collectives: 0n, kusamaAssetHub: 0n },
  votes: {},
  unread: [],
  ...changes,
})
const proposal = (parts: object) => ({ network: "polkadot", ...parts }) as Proposal
const actor = (rank: number | null, proxy = false) =>
  ({ status: status({ rank }), proxy: proxy ? { real: "member" } : null }) as FellowshipActor

describe("the keys of flows", () => {
  it("differ by network for the same call, which each network whitelists by itself", () => {
    const polkadot = fellowshipFlowKey(whitelistKey("polkadot", HASH))
    const kusama = fellowshipFlowKey(whitelistKey("kusama", HASH))
    expect(polkadot).not.toBe(kusama)
    expect(publicFlowKey("polkadot", ROOT, HASH)).not.toBe(publicFlowKey("kusama", ROOT, HASH))
  })

  it("differ by track for the same call", () => {
    const keys = PUBLIC_TRACKS.map((track) => publicFlowKey("polkadot", track, HASH))
    expect(new Set(keys).size).toBe(PUBLIC_TRACKS.length)
  })

  it("name one Fellowship referendum apart from a batch that includes it", () => {
    const one = whitelistKey("polkadot", HASH)
    const other = whitelistKey("kusama", HASH)
    expect(fellowshipFlowKey(one)).toBe(`fellowship:polkadot:${HASH}`)
    expect(fellowshipFlowKey(one, other)).not.toBe(fellowshipFlowKey(one))
  })
})

describe("publicBlock", () => {
  const block = (
    parts: {
      existing?: Proposal
      snapshot?: Snapshot
      status?: AccountStatus
      network?: "polkadot" | "kusama"
    } = {},
  ) =>
    publicBlock(
      parts.network ?? "polkadot",
      WHITELISTED_CALLER,
      parts.existing,
      parts.snapshot ?? snapshot(),
      parts.status ?? status(),
      DOT,
    )

  it("lets an account that can pay open a referendum that is not open", () => {
    expect(block()).toBeNull()
    // Without a wallet nothing is known of the account, and nothing stands in the way yet.
    expect(publicBlock("polkadot", ROOT, undefined, snapshot(), undefined, DOT)).toBeNull()
  })

  it("says that the referendum is open already, if it is on the same track", () => {
    const onTrack = proposal({ open: { trackId: WHITELISTED_CALLER.id, index: 12 } })
    expect(block({ existing: onTrack })).toBe("Already open as public referendum #12.")
    const elsewhere = proposal({ open: { trackId: ROOT.id, index: 13 } })
    expect(block({ existing: elsewhere })).toBeNull()
    expect(block({ existing: proposal({ fellowship: { index: 3 } }) })).toBeNull()
  })

  it("does not conclude that it is not open while the network is not read", () => {
    expect(block({ snapshot: snapshot({ pending: ["kusama"] }), network: "kusama" })).toContain(
      "the referenda of Kusama are not read yet",
    )
    expect(block({ snapshot: snapshot({ unreachable: ["kusama"] }), network: "kusama" })).toContain(
      "are not read yet",
    )
    expect(block({ snapshot: snapshot({ pending: ["kusama"] }) })).toBeNull()
  })

  it("does not conclude that it is not open while its track is not read", () => {
    const treasurer = PUBLIC_TRACKS.find((t) => t.name === "treasurer")!
    const on = (groups: Snapshot["groups"]) =>
      publicBlock("polkadot", treasurer, undefined, snapshot({ groups }), status(), DOT)
    expect(on(DEFAULT_GROUPS)).toBe(
      "Cannot tell whether this referendum is already open until the referenda on the " +
        "Treasurer track are read.",
    )
    // Read because its group is on, or because a referendum was built on it.
    expect(on(new Set(["treasury"]))).toBeNull()
    expect(on(withProposed(DEFAULT_GROUPS, [treasurer.id]))).toBeNull()
    // A referendum that is known to be open says so, whatever was read.
    const open = proposal({ open: { trackId: treasurer.id, index: 9 } })
    expect(publicBlock("polkadot", treasurer, open, snapshot(), status(), DOT)).toBe(
      "Already open as public referendum #9.",
    )
    // The wizard's track is read whatever is switched on.
    expect(block({ snapshot: snapshot({ groups: new Set() }) })).toBeNull()
    expect(
      publicBlock("polkadot", ROOT, undefined, snapshot({ groups: new Set() }), status(), DOT),
    ).toContain("until the referenda on the Root track are read")
  })

  it("says when the balance is unknown or too low for the submission deposit", () => {
    expect(block({ status: status({ unread: ["polkadot"] }) })).toContain("Unable to read")
    const poor = status({ free: { assetHub: DOT - 1n, collectives: 0n, kusamaAssetHub: 0n } })
    expect(block({ status: poor })).toContain("Needs 1 DOT free on Asset Hub")
    const exact = status({ free: { assetHub: DOT, collectives: 0n, kusamaAssetHub: 0n } })
    expect(block({ status: exact })).toBeNull()
    expect(block({ status: status(), network: "kusama" })).toContain("on Kusama Asset Hub")
  })
})

describe("openAnchors", () => {
  it("names the referenda that a step would say are open already", () => {
    const both = proposal({
      fellowship: { network: "polkadot", body: "fellowship", index: 3 },
      open: { network: "polkadot", body: "open", trackId: WHITELISTED_CALLER.id, index: 12 },
    })
    expect(openAnchors(both, WHITELISTED_CALLER)).toEqual({
      fellowship: "fellowship-3",
      open: "polkadot-12",
    })
    // A public referendum on another track does not block the step, so it gets no link.
    expect(openAnchors(both, ROOT).open).toBeUndefined()
    expect(publicBlock("polkadot", ROOT, both, snapshot(), status(), DOT)).toBeNull()
  })

  it("names nothing when nothing is open", () => {
    expect(openAnchors(undefined, WHITELISTED_CALLER)).toEqual({})
    const kusama = proposal({
      network: "kusama",
      open: { network: "kusama", body: "open", trackId: ROOT.id, index: 7 },
    })
    expect(openAnchors(kusama, ROOT)).toEqual({ open: "kusama-7" })
  })
})

describe("fellowshipBlock", () => {
  it("lets a member of rank three or higher open a referendum that is not open", () => {
    expect(fellowshipBlock(undefined, actor(3), snapshot(), false)).toBeNull()
    expect(fellowshipBlock(undefined, actor(3, true), snapshot(), false)).toBeNull()
    // Before the account is read, nothing is known to stand in the way.
    expect(fellowshipBlock(undefined, null, snapshot(), false)).toBeNull()
  })

  it("says that the referendum is open, sent, or not needed", () => {
    const open = proposal({ fellowship: { index: 5 }, whitelist: { hash: HASH } })
    expect(fellowshipBlock(open, actor(3), snapshot(), false)).toBe(
      "Already open as Fellowship referendum #5.",
    )
    expect(fellowshipBlock(undefined, actor(3), snapshot(), true)).toContain("Submitted from")
    const done = proposal({ whitelist: { hash: HASH, whitelisted: true } })
    expect(fellowshipBlock(done, actor(3), snapshot(), false)).toContain("already whitelisted")
    const unread = proposal({ whitelist: { hash: HASH, whitelisted: null } })
    expect(fellowshipBlock(unread, actor(3), snapshot(), false)).toContain("could not be read")
  })

  it("does not conclude that none is open while one could not be read in full", () => {
    const uncertain = snapshot({ fellowshipUncertain: true })
    expect(fellowshipBlock(undefined, actor(3), uncertain, false)).toContain("Cannot tell")
  })

  it("says whose rank is too low", () => {
    expect(fellowshipBlock(undefined, actor(null), snapshot(), false)).toContain("is not a member")
    expect(fellowshipBlock(undefined, actor(2), snapshot(), false)).toContain(
      "The selected account has rank 2.",
    )
    expect(fellowshipBlock(undefined, actor(2, true), snapshot(), false)).toContain(
      "The member that the selected account acts for has rank 2.",
    )
  })
})
