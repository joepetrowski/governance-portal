import { useEffect, useRef, useState } from "react"
import { toHex } from "polkadot-api/utils"
import { useFellowship } from "../actor"
import type { Proposal, Stage } from "../gov/load"
import type { MemberProxy } from "../gov/proxy"
import {
  type Context,
  type ContextMessage,
  contextMessage,
  contextSigner,
  contextTemplate,
  loadPost,
  sendContext,
  signedBytes,
  type SubsquarePost,
  subsquareUrl,
} from "../gov/subsquare"
import type { ReleaseHashes } from "../gov/versions"
import { errorMessage } from "../util"
import { type Account, useWallet } from "../wallet"
import { AccountName } from "./AccountName"
import { choice } from "./tx"

/** How often to ask again for a referendum that Subsquare does not know yet, and how many times. */
const RETRY_MS = 15_000
const TRIES = 8

const field =
  "w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"

/** Where reading the referendum from Subsquare is. */
type Load =
  | { state: "loading" }
  | { state: "waiting" }
  | { state: "missing" }
  | { state: "failed"; reason: string }
  | { state: "ready"; post: SubsquarePost }

/** Where publishing a title and description is. */
type Publish =
  | { step: "editing" }
  | { step: "review"; message: ContextMessage }
  | { step: "signing"; message: ContextMessage }
  | { step: "sending"; message: ContextMessage }
  | { step: "done" }
  | { step: "failed"; message: ContextMessage; reason: string }

/**
 * Lets the account that submitted a referendum, or its proxy on a Fellowship referendum, set the
 * title and description that Subsquare shows for it. Nothing is shown to anyone else.
 */
export function SubsquareEditor(props: {
  proposal: Proposal
  stage: Stage
  releaseHashes: ReleaseHashes
}) {
  const wallet = useWallet()
  const { options } = useFellowship()
  const account = wallet.selected
  if (!account || !wallet.connected) return null
  const proxies = props.stage.body === "fellowship" ? options.flatMap((o) => o.proxy ?? []) : []
  const signer = contextSigner(props.stage, account.address, proxies)
  if (!signer) return null
  return (
    // A new account or a new role starts the editor afresh, so that a message built for one is
    // never signed by the other.
    <Editor
      key={`${account.address}|${signer.proxy?.real ?? ""}`}
      stage={props.stage}
      template={contextTemplate(props.proposal, props.stage, props.releaseHashes)}
      account={account}
      wallet={wallet.connected}
      proxy={signer.proxy}
    />
  )
}

function Editor(props: {
  stage: Stage
  template: Context | null
  account: Account
  wallet: string
  proxy: MemberProxy | null
}) {
  const { stage, template, account, proxy } = props
  // Null while the editor is closed.
  const [load, setLoad] = useState<Load | null>(null)
  // What the visitor has typed, or null until they type, while the fields show what Subsquare has.
  const [edited, setEdited] = useState<Context | null>(null)
  const [publish, setPublish] = useState<Publish>({ step: "editing" })
  // Each opening of the editor counts up, so that an answer to an earlier one is dropped.
  const run = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(
    () => () => {
      run.current += 1
      clearTimeout(timer.current)
    },
    [],
  )

  const start = () => {
    const id = ++run.current
    clearTimeout(timer.current)
    setLoad({ state: "loading" })
    setEdited(null)
    setPublish({ step: "editing" })
    const read = (tries: number) =>
      loadPost(stage)
        .then((post) => {
          if (run.current !== id) return
          if (post) return setLoad({ state: "ready", post })
          if (tries + 1 >= TRIES) return setLoad({ state: "missing" })
          setLoad({ state: "waiting" })
          timer.current = setTimeout(() => void read(tries + 1), RETRY_MS)
        })
        .catch((e) => {
          if (run.current === id) setLoad({ state: "failed", reason: errorMessage(e) })
        })
    void read(0)
  }
  const stop = () => {
    run.current += 1
    clearTimeout(timer.current)
    setLoad(null)
  }

  if (!load)
    return (
      <div className="mt-3">
        <button type="button" className={choice(false)} onClick={start}>
          Edit title and description on Subsquare
        </button>
      </div>
    )

  const retry = (
    <button type="button" className={`ml-2 ${choice(false)}`} onClick={start}>
      Try again
    </button>
  )
  const close = (
    <button type="button" className={choice(false)} onClick={stop}>
      Close
    </button>
  )

  if (load.state !== "ready")
    return (
      <div className="mt-3 space-y-2 text-sm">
        {load.state === "loading" && (
          <p role="status" className="text-zinc-600 dark:text-zinc-400">
            Reading the referendum from Subsquare…
          </p>
        )}
        {load.state === "waiting" && (
          <p role="status" className="text-zinc-600 dark:text-zinc-400">
            Subsquare does not list this referendum yet. It does so a short time after the
            referendum is submitted. Asking again every {RETRY_MS / 1000} seconds…
          </p>
        )}
        {load.state === "missing" && (
          <p role="alert" className="text-amber-800 dark:text-amber-300">
            Subsquare still does not list this referendum.
            {retry}
          </p>
        )}
        {load.state === "failed" && (
          <p role="alert" className="text-red-700 dark:text-red-400">
            {load.reason}
            {retry}
          </p>
        )}
        {close}
      </div>
    )

  const { post } = load
  // A referendum that nobody has described yet starts from the template, if it has one.
  const text: Context =
    edited ??
    (!post.provided && template
      ? template
      : { title: post.title, content: post.content, format: post.format })
  const busy = publish.step === "signing" || publish.step === "sending"
  const review = () =>
    setPublish({
      step: "review",
      message: contextMessage(stage, post.proposedHeight, text, Date.now(), proxy?.real ?? null),
    })
  const sign = async (message: ContextMessage) => {
    try {
      setPublish({ step: "signing", message })
      const signature = toHex(await account.txCreator.signBytes(signedBytes(message)))
      setPublish({ step: "sending", message })
      await sendContext(stage, message, account.address, signature, props.wallet)
      setPublish({ step: "done" })
    } catch (e) {
      setPublish({ step: "failed", message, reason: errorMessage(e) })
    }
  }

  if (publish.step === "done")
    return (
      <div className="mt-3 space-y-2 text-sm">
        <p role="status">
          Subsquare accepted the new title and description.{" "}
          <a
            className="font-medium underline"
            href={subsquareUrl(stage)}
            target="_blank"
            rel="noreferrer"
          >
            See them on Subsquare
          </a>
          .
        </p>
        {close}
      </div>
    )

  if (publish.step !== "editing") {
    const { message } = publish
    return (
      <div className="mt-3 space-y-2 text-sm">
        <p>
          Your wallet signs this message. It is not a transaction and costs nothing. Subsquare shows
          the title and description to everyone
          {proxy && (
            <>
              , as those of <AccountName address={proxy.real} network="polkadot" />, for whom you
              sign by proxy
            </>
          )}
          .
        </p>
        <pre className="max-h-64 overflow-auto rounded-md bg-zinc-100 p-2 text-xs break-all whitespace-pre-wrap dark:bg-zinc-800">
          {JSON.stringify(message)}
        </pre>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            className={choice(true)}
            onClick={() => void sign(message)}
          >
            Sign and publish
          </button>
          <button
            type="button"
            disabled={busy}
            className={choice(false)}
            onClick={() => setPublish({ step: "editing" })}
          >
            Back
          </button>
        </div>
        {publish.step === "signing" && (
          <p role="status" className="text-xs text-zinc-600 dark:text-zinc-400">
            Waiting for your wallet to sign…
          </p>
        )}
        {publish.step === "sending" && (
          <p role="status" className="text-xs text-zinc-600 dark:text-zinc-400">
            Sending to Subsquare…
          </p>
        )}
        {publish.step === "failed" && (
          <p role="alert" className="text-xs text-red-700 dark:text-red-400">
            {publish.reason}
          </p>
        )}
      </div>
    )
  }

  const id = `subsquare-${stage.body}-${stage.network}-${stage.index}`
  return (
    <div className="mt-3 space-y-2 text-sm">
      <label className="block" htmlFor={`${id}-title`}>
        <span className="text-zinc-600 dark:text-zinc-400">Title</span>
      </label>
      <input
        id={`${id}-title`}
        className={field}
        value={text.title}
        onChange={(e) => setEdited({ ...text, title: e.target.value })}
      />
      <label className="block" htmlFor={`${id}-content`}>
        <span className="text-zinc-600 dark:text-zinc-400">
          Description, in {text.format === "html" ? "HTML" : "Markdown"}
        </span>
      </label>
      <textarea
        id={`${id}-content`}
        className={`${field} font-mono`}
        rows={6}
        value={text.content}
        onChange={(e) => setEdited({ ...text, content: e.target.value })}
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={text.title.trim() === ""}
          className={choice(true)}
          onClick={review}
        >
          Review
        </button>
        {template &&
          (template.title !== text.title ||
            template.content !== text.content ||
            template.format !== text.format) && (
            <button type="button" className={choice(false)} onClick={() => setEdited(template)}>
              Use template
            </button>
          )}
        {close}
      </div>
    </div>
  )
}
