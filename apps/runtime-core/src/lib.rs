// The ACP connection driver (`acp::connection`) wraps the enormous
// `run_connection` future in a `block_on(async move { … })` frame whose type
// layout nests deep enough to blow rustc's default query depth of 128 (it
// overflowed by ~130 when computing the async block's layout). This is a
// compile-time type-recursion knob, unrelated to any runtime limit — bump it
// so the giant future's layout resolves. See the big-stack thread in
// `acp/connection.rs` for the sibling *runtime* mitigation of the same frame.
#![recursion_limit = "256"]
// The unoptimized lib test binary trips the same harmless macOS
// "__eh_frame section too large" linker warning as the `codeg` binary; see the
// note at the top of `main.rs`. Only under `cfg(test)`: elsewhere the crate is
// built as an rlib only, which is not the root of any link, so rustc flags the
// allow there as an unused attribute (an error under clippy's -D warnings).
#![cfg_attr(all(test, debug_assertions), allow(linker_messages))]

pub mod acp;
pub mod acp_transcript;
pub mod agent_turn_files;
pub use acp::{
    idle_sweep_task, idle_timeout_from_env, lifecycle_subscriber_task, SWEEP_INTERVAL_SECS,
};
pub use acp::scratch_dir::scratch_sweep_task;
pub use network::proxy::init_proxy_from_db;
mod app_error;
pub mod app_state;
pub mod appimage_env;
pub mod automation;
pub mod backgrounds;
/// Built-in browser. Only its wire types and its grant rules compile in server
/// mode — see `browser/mod.rs` for why those two, and only those two.
pub mod browser;
pub mod chat_channel;
/// The `codeg-cli` binary's client side (feature `cli-bin`).
#[cfg(feature = "cli-bin")]
pub mod cli;
pub mod cli_run;
pub mod commands;
pub mod commit_message;
pub mod computer;
pub mod db;
pub mod deep_link;
pub mod folder_links;
pub mod forge;
pub mod git_credential;
pub mod git_repo;
/// The SpaceRing Harness catalog: the one client, cache and set of rules
/// every request to it goes through (both runtimes).
pub mod harness;
pub mod intern;
pub mod keyring_store;
pub mod logging;
pub mod models;
mod network;
pub mod office_watch;
pub mod parsers;
pub mod paths;
pub mod server_env;
pub mod personal_agent;
pub mod pet_sessions;
pub mod pet_state_mapper;
pub mod pets;
pub mod process;
pub mod process_tree;
pub mod runtime_lock;
/// The skills engine: every skill link, copy, status and store write
/// (both runtimes).
pub mod skills;
/// Signing in to SpaceRing (SRN): the account API client (both runtimes)
/// and the desktop's account (desktop only).
pub mod srn;
pub mod supervise;
pub mod text_generation;
mod terminal;
pub mod turn_timings;
pub mod update;
pub mod web;
pub mod work_task;
pub mod workspace_state;
pub mod workspace_transfer;

/// Sweep stale ACP binary cache trash created by the rename-aside fallback in
/// `acp::binary_cache::clear_agent_cache`. Safe to call any time; intended to
/// be invoked once at startup from a detached OS thread. Does not block, does
/// not panic, errors are silently dropped.
pub fn sweep_acp_binary_trash() {
    crate::acp::binary_cache::sweep_trash();
}

/// Reclaim per-launch ACP scratch directories left by a previous run — the
/// crash/force-quit backstop for the in-session sweep. Same contract as
/// [`sweep_acp_binary_trash`]: safe any time, intended for a detached startup
/// thread, never panics.
///
/// Deletes only directories whose recorded owner is positively confirmed dead
/// (or is this process and not live — see `acp::scratch_dir`), and never leaves
/// codeg's own `codeg-acp/` subtree, so a peer codeg instance's work and any
/// other application's temp files are both out of reach by construction.
pub fn sweep_acp_scratch_dirs() {
    crate::acp::scratch_dir::sweep_foreign_orphans();
    crate::acp::scratch_dir::sweep_own_orphans();
}
