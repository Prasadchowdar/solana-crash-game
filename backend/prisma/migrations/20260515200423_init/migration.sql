-- CreateEnum
CREATE TYPE "GameStatus" AS ENUM ('CREATED', 'ACTIVE', 'WON', 'LOST');

-- CreateEnum
CREATE TYPE "StepAction" AS ENUM ('CLIMB', 'CASH_OUT');

-- CreateTable
CREATE TABLE "games" (
    "id" TEXT NOT NULL,
    "playerWallet" TEXT NOT NULL,
    "betLamports" BIGINT NOT NULL,
    "platformSeed" TEXT NOT NULL,
    "userSeed" TEXT NOT NULL,
    "seedHash" TEXT NOT NULL,
    "stepsCompleted" INTEGER NOT NULL DEFAULT 0,
    "status" "GameStatus" NOT NULL DEFAULT 'CREATED',
    "prizeLamports" BIGINT,
    "createTxSig" TEXT,
    "settleTxSig" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "games_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_steps" (
    "id" TEXT NOT NULL,
    "gameId" TEXT NOT NULL,
    "currentStep" INTEGER NOT NULL,
    "fromMultiplier" INTEGER NOT NULL,
    "toMultiplier" INTEGER NOT NULL,
    "successProbabilityBps" INTEGER NOT NULL,
    "success" BOOLEAN NOT NULL,
    "action" "StepAction" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "game_steps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "games_playerWallet_status_idx" ON "games"("playerWallet", "status");

-- CreateIndex
CREATE INDEX "games_status_idx" ON "games"("status");

-- CreateIndex
CREATE INDEX "game_steps_gameId_idx" ON "game_steps"("gameId");

-- AddForeignKey
ALTER TABLE "game_steps" ADD CONSTRAINT "game_steps_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE CASCADE;
