use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::*;
use crate::error::CrashError;
use crate::state::*;

#[derive(Accounts)]
pub struct CreateGame<'info> {
    #[account(mut)]
    pub player: Signer<'info>,

    #[account(
        seeds = [GAME_CONFIG_SEED],
        bump = game_config.bump,
    )]
    pub game_config: Account<'info, GameConfig>,

    #[account(
        mut,
        seeds = [TREASURY_SEED],
        bump = treasury.bump,
    )]
    pub treasury: Account<'info, Treasury>,

    /// The Game PDA. `init` enforces "one active game per player" — fails if
    /// a Game already exists for this player. The PDA is closed during
    /// `settle_game`, freeing the address for a new game.
    #[account(
        init,
        payer = player,
        space = Game::SIZE,
        seeds = [GAME_SEED, player.key().as_ref()],
        bump,
    )]
    pub game: Account<'info, Game>,

    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx: Context<CreateGame>,
    bet_lamports: u64,
    seed_hash: [u8; 32],
    user_seed: u64,
) -> Result<()> {
    let cfg = &ctx.accounts.game_config;
    require!(bet_lamports >= cfg.min_bet_lamports, CrashError::BetTooSmall);
    require!(bet_lamports <= cfg.max_bet_lamports, CrashError::BetTooLarge);

    // Treasury must have enough free lamports (above rent-exempt minimum) to
    // cover the maximum possible payout for this bet.
    let max_multiplier = *cfg.multipliers.last().unwrap() as u128;
    let max_payout = (bet_lamports as u128)
        .checked_mul(max_multiplier)
        .and_then(|v| v.checked_div(100))
        .ok_or(CrashError::MathOverflow)? as u64;
    let treasury_lamports = ctx.accounts.treasury.to_account_info().lamports();
    let rent_exempt = Rent::get()?.minimum_balance(Treasury::SIZE);
    let free_treasury = treasury_lamports.saturating_sub(rent_exempt);
    require!(
        free_treasury >= max_payout,
        CrashError::TreasuryUnderfunded
    );

    // Transfer bet to treasury
    let cpi_accounts = system_program::Transfer {
        from: ctx.accounts.player.to_account_info(),
        to: ctx.accounts.treasury.to_account_info(),
    };
    let cpi_ctx = CpiContext::new(ctx.accounts.system_program.key(), cpi_accounts);
    system_program::transfer(cpi_ctx, bet_lamports)?;

    let game = &mut ctx.accounts.game;
    game.player = ctx.accounts.player.key();
    game.bet_lamports = bet_lamports;
    game.seed_hash = seed_hash;
    game.user_seed = user_seed;
    game.created_at = Clock::get()?.unix_timestamp;
    game.bump = ctx.bumps.game;

    Ok(())
}
