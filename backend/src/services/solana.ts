import * as fs from "fs";
import * as path from "path";
import {
  AnchorProvider,
  Program,
  Wallet,
  BN,
  Idl,
} from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";

import { config } from "../config";

// Pull the IDL straight from the Anchor build output. This way the backend
// stays in sync with the on-chain program at compile time. Path is
// configurable via IDL_PATH (set in Docker, default works for local dev).
export const idl = JSON.parse(fs.readFileSync(config.idlPath, "utf-8")) as Idl;

export const PROGRAM_ID = new PublicKey(config.programId);

export function loadKeypair(filePath: string): Keypair {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf-8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

export const connection = new Connection(config.solanaRpcUrl, {
  commitment: "confirmed",
  wsEndpoint: config.solanaWsUrl,
});

// Support both absolute paths (Docker: /app/backend/keys/...) and relative
// paths interpreted from the backend/ root (local dev: ./keys/...).
const backendKpPath = path.isAbsolute(config.backendAuthorityKeypairPath)
  ? config.backendAuthorityKeypairPath
  : path.resolve(__dirname, "..", "..", config.backendAuthorityKeypairPath);
export const backendAuthority = loadKeypair(backendKpPath);
const backendWallet = new Wallet(backendAuthority);

export const provider = new AnchorProvider(connection, backendWallet, {
  commitment: "confirmed",
});

export const program = new Program(idl, provider) as unknown as Program<Idl>;

export function gameConfigPda(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("game_config")],
    PROGRAM_ID,
  );
}

export function treasuryPda(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("treasury")],
    PROGRAM_ID,
  );
}

export function gamePda(player: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("game"), player.toBuffer()],
    PROGRAM_ID,
  );
}

/**
 * Builds an unsigned `create_game` transaction for the player to sign.
 * Returns the base64-encoded serialized transaction.
 */
export async function buildCreateGameTx(args: {
  player: PublicKey;
  betLamports: bigint;
  seedHash: Buffer;
  userSeed: bigint;
}): Promise<{ txBase64: string; gamePda: string }> {
  const [gameConfig] = gameConfigPda();
  const [treasury] = treasuryPda();
  const [game] = gamePda(args.player);

  const ix = await program.methods
    .createGame(
      new BN(args.betLamports.toString()),
      Array.from(args.seedHash),
      new BN(args.userSeed.toString()),
    )
    .accounts({
      player: args.player,
      gameConfig,
      treasury,
      game,
      systemProgram: SystemProgram.programId,
    })
    .instruction();

  const tx = new Transaction().add(ix);
  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.lastValidBlockHeight = lastValidBlockHeight;
  tx.feePayer = args.player;

  const serialized = tx
    .serialize({ requireAllSignatures: false, verifySignatures: false })
    .toString("base64");

  return { txBase64: serialized, gamePda: game.toBase58() };
}

/**
 * Calls `settle_game` on-chain with the backend authority signature.
 * Returns the transaction signature.
 */
export async function settleGame(args: {
  player: PublicKey;
  platformSeed: Buffer;
  climbsAttempted: number;
}): Promise<string> {
  const [gameConfig] = gameConfigPda();
  const [treasury] = treasuryPda();
  const [game] = gamePda(args.player);

  return program.methods
    .settleGame(Array.from(args.platformSeed), args.climbsAttempted)
    .accounts({
      backendAuthority: backendAuthority.publicKey,
      player: args.player,
      gameConfig,
      treasury,
      game,
    })
    .signers([backendAuthority])
    .rpc();
}

export async function isGamePdaActive(player: PublicKey): Promise<boolean> {
  const [game] = gamePda(player);
  const acc = await connection.getAccountInfo(game);
  return acc !== null;
}

/**
 * Fetches the on-chain Game PDA and returns its decoded fields, or null if
 * the account doesn't exist. Used by /api/game/confirm to verify the player's
 * create_game tx actually landed and matches what we promised.
 */
export async function fetchOnChainGame(player: PublicKey): Promise<{
  player: PublicKey;
  betLamports: bigint;
  seedHash: Buffer;
  userSeed: bigint;
} | null> {
  const [gp] = gamePda(player);
  const info = await connection.getAccountInfo(gp);
  if (!info) return null;
  const decoded: any = (program.account as any).game.coder.accounts.decode(
    "game",
    info.data,
  );
  return {
    player: decoded.player,
    betLamports: BigInt(decoded.betLamports.toString()),
    seedHash: Buffer.from(decoded.seedHash),
    userSeed: BigInt(decoded.userSeed.toString()),
  };
}
