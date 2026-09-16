//! Git plumbing over the system `git` binary.
//!
//! This crate is deliberately free of any UI or Tauri dependency: it spawns
//! git, parses its machine-readable output, and returns plain data. That keeps
//! every parser and every patch transformation unit-testable without a window.

pub mod error;
pub mod model;
pub mod ops;
pub mod parse;
pub mod process;
pub mod repo;
pub mod watch;

pub use error::{GitError, Result};
pub use process::{CommandKind, CommandSpec, GitLocator, GitRunner, ProgressSink, ProgressUpdate};
pub use repo::Repository;
