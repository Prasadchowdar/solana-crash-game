import * as dotenv from "dotenv";
import * as path from "path";

dotenv.config({ path: path.resolve(__dirname, "..", "..", ".env") });
dotenv.config({ path: path.resolve(__dirname, "..", ".env") });

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

export const config = {
  databaseUrl: required("DATABASE_URL"),
  solanaRpcUrl: process.env.SOLANA_RPC_URL ?? "http://localhost:8899",
  solanaWsUrl: process.env.SOLANA_WS_URL ?? "ws://localhost:8900",
  programId: required("PROGRAM_ID"),
  backendAuthorityKeypairPath: required("BACKEND_AUTHORITY_KEYPAIR_PATH"),
  adminKeypairPath:
    process.env.ADMIN_KEYPAIR_PATH ??
    `${process.env.HOME}/.config/solana/id.json`,
  // Override in Docker (e.g. /app/idl/crash_game.json). Defaults to the
  // path produced by `anchor build` on the host. From backend/src/config.ts,
  // ../../ reaches the project root.
  idlPath:
    process.env.IDL_PATH ??
    path.resolve(__dirname, "..", "..", "target", "idl", "crash_game.json"),
  // Used by the self-heal routine to redeploy the program if the validator
  // ever wipes it. Override in Docker (/app/program/...).
  programSoPath:
    process.env.PROGRAM_SO_PATH ??
    path.resolve(__dirname, "..", "..", "target", "deploy", "crash_game.so"),
  programKeypairPath:
    process.env.PROGRAM_KEYPAIR_PATH ??
    path.resolve(__dirname, "..", "..", "target", "deploy", "crash_game-keypair.json"),
  treasuryTargetSol: Number(process.env.TREASURY_TARGET_SOL ?? "50"),
  // How often the self-heal loop checks the chain is in the right state.
  selfHealIntervalMs: Number(process.env.SELF_HEAL_INTERVAL_MS ?? "30000"),
  minBetLamports: BigInt(process.env.MIN_BET_LAMPORTS ?? "10000000"),
  maxBetLamports: BigInt(process.env.MAX_BET_LAMPORTS ?? "100000000"),
  houseEdgeBps: Number(process.env.HOUSE_EDGE_BPS ?? "500"),
  port: Number(process.env.PORT ?? "3001"),
} as const;
