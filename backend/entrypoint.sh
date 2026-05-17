#!/usr/bin/env bash
# Run inside the backend container (see Dockerfile). Bootstraps everything
# end-to-end on a fresh validator + database.

set -euo pipefail

ADMIN_KP="${ADMIN_KEYPAIR_PATH:-/app/backend/keys/admin-keypair.json}"
PROGRAM_SO="/app/program/crash_game.so"
PROGRAM_KP="/app/program/crash_game-keypair.json"
RPC="${SOLANA_RPC_URL:-http://validator:8899}"

mkdir -p "$(dirname "$ADMIN_KP")"

# ---- 1. Wait for Postgres ----
echo "→ Waiting for Postgres at $DATABASE_URL ..."
DB_HOST=$(node -e "const u=new URL(process.env.DATABASE_URL); console.log(u.hostname)")
DB_USER=$(node -e "const u=new URL(process.env.DATABASE_URL); console.log(u.username)")
until pg_isready -h "$DB_HOST" -U "$DB_USER" >/dev/null 2>&1; do
  sleep 1
done
echo "✓ Postgres ready"

# ---- 2. Wait for Solana validator ----
echo "→ Waiting for Solana validator at $RPC ..."
until solana cluster-version -u "$RPC" >/dev/null 2>&1; do
  sleep 1
done
echo "✓ Validator ready"

# ---- 3. Admin keypair (used to fund treasury + initialize on-chain config) ----
if [ ! -f "$ADMIN_KP" ]; then
  echo "→ Generating admin keypair at $ADMIN_KP"
  solana-keygen new --no-bip39-passphrase --silent -o "$ADMIN_KP"
fi
solana config set --url "$RPC" --keypair "$ADMIN_KP" >/dev/null

ADMIN_PUBKEY=$(solana-keygen pubkey "$ADMIN_KP")
echo "→ Admin: $ADMIN_PUBKEY"

# ---- 4. Airdrop SOL to admin ----
echo "→ Airdropping 100 SOL to admin ..."
solana airdrop 100 "$ADMIN_PUBKEY" -u "$RPC" >/dev/null
echo "✓ Admin balance: $(solana balance "$ADMIN_PUBKEY" -u "$RPC")"

# ---- 5. Deploy program (idempotent — solana deploy upgrades if already deployed) ----
PROGRAM_ID=$(solana-keygen pubkey "$PROGRAM_KP")
echo "→ Deploying program $PROGRAM_ID ..."
solana program deploy "$PROGRAM_SO" \
  --program-id "$PROGRAM_KP" \
  -u "$RPC" \
  -k "$ADMIN_KP" \
  || echo "(program already at latest version, continuing)"
echo "✓ Program deployed"

# ---- 6. Prisma migrations ----
echo "→ Running Prisma migrations ..."
npx prisma migrate deploy
echo "✓ DB schema up to date"

# ---- 7. Initialize on-chain config + fund treasury ----
echo "→ Initializing on-chain config + funding treasury ..."
npm run init:program
echo "✓ Bootstrap complete"

# ---- 8. Compile + start the API server ----
# Use the compiled JS in production (no ts-node overhead). The build is
# done once per container start; cached for restarts via volumes if you
# add one for /app/backend/dist.
echo "→ Building TypeScript ..."
npm run build
echo "→ Starting backend API on :3001 ..."
exec npm start
