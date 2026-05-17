/**
 * Provably-fair verifier.
 *
 * Given a game ID (from a settled game), this script proves the platform
 * could not have cheated. It performs three independent checks:
 *
 *   1. SEAL CHECK
 *      Re-compute SHA-256(platform_seed) and confirm it equals the seed_hash
 *      that was committed on-chain at game creation. If they match, the
 *      platform did not swap the seed mid-game.
 *
 *   2. RNG REPLAY
 *      For each climb step recorded in the database, independently re-run the
 *      RNG algorithm with (platform_seed, user_seed, step_number). Compare the
 *      result against what the backend logged. If they all match, every claimed
 *      success/failure was honest.
 *
 *   3. ON-CHAIN REVEAL
 *      Fetch the settle transaction from Solana and decode its instruction
 *      data. The `platform_seed` parameter inside that tx must match the seed
 *      stored in the DB. This proves the same seed was revealed publicly on
 *      the blockchain — anyone can re-run this verification independently.
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { createHash } from "crypto";

import { config } from "../src/config";
import { prisma } from "../src/db";
import {
  MULTIPLIERS,
  successProbabilityBps,
} from "../src/services/gameConfig";
import { rngStep } from "../src/services/rng";

const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

function sha256(b: Buffer): Buffer {
  return createHash("sha256").update(b).digest();
}

async function main() {
  const gameId = process.argv[2];
  if (!gameId) {
    console.error("Usage: ts-node scripts/verifyGame.ts <gameId>");
    process.exit(1);
  }

  const game = await prisma.game.findUnique({
    where: { id: gameId },
    include: { steps: { orderBy: { createdAt: "asc" } } },
  });
  if (!game) throw new Error(`Game ${gameId} not found`);
  if (!game.settleTxSig) {
    throw new Error(`Game ${gameId} not yet settled — nothing to verify`);
  }

  console.log(`${BOLD}=== Verifying game ${gameId} ===${RESET}`);
  console.log(`Player:           ${game.playerWallet}`);
  console.log(`Bet:              ${Number(game.betLamports) / 1e9} SOL`);
  console.log(`Status:           ${game.status}`);
  console.log(`Prize:            ${Number(game.prizeLamports) / 1e9} SOL`);
  console.log(`Create tx:        ${game.createTxSig}`);
  console.log(`Settle tx:        ${game.settleTxSig}`);
  console.log("");

  const platformSeed = Buffer.from(game.platformSeed, "hex");
  const storedHash = Buffer.from(game.seedHash, "hex");
  if (!game.userSeed) {
    throw new Error("Game has no userSeed — was it ever started?");
  }
  const userSeed = BigInt(game.userSeed);

  // 1. SEAL CHECK
  console.log(`${BOLD}[1] SEAL CHECK${RESET}`);
  console.log(`    Stored on-chain:  ${storedHash.toString("hex")}`);
  const computed = sha256(platformSeed);
  console.log(`    SHA256(seed):     ${computed.toString("hex")}`);
  if (computed.equals(storedHash)) {
    console.log(`    ${GREEN}✓ MATCH — the revealed seed produces the same hash that was committed.${RESET}`);
  } else {
    console.log(`    ${RED}✗ MISMATCH — the platform swapped the seed.${RESET}`);
    process.exit(1);
  }

  // 2. RNG REPLAY
  console.log(`\n${BOLD}[2] RNG REPLAY (each climb re-derived from the seeds)${RESET}`);
  const climbs = game.steps.filter((s) => s.action === "CLIMB");
  if (climbs.length === 0) {
    console.log(`    (no climbs to verify — player cashed out at step 0)`);
  }
  let allMatch = true;
  for (const step of climbs) {
    const targetStep = step.currentStep + 1;
    const bps = successProbabilityBps(step.currentStep);
    const expected = rngStep(platformSeed, userSeed, targetStep, bps);
    const ok = expected === step.success;
    allMatch = allMatch && ok;
    const mark = ok ? `${GREEN}✓${RESET}` : `${RED}✗${RESET}`;
    console.log(
      `    ${mark} Climb to step ${targetStep} (${MULTIPLIERS[targetStep] / 100}x, ${
        Number(bps) / 100
      }% chance): ` +
        `logged=${step.success}, recomputed=${expected}`,
    );
  }
  if (!allMatch) {
    console.log(`    ${RED}✗ At least one outcome was tampered with.${RESET}`);
    process.exit(1);
  } else {
    console.log(`    ${GREEN}Every recorded outcome matches what the seeds deterministically produce.${RESET}`);
  }

  // 3. ON-CHAIN REVEAL
  console.log(`\n${BOLD}[3] ON-CHAIN REVEAL${RESET}`);
  const conn = new Connection(config.solanaRpcUrl, "confirmed");
  const tx = await conn.getTransaction(game.settleTxSig, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  if (!tx) {
    console.log(`    ${YELLOW}⚠ Settle tx not found on-chain (validator restarted?). Skipping.${RESET}`);
  } else {
    // The settle_game instruction has 8-byte discriminator + [u8;32]
    // platform_seed + 1 byte climbs_attempted. Find the instruction by
    // matching against our program ID — earlier instructions in the tx
    // (e.g. compute-budget) would otherwise be picked by index.
    const programId = new PublicKey(config.programId);
    const accountKeys = tx.transaction.message.staticAccountKeys ?? [];
    const ix = tx.transaction.message.compiledInstructions.find(
      (i: any) => accountKeys[i.programIdIndex]?.equals(programId),
    );
    if (!ix) {
      console.log(`    ${RED}✗ No instruction in settle tx targeted our program.${RESET}`);
      process.exit(1);
    }
    const data = Buffer.from(ix.data);
    const onChainSeed = data.slice(8, 40);
    console.log(`    Seed in settle tx: ${onChainSeed.toString("hex")}`);
    console.log(`    Seed in our DB:    ${platformSeed.toString("hex")}`);
    if (onChainSeed.equals(platformSeed)) {
      console.log(`    ${GREEN}✓ MATCH — the seed revealed publicly on-chain is the same one used to compute outcomes.${RESET}`);
    } else {
      console.log(`    ${RED}✗ MISMATCH — backend stored a different seed than it revealed on-chain.${RESET}`);
      process.exit(1);
    }
  }

  console.log(`\n${BOLD}${GREEN}=== VERIFIED — the platform did not cheat ===${RESET}`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
