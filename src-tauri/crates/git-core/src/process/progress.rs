//! Parsing git's progress reporting.
//!
//! With `--progress`, git writes phase lines to stderr and updates them in
//! place with a carriage return rather than a newline, so the stream has to be
//! split on both. Lines look like:
//!
//! ```text
//! Enumerating objects: 1234, done.
//! Counting objects:  45% (450/1000)
//! Receiving objects:  45% (450/1000), 1.20 MiB | 500.00 KiB/s
//! remote: Compressing objects:  80% (8/10)
//! ```

use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;

/// One parsed progress line.
#[derive(Debug, Clone, PartialEq)]
pub struct ProgressUpdate {
    pub phase: String,
    pub percent: Option<u8>,
    pub current: Option<u64>,
    pub total: Option<u64>,
    /// Weighted progress across the phases of the whole operation.
    pub overall: Option<u8>,
    pub message: Option<String>,
    /// True when the line is a bare message rather than a progress report.
    pub is_message: bool,
}

/// Where parsed updates go. The app crate plugs a Tauri event emitter in here;
/// git-core itself stays free of any UI dependency.
#[derive(Clone)]
pub struct ProgressSink(Arc<dyn Fn(ProgressUpdate) + Send + Sync>);

impl ProgressSink {
    pub fn new(f: impl Fn(ProgressUpdate) + Send + Sync + 'static) -> Self {
        Self(Arc::new(f))
    }

    pub fn emit(&self, update: ProgressUpdate) {
        (self.0)(update)
    }
}

impl std::fmt::Debug for ProgressSink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ProgressSink")
    }
}

/// Phases carry very different amounts of wall-clock time, so a naive
/// per-phase percentage jumps around. These weights turn them into one
/// monotonic number. Remote-side phases are cheap for us and weighted low.
fn phase_weight(phase: &str) -> Option<(f32, f32)> {
    // (offset, span) within the 0..1 overall range.
    let p = phase.to_ascii_lowercase();
    if p.contains("enumerating") || p.contains("counting") {
        Some((0.0, 0.05))
    } else if p.contains("compressing") {
        Some((0.05, 0.15))
    } else if p.contains("receiving") || p.contains("writing") {
        Some((0.20, 0.60))
    } else if p.contains("resolving") {
        Some((0.80, 0.15))
    } else if p.contains("updating files") || p.contains("checking out") {
        Some((0.95, 0.05))
    } else {
        None
    }
}

/// Parse one progress line. Returns `None` for lines that carry no information.
pub fn parse_line(raw: &str) -> Option<ProgressUpdate> {
    let line = raw.trim_end_matches(['\r', '\n']).trim();
    if line.is_empty() {
        return None;
    }

    // Server-side progress is prefixed; the payload has the same shape.
    let (line, from_remote) = match line.strip_prefix("remote:") {
        Some(rest) => (rest.trim(), true),
        None => (line, false),
    };
    if line.is_empty() {
        return None;
    }

    let Some(colon) = line.find(':') else {
        return Some(ProgressUpdate {
            phase: String::new(),
            percent: None,
            current: None,
            total: None,
            overall: None,
            message: Some(line.to_string()),
            is_message: true,
        });
    };

    let phase = line[..colon].trim().to_string();
    let rest = line[colon + 1..].trim();

    let percent = rest.find('%').and_then(|idx| {
        let digits: String = rest[..idx]
            .chars()
            .rev()
            .take_while(char::is_ascii_digit)
            .collect();
        digits.chars().rev().collect::<String>().parse::<u8>().ok()
    });

    let (current, total) = parse_counts(rest);

    // A phase line with neither a percentage nor counts is really a message.
    if percent.is_none() && current.is_none() {
        return Some(ProgressUpdate {
            phase,
            percent: None,
            current: None,
            total: None,
            overall: None,
            message: Some(rest.to_string()),
            is_message: true,
        });
    }

    let effective = percent.or_else(|| match (current, total) {
        (Some(c), Some(t)) if t > 0 => Some(((c * 100 / t).min(100)) as u8),
        _ => None,
    });

    // Remote phases should not drive the bar backwards once we start receiving.
    let overall = if from_remote {
        None
    } else {
        phase_weight(&phase).zip(effective).map(|((off, span), pct)| {
            ((off + span * (pct as f32 / 100.0)) * 100.0).round().min(100.0) as u8
        })
    };

    Some(ProgressUpdate {
        phase,
        percent: effective,
        current,
        total,
        overall,
        message: None,
        is_message: false,
    })
}

fn parse_counts(rest: &str) -> (Option<u64>, Option<u64>) {
    let Some(open) = rest.find('(') else {
        return (None, None);
    };
    let Some(close) = rest[open..].find(')') else {
        return (None, None);
    };
    let inner = &rest[open + 1..open + close];
    let mut parts = inner.split('/');
    let current = parts.next().and_then(|p| p.trim().parse().ok());
    let total = parts.next().and_then(|p| p.trim().parse().ok());
    (current, total)
}

/// Read stderr to completion, forwarding progress to `sink` as it arrives and
/// returning the full raw bytes for error reporting.
pub(crate) async fn drain<R>(mut reader: R, sink: Option<ProgressSink>) -> Vec<u8>
where
    R: AsyncReadExt + Unpin + Send + 'static,
{
    const THROTTLE: Duration = Duration::from_millis(50);

    let mut all = Vec::new();
    let mut pending = Vec::new();
    let mut buf = [0u8; 4096];
    let mut last_emit = Instant::now() - THROTTLE;
    let mut last_percent: Option<u8> = None;

    loop {
        let read = match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        all.extend_from_slice(&buf[..read]);

        let Some(sink) = sink.as_ref() else {
            continue;
        };

        for &byte in &buf[..read] {
            if byte == b'\r' || byte == b'\n' {
                if !pending.is_empty() {
                    let text = String::from_utf8_lossy(&pending).into_owned();
                    pending.clear();
                    if let Some(update) = parse_line(&text) {
                        // Messages always pass; progress ticks are throttled
                        // unless the percentage actually moved to 100.
                        let complete = update.percent == Some(100);
                        let changed = update.percent != last_percent;
                        if update.is_message
                            || complete
                            || (changed && last_emit.elapsed() >= THROTTLE)
                        {
                            if !update.is_message {
                                last_percent = update.percent;
                            }
                            last_emit = Instant::now();
                            sink.emit(update);
                        }
                    }
                }
            } else {
                pending.push(byte);
            }
        }
    }

    if let (Some(sink), false) = (sink.as_ref(), pending.is_empty()) {
        let text = String::from_utf8_lossy(&pending).into_owned();
        if let Some(update) = parse_line(&text) {
            sink.emit(update);
        }
    }

    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_percentage_and_counts() {
        let u = parse_line("Receiving objects:  45% (450/1000), 1.20 MiB | 500.00 KiB/s").unwrap();
        assert_eq!(u.phase, "Receiving objects");
        assert_eq!(u.percent, Some(45));
        assert_eq!(u.current, Some(450));
        assert_eq!(u.total, Some(1000));
        assert!(!u.is_message);
        // 0.20 + 0.60 * 0.45 = 0.47
        assert_eq!(u.overall, Some(47));
    }

    #[test]
    fn treats_done_lines_as_messages() {
        let u = parse_line("Enumerating objects: 1234, done.").unwrap();
        assert!(u.is_message);
        assert_eq!(u.phase, "Enumerating objects");
    }

    #[test]
    fn strips_the_remote_prefix_but_keeps_it_out_of_the_overall_bar() {
        let u = parse_line("remote: Compressing objects:  80% (8/10)").unwrap();
        assert_eq!(u.phase, "Compressing objects");
        assert_eq!(u.percent, Some(80));
        assert_eq!(u.overall, None);
    }

    #[test]
    fn ignores_blank_lines() {
        assert!(parse_line("").is_none());
        assert!(parse_line("   \r").is_none());
    }

    #[test]
    fn falls_back_to_counts_when_no_percentage_is_printed() {
        let u = parse_line("Resolving deltas: (30/60)").unwrap();
        assert_eq!(u.percent, Some(50));
    }
}
