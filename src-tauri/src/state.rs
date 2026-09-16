//! Process-wide state: the located git binary, the open repositories, and the
//! cancellation tokens of running network operations.

use git_core::{GitError, GitLocator, GitRunner, Repository, Result};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{Mutex, RwLock};
use tokio_util::sync::CancellationToken;

pub struct AppState {
    /// Resolved lazily on first use so the app can still start (and explain
    /// itself) when git is missing.
    runner: RwLock<Option<GitRunner>>,
    git_override: RwLock<Option<PathBuf>>,
    repos: RwLock<HashMap<String, Repository>>,
    watchers: Mutex<HashMap<String, crate::watcher::WatcherHandle>>,
    // Wired up now so cancellation has a home; the network commands that use
    // it arrive with fetch/pull/push.
    #[allow(dead_code)]
    operations: Mutex<HashMap<String, CancellationToken>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            runner: RwLock::new(None),
            git_override: RwLock::new(None),
            repos: RwLock::new(HashMap::new()),
            watchers: Mutex::new(HashMap::new()),
            operations: Mutex::new(HashMap::new()),
        }
    }

    /// The git runner, discovering the binary on first call.
    pub async fn runner(&self) -> Result<GitRunner> {
        if let Some(runner) = self.runner.read().await.clone() {
            return Ok(runner);
        }
        let mut slot = self.runner.write().await;
        if let Some(runner) = slot.clone() {
            return Ok(runner);
        }
        let explicit = self.git_override.read().await.clone();
        let locator = GitLocator::discover(explicit).await?;
        locator.require_supported()?;
        let runner = GitRunner::new(locator);
        *slot = Some(runner.clone());
        Ok(runner)
    }

    /// Point at a specific git.exe and forget the previous discovery.
    pub async fn set_git_override(&self, path: Option<PathBuf>) {
        *self.git_override.write().await = path;
        *self.runner.write().await = None;
    }

    pub async fn insert_repo(&self, repo: Repository) {
        self.repos
            .write()
            .await
            .insert(repo.id().to_string(), repo);
    }

    pub async fn repo(&self, id: &str) -> Result<Repository> {
        self.repos
            .read()
            .await
            .get(id)
            .cloned()
            .ok_or_else(|| GitError::RepoNotOpen { id: id.to_string() })
    }

    pub async fn remove_repo(&self, id: &str) {
        self.repos.write().await.remove(id);
        if let Some(handle) = self.watchers.lock().await.remove(id) {
            handle.stop();
        }
    }

    pub async fn set_watcher(&self, id: String, handle: crate::watcher::WatcherHandle) {
        if let Some(previous) = self.watchers.lock().await.insert(id, handle) {
            previous.stop();
        }
    }

    /// Register a cancellable operation and hand back its token.
    #[allow(dead_code)]
    pub async fn begin_operation(&self, id: String) -> CancellationToken {
        let token = CancellationToken::new();
        self.operations.lock().await.insert(id, token.clone());
        token
    }

    #[allow(dead_code)]
    pub async fn end_operation(&self, id: &str) {
        self.operations.lock().await.remove(id);
    }

    #[allow(dead_code)]
    pub async fn cancel_operation(&self, id: &str) -> bool {
        match self.operations.lock().await.remove(id) {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

pub type SharedState = Arc<AppState>;
