pub mod create_game;
pub mod fund_treasury;
pub mod initialize;
pub mod settle_game;

// Glob re-exports are required so the #[program] macro can resolve the
// auto-generated `__client_accounts_*` items from each instruction module.
// The `handler` collision is just a warning since lib.rs always calls them
// via the fully-qualified path (instructions::initialize::handler, etc).
#[allow(ambiguous_glob_reexports)]
pub use create_game::*;
#[allow(ambiguous_glob_reexports)]
pub use fund_treasury::*;
#[allow(ambiguous_glob_reexports)]
pub use initialize::*;
#[allow(ambiguous_glob_reexports)]
pub use settle_game::*;
