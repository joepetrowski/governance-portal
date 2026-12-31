import { useContext, useEffect, useRef, useState } from "react"
import { NETWORKS } from "../chains"
import {
  arrivalFeeCap,
  balanceOf,
  type ConvertTarget,
  DEFAULT_SLIPPAGE,
  type Holding,
  type Holdings,
  isFresh,
  MAX_SLIPPAGE,
  parseSlippage,
  type Quote,
  QUOTE_FRESH_MS,
  QUOTES,
  returnFeeCap,
  SALARY_TOKENS,
  type TripEnd,
  tripEnd,
} from "../gov/convert"
import type { Snapshot } from "../gov/load"
import { sameAccount } from "../gov/proxy"
import { useHoldings } from "../useHoldings"
import { errorMessage } from "../util"
import type { Account } from "../wallet"
import { FoldedContext } from "./folded"
import {
  formatBalance,
  formatExactUnits,
  formatList,
  formatTime,
  formatUnits,
  parseUnits,
} from "./format"
import { choice, useSubmit } from "./tx"
import { TxStatus } from "./TxStatus"

const field =
  "rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
const muted = "text-zinc-600 dark:text-zinc-400"

/** How often the balances are read while a conversion is on its way, in milliseconds. */
const WATCH_MS = 6_000
/** How long a conversion is waited for before the page says that it has not shown. */
const WATCH_FOR_MS = 300_000

const dot = (amount: bigint) =>
  formatUnits(amount, NETWORKS.polkadot.decimals, NETWORKS.polkadot.token)

/** Where the quote for a conversion is. */
type Asked =
  | { status: "idle" }
  | { status: "asking" }
  | { status: "failed"; reason: string }
  | { status: "quoted"; quote: Quote }

/** A reason as a sentence, whether or not it already ends as one. */
const sentence = (reason: string) => (/[.!?]$/.test(reason) ? reason : `${reason}.`)

/** What a quote says the conversion does, in the words that the member signs on. */
function QuoteLines({
  quote,
  symbol,
  decimals,
}: {
  quote: Quote
  symbol: string
  decimals: number
}) {
  // What a DOT costs, all fees on the way included. A large amount moves the price against itself.
  const rate = (
    Number(quote.amount) /
    10 ** decimals /
    (Number(quote.arrives) / 10 ** NETWORKS.polkadot.decimals)
  ).toFixed(4)
  const units = (amount: bigint) => formatUnits(amount, decimals, symbol)
  // What the transaction itself holds is shown to the last digit, to compare with the wallet.
  const exactDot = (amount: bigint) =>
    formatExactUnits(amount, NETWORKS.polkadot.decimals, NETWORKS.polkadot.token)
  return (
    <div className="mt-2 text-sm">
      <p>
        Quote of {formatTime(quote.quotedAt)}, by way of Hydration. One transaction,{" "}
        <code className="break-all">PolkadotXcm.transfer_assets_using_type_and_then</code>, sends{" "}
        {formatExactUnits(quote.amount, decimals, symbol)} to Hydration. Hydration swaps it for DOT
        and sends the DOT back to this account.
      </p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        <li>
          About {dot(quote.arrives)} arrives at the price of now, after the fees on the way. That is{" "}
          {rate} {symbol} for each DOT.
        </li>
        <li>
          The swap happens only if it gives at least {exactDot(quote.minimum)}, which is{" "}
          {quote.slippage / 100}% less than now. After the network fee of now, at least{" "}
          {dot(quote.arrivesAtLeast)} arrives. The transaction allows{" "}
          {exactDot(arrivalFeeCap(quote.minimum))} at most for that fee.
        </li>
        <li>
          Otherwise nothing is swapped, and about {units(quote.comesBack)} comes back to this
          account. The network fee for that is paid from it through a small pool, whose price can
          move. The transaction allows{" "}
          {formatExactUnits(returnFeeCap(quote.amount), decimals, symbol)} at most for the fee, so
          that at least {units(quote.comesBackAtLeast)} comes back.
        </li>
        <li>
          If either of these fees came to more than the transaction allows for it, what arrives
          would be trapped on Asset Hub.
        </li>
        <li>The account also pays about {formatBalance(quote.fee, "polkadot")} in network fees.</li>
        <li>
          A trace of {symbol}, the part of Hydration&apos;s fee that goes unused, stays in the same
          account on Hydration.
        </li>
      </ul>
      <p className={`mt-1 text-xs ${muted}`}>
        Each step was dry-run for this quote. The outcome can still differ when the transaction
        runs.
      </p>
    </div>
  )
}

/**
 * The conversion of HOLLAR to DOT by way of Hydration: the amount and the slippage, the quote
 * that the chains give for them, and the transaction, which is the one that the quote dry-ran.
 * Once it is finalized, the balances are watched for the DOT, or for the HOLLAR coming back.
 *
 * A form makes one transaction. After one that failed, the form is started again, so that
 * nothing that is still heard of the first can be taken for the next.
 */
function ConvertHollar(props: {
  /** The asset, as the account held it when the form was opened. */
  opened: Holding
  /** What the account holds now. */
  holdings: Holdings
  account: Account
  reload: () => void
  /** Puts the form away. */
  onClose: () => void
  /** Replaces the form with an empty one. */
  onRestart: () => void
}) {
  const { opened, holdings, account, reload } = props
  const { token, decimals } = opened
  const { symbol } = token
  const [amountText, setAmountText] = useState(() => formatExactUnits(opened.balance, decimals))
  const [slippageText, setSlippageText] = useState(String(DEFAULT_SLIPPAGE / 100))
  // What the asset is converted to. One quote covers one of these, so a change drops the quote.
  const [to, setTo] = useState<ConvertTarget>(token.convertsTo[0])
  const [asked, setAsked] = useState<Asked>({ status: "idle" })
  // The quote that went stale, by its time, so that a newer one is not taken for it.
  const [staleAt, setStaleAt] = useState<number | null>(null)
  // The quote whose transaction was signed, and when its transaction was finalized.
  const [sent, setSent] = useState<Quote | null>(null)
  const [finalizedAt, setFinalizedAt] = useState<number | null>(null)
  // How the trip ended, once the balances have shown it. Kept, since they change again later.
  const [ended, setEnded] = useState<TripEnd | null>(null)
  const [gaveUp, setGaveUp] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  // Counts the quotes asked for, so that an answer to an earlier question is dropped.
  const asking = useRef(0)
  const { state, busy, submit } = useSubmit(() => {
    setFinalizedAt(Date.now())
    reload()
  })

  const balance = balanceOf(holdings, token)
  const amount = parseUnits(amountText, decimals)
  const slippage = parseSlippage(slippageText)
  const locked = busy || sent !== null
  const failed = sent !== null && state.step === "failed"
  const problem = locked
    ? null
    : amount === null || amount === 0n
      ? "Give the amount as a number, with a period for decimals."
      : amount > balance
        ? `The account holds ${formatExactUnits(balance, decimals, symbol)}.`
        : slippage === null
          ? `Give the slippage in percent, up to ${MAX_SLIPPAGE / 100}.`
          : null
  const quote = asked.status === "quoted" ? asked.quote : null
  const stale = quote !== null && staleAt === quote.quotedAt

  useEffect(() => {
    if (!quote || sent) return
    const left = QUOTE_FRESH_MS - (Date.now() - quote.quotedAt)
    const timer = setTimeout(() => setStaleAt(quote.quotedAt), Math.max(0, left))
    return () => clearTimeout(timer)
  }, [quote, sent])

  // Only balances that were read after the transaction was finalized say how the trip ended.
  // Ones from before could show what the account was paid in the meantime as the HOLLAR coming
  // back.
  const seen =
    sent && finalizedAt !== null && holdings.loadedAt > finalizedAt ? tripEnd(sent, holdings) : null
  if (ended === null && seen !== null) setEnded(seen)
  const end = ended ?? seen
  // The balances are read every few seconds from finality until the trip shows its end.
  const watching = finalizedAt !== null && end === null && !gaveUp
  useEffect(() => {
    if (!watching) return
    const timer = setInterval(() => {
      if (Date.now() - finalizedAt > WATCH_FOR_MS) setGaveUp(true)
      else reload()
    }, WATCH_MS)
    return () => clearInterval(timer)
  }, [watching, finalizedAt, reload])

  // A quote is for the amount, the slippage, and the target that it was asked with.
  const dropQuote = () => {
    asking.current += 1
    setAsked({ status: "idle" })
  }
  const edited = (set: (text: string) => void) => (text: string) => {
    set(text)
    dropQuote()
  }
  const ask = () => {
    if (locked || problem !== null || amount === null || slippage === null) return
    const mine = ++asking.current
    setAsked({ status: "asking" })
    setRefusal(null)
    QUOTES[to](account.address, amount, slippage).then(
      (next) => {
        if (asking.current === mine) setAsked({ status: "quoted", quote: next })
      },
      (e) => {
        if (asking.current === mine) setAsked({ status: "failed", reason: errorMessage(e) })
      },
    )
  }
  const convert = () => {
    if (!quote || locked) return
    // The timer may not have run, such as in a tab that was in the background.
    if (!isFresh(quote, Date.now())) return setStaleAt(quote.quotedAt)
    // The transaction gives everything to the account of the quote, so no other may sign it.
    if (!sameAccount(quote.who, account.address))
      return setRefusal("The quote is for another account. Ask again.")
    // What the trip changed is told against the newest balances from before it.
    const before = holdings.loadedAt > quote.before.loadedAt ? holdings : quote.before
    setSent({ ...quote, before })
    submit(quote.tx, account)
  }

  return (
    <div className="mt-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          ask()
        }}
      >
        <label className="basis-full text-sm">
          <span className="block text-xs font-medium">Amount of {symbol}</span>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            className={`${field} w-full`}
            value={amountText}
            disabled={locked}
            onChange={(e) => edited(setAmountText)(e.target.value)}
          />
        </label>
        <label className="w-28 text-sm">
          <span className="block text-xs font-medium">Convert to</span>
          <select
            className={`${field} w-full`}
            value={to}
            disabled={locked}
            onChange={(e) => {
              setTo(token.convertsTo.find((target) => target === e.target.value) ?? to)
              dropQuote()
            }}
          >
            {token.convertsTo.map((target) => (
              <option key={target}>{target}</option>
            ))}
          </select>
        </label>
        <label className="w-28 text-sm">
          <span className="block text-xs font-medium">Slippage, %</span>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            className={`${field} w-full`}
            value={slippageText}
            disabled={locked}
            onChange={(e) => edited(setSlippageText)(e.target.value)}
          />
        </label>
        <button
          type="submit"
          disabled={locked || problem !== null || asked.status === "asking"}
          className={choice(quote === null || stale)}
        >
          {quote ? "Ask again" : "Get a quote"}
        </button>
      </form>
      {problem !== null && <p className={`mt-1 text-xs ${muted}`}>{problem}</p>}
      {asked.status === "idle" && problem === null && !locked && (
        <p className={`mt-1 text-xs ${muted}`}>
          The quote queries Hydration and the current network fees to predict what the conversion
          gives. Nothing is signed for it.
        </p>
      )}
      {asked.status === "asking" && (
        <p role="status" className={`mt-2 text-xs ${muted}`}>
          Asking Hydration…
        </p>
      )}
      {asked.status === "failed" && (
        <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-400">
          No quote: {sentence(asked.reason)}
        </p>
      )}

      {quote && (
        <>
          <QuoteLines quote={quote} symbol={symbol} decimals={decimals} />
          {sent === null && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || stale}
                className={choice(!stale)}
                onClick={convert}
              >
                Convert {formatExactUnits(quote.amount, decimals, symbol)} to {quote.to}
              </button>
              {stale && (
                <span className={`text-xs ${muted}`}>
                  The quote is more than {QUOTE_FRESH_MS / 60_000} minutes old. Ask again.
                </span>
              )}
            </div>
          )}
        </>
      )}
      {refusal !== null && (
        <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-400">
          {refusal}
        </p>
      )}
      <TxStatus state={state} />

      {end?.type === "arrived" && (
        <p role="status" className="mt-2 text-sm text-emerald-700 dark:text-emerald-400">
          Going by its balance, the DOT arrived. The account has {dot(end.gained)} more than before
          the conversion, after its fees.
        </p>
      )}
      {end?.type === "returned" && (
        <p role="status" className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          Going by its balance, the swap did not happen. {formatUnits(end.hollar, decimals, symbol)}{" "}
          came back to the account.
        </p>
      )}
      {watching && (
        <p role="status" className={`mt-2 text-sm ${muted}`}>
          The {symbol} is on its way through Hydration. The DOT usually arrives within a minute.
        </p>
      )}
      {gaveUp && end === null && (
        <p role="status" className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          {finalizedAt !== null && holdings.loadedAt > finalizedAt
            ? `Neither the DOT nor the ${symbol} had shown in the account when it was last ` +
              `read, at ${formatTime(holdings.loadedAt)}. It may still be on its way.`
            : "The balances could not be read since the transaction was finalized, so the page " +
              "cannot tell how the conversion ended."}{" "}
          The transaction tells Hydration to leave whatever it cannot send on in the same account on
          Hydration.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-3 text-xs">
        {failed && (
          <button type="button" className="underline" onClick={props.onRestart}>
            Start again
          </button>
        )}
        {(end !== null || gaveUp || failed || !locked) && (
          <button type="button" className="underline" onClick={props.onClose}>
            {end !== null || gaveUp || failed ? "Close" : "Cancel"}
          </button>
        )}
      </div>
    </div>
  )
}

/** One asset that the account holds, and the button that opens its conversion if it has one. */
function HoldingRow(props: {
  holding: Holding
  /** Whether the selected account is the one that holds the asset, and so can convert it. */
  own: boolean
  /** Whether a conversion is open already. */
  converting: boolean
  onConvert: () => void
}) {
  const { holding, own } = props
  const offered = holding.token.convertsTo.length > 0
  return (
    <li>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">
          {formatUnits(holding.balance, holding.decimals, holding.token.symbol)}
        </span>
        {offered && own && !props.converting && (
          <button type="button" className={choice(false)} onClick={props.onConvert}>
            Convert
          </button>
        )}
      </div>
      {offered && !own && (
        <p className={`mt-1 text-xs ${muted}`}>
          Only the member&apos;s own account can convert it here, not a proxy.
        </p>
      )}
    </li>
  )
}

/**
 * What the member's account holds on Asset Hub of the assets that salaries are paid in, with the
 * conversion to DOT for those that the page can convert. Only these assets are looked for, and
 * only once the panel that this is in has been unfolded.
 *
 * A conversion that is open stays on the page whatever the account then holds. One of everything
 * leaves none of the asset behind, and its outcome must still be told. It does not stay when
 * another account is selected: Its form is put away then, and a transaction that was already
 * signed goes on without the page telling how it ended.
 */
export function SalaryHoldings(props: {
  /** The member's account, which is paid the salary. */
  address: string
  /** The account that signs. */
  account: Account
  /** Whether the account that signs is the member's own, and not a proxy of it. */
  own: boolean
  snapshot: Snapshot | null
}) {
  const folded = useContext(FoldedContext)
  const { holdings, failed, reload } = useHoldings(props.address, !folded, props.snapshot)
  // The conversion that is open, with a number that changes for each form.
  const [converting, setConverting] = useState<{
    address: string
    opened: Holding
    form: number
  } | null>(null)
  const looked = formatList(SALARY_TOKENS.map((token) => token.symbol))
  // A conversion belongs to the account that it was opened for, and to no proxy of it. It is
  // put away when another account is selected, so that it does not come back with old figures.
  if (converting !== null && (converting.address !== props.address || !props.own))
    setConverting(null)
  const open = converting !== null && holdings !== null ? converting : null
  const start = (opened: Holding) =>
    setConverting((now) => ({ address: props.address, opened, form: (now?.form ?? 0) + 1 }))
  return (
    <div>
      <h3 className="text-sm font-semibold">Account&apos;s assets</h3>
      {holdings === null ? (
        <p className={`mt-1 text-sm ${muted}`}>
          {failed ? "The balances could not be read." : "Reading the balances…"}
        </p>
      ) : holdings.held.length === 0 ? (
        <p className={`mt-1 text-sm ${muted}`}>
          The account holds none of the assets that are looked for: {looked}.
        </p>
      ) : (
        <ul className="mt-1 space-y-2">
          {holdings.held.map((holding) => (
            <HoldingRow
              key={holding.token.symbol}
              holding={holding}
              own={props.own}
              converting={open !== null}
              onConvert={() => start(holding)}
            />
          ))}
        </ul>
      )}
      {open && holdings && (
        <ConvertHollar
          key={`${props.address}-${open.form}`}
          opened={open.opened}
          holdings={holdings}
          account={props.account}
          reload={reload}
          onClose={() => setConverting(null)}
          // The form starts from what the account holds now.
          onRestart={() =>
            start(
              holdings.held.find((holding) => holding.token === open.opened.token) ?? open.opened,
            )
          }
        />
      )}
    </div>
  )
}
