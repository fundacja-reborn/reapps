//! Overdue-backup reminder for the desktop shells: the counterpart of
//! `@capacitor/local-notifications` on the phones.
//!
//! The automated backup of an app runs only while the app is open, so a user
//! who stops opening the app silently stops getting backups. The page plans up
//! to two "open the app" reminders after every backup run; this module hands
//! them to the system through the notification core ([`crate::notifications`]),
//! which delivers them even when the app is not running. Clicking one opens
//! the app. The permission and the way to System Settings are the shared
//! `notifications_*` commands.
//!
//! The surface is deliberately narrow (D2 principle): the identifiers are the
//! shell's own ([`Identifiers`], from [`crate::shell::ShellSpec`]), so the page
//! can only replace or cancel these two reminders, never post or remove any
//! other notification. Title and body are bounded plain text (the page sends
//! static, localized copy - never user data). Without a notification center
//! (the bare binary of `cargo tauri dev`, Windows until D5) nothing is planned
//! and nothing fails.

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::notifications::{self, Planned};
use crate::usable_text;

/// How many reminders an app plans at most (the first nudge and the
/// long-absence follow-up).
pub const MAX_REMINDERS: usize = 2;

/// The identifiers an app plans its backup reminders under, in the app's own
/// namespace of the notification center (`eu.reapps.<app>.backup-reminder.N`):
/// rescheduling replaces, never accumulates. Fixed per app and never taken
/// from the page. [`crate::shell::builder`] manages them as Tauri state from
/// the shell's [`crate::shell::ShellSpec`].
///
/// They must stay the same across versions of an app: a reminder planned by an
/// earlier version is replaced or cancelled only under the identifier it was
/// planned with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Identifiers(pub [&'static str; MAX_REMINDERS]);

impl Identifiers {
    /// Whether these can name an app's reminders: each one is in the reverse
    /// domain form the notification center expects (ASCII letters, digits,
    /// `.` and `-`), and the two differ.
    pub fn check(&self) -> Result<(), &'static str> {
        let [first, second] = self.0;
        if first == second {
            return Err("the two backup reminders share one identifier");
        }
        let well_formed = |id: &str| {
            !id.is_empty()
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        };
        if !well_formed(first) || !well_formed(second) {
            return Err("a backup reminder identifier is empty or has other characters");
        }
        Ok(())
    }
}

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

/// The identifiers of this app's reminders, or `None` in a shell that was not
/// built with [`crate::shell::builder`] (no state, so nothing of its own to
/// plan or cancel).
fn identifiers<R: Runtime>(app: &AppHandle<R>) -> Option<Identifiers> {
    app.try_state::<Identifiers>().map(|state| *state.inner())
}

/// Turn the page's epoch-millisecond times into delays for the system, under
/// the app's `identifiers` in order.
///
/// At most two, each in the future and within [`MAX_DELAY_SECS`]. With
/// `test_secs` (debug builds) the reminders fire that many seconds apart from
/// now instead.
fn plan(
    identifiers: Identifiers,
    at_ms: &[f64],
    now_ms: f64,
    test_secs: Option<f64>,
) -> Result<Vec<Delay>, ReminderError> {
    if at_ms.len() > identifiers.0.len() {
        return Err(INVALID_REQUEST);
    }
    at_ms
        .iter()
        .zip(identifiers.0)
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
pub async fn backup_reminder_schedule<R: Runtime>(
    app: AppHandle<R>,
    at: Vec<f64>,
    title: String,
    body: String,
) -> Result<(), ReminderError> {
    let identifiers = identifiers(&app).ok_or(INVALID_REQUEST)?;
    let delays = plan(identifiers, &at, now_ms(), test_delay())?;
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
        notifications::replace_pending(&identifiers.0, &planned).map_err(|_| SCHEDULE_FAILED)
    })
    .await
    .map_err(|_| INVALID_REQUEST)?
}

/// Drop the pending reminders (backup turned off, logout). Never fails.
#[tauri::command]
pub async fn backup_reminder_cancel<R: Runtime>(app: AppHandle<R>) {
    let Some(identifiers) = identifiers(&app) else {
        return;
    };
    let _ =
        tauri::async_runtime::spawn_blocking(move || notifications::remove_pending(&identifiers.0))
            .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_800_000_000_000.0;
    const HOUR_MS: f64 = 3_600_000.0;

    /// An app's identifiers, as its shell declares them.
    const IDS: Identifiers = Identifiers([
        "eu.reapps.example.backup-reminder.1",
        "eu.reapps.example.backup-reminder.2",
    ]);

    #[test]
    fn plans_delays_from_now_with_the_shell_identifiers() {
        let planned = plan(IDS, &[NOW + HOUR_MS, NOW + 3.0 * HOUR_MS], NOW, None).unwrap();
        assert_eq!(
            planned,
            vec![
                Delay {
                    identifier: IDS.0[0],
                    delay_secs: 3600.0
                },
                Delay {
                    identifier: IDS.0[1],
                    delay_secs: 10_800.0
                },
            ]
        );
    }

    #[test]
    fn each_app_plans_under_its_own_identifiers() {
        let other = Identifiers([
            "eu.reapps.other.backup-reminder.1",
            "eu.reapps.other.backup-reminder.2",
        ]);
        let planned = plan(other, &[NOW + HOUR_MS], NOW, None).unwrap();
        assert_eq!(planned[0].identifier, "eu.reapps.other.backup-reminder.1");
    }

    #[test]
    fn identifiers_are_two_different_plain_names() {
        assert_eq!(IDS.check(), Ok(()));
        assert!(Identifiers(["eu.reapps.a.1", "eu.reapps.a.1"])
            .check()
            .is_err());
        assert!(Identifiers(["", "eu.reapps.a.2"]).check().is_err());
        assert!(Identifiers(["eu.reapps.a.1", "eu reapps"]).check().is_err());
        assert!(Identifiers(["eu.reapps.a/1", "eu.reapps.a.2"])
            .check()
            .is_err());
    }

    #[test]
    fn empty_plan_is_valid() {
        assert_eq!(plan(IDS, &[], NOW, None), Ok(vec![]));
    }

    #[test]
    fn rejects_more_than_two_past_far_or_invalid_times() {
        let hour = NOW + HOUR_MS;
        assert_eq!(
            plan(IDS, &[hour, hour, hour], NOW, None),
            Err(INVALID_REQUEST)
        );
        assert_eq!(plan(IDS, &[NOW - 1.0], NOW, None), Err(INVALID_REQUEST));
        assert_eq!(plan(IDS, &[NOW + 500.0], NOW, None), Err(INVALID_REQUEST));
        assert_eq!(
            plan(IDS, &[NOW + (MAX_DELAY_SECS + 1.0) * 1000.0], NOW, None),
            Err(INVALID_REQUEST)
        );
        assert_eq!(plan(IDS, &[f64::NAN], NOW, None), Err(INVALID_REQUEST));
        assert_eq!(plan(IDS, &[f64::INFINITY], NOW, None), Err(INVALID_REQUEST));
    }

    #[test]
    fn test_delay_spaces_the_reminders_from_now() {
        let far = NOW + 100.0 * HOUR_MS;
        let planned = plan(IDS, &[far, far + HOUR_MS], NOW, Some(15.0)).unwrap();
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
