//! Managing remotes.

use crate::error::Result;
use crate::repo::Repository;

pub async fn add(repo: &Repository, name: &str, url: &str) -> Result<()> {
    let _guard = repo.write_lock().await;
    repo.runner()
        .run(repo.write().args(["remote", "add", name, url]))
        .await?
        .ok()?;
    Ok(())
}

pub async fn remove(repo: &Repository, name: &str) -> Result<()> {
    let _guard = repo.write_lock().await;
    repo.runner()
        .run(repo.write().args(["remote", "remove", name]))
        .await?
        .ok()?;
    Ok(())
}

pub async fn rename(repo: &Repository, old: &str, new: &str) -> Result<()> {
    let _guard = repo.write_lock().await;
    repo.runner()
        .run(repo.write().args(["remote", "rename", old, new]))
        .await?
        .ok()?;
    Ok(())
}

/// Change a remote's URL. `push` targets the push URL, which repositories
/// with a read-only mirror keep separate from the fetch one.
pub async fn set_url(repo: &Repository, name: &str, url: &str, push: bool) -> Result<()> {
    let _guard = repo.write_lock().await;
    let mut args: Vec<String> = vec!["remote".into(), "set-url".into()];
    if push {
        args.push("--push".into());
    }
    args.push(name.to_string());
    args.push(url.to_string());
    repo.runner().run(repo.write().args(args)).await?.ok()?;
    Ok(())
}
