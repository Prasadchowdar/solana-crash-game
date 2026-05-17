import { randomBytes, createHash } from "crypto";
import { PublicKey } from "@solana/web3.js";
import { GameStatus, StepAction } from "@prisma/client";
import bs58 from "bs58";
import nacl from "tweetnacl";

import { prisma } from "../db";
import { config } from "../config";
import {
  MAX_STEP,
  MULTIPLIERS,
  prizeLamports,
  successProbabilityBps,
} from "./gameConfig";
import { rngStep } from "./rng";
import {
  buildCreateGameTx,
  connection,
  fetchOnChainGame,
  settleGame,
} from "./solana";

function sha256(buf: Buffer): Buffer {
  return createHash("sha256").update(buf).digest();
}

export class GameError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// Action signatures must be no more than this many seconds old to be accepted.
// Prevents an attacker who captures a signed action from replaying it much
// later (the natural game-end + PDA-close already prevents in-game replay).
const ACTION_SIG_MAX_AGE_SECONDS = 120;

export interface PrepareGameResult {
  gameId: string;
  seedHash: string;
}

export interface StartGameResult {
  gameId: string;
  transaction: string; // base64
  seedHash: string;
  gamePda: string;
}

/**
 * Round 1 of the two-round commit-reveal protocol. Backend commits to
 * platform_seed BEFORE the player submits userSeed — anti-grinding.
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

  return { gameId: game.id, seedHash: seedHash.toString("hex") };
}

/**
 * Round 2 of the two-round commit-reveal protocol. Player submits userSeed
 * after seeing seedHash. Backend builds the create_game tx with both.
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

  return { gameId: game.id, transaction: txBase64, seedHash: game.seedHash, gamePda };
}

/**
 * Verifies a signed-and-submitted create_game tx by:
 *   1. confirming the signature landed on chain
 *   2. fetching the on-chain Game PDA
 *   3. comparing every field (player, bet, seed_hash, user_seed) against
 *      what's in our DB. The PDA only exists if create_game ran successfully
 *      with those exact fields (Anchor's #[derive(Accounts)] enforces it).
 *
 * This blocks the attack: "submit any random confirmed signature, claim the
 * game is active, get free RNG rolls." A mismatch flips the game to FAILED.
 */
export async function confirmGame(args: {
  gameId: string;
  signature: string;
}): Promise<{ status: GameStatus }> {
  const game = await prisma.game.findUnique({ where: { id: args.gameId } });
  if (!game) throw new GameError("Game not found", 404);
  if (game.status === GameStatus.ACTIVE) return { status: game.status };
  if (game.status !== GameStatus.CREATED) {
    throw new GameError(
      `Cannot confirm: game is in status ${game.status}, expected CREATED`,
    );
  }

  // 1. Confirm tx landed.
  const status = await connection.getSignatureStatus(args.signature, {
    searchTransactionHistory: true,
  });
  const conf = status.value?.confirmationStatus;
  if (conf !== "confirmed" && conf !== "finalized") {
    throw new GameError(`Transaction not yet confirmed (status=${conf ?? "unknown"})`);
  }
  if (status.value?.err) {
    await prisma.game.update({
      where: { id: game.id },
      data: { status: GameStatus.FAILED },
    });
    throw new GameError(`Transaction failed on-chain: ${JSON.stringify(status.value.err)}`);
  }

  // 2-3. Verify the on-chain Game PDA matches what we promised.
  const onChain = await fetchOnChainGame(new PublicKey(game.playerWallet));
  if (!onChain) {
    await prisma.game.update({
      where: { id: game.id },
      data: { status: GameStatus.FAILED },
    });
    throw new GameError(
      "No Game PDA exists on-chain for this player. The submitted signature did not create our game.",
    );
  }

  const dbSeedHash = Buffer.from(game.seedHash, "hex");
  const dbBet = BigInt(game.betLamports.toString());
  const dbUserSeed = BigInt(game.userSeed ?? "0");

  if (onChain.player.toBase58() !== game.playerWallet) {
    await failGame(game.id);
    throw new GameError("On-chain Game PDA player mismatch");
  }
  if (onChain.betLamports !== dbBet) {
    await failGame(game.id);
    throw new GameError(
      `On-chain bet ${onChain.betLamports} != DB bet ${dbBet}`,
    );
  }
  if (!onChain.seedHash.equals(dbSeedHash)) {
    await failGame(game.id);
    throw new GameError(
      "On-chain seed_hash does not match committed value",
    );
  }
  if (onChain.userSeed !== dbUserSeed) {
    await failGame(game.id);
    throw new GameError(
      `On-chain user_seed ${onChain.userSeed} != DB ${dbUserSeed}`,
    );
  }

  await prisma.game.update({
    where: { id: game.id },
    data: { status: GameStatus.ACTIVE, createTxSig: args.signature },
  });

  return { status: GameStatus.ACTIVE };
}

async function failGame(gameId: string) {
  await prisma.game.update({
    where: { id: gameId },
    data: { status: GameStatus.FAILED },
  });
}

/**
 * Verifies an ed25519 signature from the player wallet over the canonical
 * action payload. Throws GameError if invalid/expired/wrong signer.
 *
 * Canonical payload: `crash-game:action:<gameId>:<action>:<timestamp>`
 *
 * Why this exists (C2): without auth, anyone with a leaked gameId could play
 * someone else's game. With this check, only the holder of the player's
 * wallet private key can submit actions.
 */
function verifyActionSignature(args: {
  playerWallet: string;
  gameId: string;
  action: "climb" | "cashout";
  timestamp: number;
  signature: string;
}) {
  const ageSec = Math.abs(Date.now() / 1000 - args.timestamp);
  if (ageSec > ACTION_SIG_MAX_AGE_SECONDS) {
    throw new GameError(
      `Signature timestamp too old or in future (age=${Math.round(ageSec)}s)`,
      401,
    );
  }

  const payload = `crash-game:action:${args.gameId}:${args.action}:${args.timestamp}`;
  const message = new TextEncoder().encode(payload);
  let sig: Uint8Array;
  let pub: Uint8Array;
  try {
    sig = bs58.decode(args.signature);
    pub = new PublicKey(args.playerWallet).toBytes();
  } catch (e) {
    throw new GameError(`Invalid signature or wallet format: ${String(e)}`, 401);
  }
  const ok = nacl.sign.detached.verify(message, sig, pub);
  if (!ok) {
    throw new GameError("Action signature does not verify against player wallet", 401);
  }
}

export interface ActionResult {
  success: boolean;
  currentStep: number;
  multiplier: number;
  gameOver: boolean;
  status: GameStatus;
  prizeLamports?: string;
  settleTxSig?: string;
}

export async function performAction(args: {
  gameId: string;
  action: "climb" | "cashout";
  timestamp: number;
  signature: string;
}): Promise<ActionResult> {
  const game = await prisma.game.findUnique({
    where: { id: args.gameId },
  });
  if (!game) throw new GameError("Game not found", 404);
  if (game.status !== GameStatus.ACTIVE) {
    throw new GameError(`Game not active (status=${game.status})`);
  }

  // C2: ed25519 signature from the player's wallet over the action.
  verifyActionSignature({
    playerWallet: game.playerWallet,
    gameId: game.id,
    action: args.action,
    timestamp: args.timestamp,
    signature: args.signature,
  });

  if (args.action === "climb") {
    return doClimb(
      game.id,
      game.platformSeed,
      game.userSeed ?? "0",
      game.stepsCompleted,
      BigInt(game.betLamports.toString()),
      game.playerWallet,
    );
  } else {
    return doCashout(
      game.id,
      game.platformSeed,
      game.stepsCompleted,
      BigInt(game.betLamports.toString()),
      game.playerWallet,
    );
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

  const stepData = {
    gameId,
    currentStep,
    fromMultiplier: MULTIPLIERS[currentStep],
    toMultiplier: MULTIPLIERS[targetStep],
    successProbabilityBps: Number(bps),
    success,
    action: StepAction.CLIMB,
  };

  if (success && targetStep < MAX_STEP) {
    // D1: log step + advance step counter atomically.
    await prisma.$transaction([
      prisma.gameStep.create({ data: stepData }),
      prisma.game.update({
        where: { id: gameId },
        data: { stepsCompleted: targetStep },
      }),
    ]);
    return {
      success: true,
      currentStep: targetStep,
      multiplier: MULTIPLIERS[targetStep],
      gameOver: false,
      status: GameStatus.ACTIVE,
    };
  }

  // Game ends here: jackpot OR bust. Either way we settle on-chain first
  // (it might revert), then commit the local state in a single tx.
  const climbsAttempted = success ? MAX_STEP : currentStep + 1;
  const sig = await settleGame({
    player: new PublicKey(playerWallet),
    platformSeed,
    climbsAttempted,
  });

  if (success) {
    // Jackpot
    const prize = prizeLamports(betLamports, MAX_STEP);
    await prisma.$transaction([
      prisma.gameStep.create({ data: stepData }),
      prisma.game.update({
        where: { id: gameId },
        data: {
          status: GameStatus.WON,
          stepsCompleted: MAX_STEP,
          prizeLamports: prize,
          settleTxSig: sig,
        },
      }),
    ]);
    return {
      success: true,
      currentStep: MAX_STEP,
      multiplier: MULTIPLIERS[MAX_STEP],
      gameOver: true,
      status: GameStatus.WON,
      prizeLamports: prize.toString(),
      settleTxSig: sig,
    };
  } else {
    // Bust
    await prisma.$transaction([
      prisma.gameStep.create({ data: stepData }),
      prisma.game.update({
        where: { id: gameId },
        data: {
          status: GameStatus.LOST,
          prizeLamports: 0n,
          settleTxSig: sig,
        },
      }),
    ]);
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
}

async function doCashout(
  gameId: string,
  platformSeedHex: string,
  currentStep: number,
  betLamports: bigint,
  playerWallet: string,
): Promise<ActionResult> {
  const platformSeed = Buffer.from(platformSeedHex, "hex");

  const sig = await settleGame({
    player: new PublicKey(playerWallet),
    platformSeed,
    climbsAttempted: currentStep,
  });
  const prize = prizeLamports(betLamports, currentStep);

  // D1: cash-out step + final game update in one transaction.
  await prisma.$transaction([
    prisma.gameStep.create({
      data: {
        gameId,
        currentStep,
        fromMultiplier: MULTIPLIERS[currentStep],
        toMultiplier: MULTIPLIERS[currentStep],
        successProbabilityBps: 0,
        success: true,
        action: StepAction.CASH_OUT,
      },
    }),
    prisma.game.update({
      where: { id: gameId },
      data: {
        status: GameStatus.WON,
        prizeLamports: prize,
        settleTxSig: sig,
      },
    }),
  ]);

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

  return { items, total, page: args.page, pageSize: args.pageSize };
}
