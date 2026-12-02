//! Overdue-backup reminder for the desktop shell: the counterpart of
//! `@capacitor/local-notifications` on the phones.
//!
//! The automated backup runs only while the app is open (`src/lib/services/
//! auto-backup/`), so a user who stops opening the app silently stops getting
//! backups. The page plans up to two "open the app" reminders after every
//! backup run (`reminder.ts`); this module hands them to the system through
//! the shared notification core (`reborn_desktop::notifications`), which
//! delivers them even when the app is not running. Clicking one opens the app.
//! The permission and the way to System Settings are the shared
//! `notifications_*` commands.
//!
//! The surface is deliberately narrow (D2 principle): the identifiers are the
//! shell's own, so the page can only replace or cancel these two reminders,
//! never post or remove any other notification. Title and body are bounded
//! plain text (the page sends static, localized copy - never note data).
//! Without a notification center (the bare binary of `cargo tauri dev`,
//! Windows until D5) nothing is planned and nothing fails.

use reborn_desktop::notifications::{self, Planned};
use reborn_desktop::usable_text;
use serde::Serialize;

/// The shell's own identifiers: rescheduling replaces, never accumulates.
const IDENTIFIERS: [&str; 2] = [
    "eu.reapps.notes.backup-reminder.1",
    "eu.reapps.notes.backup-reminder.2",
];

/// Longest title or body accepted from the page.
const MAX_TEXT_CHARS: usize = 200;

/// The furthest a reminder may be planned (the page plans days, not years).
const MAX_DELAY_SECS: f64 = 400.0 * 24.0 * 60.0 * 60.0;

/// Debug builds only: fire the reminders this many seconds apart from now,
/// whatever the page planned, so a smoke test does not wait for hours.
#[cfg(debug_assertions)]
const TEST_DELAY_ENV: &str = "REBORN_BACKUP_REMINDER_TEST_SECS";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct ReminderError {
    code: &'static str,
}

const INVALID_REQUEST: ReminderError = ReminderError {
    code: "invalidRequest",
};
const SCHEDULE_FAILED: ReminderError = ReminderError {
    code: "scheduleFailed",
};

/// One reminder for the system: its identifier and the delay from now.
#[derive(Clone, Debug, PartialEq)]
struct Delay {
    identifier: &'static str,
    delay_secs: f64,
}

/// Turn the page's epoch-millisecond times into delays for the system.
///
/// At most two, each in the future and within [`MAX_DELAY_SECS`]. With
/// `test_secs` (debug builds) the reminders fire that many seconds apart from
/// now instead.
fn plan(at_ms: &[f64], now_ms: f64, test_secs: Option<f64>) -> Result<Vec<Delay>, ReminderError> {
    if at_ms.len() > IDENTIFIERS.len() {
        return Err(INVALID_REQUEST);
    }
    at_ms
        .iter()
        .zip(IDENTIFIERS)
        .enumerate()
        .map(|(index, (&at, identifier))| {
            if !at.is_finite() {
                return Err(INVALID_REQUEST);
            }
            let delay_secs = match test_secs {
                Some(step) => step * (index as f64 + 1.0),
                None => (at - now_ms) / 1000.0,
            };
            // The system rejects a zero interval with an exception.
            if !(1.0..=MAX_DELAY_SECS).contains(&delay_secs) {
                return Err(INVALID_REQUEST);
            }
            Ok(Delay {
                identifier,
                delay_secs,
            })
        })
        .collect()
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

#[cfg(debug_assertions)]
fn test_delay() -> Option<f64> {
    std::env::var(TEST_DELAY_ENV)
        .ok()?
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|secs| secs.is_finite() && *secs >= 1.0)
}

#[cfg(not(debug_assertions))]
fn test_delay() -> Option<f64> {
    None
}

/// Replace the pending reminders with these: `at` in epoch milliseconds (one
/// or two), the same title and body for each. Without the permission nothing
/// is planned and no error is raised - the reminders are best effort.
#[tauri::command]
pub async fn backup_reminder_schedule(
    at: Vec<f64>,
    title: String,
    body: String,
) -> Result<(), ReminderError> {
    let delays = plan(&at, now_ms(), test_delay())?;
    let title = usable_text(&title, MAX_TEXT_CHARS)
        .ok_or(INVALID_REQUEST)?
        .to_owned();
    let body = usable_text(&body, MAX_TEXT_CHARS)
        .ok_or(INVALID_REQUEST)?
        .to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let planned: Vec<Planned> = delays
            .iter()
            .map(|delay| Planned {
                identifier: delay.identifier,
                title: &title,
                body: &body,
                delay_secs: delay.delay_secs,
            })
            .collect();
        notifications::replace_pending(&IDENTIFIERS, &planned).map_err(|_| SCHEDULE_FAILED)
    })
    .await
    .map_err(|_| INVALID_REQUEST)?
}

/// Drop the pending reminders (backup turned off, logout). Never fails.
#[tauri::command]
pub async fn backup_reminder_cancel() {
    let _ =
        tauri::async_runtime::spawn_blocking(|| notifications::remove_pending(&IDENTIFIERS)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_800_000_000_000.0;
    const HOUR_MS: f64 = 3_600_000.0;

    #[test]
    fn plans_delays_from_now_with_the_shell_identifiers() {
        let planned = plan(&[NOW + HOUR_MS, NOW + 3.0 * HOUR_MS], NOW, None).unwrap();
        assert_eq!(
            planned,
            vec![
                Delay {
                    identifier: IDENTIFIERS[0],
                    delay_secs: 3600.0
                },
                Delay {
                    identifier: IDENTIFIERS[1],
                    delay_secs: 10_800.0
                },
            ]
        );
    }

    #[test]
    fn empty_plan_is_valid() {
        assert_eq!(plan(&[], NOW, None), Ok(vec![]));
    }

    #[test]
    fn rejects_more_than_two_past_far_or_invalid_times() {
        let hour = NOW + HOUR_MS;
        assert_eq!(plan(&[hour, hour, hour], NOW, None), Err(INVALID_REQUEST));
        assert_eq!(plan(&[NOW - 1.0], NOW, None), Err(INVALID_REQUEST));
        assert_eq!(plan(&[NOW + 500.0], NOW, None), Err(INVALID_REQUEST));
        assert_eq!(
            plan(&[NOW + (MAX_DELAY_SECS + 1.0) * 1000.0], NOW, None),
            Err(INVALID_REQUEST)
        );
        assert_eq!(plan(&[f64::NAN], NOW, None), Err(INVALID_REQUEST));
        assert_eq!(plan(&[f64::INFINITY], NOW, None), Err(INVALID_REQUEST));
    }

    #[test]
    fn test_delay_spaces_the_reminders_from_now() {
        let far = NOW + 100.0 * HOUR_MS;
        let planned = plan(&[far, far + HOUR_MS], NOW, Some(15.0)).unwrap();
        let delays: Vec<f64> = planned.iter().map(|p| p.delay_secs).collect();
        assert_eq!(delays, vec![15.0, 30.0]);
    }

    #[test]
    fn texts_are_trimmed_bounded_and_single_line() {
        assert_eq!(
            usable_text("  Automatic backup is due ", MAX_TEXT_CHARS),
            Some("Automatic backup is due")
        );
        assert_eq!(
            usable_text("حان موعد النسخ الاحتياطي", MAX_TEXT_CHARS),
            Some("حان موعد النسخ الاحتياطي")
        );
        assert_eq!(usable_text(" ", MAX_TEXT_CHARS), None);
        assert_eq!(
            usable_text(&"x".repeat(MAX_TEXT_CHARS + 1), MAX_TEXT_CHARS),
            None
        );
        assert_eq!(usable_text("line\nbreak", MAX_TEXT_CHARS), None);
    }

    #[test]
    fn errors_serialize_for_the_page() {
        assert_eq!(
            serde_json::to_value(INVALID_REQUEST).unwrap(),
            serde_json::json!({ "code": "invalidRequest" })
        );
        assert_eq!(
            serde_json::to_value(SCHEDULE_FAILED).unwrap(),
            serde_json::json!({ "code": "scheduleFailed" })
        );
    }
}
