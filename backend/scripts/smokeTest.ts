/**
 * End-to-end smoke test — drives the backend like a real client would:
 *   1. Generates a player keypair, airdrops SOL
 *   2. POST /api/game/start, signs the returned tx, submits it
 *   3. POST /api/game/confirm
 *   4. Plays a few CLIMB actions then CASHOUT (or until bust)
 *   5. GET /api/game/history
 */
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  Transaction,
} from "@solana/web3.js";
import nacl from "tweetnacl";
import bs58 from "bs58";

import { config } from "../src/config";

function signAction(
  player: Keypair,
  gameId: string,
  action: "climb" | "cashout",
) {
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = `crash-game:action:${gameId}:${action}:${timestamp}`;
  const signature = bs58.encode(
    nacl.sign.detached(new TextEncoder().encode(payload), player.secretKey),
  );
  return { timestamp, signature };
}

const API = `http://localhost:${config.port}`;

async function http(method: string, path: string, body?: any) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok) {
    throw new Error(`${method} ${path} -> ${res.status}: ${text}`);
  }
  return json;
}

function randUserSeed(): string {
  // u64 fits in BigInt; generate a random one as a decimal string
  const arr = new Uint8Array(8);
  require("crypto").randomFillSync(arr);
  let v = 0n;
  for (const b of arr) v = (v << 8n) | BigInt(b);
  return v.toString();
}

async function main() {
  const connection = new Connection(config.solanaRpcUrl, "confirmed");
  const player = Keypair.generate();
  console.log(`Player: ${player.publicKey.toBase58()}`);

  // Airdrop 1 SOL to player
  const sig = await connection.requestAirdrop(player.publicKey, 1 * LAMPORTS_PER_SOL);
  await connection.confirmTransaction(sig, "confirmed");
  console.log("Airdropped 1 SOL");

  // Config
  const conf = await http("GET", "/api/config");
  console.log(`Ladder: ${conf.ladder.map((l: any) => l.multiplierDisplay + "x").join(" -> ")}`);

  // ROUND 1: backend commits to platform_seed first.
  const bet = 20_000_000; // 0.02 SOL
  const prepared = await http("POST", "/api/game/prepare", {
    playerWallet: player.publicKey.toBase58(),
    betLamports: bet,
  });
  console.log(`Prepared: id=${prepared.gameId}  seedHash=${prepared.seedHash.slice(0, 16)}... (locked BEFORE userSeed exists)`);

  // ROUND 2: now generate userSeed and start.
  const userSeed = randUserSeed();
  const start = await http("POST", "/api/game/start", {
    gameId: prepared.gameId,
    userSeed,
  });
  if (start.seedHash !== prepared.seedHash) {
    throw new Error(`Backend swapped seedHash! refusing to sign.`);
  }
  console.log(`Started: same seedHash returned in round 2 ✓`);

  // Sign and submit the returned tx (the seedHash is now genuinely committed
  // before the backend ever saw userSeed — no grinding possible).
  const tx = Transaction.from(Buffer.from(start.transaction, "base64"));
  tx.partialSign(player);
  const txSig = await connection.sendRawTransaction(tx.serialize());
  await connection.confirmTransaction(txSig, "confirmed");
  console.log(`Bet tx confirmed: ${txSig.slice(0, 16)}...`);

  // Confirm with the backend
  const confirm = await http("POST", "/api/game/confirm", {
    gameId: start.gameId,
    signature: txSig,
  });
  console.log(`Game status after confirm: ${confirm.status}`);

  // Play: climb until step 3 or bust, then cashout
  let last: any = { currentStep: 0, gameOver: false };
  let attempt = 1;
  while (!last.gameOver && last.currentStep < 3) {
    const targetStep = last.currentStep + 1;
    const targetMult = conf.ladder[targetStep].multiplierDisplay;
    const action = await http("POST", "/api/game/action", {
      gameId: start.gameId,
      action: "climb",
      ...signAction(player, start.gameId, "climb"),
    });
    if (action.success) {
      console.log(
        `  CLIMB ${attempt}: -> step=${action.currentStep} (${action.multiplier / 100}x) ✓`,
      );
    } else {
      console.log(
        `  CLIMB ${attempt}: tried to reach step ${targetStep} (${targetMult}x) — BUSTED ✗`,
      );
    }
    attempt++;
    last = action;
  }

  if (!last.gameOver) {
    const cash = await http("POST", "/api/game/action", {
      gameId: start.gameId,
      action: "cashout",
      ...signAction(player, start.gameId, "cashout"),
    });
    console.log(
      `  CASHOUT at step ${cash.currentStep} (${cash.multiplier / 100}x) — prize=${
        Number(cash.prizeLamports) / 1e9
      } SOL`,
    );
    console.log(`  Settle tx: ${cash.settleTxSig?.slice(0, 16)}...`);
    last = cash;
  } else {
    const note = last.status === "LOST" ? "lost bet" : "auto-cashed out";
    console.log(`  Game ended: ${last.status} (${note}), prize=${Number(last.prizeLamports) / 1e9} SOL`);
  }

  // Active should now be null
  const active = await http(
    "GET",
    `/api/game/active?playerWallet=${player.publicKey.toBase58()}`,
  );
  console.log(`Active after settle: ${active.game ? "still active!" : "none ✓"}`);

  // History should now contain this game
  const hist = await http(
    "GET",
    `/api/game/history?playerWallet=${player.publicKey.toBase58()}&pageSize=5`,
  );
  console.log(`History: ${hist.total} games, top game has ${hist.items[0]?.steps?.length ?? 0} steps`);

  // Final balance check
  const finalSol = await connection.getBalance(player.publicKey);
  console.log(`Player final balance: ${finalSol / LAMPORTS_PER_SOL} SOL`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
