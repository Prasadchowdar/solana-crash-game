import express, { NextFunction, Request, Response } from "express";
import cors from "cors";

import { config } from "./config";
import { configRouter } from "./routes/config";
import { gameRouter } from "./routes/game";
import { GameError } from "./services/game";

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

app.listen(config.port, () => {
  console.log(`Crash game backend listening on http://localhost:${config.port}`);
});
