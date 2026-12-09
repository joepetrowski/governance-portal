// Runtimes that are not from a release, such as a local build of a fix that should not be public
// before it is enacted. They come as files, which are read and hashed in the browser and not sent
// anywhere, or as hashes alone, pasted or from a shared link.
//
// A referendum only authorizes a runtime by its hash. When the runtime is applied, the chain checks
// that its `spec_name` is the chain's own and its `spec_version` higher than the chain's
// (`frame_system::Pallet::can_set_code`), as it does for every upgrade that the portal proposes.
// So the chain of a file is the one whose runtime has the same `spec_name`, read from the file
// itself. A runtime given by hash alone could be anything, and the page says so.

import type * as Opengov from "opengov"
import { CHAIN_IDS, CHAINS, type ChainId } from "../chains"
import { formatList } from "../ui/format"
import { errorMessage } from "../util"

/** A runtime for one chain that is not from a release. */
export interface LocalRuntime {
  /** The chain whose runtime it is. */
  chain: ChainId
  /** Its Blake2-256 hash, which the upgrade authorizes. */
  codeHash: string
  /** The `spec_version` it declares, or null when only its hash is known. */
  specVersion: number | null
}

/** The largest runtime that the `opengov` library accepts. */
const MAX_FILE_SIZE = 10 * 1024 * 1024

/**
 * Text from a file, fit to show on one line: no control, formatting, or line-breaking characters,
 * and at most 100 characters.
 */
const plain = (text: string) =>
  [...text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ").trim()].slice(0, 100).join("")

/**
 * A message of the library, such as "the runtime has no `runtime_version` section", as a sentence
 * to show after a colon: capitalized, and without the backticks that it marks code with, since it
 * is shown as plain text.
 */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1).replaceAll("`", "")

/**
 * Read a runtime file: Check that it is a compressed runtime, hash it, and find its chain by the
 * `spec_name` that it declares. Throws, naming the file, if any of that fails.
 */
/**
 * The `spec_name` and `spec_version` that a runtime declares. Throws if they cannot be read, with
 * the message of the library as a sentence after the name of the runtime, such as its file name.
 */
export function readVersion(
  lib: typeof Opengov,
  name: string,
  bytes: Uint8Array,
): Opengov.RuntimeVersion {
  try {
    return lib.read_runtime_version(bytes)
  } catch (e) {
    throw new Error(`${plain(name)}: ${sentence(errorMessage(e))}`)
  }
}

export function readRuntimeFile(
  lib: typeof Opengov,
  name: string,
  bytes: Uint8Array,
): LocalRuntime {
  try {
    const codeHash = lib.check_and_hash_runtime(bytes, false)
    const version = lib.read_runtime_version(bytes)
    const chain = CHAIN_IDS.find((id) => CHAINS[id].specName === version.spec_name)
    if (!chain)
      throw new Error(
        `It is a runtime of ${plain(version.spec_name)}, which is not a chain that this page ` +
          "upgrades.",
      )
    return { chain, codeHash, specVersion: version.spec_version }
  } catch (e) {
    throw new Error(`${plain(name)}: ${sentence(errorMessage(e))}`)
  }
}

/**
 * Read runtime files, as the browser gives them. Throws, naming every file that cannot be read,
 * or if two files are for the same chain.
 */
export async function readRuntimeFiles(
  lib: typeof Opengov,
  files: { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> }[],
): Promise<LocalRuntime[]> {
  if (files.length === 0) throw new Error("Choose at least one runtime file.")
  const problems: string[] = []
  const runtimes: LocalRuntime[] = []
  for (const file of files) {
    // A file this large is not read at all.
    if (file.size > MAX_FILE_SIZE) {
      problems.push(`${plain(file.name)}: It is too large to be a compressed runtime.`)
      continue
    }
    try {
      runtimes.push(readRuntimeFile(lib, file.name, new Uint8Array(await file.arrayBuffer())))
    } catch (e) {
      problems.push(errorMessage(e))
    }
  }
  if (problems.length > 0) throw new Error(problems.join("\n"))
  return onePerChain(runtimes)
}

/**
 * The runtimes, unless two are for the same chain, or two have the same hash. No two chains have
 * the same runtime, since each runtime declares the name of its chain.
 */
function onePerChain(runtimes: LocalRuntime[]): LocalRuntime[] {
  for (const chain of CHAIN_IDS)
    if (runtimes.filter((r) => r.chain === chain).length > 1)
      throw new Error(`There is more than one runtime for ${describeChain(chain)}.`)
  const hashes = runtimes.map((r) => r.codeHash)
  const repeated = hashes.find((hash, i) => hashes.indexOf(hash) !== i)
  if (repeated) {
    const chains = runtimes
      .filter((r) => r.codeHash === repeated)
      .map((r) => describeChain(r.chain))
    throw new Error(`${formatList(chains)} are given the same runtime, which cannot be.`)
  }
  return runtimes
}

/** A chain as a person names it, such as "Kusama Asset Hub". */
const describeChain = (chain: ChainId) =>
  `${CHAINS[chain].network === "kusama" ? "Kusama" : "Polkadot"} ${CHAINS[chain].name}`

const HASH = /^(?:0x)?([0-9a-fA-F]{64})$/
/** A word that may be meant as a hash, even a wrong or shortened one, or as a file name. */
const LIKE_A_RUNTIME = /^0x|[0-9a-f]{16}|\.wasm$/i
/**
 * A runtime file of a release, such as
 * `asset-hub-polkadot_runtime-v2007003.compact.compressed.wasm`.
 */
const RELEASE_FILE = /^(.+)_runtime-v\d+\.compact\.compressed\.wasm$/
/**
 * A runtime file of a local build, such as
 * `asset_hub_polkadot_runtime.compact.compressed.wasm`.
 */
const BUILD_FILE = /^(.+)\.compact\.compressed\.wasm$/

/**
 * The chain that a word names: its runtime name in releases, its runtime file name there, or the
 * file name of a local build, which is that of the runtime's crate.
 */
function chainNamed(word: string): ChainId | undefined {
  // A path ends in the file name.
  const base = word.split(/[\\/]/).pop() ?? ""
  const release = RELEASE_FILE.exec(base)?.[1]
  if (release !== undefined) return CHAIN_IDS.find((id) => CHAINS[id].runtime === release)
  const build = BUILD_FILE.exec(base)?.[1]
  if (build !== undefined)
    return CHAIN_IDS.find((id) => CHAINS[id].crate.replaceAll("-", "_") === build)
  return CHAIN_IDS.find((id) => CHAINS[id].runtime === base)
}

/**
 * Read runtime hashes, given as text: one runtime on each line, named as in Fellowship releases
 * (such as `asset-hub-polkadot`), by its file name there, or by the file name of a local build
 * (such as `asset_hub_polkadot_runtime.compact.compressed.wasm`), with its Blake2-256 hash, in
 * either order. The output of `b2sum -l 256 *.compact.compressed.wasm` is such text, and so is a
 * Markdown table of names and hashes.
 *
 * A line that cannot be meant as a runtime is skipped: an empty one, or one with no name of a
 * runtime and nothing like a hash or a file name, such as the header of a table. Throws on any
 * other line that does not name exactly one chain and give exactly one hash, so that a mistyped
 * name or hash is not dropped without a word. Throws as well if a chain is named twice, and if a
 * hash is given twice.
 */
export function parseRuntimeHashes(text: string): LocalRuntime[] {
  const runtimes: LocalRuntime[] = []
  const lines = text.split(/\r?\n/)
  lines.forEach((line, i) => {
    const words = line.split(/[\s,;:|"'`*=]+/).filter((word) => word !== "")
    const hashes = words.flatMap((word) => HASH.exec(word)?.[1] ?? [])
    const chains = words.flatMap((word) => chainNamed(word) ?? [])
    if (hashes.length === 0 && chains.length === 0 && !words.some((w) => LIKE_A_RUNTIME.test(w)))
      return
    if (hashes.length !== 1 || chains.length !== 1 || words.length !== 2)
      throw new Error(
        `Line ${i + 1} should name one runtime, such as asset-hub-polkadot or its file name, ` +
          "and give its hash.",
      )
    runtimes.push({ chain: chains[0], codeHash: `0x${hashes[0].toLowerCase()}`, specVersion: null })
  })
  if (runtimes.length === 0) throw new Error("Give the hash of at least one runtime.")
  return onePerChain(runtimes)
}

/** The names of all runtimes in releases, as a list joined with "or". */
const RUNTIME_NAMES = new Intl.ListFormat("en-US", { type: "disjunction" }).format(
  CHAIN_IDS.map((id) => CHAINS[id].runtime),
)

/**
 * Instructions for another tool, such as an assistant that builds the runtimes, to write their
 * hashes as text that `parseRuntimeHashes` reads.
 */
export const HASHES_REQUEST = [
  "List the hashes of the runtimes in this build, in the form that the Polkadot Governance " +
    "Portal reads. Write one line for each runtime, with nothing else on it: the name of the " +
    "runtime, a space, and its hash.",
  "",
  "- The name is that of the runtime in polkadot-fellows/runtimes releases, one of " +
    `${RUNTIME_NAMES}.`,
  "- The hash is the BLAKE2b-256 hash of the compressed runtime file, the one that ends in " +
    "`.compact.compressed.wasm`, as `b2sum -l 256 <file>` computes it. It is the code hash that " +
    "the chain authorizes, so do not hash the uncompressed Wasm. Write it in full, in lowercase " +
    "hex with a 0x prefix.",
  "- Leave out the runtimes that this build does not change.",
  "",
  "Put the lines in one code block, and add no header. For example:",
  "",
  "```",
  "polkadot 0x<64 hex digits>",
  "asset-hub-polkadot 0x<64 hex digits>",
  "```",
].join("\n")

/** Runtimes as text that `parseRuntimeHashes` reads, one `name hash` pair to a line. */
export const formatRuntimeHashes = (runtimes: LocalRuntime[]): string =>
  runtimes.map((r) => `${CHAINS[r.chain].runtime} ${r.codeHash}`).join("\n")
