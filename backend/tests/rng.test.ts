import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { computeRandom, computeThreshold, rngStep } from "../src/services/rng";

interface Vector {
  description: string;
  platform_seed_hex: string;
  user_seed: string;
  step: number;
  success_probability_bps: number;
  expected_random: string;
  expected_success: boolean;
}

const VECTORS_PATH = join(__dirname, "..", "..", "tests", "rng-vectors.json");

describe("RNG (TypeScript)", () => {
  it("matches the JSON test vectors", () => {
    const vectors: Vector[] = JSON.parse(readFileSync(VECTORS_PATH, "utf-8"));
    expect(vectors.length).toBeGreaterThan(0);

    for (const v of vectors) {
      const seed = Buffer.from(v.platform_seed_hex, "hex");
      const r = computeRandom(seed, BigInt(v.user_seed), v.step);
      expect(r.toString(), v.description).toBe(v.expected_random);

      const s = rngStep(seed, BigInt(v.user_seed), v.step, BigInt(v.success_probability_bps));
      expect(s, v.description).toBe(v.expected_success);
    }
  });

  it("threshold spec", () => {
    expect(computeThreshold(0n)).toBe(0n);
    expect(computeThreshold(10_000n)).toBe((1n << 64n) - 1n);
    expect(computeThreshold(5000n)).toBe(1n << 63n);
  });

  it("is deterministic", () => {
    const seed = Buffer.alloc(32, 7);
    expect(computeRandom(seed, 12345n, 3)).toBe(computeRandom(seed, 12345n, 3));
  });
});
