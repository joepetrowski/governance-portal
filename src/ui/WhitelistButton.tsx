import { useFellowship } from "../actor"
import type { Proposal } from "../gov/load"
import { FELLOWSHIP_SUBMIT_RANK, fellowshipCallsFor, fellowshipSubmitTx } from "../gov/release"
import type { AccountStatus } from "../gov/votes"
import { useWallet } from "../wallet"
import { NETWORKS } from "../chains"
import { flowActive, useFlow } from "./flows"
import { FlowStatus } from "./FlowStatus"
import { OpenReferendum } from "./OpenReferendum"
import { loadOpengov } from "./opengov"
import { fellowshipFlowKey, whitelistKey } from "./submit"

/**
 * Opens the Fellowship referendum that whitelists the call of a public referendum which has none,
 * with the choice to place its decision deposit and to vote aye. Shown to everyone, and enabled
 * for a selected account of sufficient rank, or one that is a proxy for a member of that rank.
 * Renders nothing when the call is not known: The public referendum names it by hash alone, and
 * its preimage is not on chain.
 */
export function WhitelistButton(props: {
  proposal: Proposal
  statuses: AccountStatus[]
  onSubmitted: () => void
}) {
  const { proposal } = props
  const wallet = useWallet()
  const { actor } = useFellowship()
  const call = proposal.whitelist?.call
  // The panels that propose open the same referendum under the same key, so that it is not
  // opened twice.
  const flowKey = proposal.whitelist
    ? fellowshipFlowKey(whitelistKey(proposal.network, proposal.whitelist.hash))
    : ""
  const flow = useFlow(flowKey)
  // A submission that is under way is followed whatever else has changed.
  if (flowActive(flow) && flow) return <FlowStatus flow={flow} />
  if (!call) return null

  const account = wallet.selected
  const status = actor?.status
  const proxy = actor?.proxy ?? null
  const rank = status?.rank ?? null
  if (!account || rank === null || rank < FELLOWSHIP_SUBMIT_RANK)
    return (
      <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
        A Fellowship member of rank {FELLOWSHIP_SUBMIT_RANK} or higher can open one here.
      </p>
    )

  return (
    <OpenReferendum
      flowKey={flowKey}
      title={
        "Fellowship referendum to whitelist the call of " +
        (proposal.open
          ? `${NETWORKS[proposal.network].name} referendum #${proposal.open.index}`
          : `a ${NETWORKS[proposal.network].name} referendum`)
      }
      body="fellowship"
      network="polkadot"
      label="Open Fellowship referendum"
      account={account}
      status={status}
      proxy={proxy}
      makeTx={async () =>
        fellowshipSubmitTx(
          await fellowshipCallsFor(await loadOpengov(), proposal.network, call),
          proxy,
        )
      }
      onDone={props.onSubmitted}
    />
  )
}
