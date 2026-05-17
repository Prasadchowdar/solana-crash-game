import { z } from "zod";
import { PublicKey } from "@solana/web3.js";

// A Solana base58 pubkey. zod's refine validates format (length, charset).
const pubkeyString = z.string().refine(
  (v) => {
    try {
      // eslint-disable-next-line no-new
      new PublicKey(v);
      return true;
    } catch {
      return false;
    }
  },
  { message: "Invalid base58 Solana public key" },
);

// A non-negative integer expressible in u64. Accept string OR number.
const u64 = z.union([z.string(), z.number(), z.bigint()]).transform((v, ctx) => {
  try {
    const b = BigInt(v as any);
    if (b < 0n) throw new Error("negative");
    if (b > (1n << 64n) - 1n) throw new Error("u64 overflow");
    return b;
  } catch (e) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Not a valid u64: ${String(e)}`,
    });
    return z.NEVER;
  }
});

export const prepareGameSchema = z.object({
  playerWallet: pubkeyString,
  betLamports: u64,
});

export const startGameSchema = z.object({
  gameId: z.string().uuid(),
  userSeed: u64,
});

export const confirmGameSchema = z.object({
  gameId: z.string().uuid(),
  signature: z.string().min(64).max(96), // base58 tx signature
});

export const actionSchema = z.object({
  gameId: z.string().uuid(),
  action: z.enum(["climb", "cashout"]),
  // Auth: player signs `crash-game:action:${gameId}:${action}:${timestamp}` with
  // their wallet keypair. We verify against game.playerWallet server-side.
  timestamp: z.number().int().positive(),
  signature: z.string().min(64).max(128), // base58 ed25519 signature
});

export const activeQuerySchema = z.object({
  playerWallet: pubkeyString,
});

export const historyQuerySchema = z.object({
  playerWallet: pubkeyString.optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
});

export type PrepareGameInput = z.infer<typeof prepareGameSchema>;
export type StartGameInput = z.infer<typeof startGameSchema>;
export type ConfirmGameInput = z.infer<typeof confirmGameSchema>;
export type ActionInput = z.infer<typeof actionSchema>;
