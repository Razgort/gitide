//! An open repository: its paths, its locks, and the entry point for every
//! operation.

use crate::error::{GitError, Result};
use crate::model::{RepoInfo, RepoStatus};
use crate::process::{CommandSpec, GitRunner};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{Mutex, OwnedMutexGuard, OwnedSemaphorePermit, Semaphore};

/// How many read commands may run at once. A burst of filesystem events must
/// not spawn dozens of git processes.
const MAX_CONCURRENT_READS: usize = 6;

#[derive(Clone)]
pub struct Repository {
    inner: Arc<Inner>,
}

struct Inner {
    runner: GitRunner,
    info: RepoInfo,
    worktree: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
    /// Caps concurrent reads.
    reads: Arc<Semaphore>,
    /// Serializes anything touching the index, HEAD, refs or the worktree.
    /// This is what stops our own commands racing for `index.lock`.
    write: Arc<Mutex<()>>,
    /// Serializes remote traffic only, so a slow fetch never blocks staging.
    network: Arc<Mutex<()>>,
}

impl Repository {
    /// Open the repository containing `path`. Accepts a subdirectory: git
    /// resolves the worktree root itself.
    pub async fn open(runner: GitRunner, path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        if !path.exists() {
            return Err(GitError::not_a_repository(path));
        }

        let spec = CommandSpec::read(path).args([
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-dir",
            "--git-common-dir",
            "--is-bare-repository",
        ]);
        let out = runner.run(spec).await?;
        if !out.success() {
            // Exit 128 with "not a git repository" is the common case and
            // deserves its own error rather than a raw command failure.
            if out.stderr_str().contains("not a git repository") {
                return Err(GitError::not_a_repository(path));
            }
            out.ok()?;
            unreachable!("a failed output always produces an error");
        }

        let text = out.stdout_str();
        let mut lines = text.lines();
        let worktree = lines
            .next()
            .ok_or_else(|| GitError::parse("rev-parse", "no toplevel"))?;
        let git_dir = lines
            .next()
            .ok_or_else(|| GitError::parse("rev-parse", "no git dir"))?;
        let common_dir = lines
            .next()
            .ok_or_else(|| GitError::parse("rev-parse", "no common dir"))?;
        let is_bare = lines.next().map(|l| l.trim() == "true").unwrap_or(false);

        let worktree = normalize(worktree);
        let git_dir = normalize(git_dir);
        let common_dir = normalize(common_dir);
        // A linked worktree has its own git dir but shares the common one.
        let is_linked_worktree = git_dir != common_dir;

        let id = to_id(&worktree);
        let name = worktree
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| id.clone());

        let head = crate::ops::head_state(&runner, &worktree).await?;

        let info = RepoInfo {
            id,
            path: to_id(&worktree),
            name,
            git_dir: to_id(&git_dir),
            common_dir: to_id(&common_dir),
            is_bare,
            is_linked_worktree,
            head,
        };

        Ok(Self {
            inner: Arc::new(Inner {
                runner,
                info,
                worktree,
                git_dir,
                common_dir,
                reads: Arc::new(Semaphore::new(MAX_CONCURRENT_READS)),
                write: Arc::new(Mutex::new(())),
                network: Arc::new(Mutex::new(())),
            }),
        })
    }

    pub fn info(&self) -> &RepoInfo {
        &self.inner.info
    }

    pub fn id(&self) -> &str {
        &self.inner.info.id
    }

    pub fn worktree(&self) -> &Path {
        &self.inner.worktree
    }

    pub fn git_dir(&self) -> &Path {
        &self.inner.git_dir
    }

    pub fn common_dir(&self) -> &Path {
        &self.inner.common_dir
    }

    pub fn runner(&self) -> &GitRunner {
        &self.inner.runner
    }

    /// Start a read-only command in this repository.
    pub fn read(&self) -> CommandSpec {
        CommandSpec::read(&self.inner.worktree)
    }

    /// Start a mutating command. Callers must hold [`Repository::write_lock`].
    pub fn write(&self) -> CommandSpec {
        CommandSpec::write(&self.inner.worktree)
    }

    /// Start a remote command. Callers must hold [`Repository::network_lock`].
    pub fn network(&self) -> CommandSpec {
        CommandSpec::network(&self.inner.worktree)
    }

    /// Run a read, respecting the concurrency cap.
    pub async fn run_read(&self, spec: CommandSpec) -> Result<crate::process::Output> {
        let _permit = self.read_permit().await;
        self.inner.runner.run(spec).await
    }

    async fn read_permit(&self) -> OwnedSemaphorePermit {
        self.inner
            .reads
            .clone()
            .acquire_owned()
            .await
            .expect("read semaphore is never closed")
    }

    /// Acquire the per-repository write lock. Tokio mutexes are FIFO-fair, so
    /// queued writes run in submission order.
    pub async fn write_lock(&self) -> OwnedMutexGuard<()> {
        self.inner.write.clone().lock_owned().await
    }

    pub async fn network_lock(&self) -> OwnedMutexGuard<()> {
        self.inner.network.clone().lock_owned().await
    }

    /// Resolve a path inside the git directory, which is the only correct way
    /// to reach files like `MERGE_HEAD` when linked worktrees are in play.
    pub async fn git_path(&self, name: &str) -> Result<PathBuf> {
        let spec = self
            .read()
            .args(["rev-parse", "--path-format=absolute", "--git-path", name]);
        let out = self.run_read(spec).await?.ok()?;
        Ok(normalize(out.trimmed_stdout()))
    }

    /// Current working tree state, including any operation waiting on the user.
    pub async fn status(&self) -> Result<RepoStatus> {
        crate::ops::status(self).await
    }

    /// Re-read HEAD, which moves under checkout, commit, merge and rebase.
    pub async fn refresh_head(&self) -> Result<crate::model::HeadState> {
        crate::ops::head_state(&self.inner.runner, &self.inner.worktree).await
    }
}

impl std::fmt::Debug for Repository {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Repository")
            .field("id", &self.inner.info.id)
            .finish()
    }
}

/// Strip the `\\?\` verbatim prefix that `canonicalize` adds on Windows; git
/// and the UI both choke on it.
pub fn normalize(path: impl AsRef<Path>) -> PathBuf {
    let path = path.as_ref();
    dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Stable identifier and display form: forward slashes, no trailing slash.
pub fn to_id(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    s.trim_end_matches('/').to_string()
}
