// Multipliers stored ×100 (e.g., 130 = 1.30x). Index 0 is the starting position.
export const MULTIPLIERS = [100, 130, 180, 280, 500, 1000, 2000] as const;
export const MAX_STEP = MULTIPLIERS.length - 1; // 6
export const RTP_BPS = 9500n; // 95% (5% house edge)

export const MIN_BET_LAMPORTS = 10_000_000n; // 0.01 SOL
export const MAX_BET_LAMPORTS = 100_000_000n; // 0.1 SOL
export const LAMPORTS_PER_SOL = 1_000_000_000n;

/**
 * Probability of climbing from `currentStep` to `currentStep + 1`.
 * Formula: 9500 * multiplier[current] / multiplier[next]
 * Returns basis points (out of 10_000).
 */
export function successProbabilityBps(currentStep: number): bigint {
  if (currentStep < 0 || currentStep >= MAX_STEP) {
    throw new Error(`No climb available from step ${currentStep}`);
  }
  const cur = BigInt(MULTIPLIERS[currentStep]);
  const nxt = BigInt(MULTIPLIERS[currentStep + 1]);
  return (RTP_BPS * cur) / nxt;
}

export function prizeLamports(betLamports: bigint, step: number): bigint {
  return (betLamports * BigInt(MULTIPLIERS[step])) / 100n;
}

export function maxPossiblePrizeLamports(betLamports: bigint): bigint {
  return prizeLamports(betLamports, MAX_STEP);
}
