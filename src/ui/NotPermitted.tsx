import type { MemberAction } from "../gov/member"

/**
 * Says why an action cannot be taken by proxy, or nothing when it can. While `permitted` is
 * null, the chain has not said what the proxy permits: It is being asked, or could not be and is
 * asked again with the next read of the chains.
 */
export function NotPermitted(props: { permitted: Set<MemberAction> | null; action: MemberAction }) {
  if (props.permitted?.has(props.action)) return null
  return (
    <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
      {props.permitted === null
        ? "The chain has not yet said what the proxy permits."
        : "The kind of proxy that the selected account has does not permit this."}
    </p>
  )
}
