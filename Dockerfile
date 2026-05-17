# ----------------------------------------------------------------------
# Single image used by both the `validator` and `backend` services in
# docker-compose. It bundles:
#   - Node.js 20 (for the backend)
#   - Solana CLI (for the validator service and for `solana program deploy`)
#   - The pre-built crash_game.so + IDL (built by `anchor build` on the host)
#   - Backend source + npm deps
#
# The validator service overrides CMD to run `solana-test-validator`.
# The backend service runs `backend/entrypoint.sh` which waits for
# dependencies, deploys the program, runs Prisma migrations, initializes
# the on-chain config and treasury, then starts the Express server.
# ----------------------------------------------------------------------
FROM node:20-bookworm

WORKDIR /app

# OS deps: tar/bzip2 for Solana release tarball, postgresql-client for pg_isready.
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      curl bzip2 tar ca-certificates postgresql-client && \
    rm -rf /var/lib/apt/lists/*

# Solana CLI — download the release tarball directly. We force x86_64-linux
# because Anza/Agave doesn't publish aarch64-linux Solana builds; on Apple
# Silicon hosts this runs under Docker Desktop's Rosetta emulation. On a
# Linux host (x86_64) it runs natively at full speed.
# v2.x rather than v3.x: v3 requires io_uring kernel support which Docker
# Desktop on macOS does not provide. On Linux hosts either version works.
ARG SOLANA_VERSION=v2.1.15
RUN mkdir -p /root/.local/share/solana/install/active_release && \
    curl -sSfL --retry 5 --retry-delay 3 --http1.1 \
      "https://github.com/anza-xyz/agave/releases/download/${SOLANA_VERSION}/solana-release-x86_64-unknown-linux-gnu.tar.bz2" \
      -o /tmp/solana.tar.bz2 && \
    tar -xjf /tmp/solana.tar.bz2 -C /root/.local/share/solana/install/active_release --strip-components=1 && \
    rm /tmp/solana.tar.bz2
ENV PATH="/root/.local/share/solana/install/active_release/bin:${PATH}"

# Backend deps first (better layer cache).
COPY backend/package.json backend/package-lock.json* ./backend/
WORKDIR /app/backend
RUN npm install

# Backend source + the on-chain program artifacts.
WORKDIR /app
COPY backend/ ./backend/
COPY target/deploy/crash_game.so /app/program/crash_game.so
COPY target/deploy/crash_game-keypair.json /app/program/crash_game-keypair.json
COPY target/idl/crash_game.json /app/idl/crash_game.json

# Prisma client generation (needs schema present).
WORKDIR /app/backend
RUN npx prisma generate

# Persist keypairs across container restarts.
RUN mkdir -p /app/backend/keys

EXPOSE 3001

# Backend default. Validator service overrides this in docker-compose.yml.
CMD ["bash", "./entrypoint.sh"]
