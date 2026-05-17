const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:3001";

async function http<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: text };
  }
  if (!res.ok) {
    throw new Error(json?.error ?? `HTTP ${res.status}`);
  }
  return json as T;
}

export interface LadderEntry {
  step: number;
  multiplierStored: number;
  multiplierDisplay: number;
  successProbabilityBps: number | null;
}

export interface GameConfigResponse {
  programId: string;
  minBetLamports: string;
  maxBetLamports: string;
  houseEdgeBps: number;
  rtpBps: number;
  maxStep: number;
  ladder: LadderEntry[];
}

export interface PrepareGameResponse {
  gameId: string;
  seedHash: string;
}

export interface StartGameResponse {
  gameId: string;
  transaction: string;
  seedHash: string;
  gamePda: string;
}

export interface ActionResponse {
  success: boolean;
  currentStep: number;
  multiplier: number;
  gameOver: boolean;
  status: "CREATED" | "ACTIVE" | "WON" | "LOST";
  prizeLamports?: string;
  settleTxSig?: string;
}

export interface GameStep {
  id: string;
  currentStep: number;
  fromMultiplier: number;
  toMultiplier: number;
  successProbabilityBps: number;
  success: boolean;
  action: "CLIMB" | "CASH_OUT";
}

export interface GameRecord {
  id: string;
  playerWallet: string;
  betLamports: string;
  seedHash: string;
  platformSeed?: string;
  userSeed: string;
  stepsCompleted: number;
  status: "CREATED" | "ACTIVE" | "WON" | "LOST";
  prizeLamports: string | null;
  createTxSig: string | null;
  settleTxSig: string | null;
  createdAt: string;
  steps: GameStep[];
}

export const api = {
  config: () => http<GameConfigResponse>("GET", "/api/config"),
  prepare: (body: { playerWallet: string; betLamports: string }) =>
    http<PrepareGameResponse>("POST", "/api/game/prepare", body),
  start: (body: { gameId: string; userSeed: string }) =>
    http<StartGameResponse>("POST", "/api/game/start", body),
  confirm: (body: { gameId: string; signature: string }) =>
    http<{ status: string }>("POST", "/api/game/confirm", body),
  action: (body: {
    gameId: string;
    action: "climb" | "cashout";
    timestamp: number;
    signature: string;
  }) => http<ActionResponse>("POST", "/api/game/action", body),
  active: (playerWallet: string) =>
    http<{ game: GameRecord | null }>(
      "GET",
      `/api/game/active?playerWallet=${playerWallet}`,
    ),
  history: (playerWallet: string, pageSize = 10) =>
    http<{ items: GameRecord[]; total: number }>(
      "GET",
      `/api/game/history?playerWallet=${playerWallet}&pageSize=${pageSize}`,
    ),
};
