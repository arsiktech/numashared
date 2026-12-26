import { beforeAll, describe, expect, test } from "vitest";

type Cost = { payer: number; cents: number };
type Calculator = {
  toCents: (text: string) => number | null;
  split: (parts: number[], costs: Cost[]) => {
    total: number;
    shares: number[];
    balance: number[];
    transfers: { from: number; to: number; cents: number }[];
  };
};

let calculator: Calculator;

beforeAll(async () => {
  // The page script is plain browser JavaScript; without a document it only hands out its maths.
  const script = "../web-home/split-calculator.js";
  await import(/* @vite-ignore */ script);
  calculator = (globalThis as unknown as { numaSplitCalculator: Calculator }).numaSplitCalculator;
});

describe("household split calculator", () => {
  test("reads amounts in cents and refuses anything ambiguous", () => {
    expect(["12", "12.5", "12,05", " 0.10 "].map(calculator.toCents)).toEqual([1200, 1250, 1205, 10]);
    for (const text of ["", "1,234", "1.234,56", "-3", "1e3", "12.345", "abc"]) {
      expect(calculator.toCents(text), text).toBeNull();
    }
  });

  test("shares add up to the total and the transfers clear every balance", () => {
    const result = calculator.split([1, 1, 1], [{ payer: 0, cents: 10000 }]);
    expect(result.shares).toEqual([3334, 3333, 3333]);
    expect(result.transfers).toEqual([
      { from: 1, to: 0, cents: 3333 },
      { from: 2, to: 0, cents: 3333 },
    ]);

    const weighted = calculator.split([60, 40], [{ payer: 1, cents: 90000 }, { payer: 0, cents: 7200 }]);
    expect(weighted.shares).toEqual([58320, 38880]);
    expect(weighted.transfers).toEqual([{ from: 0, to: 1, cents: 51120 }]);

    const big = calculator.split([9999, 9998, 7], Array.from({ length: 40 }, () => ({ payer: 2, cents: 99_999_999_999 })));
    expect(big.shares.reduce((a, b) => a + b, 0)).toBe(big.total);
    const left = [...big.balance];
    for (const t of big.transfers) {
      left[t.from] += t.cents;
      left[t.to] -= t.cents;
    }
    expect(left).toEqual([0, 0, 0]);
  });

  test("nobody pays when everyone already paid their share", () => {
    expect(calculator.split([1, 1], [{ payer: 0, cents: 500 }, { payer: 1, cents: 500 }]).transfers).toEqual([]);
  });
});
