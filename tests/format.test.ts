import { describe, expect, it } from "vitest"
import {
  duration,
  formatBalance,
  formatExact,
  formatExactUnits,
  formatList,
  formatUnits,
  parseBalance,
  parseUnits,
  percent,
  relativeTime,
  shortHex,
} from "../src/ui/format"

describe("parseBalance", () => {
  it("reads whole and decimal amounts in the network's decimals", () => {
    expect(parseBalance("1.5", "polkadot")).toBe(15_000_000_000n)
    expect(parseBalance("1000", "polkadot")).toBe(10_000_000_000_000n)
    expect(parseBalance("1.5", "kusama")).toBe(1_500_000_000_000n)
    expect(parseBalance(" 2. ", "polkadot")).toBe(20_000_000_000n)
  })

  it("refuses commas, whose meaning it would have to guess", () => {
    expect(parseBalance("1,5", "polkadot")).toBeNull()
    expect(parseBalance("1,000", "polkadot")).toBeNull()
  })

  it("refuses more decimal places than the token has", () => {
    expect(parseBalance("0.0000000001", "polkadot")).toBe(1n)
    expect(parseBalance("0.00000000001", "polkadot")).toBeNull()
    expect(parseBalance("0.000000000001", "kusama")).toBe(1n)
  })

  it("refuses anything that is not a number", () => {
    for (const input of ["", "abc", "-1", "1e3", ".5", "1.2.3"])
      expect(parseBalance(input, "polkadot")).toBeNull()
  })
})

describe("formatExact", () => {
  it("shows the full amount without rounding", () => {
    expect(formatExact(15_000_000_000n, "polkadot")).toBe("1.5 DOT")
    expect(formatExact(12_345_678_912_345n, "polkadot")).toBe("1,234.5678912345 DOT")
    expect(formatExact(33_333_333_333n, "kusama")).toBe("0.033333333333 KSM")
    expect(formatExact(0n, "polkadot")).toBe("0 DOT")
  })

  it("round-trips with parseBalance", () => {
    for (const planck of [1n, 15_000_000_000n, 987_654_321_012n]) {
      const shown = formatExact(planck, "polkadot").replace(" DOT", "").replaceAll(",", "")
      expect(parseBalance(shown, "polkadot")).toBe(planck)
    }
  })
})

describe("formatBalance", () => {
  it("is compact for large amounts", () => {
    expect(formatBalance(264_000_000_000_000n, "polkadot")).toBe("26.4K DOT")
    expect(formatBalance(4_600_000n * 10n ** 10n, "polkadot")).toBe("4.6M DOT")
  })

  it("does not show a small amount as zero", () => {
    expect(formatBalance(33_333_333_333n, "kusama")).toBe("0.033 KSM")
    expect(formatBalance(0n, "kusama")).toBe("0 KSM")
  })
})

describe("other formatting", () => {
  it("gives small percentages more digits", () => {
    expect(percent(0.923)).toBe("92.3%")
    expect(percent(0.0085)).toBe("0.85%")
    expect(percent(0.000085)).toBe("0.0085%")
    expect(percent(0)).toBe("0.0%")
  })

  it("turns blocks into a duration", () => {
    expect(duration(14_400, 6_000)).toBe("1d")
    expect(duration(15_000, 6_000)).toBe("1d 1h")
    expect(duration(610, 6_000)).toBe("1h 1m")
    expect(duration(4, 6_000)).toBe("under a minute")
    expect(duration(-10, 6_000)).toBe("under a minute")
  })

  it("lists with the serial comma", () => {
    expect(formatList(["A", "B", "C"])).toBe("A, B, and C")
    expect(formatList(["A", "B"])).toBe("A and B")
  })

  it("shortens long hex only", () => {
    expect(shortHex("0x1234")).toBe("0x1234")
    expect(shortHex("0x" + "ab".repeat(32))).toBe("0xabababab…abababab")
  })
})

describe("formatUnits", () => {
  it("shows an amount in the asset's decimals, rounded down to cents", () => {
    expect(formatUnits(833_333_333_000_000_000_000n, 18, "HOLLAR")).toBe("833.33 HOLLAR")
    expect(formatUnits(10_000_000_000_000_000_000_000n, 18, "HOLLAR")).toBe("10,000 HOLLAR")
    expect(formatUnits(1_666_660_000n, 6, "USDT")).toBe("1,666.66 USDT")
    expect(formatUnits(1_500_000n, 6, "USDT")).toBe("1.5 USDT")
    expect(formatUnits(5n, 0, "X")).toBe("5 X")
  })
})

describe("relativeTime", () => {
  const now = Date.UTC(2026, 11, 12)
  const hour = 3_600_000
  it("counts days from two days on, and hours below", () => {
    expect(relativeTime(now + 53 * 24 * hour + 5 * hour, now)).toBe("in 53 days")
    expect(relativeTime(now + 47 * hour, now)).toBe("in 47 hours")
    expect(relativeTime(now + hour / 2, now)).toBe("in less than an hour")
  })

  it("spells out numbers below 10", () => {
    expect(relativeTime(now + hour, now)).toBe("in one hour")
    expect(relativeTime(now - 3 * 24 * hour, now)).toBe("three days ago")
    expect(relativeTime(now + 10 * 24 * hour, now)).toBe("in 10 days")
  })
})

describe("amounts of an asset with its own decimals", () => {
  it("are read as amounts of a network's token are", () => {
    expect(parseUnits("1.5", 18)).toBe(1_500_000_000_000_000_000n)
    expect(parseUnits("833", 6)).toBe(833_000_000n)
    expect(parseUnits("0.000001", 6)).toBe(1n)
    expect(parseUnits("0.0000001", 6)).toBeNull()
    for (const input of ["", "1,5", "-1", ".5", "1e3"]) expect(parseUnits(input, 18)).toBeNull()
  })

  it("are shown in full, with the symbol if one is given", () => {
    expect(formatExactUnits(5_833_333_330_000_000_000_000n, 18, "HOLLAR")).toBe(
      "5,833.33333 HOLLAR",
    )
    expect(formatExactUnits(1_000_000n, 6, "USDT")).toBe("1 USDT")
    expect(formatExactUnits(1n, 18, "HOLLAR")).toBe("0.000000000000000001 HOLLAR")
  })

  it("are shown as they are typed when no symbol is given", () => {
    const amount = 5_833_333_330_000_000_000_000n
    expect(formatExactUnits(amount, 18)).toBe("5833.33333")
    expect(parseUnits(formatExactUnits(amount, 18), 18)).toBe(amount)
    expect(formatExactUnits(0n, 18)).toBe("0")
  })
})
