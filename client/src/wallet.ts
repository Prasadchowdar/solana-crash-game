import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

const STORAGE_KEY = "crashgame.player.secret";

/**
 * Loads or generates a player keypair, persisted in localStorage so the same
 * player identity survives page reloads. This is intentionally simple — a real
 * production app would use a wallet adapter (Phantom, Backpack, etc).
 */
export function loadOrCreatePlayer(): Keypair {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored) {
    return Keypair.fromSecretKey(bs58.decode(stored));
  }
  const kp = Keypair.generate();
  localStorage.setItem(STORAGE_KEY, bs58.encode(kp.secretKey));
  return kp;
}

export function resetPlayer(): Keypair {
  localStorage.removeItem(STORAGE_KEY);
  return loadOrCreatePlayer();
}
