pub mod constants;
pub mod error;
pub mod instructions;
pub mod rng;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use error::*;
pub use instructions::*;
pub use state::*;

declare_id!("7Qzs6b4XXEwKw8cBrdz3YabA9x8LD37xUScsSmzTmEho");

#[program]
pub mod crash_game {
    use super::*;

    pub fn initialize(
        ctx: Context<Initialize>,
        backend_authority: Pubkey,
        multipliers: [u16; MULTIPLIER_COUNT],
        house_edge_bps: u16,
        min_bet_lamports: u64,
        max_bet_lamports: u64,
    ) -> Result<()> {
        instructions::initialize::handler(
            ctx,
            backend_authority,
            multipliers,
            house_edge_bps,
            min_bet_lamports,
            max_bet_lamports,
        )
    }

    pub fn create_game(
        ctx: Context<CreateGame>,
        bet_lamports: u64,
        seed_hash: [u8; 32],
        user_seed: u64,
    ) -> Result<()> {
        instructions::create_game::handler(ctx, bet_lamports, seed_hash, user_seed)
    }

    pub fn settle_game(
        ctx: Context<SettleGame>,
        platform_seed: [u8; 32],
        climbs_attempted: u8,
    ) -> Result<()> {
        instructions::settle_game::handler(ctx, platform_seed, climbs_attempted)
    }

    pub fn fund_treasury(ctx: Context<FundTreasury>, amount: u64) -> Result<()> {
        instructions::fund_treasury::handler(ctx, amount)
    }
}
