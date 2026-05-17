-- AlterEnum
ALTER TYPE "GameStatus" ADD VALUE 'PREPARED';

-- AlterTable
ALTER TABLE "games" ALTER COLUMN "userSeed" DROP NOT NULL;
