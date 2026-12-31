// The groups of tracks that are switched on and off, and what is read and shown for them.

import { readFileSync } from "node:fs"
import { getDynamicBuilder, getLookupFn } from "@polkadot-api/metadata-builders"
import { decAnyMetadata, unifyMetadata } from "@polkadot-api/substrate-bindings"
import { fromHex } from "polkadot-api/utils"
import { describe, expect, it, vi } from "vitest"
import type { CallNode } from "../src/gov/decode"
import type { Body, TrackGroupId, TrackRef } from "../src/gov/groups"
import type { Stage } from "../src/gov/load"
import fixtures from "./fixtures.json"

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
}))

const { decodeCall, walk } = await import("../src/gov/decode")
const {
  ALL_GROUPS,
  covers,
  DEFAULT_GROUPS,
  formatChoices,
  groupOf,
  parseChoices,
  proposalShown,
  readGroups,
  readKey,
  TRACK_GROUPS,
  trackRead,
  trackShown,
  tracksOf,
  trackTitle,
  withProposed,
} = await import("../src/gov/groups")
const { trackName } = await import("../src/gov/load")
const { PUBLIC_TRACKS, WHITELISTED_CALLER } = await import("../src/gov/tracks")

const on = (...ids: TrackGroupId[]) => new Set(ids)
const ALL = ALL_GROUPS

/** The tracks in the bundled metadata of a chain, by ID, with their names. */
function bundledTracks(chain: string, pallet: string): [number, string][] {
  const metadata = unifyMetadata(decAnyMetadata(readFileSync(`.papi/metadata/${chain}.scale`)))
  const constant = metadata.pallets
    .find((p) => p.name === pallet)
    ?.constants.find((c) => c.name === "Tracks")
  if (!constant) throw new Error(`${chain} has no tracks of ${pallet}`)
  const tracks = getDynamicBuilder(getLookupFn(metadata))
    .buildConstant(pallet, "Tracks")
    .dec(constant.value) as [number, { name: string }][]
  return tracks.map(([id, track]) => [id, track.name.replace(/\0+$/, "")])
}

describe("the groups", () => {
  // Every track of the public, by the group that it is expected in. Polkadot has two that Kusama
  // does not.
  const open: Record<string, TrackGroupId> = {
    root: "core",
    whitelisted_caller: "core",
    wish_for_change: "core",
    staking_admin: "admin",
    lease_admin: "admin",
    fellowship_admin: "admin",
    general_admin: "admin",
    auction_admin: "admin",
    technical_maintenance: "admin",
    prosperity_emergency: "admin",
    referendum_canceller: "admin",
    referendum_killer: "admin",
    treasurer: "treasury",
    small_tipper: "treasury",
    big_tipper: "treasury",
    small_spender: "treasury",
    medium_spender: "treasury",
    big_spender: "treasury",
  }

  it("hold every public track in the bundled metadata, as expected", () => {
    for (const chain of ["assetHub", "kusamaAssetHub"]) {
      const tracks = bundledTracks(chain, "Referenda")
      expect(tracks.length, chain).toBeGreaterThan(15)
      for (const [id, name] of tracks)
        expect(groupOf("open", id)?.id, `${chain} ${id} ${name}`).toBe(open[name])
    }
    // Each expected track is on a chain, so that the list above does not outlive a track.
    const names = new Set(bundledTracks("assetHub", "Referenda").map(([, name]) => name))
    expect(Object.keys(open).filter((name) => !names.has(name))).toEqual([])
  })

  it("hold every Fellowship track in the bundled metadata, as expected", () => {
    const tracks = bundledTracks("collectives", "FellowshipReferenda")
    expect(tracks.length).toBe(27)
    for (const [id, name] of tracks) {
      const expected = /^(retain at|promote to|fast promote to) /.test(name)
        ? "members"
        : /^kill switch /.test(name)
          ? "killSwitch"
          : "fellows"
      expect(groupOf("fellowship", id)?.id, `${id} ${name}`).toBe(expected)
    }
    const ranks = tracks.filter(([id]) => groupOf("fellowship", id)?.id === "fellows")
    expect(ranks.map(([, name]) => name)).toEqual(
      expect.arrayContaining(["members", "fellows", "architects"]),
    )
    expect(ranks).toHaveLength(9)
  })

  it("do not share a track, and tell the bodies apart", () => {
    for (const body of ["open", "fellowship"] as Body[])
      for (let id = 0; id < 100; id++)
        expect(
          TRACK_GROUPS.filter((group) => group.body === body && group.has(id)).length,
          `${body} ${id}`,
        ).toBeLessThanOrEqual(1)
    // Track 1 is Whitelisted Caller of the public and Members of the Fellowship.
    expect(groupOf("open", 1)?.id).toBe("core")
    expect(groupOf("fellowship", 1)?.id).toBe("fellows")
    // The Treasurer is among the admin tracks by its ID, and in the Treasury by what it is for.
    expect(groupOf("open", 11)?.id).toBe("treasury")
  })

  it("have a group for the kill switch tracks, and for no track beside them", () => {
    // Runtime 2.8.0 added tracks 41 to 43 to the Fellowship (`fellowship/tracks.rs`).
    const names = new Map(bundledTracks("collectives", "FellowshipReferenda"))
    for (const id of [41, 42, 43]) {
      expect(groupOf("fellowship", id)?.id).toBe("killSwitch")
      expect(names.get(id), `track ${id}`).toMatch(/^kill switch /)
    }
    expect(groupOf("fellowship", 40)).toBeUndefined()
    expect(groupOf("fellowship", 44)).toBeUndefined()
    expect(groupOf("open", 41)).toBeUndefined()
  })

  it("are Core, Fellows, and Kill Switch for a visitor who has not chosen", () => {
    expect([...DEFAULT_GROUPS].sort()).toEqual(["core", "fellows", "killSwitch"])
    expect([...ALL_GROUPS].sort()).toEqual(TRACK_GROUPS.map((group) => group.id).sort())
  })
})

describe("trackShown and trackRead", () => {
  it("show a track when its group is on", () => {
    expect(trackShown("open", 0, on("core"))).toBe(true)
    expect(trackShown("open", 0, on("admin", "treasury"))).toBe(false)
    expect(trackShown("open", 33, on("treasury"))).toBe(true)
    expect(trackShown("fellowship", 3, on("core"))).toBe(false)
    expect(trackShown("fellowship", 23, on("members"))).toBe(true)
  })

  it("always show a track that is in no group", () => {
    for (const body of ["open", "fellowship"] as Body[]) {
      expect(groupOf(body, 50)).toBeUndefined()
      expect(trackShown(body, 50, on())).toBe(true)
    }
    expect(trackRead(50, on())).toBe(true)
  })

  it("read the track that the wizard proposes on, whatever is on", () => {
    expect(trackRead(WHITELISTED_CALLER.id, on())).toBe(true)
    expect(trackRead(WHITELISTED_CALLER.id, on("treasury"))).toBe(true)
    // It is read for the wizard, and shown only with its group.
    expect(trackShown("open", WHITELISTED_CALLER.id, on("treasury"))).toBe(false)
    // No other track that a referendum can be built on is read until one is.
    for (const track of PUBLIC_TRACKS)
      expect(trackRead(track.id, on()), track.name).toBe(track === WHITELISTED_CALLER)
  })

  it("read the group of a track that a referendum was built on", () => {
    expect([...withProposed(on("fellows"), [])]).toEqual(["fellows"])
    expect([...withProposed(on("fellows"), [10, 14, 11])].sort()).toEqual([
      "admin",
      "fellows",
      "treasury",
    ])
    // A track in no group is read in any case, and adds nothing. Neither does Whitelisted
    // Caller, nor a track whose group is on.
    expect([...withProposed(on(), [50])]).toEqual([])
    expect([...withProposed(on(), [WHITELISTED_CALLER.id])]).toEqual([])
    expect([...withProposed(on("admin"), [14])]).toEqual(["admin"])
    expect([...withProposed(on(), [0])]).toEqual(["core"])
    // Every track that a referendum can be built on is read once one is, and its group is not
    // switched on by it.
    const enabled = on("fellows")
    for (const track of PUBLIC_TRACKS)
      expect(trackRead(track.id, withProposed(enabled, [track.id])), track.name).toBe(true)
    expect([...enabled]).toEqual(["fellows"])
  })

  it("read the other public tracks when their group is on", () => {
    expect(trackRead(2, on())).toBe(false)
    expect(trackRead(2, on("core"))).toBe(true)
    expect(trackRead(14, on("core"))).toBe(false)
    expect(trackRead(14, on("admin"))).toBe(true)
    expect(trackRead(30, on("admin"))).toBe(false)
    expect(trackRead(30, on("treasury"))).toBe(true)
    // The groups of the Fellowship do not decide what is read of the public.
    expect(trackRead(14, on("fellows", "members"))).toBe(false)
  })
})

describe("readKey, readGroups, and covers", () => {
  it("name the groups of the public alone, in one order", () => {
    expect(readKey(on())).toBe("")
    expect(readKey(on("fellows", "members", "killSwitch"))).toBe("")
    expect(readKey(on("treasury", "members", "core"))).toBe("core,treasury")
    expect(readKey(ALL)).toBe("core,admin,treasury")
    for (const enabled of [on(), on("treasury", "members", "core"), ALL])
      expect(readKey(readGroups(readKey(enabled)))).toBe(readKey(enabled))
    expect([...readGroups("")]).toEqual([])
    expect([...readGroups("core,other")]).toEqual(["core"])
  })

  it("hold unless a group of the public was switched on since the read", () => {
    expect(covers(on("core"), on("core", "fellows"))).toBe(true)
    expect(covers(on("core"), on("core", "fellows", "members"))).toBe(true)
    expect(covers(on("core", "admin"), on("core"))).toBe(true)
    expect(covers(on("core"), on())).toBe(true)
    expect(covers(on("core"), on("core", "treasury"))).toBe(false)
    expect(covers(on(), on("core"))).toBe(false)
    expect(covers(readGroups(readKey(ALL)), ALL)).toBe(true)
  })
})

describe("proposalShown", () => {
  // Calls of Collectives: one that whitelists a call on Polkadot Asset Hub, and one that does not.
  const whitelisting = fromHex(fixtures.fellowship681)
  const remark = fromHex("0x0000042a")
  const stage = (body: Body, trackId: number, call: CallNode | null = null) =>
    ({ body, trackId, call }) as Stage
  const fellowship = async (trackId: number, bytes: Uint8Array | null) =>
    stage("fellowship", trackId, bytes && (await decodeCall({ id: "collectives" }, bytes)))
  const shown = (parts: Parameters<typeof proposalShown>[0], ...ids: TrackGroupId[]) =>
    proposalShown(parts, on(...ids))

  it("shows a public referendum when the group of its track is on", () => {
    expect(shown({ open: stage("open", 0) }, "core")).toBe(true)
    expect(shown({ open: stage("open", 0) }, "fellows", "admin", "treasury", "members")).toBe(false)
    expect(shown({ open: stage("open", 10) }, "core", "fellows")).toBe(false)
    expect(shown({ open: stage("open", 10) }, "admin")).toBe(true)
    expect(shown({ open: stage("open", 11) }, "admin")).toBe(false)
    expect(shown({ open: stage("open", 11) }, "treasury")).toBe(true)
  })

  it("shows a Fellowship referendum when the group of its track is on", async () => {
    const plain = await fellowship(3, remark)
    const promotion = await fellowship(22, remark)
    expect(shown({ fellowship: plain }, "fellows")).toBe(true)
    expect(shown({ fellowship: plain }, "core", "members", "killSwitch")).toBe(false)
    expect(shown({ fellowship: promotion }, "fellows")).toBe(false)
    expect(shown({ fellowship: promotion }, "members")).toBe(true)
    expect(shown({ endedFellowship: plain }, "fellows")).toBe(true)
    expect(shown({ endedFellowship: plain }, "core")).toBe(false)
    expect(shown({ fellowship: await fellowship(42, remark) }, "killSwitch")).toBe(true)
    expect(shown({ fellowship: await fellowship(42, remark) }, "core", "fellows")).toBe(false)
  })

  it("shows the Fellowship referendum that whitelists a call with Whitelisted Caller", async () => {
    const whitelister = await fellowship(3, whitelisting)
    expect([...walk(whitelister.call!)].some((n) => n.name === "whitelist_call")).toBe(true)
    const paired = { open: stage("open", 1), fellowship: whitelister }
    expect(shown(paired, "core")).toBe(true)
    // Before the public referendum is open, and after the Fellowship one has ended.
    expect(shown({ fellowship: whitelister }, "core")).toBe(true)
    expect(shown({ endedFellowship: whitelister }, "core")).toBe(true)
    // The Fellowship's own group shows it too, with the public referendum that it is paired with.
    expect(shown(paired, "fellows")).toBe(true)
    expect(shown(paired, "admin", "treasury", "members")).toBe(false)
    expect(shown({ fellowship: whitelister }, "admin", "members")).toBe(false)
  })

  it("shows one that may whitelist a call for all that could be read of it", async () => {
    // Its call is missing, or part of it was not decoded.
    expect(shown({ fellowship: await fellowship(3, null) }, "core")).toBe(true)
    const garbled = await fellowship(3, fromHex("0xffff"))
    expect([...walk(garbled.call!)].some((n) => n.undecoded)).toBe(true)
    expect(shown({ fellowship: garbled }, "core")).toBe(true)
    expect(shown({ fellowship: garbled }, "admin")).toBe(false)
    // Only the tracks of the ranks speak to the whitelist.
    expect(shown({ fellowship: await fellowship(22, null) }, "core")).toBe(false)
    expect(shown({ fellowship: await fellowship(22, fromHex("0xffff")) }, "core")).toBe(false)
  })

  it("shows nothing that has no referendum", () => {
    expect(proposalShown({}, ALL)).toBe(false)
  })
})

describe("trackTitle", () => {
  it("writes a track's name as a title", () => {
    expect(trackTitle("root")).toBe("Root")
    expect(trackTitle("wish for change")).toBe("Wish for Change")
    expect(trackTitle("promote to II Dan")).toBe("Promote to II Dan")
    expect(trackTitle("retain at I Dan")).toBe("Retain at I Dan")
    expect(trackTitle("to the moon")).toBe("To the Moon")
    expect(trackTitle("")).toBe("")
  })
})

describe("tracksOf", () => {
  const group = (id: TrackGroupId) => TRACK_GROUPS.find((g) => g.id === id)!
  const refs = (body: Body, network: "polkadot" | "kusama", chain: string, pallet: string) =>
    bundledTracks(chain, pallet).map(([id, name]): TrackRef => ({
      body,
      network,
      id,
      name: trackName(name),
    }))
  const polkadot = refs("open", "polkadot", "assetHub", "Referenda")
  const kusama = refs("open", "kusama", "kusamaAssetHub", "Referenda")
  const fellowship = refs("fellowship", "polkadot", "collectives", "FellowshipReferenda")
  const everything = [...polkadot, ...kusama, ...fellowship]
  const titles = (id: TrackGroupId, tracks: TrackRef[]) =>
    tracksOf(group(id), tracks).map((t) => t.title + (t.only.length ? ` (${t.only})` : ""))

  it("lists the tracks of a group that the chains have, by ID", () => {
    expect(titles("core", everything)).toEqual(["Root", "Whitelisted Caller", "Wish for Change"])
    expect(titles("treasury", everything)).toEqual([
      "Treasurer",
      "Small Tipper",
      "Big Tipper",
      "Small Spender",
      "Medium Spender",
      "Big Spender",
    ])
    expect(titles("fellows", everything)).toEqual([
      "Members",
      "Proficient Members",
      "Fellows",
      "Architects",
      "Architects Adept",
      "Grand Architects",
      "Masters",
      "Masters Constant",
      "Grand Masters",
    ])
    expect(titles("members", everything)).toHaveLength(15)
    expect(titles("members", everything)[0]).toBe("Retain at I Dan")
  })

  it("says which network has a track that the other lacks", () => {
    expect(titles("admin", everything)).toEqual([
      "Staking Admin",
      "Lease Admin",
      "Fellowship Admin",
      "General Admin",
      "Auction Admin",
      "Technical Maintenance (polkadot)",
      "Prosperity Emergency (polkadot)",
      "Referendum Canceller",
      "Referendum Killer",
    ])
    // With one network read, there is no other to lack it.
    expect(titles("admin", polkadot)).toContain("Technical Maintenance")
    expect(titles("admin", [...kusama, ...fellowship])).not.toContain("Technical Maintenance")
    // The Fellowship is one body, so its tracks are of no network in particular.
    expect(tracksOf(group("fellows"), everything).every((t) => t.only.length === 0)).toBe(true)
  })

  it("lists a track once for each name that networks give its ID", () => {
    const renamed = kusama.map((t) => (t.id === 0 ? { ...t, name: "sudo" } : t))
    expect(titles("core", [...polkadot, ...renamed])).toEqual([
      "Root (polkadot)",
      "Sudo (kusama)",
      "Whitelisted Caller",
      "Wish for Change",
    ])
  })

  it("lists the kill switch tracks of the Fellowship", () => {
    expect(titles("killSwitch", everything)).toEqual([
      "Kill Switch Bots",
      "Kill Switch Responders",
      "Kill Switch Confirm",
    ])
  })

  it("lists nothing for a group whose tracks no chain has", () => {
    // The public has no kill switch tracks, and Kusama has no Fellowship.
    expect(titles("killSwitch", [...polkadot, ...kusama])).toEqual([])
    expect(titles("core", [])).toEqual([])
  })
})

describe("the stored choices", () => {
  it("are the defaults when nothing usable is stored", () => {
    for (const text of [null, "", "not json", "null", "[]", "7", '"core"'])
      expect(parseChoices(text), String(text)).toEqual(DEFAULT_GROUPS)
  })

  it("are read back as they were stored", () => {
    for (const enabled of [on(), on("treasury"), on("core", "members"), ALL])
      expect(parseChoices(formatChoices(enabled))).toEqual(enabled)
  })

  it("leave a group that is not named as it is by default", () => {
    expect(parseChoices('{"treasury":true}')).toEqual(
      on("core", "fellows", "killSwitch", "treasury"),
    )
    expect(parseChoices('{"core":false}')).toEqual(on("fellows", "killSwitch"))
  })

  it("ignore what is not a choice of a group", () => {
    const text = '{"core":"no","fellows":0,"treasury":1,"other":true,"__proto__":true}'
    expect(parseChoices(text)).toEqual(DEFAULT_GROUPS)
  })
})
