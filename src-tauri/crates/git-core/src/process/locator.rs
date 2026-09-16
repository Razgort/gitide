//! Locating the system `git` executable and validating its version.

use crate::error::{GitError, Result};
use std::path::{Path, PathBuf};

/// Minimum version we rely on: `git fetch --porcelain` landed in 2.41.
const REQUIRED: (u32, u32) = (2, 41);

#[derive(Debug, Clone)]
pub struct GitLocator {
    path: PathBuf,
    version: String,
    major_minor: (u32, u32),
}

impl GitLocator {
    /// Resolve git from an explicit override, then `PATH`, then the well-known
    /// Git for Windows install locations.
    pub async fn discover(explicit: Option<PathBuf>) -> Result<Self> {
        let mut searched = Vec::new();
        for candidate in Self::candidates(explicit) {
            searched.push(candidate.display().to_string());
            if let Some(found) = Self::probe(&candidate).await {
                return Ok(found);
            }
        }
        Err(GitError::GitNotFound { searched })
    }

    fn candidates(explicit: Option<PathBuf>) -> Vec<PathBuf> {
        let mut out = Vec::new();
        if let Some(p) = explicit {
            out.push(p);
        }
        out.push(PathBuf::from("git"));
        for var in ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"] {
            if let Ok(base) = std::env::var(var) {
                out.push(Path::new(&base).join("Git").join("cmd").join("git.exe"));
                out.push(
                    Path::new(&base)
                        .join("Programs")
                        .join("Git")
                        .join("cmd")
                        .join("git.exe"),
                );
            }
        }
        out
    }

    async fn probe(path: &Path) -> Option<Self> {
        let mut cmd = tokio::process::Command::new(path);
        cmd.arg("--version");
        super::hide_console(&mut cmd);
        let out = cmd.output().await.ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let version = text.trim().strip_prefix("git version ")?.to_string();
        let major_minor = parse_major_minor(&version)?;
        Some(Self {
            path: path.to_path_buf(),
            version,
            major_minor,
        })
    }

    pub fn require_supported(&self) -> Result<()> {
        if self.major_minor < REQUIRED {
            return Err(GitError::GitTooOld {
                found: self.version.clone(),
                required: format!("{}.{}", REQUIRED.0, REQUIRED.1),
            });
        }
        Ok(())
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn version(&self) -> &str {
        &self.version
    }
}

fn parse_major_minor(version: &str) -> Option<(u32, u32)> {
    let mut parts = version.split(['.', '-', ' ']);
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    Some((major, minor))
}

#[cfg(test)]
mod tests {
    use super::parse_major_minor;

    #[test]
    fn parses_windows_version_strings() {
        assert_eq!(parse_major_minor("2.54.0.windows.1"), Some((2, 54)));
        assert_eq!(parse_major_minor("2.41.0"), Some((2, 41)));
        assert_eq!(parse_major_minor("nonsense"), None);
    }
}
