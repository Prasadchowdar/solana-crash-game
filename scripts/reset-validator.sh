#!/usr/bin/env bash
# Wipe the local Solana test validator state and start a fresh one.
# Useful before re-running the Anchor test suite from scratch.

set -e

export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"

LEDGER=${LEDGER:-/tmp/test-ledger}
LOG=${LOG:-/tmp/validator.log}

echo "Stopping any running solana-test-validator..."
pkill -f solana-test-validator 2>/dev/null || true
sleep 2

echo "Wiping ledger at $LEDGER..."
rm -rf "$LEDGER"

echo "Starting fresh validator..."
solana-test-validator --reset --quiet --ledger "$LEDGER" > "$LOG" 2>&1 &
VALIDATOR_PID=$!
echo "Validator PID: $VALIDATOR_PID  (logs: $LOG)"

echo "Waiting for RPC to come up..."
for i in {1..30}; do
  if solana cluster-version --url http://localhost:8899 >/dev/null 2>&1; then
    echo "Validator ready."
    break
  fi
  sleep 1
done

echo "Airdropping 100 SOL to default wallet..."
solana airdrop 100 -u http://localhost:8899 >/dev/null

if [ -f "$(dirname "$0")/../target/deploy/crash_game.so" ]; then
  echo "Deploying program..."
  (cd "$(dirname "$0")/.." && anchor deploy --provider.cluster http://localhost:8899)
else
  echo "No built program found — run 'anchor build' first."
fi

echo "Done."
