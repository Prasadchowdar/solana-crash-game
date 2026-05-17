use anchor_lang::prelude::*;

#[error_code]
pub enum CrashError {
    #[msg("Bet amount below configured minimum")]
    BetTooSmall,
    #[msg("Bet amount above configured maximum")]
    BetTooLarge,
    #[msg("Treasury cannot cover the maximum possible payout for this bet")]
    TreasuryUnderfunded,
    #[msg("Hash commitment does not match revealed platform seed")]
    InvalidSeedReveal,
    #[msg("RNG replay does not match the claimed action sequence")]
    RngMismatch,
    #[msg("Climbs attempted exceeds the maximum step")]
    InvalidClimbCount,
    #[msg("Only the configured backend authority may settle games")]
    UnauthorizedSettler,
    #[msg("Multiplier configuration is invalid (must start at 100 and be strictly increasing)")]
    InvalidMultipliers,
    #[msg("Invalid bet limits configuration")]
    InvalidBetLimits,
    #[msg("Invalid house edge configuration")]
    InvalidHouseEdge,
    #[msg("Math overflow")]
    MathOverflow,
}
