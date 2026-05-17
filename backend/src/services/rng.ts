import { createHash } from "crypto";

export const RNG_DOMAIN = Buffer.from("CRASH_RNG", "ascii");

const TWO_64 = 1n << 64n;
const U64_MAX = TWO_64 - 1n;

export function computeRandom(
  platformSeed: Buffer,
  userSeed: bigint,
  step: number,
): bigint {
  if (platformSeed.length !== 32) {
    throw new Error(`platformSeed must be 32 bytes, got ${platformSeed.length}`);
  }
  if (step < 0 || step > 255) {
    throw new Error(`step must fit in u8, got ${step}`);
  }
  if (userSeed < 0n || userSeed > U64_MAX) {
    throw new Error(`userSeed must fit in u64`);
  }

  const userSeedBytes = Buffer.alloc(8);
  userSeedBytes.writeBigUInt64LE(userSeed, 0);

  const stepBytes = Buffer.from([step]);

  const hash = createHash("sha256")
    .update(RNG_DOMAIN)
    .update(platformSeed)
    .update(userSeedBytes)
    .update(stepBytes)
    .digest();

  return hash.readBigUInt64LE(0);
}

export function computeThreshold(successProbabilityBps: bigint): bigint {
  if (successProbabilityBps >= 10_000n) return U64_MAX;
  if (successProbabilityBps <= 0n) return 0n;
  return (TWO_64 * successProbabilityBps) / 10_000n;
}

export function rngStep(
  platformSeed: Buffer,
  userSeed: bigint,
  step: number,
  successProbabilityBps: bigint,
): boolean {
  if (successProbabilityBps <= 0n) return false;
  if (successProbabilityBps >= 10_000n) return true;
  const r = computeRandom(platformSeed, userSeed, step);
  const t = computeThreshold(successProbabilityBps);
  return r < t;
}
