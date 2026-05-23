import { execFileSync } from "child_process";
import * as fs from "fs";
import {
  AnchorProvider,
  Program,
  Wallet,
  BN,
  Idl,
} from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";

import { config } from "../config";
import {
  connection,
  idl,
  loadKeypair,
  gameConfigPda,
  treasuryPda,
  backendAuthority,
  PROGRAM_ID,
} from "./solana";
import { MULTIPLIERS } from "./gameConfig";

/**
 * Self-healing chain bootstrap.
 *
 * The local solana-test-validator can crash/restart (especially in Docker on
 * macOS). If it ever comes back with a wiped ledger, the program + GameConfig +
 * Treasury would be gone and every game would fail with "program does not
 * exist". This module continuously guarantees the chain is in the right state:
 *
 *   1. Program deployed?      → if not, redeploy via `solana program deploy`
 *   2. GameConfig initialized? → if not, call `initialize`
 *   3. Treasury funded?        → top up to the target if low
 *
 * Called at startup, on an interval, and (cheaply) before each game starts.
 */

let healing = false;

function adminKeypair(): Keypair {
  return loadKeypair(config.adminKeypairPath);
}

function adminProgram(): Program<Idl> {
  const wallet = new Wallet(adminKeypair());
  const provider = new AnchorProvider(connection, wallet, {
    commitment: "confirmed",
  });
  return new Program(idl, provider) as unknown as Program<Idl>;
}

export async function isProgramDeployed(): Promise<boolean> {
  const acc = await connection.getAccountInfo(PROGRAM_ID);
  return acc !== null && acc.executable;
}

async function isConfigInitialized(): Promise<boolean> {
  const [cfgPda] = gameConfigPda();
  const acc = await connection.getAccountInfo(cfgPda);
  return acc !== null;
}

async function ensureAdminFunded(minSol = 10): Promise<void> {
  const admin = adminKeypair();
  const bal = await connection.getBalance(admin.publicKey);
  if (bal < minSol * LAMPORTS_PER_SOL) {
    const sig = await connection.requestAirdrop(
      admin.publicKey,
      100 * LAMPORTS_PER_SOL,
    );
    await connection.confirmTransaction(sig, "confirmed");
  }
}

function deployProgram(): void {
  if (!fs.existsSync(config.programSoPath)) {
    throw new Error(
      `Cannot redeploy — program .so not found at ${config.programSoPath}`,
    );
  }
  console.log("[self-heal] deploying program via solana CLI...");
  execFileSync(
    "solana",
    [
      "program",
      "deploy",
      config.programSoPath,
      "--program-id",
      config.programKeypairPath,
      "-u",
      config.solanaRpcUrl,
      "-k",
      config.adminKeypairPath,
    ],
    { stdio: "inherit" },
  );
}

async function initializeConfig(): Promise<void> {
  console.log("[self-heal] initializing GameConfig + Treasury...");
  const prog = adminProgram();
  const admin = adminKeypair();
  const [cfgPda] = gameConfigPda();
  const [treasury] = treasuryPda();

  await (prog.methods as any)
    .initialize(
      backendAuthority.publicKey,
      MULTIPLIERS,
      config.houseEdgeBps,
      new BN(config.minBetLamports.toString()),
      new BN(config.maxBetLamports.toString()),
    )
    .accounts({
      authority: admin.publicKey,
      gameConfig: cfgPda,
      treasury,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
}

async function ensureTreasuryFunded(): Promise<void> {
  const [treasury] = treasuryPda();
  const bal = await connection.getBalance(treasury);
  const target = config.treasuryTargetSol * LAMPORTS_PER_SOL;
  if (bal >= target) return;

  const toFund = target - bal;
  console.log(
    `[self-heal] topping up treasury by ${toFund / LAMPORTS_PER_SOL} SOL...`,
  );
  await ensureAdminFunded(config.treasuryTargetSol + 5);
  const prog = adminProgram();
  const admin = adminKeypair();
  await (prog.methods as any)
    .fundTreasury(new BN(toFund))
    .accounts({
      funder: admin.publicKey,
      treasury,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
}

/**
 * Full self-heal pass. Idempotent and concurrency-guarded.
 * Returns true if everything is (now) healthy.
 */
export async function ensureChainReady(): Promise<boolean> {
  if (healing) return false;
  healing = true;
  try {
    await ensureAdminFunded();

    if (!(await isProgramDeployed())) {
      console.warn("[self-heal] program missing on-chain — redeploying");
      deployProgram();
    }

    if (!(await isConfigInitialized())) {
      console.warn("[self-heal] GameConfig missing on-chain — initializing");
      await initializeConfig();
    }

    await ensureTreasuryFunded();
    return true;
  } catch (e) {
    console.error("[self-heal] failed:", (e as Error).message);
    return false;
  } finally {
    healing = false;
  }
}

/**
 * Lightweight guard for the hot path (before starting a game). Only does the
 * cheap getAccountInfo check; triggers a full heal only if something's wrong.
 */
export async function assertChainReadyOrHeal(): Promise<void> {
  const [ok1, ok2] = await Promise.all([
    isProgramDeployed(),
    isConfigInitialized(),
  ]);
  if (!ok1 || !ok2) {
    await ensureChainReady();
    if (!(await isProgramDeployed()) || !(await isConfigInitialized())) {
      throw new Error(
        "Chain not ready: program or GameConfig missing and self-heal failed. Is the validator running?",
      );
    }
  }
}

export function startSelfHealLoop(): NodeJS.Timeout {
  return setInterval(() => {
    ensureChainReady().catch((e) =>
      console.error("[self-heal] loop error:", e),
    );
  }, config.selfHealIntervalMs);
}
