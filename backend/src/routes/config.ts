import { Router } from "express";
import { config } from "../config";
import {
  MAX_STEP,
  MULTIPLIERS,
  successProbabilityBps,
} from "../services/gameConfig";
import { PROGRAM_ID } from "../services/solana";

export const configRouter = Router();

configRouter.get("/", (_req, res) => {
  const ladder = MULTIPLIERS.map((m, idx) => ({
    step: idx,
    multiplierStored: m,
    multiplierDisplay: m / 100,
    successProbabilityBps:
      idx < MAX_STEP ? Number(successProbabilityBps(idx)) : null,
  }));

  res.json({
    programId: PROGRAM_ID.toBase58(),
    minBetLamports: config.minBetLamports.toString(),
    maxBetLamports: config.maxBetLamports.toString(),
    houseEdgeBps: config.houseEdgeBps,
    rtpBps: 9500,
    maxStep: MAX_STEP,
    ladder,
  });
});
