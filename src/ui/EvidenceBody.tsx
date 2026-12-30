import { toHex } from "polkadot-api/utils"
import { evaluationLink, evaluationPr, evidenceText } from "../gov/member"
import { shortHex } from "./format"
import { Short } from "./Short"

/** The most bytes that are offered in full. A hash is 32 or 64 bytes. */
const WHOLE_MAX_BYTES = 64

/**
 * Evidence that a member has put forward: a link to its pull request if it is one of the
 * Evaluations repository, its text if it is other text, and otherwise its length and its bytes.
 * Bytes as few as a hash can be shown in full, to compare with the hash of a document.
 * Evidence is whatever its member wrote, so it is shown as text and never followed as a link,
 * unless it is a link to that repository and nothing else.
 */
export function EvidenceBody({ bytes }: { bytes: Uint8Array }) {
  const text = evidenceText(bytes)
  const pr = text === null ? null : evaluationPr(text)
  if (pr !== null)
    return (
      <p className="mt-1">
        <a className="underline" href={evaluationLink(pr)} target="_blank" rel="noreferrer">
          Pull request #{pr} of polkadot-fellows/Evaluations
        </a>
      </p>
    )
  if (text !== null)
    return (
      <p className="mt-1 max-h-40 overflow-y-auto rounded-md border border-zinc-200 p-2 break-words whitespace-pre-wrap dark:border-zinc-800">
        {text}
      </p>
    )
  return (
    <p className="mt-1">
      {bytes.length} bytes that are not text, such as the hash of a document kept elsewhere:{" "}
      {bytes.length <= WHOLE_MAX_BYTES ? (
        <span className="text-xs">
          <Short value={toHex(bytes)} />
        </span>
      ) : (
        <code className="text-xs">{shortHex(toHex(bytes))}</code>
      )}
    </p>
  )
}
