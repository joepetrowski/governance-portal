// Dev tool: Run the logic of the panel that proposes a call against live chains.
// Run with `npx tsx scripts/propose.ts <network> <track> <call>`, where the track is named as on
// chain, such as `whitelisted_caller`, and the call is hex. Never signs or submits anything.
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import * as lib from "opengov"
import { toHex } from "polkadot-api/utils"
import { NETWORK_IDS } from "../src/chains"
import { DEFAULT_GROUPS, withProposed } from "../src/gov/groups"
import { loadSnapshot, makeProposal } from "../src/gov/load"
import { buildProposal, existingProposal, parseCallHex } from "../src/gov/propose"
import { fellowshipSubmitTx, publicSubmitTx } from "../src/gov/release"
import { PUBLIC_TRACKS, publicTracks } from "../src/gov/tracks"

const require = createRequire(import.meta.url)
await lib.default({ module_or_path: readFileSync(require.resolve("opengov/opengov_bg.wasm")) })

const [networkArg, trackArg, callArg] = process.argv.slice(2)
const network = NETWORK_IDS.find((n) => n === networkArg)
const track = network && publicTracks(network).find((t) => t.name === trackArg)
const bytes = parseCallHex(callArg ?? "")
if (!network || !track || !bytes) {
  // The tracks of the network that was named, or of any network if none was.
  const tracks = network ? publicTracks(network) : PUBLIC_TRACKS
  console.error(
    `usage: npx tsx scripts/propose.ts <${NETWORK_IDS.join("|")}> ` +
      `<${tracks.map((t) => t.name).join("|")}> <call as hex>`,
  )
  process.exit(1)
}

const built = await buildProposal(lib, network, track, bytes)
const proposal = makeProposal({ network, call: built.tree })
console.log("title", proposal.title)
console.log("undecoded on", proposal.undecoded.length > 0 ? proposal.undecoded : "nothing")
console.log("call hash", built.proposal.hash)
console.log("public preimage", built.calls.public_preimage_hash, built.calls.public_preimage_len)
console.log("submission deposit", built.submissionDeposit)
console.log("enacts after", built.enactsAfter, "blocks")
// The referenda on the track are read whatever is switched on by default, as on the page.
const snapshot = await loadSnapshot(undefined, withProposed(DEFAULT_GROUPS, [track.id]))
const existing = existingProposal(built, snapshot.proposals)
console.log("already proposed:", existing ? `${existing.id} (${existing.title})` : "no")
if (track.whitelisted) {
  const fellowship = await (await fellowshipSubmitTx(built)).getEncodedData()
  console.log("fellowship tx", toHex(fellowship).slice(0, 60), "…")
}
const open = await (await publicSubmitTx(built)).getEncodedData()
console.log("public tx", toHex(open).slice(0, 60), "…")
process.exit(0)
