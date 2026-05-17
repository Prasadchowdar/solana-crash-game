import { useEffect, useMemo, useState } from "react";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  Transaction,
} from "@solana/web3.js";
import nacl from "tweetnacl";
import bs58 from "bs58";

import { api, GameConfigResponse, GameRecord } from "./api";
import { loadOrCreatePlayer, resetPlayer } from "./wallet";

const SOLANA_RPC =
  import.meta.env.VITE_SOLANA_RPC ?? "http://localhost:8899";

function formatSol(lamports: string | number | bigint): string {
  return (Number(lamports) / LAMPORTS_PER_SOL).toFixed(4);
}

function shortAddr(addr: string, len = 4): string {
  return `${addr.slice(0, len)}…${addr.slice(-len)}`;
}

function randUserSeed(): string {
  const arr = new Uint8Array(8);
  crypto.getRandomValues(arr);
  let v = 0n;
  for (const b of arr) v = (v << 8n) | BigInt(b);
  return v.toString();
}

export function App() {
  const [player, setPlayer] = useState<Keypair>(() => loadOrCreatePlayer());
  const [connection] = useState(() => new Connection(SOLANA_RPC, "confirmed"));
  const [balance, setBalance] = useState<number>(0);
  const [config, setConfig] = useState<GameConfigResponse | null>(null);
  const [betSol, setBetSol] = useState<string>("0.02");
  const [activeGame, setActiveGame] = useState<GameRecord | null>(null);
  const [history, setHistory] = useState<GameRecord[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{
    won: boolean;
    multiplier: number;
    prizeSol: string;
    settleSig?: string;
    seedHash: string;
  } | null>(null);
  const [bustedStep, setBustedStep] = useState<number | null>(null);

  const refresh = async () => {
    const lamports = await connection.getBalance(player.publicKey);
    setBalance(lamports);
    const { game } = await api.active(player.publicKey.toBase58());
    setActiveGame(game);
    const hist = await api.history(player.publicKey.toBase58(), 10);
    setHistory(hist.items);
  };

  useEffect(() => {
    api.config().then(setConfig).catch((e) => setError(String(e)));
    refresh().catch((e) => setError(String(e)));
    const t = setInterval(() => {
      connection.getBalance(player.publicKey).then(setBalance).catch(() => {});
    }, 5000);
    return () => clearInterval(t);
  }, [player.publicKey.toBase58()]);

  const currentStep = activeGame?.stepsCompleted ?? 0;
  const maxStep = config?.maxStep ?? 6;

  const requestAirdrop = async () => {
    setBusy("Requesting airdrop…");
    setError(null);
    try {
      const sig = await connection.requestAirdrop(player.publicKey, 1 * LAMPORTS_PER_SOL);
      await connection.confirmTransaction(sig, "confirmed");
      await refresh();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  };

  const resetWallet = () => {
    setPlayer(resetPlayer());
    setActiveGame(null);
    setHistory([]);
    setLastResult(null);
    setBustedStep(null);
  };

  const startGame = async () => {
    setBusy("Sealing platform seed…");
    setError(null);
    setLastResult(null);
    setBustedStep(null);
    try {
      const betLamports = BigInt(Math.round(Number(betSol) * LAMPORTS_PER_SOL));

      // ROUND 1: backend commits to platform_seed BEFORE seeing our userSeed.
      const prepared = await api.prepare({
        playerWallet: player.publicKey.toBase58(),
        betLamports: betLamports.toString(),
      });

      // Only NOW do we generate userSeed — after the backend has locked in its seed.
      const userSeed = randUserSeed();
      setBusy("Building transaction…");

      // ROUND 2: send userSeed; backend builds the create_game tx.
      const start = await api.start({
        gameId: prepared.gameId,
        userSeed,
      });

      // Verify the backend embedded the SAME seedHash it committed to in round 1.
      // If a malicious backend swapped seeds after seeing our userSeed, this check
      // would fail and we'd refuse to sign.
      if (start.seedHash !== prepared.seedHash) {
        throw new Error(
          `Backend swapped seedHash between prepare and start! ` +
            `expected=${prepared.seedHash}, got=${start.seedHash}`,
        );
      }

      setBusy("Signing & submitting…");
      const tx = Transaction.from(Buffer.from(start.transaction, "base64"));
      tx.partialSign(player);
      const sig = await connection.sendRawTransaction(tx.serialize());
      await connection.confirmTransaction(sig, "confirmed");
      await api.confirm({ gameId: start.gameId, signature: sig });
      await refresh();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  };

  const signAction = (gameId: string, action: "climb" | "cashout") => {
    const timestamp = Math.floor(Date.now() / 1000);
    const payload = `crash-game:action:${gameId}:${action}:${timestamp}`;
    const signature = bs58.encode(
      nacl.sign.detached(new TextEncoder().encode(payload), player.secretKey),
    );
    return { timestamp, signature };
  };

  const climb = async () => {
    if (!activeGame) return;
    setBusy("Climbing…");
    setError(null);
    try {
      const sig = signAction(activeGame.id, "climb");
      const result = await api.action({ gameId: activeGame.id, action: "climb", ...sig });
      if (result.gameOver) {
        if (result.status === "WON") {
          setLastResult({
            won: true,
            multiplier: result.multiplier,
            prizeSol: formatSol(result.prizeLamports ?? "0"),
            settleSig: result.settleTxSig,
            seedHash: activeGame.seedHash,
          });
        } else {
          setBustedStep(activeGame.stepsCompleted + 1);
          setLastResult({
            won: false,
            multiplier: result.multiplier,
            prizeSol: "0",
            settleSig: result.settleTxSig,
            seedHash: activeGame.seedHash,
          });
        }
      }
      await refresh();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  };

  const cashout = async () => {
    if (!activeGame) return;
    setBusy("Cashing out…");
    setError(null);
    try {
      const sig = signAction(activeGame.id, "cashout");
      const result = await api.action({ gameId: activeGame.id, action: "cashout", ...sig });
      setLastResult({
        won: true,
        multiplier: result.multiplier,
        prizeSol: formatSol(result.prizeLamports ?? "0"),
        settleSig: result.settleTxSig,
        seedHash: activeGame.seedHash,
      });
      await refresh();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  };

  const ladderRungs = useMemo(() => {
    if (!config) return [];
    return config.ladder.map((entry) => ({
      ...entry,
      isCurrent: !!activeGame && entry.step === currentStep,
      isPassed: !!activeGame && entry.step < currentStep,
      isBust: bustedStep === entry.step,
    }));
  }, [config, activeGame, currentStep, bustedStep]);

  return (
    <div className="container">
      {/* Header */}
      <div className="panel">
        <div className="row">
          <h1>🎰 Crash Game</h1>
          <span className="spacer" />
          <span className="muted small">on Solana localnet</span>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <span className="muted small">Wallet:</span>
          <span className="mono small">{player.publicKey.toBase58()}</span>
          <span className="spacer" />
          <span className="mono">{formatSol(balance)} SOL</span>
          <button onClick={requestAirdrop} disabled={!!busy}>
            ⬇ Airdrop 1 SOL
          </button>
          <button onClick={resetWallet} disabled={!!busy}>
            ↻ New wallet
          </button>
        </div>
      </div>

      {/* Errors */}
      {error && (
        <div className="banner error">
          <strong>Error:</strong> {error}
        </div>
      )}

      {/* Game panel */}
      <div className="panel">
        <h2>Game</h2>

        {/* Last result banner */}
        {lastResult &&
          (lastResult.won ? (
            <div className="banner win">
              🎉 <strong>You won {lastResult.prizeSol} SOL</strong> at{" "}
              {lastResult.multiplier / 100}x
              {lastResult.settleSig && (
                <span className="small mono" style={{ marginLeft: 12 }}>
                  settle: {shortAddr(lastResult.settleSig, 6)}
                </span>
              )}
            </div>
          ) : (
            <div className="banner loss">
              💥 <strong>Busted</strong> trying to reach{" "}
              {bustedStep !== null && config
                ? `${config.ladder[bustedStep].multiplierDisplay}x`
                : "next step"}
              . Lost {betSol} SOL.
              {lastResult.settleSig && (
                <span className="small mono" style={{ marginLeft: 12 }}>
                  settle: {shortAddr(lastResult.settleSig, 6)}
                </span>
              )}
            </div>
          ))}

        {/* Ladder */}
        <div className="ladder">
          {ladderRungs.map((r) => (
            <div
              key={r.step}
              className={
                "rung" +
                (r.isCurrent ? " current" : "") +
                (r.isPassed ? " passed" : "") +
                (r.isBust ? " bust" : "")
              }
            >
              <div className="rung-step">step {r.step}</div>
              <div className="rung-mult">{r.multiplierDisplay}x</div>
              <div className="rung-prob">
                {r.successProbabilityBps !== null
                  ? `${(r.successProbabilityBps / 100).toFixed(1)}% to climb`
                  : "max"}
              </div>
            </div>
          ))}
        </div>

        {/* Controls */}
        <div className="row" style={{ marginTop: 16 }}>
          {activeGame ? (
            <>
              <span className="muted">
                Bet: <strong>{formatSol(activeGame.betLamports)} SOL</strong>
              </span>
              <span className="muted">
                Current: <strong>{config?.ladder[currentStep].multiplierDisplay}x</strong>
              </span>
              <span className="muted">
                Cash-out value:{" "}
                <strong>
                  {config
                    ? formatSol(
                        (BigInt(activeGame.betLamports) *
                          BigInt(config.ladder[currentStep].multiplierStored)) /
                          100n,
                      )
                    : "—"}{" "}
                  SOL
                </strong>
              </span>
              <span className="spacer" />
              <button
                className="primary"
                onClick={climb}
                disabled={!!busy || currentStep >= maxStep}
              >
                {busy === "Climbing…" ? <span className="spinner" /> : null} ↑ Climb
              </button>
              <button className="success" onClick={cashout} disabled={!!busy}>
                💰 Cash out
              </button>
            </>
          ) : (
            <>
              <span className="muted small">Bet (SOL):</span>
              <input
                type="number"
                step="0.01"
                min={config ? Number(config.minBetLamports) / LAMPORTS_PER_SOL : 0.01}
                max={config ? Number(config.maxBetLamports) / LAMPORTS_PER_SOL : 0.1}
                value={betSol}
                onChange={(e) => setBetSol(e.target.value)}
                disabled={!!busy}
              />
              <span className="muted small">
                ({config && `${formatSol(config.minBetLamports)} – ${formatSol(config.maxBetLamports)}`})
              </span>
              <span className="spacer" />
              <button
                className="primary"
                onClick={startGame}
                disabled={!!busy || balance < Number(betSol) * LAMPORTS_PER_SOL}
              >
                {busy === "Starting game…" ? <span className="spinner" /> : null} ▶ Start
              </button>
            </>
          )}
        </div>

        {activeGame && (
          <div className="row small muted" style={{ marginTop: 12 }}>
            <span>Seed hash (committed on-chain):</span>
            <span className="mono">{activeGame.seedHash.slice(0, 32)}…</span>
          </div>
        )}
      </div>

      {/* History */}
      <div className="panel">
        <h2>History (last 10)</h2>
        {history.length === 0 && <div className="muted small">No games yet.</div>}
        {history.map((g) => {
          const climbs = g.steps.filter((s) => s.action === "CLIMB");
          const cashedOut = g.steps.some((s) => s.action === "CASH_OUT");
          return (
            <div key={g.id} className="history-item">
              <span className={`tag ${g.status === "WON" ? "won" : "lost"}`}>
                {g.status}
              </span>
              <span className="mono small">{formatSol(g.betLamports)} SOL</span>
              <span className="mono small">
                {g.prizeLamports ? `+${formatSol(g.prizeLamports)} SOL` : "—"}
              </span>
              <div className="steps-bar">
                {climbs.map((s) => (
                  <div
                    key={s.id}
                    className={`step-dot ${s.success ? "success" : "fail"}`}
                    title={`step ${s.currentStep}→${s.currentStep + 1}: ${s.success ? "✓" : "✗"}`}
                  />
                ))}
                {cashedOut && <div className="step-dot cashout" title="cashed out" />}
              </div>
              <span className="mono small muted" title={g.id}>
                {shortAddr(g.id, 4)}
              </span>
            </div>
          );
        })}
        {history.length > 0 && (
          <div className="muted small" style={{ marginTop: 12 }}>
            💡 Verify any game from the terminal: <span className="mono">cd backend && npm run verify -- &lt;gameId&gt;</span>
          </div>
        )}
      </div>
    </div>
  );
}
