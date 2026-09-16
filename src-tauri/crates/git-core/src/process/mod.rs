//! Running the system `git` binary.
//!
//! Everything git-related goes through [`GitRunner`]. It owns the invariants
//! that keep the app predictable on Windows: no console window ever flashes,
//! git can never block on a terminal prompt or open an editor, output is read
//! as raw bytes (paths and file contents are not guaranteed UTF-8), and reads
//! never take the index lock.

mod locator;
pub mod progress;

pub use locator::GitLocator;
pub use progress::{ProgressSink, ProgressUpdate};

use crate::error::{classify, GitError, Result};
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

/// Suppress the console window that Windows would otherwise create for every
/// child process. No-op on other platforms.
pub(crate) fn hide_console(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// What a command does to the repository, which decides its locking and
/// timeout policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandKind {
    /// Reads only. Runs concurrently, never takes the index lock.
    ReadOnly,
    /// Mutates index, HEAD, refs or the worktree. Serialized per repository.
    Write,
    /// Talks to a remote. Serialized against other network commands only, and
    /// never times out (the user cancels instead).
    Network,
}

impl CommandKind {
    fn default_timeout(self) -> Option<Duration> {
        match self {
            CommandKind::ReadOnly => Some(Duration::from_secs(30)),
            CommandKind::Write => Some(Duration::from_secs(120)),
            CommandKind::Network => None,
        }
    }
}

/// A single git invocation.
pub struct CommandSpec {
    pub cwd: PathBuf,
    pub args: Vec<OsString>,
    pub stdin: Option<Vec<u8>>,
    pub kind: CommandKind,
    pub timeout: Option<Duration>,
    pub cancel: Option<CancellationToken>,
    pub progress: Option<ProgressSink>,
}

impl CommandSpec {
    pub fn new(cwd: impl Into<PathBuf>, kind: CommandKind) -> Self {
        Self {
            cwd: cwd.into(),
            args: Vec::new(),
            stdin: None,
            kind,
            timeout: None,
            cancel: None,
            progress: None,
        }
    }

    pub fn read(cwd: impl Into<PathBuf>) -> Self {
        Self::new(cwd, CommandKind::ReadOnly)
    }

    pub fn write(cwd: impl Into<PathBuf>) -> Self {
        Self::new(cwd, CommandKind::Write)
    }

    pub fn network(cwd: impl Into<PathBuf>) -> Self {
        Self::new(cwd, CommandKind::Network)
    }

    pub fn arg(mut self, a: impl AsRef<OsStr>) -> Self {
        self.args.push(a.as_ref().to_os_string());
        self
    }

    pub fn args<I, S>(mut self, it: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.args
            .extend(it.into_iter().map(|a| a.as_ref().to_os_string()));
        self
    }

    /// Append `-- <paths>`, which stops git from mistaking a path for a ref.
    pub fn paths<I, S>(mut self, it: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.args.push(OsString::from("--"));
        self.args
            .extend(it.into_iter().map(|a| a.as_ref().to_os_string()));
        self
    }

    pub fn stdin(mut self, bytes: Vec<u8>) -> Self {
        self.stdin = Some(bytes);
        self
    }

    pub fn with_cancel(mut self, token: CancellationToken) -> Self {
        self.cancel = Some(token);
        self
    }

    pub fn with_progress(mut self, sink: ProgressSink) -> Self {
        self.progress = Some(sink);
        self
    }

    fn display(&self) -> String {
        let shown: Vec<String> = self
            .args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        format!("git {}", shown.join(" "))
    }
}

/// Raw result of a git invocation.
pub struct Output {
    pub status: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub duration: Duration,
    command: String,
}

impl Output {
    pub fn success(&self) -> bool {
        self.status == Some(0)
    }

    pub fn stderr_str(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }

    pub fn stdout_str(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    /// Fail unless git exited zero, mapping stderr onto a typed error.
    pub fn ok(self) -> Result<Self> {
        if self.success() {
            Ok(self)
        } else {
            Err(classify(&self.command, self.status, &self.stderr_str()))
        }
    }

    /// Accept the listed non-zero exit codes as success. Git uses exit code 1
    /// for "merge produced conflicts", which is an outcome rather than a
    /// failure.
    pub fn ok_with(self, allowed: &[i32]) -> Result<Self> {
        match self.status {
            Some(code) if code == 0 || allowed.contains(&code) => Ok(self),
            status => Err(classify(&self.command, status, &self.stderr_str())),
        }
    }

    pub fn trimmed_stdout(&self) -> String {
        let s = self.stdout_str();
        s.trim_end().to_string()
    }

    /// Split NUL-separated records, dropping the trailing empty one.
    pub fn nul_records(&self) -> Vec<&[u8]> {
        let mut out: Vec<&[u8]> = self.stdout.split(|b| *b == 0).collect();
        if out.last().is_some_and(|r| r.is_empty()) {
            out.pop();
        }
        out
    }
}

/// Spawns git processes. Cheap to clone.
#[derive(Debug, Clone)]
pub struct GitRunner {
    locator: GitLocator,
}

impl GitRunner {
    pub fn new(locator: GitLocator) -> Self {
        Self { locator }
    }

    pub fn locator(&self) -> &GitLocator {
        &self.locator
    }

    pub async fn run(&self, spec: CommandSpec) -> Result<Output> {
        let started = Instant::now();
        let command_line = spec.display();
        let mut cmd = tokio::process::Command::new(self.locator.path());
        cmd.current_dir(&spec.cwd);
        cmd.kill_on_drop(true);
        hide_console(&mut cmd);

        // `-c` overrides beat the user's config, unlike the equivalent env vars.
        cmd.args(global_config(spec.kind));
        cmd.args(&spec.args);
        configure_env(&mut cmd, spec.kind);

        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        cmd.stdin(if spec.stdin.is_some() {
            Stdio::piped()
        } else {
            // Never inherit: a git waiting on stdin would hang forever.
            Stdio::null()
        });

        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                GitError::GitNotFound {
                    searched: vec![self.locator.path().display().to_string()],
                }
            } else {
                GitError::io(e)
            }
        })?;

        if let Some(bytes) = spec.stdin {
            use tokio::io::AsyncWriteExt;
            let mut sink = child
                .stdin
                .take()
                .ok_or_else(|| GitError::io("stdin was not piped"))?;
            sink.write_all(&bytes).await?;
            sink.shutdown().await?;
            // Dropping closes the pipe, which git waits for.
            drop(sink);
        }

        let mut stdout_pipe = child
            .stdout
            .take()
            .ok_or_else(|| GitError::io("stdout was not piped"))?;
        let stderr_pipe = child
            .stderr
            .take()
            .ok_or_else(|| GitError::io("stderr was not piped"))?;

        let stdout_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            let _ = stdout_pipe.read_to_end(&mut buf).await;
            buf
        });
        let sink = spec.progress.clone();
        let stderr_task = tokio::spawn(async move { progress::drain(stderr_pipe, sink).await });

        let timeout = spec.timeout.or_else(|| spec.kind.default_timeout());
        let status = wait_for(&mut child, timeout, spec.cancel.clone(), &command_line).await;

        let stdout = stdout_task.await.unwrap_or_default();
        let stderr = stderr_task.await.unwrap_or_default();
        let status = status?;

        let output = Output {
            status,
            stdout,
            stderr,
            duration: started.elapsed(),
            command: command_line.clone(),
        };
        tracing::debug!(
            command = %command_line,
            exit = ?output.status,
            ms = output.duration.as_millis(),
            "git"
        );
        Ok(output)
    }

    /// Convenience for the very common "run and take trimmed stdout" case.
    pub async fn stdout_line(&self, spec: CommandSpec) -> Result<String> {
        Ok(self.run(spec).await?.ok()?.trimmed_stdout())
    }
}

async fn wait_for(
    child: &mut tokio::process::Child,
    timeout: Option<Duration>,
    cancel: Option<CancellationToken>,
    display: &str,
) -> Result<Option<i32>> {
    let cancelled = async {
        match &cancel {
            Some(token) => token.cancelled().await,
            None => std::future::pending().await,
        }
    };
    let expired = async {
        match timeout {
            Some(d) => tokio::time::sleep(d).await,
            None => std::future::pending().await,
        }
    };

    tokio::select! {
        status = child.wait() => Ok(status?.code()),
        _ = cancelled => {
            kill_tree(child).await;
            Err(GitError::Cancelled)
        }
        _ = expired => {
            kill_tree(child).await;
            Err(GitError::Timeout {
                command: display.to_string(),
                seconds: timeout.map(|d| d.as_secs()).unwrap_or_default(),
            })
        }
    }
}

/// Killing `git.exe` alone leaves its helpers (git-remote-https, ssh, the
/// credential manager) running, so take the whole tree down on Windows.
async fn kill_tree(child: &mut tokio::process::Child) {
    #[cfg(windows)]
    if let Some(pid) = child.id() {
        let mut kill = tokio::process::Command::new("taskkill");
        kill.args(["/PID", &pid.to_string(), "/T", "/F"]);
        hide_console(&mut kill);
        kill.stdout(Stdio::null());
        kill.stderr(Stdio::null());
        let _ = kill.status().await;
    }
    let _ = child.start_kill();
    let _ = child.wait().await;
}

fn global_config(kind: CommandKind) -> Vec<&'static str> {
    let mut args = vec![
        "-c",
        "color.ui=never",
        "-c",
        "core.quotePath=false",
        "-c",
        "core.pager=cat",
        "-c",
        "log.showSignature=false",
        "-c",
        "diff.noprefix=false",
        "-c",
        "diff.mnemonicPrefix=false",
        "-c",
        "advice.detachedHead=false",
    ];
    if kind == CommandKind::ReadOnly {
        // Keeps a read from writing the index, so it can never race a write.
        args.push("--no-optional-locks");
    }
    args
}

fn configure_env(cmd: &mut tokio::process::Command, kind: CommandKind) {
    // No command may ever wait for a human on a terminal we do not have.
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("GIT_EDITOR", "true");
    cmd.env("GIT_SEQUENCE_EDITOR", "true");
    cmd.env("GIT_PAGER", "cat");
    // Parsers key on English messages; Git for Windows ships translations.
    cmd.env("LC_ALL", "C");
    cmd.env("LANG", "C");
    cmd.env("GIT_FLUSH", "1");
    if kind == CommandKind::ReadOnly {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    // A stray value inherited from a hook environment would silently retarget
    // every command at the wrong repository.
    cmd.env_remove("GIT_DIR");
    cmd.env_remove("GIT_WORK_TREE");
    cmd.env_remove("GIT_INDEX_FILE");
    cmd.env_remove("GIT_OBJECT_DIRECTORY");
}

/// Repo-relative paths as git prints them, for display and for arguments.
pub fn to_git_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}
