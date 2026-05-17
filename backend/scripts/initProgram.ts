/**
 * One-time bootstrap:
 *   1. Generate a backend authority keypair (if missing)
 *   2. Initialize GameConfig + Treasury on-chain (if missing)
 *   3. Fund the treasury with enough SOL to cover many max-payouts
 *
 * Idempotent — safe to re-run.
 */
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
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
} from "@solana/web3.js";

import { config } from "../src/config";

const MULTIPLIERS = [100, 130, 180, 280, 500, 1000, 2000];
// Target balance for the treasury — sized to cover many max-bet payouts in
// a row (each max bet's max payout = 0.1 SOL × 20x = 2 SOL).
const TREASURY_FUND_SOL = 50;

function loadKeypair(filePath: string): Keypair {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf-8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

function ensureBackendKeypair(filePath: string): Keypair {
  if (fs.existsSync(filePath)) {
    return loadKeypair(filePath);
  }
  const kp = Keypair.generate();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(Array.from(kp.secretKey)));
  console.log(`Generated backend authority keypair at ${filePath}`);
  console.log(`Pubkey: ${kp.publicKey.toBase58()}`);
  return kp;
}

async function ensureFunded(
  connection: Connection,
  pubkey: PublicKey,
  minSol: number,
) {
  const lamports = await connection.getBalance(pubkey);
  if (lamports < minSol * LAMPORTS_PER_SOL) {
    console.log(`Airdropping ${minSol} SOL to ${pubkey.toBase58()}...`);
    const sig = await connection.requestAirdrop(pubkey, minSol * LAMPORTS_PER_SOL);
    await connection.confirmTransaction(sig, "confirmed");
  }
}

async function main() {
  const idl = JSON.parse(fs.readFileSync(config.idlPath, "utf-8")) as Idl;

  const connection = new Connection(config.solanaRpcUrl, "confirmed");
  const admin = loadKeypair(config.adminKeypairPath);
  const adminWallet = new Wallet(admin);
  const provider = new AnchorProvider(connection, adminWallet, {
    commitment: "confirmed",
  });

  const program = new Program(idl, provider) as unknown as Program<Idl>;
  const programId = new PublicKey(config.programId);

  // 1. Backend authority keypair (supports absolute Docker paths or relative
  //    dev paths interpreted from the backend/ root)
  const backendKpPath = path.isAbsolute(config.backendAuthorityKeypairPath)
    ? config.backendAuthorityKeypairPath
    : path.resolve(__dirname, "..", config.backendAuthorityKeypairPath);
  const backendKp = ensureBackendKeypair(backendKpPath);

  // Make sure admin has enough SOL for init + funding.
  await ensureFunded(connection, admin.publicKey, 10);
  // Backend authority needs SOL to pay tx fees for settle_game calls.
  await ensureFunded(connection, backendKp.publicKey, 5);

  // 2. Initialize GameConfig + Treasury
  const [gameConfigPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("game_config")],
    programId,
  );
  const [treasuryPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("treasury")],
    programId,
  );

  const existing = await connection.getAccountInfo(gameConfigPda);
  if (existing) {
    console.log("GameConfig already initialized — skipping init.");
    const cfg: any = await (program.account as any).gameConfig.fetch(
      gameConfigPda,
    );
    if (cfg.backendAuthority.toBase58() !== backendKp.publicKey.toBase58()) {
      console.warn(
        `WARNING: on-chain backend_authority (${cfg.backendAuthority.toBase58()}) does ` +
          `NOT match local keypair (${backendKp.publicKey.toBase58()}). ` +
          `Reset the validator (scripts/reset-validator.sh) to re-init.`,
      );
    }
  } else {
    console.log("Initializing GameConfig + Treasury...");
    const sig = await (program.methods as any)
      .initialize(
        backendKp.publicKey,
        MULTIPLIERS,
        config.houseEdgeBps,
        new BN(config.minBetLamports.toString()),
        new BN(config.maxBetLamports.toString()),
      )
      .accounts({
        authority: admin.publicKey,
        gameConfig: gameConfigPda,
        treasury: treasuryPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    console.log(`Initialized. Sig: ${sig}`);
  }

  // 3. Top up treasury to the target. Only sends the DIFFERENCE (not the full
  //    target) so re-running this script doesn't waste lamports.
  const treasuryBalance = await connection.getBalance(treasuryPda);
  const targetLamports = TREASURY_FUND_SOL * LAMPORTS_PER_SOL;
  if (treasuryBalance < targetLamports) {
    const toFund = targetLamports - treasuryBalance;
    console.log(
      `Treasury at ${treasuryBalance / LAMPORTS_PER_SOL} SOL — topping up by ${
        toFund / LAMPORTS_PER_SOL
      } SOL (target ${TREASURY_FUND_SOL} SOL)...`,
    );
    // Admin needs enough SOL for the top-up plus fees.
    await ensureFunded(connection, admin.publicKey, TREASURY_FUND_SOL + 5);
    const sig = await (program.methods as any)
      .fundTreasury(new BN(toFund))
      .accounts({
        funder: admin.publicKey,
        treasury: treasuryPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    console.log(`Funded. Sig: ${sig}`);
  } else {
    console.log(
      `Treasury already has ${treasuryBalance / LAMPORTS_PER_SOL} SOL — at or above target.`,
    );
  }

  console.log("\nBootstrap complete.");
  console.log(`  Program ID:        ${programId.toBase58()}`);
  console.log(`  GameConfig PDA:    ${gameConfigPda.toBase58()}`);
  console.log(`  Treasury PDA:      ${treasuryPda.toBase58()}`);
  console.log(`  Backend Authority: ${backendKp.publicKey.toBase58()}`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
