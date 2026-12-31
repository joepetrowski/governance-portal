// The chains that make up the Polkadot and Kusama systems. The UI presents each network as one
// system; this registry is plumbing for knowing where to read state and how to decode calls.

import {
  assetHub,
  bridgeHub,
  bulletin,
  collectives,
  coretime,
  getMetadata,
  kusama,
  kusamaAssetHub,
  kusamaBridgeHub,
  kusamaCoretime,
  kusamaEncointer,
  kusamaPeople,
  people,
  relay,
} from "@polkadot-api/descriptors"
import type { PolkadotClient } from "polkadot-api"
import { createWsClient, WsEvent } from "polkadot-api/ws"
import { orReject } from "./util"

/** A network: a relay chain with its system parachains, governed as one. */
export type Network = "polkadot" | "kusama"

/** What differs between the networks beyond their chains. */
export const NETWORKS: Record<
  Network,
  {
    /** Display name. */
    name: string
    /** Symbol of the native token. */
    token: string
    /** Decimal places of the native token. */
    decimals: number
    /** The chain that hosts public referenda, preimages, and the whitelist. */
    assetHub: "assetHub" | "kusamaAssetHub"
    /** The network's name in XCM, as the `GlobalConsensus` junction spells it. */
    consensus: string
  }
> = {
  polkadot: {
    name: "Polkadot",
    token: "DOT",
    decimals: 10,
    assetHub: "assetHub",
    consensus: "Polkadot",
  },
  kusama: {
    name: "Kusama",
    token: "KSM",
    decimals: 12,
    assetHub: "kusamaAssetHub",
    consensus: "Kusama",
  },
}

/** Every network, Polkadot first. */
export const NETWORK_IDS = Object.keys(NETWORKS) as Network[]

/** Identifier of a system chain of either network, as used throughout the code. */
export type ChainId =
  | "relay"
  | "assetHub"
  | "collectives"
  | "bridgeHub"
  | "people"
  | "coretime"
  | "bulletin"
  | "kusama"
  | "kusamaAssetHub"
  | "kusamaEncointer"
  | "kusamaBridgeHub"
  | "kusamaPeople"
  | "kusamaCoretime"

interface ChainConfig {
  /** The network the chain belongs to. */
  network: Network
  /** Display name within its network, used as a label inside the unified view. */
  name: string
  /** `null` for the Relay Chain. */
  paraId: number | null
  /**
   * Public RPC endpoints, in order of preference. Empty if none is known yet. Each provider must
   * also be allowed by the content security policy in `netlify.toml`, or browsers block it.
   */
  rpcs: string[]
  /** Runtime name as used in Fellowship release artifacts. */
  runtime: string
  /**
   * `spec_name` of the chain's runtime. An upgrade that the portal proposes cannot change it: The
   * chain refuses a runtime that declares another, unless the upgrade was authorized without
   * checks. A test checks it against the bundled metadata.
   */
  specName: string
  /**
   * Name of the runtime's crate in `polkadot-fellows/runtimes`. A local build names its runtime
   * file after it, such as `asset_hub_polkadot_runtime.compact.compressed.wasm`.
   */
  crate: string
}

/** Name, parachain ID, endpoints, and runtime names of every chain in the system. */
export const CHAINS: Record<ChainId, ChainConfig> = {
  relay: {
    network: "polkadot",
    name: "Relay Chain",
    paraId: null,
    rpcs: [
      "wss://polkadot-rpc.n.dwellir.com",
      "wss://rpc-polkadot.luckyfriday.io",
      "wss://polkadot.api.onfinality.io/public-ws",
      "wss://polkadot-rpc.polkadot.io",
    ],
    runtime: "polkadot",
    specName: "polkadot",
    crate: "polkadot-runtime",
  },
  assetHub: {
    network: "polkadot",
    name: "Asset Hub",
    paraId: 1000,
    rpcs: [
      "wss://polkadot-asset-hub-rpc.polkadot.io",
      "wss://asset-hub-polkadot-rpc.n.dwellir.com",
    ],
    runtime: "asset-hub-polkadot",
    specName: "statemint",
    crate: "asset-hub-polkadot-runtime",
  },
  collectives: {
    network: "polkadot",
    name: "Collectives",
    paraId: 1001,
    rpcs: ["wss://polkadot-collectives-rpc.polkadot.io"],
    runtime: "collectives-polkadot",
    specName: "collectives",
    crate: "collectives-polkadot-runtime",
  },
  bridgeHub: {
    network: "polkadot",
    name: "Bridge Hub",
    paraId: 1002,
    rpcs: ["wss://polkadot-bridge-hub-rpc.polkadot.io"],
    runtime: "bridge-hub-polkadot",
    specName: "bridge-hub-polkadot",
    crate: "bridge-hub-polkadot-runtime",
  },
  people: {
    network: "polkadot",
    name: "People",
    paraId: 1004,
    rpcs: ["wss://polkadot-people-rpc.polkadot.io"],
    runtime: "people-polkadot",
    specName: "people-polkadot",
    crate: "people-polkadot-runtime",
  },
  coretime: {
    network: "polkadot",
    name: "Coretime",
    paraId: 1005,
    rpcs: ["wss://polkadot-coretime-rpc.polkadot.io"],
    runtime: "coretime-polkadot",
    specName: "coretime-polkadot",
    crate: "coretime-polkadot-runtime",
  },
  bulletin: {
    network: "polkadot",
    name: "Bulletin",
    paraId: 1010,
    rpcs: [
      "wss://bulletin-rpc.polkadot.io",
      "wss://rpc-bulletin.luckyfriday.io",
      "wss://spectrum-03.simplystaking.xyz",
    ],
    runtime: "bulletin-polkadot",
    specName: "bulletin-polkadot",
    crate: "bulletin-polkadot-runtime",
  },
  kusama: {
    network: "kusama",
    name: "Relay Chain",
    paraId: null,
    rpcs: [
      "wss://kusama-rpc.polkadot.io",
      "wss://kusama-rpc.n.dwellir.com",
      "wss://rpc-kusama.luckyfriday.io",
    ],
    runtime: "kusama",
    specName: "kusama",
    crate: "staging-kusama-runtime",
  },
  kusamaAssetHub: {
    network: "kusama",
    name: "Asset Hub",
    paraId: 1000,
    rpcs: ["wss://kusama-asset-hub-rpc.polkadot.io", "wss://asset-hub-kusama-rpc.n.dwellir.com"],
    runtime: "asset-hub-kusama",
    specName: "statemine",
    crate: "asset-hub-kusama-runtime",
  },
  kusamaEncointer: {
    network: "kusama",
    name: "Encointer",
    paraId: 1001,
    rpcs: ["wss://kusama.api.encointer.org"],
    runtime: "encointer-kusama",
    specName: "encointer-parachain",
    crate: "encointer-kusama-runtime",
  },
  kusamaBridgeHub: {
    network: "kusama",
    name: "Bridge Hub",
    paraId: 1002,
    rpcs: ["wss://kusama-bridge-hub-rpc.polkadot.io"],
    runtime: "bridge-hub-kusama",
    specName: "bridge-hub-kusama",
    crate: "bridge-hub-kusama-runtime",
  },
  kusamaPeople: {
    network: "kusama",
    name: "People",
    paraId: 1004,
    rpcs: ["wss://kusama-people-rpc.polkadot.io"],
    runtime: "people-kusama",
    specName: "people-kusama",
    crate: "people-kusama-runtime",
  },
  kusamaCoretime: {
    network: "kusama",
    name: "Coretime",
    paraId: 1005,
    rpcs: ["wss://kusama-coretime-rpc.polkadot.io"],
    runtime: "coretime-kusama",
    specName: "coretime-kusama",
    crate: "coretime-kusama-runtime",
  },
}

/**
 * Every chain identifier. Within a network, the order is the Relay Chain and then the parachains
 * by ID, which is the order in which an upgrade lists them.
 */
export const CHAIN_IDS = Object.keys(CHAINS) as ChainId[]

/** The chains of one network, in the order of `CHAIN_IDS`. */
export const chainsOf = (network: Network): ChainId[] =>
  CHAIN_IDS.filter((id) => CHAINS[id].network === network)

/** The Relay Chain of a network. */
export const relayOf = (network: Network): ChainId => (network === "polkadot" ? "relay" : "kusama")

/** The system chain of the network with the given parachain ID, if there is one. */
export const chainByParaId = (network: Network, paraId: number): ChainId | undefined =>
  chainsOf(network).find((id) => CHAINS[id].paraId === paraId)

const DESCRIPTORS = {
  relay,
  assetHub,
  collectives,
  bridgeHub,
  people,
  coretime,
  bulletin,
  kusama,
  kusamaAssetHub,
  kusamaEncointer,
  kusamaBridgeHub,
  kusamaPeople,
  kusamaCoretime,
}

/**
 * Block time of the Relay Chain, in milliseconds. Public referenda count Relay Chain blocks, even
 * though they run on Asset Hub.
 */
export const RELAY_BLOCK_MS = 6_000
/**
 * Block time of Collectives, in milliseconds. Fellowship referenda count Collectives blocks (e.g.,
 * the 30-day fast-promotion decision period is 216,000 blocks).
 */
export const COLLECTIVES_BLOCK_MS = 12_000

const DECODE_TIMEOUT_MS = 20_000

/**
 * How long a chain may take to send its first block, once connected, before the connection is
 * given up for another. Nodes sent it within 0.2 seconds of connecting when this was set.
 */
export const FIRST_BLOCK_MS = 3_000
/**
 * The longest that `firstBlockWatch` waits for a first block. A connection that is given up
 * after this long is the last: The one that follows is left alone.
 */
export const FIRST_BLOCK_MAX_MS = 24_000

/**
 * Watches a new connection to a chain until the chain has sent a block, and calls `change` to
 * try another connection each time one has been open for too long without a block.
 *
 * A public endpoint is several nodes behind one address, and now and then a connection lands on
 * one that accepts it and then sends its first block many seconds later, or not at all. In
 * December 2026 about one connection in 10 to Polkadot Asset Hub took six to 15 seconds. The
 * client itself moves on only from an endpoint that does not connect, or that has been silent
 * for 40 seconds.
 *
 * The wait starts at `wait` milliseconds and doubles with every change. Once a connection has
 * been given `FIRST_BLOCK_MAX_MS` and is changed too, the watch ends, and the client's own rules
 * apply to the connection that follows. A network on which every first block takes longer than
 * that is then slow, and not kept from ever finishing.
 */
export function firstBlockWatch(change: () => void, wait = FIRST_BLOCK_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let ms = wait
  let done = false
  return {
    /** To be called with every change of the connection: whether it is open now. */
    connected(open: boolean) {
      clearTimeout(timer)
      if (done || !open) return
      timer = setTimeout(() => {
        if (ms >= FIRST_BLOCK_MAX_MS) done = true
        ms *= 2
        change()
      }, ms)
    },
    /** To be called once the chain has sent a block, or the client is closed. */
    stop() {
      done = true
      clearTimeout(timer)
    },
  }
}

/**
 * Hydration, a parachain of Polkadot that is not one of its system chains, and so is not in
 * `CHAINS`: Nothing of governance is read from it, and no upgrade is proposed for it. The portal
 * asks it only what a conversion of the Fellowship's salary would give, and connects to it only
 * when a member asks for that. See `src/gov/convert.ts`.
 */
export const HYDRATION = {
  /** Display name. */
  name: "Hydration",
  /** Its parachain ID. */
  paraId: 2034,
  /**
   * Public RPC endpoints, in order of preference. As for the chains of `CHAINS`, each provider
   * must be allowed by the content security policy in `netlify.toml`.
   */
  rpcs: ["wss://hydration-rpc.n.dwellir.com", "wss://rpc.hydradx.cloud"],
}

/** What a client is kept under: a chain of `CHAINS`, or Hydration. */
type ClientId = ChainId | "hydration"

const clients = new Map<ClientId, PolkadotClient>()
// What ends the watch for the first block of each client.
const watches = new Map<ClientId, () => void>()
let suspended = false

/**
 * A lazily created client per chain. Throws if the chain has no known endpoint, or if the
 * connections are closed until `resumeClients`.
 */
export function getClient(chain: ChainId): PolkadotClient {
  return clientOf(chain, CHAINS[chain])
}

function clientOf(chain: ClientId, { rpcs, name }: { rpcs: string[]; name: string }) {
  // Work that was under way when the connections were closed must not open them again.
  if (suspended) throw new Error("Disconnected while the page is in the background")
  let client = clients.get(chain)
  if (!client) {
    if (rpcs.length === 0) throw new Error(`No RPC endpoint configured for ${name}`)
    // A connection that sends no block is given up for the next endpoint, or for another
    // connection to the only one, which may reach another node.
    const watch = firstBlockWatch(() => created.switch())
    // `getMetadata` lets the client use the bundled metadata when the on-chain code hash still
    // matches, instead of downloading it.
    const created = createWsClient(rpcs, {
      getMetadata,
      onStatusChanged: (status) => watch.connected(status.type === WsEvent.CONNECTED),
    })
    created.getFinalizedBlock().then(watch.stop, watch.stop)
    client = created
    clients.set(chain, client)
    watches.set(chain, watch.stop)
  }
  return client
}

/**
 * Start connecting to a chain and reading its runtime, without waiting for either, so that a
 * read or a call to decode finds them ready. A client does both as soon as it is created. Does
 * nothing for a chain that cannot be connected to: Whatever reads it later reports that.
 */
export function warmClient(chain: ChainId): void {
  try {
    getClient(chain)
  } catch {
    // The connections are closed, or the chain has no endpoint.
  }
}

let holds = 0

/**
 * Keep the connections open until the returned function is called, for work that must not be cut
 * off, such as following a transaction to finality.
 */
export function holdClients(): () => void {
  holds += 1
  let released = false
  return () => {
    if (!released) holds -= 1
    released = true
  }
}

/**
 * Close the connection to every chain, unless something holds them open. Returns whether they
 * were closed. Until `resumeClients` is called, `getClient` then refuses to connect again, so that
 * reads still under way fail instead of reconnecting.
 */
export function closeClients(): boolean {
  if (holds > 0) return false
  suspended = true
  for (const stop of watches.values()) stop()
  watches.clear()
  for (const client of clients.values()) client.destroy()
  clients.clear()
  return true
}

/** Let `getClient` connect again after `closeClients`. */
export function resumeClients(): void {
  suspended = false
}

const polkadotAssetHubApi = () => getClient("assetHub").getTypedApi(assetHub)

/**
 * Typed API of a network's Asset Hub, which hosts its public referenda, preimages, and whitelist.
 *
 * Kusama Asset Hub is given the type of Polkadot Asset Hub. The governance pallets used here are
 * the same on both, and values are encoded against each chain's own metadata, so only the static
 * types are shared.
 */
export const assetHubApi = (network: Network = "polkadot") =>
  network === "polkadot"
    ? polkadotAssetHubApi()
    : (getClient("kusamaAssetHub").getTypedApi(kusamaAssetHub) as unknown as ReturnType<
        typeof polkadotAssetHubApi
      >)

const polkadotRelayApi = () => getClient("relay").getTypedApi(relay)

/**
 * Typed API of a network's Relay Chain. Kusama is given the type of Polkadot, as in `assetHubApi`:
 * What is read here, the parachain upgrade schedule, is the same on both.
 */
export const relayApi = (network: Network) =>
  network === "polkadot"
    ? polkadotRelayApi()
    : (getClient("kusama").getTypedApi(kusama) as unknown as ReturnType<typeof polkadotRelayApi>)

/**
 * Typed API of any chain, for the `System` pallet that all of them have. Every chain is given the
 * type of the Polkadot Relay Chain, and each call is still checked against the chain's own
 * metadata. Pallets other than `System` must not be used through this.
 */
export const systemApi = (chain: ChainId) =>
  getClient(chain).getTypedApi(DESCRIPTORS[chain]) as unknown as Pick<
    ReturnType<typeof polkadotRelayApi>,
    "query" | "tx" | "constants"
  >

const polkadotPeopleApi = () => getClient("people").getTypedApi(people)

/**
 * Typed API of a network's People chain, which holds identities. Kusama is given the type of
 * Polkadot, as in `assetHubApi`: The Identity pallet is the same on both.
 */
export const peopleApi = (network: Network) =>
  network === "polkadot"
    ? polkadotPeopleApi()
    : (getClient("kusamaPeople").getTypedApi(kusamaPeople) as unknown as ReturnType<
        typeof polkadotPeopleApi
      >)

/** Typed API of Collectives, which hosts the Fellowship and its referenda. */
export const collectivesApi = () => getClient("collectives").getTypedApi(collectives)

/**
 * API of Hydration, for the runtime API that says what it would do with an XCM message.
 *
 * The untyped API is used on purpose. Descriptors of Hydration would add about 43 kilobytes,
 * compressed, to what every visit loads, for a chain that few visitors ever ask anything of.
 * Without them, the client reads the metadata from Hydration itself, when it is first asked.
 * What is sent is still encoded against that metadata, and what comes back must be checked by
 * whoever asks.
 */
export const hydrationApi = () => clientOf("hydration", HYDRATION).getUnsafeApi()

/** Give up on a chain that does not answer, so that it cannot stall everything else. */
const withTimeout = <T>(promise: Promise<T>, chainName: string): Promise<T> =>
  orReject(promise, DECODE_TIMEOUT_MS, `Timed out connecting to ${chainName}`)

/**
 * The decoder reads from the start of the buffer that it is given a view of, whatever part of the
 * buffer the view covers, as `bytes.subarray(2)` is a view of a part. A copy has a buffer of its
 * own, so that the bytes that are decoded are the ones that were given.
 *
 * The copy is not made with `slice`, which for a `Buffer` of Node gives another view.
 */
const ownBuffer = (bytes: Uint8Array): Uint8Array => new Uint8Array(bytes)

/** Decode SCALE-encoded call data against a chain's live runtime. */
export async function decodeCallData(
  chain: ChainId,
  bytes: Uint8Array,
): Promise<{ type: string; value: { type: string; value: unknown } }> {
  const api = getClient(chain).getTypedApi(DESCRIPTORS[chain])
  const tx = await withTimeout(api.txFromCallData(ownBuffer(bytes)), CHAINS[chain].name)
  return tx.decodedCall as { type: string; value: { type: string; value: unknown } }
}

/**
 * The call that `bytes` decode to on a chain's live runtime, encoded again. It is `bytes` itself
 * unless they hold more than the call, such as bytes after its end, which decoding passes over.
 *
 * The untyped API is used on purpose. The typed one refuses to encode a call whose type in the
 * live runtime differs from the bundled descriptors, and the call may be any call of the runtime.
 */
export async function reencodeCallData(chain: ChainId, bytes: Uint8Array): Promise<Uint8Array> {
  const api = getClient(chain).getUnsafeApi()
  const tx = await withTimeout(api.txFromCallData(ownBuffer(bytes)), CHAINS[chain].name)
  return withTimeout(tx.getEncodedData(), CHAINS[chain].name)
}

/**
 * Whether `pallet.name` is a call of the chain's live runtime that accepts these arguments. Used
 * to tell a nested call apart from other values of the same shape, such as origins.
 */
export async function isRuntimeCall(
  chain: ChainId,
  pallet: string,
  name: string,
  args: unknown,
): Promise<boolean> {
  try {
    const tx = getClient(chain).getUnsafeApi().tx[pallet][name](args)
    await withTimeout(tx.getEncodedData(), CHAINS[chain].name)
    return true
  } catch {
    return false
  }
}
