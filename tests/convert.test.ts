// The conversion of the salary to DOT by way of Hydration: the transaction, what the dry runs
// are read as, and how the end of a trip is told from the balances.

import { AccountId } from "polkadot-api"
import { fromHex, toHex } from "polkadot-api/utils"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  carried,
  DEFAULT_SLIPPAGE,
  HOLLAR_TOKEN,
  type Holdings,
  isFresh,
  MAX_SLIPPAGE,
  messageTo,
  minimumOf,
  parseSlippage,
  QUOTE_FRESH_MS,
  QUOTES,
  quoteTrip,
  readHydration,
  RETURN_FEE_CAP,
  returnFeeCap,
  ARRIVAL_FEE_CAP,
  arrivalFeeCap,
  SALARY_TOKENS,
  sameXcm,
  tripEnd,
  tripTx,
} from "../src/gov/convert"
import { callCodec } from "./offline"

// The chains that `quoteTrip` asks, when a test stands in for them.
const chain = vi.hoisted(() => ({ assetHub: null as unknown, hydration: null as unknown }))

vi.mock("../src/chains", async (original) => {
  const real = await original<typeof import("../src/chains")>()
  return {
    ...real,
    ...(await import("./offline")),
    assetHubApi: () => chain.assetHub ?? real.assetHubApi(),
    hydrationApi: () => chain.hydration,
  }
})

// The account that the other tests call Alice.
const WHO = "13TRAXTALwNp5vApqwiE74fg8G8ypMyaF9TxRfs4RwrCwxUE"
const WHO_KEY = toHex(AccountId().enc(WHO))
const HOLLAR_UNIT = 10n ** 18n
const DOT_UNIT = 10n ** 10n

const hollar = HOLLAR_TOKEN.location
const hollarOnHydration = {
  parents: 0,
  interior: { type: "X1", value: { type: "GeneralIndex", value: 222n } },
}
const dot = { parents: 1, interior: { type: "Here", value: undefined } }
const para = (id: number) => ({
  parents: 1,
  interior: { type: "X1", value: { type: "Parachain", value: id } },
})
const versioned = (value: unknown) => ({ type: "V5", value })
const fungible = (id: unknown, amount: bigint) => ({
  id,
  fun: { type: "Fungible", value: amount },
})

type Node = { type: string; value: unknown }
const argsOf = (tx: { decodedCall: unknown }) =>
  (tx.decodedCall as { value: { value: Record<string, Node> } }).value.value

describe("the assets that are looked for", () => {
  it("are HOLLAR, dotUSD, USDT, and USDC, each once", () => {
    expect(SALARY_TOKENS.map((token) => token.symbol)).toEqual(["HOLLAR", "dotUSD", "USDT", "USDC"])
    for (const [i, a] of SALARY_TOKENS.entries())
      for (const b of SALARY_TOKENS.slice(i + 1))
        expect(sameXcm(a.location, b.location)).toBe(false)
  })

  it("names an asset of the Assets pallet by pallet 50 and its index", () => {
    for (const token of SALARY_TOKENS) {
      if (token.local === null) continue
      expect(token.location).toEqual({
        parents: 0,
        interior: {
          type: "X2",
          value: [
            { type: "PalletInstance", value: 50 },
            { type: "GeneralIndex", value: BigInt(token.local) },
          ],
        },
      })
    }
  })

  it("converts only HOLLAR, which is asset 222 of Hydration", () => {
    expect(SALARY_TOKENS.filter((token) => token.convertsTo.length > 0)).toEqual([HOLLAR_TOKEN])
    expect(HOLLAR_TOKEN.local).toBeNull()
    expect(hollar).toEqual({
      parents: 1,
      interior: {
        type: "X2",
        value: [
          { type: "Parachain", value: 2034 },
          { type: "GeneralIndex", value: 222n },
        ],
      },
    })
  })
})

describe("slippage", () => {
  it("is read as a percentage, in basis points", () => {
    expect(parseSlippage("0.5")).toBe(50)
    expect(parseSlippage("1")).toBe(100)
    expect(parseSlippage(" 0.25 ")).toBe(25)
    expect(parseSlippage("2.")).toBe(200)
    expect(parseSlippage("0")).toBe(0)
    expect(parseSlippage(String(DEFAULT_SLIPPAGE / 100))).toBe(DEFAULT_SLIPPAGE)
  })

  it("is refused above the most that is allowed, and when it is not such a number", () => {
    expect(parseSlippage(String(MAX_SLIPPAGE / 100))).toBe(MAX_SLIPPAGE)
    expect(parseSlippage("5.01")).toBeNull()
    expect(parseSlippage("50")).toBeNull()
    for (const input of ["", "abc", "-1", "0,5", ".5", "0.555", "1e1", "100"])
      expect(parseSlippage(input)).toBeNull()
  })

  it("lowers the least that a swap may give, rounding down", () => {
    expect(minimumOf(1_000_000n, 50)).toBe(995_000n)
    expect(minimumOf(1_000_000n, 0)).toBe(1_000_000n)
    expect(minimumOf(999n, 50)).toBe(994n)
    expect(minimumOf(1n, 50)).toBe(0n)
  })
})

describe("the transaction", () => {
  const amount = 100n * HOLLAR_UNIT
  const minimum = 1_801_632_168_186n
  const tx = tripTx(WHO, amount, minimum)
  const args = argsOf(tx)
  const program = args.custom_xcm_on_dest.value as Node[]

  it("is the call as Asset Hub encoded it in December 2026, byte for byte", () => {
    // Encoded against the metadata of the live chain, for this account, amount, and minimum.
    const live =
      "0x1f0d05010100c91f0504010200c91f0579030017000010632d5ec76b050205010200c91f05790302051015" +
      "040e0101000105790300010100a10f0813010200c91f0579030013000064a7b3b6e00d000d01020400010100" +
      "6c9e3102dd2c24274667d416e07570ebce6f20ab80ee3fc9917bf4a7568b8fd21608140d010208000101006c" +
      "9e3102dd2c24274667d416e07570ebce6f20ab80ee3fc9917bf4a7568b8fd20f010100010579030004010000" +
      "0bfa38a579a30101100101010000010100a10f08130100000700e40b5402000d010204000101006c9e3102dd" +
      "2c24274667d416e07570ebce6f20ab80ee3fc9917bf4a7568b8fd200"
    const call = callCodec("assetHub")
    expect(toHex(call.enc(tx.decodedCall))).toBe(live)
    expect(call.dec(fromHex(live))).toEqual(tx.decodedCall)
  })

  it("sends the amount of HOLLAR to Hydration, which holds its reserve", () => {
    expect(tx.decodedCall).toMatchObject({
      type: "PolkadotXcm",
      value: { type: "transfer_assets_using_type_and_then" },
    })
    expect(args.dest).toEqual(versioned(para(2034)))
    expect(args.assets).toEqual(versioned([fungible(hollar, amount)]))
    expect(args.assets_transfer_type.type).toBe("DestinationReserve")
    expect(args.remote_fees_id).toEqual(versioned(hollar))
    expect(args.fees_transfer_type.type).toBe("DestinationReserve")
  })

  it("has Hydration swap all of the HOLLAR for at least the minimum of DOT", () => {
    expect(program.map((instruction) => instruction.type)).toEqual([
      "SetErrorHandler",
      "SetAppendix",
      "ExchangeAsset",
      "InitiateReserveWithdraw",
    ])
    expect(program[2].value).toEqual({
      give: {
        type: "Wild",
        value: {
          type: "AllOf",
          value: { id: hollarOnHydration, fun: { type: "Fungible", value: undefined } },
        },
      },
      want: [fungible(dot, minimum)],
      maximal: true,
    })
  })

  it("has the DOT sent to Asset Hub, which may take one DOT at most as its fee", () => {
    const send = program[3].value as { assets: unknown; reserve: unknown; xcm: Node[] }
    expect(send.reserve).toEqual(para(1000))
    expect(send.assets).toMatchObject({
      type: "Wild",
      value: { type: "AllOf", value: { id: dot } },
    })
    expect(send.xcm.map((instruction) => instruction.type)).toEqual([
      "BuyExecution",
      "DepositAsset",
    ])
    expect(send.xcm[0].value).toMatchObject({ fees: fungible(dot, DOT_UNIT) })
  })

  it("lets Asset Hub take one DOT at most of what arrives, or a quarter of a small minimum", () => {
    expect(ARRIVAL_FEE_CAP).toBe(DOT_UNIT)
    expect(arrivalFeeCap(minimum)).toBe(DOT_UNIT)
    expect(arrivalFeeCap(4n * DOT_UNIT)).toBe(DOT_UNIT)
    expect(arrivalFeeCap(DOT_UNIT)).toBe(DOT_UNIT / 4n)
    // The trip that only asks for the price has a minimum of one unit. An amount of zero in a
    // message cannot be decoded, and the dry run of it fails.
    expect(arrivalFeeCap(1n)).toBe(1n)
    expect(returnFeeCap(1n)).toBe(1n)
    const small = argsOf(tripTx(WHO, amount, DOT_UNIT)).custom_xcm_on_dest.value as Node[]
    const send = small[3].value as { xcm: Node[] }
    // The most must be in what arrives, which is at least the minimum, or all of it is trapped.
    expect(send.xcm[0].value).toMatchObject({ fees: fungible(dot, DOT_UNIT / 4n) })
  })

  it("has the HOLLAR sent back to Asset Hub if the swap fails", () => {
    const handler = program[0].value as Node[]
    expect(handler.map((instruction) => instruction.type)).toEqual(["DepositReserveAsset"])
    const back = handler[0].value as { assets: unknown; dest: unknown; xcm: Node[] }
    expect(back.dest).toEqual(para(1000))
    expect(back.assets).toMatchObject({
      type: "Wild",
      value: { type: "AllOf", value: { id: hollarOnHydration } },
    })
    expect(back.xcm.map((instruction) => instruction.type)).toEqual([
      "BuyExecution",
      "DepositAsset",
    ])
    // On Asset Hub the fee is named as Asset Hub names HOLLAR, and is at most one HOLLAR.
    expect(back.xcm[0].value).toMatchObject({ fees: fungible(hollar, HOLLAR_UNIT) })
  })

  it("lets Asset Hub take one HOLLAR at most of what comes back, or a quarter of a small amount", () => {
    expect(RETURN_FEE_CAP).toBe(HOLLAR_UNIT)
    expect(returnFeeCap(5_833n * HOLLAR_UNIT)).toBe(HOLLAR_UNIT)
    expect(returnFeeCap(4n * HOLLAR_UNIT)).toBe(HOLLAR_UNIT)
    expect(returnFeeCap(HOLLAR_UNIT)).toBe(HOLLAR_UNIT / 4n)
    const small = argsOf(tripTx(WHO, HOLLAR_UNIT, minimum)).custom_xcm_on_dest.value as Node[]
    const handler = (small[0].value as Node[])[0].value as { xcm: Node[] }
    expect(handler.xcm[0].value).toMatchObject({ fees: fungible(hollar, HOLLAR_UNIT / 4n) })
  })

  it("leaves what is left on Hydration with the same account", () => {
    const appendix = program[1].value as Node[]
    expect(appendix.map((instruction) => instruction.type)).toEqual([
      "RefundSurplus",
      "DepositAsset",
    ])
  })

  it("gives everything to the account that signs, and to no other", () => {
    const beneficiaries: unknown[] = []
    const walk = (value: unknown) => {
      if (value === null || typeof value !== "object") return
      const node = value as Node
      if (node.type === "DepositAsset")
        beneficiaries.push((node.value as { beneficiary: unknown }).beneficiary)
      for (const inner of Object.values(value)) walk(inner)
    }
    walk(program)
    // On arrival with DOT, on arrival with HOLLAR, and on Hydration.
    expect(beneficiaries).toHaveLength(3)
    for (const beneficiary of beneficiaries)
      expect(beneficiary).toEqual({
        parents: 0,
        interior: {
          type: "X1",
          value: { type: "AccountId32", value: { network: undefined, id: WHO_KEY } },
        },
      })
    // No account is named anywhere else.
    const keys = JSON.stringify(program, (_, v) => (typeof v === "bigint" ? `${v}` : v))
    expect(keys.split(WHO_KEY)).toHaveLength(4)
    expect(keys).not.toMatch(/AccountKey20|AccountIndex64/)
  })

  it("is for the same account whatever prefix its address has", () => {
    const generic = AccountId(42).dec(AccountId().enc(WHO))
    expect(generic).not.toBe(WHO)
    expect(tripTx(generic, amount, minimum).decodedCall).toEqual(tx.decodedCall)
  })
})

describe("comparing values of XCM", () => {
  it("takes a number and a big integer of the same value as the same", () => {
    expect(sameXcm(para(2034), para(2034))).toBe(true)
    expect(
      sameXcm({ type: "GeneralIndex", value: 222 }, { type: "GeneralIndex", value: 222n }),
    ).toBe(true)
    expect(sameXcm(para(2034), para(1000))).toBe(false)
  })

  it("takes a field that is undefined as one that is not there", () => {
    expect(sameXcm(dot, { parents: 1, interior: { type: "Here" } })).toBe(true)
    expect(sameXcm(dot, { parents: 1, interior: { type: "Here", value: 0 } })).toBe(false)
  })

  it("tells apart values of other shapes", () => {
    expect(sameXcm(hollar, hollarOnHydration)).toBe(false)
    expect(sameXcm([1, 2], [1, 2, 3])).toBe(false)
    expect(sameXcm([1], { 0: 1 })).toBe(false)
    expect(sameXcm(null, {})).toBe(false)
    expect(sameXcm("Here", "Here")).toBe(true)
  })
})

describe("what a message carries", () => {
  const withdraw = versioned([
    { type: "WithdrawAsset", value: [fungible(dot, 5n)] },
    { type: "ClearOrigin" },
  ])

  it("is the amount of the asset that its first instruction holds", () => {
    expect(carried(withdraw, "WithdrawAsset", dot)).toBe(5n)
  })

  it("is nothing for another instruction, asset, or version, or for more than one asset", () => {
    expect(carried(withdraw, "ReserveAssetDeposited", dot)).toBeNull()
    expect(carried(withdraw, "WithdrawAsset", hollar)).toBeNull()
    expect(carried({ ...withdraw, type: "V4" }, "WithdrawAsset", dot)).toBeNull()
    const two = versioned([
      { type: "WithdrawAsset", value: [fungible(dot, 5n), fungible(hollar, 1n)] },
    ])
    expect(carried(two, "WithdrawAsset", dot)).toBeNull()
    const item = versioned([
      { type: "WithdrawAsset", value: [{ id: dot, fun: { type: "NonFungible", value: 5n } }] },
    ])
    expect(carried(item, "WithdrawAsset", dot)).toBeNull()
    expect(carried(null, "WithdrawAsset", dot)).toBeNull()
    expect(carried(versioned([]), "WithdrawAsset", dot)).toBeNull()
  })
})

describe("the message that a chain sends on", () => {
  const message = versioned([{ type: "ClearOrigin" }])
  const to = para(2034) as Parameters<typeof messageTo>[1]

  it("is the one message to the destination", () => {
    expect(messageTo([[versioned(para(2034)), [message]]], to, "Asset Hub")).toBe(message)
    // A destination with no message is not a message.
    expect(
      messageTo(
        [
          [versioned(para(2034)), [message]],
          [versioned(para(1000)), []],
        ],
        to,
        "Asset Hub",
      ),
    ).toBe(message)
  })

  it("is refused when there is none, more than one, or one to somewhere else as well", () => {
    const refused = "Asset Hub would not send the one message that is expected"
    expect(() => messageTo([], to, "Asset Hub")).toThrow(refused)
    expect(() => messageTo([[versioned(para(2034)), [message, message]]], to, "Asset Hub")).toThrow(
      refused,
    )
    expect(() => messageTo([[versioned(para(1000)), [message]]], to, "Asset Hub")).toThrow(refused)
    expect(() =>
      messageTo(
        [
          [versioned(para(2034)), [message]],
          [versioned(para(1000)), [message]],
        ],
        to,
        "Asset Hub",
      ),
    ).toThrow(refused)
  })
})

describe("what Hydration would do", () => {
  // The shapes are those that Hydration gave in December 2026.
  const swapMessage = versioned([
    { type: "WithdrawAsset", value: [fungible(dot, 1_810_000_000_000n)] },
    { type: "ClearOrigin" },
  ])
  const backMessage = versioned([
    { type: "ReserveAssetDeposited", value: [fungible(hollar, 99n * HOLLAR_UNIT)] },
    { type: "ClearOrigin" },
  ])
  const run = (outcome: string, message: unknown, events: unknown[] = []) => ({
    success: true,
    value: {
      execution_result: { type: outcome, value: {} },
      emitted_events: [{ type: "Router", value: { type: "Executed", value: {} } }, ...events],
      forwarded_xcms: [[versioned(para(1000)), [message]]],
    },
  })

  it("is a swap when it runs the whole message and sends DOT to Asset Hub", () => {
    expect(readHydration(run("Complete", swapMessage))).toEqual({
      type: "swapped",
      dot: 1_810_000_000_000n,
      message: swapMessage,
    })
  })

  it("is a refusal when it stops and sends the HOLLAR back to Asset Hub", () => {
    expect(readHydration(run("Incomplete", backMessage))).toEqual({
      type: "refused",
      hollar: 99n * HOLLAR_UNIT,
      message: backMessage,
    })
  })

  it("is not trusted when the outcome and what is sent on do not fit", () => {
    const unexpected = "Hydration would not do with the message what is expected"
    expect(() => readHydration(run("Incomplete", swapMessage))).toThrow(unexpected)
    expect(() => readHydration(run("Complete", backMessage))).toThrow(unexpected)
    expect(() => readHydration(run("Error", swapMessage))).toThrow(unexpected)
  })

  it("is not trusted when anything would be trapped", () => {
    const trapped = { type: "PolkadotXcm", value: { type: "AssetsTrapped", value: {} } }
    expect(() => readHydration(run("Complete", swapMessage, [trapped]))).toThrow(
      "Hydration would trap what it is sent",
    )
  })

  it("is not trusted when the dry run failed or has another shape", () => {
    const failed = "Hydration could not dry-run the message"
    expect(() => readHydration({ success: false, value: { type: "Unimplemented" } })).toThrow(
      failed,
    )
    expect(() => readHydration(null)).toThrow(failed)
    expect(() => readHydration({ success: true, value: {} })).toThrow(failed)
    expect(() =>
      readHydration({ success: true, value: { execution_result: { type: "Complete" } } }),
    ).toThrow(failed)
  })

  it("is not trusted when it sends nothing, or something to another chain", () => {
    const none = { ...run("Complete", swapMessage) }
    none.value = { ...none.value, forwarded_xcms: [] }
    expect(() => readHydration(none)).toThrow("Hydration would not send the one message")
    const elsewhere = { ...run("Complete", swapMessage) }
    elsewhere.value = {
      ...elsewhere.value,
      forwarded_xcms: [[versioned(para(2000)), [swapMessage]]],
    }
    expect(() => readHydration(elsewhere)).toThrow("Hydration would not send the one message")
  })
})

describe("the end of a trip", () => {
  const holdings = (dotBalance: bigint, hollarBalance: bigint): Holdings => ({
    address: WHO,
    dot: dotBalance,
    held: hollarBalance > 0n ? [{ token: HOLLAR_TOKEN, balance: hollarBalance, decimals: 18 }] : [],
    loadedAt: 0,
  })
  const amount = 100n * HOLLAR_UNIT
  const fee = 300_000_000n
  const quote = {
    amount,
    arrivesAtLeast: 180n * DOT_UNIT,
    // Hydration's fee, and the one HOLLAR that Asset Hub may take at most.
    comesBackAtLeast: amount - HOLLAR_UNIT / 20n - HOLLAR_UNIT,
    fee,
    before: holdings(10n * DOT_UNIT, 500n * HOLLAR_UNIT),
  }

  it("does not show while nothing has changed, or only the HOLLAR has left", () => {
    expect(tripEnd(quote, quote.before)).toBeNull()
    expect(tripEnd(quote, holdings(10n * DOT_UNIT - fee, 400n * HOLLAR_UNIT))).toBeNull()
  })

  it("is the DOT arriving once the balance has risen by about the least that may arrive", () => {
    const gained = 181n * DOT_UNIT - fee
    expect(tripEnd(quote, holdings(10n * DOT_UNIT + gained, 400n * HOLLAR_UNIT))).toEqual({
      type: "arrived",
      gained,
    })
    // The least that may arrive, after fees of up to twice the estimate.
    const least = quote.arrivesAtLeast - 2n * fee
    expect(tripEnd(quote, holdings(10n * DOT_UNIT + least, 400n * HOLLAR_UNIT))?.type).toBe(
      "arrived",
    )
    expect(tripEnd(quote, holdings(10n * DOT_UNIT + least - 1n, 400n * HOLLAR_UNIT))).toBeNull()
  })

  it("is the HOLLAR coming back when nearly all of it, but not all, is there again", () => {
    const back = amount - HOLLAR_UNIT / 20n
    expect(tripEnd(quote, holdings(10n * DOT_UNIT - fee, 400n * HOLLAR_UNIT + back))).toEqual({
      type: "returned",
      hollar: back,
    })
    // Short by twice the most that the way back may cost, and by one unit more.
    const most = 2n * (amount - quote.comesBackAtLeast)
    const after = (lost: bigint) => holdings(10n * DOT_UNIT - fee, 500n * HOLLAR_UNIT - lost)
    expect(tripEnd(quote, after(most))?.type).toBe("returned")
    expect(tripEnd(quote, after(most + 1n))).toBeNull()
    expect(tripEnd(quote, after(1n))?.type).toBe("returned")
  })

  it("does not take the HOLLAR leaving for it coming back, however small the amount", () => {
    // Of so little, the way back may cost all of it, and nothing back is still nothing.
    const little = HOLLAR_UNIT / 10n
    const tiny = {
      ...quote,
      amount: little,
      comesBackAtLeast: little - HOLLAR_UNIT / 20n - little / 4n,
      before: holdings(10n * DOT_UNIT, little),
    }
    expect(2n * (tiny.amount - tiny.comesBackAtLeast)).toBeGreaterThanOrEqual(tiny.amount)
    expect(tripEnd(tiny, holdings(10n * DOT_UNIT - fee, 0n))).toBeNull()
    expect(tripEnd(tiny, holdings(10n * DOT_UNIT - fee, little / 2n))?.type).toBe("returned")
  })

  it("does not take other HOLLAR that the account is paid for the HOLLAR coming back", () => {
    // 60 HOLLAR from elsewhere, while the 100 are on their way.
    expect(tripEnd(quote, holdings(10n * DOT_UNIT - fee, 460n * HOLLAR_UNIT))).toBeNull()
    // A salary that is claimed after two salaries were converted.
    const salary = 5_833n * HOLLAR_UNIT
    const both = {
      ...quote,
      amount: 2n * salary,
      comesBackAtLeast: 2n * salary - HOLLAR_UNIT - HOLLAR_UNIT / 20n,
      before: holdings(10n * DOT_UNIT, 2n * salary),
    }
    expect(tripEnd(both, holdings(10n * DOT_UNIT - fee, salary))).toBeNull()
  })

  it("tells a trip of everything the account held, which leaves no HOLLAR behind", () => {
    const all = { ...quote, before: holdings(10n * DOT_UNIT, amount) }
    expect(tripEnd(all, holdings(10n * DOT_UNIT - fee, 0n))).toBeNull()
    expect(tripEnd(all, holdings(190n * DOT_UNIT, 0n))?.type).toBe("arrived")
    expect(tripEnd(all, holdings(10n * DOT_UNIT - fee, amount - 1n))?.type).toBe("returned")
  })

  it("is never told to have arrived for a trip that gives less than twice its fees", () => {
    const small = { ...quote, arrivesAtLeast: 2n * fee }
    expect(tripEnd(small, holdings(10n * DOT_UNIT + 2n * fee, 400n * HOLLAR_UNIT))).toBeNull()
  })
})

describe("a quote", () => {
  it("may be acted on for two minutes", () => {
    expect(QUOTE_FRESH_MS).toBe(120_000)
    expect(isFresh({ quotedAt: 1_000 }, 1_000)).toBe(true)
    expect(isFresh({ quotedAt: 1_000 }, 1_000 + QUOTE_FRESH_MS - 1)).toBe(true)
    expect(isFresh({ quotedAt: 1_000 }, 1_000 + QUOTE_FRESH_MS)).toBe(false)
  })
})

describe("a quote from the chains", () => {
  const FEE_POT = "13UVJyLkAxdQn6zM3Gz49SmCLi8SZW3bdtm7DTY29ScavqW2"
  const amount = 100n * HOLLAR_UNIT

  /** What the stand-in chains hold and charge. A test changes what it is about. */
  const world = {
    hollar: 500n * HOLLAR_UNIT,
    dot: 10n * DOT_UNIT,
    /** The DOT that each swap on Hydration gives, in the order that they are asked. */
    swaps: [181n * DOT_UNIT],
    hydrationFee: HOLLAR_UNIT / 20n,
    arrivalFee: 68_000_000n,
    returnFee: HOLLAR_UNIT / 250n,
    delivery: 313_250_000n,
    txFee: 28_000_000n,
    accepts: true,
    feeAsset: dot as unknown,
    trapsReturn: false,
    trapsArrival: false,
    /** The event that Asset Hub gives when it traps what comes back, or fails to trap it. */
    trapEvent: "AssetsTrapped",
    /** Whether Asset Hub runs the whole message that brings the DOT. */
    completes: true,
    /** Whether Asset Hub answers a dry run of an arrival at all. */
    answers: true,
    payee: WHO,
  }
  const fresh = { ...world }
  /** The calls that Asset Hub was asked to dry-run, and the messages that it was asked about. */
  let calls: { origin: unknown; call: unknown }[] = []
  let arrivals: unknown[] = []

  const event = (pallet: string, name: string, value: unknown) => ({
    type: pallet,
    value: { type: name, value },
  })
  /** The amount of the one asset that a transaction sends. */
  const sent = (assets: Node) => (assets.value as { fun: { value: bigint } }[])[0].fun.value
  const wanted = (message: unknown) => {
    const program = (message as { value: Node[] }).value
    const exchange = program.find((instruction) => instruction.type === "ExchangeAsset")
    return (exchange!.value as { want: { fun: { value: bigint } }[] }).want[0].fun.value
  }

  beforeEach(async () => {
    Object.assign(world, fresh, { swaps: [...fresh.swaps] })
    calls = []
    arrivals = []
    const real = (
      await vi.importActual<typeof import("../src/chains")>("../src/chains")
    ).assetHubApi()
    const build = real.tx.PolkadotXcm.transfer_assets_using_type_and_then
    chain.assetHub = {
      tx: {
        PolkadotXcm: {
          transfer_assets_using_type_and_then: (args: Parameters<typeof build>[0]) => {
            const { decodedCall } = build(args)
            return {
              decodedCall,
              getEncodedData: async () => callCodec("assetHub").enc(decodedCall),
            }
          },
        },
      },
      view: {
        ForeignAssets: {
          balance_of: async () => world.hollar,
          get_metadata: async () => ({ decimals: 18 }),
        },
        Assets: { balance_of: async () => undefined, get_metadata: async () => undefined },
      },
      query: { System: { Account: { getValue: async () => ({ data: { free: world.dot } }) } } },
      apis: {
        DryRunApi: {
          dry_run_call: async (origin: unknown, call: unknown) => {
            calls.push({ origin, call })
            const args = (call as { value: { value: Record<string, Node> } }).value.value
            return {
              success: true,
              value: {
                execution_result: { success: world.accepts, value: {} },
                emitted_events: [
                  event("PolkadotXcm", "FeesPaid", {
                    fees: [fungible(world.feeAsset, world.delivery)],
                  }),
                ],
                // As Asset Hub does, the message starts with the HOLLAR and ends with the
                // program.
                forwarded_xcms: [
                  [
                    versioned(para(2034)),
                    [
                      versioned([
                        {
                          type: "WithdrawAsset",
                          value: [fungible(hollarOnHydration, sent(args.assets))],
                        },
                        ...(args.custom_xcm_on_dest.value as Node[]),
                      ]),
                    ],
                  ],
                ],
              },
            }
          },
          dry_run_xcm: async (_origin: unknown, message: unknown) => {
            arrivals.push(message)
            if (!world.answers) throw new Error("Incompatible runtime entry")
            const dotIn = carried(message, "WithdrawAsset", dot)
            const hollarIn = carried(message, "ReserveAssetDeposited", hollar)
            const events =
              dotIn !== null
                ? [
                    event("Balances", "Deposit", {
                      who: world.payee,
                      amount: dotIn - world.arrivalFee,
                    }),
                    event("Balances", "Deposit", { who: FEE_POT, amount: world.arrivalFee }),
                  ]
                : [
                    event("ForeignAssets", "Deposited", {
                      asset_id: hollar,
                      who: FEE_POT,
                      amount: world.returnFee,
                    }),
                    event("ForeignAssets", "Deposited", {
                      asset_id: hollar,
                      who: world.payee,
                      amount: hollarIn! - world.returnFee,
                    }),
                  ]
            if (dotIn === null ? world.trapsReturn : world.trapsArrival)
              events.push(event("PolkadotXcm", world.trapEvent, {}))
            const outcome = dotIn === null || world.completes ? "Complete" : "Incomplete"
            return {
              success: true,
              value: { execution_result: { type: outcome, value: {} }, emitted_events: events },
            }
          },
        },
        TransactionPaymentCallApi: {
          query_call_info: async () => ({ partial_fee: world.txFee }),
        },
      },
    }
    chain.hydration = {
      apis: {
        DryRunApi: {
          dry_run_xcm: async (_origin: unknown, message: unknown) => {
            // A swap that is not asked to give more than any swap could is one of `swaps`.
            const possible = wanted(message) < 10n ** 20n
            const gives = possible ? (world.swaps.shift() ?? fresh.swaps[0]) : 0n
            const swaps = possible && wanted(message) <= gives
            const back = swaps
              ? [{ type: "WithdrawAsset", value: [fungible(dot, gives)] }]
              : [
                  {
                    type: "ReserveAssetDeposited",
                    value: [
                      fungible(
                        hollar,
                        carried(message, "WithdrawAsset", hollarOnHydration)! - world.hydrationFee,
                      ),
                    ],
                  },
                ]
            return {
              success: true,
              value: {
                execution_result: { type: swaps ? "Complete" : "Incomplete", value: {} },
                emitted_events: [],
                forwarded_xcms: [[versioned(para(1000)), [versioned(back)]]],
              },
            }
          },
        },
      },
    }
  })

  afterEach(() => {
    chain.assetHub = null
    chain.hydration = null
  })

  const programOf = (tx: { decodedCall: unknown }) => argsOf(tx).custom_xcm_on_dest.value as Node[]

  it("builds the transaction with the minimum that the price and the slippage give", async () => {
    const quote = await quoteTrip(WHO, amount, 50)
    const minimum = minimumOf(181n * DOT_UNIT, 50)
    expect(quote.minimum).toBe(minimum)
    expect(wanted({ value: programOf(quote.tx) })).toBe(minimum)
    // It is not the transaction that only asked for the price.
    expect(minimum).toBeGreaterThan(1n)
    expect(quote.tx.decodedCall).toEqual(tripTx(WHO, amount, minimum).decodedCall)
  })

  it("dry-runs the transaction that it gives, as the account, to the arrival", async () => {
    const quote = await quoteTrip(WHO, amount, 50)
    expect(calls).toContainEqual({
      origin: { type: "system", value: { type: "Signed", value: WHO } },
      call: quote.tx.decodedCall,
    })
    // Both ends were taken to Asset Hub: the DOT, and the HOLLAR of a swap that fails.
    expect(arrivals.map((message) => carried(message, "WithdrawAsset", dot))).toContain(
      181n * DOT_UNIT,
    )
    expect(arrivals.map((message) => carried(message, "ReserveAssetDeposited", hollar))).toContain(
      amount - world.hydrationFee,
    )
  })

  it("counts what the account is given, and not what the chain keeps", async () => {
    const quote = await quoteTrip(WHO, amount, 50)
    expect(quote.arrives).toBe(181n * DOT_UNIT - world.arrivalFee)
    expect(quote.arrivesAtLeast).toBe(quote.minimum - world.arrivalFee)
    expect(quote.comesBack).toBe(amount - world.hydrationFee - world.returnFee)
    expect(quote.comesBackAtLeast).toBe(amount - world.hydrationFee - HOLLAR_UNIT)
    expect(quote.fee).toBe(world.txFee + world.delivery)
    expect(quote.before.dot).toBe(world.dot)
    expect(quote).toMatchObject({ who: WHO, amount, to: "DOT", slippage: 50 })
    // The form asks for a quote by its target.
    expect(QUOTES[quote.to]).toBe(quoteTrip)
  })

  it("refuses an amount that the account does not hold, and inputs out of range", async () => {
    world.hollar = amount - 1n
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("holds less HOLLAR")
    await expect(quoteTrip(WHO, 0n, 50)).rejects.toThrow("more than zero")
    await expect(quoteTrip(WHO, amount, MAX_SLIPPAGE + 1)).rejects.toThrow("out of range")
    await expect(quoteTrip(WHO, amount, 0.5)).rejects.toThrow("out of range")
    expect(calls).toEqual([])
  })

  it("refuses when Asset Hub would reject the transaction", async () => {
    world.accepts = false
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("would be rejected")
  })

  it("refuses when the fee of delivery is not in DOT", async () => {
    world.feeAsset = hollar
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("something other than DOT")
  })

  it("refuses when the price falls below the minimum while it is asked", async () => {
    world.swaps = [181n * DOT_UNIT, 170n * DOT_UNIT]
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("The price moved")
  })

  it("refuses when what arrives would go to another account", async () => {
    world.payee = FEE_POT
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("would be given nothing")
  })

  it("refuses when the HOLLAR of a swap that fails would be trapped, or burned", async () => {
    world.trapsReturn = true
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("What comes back would not be")
    world.trapEvent = "AssetsTrapFailed"
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("What comes back would not be")
  })

  it("refuses when the DOT that arrives would be trapped, or burned", async () => {
    world.trapsArrival = true
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("The DOT that arrives would not be")
    world.trapEvent = "AssetsTrapFailed"
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("The DOT that arrives would not be")
  })

  it("refuses when Asset Hub would not run the whole message that brings the DOT", async () => {
    world.completes = false
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("The DOT that arrives would not be")
  })

  it("says so plainly when a dry run fails or cannot be read", async () => {
    world.answers = false
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow(
      "The dry run on Asset Hub failed, or gave an answer that the page cannot read",
    )
  })

  it("refuses when Hydration would not swap at any price", async () => {
    world.swaps = [0n]
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("would not swap the HOLLAR")
  })

  it("refuses an amount whose swap gives too little for a minimum", async () => {
    world.swaps = [1n]
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("too small to convert")
  })

  it("refuses when the fee for the DOT is near the most that may be taken", async () => {
    // The most is a quarter of the minimum here, and the fee must fit in it 10 times.
    const gives = 41n * world.arrivalFee
    world.swaps = [gives, gives]
    expect(arrivalFeeCap(minimumOf(gives, 50))).toBeGreaterThanOrEqual(10n * world.arrivalFee)
    await expect(quoteTrip(WHO, amount, 50)).resolves.toBeDefined()
    const less = 40n * world.arrivalFee
    world.swaps = [less, less]
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("fee for the DOT that arrives")
  })

  it("refuses an amount of which too little would come back for the most to be there", async () => {
    // A quarter of the amount may be taken, and twice that must come back from Hydration.
    const small = HOLLAR_UNIT / 10n
    world.returnFee = 0n
    world.hydrationFee = small / 2n
    await expect(quoteTrip(WHO, small, 50)).resolves.toBeDefined()
    world.hydrationFee = small / 2n + 1n
    await expect(quoteTrip(WHO, small, 50)).rejects.toThrow("fee for taking the HOLLAR back")
  })

  it("refuses when the fee of coming back is near the most that may be taken", async () => {
    world.returnFee = HOLLAR_UNIT / 10n
    await expect(quoteTrip(WHO, amount, 50)).resolves.toBeDefined()
    world.returnFee = HOLLAR_UNIT / 10n + 1n
    await expect(quoteTrip(WHO, amount, 50)).rejects.toThrow("fee for taking the HOLLAR back")
  })
})
