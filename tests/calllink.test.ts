import { describe, expect, it } from "vitest"
import { PUBLIC_TRACKS, publicTracks, WHITELISTED_CALLER } from "../src/gov/tracks"
import { callShareQuery, LINK_MAX_BYTES, sharedCallFrom } from "../src/ui/callLink"

const built = (encoded: string, network: "polkadot" | "kusama" = "polkadot") => ({
  network,
  track: WHITELISTED_CALLER,
  proposal: { network: "", encoded, hash: "" },
})

describe("the link to a call", () => {
  it("carries the network, the track, and the call, and is read back as the same", () => {
    for (const network of ["polkadot", "kusama"] as const)
      for (const track of publicTracks(network)) {
        const query = callShareQuery({ ...built("0x0a02", network), track })
        expect(query).toBe(`network=${network}&track=${track.name}&call=0x0a02`)
        const shared = sharedCallFrom(`?${query}`)
        expect(shared).toEqual({ network, track, call: "0x0a02" })
        // The track is the one of the list, which the panel compares by identity.
        expect(shared?.track).toBe(track)
      }
  })

  it("is not read for a track that its network lacks", () => {
    const lacking = PUBLIC_TRACKS.filter((t) => !publicTracks("kusama").includes(t))
    expect(lacking.map((t) => t.name)).toEqual(["technical_maintenance", "prosperity_emergency"])
    for (const track of lacking) {
      const query = `?network=kusama&track=${track.name}&call=0x0a02`
      expect(sharedCallFrom(query), track.name).toBeNull()
      expect(sharedCallFrom(query.replace("kusama", "polkadot"))?.track).toBe(track)
    }
  })

  it("is not made for a call that is too long for it", () => {
    expect(callShareQuery(built(`0x${"00".repeat(LINK_MAX_BYTES)}`))).not.toBeNull()
    expect(callShareQuery(built(`0x${"00".repeat(LINK_MAX_BYTES + 1)}`))).toBeNull()
  })

  it("is not read from an address that lacks a part or names something unknown", () => {
    for (const query of [
      "",
      "?network=polkadot&track=root",
      "?network=polkadot&call=0x00",
      "?track=root&call=0x00",
      "?network=westend&track=root&call=0x00",
      // A track of the Fellowship, and a track by its ID.
      "?network=polkadot&track=fellows&call=0x00",
      "?network=polkadot&track=34&call=0x00",
      "?network=polkadot&track=Root&call=0x00",
      // A link of the release wizard.
      "?release=v2.6.0&network=polkadot&chains=relay",
    ])
      expect(sharedCallFrom(query), query).toBeNull()
  })

  it("takes the call as it is, for the panel to read", () => {
    expect(sharedCallFrom("?network=polkadot&track=root&call=nonsense")?.call).toBe("nonsense")
    expect(sharedCallFrom("?network=polkadot&track=root&call=")?.call).toBe("")
  })
})
