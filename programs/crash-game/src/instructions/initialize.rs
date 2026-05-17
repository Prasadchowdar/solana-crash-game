use anchor_lang::prelude::*;

use crate::constants::*;
use crate::error::CrashError;
use crate::state::*;

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = GameConfig::SIZE,
        seeds = [GAME_CONFIG_SEED],
        bump,
    )]
    pub game_config: Account<'info, GameConfig>,

    #[account(
        init,
        payer = authority,
        space = Treasury::SIZE,
        seeds = [TREASURY_SEED],
        bump,
    )]
    pub treasury: Account<'info, Treasury>,

    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx: Context<Initialize>,
    backend_authority: Pubkey,
    multipliers: [u16; MULTIPLIER_COUNT],
    house_edge_bps: u16,
    min_bet_lamports: u64,
    max_bet_lamports: u64,
) -> Result<()> {
    require!(multipliers[0] == 100, CrashError::InvalidMultipliers);
    for i in 1..MULTIPLIER_COUNT {
        require!(
            multipliers[i] > multipliers[i - 1],
            CrashError::InvalidMultipliers
        );
    }
    require!(
        min_bet_lamports > 0 && min_bet_lamports <= max_bet_lamports,
        CrashError::InvalidBetLimits
    );
    // Make house_edge_bps meaningful: enforce it matches the RTP_BPS the RNG
    // formula actually uses (avoids a silent mismatch between stored config
    // and the on-chain probability calculation).
    require!(
        (house_edge_bps as u64) + RTP_BPS == TOTAL_BPS,
        CrashError::InvalidHouseEdge
    );

    let cfg = &mut ctx.accounts.game_config;
    cfg.authority = ctx.accounts.authority.key();
    cfg.backend_authority = backend_authority;
    cfg.multipliers = multipliers;
    cfg.house_edge_bps = house_edge_bps;
    cfg.min_bet_lamports = min_bet_lamports;
    cfg.max_bet_lamports = max_bet_lamports;
    cfg.bump = ctx.bumps.game_config;

    let treasury = &mut ctx.accounts.treasury;
    treasury.bump = ctx.bumps.treasury;

    Ok(())
}
