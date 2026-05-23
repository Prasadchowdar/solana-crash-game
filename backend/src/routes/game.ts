import { Router } from "express";
import rateLimit from "express-rate-limit";

import {
  GameError,
  confirmGame,
  getActiveGame,
  getHistory,
  performAction,
  prepareGame,
  startGame,
} from "../services/game";
import {
  actionSchema,
  activeQuerySchema,
  confirmGameSchema,
  historyQuerySchema,
  prepareGameSchema,
  startGameSchema,
} from "../schemas";
import { assertChainReadyOrHeal } from "../services/bootstrap";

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

// D5: per-IP rate limit on /prepare. Each prepare generates a fresh seed +
// DB row; without a limit, a bot could exhaust DB rows trivially.
const prepareLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20, // 20 prepares per minute per IP
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many game preparations from this IP" },
});

function parse<T>(schema: { safeParse: (v: any) => any }, input: any): T {
  const r = schema.safeParse(input);
  if (!r.success) {
    const msg = r.error.issues
      .map((i: any) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new GameError(`Validation error: ${msg}`, 400);
  }
  return r.data as T;
}

gameRouter.post(
  "/prepare",
  prepareLimiter,
  asyncHandler(async (req, res) => {
    const body = parse<{ playerWallet: string; betLamports: bigint }>(
      prepareGameSchema,
      req.body,
    );
    // Guard: never start a game against a missing program/config. If the
    // validator wiped state, this self-heals before we accept the bet.
    await assertChainReadyOrHeal();
    const result = await prepareGame(body);
    res.json(result);
  }),
);

gameRouter.post(
  "/start",
  asyncHandler(async (req, res) => {
    const body = parse<{ gameId: string; userSeed: bigint }>(
      startGameSchema,
      req.body,
    );
    const result = await startGame(body);
    res.json(result);
  }),
);

gameRouter.post(
  "/confirm",
  asyncHandler(async (req, res) => {
    const body = parse<{ gameId: string; signature: string }>(
      confirmGameSchema,
      req.body,
    );
    const result = await confirmGame(body);
    res.json(result);
  }),
);

gameRouter.post(
  "/action",
  asyncHandler(async (req, res) => {
    const body = parse<{
      gameId: string;
      action: "climb" | "cashout";
      timestamp: number;
      signature: string;
    }>(actionSchema, req.body);
    const result = await performAction(body);
    jsonBigInt(res, 200, result);
  }),
);

gameRouter.get(
  "/active",
  asyncHandler(async (req, res) => {
    const q = parse<{ playerWallet: string }>(activeQuerySchema, req.query);
    const game = await getActiveGame(q.playerWallet);
    jsonBigInt(res, 200, { game });
  }),
);

gameRouter.get(
  "/history",
  asyncHandler(async (req, res) => {
    const q = parse<{ playerWallet?: string; page: number; pageSize: number }>(
      historyQuerySchema,
      req.query,
    );
    const result = await getHistory(q);
    jsonBigInt(res, 200, result);
  }),
);
