import { readFileSync } from "node:fs"
import { getDynamicBuilder, getLookupFn } from "@polkadot-api/metadata-builders"
import { decAnyMetadata, unifyMetadata } from "@polkadot-api/substrate-bindings"
import { describe, expect, it } from "vitest"
import {
  CHAIN_IDS,
  CHAINS,
  chainByParaId,
  chainsOf,
  HYDRATION,
  NETWORK_IDS,
  NETWORKS,
} from "../src/chains"
import { SUBSQUARE_APIS } from "../src/gov/subsquare"

describe("chain registry", () => {
  it("lists each network's Relay Chain first and its parachains by ID", () => {
    for (const network of NETWORK_IDS) {
      const ids = chainsOf(network).map((chain) => CHAINS[chain].paraId)
      expect(ids[0]).toBeNull()
      const paras = ids.slice(1) as number[]
      expect(paras).toEqual([...paras].sort((a, b) => a - b))
    }
  })

  it("finds chains by parachain ID within a network", () => {
    expect(chainByParaId("polkadot", 1001)).toBe("collectives")
    expect(chainByParaId("kusama", 1001)).toBe("kusamaEncointer")
    expect(chainByParaId("polkadot", 9999)).toBeUndefined()
    for (const network of NETWORK_IDS)
      expect(chainByParaId(network, 1000)).toBe(NETWORKS[network].assetHub)
  })

  it("has an endpoint for every chain", () => {
    for (const chain of CHAIN_IDS) expect(CHAINS[chain].rpcs.length).toBeGreaterThan(0)
  })

  it("names the runtime of every chain as its bundled metadata does", () => {
    for (const chain of CHAIN_IDS) {
      const metadata = unifyMetadata(decAnyMetadata(readFileSync(`.papi/metadata/${chain}.scale`)))
      const version = metadata.pallets
        .find((pallet) => pallet.name === "System")
        ?.constants.find((constant) => constant.name === "Version")
      expect(version, chain).toBeDefined()
      const decoded = getDynamicBuilder(getLookupFn(metadata))
        .buildConstant("System", "Version")
        .dec(version!.value) as { spec_name: string }
      expect(decoded.spec_name, chain).toBe(CHAINS[chain].specName)
    }
    // Every runtime has a name of its own, so that a runtime file belongs to one chain only.
    const names = CHAIN_IDS.map((chain) => CHAINS[chain].specName)
    expect(new Set(names).size).toBe(names.length)
  })
})

describe("content security policy", () => {
  it("allows every RPC endpoint in the registry", () => {
    const toml = readFileSync("netlify.toml", "utf8")
    const allowed = [...toml.matchAll(/wss:\/\/([^\s;"\\]+)/g)].map(([, host]) => host)
    expect(allowed.length).toBeGreaterThan(0)
    const permits = (host: string) =>
      allowed.some((pattern) =>
        pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : host === pattern,
      )
    const rpcs = [...CHAIN_IDS.flatMap((chain) => CHAINS[chain].rpcs), ...HYDRATION.rpcs]
    expect(HYDRATION.rpcs.length).toBeGreaterThan(0)
    for (const rpc of rpcs) {
      const { protocol, hostname } = new URL(rpc)
      expect(protocol, rpc).toBe("wss:")
      expect(permits(hostname), `${rpc} is not allowed by netlify.toml`).toBe(true)
    }
  })

  it("allows the APIs of Subsquare", () => {
    const toml = readFileSync("netlify.toml", "utf8")
    const connect = /connect-src 'self'([^;]*);/.exec(toml)?.[1].split(/[\s\\]+/) ?? []
    for (const url of SUBSQUARE_APIS)
      expect(connect, `${url} is not allowed by netlify.toml`).toContain(url)
  })
})
