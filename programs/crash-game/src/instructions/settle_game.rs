use anchor_lang::prelude::*;
use sha2::{Digest, Sha256};

use crate::constants::*;
use crate::error::CrashError;
use crate::rng::rng_step;
use crate::state::*;

#[derive(Accounts)]
pub struct SettleGame<'info> {
    #[account(mut)]
    pub backend_authority: Signer<'info>,

    /// CHECK: validated against game.player; receives prize and rent refund
    #[account(mut, address = game.player)]
    pub player: UncheckedAccount<'info>,

    #[account(
        seeds = [GAME_CONFIG_SEED],
        bump = game_config.bump,
        has_one = backend_authority @ CrashError::UnauthorizedSettler,
    )]
    pub game_config: Account<'info, GameConfig>,

    #[account(
        mut,
        seeds = [TREASURY_SEED],
        bump = treasury.bump,
    )]
    pub treasury: Account<'info, Treasury>,

    #[account(
        mut,
        close = player,
        seeds = [GAME_SEED, game.player.as_ref()],
        bump = game.bump,
    )]
    pub game: Account<'info, Game>,
}

pub fn handler(
    ctx: Context<SettleGame>,
    platform_seed: [u8; 32],
    climbs_attempted: u8,
) -> Result<()> {
    let cfg = &ctx.accounts.game_config;
    let game = &ctx.accounts.game;
    let max_step = (cfg.multipliers.len() - 1) as u8;
    require!(climbs_attempted <= max_step, CrashError::InvalidClimbCount);

    // 1. Verify hash commitment: SHA-256(platform_seed) == stored seed_hash.
    let computed_hash: [u8; 32] = Sha256::digest(platform_seed).into();
    require!(
        computed_hash == game.seed_hash,
        CrashError::InvalidSeedReveal
    );

    // 2. Replay each climb. If any fails, it MUST be the last one (otherwise
    //    backend is lying about the action sequence).
    let mut all_succeeded = true;
    for i in 1..=climbs_attempted {
        let from = cfg.multipliers[(i - 1) as usize] as u64;
        let to = cfg.multipliers[i as usize] as u64;
        let bps = (RTP_BPS * from) / to;
        let success = rng_step(&platform_seed, game.user_seed, i, bps);
        if !success {
            all_succeeded = false;
            require!(i == climbs_attempted, CrashError::RngMismatch);
        }
    }

    // 3. Outcome: WIN if no climbs failed (cashout or jackpot), else LOSS.
    if all_succeeded {
        let mult = cfg.multipliers[climbs_attempted as usize] as u128;
        let prize = (game.bet_lamports as u128)
            .checked_mul(mult)
            .and_then(|v| v.checked_div(100))
            .ok_or(CrashError::MathOverflow)? as u64;

        let treasury_info = ctx.accounts.treasury.to_account_info();
        let player_info = ctx.accounts.player.to_account_info();

        let new_treasury = treasury_info
            .lamports()
            .checked_sub(prize)
            .ok_or(CrashError::TreasuryUnderfunded)?;
        let rent_exempt = Rent::get()?.minimum_balance(Treasury::SIZE);
        require!(new_treasury >= rent_exempt, CrashError::TreasuryUnderfunded);

        **treasury_info.try_borrow_mut_lamports()? = new_treasury;
        **player_info.try_borrow_mut_lamports()? = player_info
            .lamports()
            .checked_add(prize)
            .ok_or(CrashError::MathOverflow)?;
    }
    // LOSS branch: bet stays in Treasury, no transfer needed. Game PDA is
    // closed via `close = player`, refunding only the rent.

    Ok(())
}
