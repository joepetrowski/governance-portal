// What a Fellowship member holds on Asset Hub of the assets that salaries are paid in, and the
// conversion of the salary to DOT.
//
// One way to convert is offered: HOLLAR by way of Hydration, in one transaction on Asset Hub.
// `PolkadotXcm.transfer_assets_using_type_and_then` sends the HOLLAR to Hydration with a program
// that Hydration runs on arrival. The program swaps all of it for DOT, if the swap gives at least
// a minimum, and sends the DOT to the same account on Asset Hub. If the swap fails, it sends the
// HOLLAR back to the account on Asset Hub instead. The account signs once, on Asset Hub, and needs
// nothing on Hydration.
//
// How the chains behave was established by dry-running the trip on both, in December 2026, and
// `scripts/convert.ts` does so again:
//
// - Hydration holds the reserve of HOLLAR, so Asset Hub burns what is sent and tells Hydration to
//   release as much (`DestinationReserve`). Asset Hub names HOLLAR by its location from Asset Hub,
//   and Hydration by `GeneralIndex(222)`, which is the same location seen from Hydration.
// - Hydration takes its fee from the HOLLAR that arrives. `ExchangeAsset` sells what is left
//   through Hydration's router, and fails if that gives less than what is wanted.
// - Asset Hub holds the reserve of DOT, so Hydration burns the DOT and tells Asset Hub to release
//   as much to the account (`InitiateReserveWithdraw`). Asset Hub takes its fee from that DOT.
//   The most that it may take must be in what arrives, or all of it is trapped: A dry run with
//   one unit more than arrives showed that. So the most is far below the minimum of the swap,
//   which is the least that arrives. See `arrivalFeeCap`.
// - When the swap fails, the error handler deposits the HOLLAR with Asset Hub's account on
//   Hydration and tells Asset Hub to mint as much to the account (`DepositReserveAsset`). Asset
//   Hub takes its fee from that HOLLAR, by swapping some of it for DOT in its own pool of the
//   two. That pool held about three HOLLAR, so whoever trades in it moves its price a long way.
//   The most that Asset Hub may take is therefore `RETURN_FEE_CAP`, a small amount, and not a
//   share of what comes back, except that it is a quarter of an amount that is small itself. If
//   the fee came to more than that, Asset Hub would not take it, and what comes back would be
//   trapped there. `quoteTrip` refuses while the fee is not well below the most.
// - Hydration gives back the part of its fee that it did not use once the program has run. The
//   appendix deposits it in the same account on Hydration. Without that, it would be trapped.
//   It was less than 0.001 HOLLAR.
//
// Nothing here is taken on trust when a member converts: `quoteTrip` dry-runs the very call that
// is signed on Asset Hub, the message that it sends on Hydration, and the message that Hydration
// sends on Asset Hub, and refuses unless each does what is expected. It does the same for the
// trip of a swap that fails.
//
// The balances of the assets are asked of view functions of Asset Hub. No runtime API or view
// function gives the balance of DOT alone, so it is read from storage. (The runtime API
// `FungiblesApi.query_account_balances` gives every balance of an account, but walks every asset
// of the chain to do so.)

import { AccountId } from "polkadot-api"
import { toHex } from "polkadot-api/utils"
import { assetHubApi, HYDRATION, hydrationApi } from "../chains"
import { orReject } from "../util"
import { sameAccount } from "./proxy"

type Api = ReturnType<typeof assetHubApi>
type TripArgs = Parameters<Api["tx"]["PolkadotXcm"]["transfer_assets_using_type_and_then"]>[0]
type Latest<T> = T extends { type: "V5"; value: infer V } ? V : never
/** An XCM location, of version 5. */
type XcmLocation = Latest<TripArgs["dest"]>
/** An XCM instruction, of version 5. */
type Instruction = Latest<TripArgs["custom_xcm_on_dest"]>[number]
/** A versioned XCM message, as the dry runs give and take it. */
type Message = TripArgs["custom_xcm_on_dest"]

/** An asset of Asset Hub's `Assets` pallet, by its index. */
const local = (index: number): XcmLocation => ({
  parents: 0,
  interior: {
    type: "X2",
    value: [
      { type: "PalletInstance", value: 50 },
      { type: "GeneralIndex", value: BigInt(index) },
    ],
  },
})

const parachain = (id: number): XcmLocation => ({
  parents: 1,
  interior: { type: "X1", value: { type: "Parachain", value: id } },
})

/** HOLLAR as Asset Hub names it: asset 222 of Hydration. */
const HOLLAR: XcmLocation = {
  parents: 1,
  interior: {
    type: "X2",
    value: [
      { type: "Parachain", value: HYDRATION.paraId },
      { type: "GeneralIndex", value: 222n },
    ],
  },
}
/** HOLLAR as Hydration names it. */
const HOLLAR_ON_HYDRATION: XcmLocation = {
  parents: 0,
  interior: { type: "X1", value: { type: "GeneralIndex", value: 222n } },
}
/** DOT, as both Asset Hub and Hydration name it. */
const DOT: XcmLocation = { parents: 1, interior: { type: "Here", value: undefined } }
/** Hydration, from Asset Hub. */
const TO_HYDRATION = parachain(HYDRATION.paraId)
/** Asset Hub, from Hydration. */
const TO_ASSET_HUB = parachain(1000)

/** An asset of Asset Hub that the salary is paid in, or may come to be. */
export interface SalaryToken {
  /**
   * What the page calls it. The asset is known by its location, so this is not the symbol that
   * the chain has for it, which whoever owns the asset can change.
   */
  symbol: string
  /** Its location from Asset Hub. */
  location: XcmLocation
  /** Its index in Asset Hub's `Assets` pallet, or null for an asset of `ForeignAssets`. */
  local: number | null
  /** What the page can convert it to, in the order that it offers them. Empty for nothing. */
  convertsTo: ConvertTarget[]
}

/**
 * What the page can convert a salary to. Only DOT for now, by way of Hydration. A stablecoin such
 * as dotUSD is meant to follow, and with it other ways, such as the pools of Asset Hub. The form
 * lets the member choose among these, and a quote names the way that it takes.
 */
export type ConvertTarget = "DOT"

/** HOLLAR, the one asset that the page can convert, by way of Hydration. */
export const HOLLAR_TOKEN: SalaryToken = {
  symbol: "HOLLAR",
  location: HOLLAR,
  local: null,
  convertsTo: ["DOT"],
}

/**
 * The assets that are looked for in a member's account, and no others: HOLLAR, in which the
 * salary is paid in December 2026, and the dollar assets that it was paid in before or may be
 * paid in next. dotUSD is the asset that Asset Hub's `Psm` pallet mints.
 */
export const SALARY_TOKENS: SalaryToken[] = [
  HOLLAR_TOKEN,
  { symbol: "dotUSD", location: local(7873), local: 7873, convertsTo: [] },
  { symbol: "USDT", location: local(1984), local: 1984, convertsTo: [] },
  { symbol: "USDC", location: local(1337), local: 1337, convertsTo: [] },
]

/** What an account holds of one of `SALARY_TOKENS`. */
export interface Holding {
  /** The asset. */
  token: SalaryToken
  /** How much the account holds, in the smallest unit of the asset. */
  balance: bigint
  /** The decimal places of the asset, as the chain has them. */
  decimals: number
}

/** What an account holds on Asset Hub, as read at one moment. */
export interface Holdings {
  /** The account. */
  address: string
  /** Its free balance of DOT, which includes what is locked. */
  dot: bigint
  /** What it holds of each of `SALARY_TOKENS`, leaving out those that it holds none of. */
  held: Holding[]
  /**
   * Wall-clock time at which the read began, in milliseconds. What it shows is no newer than
   * that.
   */
  loadedAt: number
}

const READ_TIMEOUT_MS = 20_000
const DRY_RUN_TIMEOUT_MS = 30_000

/**
 * Read what an account holds on Asset Hub of DOT and of each of `SALARY_TOKENS`. An asset whose
 * decimal places the chain does not give is left out, since its amounts could not be shown.
 */
export async function loadHoldings(address: string): Promise<Holdings> {
  const loadedAt = Date.now()
  const api = assetHubApi()
  const read = async (token: SalaryToken): Promise<Holding | null> => {
    const balance =
      token.local === null
        ? await api.view.ForeignAssets.balance_of(address, token.location)
        : await api.view.Assets.balance_of(address, token.local)
    if (!balance) return null
    const metadata =
      token.local === null
        ? await api.view.ForeignAssets.get_metadata(token.location)
        : await api.view.Assets.get_metadata(token.local)
    return metadata ? { token, balance, decimals: metadata.decimals } : null
  }
  const [account, ...held] = await orReject(
    Promise.all([
      // No runtime API or view function gives the balance of DOT alone.
      api.query.System.Account.getValue(address),
      ...SALARY_TOKENS.map(read),
    ]),
    READ_TIMEOUT_MS,
    "Timed out reading the balances",
  )
  return {
    address,
    dot: account.data.free,
    held: held.filter((holding) => holding !== null),
    loadedAt,
  }
}

/** What the account holds of an asset, or zero. */
export const balanceOf = (holdings: Holdings, token: SalaryToken) =>
  holdings.held.find((holding) => holding.token === token)?.balance ?? 0n

/** The parts in a whole of a basis point. */
const BASIS = 10_000n

/** The slippage that a conversion allows unless the member sets another, in basis points. */
export const DEFAULT_SLIPPAGE = 100
/** The most slippage that a conversion may allow, in basis points. */
export const MAX_SLIPPAGE = 500

/**
 * The slippage that a user typed as a percentage, such as "0.5", in basis points. Null if it is
 * not a number with at most two decimal places, or is above `MAX_SLIPPAGE`. Only digits and a
 * period are accepted, as for amounts.
 */
export function parseSlippage(input: string): number | null {
  const match = /^(\d{1,2})(?:\.(\d{0,2}))?$/.exec(input.trim())
  if (!match) return null
  const points = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"))
  return points <= MAX_SLIPPAGE ? points : null
}

/**
 * The least that a swap may give, when it gives `expected` now and may give `slippage` basis
 * points less. Rounded down.
 */
export const minimumOf = (expected: bigint, slippage: number) =>
  (expected * (BASIS - BigInt(slippage))) / BASIS

/**
 * A minimum that no swap can give. A trip with it shows what happens when the swap fails. It is
 * 100 billion billion DOT.
 */
const UNREACHABLE = 10n ** 30n

/**
 * The most HOLLAR that Asset Hub may take as its fee when the HOLLAR of a swap that failed comes
 * back: one HOLLAR. The fee was about 0.004 HOLLAR in December 2026. It is paid by a swap in a
 * small pool, so a share of the amount as the most would let whoever moves the price of that
 * pool take that share.
 */
export const RETURN_FEE_CAP = 10n ** 18n

/**
 * The most DOT that Asset Hub may take as its fee when the DOT of a swap arrives: one DOT. The
 * fee was about 0.007 DOT in December 2026.
 */
export const ARRIVAL_FEE_CAP = 10n ** 10n

/**
 * The most that Asset Hub may take as its fee from an arrival: `most`, or a quarter of `amount`
 * if that is less. Asset Hub traps all of an arrival that holds less than the most, so the most
 * must stay well below what arrives, which is somewhat less than `amount`. It is never zero,
 * since no chain can decode an amount of zero in a message.
 */
const feeCap = (amount: bigint, most: bigint) => {
  const quarter = amount / 4n
  return quarter >= most ? most : quarter > 0n ? quarter : 1n
}

/**
 * The most that Asset Hub may take of what comes back of `amount` of HOLLAR when the swap fails:
 * `RETURN_FEE_CAP`, or a quarter of the amount if that is less.
 */
export const returnFeeCap = (amount: bigint) => feeCap(amount, RETURN_FEE_CAP)

/**
 * The most that Asset Hub may take of the DOT of a swap that gives at least `minimum`:
 * `ARRIVAL_FEE_CAP`, or a quarter of the minimum if that is less.
 */
export const arrivalFeeCap = (minimum: bigint) => feeCap(minimum, ARRIVAL_FEE_CAP)

/**
 * How many times Asset Hub's fee for an arrival must fit in the most that it may take, for a
 * quote to be given. With less room, a small rise of the fee could trap what arrives. The fee
 * for HOLLAR depends on the price in a small pool.
 */
const FEE_ROOM = 10n

/**
 * How many times the most that Asset Hub may take must fit in what arrives, for a quote to be
 * given. With less room, a small rise of Hydration's fee could leave less than the most.
 */
const CAP_ROOM = 2n

/** The account `who` as a location within a chain. */
function accountLocation(who: string): XcmLocation {
  const id = toHex(AccountId().enc(who))
  return {
    parents: 0,
    interior: { type: "X1", value: { type: "AccountId32", value: { network: undefined, id } } },
  }
}

/**
 * The transaction on Asset Hub that sends `amount` of HOLLAR from `who` to Hydration, has it
 * swapped there for at least `minimum` of DOT, and has the DOT sent to `who` on Asset Hub. If the
 * swap fails, the HOLLAR is sent back to `who` on Asset Hub instead. See the top of this file.
 */
export function tripTx(who: string, amount: bigint, minimum: bigint) {
  const beneficiary = accountLocation(who)
  const unlimited = { type: "Unlimited", value: undefined } as const
  const everything = (id: XcmLocation) =>
    ({
      type: "Wild",
      value: { type: "AllOf", value: { id, fun: { type: "Fungible", value: undefined } } },
    }) as const
  const deposit = (count: number): Instruction => ({
    type: "DepositAsset",
    value: { assets: { type: "Wild", value: { type: "AllCounted", value: count } }, beneficiary },
  })
  // What Asset Hub does with what arrives: It takes its fee, of at most `most` of the asset,
  // and gives the rest to the account.
  const arrive = (id: XcmLocation, most: bigint): Instruction[] => [
    {
      type: "BuyExecution",
      value: { fees: { id, fun: { type: "Fungible", value: most } }, weight_limit: unlimited },
    },
    deposit(1),
  ]
  const onHydration: Instruction[] = [
    {
      type: "SetErrorHandler",
      value: [
        {
          type: "DepositReserveAsset",
          value: {
            assets: everything(HOLLAR_ON_HYDRATION),
            dest: TO_ASSET_HUB,
            xcm: arrive(HOLLAR, returnFeeCap(amount)),
          },
        },
      ],
    },
    // Whatever is left at the end stays with the same account on Hydration: the part of
    // Hydration's fee that was not used, and anything that could not be sent on.
    { type: "SetAppendix", value: [{ type: "RefundSurplus", value: undefined }, deposit(2)] },
    {
      type: "ExchangeAsset",
      value: {
        give: everything(HOLLAR_ON_HYDRATION),
        want: [{ id: DOT, fun: { type: "Fungible", value: minimum } }],
        // Sell all of it for as much as it gives, and not only for the minimum.
        maximal: true,
      },
    },
    {
      type: "InitiateReserveWithdraw",
      value: {
        assets: everything(DOT),
        reserve: TO_ASSET_HUB,
        xcm: arrive(DOT, arrivalFeeCap(minimum)),
      },
    },
  ]
  return assetHubApi().tx.PolkadotXcm.transfer_assets_using_type_and_then({
    dest: { type: "V5", value: TO_HYDRATION },
    assets: { type: "V5", value: [{ id: HOLLAR, fun: { type: "Fungible", value: amount } }] },
    assets_transfer_type: { type: "DestinationReserve", value: undefined },
    remote_fees_id: { type: "V5", value: HOLLAR },
    fees_transfer_type: { type: "DestinationReserve", value: undefined },
    custom_xcm_on_dest: { type: "V5", value: onHydration },
    weight_limit: unlimited,
  })
}

/**
 * Whether two values of XCM are the same: locations, assets, and the like, as `polkadot-api`
 * gives them. A number and a big integer of the same value are the same, and so are a field that
 * is undefined and one that is not there.
 */
export function sameXcm(a: unknown, b: unknown): boolean {
  const numeric = (v: unknown) => typeof v === "number" || typeof v === "bigint"
  if (numeric(a) && numeric(b)) return BigInt(a as number) === BigInt(b as number)
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  return [...keys].every((key) => sameXcm(left[key], right[key]))
}

/** A fungible asset and its amount, as an instruction names it. */
interface Fungible {
  id: unknown
  fun: { type: string; value?: unknown }
}

/**
 * The amount of the asset `id` that a message starts with, if its first instruction is `kind`
 * and holds that asset and nothing else. Null otherwise.
 */
export function carried(
  message: unknown,
  kind: "WithdrawAsset" | "ReserveAssetDeposited",
  id: unknown,
): bigint | null {
  const versioned = message as { type?: unknown; value?: unknown } | null
  if (versioned?.type !== "V5" || !Array.isArray(versioned.value)) return null
  const first = versioned.value[0] as { type?: unknown; value?: unknown } | undefined
  if (first?.type !== kind || !Array.isArray(first.value) || first.value.length !== 1) return null
  const asset = first.value[0] as Fungible | undefined
  const amount = asset?.fun?.value
  return sameXcm(asset?.id, id) && asset?.fun?.type === "Fungible" && typeof amount === "bigint"
    ? amount
    : null
}

/** What a dry run says a chain would send on: destinations, each with its messages. */
type Forwarded = [destination: unknown, messages: unknown[]][]

/**
 * The one message among `forwarded` that goes to `destination`. Throws unless there is exactly
 * one, since a trip sends one message at each step, and what a second one did would not be known.
 */
export function messageTo(forwarded: Forwarded, destination: XcmLocation, from: string): Message {
  const messages = forwarded
    .filter(([to]) => sameXcm(to, { type: "V5", value: destination }))
    .flatMap(([, list]) => list)
  const others = forwarded.filter(
    ([to, list]) => list.length > 0 && !sameXcm(to, { type: "V5", value: destination }),
  )
  if (messages.length !== 1 || others.length > 0)
    throw new Error(`${from} would not send the one message that is expected`)
  return messages[0] as Message
}

/** An event of a chain, as far as telling its kind needs it. */
type ChainEvent = { type: string; value: { type: string; value?: unknown } }

/**
 * Whether a dry run left assets trapped, which only the chain's governance could release, or
 * failed to trap them, which burns them.
 */
const traps = (events: ChainEvent[]) =>
  events.some(
    (event) =>
      event.type === "PolkadotXcm" &&
      (event.value.type === "AssetsTrapped" || event.value.type === "AssetsTrapFailed"),
  )

/**
 * A dry run that a chain was asked for, with a failure that can be shown. A dry run fails when
 * the chain cannot be reached, and also when its answer holds something that the metadata that
 * the page was built with does not know, such as a new kind of event.
 */
const dryRun = <T>(asked: Promise<T>, chain: string): Promise<T> =>
  asked.catch((cause) => {
    throw new Error(`The dry run on ${chain} failed, or gave an answer that the page cannot read`, {
      cause,
    })
  })

/**
 * What Asset Hub would do with the transaction, without doing it. Returns the message that it
 * would send to Hydration, and the fee for delivering it, which the account pays in DOT.
 */
async function leaveAssetHub(who: string, tx: ReturnType<typeof tripTx>) {
  const run = await orReject(
    dryRun(
      assetHubApi().apis.DryRunApi.dry_run_call(
        { type: "system", value: { type: "Signed", value: who } },
        // The call is typed for any chain, and the runtime API for Asset Hub's calls only.
        tx.decodedCall as never,
        5,
      ),
      "Asset Hub",
    ),
    DRY_RUN_TIMEOUT_MS,
    "Timed out asking Asset Hub what the transaction would do",
  )
  if (!run.success) throw new Error("Asset Hub could not dry-run the transaction")
  const { execution_result: result, emitted_events: events, forwarded_xcms: forwarded } = run.value
  if (!result.success)
    throw new Error(
      "The transaction would be rejected. The account may hold too little HOLLAR, or too " +
        "little DOT for the fees.",
    )
  let delivery = 0n
  for (const event of events)
    if (event.type === "PolkadotXcm" && event.value.type === "FeesPaid")
      for (const fee of event.value.value.fees) {
        if (!sameXcm(fee.id, DOT) || fee.fun.type !== "Fungible")
          throw new Error("The transaction would be charged a fee in something other than DOT")
        delivery += fee.fun.value
      }
  return { message: messageTo(forwarded, TO_HYDRATION, "Asset Hub"), delivery }
}

/** What Hydration would do with the message of a trip. */
export type OnHydration =
  /** Swap the HOLLAR, and send this much DOT to Asset Hub with `message`. */
  | { type: "swapped"; dot: bigint; message: Message }
  /** Not swap it, and send this much HOLLAR back to Asset Hub with `message`. */
  | { type: "refused"; hollar: bigint; message: Message }

/**
 * Read what a dry run on Hydration gave. The result comes from the untyped API, so nothing about
 * its shape is assumed. Throws unless Hydration would swap and send DOT on, or would refuse the
 * swap and send the HOLLAR back, with nothing trapped either way.
 */
export function readHydration(run: unknown): OnHydration {
  const outer = run as { success?: unknown; value?: unknown } | null
  const value = outer?.value as
    | { execution_result?: { type?: unknown }; emitted_events?: unknown; forwarded_xcms?: unknown }
    | undefined
  const { emitted_events: events, forwarded_xcms: forwarded } = value ?? {}
  const outcome = value?.execution_result?.type
  if (
    outer?.success !== true ||
    typeof outcome !== "string" ||
    !Array.isArray(events) ||
    !Array.isArray(forwarded)
  )
    throw new Error("Hydration could not dry-run the message")
  if (traps(events as ChainEvent[])) throw new Error("Hydration would trap what it is sent")
  const message = messageTo(forwarded as Forwarded, TO_ASSET_HUB, "Hydration")
  const dot = carried(message, "WithdrawAsset", DOT)
  if (outcome === "Complete" && dot !== null) return { type: "swapped", dot, message }
  const hollar = carried(message, "ReserveAssetDeposited", HOLLAR)
  if (outcome === "Incomplete" && hollar !== null) return { type: "refused", hollar, message }
  throw new Error("Hydration would not do with the message what is expected")
}

/** What Hydration would do with a message from Asset Hub, without doing it. */
async function crossHydration(message: Message): Promise<OnHydration> {
  const run = await orReject(
    dryRun(
      hydrationApi().apis.DryRunApi.dry_run_xcm({ type: "V5", value: TO_ASSET_HUB }, message),
      "Hydration",
    ),
    DRY_RUN_TIMEOUT_MS,
    "Timed out asking Hydration what the swap would give",
  )
  return readHydration(run)
}

/**
 * What Asset Hub would do with a message from Hydration, without doing it. Returns how much of
 * DOT, or of HOLLAR if `dot` is false, it would give to `who`. Throws if it would not run the
 * whole message, would trap anything, or would give the account nothing.
 */
async function arriveOnAssetHub(who: string, message: Message, dot: boolean): Promise<bigint> {
  const run = await orReject(
    dryRun(
      assetHubApi().apis.DryRunApi.dry_run_xcm({ type: "V5", value: TO_HYDRATION }, message),
      "Asset Hub",
    ),
    DRY_RUN_TIMEOUT_MS,
    "Timed out asking Asset Hub what would arrive",
  )
  if (!run.success) throw new Error("Asset Hub could not dry-run the arrival")
  const { execution_result: result, emitted_events: events } = run.value
  if (result.type !== "Complete" || traps(events))
    throw new Error(
      `${dot ? "The DOT that arrives" : "What comes back"} would not be accepted. The amount ` +
        "may be too small to pay the network fee.",
    )
  let arrives = 0n
  for (const event of events) {
    if (dot && event.type === "Balances" && event.value.type === "Deposit") {
      if (sameAccount(event.value.value.who, who)) arrives += event.value.value.amount
    } else if (!dot && event.type === "ForeignAssets" && event.value.type === "Deposited") {
      const { asset_id, who: to, amount } = event.value.value
      if (sameXcm(asset_id, HOLLAR) && sameAccount(to, who)) arrives += amount
    }
  }
  if (arrives === 0n) throw new Error("The account would be given nothing")
  return arrives
}

/**
 * The bytes that a signature, the account, and the extensions add to a call in a signed
 * transaction, roughly. Only the fee that is shown as an estimate depends on it.
 */
const SIGNED_OVERHEAD = 110

/** What a conversion of HOLLAR to DOT by way of Hydration would give, and its transaction. */
export interface Quote {
  /** The account that converts, and that receives the DOT. */
  who: string
  /** The HOLLAR that it sends. */
  amount: bigint
  /** What the HOLLAR is converted to. */
  to: ConvertTarget
  /** The slippage that it allows, in basis points. */
  slippage: number
  /** The least DOT that the swap on Hydration may give. With less, the swap fails. */
  minimum: bigint
  /** The DOT that would arrive on Asset Hub now, after the fees of Hydration and of arriving. */
  arrives: bigint
  /** The least DOT that arrives if the swap happens: `minimum`, less the fee of arriving. */
  arrivesAtLeast: bigint
  /**
   * The HOLLAR that would come back to Asset Hub now if the swap failed. From a dry run of the
   * same transaction with a minimum that cannot be met, and not of `tx` itself.
   */
  comesBack: bigint
  /**
   * The least HOLLAR that comes back if the swap fails and Asset Hub accepts it: what Hydration
   * sends back, less the most that Asset Hub may take as its fee.
   */
  comesBackAtLeast: bigint
  /**
   * The DOT that the account pays on Asset Hub on top: an estimate of the fee of the transaction,
   * and the fee for delivering the message to Hydration.
   */
  fee: bigint
  /** What the account held when the quote was made, to tell later what the trip changed. */
  before: Holdings
  /** The transaction. The figures of the DOT and of the fees are from a dry run of this call. */
  tx: ReturnType<typeof tripTx>
  /** Wall-clock time of the quote, in milliseconds. */
  quotedAt: number
}

/** How long a quote may be acted on, in milliseconds. After that, the price is asked again. */
export const QUOTE_FRESH_MS = 120_000

/** Whether a quote may still be acted on at `now`. */
export const isFresh = (quote: Pick<Quote, "quotedAt">, now: number) =>
  now - quote.quotedAt < QUOTE_FRESH_MS

/**
 * Ask the chains what converting `amount` of HOLLAR from `who` to DOT would give, allowing
 * `slippage` basis points, and build the transaction that does it. Nothing is signed or
 * submitted.
 *
 * Three trips are dry-run. The first, with a minimum of one unit, finds what the swap gives now.
 * The second is the transaction itself, with the minimum that follows from that, taken all the
 * way to the DOT that arrives on Asset Hub. The third has a minimum that cannot be met, and shows
 * that the HOLLAR would come back. Both arrivals must leave room to spare in the fee that Asset
 * Hub may take. Throws if any step does something other than what is expected, with a message
 * that can be shown.
 */
export async function quoteTrip(who: string, amount: bigint, slippage: number): Promise<Quote> {
  if (amount <= 0n) throw new Error("The amount must be more than zero")
  if (!Number.isInteger(slippage) || slippage < 0 || slippage > MAX_SLIPPAGE)
    throw new Error("The slippage is out of range")
  const before = await loadHoldings(who)
  if (balanceOf(before, HOLLAR_TOKEN) < amount)
    throw new Error("The account holds less HOLLAR than that")

  // Whether `sent` arrives with room to spare, when `arrives` of it is left after a fee of at
  // most `most`.
  const roomy = (sent: bigint, arrives: bigint, most: bigint) =>
    (sent - arrives) * FEE_ROOM <= most && sent >= most * CAP_ROOM
  const through = async (minimum: bigint) => {
    const tx = tripTx(who, amount, minimum)
    const { message, delivery } = await leaveAssetHub(who, tx)
    return { tx, delivery, hydration: await crossHydration(message) }
  }
  const comesBack = through(UNREACHABLE).then(async ({ hydration }) => {
    if (hydration.type !== "refused")
      throw new Error("Hydration would not send the HOLLAR back if the swap failed")
    const arrives = await arriveOnAssetHub(who, hydration.message, false)
    const most = returnFeeCap(amount)
    if (!roomy(hydration.hollar, arrives, most))
      throw new Error(
        "The network fee for taking the HOLLAR back, if the swap failed, is too close to the " +
          "most that the transaction allows for it. The amount may be too small, or the price " +
          "in Asset Hub's pool of HOLLAR and DOT may have moved.",
      )
    return { arrives, atLeast: hydration.hollar - most }
  })
  // If the rest fails first, that is the failure to report, and this one must not go unhandled.
  comesBack.catch(() => {})

  const probe = await through(1n)
  if (probe.hydration.type !== "swapped")
    throw new Error("Hydration would not swap the HOLLAR for DOT now")
  const minimum = minimumOf(probe.hydration.dot, slippage)
  if (minimum <= 0n) throw new Error("The amount is too small to convert")

  const { tx, delivery, hydration } = await through(minimum)
  if (hydration.type !== "swapped")
    throw new Error("The price moved while it was asked. Ask for a quote again.")
  const api = assetHubApi()
  const [arrives, info, back] = await Promise.all([
    arriveOnAssetHub(who, hydration.message, true),
    tx
      .getEncodedData()
      .then((encoded) =>
        orReject(
          api.apis.TransactionPaymentCallApi.query_call_info(
            tx.decodedCall as never,
            encoded.length + SIGNED_OVERHEAD,
          ),
          READ_TIMEOUT_MS,
          "Timed out asking Asset Hub for the fee",
        ),
      ),
    comesBack,
  ])
  if (!roomy(hydration.dot, arrives, arrivalFeeCap(minimum)))
    throw new Error(
      "The network fee for the DOT that arrives is too close to the most that the transaction " +
        "allows for it. The amount may be too small.",
    )
  return {
    who,
    amount,
    to: "DOT",
    slippage,
    minimum,
    arrives,
    arrivesAtLeast: minimum - (hydration.dot - arrives),
    comesBack: back.arrives,
    comesBackAtLeast: back.atLeast,
    fee: info.partial_fee + delivery,
    before,
    tx,
    quotedAt: Date.now(),
  }
}

/**
 * What gives the quote for each thing that a salary can be converted to. A target that is added
 * to `ConvertTarget` must be given its own here.
 */
export const QUOTES: Record<ConvertTarget, typeof quoteTrip> = { DOT: quoteTrip }

/** How a trip ended, as far as the balances of the account on Asset Hub tell. */
export type TripEnd =
  /** DOT arrived: The account has this much more than before the trip, after its fees. */
  | { type: "arrived"; gained: bigint }
  /** The swap did not happen: This much of the HOLLAR came back. */
  | { type: "returned"; hollar: bigint }

/**
 * How the trip of a quote ended, judging by what the account holds `now` against what it held
 * before. Null while neither end shows.
 *
 * The balances are all that is looked at, so another payment to the account at the same time
 * could be taken for the end of the trip. The DOT counts as arrived once the balance has risen
 * by about the least that the trip may give. A trip that gives less than twice its fees on Asset
 * Hub is never told to have arrived, since the rise would not stand out from the fees. The
 * HOLLAR counts as come back when the balance is short of what it was by no more than twice the
 * most that the quote says the way back may cost, so that a salary that is claimed in the
 * meantime is not taken for it.
 */
export function tripEnd(
  quote: Pick<Quote, "amount" | "arrivesAtLeast" | "comesBackAtLeast" | "fee" | "before">,
  now: Holdings,
): TripEnd | null {
  const gained = now.dot - quote.before.dot
  const least = quote.arrivesAtLeast - 2n * quote.fee
  if (least > 0n && gained >= least) return { type: "arrived", gained }
  const back = balanceOf(now, HOLLAR_TOKEN) - (balanceOf(quote.before, HOLLAR_TOKEN) - quote.amount)
  // What comes back is less than what was sent, by the fees. A balance that is whole again is
  // more likely a read from before the HOLLAR left.
  // Nothing back is nothing come back, however much of a small amount the way back may cost.
  const lost = quote.amount - back
  if (back > 0n && lost > 0n && lost <= 2n * (quote.amount - quote.comesBackAtLeast))
    return { type: "returned", hollar: back }
  return null
}
