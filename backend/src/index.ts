import express, { NextFunction, Request, Response } from "express";
import cors from "cors";

import { config } from "./config";
import { configRouter } from "./routes/config";
import { gameRouter } from "./routes/game";
import { GameError } from "./services/game";
import { ensureChainReady, startSelfHealLoop } from "./services/bootstrap";

const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => res.json({ ok: true }));

app.use("/api/config", configRouter);
app.use("/api/game", gameRouter);

// Centralized error handler — keeps GameError -> proper status codes.
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof GameError) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error(err);
  res.status(500).json({ error: err?.message ?? "internal server error" });
});

app.listen(config.port, async () => {
  console.log(`Crash game backend listening on http://localhost:${config.port}`);
  // Make sure the chain is in the right state at boot, then keep it that way.
  // This is what makes the system survive validator crashes/wipes: if the
  // program or GameConfig ever go missing, the backend re-establishes them.
  await ensureChainReady();
  startSelfHealLoop();
  console.log("Self-heal loop started — chain state will be auto-maintained.");
});
