//! Task reminders on the Mac: the counterpart of `@capacitor/local-notifications`
//! in the phone shells (`src/lib/services/native-reminders.ts`).
//!
//! The page plans the nearest reminders from the tasks it has decrypted (the
//! same `planTaskReminders` as on the phones) and hands them to the system
//! through the shared notification core (`reborn_desktop::notifications`),
//! which delivers them while the app is closed and after a restart. The server
//! learns nothing.
//!
//! Content (decision B of the re/task macOS plan, 2026-12-05): macOS keeps
//! pending and delivered notifications in the database of its `usernoted`
//! daemon (`~/Library/Group Containers/group.com.apple.usernoted/db2/db`),
//! which Time Machine backs up. So a reminder carries no task title: the page
//! sends one generic title ("Task reminder") and, per reminder, the time text
//! the phones put in the body. The title appears only in the app, after a
//! click. This module cannot tell a title from a time, so the rule is kept on
//! the page (`desktop-reminders.ts`, with its spec).
//!
//! Identifiers: `eu.reapps.task.reminder.<key>`, where `<key>` is a random
//! token the page keeps per task on this Mac (its webview data, outside Time
//! Machine). Stable per task, as the phones' ids, so a re-plan replaces the
//! task's own reminder; random, so the system's database does not link a
//! reminder time to a task id the server knows. A click hands the key back to
//! the page, which opens the task. The page only ever names the key, inside
//! this namespace: it cannot reach any other notification.
//!
//! Commands:
//! - `task_reminders_schedule`: replace every pending reminder with these (at
//!   most [`MAX_PLANNED`]: macOS, like iOS, keeps 64 per app);
//! - `task_reminders_show_now`: one reminder right away (its time passed while
//!   the task was saved) or the test notification of Settings;
//! - `task_reminders_cancel`: drop every pending reminder (logout, data wipe);
//! - `task_reminders_take_tap`: the key of the reminder the user clicked, once.
//!   A click emits [`TAP_EVENT`] too, but the page may not be listening yet
//!   (the click started the app), so it always takes the key here.
//!
//! The permission and the way to System Settings are the shared
//! `notifications_*` commands. Without a notification center (the bare binary
//! of `cargo tauri dev`) nothing is planned and nothing fails.

use std::sync::Mutex;

use reborn_desktop::notifications::{self, Planned};
use reborn_desktop::usable_text;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime};

/// The namespace of this app's task reminders in the notification center.
/// The overdue-backup reminders (`BACKUP_REMINDERS` in lib.rs) are outside
/// it.
pub(crate) const PREFIX: &str = "eu.reapps.task.reminder.";

/// Most reminders planned at once: `MAX_PLANNED_REMINDERS` of
/// `native-reminders.ts` (the system keeps 64 per app).
pub const MAX_PLANNED: usize = 60;

/// Longest key the page may give a reminder.
const MAX_KEY_CHARS: usize = 32;

/// Longest title or body accepted from the page.
const MAX_TEXT_CHARS: usize = 200;

/// The furthest a reminder may be planned (the page plans up to a year).
const MAX_DELAY_SECS: f64 = 400.0 * 24.0 * 60.0 * 60.0;

/// A reminder this many seconds past due when it reaches the shell (the page
/// planned it a moment ago, when it was still ahead) fires right away; an
/// older one is a bad request.
const LATE_GRACE_SECS: f64 = 60.0;

/// Shortest delay the system accepts (it rejects zero with an exception).
const MIN_DELAY_SECS: f64 = 1.0;

/// Event for the page: the user clicked a reminder (take its key with
/// `task_reminders_take_tap`).
pub const TAP_EVENT: &str = "task-reminder:tap";

/// Debug builds only: fire the planned reminders this many seconds apart from
/// now, whatever their times, so a smoke test does not wait for hours.
#[cfg(debug_assertions)]
const TEST_DELAY_ENV: &str = "REBORN_TASK_REMINDER_TEST_SECS";

/// The key of the reminder clicked last, until the page takes it.
static TAPPED: Mutex<Option<String>> = Mutex::new(None);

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

/// One reminder from the page: its key, when it fires (epoch milliseconds)
/// and its body (the time text; the title is shared).
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Reminder {
    key: String,
    at: f64,
    body: String,
}

/// A reminder ready for the system.
#[derive(Clone, Debug, PartialEq)]
struct Scheduled {
    identifier: String,
    body: String,
    delay_secs: f64,
}

/// A key is the page's random token: lowercase letters and digits only, so an
/// identifier never leaves the namespace.
fn valid_key(key: &str) -> bool {
    (1..=MAX_KEY_CHARS).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn identifier(key: &str) -> String {
    format!("{PREFIX}{key}")
}

/// The key of one of this app's reminders, from the identifier the system
/// reports on a click. `None` for anything else (the test notification has a
/// key too; the page simply knows no task for it).
fn key_of(identifier: &str) -> Option<&str> {
    identifier.strip_prefix(PREFIX).filter(|key| valid_key(key))
}

/// Turn the page's reminders into requests for the system.
///
/// At most [`MAX_PLANNED`], each with a valid unique key, a time within
/// [`MAX_DELAY_SECS`] (or at most [`LATE_GRACE_SECS`] past, then it fires
/// now) and a usable body. With `test_secs` (debug builds) they fire that many
/// seconds apart from now instead.
fn plan(
    reminders: &[Reminder],
    now_ms: f64,
    test_secs: Option<f64>,
) -> Result<Vec<Scheduled>, ReminderError> {
    if reminders.len() > MAX_PLANNED {
        return Err(INVALID_REQUEST);
    }
    let mut scheduled: Vec<Scheduled> = Vec::with_capacity(reminders.len());
    for (index, reminder) in reminders.iter().enumerate() {
        if !valid_key(&reminder.key) || !reminder.at.is_finite() {
            return Err(INVALID_REQUEST);
        }
        let identifier = identifier(&reminder.key);
        if scheduled.iter().any(|s| s.identifier == identifier) {
            return Err(INVALID_REQUEST);
        }
        let delay_secs = match test_secs {
            Some(step) => step * (index as f64 + 1.0),
            None => (reminder.at - now_ms) / 1000.0,
        };
        if delay_secs < -LATE_GRACE_SECS || delay_secs > MAX_DELAY_SECS {
            return Err(INVALID_REQUEST);
        }
        let body = usable_text(&reminder.body, MAX_TEXT_CHARS).ok_or(INVALID_REQUEST)?;
        scheduled.push(Scheduled {
            identifier,
            body: body.to_owned(),
            delay_secs: delay_secs.max(MIN_DELAY_SECS),
        });
    }
    Ok(scheduled)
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
        .filter(|secs| secs.is_finite() && *secs >= MIN_DELAY_SECS)
}

#[cfg(not(debug_assertions))]
fn test_delay() -> Option<f64> {
    None
}

fn page_text(text: &str) -> Result<String, ReminderError> {
    usable_text(text, MAX_TEXT_CHARS)
        .map(str::to_owned)
        .ok_or(INVALID_REQUEST)
}

/// Replace every pending reminder with these, all under the same `title`.
/// Without the permission nothing is planned and no error is raised - the
/// reminders are best effort.
#[tauri::command]
pub async fn task_reminders_schedule(
    title: String,
    reminders: Vec<Reminder>,
) -> Result<(), ReminderError> {
    let title = page_text(&title)?;
    let scheduled = plan(&reminders, now_ms(), test_delay())?;
    tauri::async_runtime::spawn_blocking(move || {
        // Ours: whatever is pending in the namespace (an older plan) and the
        // new identifiers.
        let mut owned = notifications::pending_identifiers(PREFIX);
        owned.extend(scheduled.iter().map(|s| s.identifier.clone()));
        let owned: Vec<&str> = owned.iter().map(String::as_str).collect();
        let planned: Vec<Planned> = scheduled
            .iter()
            .map(|s| Planned {
                identifier: &s.identifier,
                title: &title,
                body: &s.body,
                delay_secs: s.delay_secs,
            })
            .collect();
        notifications::replace_pending(&owned, &planned).map_err(|_| SCHEDULE_FAILED)
    })
    .await
    .map_err(|_| INVALID_REQUEST)?
}

/// Show one reminder right away, under the key of its task (it replaces that
/// task's pending one). Without the permission nothing is shown.
#[tauri::command]
pub async fn task_reminders_show_now(
    key: String,
    title: String,
    body: String,
) -> Result<(), ReminderError> {
    if !valid_key(&key) {
        return Err(INVALID_REQUEST);
    }
    let identifier = identifier(&key);
    let title = page_text(&title)?;
    let body = page_text(&body)?;
    tauri::async_runtime::spawn_blocking(move || {
        notifications::show_now(&identifier, &title, &body).map_err(|_| SCHEDULE_FAILED)
    })
    .await
    .map_err(|_| INVALID_REQUEST)?
}

/// Drop every pending reminder and a click the page has not taken (logout,
/// data wipe). Never fails.
#[tauri::command]
pub async fn task_reminders_cancel() {
    take_tapped();
    let _ = tauri::async_runtime::spawn_blocking(|| {
        let owned = notifications::pending_identifiers(PREFIX);
        let owned: Vec<&str> = owned.iter().map(String::as_str).collect();
        notifications::remove_pending(&owned);
    })
    .await;
}

/// The key of the reminder the user clicked, once; `None` when there is none.
#[tauri::command]
pub fn task_reminders_take_tap() -> Option<String> {
    take_tapped()
}

fn take_tapped() -> Option<String> {
    TAPPED.lock().ok().and_then(|mut tapped| tapped.take())
}

fn remember_tap(identifier: &str) -> bool {
    let Some(key) = key_of(identifier) else {
        return false;
    };
    match TAPPED.lock() {
        Ok(mut tapped) => {
            *tapped = Some(key.to_owned());
            true
        }
        Err(_) => false,
    }
}

/// Show the reminders also while re/task is the active app, and report a
/// click to the page. Call from `setup`, so a click that started the app is
/// caught too.
pub fn observe<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    notifications::observe(move |identifier| {
        if remember_tap(identifier) {
            // Best effort: without a listener the page takes the key once it
            // is up.
            let _ = app.emit(TAP_EVENT, ());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_800_000_000_000.0;
    const HOUR_MS: f64 = 3_600_000.0;

    fn reminder(key: &str, at: f64) -> Reminder {
        Reminder {
            key: key.to_owned(),
            at,
            body: "You have a task scheduled for 14:30.".to_owned(),
        }
    }

    #[test]
    fn plans_delays_from_now_in_the_app_namespace() {
        let planned = plan(
            &[
                reminder("a1b2c3", NOW + HOUR_MS),
                reminder("d4e5f6", NOW + 3.0 * HOUR_MS),
            ],
            NOW,
            None,
        )
        .unwrap();
        assert_eq!(
            planned,
            vec![
                Scheduled {
                    identifier: "eu.reapps.task.reminder.a1b2c3".to_owned(),
                    body: "You have a task scheduled for 14:30.".to_owned(),
                    delay_secs: 3600.0
                },
                Scheduled {
                    identifier: "eu.reapps.task.reminder.d4e5f6".to_owned(),
                    body: "You have a task scheduled for 14:30.".to_owned(),
                    delay_secs: 10_800.0
                },
            ]
        );
    }

    #[test]
    fn an_empty_plan_is_valid() {
        assert_eq!(plan(&[], NOW, None), Ok(vec![]));
    }

    #[test]
    fn takes_at_most_the_planned_window() {
        let keys: Vec<String> = (0..=MAX_PLANNED).map(|i| format!("k{i}")).collect();
        let all: Vec<Reminder> = keys.iter().map(|k| reminder(k, NOW + HOUR_MS)).collect();
        assert_eq!(
            plan(&all[..MAX_PLANNED], NOW, None).unwrap().len(),
            MAX_PLANNED
        );
        assert_eq!(plan(&all, NOW, None), Err(INVALID_REQUEST));
    }

    #[test]
    fn a_reminder_just_due_fires_now_an_old_one_is_refused() {
        let planned = plan(&[reminder("a", NOW - 5_000.0)], NOW, None).unwrap();
        assert_eq!(planned[0].delay_secs, MIN_DELAY_SECS);
        let planned = plan(&[reminder("a", NOW + 200.0)], NOW, None).unwrap();
        assert_eq!(planned[0].delay_secs, MIN_DELAY_SECS);
        assert_eq!(
            plan(&[reminder("a", NOW - 61_000.0)], NOW, None),
            Err(INVALID_REQUEST)
        );
    }

    #[test]
    fn refuses_far_or_invalid_times() {
        assert_eq!(
            plan(
                &[reminder("a", NOW + (MAX_DELAY_SECS + 1.0) * 1000.0)],
                NOW,
                None
            ),
            Err(INVALID_REQUEST)
        );
        assert_eq!(
            plan(&[reminder("a", f64::NAN)], NOW, None),
            Err(INVALID_REQUEST)
        );
        assert_eq!(
            plan(&[reminder("a", f64::INFINITY)], NOW, None),
            Err(INVALID_REQUEST)
        );
    }

    #[test]
    fn keys_stay_inside_the_namespace() {
        for key in [
            "",
            "A1",
            "a.b",
            "a-b",
            "../x",
            "a b",
            "ą",
            &"a".repeat(MAX_KEY_CHARS + 1),
        ] {
            assert_eq!(
                plan(&[reminder(key, NOW + HOUR_MS)], NOW, None),
                Err(INVALID_REQUEST),
                "{key:?} accepted"
            );
        }
        assert!(valid_key(&"a".repeat(MAX_KEY_CHARS)));
        assert!(valid_key("0f3a9c1e5b7d2468"));
        assert!(valid_key("test"));
    }

    #[test]
    fn a_key_appears_once_per_plan() {
        let twice = [
            reminder("a1", NOW + HOUR_MS),
            reminder("a1", NOW + 2.0 * HOUR_MS),
        ];
        assert_eq!(plan(&twice, NOW, None), Err(INVALID_REQUEST));
    }

    #[test]
    fn bodies_are_single_line_bounded_text() {
        let mut bad = reminder("a", NOW + HOUR_MS);
        bad.body = "14:30\nsecond line".to_owned();
        assert_eq!(plan(&[bad.clone()], NOW, None), Err(INVALID_REQUEST));
        bad.body = " ".to_owned();
        assert_eq!(plan(&[bad.clone()], NOW, None), Err(INVALID_REQUEST));
        bad.body = "x".repeat(MAX_TEXT_CHARS + 1);
        assert_eq!(plan(&[bad], NOW, None), Err(INVALID_REQUEST));
        let mut arabic = reminder("a", NOW + HOUR_MS);
        arabic.body = "لديك مهمة مجدولة في 14:30.".to_owned();
        assert!(plan(&[arabic], NOW, None).is_ok());
    }

    #[test]
    fn test_delay_spaces_the_reminders_from_now() {
        let far = NOW + 100.0 * HOUR_MS;
        let planned = plan(
            &[reminder("a", far), reminder("b", far + HOUR_MS)],
            NOW,
            Some(15.0),
        )
        .unwrap();
        let delays: Vec<f64> = planned.iter().map(|p| p.delay_secs).collect();
        assert_eq!(delays, vec![15.0, 30.0]);
    }

    #[test]
    fn the_page_sends_only_known_fields() {
        let parsed: Reminder = serde_json::from_value(serde_json::json!({
            "key": "a1", "at": NOW, "body": "b"
        }))
        .unwrap();
        assert_eq!(
            parsed,
            Reminder {
                key: "a1".into(),
                at: NOW,
                body: "b".into()
            }
        );
        // A title per reminder is not part of the contract (decision B).
        assert!(serde_json::from_value::<Reminder>(serde_json::json!({
            "key": "a1", "at": NOW, "body": "b", "title": "Buy milk"
        }))
        .is_err());
    }

    #[test]
    fn a_click_is_reported_once_and_only_for_reminders() {
        take_tapped();
        // The overdue-backup reminder asks to open the app: its click brings
        // the app forward and is no task's.
        assert!(!remember_tap("eu.reapps.task.backup-reminder.1"));
        assert!(!remember_tap("eu.reapps.task.backup-reminder.2"));
        assert!(!remember_tap("eu.reapps.notes.backup-reminder.1"));
        assert!(!remember_tap("eu.reapps.task.reminder.Bad"));
        assert_eq!(task_reminders_take_tap(), None);
        assert!(remember_tap("eu.reapps.task.reminder.0f3a9c1e5b7d2468"));
        assert_eq!(
            task_reminders_take_tap().as_deref(),
            Some("0f3a9c1e5b7d2468")
        );
        assert_eq!(task_reminders_take_tap(), None);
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
