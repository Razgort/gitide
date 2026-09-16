//! The IPC surface. Every command returns `Result<T, GitError>`, which the
//! frontend narrows on the serialized `kind` tag.
//!
//! Commands are referenced through their full module path in
//! `generate_handler!`, so this module intentionally re-exports nothing.

pub mod graph;
pub mod recent;
pub mod repo;
pub mod staging;
pub mod status;
