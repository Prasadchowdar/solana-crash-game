import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { expect } from "chai";
import { randomBytes } from "crypto";

import { CrashGame } from "../target/types/crash_game";
import {
  MULTIPLIERS,
  MAX_STEP,
  computeRandom,
  findUserSeedFor,
  sha256,
  gameConfigPda,
  treasuryPda,
  gamePda,
} from "./helpers";

const MIN_BET = new BN(10_000_000); // 0.01 SOL
const MAX_BET = new BN(100_000_000); // 0.1 SOL
const HOUSE_EDGE_BPS = 500;

describe("crash-game smart contract", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.crashGame as Program<CrashGame>;
  const programId = program.programId;

  const authority = (provider.wallet as anchor.Wallet).payer;
  // Deterministic keypairs so that re-running the tests against an existing
  // (non-reset) validator still matches the on-chain backend_authority.
  const backendAuthority = Keypair.fromSeed(Buffer.alloc(32, 1));
  const otherAuthority = Keypair.fromSeed(Buffer.alloc(32, 2));

  const [configPda] = gameConfigPda(programId);
  const [treasuryAcc] = treasuryPda(programId);

  async function airdrop(pubkey: PublicKey, sol: number) {
    const sig = await provider.connection.requestAirdrop(pubkey, sol * LAMPORTS_PER_SOL);
    await provider.connection.confirmTransaction(sig, "confirmed");
  }

  async function balance(pubkey: PublicKey): Promise<bigint> {
    return BigInt(await provider.connection.getBalance(pubkey));
  }

  before(async () => {
    await airdrop(backendAuthority.publicKey, 2);
    await airdrop(otherAuthority.publicKey, 2);
  });

  it("initializes game config and treasury", async () => {
    // Idempotent: only init if the config PDA doesn't already exist.
    const existing = await provider.connection.getAccountInfo(configPda);
    if (!existing) {
      await program.methods
        .initialize(
          backendAuthority.publicKey,
          MULTIPLIERS,
          HOUSE_EDGE_BPS,
          MIN_BET,
          MAX_BET,
        )
        .accounts({
          authority: authority.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          systemProgram: SystemProgram.programId,
        })
        .signers([authority])
        .rpc();
    }

    const cfg = await program.account.gameConfig.fetch(configPda);
    expect(cfg.authority.toBase58()).to.equal(authority.publicKey.toBase58());
    expect(cfg.backendAuthority.toBase58()).to.equal(backendAuthority.publicKey.toBase58());
    expect(cfg.multipliers).to.deep.equal(MULTIPLIERS);
    expect(cfg.houseEdgeBps).to.equal(HOUSE_EDGE_BPS);
    expect(cfg.minBetLamports.toString()).to.equal(MIN_BET.toString());
    expect(cfg.maxBetLamports.toString()).to.equal(MAX_BET.toString());
  });

  it("funds the treasury", async () => {
    // Fund with 5 SOL — covers many max bets (each max bet's max payout is 0.1 × 20 = 2 SOL).
    const before = await balance(treasuryAcc);
    await program.methods
      .fundTreasury(new BN(5 * LAMPORTS_PER_SOL))
      .accounts({
        funder: authority.publicKey,
        treasury: treasuryAcc,
        systemProgram: SystemProgram.programId,
      })
      .signers([authority])
      .rpc();
    const after = await balance(treasuryAcc);
    expect(after - before).to.equal(BigInt(5 * LAMPORTS_PER_SOL));
  });

  it("rejects a bet below the minimum", async () => {
    const player = Keypair.generate();
    await airdrop(player.publicKey, 1);
    const platformSeed = randomBytes(32);
    const [gp] = gamePda(programId, player.publicKey);
    let err: any;
    try {
      await program.methods
        .createGame(MIN_BET.subn(1), Array.from(sha256(platformSeed)), new BN(0))
        .accounts({
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
          systemProgram: SystemProgram.programId,
        })
        .signers([player])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(err, "should fail").to.exist;
    expect(err.toString()).to.match(/BetTooSmall/);
  });

  it("rejects a bet above the maximum", async () => {
    const player = Keypair.generate();
    await airdrop(player.publicKey, 1);
    const platformSeed = randomBytes(32);
    const [gp] = gamePda(programId, player.publicKey);
    let err: any;
    try {
      await program.methods
        .createGame(MAX_BET.addn(1), Array.from(sha256(platformSeed)), new BN(0))
        .accounts({
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
          systemProgram: SystemProgram.programId,
        })
        .signers([player])
        .rpc();
    } catch (e) {
      err = e;
    }
    expect(err, "should fail").to.exist;
    expect(err.toString()).to.match(/BetTooLarge/);
  });

  describe("full game lifecycle (WIN — cashout at step 3)", () => {
    const player = Keypair.generate();
    const platformSeed = randomBytes(32);
    const seedHash = sha256(platformSeed);
    const bet = new BN(20_000_000); // 0.02 SOL
    let userSeed: bigint;
    let gp: PublicKey;

    before(async () => {
      await airdrop(player.publicKey, 1);
      // Find a seed where climbs 1..6 all succeed (so we can cashout at any
      // step we like; for this test we'll cashout at step 3).
      userSeed = findUserSeedFor(platformSeed, MAX_STEP, false);
      [gp] = gamePda(programId, player.publicKey);
    });

    it("creates the game on-chain", async () => {
      const treasuryBefore = await balance(treasuryAcc);
      await program.methods
        .createGame(bet, Array.from(seedHash), new BN(userSeed.toString()))
        .accounts({
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
          systemProgram: SystemProgram.programId,
        })
        .signers([player])
        .rpc();
      const treasuryAfter = await balance(treasuryAcc);
      expect(treasuryAfter - treasuryBefore).to.equal(BigInt(bet.toString()));

      const gameAcc = await program.account.game.fetch(gp);
      expect(gameAcc.player.toBase58()).to.equal(player.publicKey.toBase58());
      expect(gameAcc.betLamports.toString()).to.equal(bet.toString());
      expect(Buffer.from(gameAcc.seedHash)).to.deep.equal(seedHash);
    });

    it("rejects a second create_game while one is active", async () => {
      let err: any;
      try {
        await program.methods
          .createGame(bet, Array.from(seedHash), new BN(userSeed.toString()))
          .accounts({
            player: player.publicKey,
            gameConfig: configPda,
            treasury: treasuryAcc,
            game: gp,
            systemProgram: SystemProgram.programId,
          })
          .signers([player])
          .rpc();
      } catch (e) {
        err = e;
      }
      expect(err, "should fail").to.exist;
      // Anchor's `init` raises a SystemProgram allocate error when the PDA exists.
      expect(err.toString().toLowerCase()).to.match(/already in use|custom program error/);
    });

    it("rejects settlement by an unauthorized signer", async () => {
      let err: any;
      try {
        await program.methods
          .settleGame(Array.from(platformSeed), 3)
          .accounts({
            backendAuthority: otherAuthority.publicKey,
            player: player.publicKey,
            gameConfig: configPda,
            treasury: treasuryAcc,
            game: gp,
          })
          .signers([otherAuthority])
          .rpc();
      } catch (e) {
        err = e;
      }
      expect(err, "should fail").to.exist;
      expect(err.toString()).to.match(/UnauthorizedSettler|has_one|HasOneConstraint/);
    });

    it("rejects settlement with the wrong revealed seed", async () => {
      const wrongSeed = randomBytes(32);
      let err: any;
      try {
        await program.methods
          .settleGame(Array.from(wrongSeed), 3)
          .accounts({
            backendAuthority: backendAuthority.publicKey,
            player: player.publicKey,
            gameConfig: configPda,
            treasury: treasuryAcc,
            game: gp,
          })
          .signers([backendAuthority])
          .rpc();
      } catch (e) {
        err = e;
      }
      expect(err, "should fail").to.exist;
      expect(err.toString()).to.match(/InvalidSeedReveal/);
    });

    it("settles a cashout at step 3 and pays the prize", async () => {
      const playerBefore = await balance(player.publicKey);
      const treasuryBefore = await balance(treasuryAcc);
      const gameRent = (await provider.connection.getAccountInfo(gp))!.lamports;

      await program.methods
        .settleGame(Array.from(platformSeed), 3)
        .accounts({
          backendAuthority: backendAuthority.publicKey,
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
        })
        .signers([backendAuthority])
        .rpc();

      const playerAfter = await balance(player.publicKey);
      const treasuryAfter = await balance(treasuryAcc);

      const expectedPrize = (BigInt(bet.toString()) * BigInt(MULTIPLIERS[3])) / 100n;
      expect(treasuryBefore - treasuryAfter).to.equal(expectedPrize);
      // Player gains the prize plus the rent refund from the closed Game PDA.
      expect(playerAfter - playerBefore).to.equal(expectedPrize + BigInt(gameRent));

      // Game PDA must now be closed.
      const closed = await provider.connection.getAccountInfo(gp);
      expect(closed).to.equal(null);
    });

    it("allows the same player to start a fresh game after settle", async () => {
      const newSeed = randomBytes(32);
      const newUserSeed = findUserSeedFor(newSeed, MAX_STEP, false);
      await program.methods
        .createGame(bet, Array.from(sha256(newSeed)), new BN(newUserSeed.toString()))
        .accounts({
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
          systemProgram: SystemProgram.programId,
        })
        .signers([player])
        .rpc();
      // Cleanup: settle so subsequent tests have a clean treasury.
      await program.methods
        .settleGame(Array.from(newSeed), 0) // immediate cashout = refund bet
        .accounts({
          backendAuthority: backendAuthority.publicKey,
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
        })
        .signers([backendAuthority])
        .rpc();
    });
  });

  describe("LOSS — bust on climb 4", () => {
    const player = Keypair.generate();
    const platformSeed = randomBytes(32);
    const bet = new BN(15_000_000);
    let userSeed: bigint;
    let gp: PublicKey;

    before(async () => {
      await airdrop(player.publicKey, 1);
      // Three successful climbs, then a fail on the fourth.
      userSeed = findUserSeedFor(platformSeed, 3, true);
      [gp] = gamePda(programId, player.publicKey);
      await program.methods
        .createGame(bet, Array.from(sha256(platformSeed)), new BN(userSeed.toString()))
        .accounts({
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
          systemProgram: SystemProgram.programId,
        })
        .signers([player])
        .rpc();
    });

    it("rejects when backend lies about climbs (claims more successes than RNG produced)", async () => {
      // Real outcome: 3 successes then bust on 4. Backend lies and submits
      // climbs_attempted=3 (claiming a cashout at step 3, all successes).
      // The contract MUST NOT pay this — RNG replay would say "win at step 3"
      // matches the actual sequence. Wait — that's not a lie, that IS a valid
      // cashout at step 3. So this can't be tested as an RNG mismatch.
      //
      // The actual lie we want to catch: backend claims climbs_attempted=4 with
      // win=true (i.e., expects all 4 to succeed). With our scheme, 4 climbs
      // submitted = WIN only if all 4 succeed. RNG replay shows climb 4 fails,
      // and since !success and i==climbs_attempted, the contract treats it as
      // a LOSS — no prize, no error. The lie cannot manifest as a payout.
      //
      // The genuine RNG-mismatch case: claim climbs_attempted=5 when in reality
      // climb 4 already busted. RNG replay finds a fail at i=4, but
      // i != climbs_attempted → RngMismatch error.
      let err: any;
      try {
        await program.methods
          .settleGame(Array.from(platformSeed), 5) // claim 5 climbs
          .accounts({
            backendAuthority: backendAuthority.publicKey,
            player: player.publicKey,
            gameConfig: configPda,
            treasury: treasuryAcc,
            game: gp,
          })
          .signers([backendAuthority])
          .rpc();
      } catch (e) {
        err = e;
      }
      expect(err, "should fail").to.exist;
      expect(err.toString()).to.match(/RngMismatch/);
    });

    it("settles as a loss with no prize transferred", async () => {
      const treasuryBefore = await balance(treasuryAcc);
      const playerBefore = await balance(player.publicKey);
      const gameRent = (await provider.connection.getAccountInfo(gp))!.lamports;

      await program.methods
        .settleGame(Array.from(platformSeed), 4) // 3 successes + 1 fail
        .accounts({
          backendAuthority: backendAuthority.publicKey,
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
        })
        .signers([backendAuthority])
        .rpc();

      const treasuryAfter = await balance(treasuryAcc);
      const playerAfter = await balance(player.publicKey);

      // Treasury keeps the bet (no payout). Player only gets the rent refund.
      expect(treasuryAfter).to.equal(treasuryBefore);
      expect(playerAfter - playerBefore).to.equal(BigInt(gameRent));

      const closed = await provider.connection.getAccountInfo(gp);
      expect(closed).to.equal(null);
    });
  });

  describe("JACKPOT — all 6 climbs succeed", () => {
    const player = Keypair.generate();
    const platformSeed = randomBytes(32);
    const bet = new BN(MAX_BET);
    let userSeed: bigint;
    let gp: PublicKey;

    before(async () => {
      await airdrop(player.publicKey, 1);
      userSeed = findUserSeedFor(platformSeed, MAX_STEP, false);
      [gp] = gamePda(programId, player.publicKey);
      await program.methods
        .createGame(bet, Array.from(sha256(platformSeed)), new BN(userSeed.toString()))
        .accounts({
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
          systemProgram: SystemProgram.programId,
        })
        .signers([player])
        .rpc();
    });

    it("pays the 20x jackpot prize", async () => {
      const playerBefore = await balance(player.publicKey);
      const treasuryBefore = await balance(treasuryAcc);
      const gameRent = (await provider.connection.getAccountInfo(gp))!.lamports;

      await program.methods
        .settleGame(Array.from(platformSeed), MAX_STEP)
        .accounts({
          backendAuthority: backendAuthority.publicKey,
          player: player.publicKey,
          gameConfig: configPda,
          treasury: treasuryAcc,
          game: gp,
        })
        .signers([backendAuthority])
        .rpc();

      const playerAfter = await balance(player.publicKey);
      const treasuryAfter = await balance(treasuryAcc);

      const expectedPrize =
        (BigInt(bet.toString()) * BigInt(MULTIPLIERS[MAX_STEP])) / 100n;
      expect(treasuryBefore - treasuryAfter).to.equal(expectedPrize);
      expect(playerAfter - playerBefore).to.equal(expectedPrize + BigInt(gameRent));
    });
  });
});
