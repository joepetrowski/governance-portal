import { type ReactNode, useContext, useId, useState } from "react"
import { FoldedContext } from "./folded"

/**
 * A panel that folds to its heading and a line that says what is in it, so that it takes little
 * room above the referenda. What is in it stays on the page while it is folded, and so keeps its
 * state, such as a transaction that is under way. It is told that it is folded through
 * `FoldedContext`, so that what must stay in view can be shown elsewhere.
 *
 * The heading holds a button, and is not the summary of a `details` element, since some screen
 * readers do not announce a heading inside a summary as one.
 */
export function Fold(props: {
  /** The heading, which is plain text: Activating it folds and unfolds the panel. */
  title: string
  /** What follows the heading whether the panel is folded or not. */
  note?: ReactNode
  /** What follows them only while the panel is folded. */
  summary?: ReactNode
  /**
   * Whether the panel is unfolded, until the visitor folds or unfolds it. A panel that the
   * visitor unfolded, or used while it was unfolded, stays so, so that the page never folds a
   * panel that is in use.
   */
  open: boolean
  /**
   * What the panel is about, for a panel whose `open` follows it. A panel that the visitor folded
   * stays folded only while this is the same, and then follows `open` again.
   */
  about?: string
  /** The classes of the frame around the panel. */
  className: string
  /** What the panel holds. */
  children: ReactNode
}) {
  const heading = useId()
  const body = useId()
  const outer = useContext(FoldedContext)
  // What the visitor chose, and what the panel was about then.
  const [chosen, setChosen] = useState<{ open: boolean; about?: string } | null>(null)
  const holds = chosen !== null && (chosen.open || chosen.about === props.about)
  const open = holds ? chosen.open : props.open
  const used = () => {
    if (!chosen?.open) setChosen({ open: true })
  }
  return (
    <section aria-labelledby={heading} className={props.className}>
      <h2 id={heading} className="inline text-base font-semibold">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={body}
          className="cursor-pointer text-left"
          onClick={() => setChosen({ open: !open, about: props.about })}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 10 10"
            className={`mr-2 inline size-2.5 align-baseline ${open ? "rotate-90" : ""}`}
          >
            <path d="M2 0v10l7-5z" fill="currentColor" />
          </svg>
          {props.title}
        </button>
      </h2>
      {props.note && (
        <span className="text-sm text-zinc-600 dark:text-zinc-400"> {props.note}</span>
      )}
      {!open && props.summary && (
        <span className="text-sm text-zinc-600 dark:text-zinc-400"> {props.summary}</span>
      )}
      <div
        id={body}
        hidden={!open}
        className="mt-3"
        onPointerDownCapture={used}
        onKeyDownCapture={used}
      >
        <FoldedContext.Provider value={outer || !open}>{props.children}</FoldedContext.Provider>
      </div>
    </section>
  )
}
