import { randomBytes, createHash } from "crypto";
import { PublicKey } from "@solana/web3.js";
import { GameStatus, StepAction } from "@prisma/client";

import { prisma } from "../db";
import { config } from "../config";
import {
  MAX_STEP,
  MULTIPLIERS,
  prizeLamports,
  successProbabilityBps,
} from "./gameConfig";
import { rngStep } from "./rng";
import { buildCreateGameTx, connection, settleGame } from "./solana";

function sha256(buf: Buffer): Buffer {
  return createHash("sha256").update(buf).digest();
}

export class GameError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export interface PrepareGameResult {
  gameId: string;
  seedHash: string; // hex of SHA-256(platform_seed) — locked in BEFORE userSeed exists
}

export interface StartGameResult {
  gameId: string;
  transaction: string; // base64
  seedHash: string; // hex — must match what prepareGame returned
  gamePda: string;
}

/**
 * Round 1 of the two-round commit-reveal protocol.
 *
 * Backend commits to platform_seed (via its hash) BEFORE the player submits
 * their userSeed. This prevents the backend from grinding many candidate
 * platform_seeds against a known userSeed to bias the outcome.
 *
 * The client should keep the returned seedHash and verify (in startGame's
 * response) that the same hash is embedded in the unsigned transaction.
 */
export async function prepareGame(args: {
  playerWallet: string;
  betLamports: bigint;
}): Promise<PrepareGameResult> {
  if (args.betLamports < config.minBetLamports) {
    throw new GameError(
      `Bet below minimum (${config.minBetLamports.toString()} lamports)`,
    );
  }
  if (args.betLamports > config.maxBetLamports) {
    throw new GameError(
      `Bet above maximum (${config.maxBetLamports.toString()} lamports)`,
    );
  }

  const existing = await prisma.game.findFirst({
    where: {
      playerWallet: args.playerWallet,
      status: {
        in: [GameStatus.PREPARED, GameStatus.CREATED, GameStatus.ACTIVE],
      },
    },
  });
  if (existing) {
    throw new GameError(
      `Player already has an in-progress game (id=${existing.id}, status=${existing.status})`,
      409,
    );
  }

  const platformSeed = randomBytes(32);
  const seedHash = sha256(platformSeed);

  const game = await prisma.game.create({
    data: {
      playerWallet: args.playerWallet,
      betLamports: args.betLamports,
      platformSeed: platformSeed.toString("hex"),
      userSeed: null,
      seedHash: seedHash.toString("hex"),
      status: GameStatus.PREPARED,
    },
  });

  return {
    gameId: game.id,
    seedHash: seedHash.toString("hex"),
  };
}

/**
 * Round 2 of the two-round commit-reveal protocol.
 *
 * Player submits their userSeed AFTER seeing the seedHash from prepareGame.
 * Backend builds the unsigned create_game tx with the previously-committed
 * seedHash + the just-provided userSeed. The seedHash returned in this
 * response MUST equal the one from prepareGame — the client should verify
 * this before signing.
 */
export async function startGame(args: {
  gameId: string;
  userSeed: bigint;
}): Promise<StartGameResult> {
  const game = await prisma.game.findUnique({ where: { id: args.gameId } });
  if (!game) throw new GameError("Game not found", 404);
  if (game.status !== GameStatus.PREPARED) {
    throw new GameError(
      `Cannot start: game is in status ${game.status}, expected PREPARED`,
    );
  }

  const player = new PublicKey(game.playerWallet);
  const seedHash = Buffer.from(game.seedHash, "hex");
  const { txBase64, gamePda } = await buildCreateGameTx({
    player,
    betLamports: BigInt(game.betLamports.toString()),
    seedHash,
    userSeed: args.userSeed,
  });

  await prisma.game.update({
    where: { id: game.id },
    data: {
      userSeed: args.userSeed.toString(),
      status: GameStatus.CREATED,
    },
  });

  return {
    gameId: game.id,
    transaction: txBase64,
    seedHash: game.seedHash,
    gamePda,
  };
}

export async function confirmGame(args: {
  gameId: string;
  signature: string;
}): Promise<{ status: GameStatus }> {
  const game = await prisma.game.findUnique({ where: { id: args.gameId } });
  if (!game) throw new GameError("Game not found", 404);
  if (game.status !== GameStatus.CREATED) {
    return { status: game.status };
  }

  // Confirm tx is finalized on-chain.
  const status = await connection.getSignatureStatus(args.signature, {
    searchTransactionHistory: true,
  });
  const conf = status.value?.confirmationStatus;
  if (conf !== "confirmed" && conf !== "finalized") {
    throw new GameError(
      `Transaction not yet confirmed (status=${conf ?? "unknown"})`,
    );
  }
  if (status.value?.err) {
    await prisma.game.update({
      where: { id: game.id },
      data: { status: GameStatus.LOST }, // tx failed; treat as dead
    });
    throw new GameError(
      `Transaction failed on-chain: ${JSON.stringify(status.value.err)}`,
    );
  }

  await prisma.game.update({
    where: { id: game.id },
    data: { status: GameStatus.ACTIVE, createTxSig: args.signature },
  });

  return { status: GameStatus.ACTIVE };
}

export interface ActionResult {
  success: boolean;
  currentStep: number;
  multiplier: number; // ×100
  gameOver: boolean;
  status: GameStatus;
  prizeLamports?: string;
  settleTxSig?: string;
}

export async function performAction(args: {
  gameId: string;
  action: "climb" | "cashout";
}): Promise<ActionResult> {
  const game = await prisma.game.findUnique({
    where: { id: args.gameId },
    include: { steps: true },
  });
  if (!game) throw new GameError("Game not found", 404);
  if (game.status !== GameStatus.ACTIVE) {
    throw new GameError(`Game not active (status=${game.status})`);
  }

  if (args.action === "climb") {
    return doClimb(game.id, game.platformSeed, game.userSeed, game.stepsCompleted, BigInt(game.betLamports.toString()), game.playerWallet);
  } else {
    return doCashout(game.id, game.platformSeed, game.stepsCompleted, BigInt(game.betLamports.toString()), game.playerWallet);
  }
}

async function doClimb(
  gameId: string,
  platformSeedHex: string,
  userSeedDec: string,
  currentStep: number,
  betLamports: bigint,
  playerWallet: string,
): Promise<ActionResult> {
  if (currentStep >= MAX_STEP) {
    throw new GameError("Already at max step — must cash out");
  }
  const platformSeed = Buffer.from(platformSeedHex, "hex");
  const userSeed = BigInt(userSeedDec);
  const targetStep = currentStep + 1;
  const bps = successProbabilityBps(currentStep);
  const success = rngStep(platformSeed, userSeed, targetStep, bps);

  // Log the step regardless of outcome.
  await prisma.gameStep.create({
    data: {
      gameId,
      currentStep,
      fromMultiplier: MULTIPLIERS[currentStep],
      toMultiplier: MULTIPLIERS[targetStep],
      successProbabilityBps: Number(bps),
      success,
      action: StepAction.CLIMB,
    },
  });

  if (success) {
    const newStep = targetStep;
    const isJackpot = newStep === MAX_STEP;
    if (isJackpot) {
      // Auto-settle as WIN at max step.
      const sig = await settleGame({
        player: new PublicKey(playerWallet),
        platformSeed,
        climbsAttempted: newStep,
      });
      const prize = prizeLamports(betLamports, newStep);
      await prisma.game.update({
        where: { id: gameId },
        data: {
          status: GameStatus.WON,
          stepsCompleted: newStep,
          prizeLamports: prize,
          settleTxSig: sig,
        },
      });
      return {
        success: true,
        currentStep: newStep,
        multiplier: MULTIPLIERS[newStep],
        gameOver: true,
        status: GameStatus.WON,
        prizeLamports: prize.toString(),
        settleTxSig: sig,
      };
    }

    await prisma.game.update({
      where: { id: gameId },
      data: { stepsCompleted: newStep },
    });
    return {
      success: true,
      currentStep: newStep,
      multiplier: MULTIPLIERS[newStep],
      gameOver: false,
      status: GameStatus.ACTIVE,
    };
  }

  // BUST: settle on-chain as a loss.
  const climbsAttempted = currentStep + 1; // the climb that failed
  const sig = await settleGame({
    player: new PublicKey(playerWallet),
    platformSeed,
    climbsAttempted,
  });
  await prisma.game.update({
    where: { id: gameId },
    data: {
      status: GameStatus.LOST,
      // stepsCompleted unchanged — they didn't actually advance.
      prizeLamports: 0n,
      settleTxSig: sig,
    },
  });
  return {
    success: false,
    currentStep,
    multiplier: MULTIPLIERS[currentStep],
    gameOver: true,
    status: GameStatus.LOST,
    prizeLamports: "0",
    settleTxSig: sig,
  };
}

async function doCashout(
  gameId: string,
  platformSeedHex: string,
  currentStep: number,
  betLamports: bigint,
  playerWallet: string,
): Promise<ActionResult> {
  const platformSeed = Buffer.from(platformSeedHex, "hex");

  await prisma.gameStep.create({
    data: {
      gameId,
      currentStep,
      fromMultiplier: MULTIPLIERS[currentStep],
      toMultiplier: MULTIPLIERS[currentStep],
      successProbabilityBps: 0,
      success: true,
      action: StepAction.CASH_OUT,
    },
  });

  const sig = await settleGame({
    player: new PublicKey(playerWallet),
    platformSeed,
    climbsAttempted: currentStep,
  });
  const prize = prizeLamports(betLamports, currentStep);

  await prisma.game.update({
    where: { id: gameId },
    data: {
      status: GameStatus.WON,
      prizeLamports: prize,
      settleTxSig: sig,
    },
  });

  return {
    success: true,
    currentStep,
    multiplier: MULTIPLIERS[currentStep],
    gameOver: true,
    status: GameStatus.WON,
    prizeLamports: prize.toString(),
    settleTxSig: sig,
  };
}

export async function getActiveGame(playerWallet: string) {
  const game = await prisma.game.findFirst({
    where: {
      playerWallet,
      status: {
        in: [GameStatus.PREPARED, GameStatus.CREATED, GameStatus.ACTIVE],
      },
    },
    include: { steps: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
  });
  if (!game) return null;
  // Provably-fair invariant: platform_seed MUST stay hidden until settle.
  // It would let the player simulate every future climb otherwise.
  const { platformSeed, ...rest } = game;
  return rest;
}

export async function getHistory(args: {
  playerWallet?: string;
  page: number;
  pageSize: number;
}) {
  const where = {
    status: { in: [GameStatus.WON, GameStatus.LOST] },
    ...(args.playerWallet ? { playerWallet: args.playerWallet } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.game.findMany({
      where,
      include: { steps: { orderBy: { createdAt: "asc" } } },
      orderBy: { createdAt: "desc" },
      skip: (args.page - 1) * args.pageSize,
      take: args.pageSize,
    }),
    prisma.game.count({ where }),
  ]);

  return {
    items,
    total,
    page: args.page,
    pageSize: args.pageSize,
  };
}
