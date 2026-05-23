# Crash Game — Provably Fair on Solana

A step-based multiplier crash game built on Solana. Players bet SOL, climb a 6-step ladder (1x → 1.3x → 1.8x → 2.8x → 5x → 10x → 20x), and cash out at any step. Every outcome is **committed before the game starts** (via SHA-256 commit-reveal) so the player can verify the platform did not cheat.

![Crash Game gameplay — minimal React client showing the ladder, wallet balance, and game history with wins/losses](docs/gameplay.png)

*Minimal React client: bet, climb the ladder, cash out. The history panel shows real on-chain outcomes — including a 20x jackpot (+2.0 SOL). Every game is independently verifiable via `npm run verify`.*

```
                     ┌─────────────────────────────────────┐
                     │   React client  (port 5173)         │
                     │   - generates player keypair        │
                     │   - signs txs locally               │
                     └────────────┬────────────────────────┘
                                  │ HTTP
                     ┌────────────▼────────────────────────┐
                     │   Express API   (port 3001)         │
                     │   - 6 endpoints                     │
                     │   - Prisma + Postgres state         │
                     │   - signs settle_game as backend    │
                     │     authority                       │
                     └────┬────────────────────┬───────────┘
                          │                    │
              ┌───────────▼──────────┐  ┌──────▼──────────────┐
              │  PostgreSQL (5432)   │  │  Solana validator   │
              │  games, game_steps   │  │  (8899)             │
              │                      │  │  crash_game program │
              └──────────────────────┘  └─────────────────────┘
```

---

## What's in this repo

| Path | What it is |
|---|---|
| `programs/crash-game/src/` | The Anchor smart contract (Rust). `rng.rs`, `state.rs`, `instructions/*.rs` |
| `tests/crash-game.ts` | Anchor integration test suite (13 tests covering all critical paths) |
| `tests/rng-vectors.json` | 135 deterministic RNG test vectors — proves Rust and TypeScript produce byte-identical outputs |
| `backend/` | Express + TypeScript API. State machine, Prisma schema, Solana tx builder |
| `backend/scripts/initProgram.ts` | One-time bootstrap: generates keypairs, initializes config, funds treasury |
| `backend/scripts/smokeTest.ts` | Drives the API end-to-end as a real player would |
| `backend/scripts/verifyGame.ts` | The **provably fair verifier** — re-derives every outcome from the revealed seed |
| `client/` | Minimal React UI (Vite) — generated player keypair stored in localStorage |
| `Dockerfile`, `docker-compose.yml` | One-command spin-up of postgres + validator + backend |
| `scripts/reset-validator.sh` | Wipes local validator and redeploys the program |

---

## Quick start (local dev)

### Prereqs

Install once on your machine:

| Tool | Install | Why |
|---|---|---|
| **Rust** (rustup) | `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \| sh` | Compile the Anchor program |
| **Node.js 20** (nvm) | `nvm install 20 && nvm alias default 20` | Backend + client + tests |
| **Solana CLI** | `sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"` | Local validator + deploy |
| **Anchor** | `cargo install --git https://github.com/coral-xyz/anchor avm && avm install latest && avm use latest` | Build/deploy the smart contract |
| **Docker** | https://www.docker.com/products/docker-desktop/ | PostgreSQL (or full stack) |
| **Yarn** | `npm install -g yarn` | Required by Anchor for test runner |

### Setup (manual, 6 steps)

```bash
# 1. Clone and enter
git clone https://github.com/Prasadchowdar/solana-crash-game && cd solana-crash-game

# 2. Copy env template (no edits needed for local dev)
cp .env.example .env

# 3. Install all deps
yarn install                              # root (Anchor tests)
(cd backend && npm install)               # backend
(cd client && npm install)                # React client

# 4. Start Postgres
docker run -d --name crashgame-postgres \
  -e POSTGRES_DB=crashgame -e POSTGRES_USER=crashgame -e POSTGRES_PASSWORD=crashgame \
  -p 5432:5432 postgres:16

# 5. Start the validator + build/deploy the program
./scripts/reset-validator.sh              # wipes + restarts + deploys

# 6. Bootstrap on-chain config + fund treasury (idempotent)
(cd backend && \
  DATABASE_URL='postgresql://crashgame:crashgame@127.0.0.1:5432/crashgame' \
  npx prisma migrate deploy && \
  npm run init:program)
```

Then run the two dev servers in separate terminals:

```bash
# Terminal A
cd backend && npm run dev          # http://localhost:3001

# Terminal B
cd client && npm run dev           # http://localhost:5173
```

Open **http://localhost:5173**, click "⬇ Airdrop 1 SOL", and play.

### Setup (Docker only — for reviewers, ZERO toolchain needed)

You do **not** need Rust, Anchor, Solana, or Node installed — **only Docker**. The
compiled program (`target/deploy/crash_game.so`) and IDL are committed to the
repo, so nothing has to be built locally.

```bash
# 1. Clone
git clone https://github.com/Prasadchowdar/solana-crash-game && cd solana-crash-game

# 2. Copy env (no edits needed)
cp .env.example .env

# 3. Start everything: Postgres + Solana validator + backend.
#    The backend auto-deploys the program, initializes config, funds the
#    treasury, and self-heals if the validator ever restarts.
docker compose up -d

# 4. Play a full game end-to-end (runs INSIDE the backend container)
docker exec crashgame-backend node dist/scripts/smokeTest.js

# 5. Prove it was provably fair (use a gameId from step 4's output)
docker exec crashgame-backend node dist/scripts/verifyGame.js <gameId>
```

Steps 4–5 prove the entire system — contract, RNG, settlement, provably-fair
verification — without anything installed except Docker.

**Optional — the browser UI.** The React client is intentionally not in Docker
(the spec says the client is minimal and not evaluated). To see it, you need
Node installed:

```bash
cd client && npm install && npm run dev    # http://localhost:5173
```

> **Apple Silicon (M1/M2/M3) note:** the Solana validator is an x86-64 binary
> running under Rosetta emulation in Docker. Give Docker Desktop **6–8 GB RAM**
> (Settings → Resources) so the validator isn't killed during startup. On Linux
> x86 hosts it runs natively and this isn't a concern. Either way, the backend
> self-heal redeploys the program automatically if the validator restarts.

---

## How it works — the provably fair flow

The whole game is a single commit-reveal scheme with an extra round to prevent backend grinding.

```
1. PLAYER → POST /api/game/prepare { wallet, bet }
   Backend:
     a. Generates platform_seed (32 random bytes)
     b. Computes seedHash = SHA-256(platform_seed)
     c. Stores game in DB with status=PREPARED — platform_seed kept secret
     d. Returns { gameId, seedHash }

2. PLAYER → POST /api/game/start { gameId, userSeed }
   (userSeed generated client-side AFTER seeing seedHash — backend can't grind on it)
   Backend:
     a. Looks up the prepared game
     b. Builds unsigned create_game tx with stored seedHash + userSeed
     c. Returns { transaction (base64), seedHash } — client verifies seedHash matches step 1

3. PLAYER signs tx with their wallet, submits to Solana directly.

4. PLAYER → POST /api/game/confirm { gameId, signature }
   Backend:
     a. Verifies the tx signature is confirmed on-chain
     b. Fetches the on-chain Game PDA and byte-compares EVERY field
        (player, bet_lamports, seed_hash, user_seed) against what we
        committed to in the DB
     c. Mismatch on ANY field → game flipped to FAILED, request rejected
     d. All match → status=ACTIVE

5. PLAYER → POST /api/game/action { gameId, action: "climb",
                                      timestamp, signature }
   The player wallet must sign this payload (ed25519):
     "crash-game:action:<gameId>:<action>:<timestamp>"
   Backend:
     a. Verifies the signature against game.playerWallet
     b. Rejects if timestamp is older than 120 seconds (replay protection)
     c. Computes RNG with (platform_seed, userSeed, step_number) → success/fail
     d. Logs step + advances state in a single prisma.$transaction (atomic)
     e. If fail OR jackpot OR cashout → calls settle_game on-chain (reveals platform_seed)
     f. The smart contract verifies SHA-256(platform_seed) == stored seedHash, then replays
        every climb to confirm the claimed sequence is what the RNG actually produces.
        Pays out the prize if the player won.

6. ANYONE → npm run verify -- <gameId>
   Independently re-derives every step from the revealed seed and confirms it matches.
```

### The RNG

Implemented identically in `programs/crash-game/src/rng.rs` (Rust) and `backend/src/services/rng.ts` (TypeScript). Parity verified across **135 deterministic test vectors** (`tests/rng-vectors.json`).

```
input  = "CRASH_RNG"        (9 bytes ASCII)
       || platform_seed      (32 bytes)
       || user_seed_LE       (8 bytes, u64 little-endian)
       || step_number        (1 byte)
                             // = 50 bytes total

hash      = SHA-256(input)
random    = u64_LE(hash[0..8])
threshold = floor(2^64 × success_probability_bps / 10000)
success   = random < threshold
```

### Probabilities

| Step | Stored mult | Display | Success chance |
|---:|---:|---:|---:|
| 0 → 1 | 100 → 130 | 1.0x → 1.3x | 73.07% |
| 1 → 2 | 130 → 180 | 1.3x → 1.8x | 68.61% |
| 2 → 3 | 180 → 280 | 1.8x → 2.8x | 61.07% |
| 3 → 4 | 280 → 500 | 2.8x → 5.0x | 53.20% |
| 4 → 5 | 500 → 1000 | 5.0x → 10x | 47.50% |
| 5 → 6 | 1000 → 2000 | 10x → 20x | 47.50% |

Formula: `success_probability_bps = 9500 × multiplier[current] / multiplier[next]` (5% house edge).

---

## Smart contract layout

| PDA | Seeds | Purpose |
|---|---|---|
| `GameConfig` | `["game_config"]` | Authority, backend_authority, multipliers, bet limits |
| `Treasury` | `["treasury"]` | Holds all player bets (program-owned) |
| `Game` | `["game", player_pubkey]` | One per active game — auto-closes on settle |

### Instructions

- **`initialize`** — admin only. Creates `GameConfig` + `Treasury`. Validates multipliers (strictly increasing, starts at 100), bet limits, house edge.
- **`create_game`** — player signs. Validates bet is in range and treasury can cover the max payout (`bet × 20x`). Transfers bet to Treasury, opens `Game` PDA with `seedHash` + `userSeed`. The `init` constraint enforces **one active game per player**.
- **`settle_game`** — backend authority signs.
  1. Verifies `SHA-256(platform_seed) == stored seedHash` (commit-reveal check)
  2. Replays each climb using the RNG. If any climb fails, it MUST be the last — otherwise reject with `RngMismatch`.
  3. If all climbs succeed → pays `bet × multiplier[final_step] / 100` from Treasury to player.
  4. Closes the `Game` PDA (`close = player`), refunding rent and freeing the slot for a new game.
- **`fund_treasury`** — anyone signs. Deposits SOL into the Treasury.

### What's hardcoded vs. dynamic

| Hardcoded (locked in Rust) | Dynamic (stored in GameConfig at init) |
|---|---|
| Ladder length (7 steps) | Multiplier values |
| RTP formula (95%, baked into probability calc) | Min / max bet |
| RNG algorithm | House edge bps |
| PDA seed strings | Backend authority pubkey |
| Validation rules (must start at 100, strictly increasing) | Admin authority pubkey |

The contract structure can't be changed without a redeploy, but values like multipliers and bet limits are tunable per environment.

---

## Security model

### What's guaranteed

1. **Backend cannot change the seed mid-game.** Once `seedHash` is on-chain (in the `Game` PDA), the smart contract requires the revealed seed at settle time to hash to that exact value. Any mismatch → contract reverts with `InvalidSeedReveal`, no funds move.

2. **Backend cannot fake a winning sequence.** `settle_game` replays every claimed climb through the RNG itself. If the backend submits `climbs_attempted=5` but the RNG says climb 3 failed, the contract rejects with `RngMismatch`.

3. **Only the configured backend authority can settle.** Enforced by Anchor's `has_one = backend_authority` constraint.

4. **Player can only have one active game at a time.** Enforced by the `Game` PDA's `init` constraint on the `["game", player_pubkey]` seed.

5. **Treasury cannot pay more than it can cover.** `create_game` rejects any bet whose max possible payout (`bet × 20`) exceeds the free Treasury balance.

6. **`house_edge_bps` on `GameConfig` must agree with the RTP the contract uses.** `initialize` reverts with `InvalidHouseEdge` unless `house_edge_bps + 9500 == 10000`. Prevents an admin from misrepresenting house edge in the on-chain config.

### Backend API — auth & validation

The HTTP API has its own defensive checks layered on top of the on-chain guarantees:

- **`/api/game/confirm` cross-checks chain state.** It doesn't just trust the tx signature the player submitted — it fetches the on-chain `Game` PDA and compares **every field** (`player`, `bet_lamports`, `seed_hash`, `user_seed`) against what we promised in `/prepare`+`/start`. A mismatch on any field flips the game to `FAILED` and returns 4xx. Blocks the attack: "submit any random confirmed signature to claim the game is active."

- **`/api/game/action` requires a per-action ed25519 signature** from the player wallet. The payload is `crash-game:action:<gameId>:<action>:<timestamp>`. Without this, anyone who learned a `gameId` (via logs, response leaks, etc.) could play someone else's game.

- **Timestamp freshness.** Action signatures older than 120 seconds are rejected. Limits the replay window.

- **All POST bodies are zod-validated.** Malformed inputs return 400 with a structured error, never reach the game logic.

- **`/api/game/prepare` is per-IP rate limited** (20/min). Stops trivial database abuse via mass game creation.

- **`/api/game/active` never returns `platformSeed`.** Hidden until the game settles. Otherwise the player could simulate every future climb.

### Game state machine

| Status | Meaning |
|---|---|
| `PREPARED` | Backend has committed `seedHash`, awaiting player's `userSeed` |
| `CREATED` | Both seeds locked, unsigned tx returned, awaiting player to sign + submit |
| `ACTIVE` | On-chain `create_game` confirmed + fully validated against DB; player can climb/cashout |
| `WON` | Cashed out (or jackpot) and settled on-chain |
| `LOST` | Busted on a climb and settled on-chain |
| `FAILED` | The player's `create_game` tx errored on-chain or its data didn't match the DB. **Distinct from `LOST`** — no bet was placed. |

### Pre-commit grinding defense (the two-round flow)

Naive commit-reveal has a subtle weakness: whichever party commits **second** can grind. If the backend learns `userSeed` first, it can try many candidate `platform_seed` values and pick one that produces a bust for the player.

This implementation defends against that with a **two-round protocol**:

- `/api/game/prepare` — backend commits to `platform_seed` (via its hash) **without knowing `userSeed`**.
- `/api/game/start` — player submits `userSeed` after seeing the committed `seedHash`. Client verifies the `seedHash` returned in this round matches the one from prepare; if not, refuses to sign.

Neither party can grind because each commits before seeing the other's input.

### What's NOT defended against

- **A backend that drops the player's request and pretends the game never happened.** Mitigated by storing every `/prepare` and `/start` in the database with timestamps — provable that the player tried to play.
- **A backend that selects a favorable `platform_seed` *between sessions* (i.e., not within one game).** Not a real attack because the user seed is fresh each game.
- **Real validator-level randomness manipulation** (e.g., Solana slot-hash manipulation). Out of scope; would require Switchboard / Chainlink VRF for production.

---

## Verifying any game yourself

After any settled game:

```bash
cd backend && npm run verify -- <gameId>
```

This script:

1. **SEAL check** — Re-computes `SHA-256(platform_seed)` and confirms it equals the `seedHash` stored on-chain at game start.
2. **RNG replay** — For every climb recorded in the database, independently re-runs the RNG with `(platform_seed, userSeed, step)` and confirms it matches the logged success/fail.
3. **On-chain reveal** — Fetches the `settle_game` transaction from Solana and confirms the `platform_seed` parameter inside the tx data matches the one in the database.

If any check fails, the verifier exits non-zero with a clear `MISMATCH` message.

---

## Running the test suites

### RNG parity (Rust)

```bash
cargo test -p crash-game --lib rng
```

3 tests — parity against 135 vectors, threshold spec, determinism.

### TypeScript tests (RNG parity + API security)

```bash
cd backend && npm test
```

Runs **7 tests** via vitest:
- 3 RNG parity tests (same 135 vectors verified from the TypeScript side — identical outputs prove the on-chain `settle_game` will accept whatever the backend computed off-chain)
- 4 API security tests:
  - `/api/game/confirm` rejects an unrelated signature (C1)
  - `/api/game/action` requires valid signature — no sig, garbage sig, AND wrong-signer all rejected (C2)
  - Stale timestamp signature is rejected (replay protection)

The security tests need the backend running locally on `:3001`. Set `TEST_LIVE_API=0` to skip them and only run RNG parity offline.

### Smart contract integration

```bash
# Validator must be running. ./scripts/reset-validator.sh if not.
ANCHOR_PROVIDER_URL=http://127.0.0.1:8899 \
ANCHOR_WALLET=$HOME/.config/solana/id.json \
yarn run ts-mocha -p ./tsconfig.json -t 1000000 tests/crash-game.ts
```

13 tests covering: init, fund, bet validation, create_game, settle (WIN), settle (LOSS), settle (JACKPOT), wrong-seed reveal rejected, RNG-mismatch rejected, unauthorized settler rejected, double-create blocked, fresh-game-after-settle works.

### End-to-end smoke

```bash
cd backend && npx ts-node --transpile-only scripts/smokeTest.ts
```

Generates a fresh player, plays a full game through the HTTP API, verifies history.

Batch version (5 games):

```bash
cd backend && npx ts-node --transpile-only scripts/smokeBatch.ts 5
```

---

## API reference

All endpoints return JSON. `BigInt` values are returned as decimal strings.

| Method | Path | Body / Query | Returns |
|---|---|---|---|
| GET | `/api/config` | — | Ladder, bet limits, house edge, program ID |
| POST | `/api/game/prepare` | `{ playerWallet, betLamports }` (rate-limited 20/min/IP) | `{ gameId, seedHash }` |
| POST | `/api/game/start` | `{ gameId, userSeed }` | `{ gameId, transaction (base64), seedHash, gamePda }` |
| POST | `/api/game/confirm` | `{ gameId, signature }` | `{ status: "ACTIVE" }` — also validates on-chain Game PDA matches DB |
| POST | `/api/game/action` | `{ gameId, action: "climb"\|"cashout", timestamp, signature }` ¹ | `{ success, currentStep, multiplier, gameOver, status, prizeLamports?, settleTxSig? }` |
| GET | `/api/game/active?playerWallet=...` | — | `{ game: <record or null> }` (platformSeed never leaked) |
| GET | `/api/game/history?playerWallet=...&page=1&pageSize=10` | — | `{ items: GameRecord[], total, page, pageSize }` (includes platformSeed for settled games) |

¹ For `/api/game/action`, `signature` is base58 ed25519 over `crash-game:action:<gameId>:<action>:<timestamp>`, signed by the player's wallet private key. `timestamp` is a unix-seconds value within ±120 seconds of server time. Example (TypeScript):

```typescript
import nacl from "tweetnacl";
import bs58 from "bs58";

const timestamp = Math.floor(Date.now() / 1000);
const payload = `crash-game:action:${gameId}:${action}:${timestamp}`;
const signature = bs58.encode(
  nacl.sign.detached(new TextEncoder().encode(payload), player.secretKey)
);

await fetch("/api/game/action", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ gameId, action, timestamp, signature }),
});
```

All POST bodies are zod-validated. Malformed inputs return 400 with a per-field error message.

---

## Troubleshooting

**`./entrypoint.sh: line 4: $'\r': command not found` (Windows)**
This was a CRLF line-ending issue — older Windows clones converted shell scripts to CRLF, which breaks bash inside the Linux container. Fixed by `.gitattributes` (forces LF for `*.sh`). If you have an old clone, delete it and **re-clone fresh** so the line-ending rules apply.

**`docker compose up` fails with `lookup registry-1.docker.io: no such host`**
This is a network/DNS problem on the host, not the project — Docker can't reach Docker Hub to pull the base images (`postgres:16`, `node:20-bookworm`). Fixes: restart Docker Desktop (clears its stuck DNS resolver), ensure a stable internet connection, or add `"dns": ["8.8.8.8", "1.1.1.1"]` in Docker Desktop → Settings → Docker Engine. Then retry.

**Validator gets killed during startup (Apple Silicon / low RAM)**
The Solana validator is x86-64 running under Rosetta on ARM Macs and is memory-hungry during init. Give Docker Desktop **6–8 GB RAM** (Settings → Resources). The backend self-heal will redeploy the program automatically once the validator is back up.

**`TreasuryUnderfunded` when starting a game**
The treasury can't cover the max possible payout for your bet (`bet × 20`). The backend self-heal tops it up automatically every 30s, or force it:
```bash
docker exec crashgame-backend node dist/scripts/initProgram.js   # in Docker
# or for local dev:
cd backend && npm run init:program
```
It's idempotent and tops the treasury up to 50 SOL.

**`already in use` when running tests**
The validator has stale state from a previous run.
```bash
./scripts/reset-validator.sh
```

**`UnauthorizedSettler` when running tests**
Same cause — on-chain backend_authority is from a previous test run that no longer has the matching keypair. Reset the validator.

**Connection errors to `localhost:8899`**
Node 20 resolves `localhost` to IPv6 (`::1`) by default, but `solana-test-validator` only binds IPv4. Use `127.0.0.1` in `.env` (the example already does).

**`ERR_REQUIRE_ESM` from rpc-websockets**
Make sure `@solana/web3.js` is pinned to `1.91.9` in `backend/package.json`. Newer versions pull in ESM-only `rpc-websockets@9` which breaks ts-node CommonJS mode.

---

## Project layout

```
crash-game/
├── Anchor.toml
├── Cargo.toml
├── Dockerfile                          # Used by both validator and backend services
├── docker-compose.yml                  # One-command full stack
├── package.json                        # Anchor test runner deps
├── tsconfig.json
├── .env.example
├── programs/
│   └── crash-game/
│       ├── Cargo.toml
│       └── src/
│           ├── lib.rs                  # #[program] entry
│           ├── rng.rs                  # SHA-256 RNG (must match TS)
│           ├── state.rs                # GameConfig, Treasury, Game accounts
│           ├── constants.rs            # Seeds, RTP_BPS
│           ├── error.rs                # CrashError enum
│           └── instructions/
│               ├── initialize.rs
│               ├── create_game.rs
│               ├── settle_game.rs
│               └── fund_treasury.rs
├── tests/
│   ├── crash-game.ts                   # 13 Anchor integration tests
│   ├── helpers.ts                      # Shared test helpers (RNG, PDA derivation)
│   └── rng-vectors.json                # 135 cross-language RNG test vectors
├── scripts/
│   └── reset-validator.sh              # Wipe + restart + redeploy
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── entrypoint.sh                   # Docker bootstrap script
│   ├── prisma/
│   │   ├── schema.prisma
│   │   └── migrations/
│   ├── src/
│   │   ├── index.ts                    # Express app
│   │   ├── config.ts                   # Env loader
│   │   ├── db.ts                       # Prisma client
│   │   ├── routes/
│   │   │   ├── config.ts
│   │   │   └── game.ts                 # All game endpoints
│   │   └── services/
│   │       ├── rng.ts                  # SHA-256 RNG (must match Rust)
│   │       ├── gameConfig.ts           # Ladder, probabilities, prize math
│   │       ├── solana.ts               # Anchor TS client, tx builder
│   │       └── game.ts                 # State machine, prepare/start/action/history
│   ├── scripts/
│   │   ├── generateRngVectors.ts       # Produces tests/rng-vectors.json
│   │   ├── initProgram.ts              # Idempotent bootstrap (keypair + init + fund)
│   │   ├── smokeTest.ts                # Full game lifecycle
│   │   ├── smokeBatch.ts               # Run N games, print summary
│   │   └── verifyGame.ts               # Provably fair verifier
│   └── tests/
│       └── rng.test.ts                 # TS-side parity test
└── client/
    ├── package.json
    ├── vite.config.ts
    ├── tsconfig.json
    ├── index.html
    └── src/
        ├── main.tsx
        ├── App.tsx                     # Main UI
        ├── api.ts                      # Backend HTTP client
        ├── wallet.ts                   # Generated keypair persisted in localStorage
        └── styles.css
```

---

## License

MIT
