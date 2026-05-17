use anchor_lang::prelude::*;

pub const MULTIPLIER_COUNT: usize = 7;

#[account]
pub struct GameConfig {
    pub authority: Pubkey,
    pub backend_authority: Pubkey,
    pub multipliers: [u16; MULTIPLIER_COUNT],
    pub house_edge_bps: u16,
    pub min_bet_lamports: u64,
    pub max_bet_lamports: u64,
    pub bump: u8,
}

impl GameConfig {
    pub const SIZE: usize = 8       // discriminator
        + 32                         // authority
        + 32                         // backend_authority
        + 2 * MULTIPLIER_COUNT       // multipliers
        + 2                          // house_edge_bps
        + 8                          // min_bet_lamports
        + 8                          // max_bet_lamports
        + 1;                         // bump
}

#[account]
pub struct Treasury {
    pub bump: u8,
}

impl Treasury {
    pub const SIZE: usize = 8 + 1;
}

#[account]
pub struct Game {
    pub player: Pubkey,
    pub bet_lamports: u64,
    pub seed_hash: [u8; 32],
    pub user_seed: u64,
    pub created_at: i64,
    pub bump: u8,
}

impl Game {
    pub const SIZE: usize = 8       // discriminator
        + 32                         // player
        + 8                          // bet_lamports
        + 32                         // seed_hash
        + 8                          // user_seed
        + 8                          // created_at
        + 1;                         // bump
}
