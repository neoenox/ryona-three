import { expect } from 'vitest';

/** NUnit の Assert.AreEqual(expected, actual, delta) 相当。 */
export function near(actual: number, expected: number, delta: number, message?: string): void {
  expect(Math.abs(actual - expected), message ?? `expected ${expected} ± ${delta}, got ${actual}`)
    .toBeLessThanOrEqual(delta);
}

/** 数値の enum の値を全部返す（C# の Enum.GetValues 相当）。 */
export function enumValues<T extends Record<string, string | number>>(e: T): number[] {
  return Object.values(e).filter((v): v is number => typeof v === 'number');
}
