/**
 * Generates deterministic RNG test vectors used by both the TypeScript and
 * Rust parity tests. Run with `ts-node` or `npm run gen:vectors` from backend/.
 *
 * Output: ../../tests/rng-vectors.json
 */
import { writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { computeRandom, rngStep } from "../src/services/rng";
import { successProbabilityBps, MAX_STEP } from "../src/services/gameConfig";

interface Vector {
  description: string;
  platform_seed_hex: string;
  user_seed: string; // u64 as decimal string
  step: number;
  success_probability_bps: number;
  expected_random: string; // u64 as decimal string
  expected_success: boolean;
}

function seedFromByte(b: number): Buffer {
  return Buffer.from(new Array(32).fill(b));
}

function pseudoSeed(label: string): Buffer {
  // Deterministic 32-byte buffer from a label
  const buf = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) buf[i] = (label.charCodeAt(i % label.length) + i) & 0xff;
  return buf;
}

const vectors: Vector[] = [];

function add(description: string, seed: Buffer, userSeed: bigint, step: number, bps: bigint) {
  const random = computeRandom(seed, userSeed, step);
  const success = rngStep(seed, userSeed, step, bps);
  vectors.push({
    description,
    platform_seed_hex: seed.toString("hex"),
    user_seed: userSeed.toString(),
    step,
    success_probability_bps: Number(bps),
    expected_random: random.toString(),
    expected_success: success,
  });
}

// 1. Each ladder transition with the all-zero seed and userSeed=0
for (let s = 0; s < MAX_STEP; s++) {
  add(
    `zero-seed step ${s}->${s + 1}`,
    seedFromByte(0),
    0n,
    s + 1, // step_number = destination step
    successProbabilityBps(s),
  );
}

// 2. Each ladder transition with the all-0xff seed and userSeed=u64::MAX
for (let s = 0; s < MAX_STEP; s++) {
  add(
    `0xff-seed step ${s}->${s + 1}`,
    seedFromByte(0xff),
    (1n << 64n) - 1n,
    s + 1,
    successProbabilityBps(s),
  );
}

// 3. Mixed: arbitrary seed labels, varied userSeeds, all steps
const labels = ["alpha", "bravo", "charlie", "delta"];
const userSeeds = [1n, 42n, 12345n, 0xdeadbeefn, 9999999999999999n];
for (const label of labels) {
  for (const us of userSeeds) {
    for (let s = 0; s < MAX_STEP; s++) {
      add(
        `seed=${label} userSeed=${us} step ${s}->${s + 1}`,
        pseudoSeed(label),
        us,
        s + 1,
        successProbabilityBps(s),
      );
    }
  }
}

// 4. Boundary probabilities (these don't appear in the real game but the
//    contract handles them defensively).
add("prob 0 always fails", seedFromByte(1), 1n, 1, 0n);
add("prob 10000 always wins", seedFromByte(1), 1n, 1, 10_000n);
add("prob 5000 (50%)", seedFromByte(1), 1n, 1, 5000n);

const outPath = join(__dirname, "..", "..", "tests", "rng-vectors.json");
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(vectors, null, 2) + "\n");
console.log(`Wrote ${vectors.length} vectors to ${outPath}`);
