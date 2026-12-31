// Dev tool: Check the conversion of the salary to DOT against live chains. Run with
// `npx tsx scripts/convert.ts [address] [amount of HOLLAR]`. It reads what the account holds on
// Asset Hub, and dry-runs the trip by way of Hydration: on Asset Hub, on Hydration, and on Asset
// Hub again. Never signs or submits anything.
// With no address, it picks an account that holds HOLLAR on Asset Hub.
import { toHex } from "polkadot-api/utils"
import { assetHubApi } from "../src/chains"
import {
  DEFAULT_SLIPPAGE,
  HOLLAR_TOKEN,
  loadHoldings,
  quoteTrip,
  SALARY_TOKENS,
} from "../src/gov/convert"

const units = (amount: bigint, decimals: number) => {
  const text = amount.toString().padStart(decimals + 1, "0")
  return `${text.slice(0, -decimals)}.${text.slice(-decimals)}`
}

let [address, hollar = "100"] = process.argv.slice(2)
if (!address) {
  // Storage is read since no view function lists the accounts that hold an asset.
  const holders = await assetHubApi().query.ForeignAssets.Account.getEntries(HOLLAR_TOKEN.location)
  const rich = holders.filter((holder) => holder.value.balance > 1_000n * 10n ** 18n)
  address = rich[0].keyArgs[1]
}

const holdings = await loadHoldings(address)
console.log("account", address)
console.log("  DOT", units(holdings.dot, 10))
for (const { token, balance, decimals } of holdings.held)
  console.log(`  ${token.symbol}`, units(balance, decimals))
console.log("looked for:", SALARY_TOKENS.map((token) => token.symbol).join(", "))

const amount = BigInt(hollar) * 10n ** 18n
const started = Date.now()
const quote = await quoteTrip(address, amount, DEFAULT_SLIPPAGE)
const allowed = `${DEFAULT_SLIPPAGE / 100}% slippage`
console.log(`\nquote for ${hollar} HOLLAR with ${allowed}, in ${Date.now() - started} ms`)
console.log("  arrives now          ", units(quote.arrives, 10), "DOT")
console.log("  swap gives at least  ", units(quote.minimum, 10), "DOT")
console.log("  arrives at least     ", units(quote.arrivesAtLeast, 10), "DOT")
console.log("  comes back if refused", units(quote.comesBack, 18), "HOLLAR")
console.log("  comes back at least  ", units(quote.comesBackAtLeast, 18), "HOLLAR")
console.log("  fees on Asset Hub    ", units(quote.fee, 10), "DOT")
console.log("  call", toHex(await quote.tx.getEncodedData()))
process.exit(0)
