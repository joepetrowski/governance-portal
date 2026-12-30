// What `loadSnapshot` reads for the groups of tracks that are on, against stand-ins for the
// chains: which public referenda become proposals, and that the Fellowship's all do.

import { fromHex } from "polkadot-api/utils"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { TrackGroupId } from "../src/gov/groups"
import { encodeCallData } from "./offline"

const WHO = "15DCWHQknBjc5YPFoVj8Pn2KoqrqYywJJ95BYNYJ4Fj3NLqz"
// `System.remark` with one byte, which the first pallet and call of each chain are.
const REMARK = fromHex("0x0000042a")
const NOW = 30_000_000

const linear = (ceil: number, floor: number) =>
  ({ type: "LinearDecreasing", value: { length: 1e9, floor, ceil } }) as const
const track = (name: string) => ({
  name,
  prepare_period: 150,
  decision_period: 200_000,
  confirm_period: 150,
  decision_deposit: 50n,
  min_approval: linear(1e9, 5e8),
  min_support: linear(5e8, 0),
})
const ongoing = (trackId: number, tally: object, call = REMARK) => ({
  type: "Ongoing",
  value: {
    track: trackId,
    proposal: { type: "Inline" as const, value: call },
    submitted: NOW - 1_000,
    submission_deposit: { who: WHO },
    decision_deposit: undefined,
    deciding: undefined,
    in_queue: false,
    tally,
  },
})
const open = (trackId: number) => ongoing(trackId, { ayes: 1n, nays: 0n, support: 1n })
const ended = (at: number) => ({ type: "Rejected", value: [at, undefined, undefined] })

const fake = vi.hoisted(() => ({
  /** The public referenda of each network, by index. */
  referenda: {} as Record<string, unknown[]>,
  /** The tracks of each network's public referenda, by ID. */
  tracks: [] as [number, object][],
  /** The Fellowship's referenda and tracks. */
  fellowship: [] as { keyArgs: [number]; value: unknown }[],
  fellowshipTracks: [] as [number, object][],
  /** The indexes of the public referenda that were read, by network. */
  reads: {} as Record<string, number[]>,
  /** Reads the evidence of the members with the given addresses, as the chain gives it. */
  evidence: async (_members: string[]): Promise<unknown[]> => {
    throw new Error("No evidence was to be read")
  },
}))

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
  warmClient: () => {},
  getClient: () => ({ getFinalizedBlock: async () => ({ number: NOW }) }),
  assetHubApi: (network: string) => ({
    constants: {
      Referenda: { Tracks: async () => fake.tracks, UndecidingTimeout: async () => 201_600 },
    },
    query: {
      ParachainSystem: { LastRelayChainBlockNumber: { getValue: async () => NOW } },
      Balances: {
        TotalIssuance: { getValue: async () => 1_000n },
        InactiveIssuance: { getValue: async () => 0n },
      },
      Referenda: {
        ReferendumCount: { getValue: async () => fake.referenda[network].length },
        DecidingCount: { getEntries: async () => [] },
        TrackQueue: { getEntries: async () => [] },
        ReferendumInfoFor: {
          getValues: async (keys: [number][]) => {
            fake.reads[network].push(...keys.map(([index]) => index))
            return keys.map(([index]) => fake.referenda[network][index])
          },
        },
      },
      Whitelist: { WhitelistedCall: { getValue: async () => undefined } },
    },
  }),
  collectivesApi: () => ({
    constants: { FellowshipReferenda: { Tracks: async () => fake.fellowshipTracks } },
    query: {
      FellowshipReferenda: { ReferendumInfoFor: { getEntries: async () => fake.fellowship } },
      FellowshipCollective: { MemberCount: { getEntries: async () => [] } },
      FellowshipCore: {
        MemberEvidence: {
          getValues: (keys: [string][]) => fake.evidence(keys.map(([who]) => who)),
        },
      },
    },
  }),
}))

const { loadSnapshot } = await import("../src/gov/load")
const { withProposed } = await import("../src/gov/groups")
const on = (...ids: TrackGroupId[]) => new Set(ids)

/** The referenda of a snapshot, as "polkadot-3 on root", in the order of their indexes. */
const shownIn = (snapshot: Awaited<ReturnType<typeof loadSnapshot>>) =>
  snapshot.proposals
    .flatMap((p) => [p.open, p.fellowship])
    .filter((stage) => !!stage)
    .sort((a, b) => a.body.localeCompare(b.body) || a.index - b.index)
    .map((s) => `${s.body === "open" ? s.network : "fellowship"}-${s.index} on ${s.track}`)

beforeEach(() => {
  fake.tracks = [
    [0, track("root")],
    [1, track("whitelisted_caller")],
    [2, track("wish_for_change")],
    [10, track("staking_admin")],
    [11, track("treasurer")],
    [14, track("general_admin")],
    [33, track("medium_spender")],
    [50, track("a_new_track")],
  ]
  // Index 0 ended long ago, so that the scan stops there. The others are one to a track.
  fake.referenda = {
    polkadot: [
      ended(1),
      open(0),
      open(2),
      open(10),
      open(11),
      open(14),
      open(33),
      open(50),
      open(1),
    ],
    kusama: [ended(1), open(14)],
  }
  fake.reads = { polkadot: [], kusama: [] }
  fake.fellowshipTracks = [
    [3, track("fellows")],
    [22, track("promote to II Dan")],
    [42, track("kill switch responders")],
  ]
  fake.fellowship = [3, 22, 42].map((trackId, i) => ({
    keyArgs: [i + 700],
    value: ongoing(trackId, { bare_ayes: 1, ayes: 1, nays: 0 }),
  }))
})

describe("loadSnapshot", () => {
  const FELLOWSHIP = [
    "fellowship-700 on fellows",
    "fellowship-701 on promote to II Dan",
    "fellowship-702 on kill switch responders",
  ]

  it("reads Whitelisted Caller and the tracks in no group, whatever is on", async () => {
    const snapshot = await loadSnapshot(undefined, on())
    expect(shownIn(snapshot)).toEqual([
      ...FELLOWSHIP,
      "polkadot-7 on a new track",
      "polkadot-8 on whitelisted caller",
    ])
    expect([...snapshot.groups]).toEqual([])
    expect(snapshot.linked).toBeNull()
    // Every track that the chains have is in it, read or not.
    expect(snapshot.tracks).toContainEqual({
      body: "open",
      network: "kusama",
      id: 33,
      name: "medium spender",
    })
    expect(snapshot.tracks).toContainEqual({
      body: "fellowship",
      network: "polkadot",
      id: 22,
      name: "promote to II Dan",
    })
    expect(snapshot.tracks).toHaveLength(8 + 8 + 3)
  })

  describe("of a referendum that promotes a member", () => {
    const EVIDENCE = new TextEncoder().encode("An argument")
    const promote = (rank: number) =>
      encodeCallData("collectives", {
        type: "FellowshipCore",
        value: { type: "promote", value: { who: WHO, to_rank: rank } },
      })
    const promotion = async () =>
      (await loadSnapshot(undefined, on())).proposals.find((p) => p.fellowship?.index === 701)!

    beforeEach(() => {
      fake.fellowship[1].value = ongoing(22, { bare_ayes: 1, ayes: 1, nays: 0 }, promote(2))
    })

    it("says what it decides, and reads the evidence of its member", async () => {
      const asked: string[][] = []
      fake.evidence = async (members) => {
        asked.push(members)
        return [[{ type: "Promotion" }, EVIDENCE]]
      }
      const proposal = await promotion()
      expect(proposal.title).toBe(`Promote ${WHO} to Rank II`)
      expect(proposal.decision).toEqual({ kind: "promote", who: WHO, rank: 2 })
      expect(proposal.evidence).toEqual({ wish: "Promotion", bytes: EVIDENCE })
      // The evidence is read once, for the one referendum that decides on a member.
      expect(asked).toEqual([[WHO]])
    })

    it("gives each of two referenda the evidence of its own member", async () => {
      const OTHER = "16JskuojL6mSp6HNcjiHYa9jqksWbLD8L9YGWU1ppiPWQ9sa"
      const retain = encodeCallData("collectives", {
        type: "FellowshipCore",
        value: { type: "approve", value: { who: OTHER, at_rank: 1 } },
      })
      fake.fellowshipTracks.push([11, track("retain at I Dan")])
      fake.fellowship.push({
        keyArgs: [703],
        value: ongoing(11, { bare_ayes: 1, ayes: 1, nays: 0 }, retain),
      })
      const OTHERS = new TextEncoder().encode("Another argument")
      const record: Record<string, unknown> = {
        [WHO]: [{ type: "Promotion" }, EVIDENCE],
        [OTHER]: [{ type: "Retention" }, OTHERS],
      }
      fake.evidence = async (members) => members.map((member) => record[member])
      const { proposals } = await loadSnapshot(undefined, on())
      const of = (index: number) => proposals.find((p) => p.fellowship?.index === index)!
      expect(of(701).decision?.who).toBe(WHO)
      expect(of(701).evidence).toEqual({ wish: "Promotion", bytes: EVIDENCE })
      expect(of(703).decision).toEqual({ kind: "retain", who: OTHER, rank: 1 })
      expect(of(703).evidence).toEqual({ wish: "Retention", bytes: OTHERS })
      // A referendum that decides on no member has none.
      expect("evidence" in of(700)).toBe(false)
    })

    it("goes without the evidence when the read does not come back", async () => {
      vi.useFakeTimers()
      try {
        fake.evidence = () => new Promise(() => {})
        const loading = promotion()
        await vi.advanceTimersByTimeAsync(60_000)
        const proposal = await loading
        expect(proposal.decision).toEqual({ kind: "promote", who: WHO, rank: 2 })
        expect("evidence" in proposal).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it("says that the member has no evidence on record", async () => {
      fake.evidence = async () => [undefined]
      expect((await promotion()).evidence).toBeNull()
    })

    it("goes without the evidence when it cannot be read", async () => {
      fake.evidence = async () => {
        throw new Error("Unreachable")
      }
      const proposal = await promotion()
      expect(proposal.decision).toEqual({ kind: "promote", who: WHO, rank: 2 })
      expect("evidence" in proposal).toBe(false)
    })

    it("reads no evidence when the track may not promote to the rank", async () => {
      fake.fellowship[1].value = ongoing(22, { bare_ayes: 1, ayes: 1, nays: 0 }, promote(3))
      let reads = 0
      fake.evidence = async () => {
        reads += 1
        return [[{ type: "Promotion" }, EVIDENCE]]
      }
      const proposal = await promotion()
      expect(proposal.title).toBe("`FellowshipCore.promote` on Collectives")
      expect(proposal.decision).toBeUndefined()
      expect("evidence" in proposal).toBe(false)
      expect(reads).toBe(0)
    })
  })

  it("reads the tracks of each group that is on", async () => {
    expect(shownIn(await loadSnapshot(undefined, on("core")))).toContain(
      "polkadot-2 on wish for change",
    )
    const admin = shownIn(await loadSnapshot(undefined, on("admin")))
    expect(admin).toContain("polkadot-5 on general admin")
    expect(admin).toContain("kusama-1 on general admin")
    expect(admin).not.toContain("polkadot-4 on treasurer")
    const treasury = shownIn(await loadSnapshot(undefined, on("treasury")))
    expect(treasury).toContain("polkadot-4 on treasurer")
    expect(treasury).toContain("polkadot-6 on medium spender")
    expect(treasury).not.toContain("polkadot-5 on general admin")
    expect(treasury).not.toContain("kusama-1 on general admin")
  })

  it("reads the group of a track that a referendum was built on", async () => {
    // Staking Admin and Treasurer, with every switch off.
    const enabled = withProposed(on(), [10, 11])
    const snapshot = await loadSnapshot(undefined, enabled)
    expect([...snapshot.groups].sort()).toEqual(["admin", "treasury"])
    expect(shownIn(snapshot)).toEqual(
      expect.arrayContaining([
        "polkadot-3 on staking admin",
        "polkadot-4 on treasurer",
        "polkadot-5 on general admin",
        "kusama-1 on general admin",
      ]),
    )
    expect(shownIn(snapshot)).not.toContain("polkadot-1 on root")
    expect(shownIn(await loadSnapshot(undefined, withProposed(on(), [0])))).toContain(
      "polkadot-1 on root",
    )
  })

  it("reads every Fellowship referendum, whatever is on", async () => {
    for (const enabled of [on(), on("fellows"), on("core", "admin", "treasury")])
      expect(shownIn(await loadSnapshot(undefined, enabled))).toEqual(
        expect.arrayContaining(FELLOWSHIP),
      )
  })

  it("reads the public referendum that a link names, whatever its track", async () => {
    const snapshot = await loadSnapshot(undefined, on(), "polkadot-6")
    expect(shownIn(snapshot)).toContain("polkadot-6 on medium spender")
    expect(shownIn(snapshot)).not.toContain("polkadot-4 on treasurer")
    expect(snapshot.linked).toBe("polkadot-6")
    // On the other network, the index is another referendum.
    expect(shownIn(snapshot)).not.toContain("kusama-1 on general admin")
    const kusama = await loadSnapshot(undefined, on(), "kusama-1")
    expect(shownIn(kusama)).toContain("kusama-1 on general admin")
    expect(shownIn(kusama)).not.toContain("polkadot-1 on general admin")
  })

  it("reads a linked referendum that is older than where the scan stops", async () => {
    // Of 200 referenda, all ended long ago but one on a track that is off and one on Whitelisted
    // Caller. The scan stops after the newest 64, so only a read of its own finds the linked one.
    fake.referenda.polkadot = Array.from({ length: 200 }, (_, index) =>
      index === 5 ? open(33) : index === 190 ? open(1) : ended(1),
    )
    expect(shownIn(await loadSnapshot(undefined, on()))).not.toContain(
      "polkadot-5 on medium spender",
    )
    expect(fake.reads.polkadot).toHaveLength(64)
    expect(fake.reads.polkadot).not.toContain(5)

    fake.reads.polkadot = []
    const snapshot = await loadSnapshot(undefined, on(), "polkadot-5")
    expect(shownIn(snapshot)).toEqual(
      expect.arrayContaining([
        "polkadot-5 on medium spender",
        "polkadot-190 on whitelisted caller",
      ]),
    )
    expect(fake.reads.polkadot).toHaveLength(65)
    expect(fake.reads.polkadot).toContain(5)
  })

  it("takes a link in any spelling of its index", async () => {
    expect((await loadSnapshot(undefined, on(), "polkadot-06")).linked).toBe("polkadot-6")
  })

  it("makes nothing of a link to what has ended, is not there, or is not public", async () => {
    for (const linked of ["polkadot-0", "polkadot-999", "fellowship-6", "not-an-anchor"]) {
      const snapshot = await loadSnapshot(undefined, on(), linked)
      expect(shownIn(snapshot), linked).toEqual([
        ...FELLOWSHIP,
        "polkadot-7 on a new track",
        "polkadot-8 on whitelisted caller",
      ])
    }
    expect((await loadSnapshot(undefined, on(), "fellowship-6")).linked).toBeNull()
    expect((await loadSnapshot(undefined, on(), "not-an-anchor")).linked).toBeNull()
  })

  it("leaves out the networks that it is not asked for", async () => {
    const snapshot = await loadSnapshot(["polkadot"], on("admin"))
    expect(snapshot.pending).toEqual(["kusama"])
    expect(fake.reads.kusama).toEqual([])
    expect(shownIn(snapshot)).not.toContain("kusama-1 on general admin")
  })
})
