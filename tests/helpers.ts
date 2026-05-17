import { createHash } from "crypto";
import { PublicKey } from "@solana/web3.js";

/**
 * RNG helpers — exact mirror of programs/crash-game/src/rng.rs and
 * backend/src/services/rng.ts. Verified by the parity test in
 * tests/rng-vectors.json + backend/tests/rng.test.ts.
 */

export const MULTIPLIERS = [100, 130, 180, 280, 500, 1000, 2000];
export const MAX_STEP = MULTIPLIERS.length - 1;
export const RTP_BPS = 9500n;
export const TOTAL_BPS = 10_000n;

const TWO_64 = 1n << 64n;
const U64_MAX = TWO_64 - 1n;
const RNG_DOMAIN = Buffer.from("CRASH_RNG", "ascii");

export function computeRandom(
  platformSeed: Buffer,
  userSeed: bigint,
  step: number,
): bigint {
  const userSeedBytes = Buffer.alloc(8);
  userSeedBytes.writeBigUInt64LE(userSeed, 0);
  const hash = createHash("sha256")
    .update(RNG_DOMAIN)
    .update(platformSeed)
    .update(userSeedBytes)
    .update(Buffer.from([step]))
    .digest();
  return hash.readBigUInt64LE(0);
}

export function computeThreshold(bps: bigint): bigint {
  if (bps >= TOTAL_BPS) return U64_MAX;
  if (bps <= 0n) return 0n;
  return (TWO_64 * bps) / TOTAL_BPS;
}

export function rngStep(
  platformSeed: Buffer,
  userSeed: bigint,
  step: number,
  bps: bigint,
): boolean {
  if (bps <= 0n) return false;
  if (bps >= TOTAL_BPS) return true;
  return computeRandom(platformSeed, userSeed, step) < computeThreshold(bps);
}

export function successProbabilityBps(currentStep: number): bigint {
  const cur = BigInt(MULTIPLIERS[currentStep]);
  const nxt = BigInt(MULTIPLIERS[currentStep + 1]);
  return (RTP_BPS * cur) / nxt;
}

/** Returns the success/fail outcome for each climb 1..MAX_STEP for given seeds. */
export function simulateOutcomes(
  platformSeed: Buffer,
  userSeed: bigint,
): boolean[] {
  const out: boolean[] = [];
  for (let s = 0; s < MAX_STEP; s++) {
    out.push(rngStep(platformSeed, userSeed, s + 1, successProbabilityBps(s)));
  }
  return out;
}

/**
 * Grinds user_seeds (with a fixed platform_seed) until one is found that
 * produces the desired sequence: `successCount` successful climbs followed by
 * `endsWithBust ? 1 fail : 0`. Used by tests to deterministically construct
 * specific game outcomes (cashout-at-step-N, bust-at-step-N+1, jackpot, etc.).
 */
export function findUserSeedFor(
  platformSeed: Buffer,
  successCount: number,
  endsWithBust: boolean,
  maxAttempts = 1_000_000,
): bigint {
  for (let i = 0n; i < BigInt(maxAttempts); i++) {
    const outcomes = simulateOutcomes(platformSeed, i);
    let ok = true;
    for (let s = 0; s < successCount; s++) {
      if (!outcomes[s]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (endsWithBust) {
      if (successCount >= MAX_STEP) {
        throw new Error("cannot bust beyond max step");
      }
      if (outcomes[successCount]) continue;
    }
    return i;
  }
  throw new Error(
    `Could not find user_seed for successCount=${successCount} endsWithBust=${endsWithBust}`,
  );
}

export function sha256(b: Buffer): Buffer {
  return createHash("sha256").update(b).digest();
}

export function gameConfigPda(programId: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("game_config")], programId);
}

export function treasuryPda(programId: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("treasury")], programId);
}

export function gamePda(
  programId: PublicKey,
  player: PublicKey,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("game"), player.toBuffer()],
    programId,
  );
}
