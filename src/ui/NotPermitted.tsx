import type { MemberAction } from "../gov/member"

/** Says why an action cannot be taken by proxy, or nothing when it can. */
export function NotPermitted(props: { permitted: Set<MemberAction> | null; action: MemberAction }) {
  if (props.permitted?.has(props.action) ?? true) return null
  return (
    <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
      {props.permitted === null
        ? "Asking the chain what the proxy permits…"
        : "The kind of proxy that the selected account has does not permit this."}
    </p>
  )
}
