// The standing of a Fellowship member: its deadlines, its salary, its evidence, and the
// referenda on its retention and promotion.

import { readFileSync } from "node:fs"
import { getDynamicBuilder, getLookupFn } from "@polkadot-api/metadata-builders"
import { decAnyMetadata, unifyMetadata } from "@polkadot-api/substrate-bindings"
import { AccountId } from "polkadot-api"
import { describe, expect, it, vi } from "vitest"
import type { CallNode } from "../src/gov/decode"
import type { Proposal, Stage } from "../src/gov/load"
import {
  claimOf,
  demotionOf,
  demotionTone,
  DEMOTION_WARNING,
  evaluationLink,
  evaluationPr,
  evidenceText,
  evidenceTx,
  firstWish,
  hasReferendum,
  isAssetHub,
  localAsset,
  type Member,
  panelTone,
  promotionOf,
  referendaOn,
  referendumCall,
  referendumTrack,
  referendumTx,
  type SalaryCycle,
  type SalaryStep,
  salaryStep,
  salaryTx,
  setActiveTx,
  symbolText,
  wishesOf,
} from "../src/gov/member"
import { decodeCallData, isRuntimeCall } from "./offline"

vi.mock("../src/chains", async (original) => ({
  ...(await original<typeof import("../src/chains")>()),
  ...(await import("./offline")),
}))

// A member of the live chain, and the same account with the generic prefix, as a wallet writes it.
const MEMBER = "16a357f5Sxab3V2ne4emGQvqJaCLeYpTMx3TCjnQhmJQ71DX"
const MEMBER_GENERIC = AccountId(42).dec(AccountId().enc(MEMBER))
const OTHER = "16JskuojL6mSp6HNcjiHYa9jqksWbLD8L9YGWU1ppiPWQ9sa"

// The parameters of the core pallet on Collectives in December 2026.
const PARAMS = {
  demotion_period: [1314900, 1314900, 2629800, 2629800, 2629800, 2629800, 0, 0, 0],
  min_promotion_period: [0, 5259600, 5259600, 5259600, 5259600, 5259600, 5259600, 2629800, 4207680],
  offboard_timeout: 5259600,
}

const metadata = unifyMetadata(decAnyMetadata(readFileSync(".papi/metadata/collectives.scale")))
const lookup = getLookupFn(metadata)
const builder = getDynamicBuilder(lookup)
const callCodec = builder.buildDefinition(lookup.call!)

/** A call of Collectives, encoded against the bundled metadata. */
const encode = (pallet: string, name: string, args: unknown) =>
  callCodec.enc({ type: pallet, value: { type: name, value: args } })

/** The arguments of a transaction's call, for checking them against the metadata. */
const argsOf = (tx: { decodedCall: unknown }) =>
  (tx.decodedCall as { value: { value: unknown } }).value.value

describe("deadlines", () => {
  it("demotes a rank after its own period since the last proof", () => {
    expect(demotionOf(1, 100, PARAMS)).toEqual({ from: 100, at: 100 + 1314900 })
    expect(demotionOf(3, 100, PARAMS)).toEqual({ from: 100, at: 100 + 2629800 })
    expect(demotionOf(6, 100, PARAMS)).toEqual({ from: 100, at: 100 + 2629800 })
  })

  it("never demotes a rank whose period is zero", () => {
    expect(demotionOf(7, 100, PARAMS)).toBeNull()
    expect(demotionOf(9, 100, PARAMS)).toBeNull()
  })

  it("removes a candidate after the offboard timeout", () => {
    expect(demotionOf(0, 100, PARAMS)).toEqual({ from: 100, at: 100 + 5259600 })
  })

  it("promotes after the period of the rank above, since the last promotion", () => {
    expect(promotionOf(0, 50, PARAMS, 9)).toEqual({ from: 50, at: 50, toRank: 1 })
    expect(promotionOf(1, 50, PARAMS, 9)).toEqual({ from: 50, at: 50 + 5259600, toRank: 2 })
    expect(promotionOf(7, 50, PARAMS, 9)).toEqual({ from: 50, at: 50 + 2629800, toRank: 8 })
    expect(promotionOf(8, 50, PARAMS, 9)).toEqual({ from: 50, at: 50 + 4207680, toRank: 9 })
  })

  it("has no promotion above the top rank", () => {
    expect(promotionOf(9, 50, PARAMS, 9)).toBeNull()
  })
})

describe("warnings and wishes", () => {
  const AT = 10_000_000
  // A member of rank 3, demoted at block `AT`, and promoted at block 1,000.
  const member = (now: number, change: Partial<Member> = {}) =>
    ({
      rank: 3,
      relayNow: now,
      demotion: { from: AT - 2629800, at: AT },
      promotion: { from: 1000, at: 1000 + 5259600, toRank: 4 },
      evidence: null,
      ...change,
    }) as Member
  const stage = { index: 708 } as Stage
  const calm = member(AT - DEMOTION_WARNING - 1)
  const soon = member(AT - DEMOTION_WARNING)
  const overdue = member(AT)

  it("warns of a demotion from a month before, and alarms once it is possible", () => {
    expect(demotionTone(calm)).toBe("calm")
    expect(demotionTone(soon)).toBe("soon")
    expect(demotionTone(overdue)).toBe("overdue")
    expect(demotionTone(member(AT, { demotion: null }))).toBe("calm")
  })

  it("calms a near demotion while a referendum on the member is open, but not a due one", () => {
    const retain = { retain: { stage, rank: 3 } }
    const promote = { promote: { stage, rank: 4 } }
    expect(panelTone(soon, {})).toBe("soon")
    expect(panelTone(soon, retain)).toBe("calm")
    expect(panelTone(soon, promote)).toBe("calm")
    expect(panelTone(overdue, retain)).toBe("overdue")
  })

  it("offers retention of a rank held, and promotion where there is a rank above", () => {
    expect(wishesOf(calm)).toEqual(["Retention", "Promotion"])
    expect(wishesOf(member(0, { rank: 0 }))).toEqual(["Promotion"])
    expect(wishesOf(member(0, { rank: 9, promotion: null }))).toEqual(["Retention"])
  })

  it("offers first the wish on record, then promotion only when it is safe", () => {
    const record = (wish: "Retention" | "Promotion") => ({ wish, bytes: new Uint8Array() })
    expect(firstWish({ ...soon, evidence: record("Promotion") })).toBe("Promotion")
    // A candidate cannot ask for retention, whatever is on record.
    expect(firstWish(member(0, { rank: 0, evidence: record("Retention") }))).toBe("Promotion")
    expect(firstWish(calm)).toBe("Promotion")
    expect(firstWish(soon)).toBe("Retention")
    expect(firstWish(member(AT - 2629800, { promotion: { from: 1, at: AT, toRank: 4 } }))).toBe(
      "Retention",
    )
  })
})

describe("salary", () => {
  const cycle = (change: Partial<SalaryCycle> = {}): SalaryCycle => ({
    index: 33,
    start: 1000,
    payoutFrom: 2000,
    end: 3000,
    budget: 1000n,
    registered: 0n,
    unregisteredPaid: 0n,
    claim: { type: "open" },
    ...change,
  })

  it("reads the claim of the current cycle, and treats an older one as none", () => {
    expect(claimOf(undefined, 33)).toEqual({ type: "notInducted" })
    expect(claimOf({ last_active: 32, status: { type: "Registered", value: 5n } }, 33)).toEqual({
      type: "open",
    })
    expect(claimOf({ last_active: 33, status: { type: "Registered", value: 5n } }, 33)).toEqual({
      type: "registered",
      amount: 5n,
    })
    expect(
      claimOf(
        { last_active: 33, status: { type: "Attempted", value: { id: 1n, amount: 7n } } },
        33,
      ),
    ).toEqual({ type: "sent", amount: 7n })
    // Joining in this cycle, and a payment that was checked, leave the same record.
    expect(claimOf({ last_active: 33, status: { type: "Nothing" } }, 33)).toEqual({
      type: "done",
    })
  })

  it("asks to join the payroll first", () => {
    expect(salaryStep(cycle({ claim: { type: "notInducted" } }), 100n, 1500)).toEqual({
      type: "induct",
    })
  })

  it("registers in the registration period, and waits for payouts after", () => {
    expect(salaryStep(cycle(), 100n, 1500)).toEqual({ type: "register", amount: 100n })
    expect(salaryStep(cycle({ claim: { type: "registered", amount: 90n } }), 100n, 1500)).toEqual({
      type: "waitPayout",
      amount: 90n,
      at: 2000,
    })
  })

  it("pays what was registered, in proportion when registrations exceed the budget", () => {
    const registered = { type: "registered", amount: 300n } as const
    expect(salaryStep(cycle({ claim: registered, registered: 900n }), 100n, 2000)).toEqual({
      type: "payout",
      amount: 300n,
      registered: true,
    })
    expect(salaryStep(cycle({ claim: registered, registered: 1200n }), 100n, 2500)).toEqual({
      type: "payout",
      // Not 250: The pallet rounds 1,000 / 1,200 down to 833,333,333 parts of a billion first.
      amount: 249n,
      registered: true,
    })
    // A third is 333,333,333 parts.
    const large = { type: "registered", amount: 10n ** 12n } as const
    expect(salaryStep(cycle({ claim: large, registered: 3000n }), 100n, 2500)).toEqual({
      type: "payout",
      amount: 333_333_333_000n,
      registered: true,
    })
  })

  it("pays a member that did not register from what is left of the budget", () => {
    expect(salaryStep(cycle({ registered: 500n }), 100n, 2500)).toEqual({
      type: "payout",
      amount: 100n,
      registered: false,
    })
    expect(salaryStep(cycle({ registered: 500n, unregisteredPaid: 440n }), 100n, 2500)).toEqual({
      type: "payout",
      amount: 60n,
      registered: false,
    })
    expect(salaryStep(cycle({ registered: 500n, unregisteredPaid: 500n }), 100n, 2500)).toEqual({
      type: "waitCycle",
      at: 3000,
      reason: "empty",
    })
  })

  it("still pays after the payout period, until the next cycle starts", () => {
    expect(salaryStep(cycle(), 100n, 3500)).toEqual({
      type: "payout",
      amount: 100n,
      registered: false,
    })
  })

  it("offers to check a payment that was sent, until the next cycle starts", () => {
    const sent = { type: "sent", amount: 100n } as const
    for (const now of [2500, 3500])
      expect(salaryStep(cycle({ claim: sent }), 100n, now)).toEqual({
        type: "checkPayment",
        amount: 100n,
        end: 3000,
      })
  })

  it("offers to start the next cycle once nothing is left to do in this one", () => {
    const done = { type: "done" } as const
    expect(salaryStep(cycle({ claim: done }), 100n, 2500)).toEqual({
      type: "waitCycle",
      at: 3000,
      reason: "done",
    })
    expect(salaryStep(cycle({ claim: done }), 100n, 3000)).toEqual({ type: "startCycle" })
  })

  it("does not register a rank without salary", () => {
    expect(salaryStep(cycle(), 0n, 1500)).toEqual({ type: "waitCycle", at: 3000, reason: "zero" })
  })

  it("builds the calls of the salary pallet", () => {
    for (const [type, name] of [
      ["induct", "induct"],
      ["register", "register"],
      ["payout", "payout"],
      ["checkPayment", "check_payment"],
      ["startCycle", "bump"],
    ] as const) {
      const step = { type, amount: 1n, registered: true } as SalaryStep
      expect(salaryTx(step)?.decodedCall).toEqual({
        type: "FellowshipSalary",
        value: { type: name, value: undefined },
      })
    }
    expect(salaryTx({ type: "waitPayout", amount: 1n, at: 0 })).toBeNull()
  })
})

describe("member calls", () => {
  it("sets the salary level", async () => {
    const tx = setActiveTx(false)
    expect(tx.decodedCall).toEqual({
      type: "FellowshipCore",
      value: { type: "set_active", value: { is_active: false } },
    })
    expect(await isRuntimeCall("collectives", "FellowshipCore", "set_active", argsOf(tx))).toBe(
      true,
    )
  })

  it("puts forward evidence with a wish", async () => {
    const evidence = new TextEncoder().encode("https://example.com/evidence.md")
    const tx = evidenceTx("Promotion", evidence)
    expect(argsOf(tx)).toEqual({ wish: { type: "Promotion", value: undefined }, evidence })
    expect(
      await isRuntimeCall("collectives", "FellowshipCore", "submit_evidence", argsOf(tx)),
    ).toBe(true)
  })
})

describe("referenda on a member", () => {
  it("are decided by the Fellowship from rank 1 to rank 6", () => {
    expect(hasReferendum("retain", 0)).toBe(false)
    expect(hasReferendum("retain", 1)).toBe(true)
    expect(hasReferendum("retain", 6)).toBe(true)
    expect(hasReferendum("retain", 7)).toBe(false)
    expect(hasReferendum("promote", 0)).toBe(true)
    expect(hasReferendum("promote", 5)).toBe(true)
    expect(hasReferendum("promote", 6)).toBe(false)
  })

  it("go on the tracks that the bundled metadata names for them", () => {
    const tracks = metadata.pallets
      .find((pallet) => pallet.name === "FellowshipReferenda")
      ?.constants.find((constant) => constant.name === "Tracks")
    const decoded = builder.buildConstant("FellowshipReferenda", "Tracks").dec(tracks!.value) as [
      number,
      { name: string },
    ][]
    // The chain pads the names with zeros to a fixed length.
    const names = new Map(decoded.map(([id, info]) => [id, info.name.replace(/\0+$/, "")]))
    const roman = ["I", "II", "III", "IV", "V", "VI"]
    for (let rank = 1; rank <= 6; rank++) {
      expect(names.get(referendumTrack("retain", rank))).toBe(`retain at ${roman[rank - 1]} Dan`)
      expect(names.get(referendumTrack("promote", rank - 1))).toBe(
        `promote to ${roman[rank - 1]} Dan`,
      )
    }
  })

  it("retain a member at its own rank, with the origin of that rank", async () => {
    const call = referendumCall("retain", MEMBER, 3)
    expect(argsOf(call)).toEqual({ who: MEMBER, at_rank: 3 })
    const bytes = encode("FellowshipCore", "approve", argsOf(call))
    const tx = referendumTx("retain", 3, bytes)
    const args = argsOf(tx) as { proposal: { value: Uint8Array } }
    expect(args).toEqual({
      proposal_origin: {
        type: "FellowshipOrigins",
        value: { type: "RetainAt3Dan", value: undefined },
      },
      proposal: { type: "Inline", value: bytes },
      enactment_moment: { type: "After", value: 1 },
    })
    expect(await isRuntimeCall("collectives", "FellowshipReferenda", "submit", args)).toBe(true)
    expect(await decodeCallData("collectives", args.proposal.value)).toEqual({
      type: "FellowshipCore",
      value: { type: "approve", value: { who: MEMBER, at_rank: 3 } },
    })
  })

  it("promote a member to the next rank, with the origin of that rank", async () => {
    const call = referendumCall("promote", MEMBER, 2)
    expect(argsOf(call)).toEqual({ who: MEMBER, to_rank: 3 })
    const bytes = encode("FellowshipCore", "promote", argsOf(call))
    const args = argsOf(referendumTx("promote", 2, bytes))
    expect((args as { proposal_origin: unknown }).proposal_origin).toEqual({
      type: "FellowshipOrigins",
      value: { type: "PromoteTo3Dan", value: undefined },
    })
    expect(await isRuntimeCall("collectives", "FellowshipReferenda", "submit", args)).toBe(true)
  })

  it("cannot be opened where the Fellowship does not decide them", () => {
    expect(() => referendumTx("retain", 7, new Uint8Array())).toThrow()
    expect(() => referendumTx("promote", 6, new Uint8Array())).toThrow()
  })

  it("are found among open Fellowship referenda, under any prefix of the address", () => {
    const node = (name: string, args: unknown, children: CallNode[] = []): CallNode => ({
      chain: { id: "collectives" },
      pallet: name.split(".")[0],
      name: name.split(".")[1],
      args,
      children,
    })
    const proposal = (index: number, call: CallNode): Proposal =>
      ({
        fellowship: { body: "fellowship", network: "polkadot", index, call } as Stage,
      }) as Proposal
    const proposals = [
      proposal(1, node("FellowshipCore.approve", { who: OTHER, at_rank: 3 })),
      proposal(2, node("FellowshipCore.approve", { who: MEMBER_GENERIC, at_rank: 3 })),
      proposal(
        3,
        node("Utility.batch_all", {}, [
          node("FellowshipCore.promote_fast", { who: MEMBER, to_rank: 5 }),
        ]),
      ),
      proposal(4, node("FellowshipCore.promote", { who: MEMBER, to_rank: 4 })),
    ]
    const found = referendaOn(proposals, MEMBER, 3)
    expect(found.retain).toEqual({ stage: proposals[1].fellowship, rank: 3 })
    expect(found.promote).toEqual({ stage: proposals[2].fellowship, rank: 5 })
    expect(referendaOn(proposals, "not an address", 3)).toEqual({})
  })

  it("count only a retention at the member's rank, and a promotion above it", () => {
    const node = (name: string, args: unknown): CallNode => ({
      chain: { id: "collectives" },
      pallet: name.split(".")[0],
      name: name.split(".")[1],
      args,
      children: [],
    })
    const proposal = (index: number, call: CallNode): Proposal =>
      ({
        fellowship: { body: "fellowship", network: "polkadot", index, call } as Stage,
      }) as Proposal
    // Opened before the member was promoted from rank 2 to rank 3. The chain would refuse both.
    const stale = [
      proposal(1, node("FellowshipCore.approve", { who: MEMBER, at_rank: 2 })),
      proposal(2, node("FellowshipCore.promote", { who: MEMBER, to_rank: 3 })),
    ]
    expect(referendaOn(stale, MEMBER, 3)).toEqual({})
    expect(referendaOn(stale, MEMBER, 2).retain?.rank).toBe(2)
    expect(referendaOn(stale, MEMBER, 2).promote?.rank).toBe(3)
  })
})

describe("text from the chain", () => {
  it("shows evidence as text only when it is text", () => {
    const text = "Evidence:\n\t- https://example.com/report.md\n"
    expect(evidenceText(new TextEncoder().encode(text))).toBe(text)
    // A hash of a document, as most evidence on chain is.
    const hash = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 200) % 256)
    expect(evidenceText(hash)).toBeNull()
    // A character that reverses the text after it could disguise what it says.
    expect(evidenceText(new TextEncoder().encode("abc‮def"))).toBeNull()
    expect(evidenceText(new TextEncoder().encode("  \n"))).toBeNull()
  })

  it("reads only a link to a pull request of the Evaluations repository", () => {
    const link = "https://github.com/polkadot-fellows/Evaluations/pull/307"
    expect(evaluationLink(307)).toBe(link)
    expect(evaluationPr(link)).toBe(307)
    expect(evaluationPr(` ${link}/files\n`)).toBe(307)
    expect(evaluationPr("github.com/polkadot-fellows/evaluations/pull/307#discussion")).toBe(307)
    expect(evaluationPr("https://github.com/polkadot-fellows/Evaluations/pull/0")).toBeNull()
    expect(evaluationPr("https://github.com/polkadot-fellows/RFCs/pull/307")).toBeNull()
    expect(evaluationPr("https://github.com/someone/Evaluations/pull/307")).toBeNull()
    expect(
      evaluationPr("https://github.com.example/polkadot-fellows/Evaluations/pull/307"),
    ).toBeNull()
    expect(evaluationPr(`See ${link}`)).toBeNull()
    expect(evaluationPr(`${link} and more`)).toBeNull()
  })

  it("finds the salary asset on Asset Hub, in its local or foreign pallet", () => {
    const parachain = (id: number) => ({
      parents: 1,
      interior: { type: "X1", value: { type: "Parachain", value: id } },
    })
    expect(isAssetHub(parachain(1000))).toBe(true)
    expect(isAssetHub(parachain(1001))).toBe(false)
    expect(isAssetHub({ parents: 0, interior: { type: "Here" } })).toBe(false)
    const asset = (pallet: number, index: bigint) => ({
      parents: 0,
      interior: {
        type: "X2",
        value: [
          { type: "PalletInstance", value: pallet },
          { type: "GeneralIndex", value: index },
        ],
      },
    })
    expect(localAsset(asset(50, 1984n))).toBe(1984n)
    expect(localAsset(asset(53, 1984n))).toBeNull()
    // HOLLAR, as Collectives names it: an asset of another parachain, kept in `ForeignAssets`.
    const hollar = {
      parents: 1,
      interior: {
        type: "X2",
        value: [
          { type: "Parachain", value: 2034 },
          { type: "GeneralIndex", value: 222n },
        ],
      },
    }
    expect(localAsset(hollar)).toBeNull()
  })

  it("strips what could reorder or hide the text around a symbol", () => {
    expect(symbolText(new TextEncoder().encode("HOLLAR"))).toBe("HOLLAR")
    expect(symbolText(new TextEncoder().encode("US‮DT\n"))).toBe("USDT")
    expect(symbolText(new TextEncoder().encode("​"))).toBeNull()
    expect(symbolText(Uint8Array.of(0xff))).toBeNull()
  })
})
