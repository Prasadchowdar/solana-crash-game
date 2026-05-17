import { Router } from "express";
import {
  GameError,
  confirmGame,
  getActiveGame,
  getHistory,
  performAction,
  prepareGame,
  startGame,
} from "../services/game";

export const gameRouter = Router();

function asyncHandler(fn: (req: any, res: any, next: any) => Promise<any>) {
  return (req: any, res: any, next: any) =>
    Promise.resolve(fn(req, res, next)).catch(next);
}

function bigintReplacer(_k: string, v: any) {
  return typeof v === "bigint" ? v.toString() : v;
}

function jsonBigInt(res: any, status: number, body: unknown) {
  res
    .status(status)
    .type("application/json")
    .send(JSON.stringify(body, bigintReplacer));
}

// Round 1: backend commits to platform_seed BEFORE seeing userSeed.
gameRouter.post(
  "/prepare",
  asyncHandler(async (req, res) => {
    const { playerWallet, betLamports } = req.body ?? {};
    if (!playerWallet || betLamports === undefined) {
      throw new GameError(
        "Missing required fields: playerWallet, betLamports",
      );
    }
    const result = await prepareGame({
      playerWallet: String(playerWallet),
      betLamports: BigInt(betLamports),
    });
    res.json(result);
  }),
);

// Round 2: player submits userSeed AFTER receiving seedHash from /prepare.
gameRouter.post(
  "/start",
  asyncHandler(async (req, res) => {
    const { gameId, userSeed } = req.body ?? {};
    if (!gameId || userSeed === undefined) {
      throw new GameError("Missing required fields: gameId, userSeed");
    }
    const result = await startGame({
      gameId: String(gameId),
      userSeed: BigInt(userSeed),
    });
    res.json(result);
  }),
);

gameRouter.post(
  "/confirm",
  asyncHandler(async (req, res) => {
    const { gameId, signature } = req.body ?? {};
    if (!gameId || !signature) {
      throw new GameError("Missing required fields: gameId, signature");
    }
    const result = await confirmGame({ gameId, signature });
    res.json(result);
  }),
);

gameRouter.post(
  "/action",
  asyncHandler(async (req, res) => {
    const { gameId, action } = req.body ?? {};
    if (!gameId || (action !== "climb" && action !== "cashout")) {
      throw new GameError("Missing/invalid fields: gameId, action");
    }
    const result = await performAction({ gameId, action });
    jsonBigInt(res, 200, result);
  }),
);

gameRouter.get(
  "/active",
  asyncHandler(async (req, res) => {
    const playerWallet = req.query.playerWallet as string | undefined;
    if (!playerWallet) throw new GameError("playerWallet query param required");
    const game = await getActiveGame(playerWallet);
    jsonBigInt(res, 200, { game });
  }),
);

gameRouter.get(
  "/history",
  asyncHandler(async (req, res) => {
    const playerWallet = req.query.playerWallet as string | undefined;
    const page = Math.max(1, Number(req.query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize ?? 20)));
    const result = await getHistory({ playerWallet, page, pageSize });
    jsonBigInt(res, 200, result);
  }),
);
