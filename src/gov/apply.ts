// The last step of an upgrade. An approved referendum only authorizes a runtime by its hash, on
// each chain. The runtime itself then has to be handed to the chain with
// `System.apply_authorized_upgrade`, which anyone may do: The chain accepts the call without a
// signature and without a fee, as long as the code matches the authorized hash.

import {
  type ChainId,
  CHAINS,
  chainsOf,
  getClient,
  type Network,
  relayApi,
  relayOf,
  systemApi,
} from "../chains"
import { orNothing } from "../util"
import { blake2Hex } from "./decode"
import { readVersion } from "./local"
import { dispatchErrorName } from "./proxy"
import { type FetchAsset, fetchAssetViaProxy, type OpengovLib } from "./release"
import type { ReleaseHashes } from "./versions"

const READ_TIMEOUT_MS = 15_000

/** Where an approved upgrade of one chain stands. */
export interface ChainUpgrade {
  /** The chain being upgraded. */
  chain: ChainId
  /** Hash of the new runtime. */
  codeHash: string
  /**
   * "authorized": the chain is waiting to be given the runtime. "scheduled": a parachain has been
   * given it, and the Relay Chain will enact it.
   */
  state: "authorized" | "scheduled"
  /** For a scheduled upgrade, the Relay Chain block at which it is expected to enact. */
  enactsAt: number | null
  /**
   * For an authorized upgrade, whether the chain checks the name and version of the runtime when
   * it is given: true unless it was authorized with `System.authorize_upgrade_without_checks`.
   */
  checkVersion: boolean
  /** Relay Chain block at which this was read. */
  now: number
}

const timeout = <T>(promise: Promise<T>) => orNothing(promise, READ_TIMEOUT_MS)

/**
 * The upgrades of a network that are approved but not yet in effect. A chain that cannot be read
 * is left out.
 */
export async function loadChainUpgrades(network: Network): Promise<ChainUpgrade[]> {
  const paras = relayApi(network).query.Paras
  const now = (await timeout(getClient(relayOf(network)).getFinalizedBlock()))?.number
  if (now === undefined) return []

  const perChain = chainsOf(network).map(async (chain): Promise<ChainUpgrade[]> => {
    const { paraId } = CHAINS[chain]
    const [authorized, futureHash, futureAt] = await Promise.all([
      timeout(systemApi(chain).query.System.AuthorizedUpgrade.getValue()),
      paraId === null ? undefined : timeout(paras.FutureCodeHash.getValue(paraId)),
      paraId === null ? undefined : timeout(paras.FutureCodeUpgrades.getValue(paraId)),
    ])
    const found: ChainUpgrade[] = []
    const authorizedHash = authorized?.code_hash
    if (authorizedHash)
      found.push({
        chain,
        codeHash: authorizedHash,
        state: "authorized",
        enactsAt: null,
        checkVersion: authorized.check_version,
        now,
      })
    const scheduledHash = futureHash
    if (scheduledHash)
      found.push({
        chain,
        codeHash: scheduledHash,
        state: "scheduled",
        enactsAt: futureAt ?? null,
        checkVersion: true,
        now,
      })
    return found
  })
  return (await Promise.all(perChain)).flat()
}

/** File name of a chain's runtime in the release with the given tag, such as "v2.6.0". */
export function runtimeFileName(chain: ChainId, tag: string): string {
  const [major, minor, patch] = tag.slice(1).split(".").map(Number)
  const version = major * 1_000_000 + minor * 1_000 + patch
  return `${CHAINS[chain].runtime}_runtime-v${version}.compact.compressed.wasm`
}

/**
 * Download the runtime that a chain has authorized and hand it to the chain, in a transaction
 * without a signature. The runtime is looked up by its hash in the release notes, and is only
 * submitted if the downloaded bytes hash to what the chain authorized. Returns the events of the
 * transaction.
 */
export async function applyUpgrade(
  upgrade: ChainUpgrade,
  hashes: ReleaseHashes,
  fetchAsset: FetchAsset = fetchAssetViaProxy,
) {
  const tag = hashes[upgrade.codeHash]
  if (!tag) throw new Error("The authorized runtime is not in any recent release.")
  const code = await fetchAsset(tag, runtimeFileName(upgrade.chain, tag))
  if (blake2Hex(code) !== upgrade.codeHash)
    throw new Error("The downloaded runtime does not have the authorized hash.")
  return submitCode(upgrade, code)
}

/**
 * Hand the chain a runtime from a local file, for an upgrade whose runtime is in no release, in a
 * transaction without a signature. Returns the events of the transaction.
 *
 * The file is only submitted if it hashes to what the chain authorized, and if the chain would
 * accept it. Unless the upgrade was authorized without checks, its `spec_name` must be the
 * chain's, and its `spec_version` higher than the chain's. Otherwise the chain drops the upgrade,
 * in a transaction that succeeds all the same.
 */
export async function applyFile(lib: OpengovLib, upgrade: ChainUpgrade, code: Uint8Array) {
  if (blake2Hex(code) !== upgrade.codeHash)
    throw new Error("This file is not the authorized runtime: Its hash is different.")
  // The chain checks neither, and the hash already ties the file to what was authorized.
  if (!upgrade.checkVersion) return submitCode(upgrade, code)
  const declared = readVersion(lib, "This file", code)
  const live = await timeout(systemApi(upgrade.chain).constants.System.Version())
  if (!live)
    throw new Error(
      `The version of ${CHAINS[upgrade.chain].name} could not be read to check the runtime ` +
        "against. Try again shortly.",
    )
  if (declared.spec_name !== live.spec_name)
    throw new Error(
      "The authorized runtime is not one of this chain, so the chain would refuse it and drop " +
        "the upgrade.",
    )
  if (declared.spec_version <= live.spec_version)
    throw new Error(
      `The authorized runtime has version ${declared.spec_version}, which is not higher than the ` +
        `chain's ${live.spec_version}, so the chain would refuse it and drop the upgrade.`,
    )
  return submitCode(upgrade, code)
}

/**
 * Why the chain refused a runtime that it was given, from the events of the transaction, or null
 * if it did not. `System.apply_authorized_upgrade` succeeds when the runtime does not have the
 * name or a higher version than the chain's, and says so only in the
 * `RejectedInvalidAuthorizedUpgrade` event. The chain drops the authorization then.
 */
export function rejectedUpgrade(events: unknown[]): string | null {
  for (const event of events) {
    if (typeof event !== "object" || event === null) continue
    const { type, value } = event as { type?: unknown; value?: { type?: unknown; value?: unknown } }
    if (type !== "System" || value?.type !== "RejectedInvalidAuthorizedUpgrade") continue
    const { error } = (value.value ?? {}) as { error?: unknown }
    return dispatchErrorName(error)
  }
  return null
}

async function submitCode(upgrade: ChainUpgrade, code: Uint8Array) {
  const tx = systemApi(upgrade.chain).tx.System.apply_authorized_upgrade({ code })
  return getClient(upgrade.chain).submitAndWatch(await tx.getBareTx())
}
