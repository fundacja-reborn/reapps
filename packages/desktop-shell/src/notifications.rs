//! Notifications the system delivers while the app is closed: the desktop
//! counterpart of `@capacitor/local-notifications` on the phones.
//!
//! The core both apps build their reminders on (re/notes: the overdue-backup
//! reminder, `backup_reminder.rs` of its shell). An app plans its own
//! notifications under identifiers of its own ([`replace_pending`]); the page
//! never names an identifier, so it can only replace or cancel the app's own
//! reminders, never post or remove any other notification.
//!
//! Shared commands, for the permission only:
//! - `notifications_status`: the current permission;
//! - `notifications_request_permission`: the system prompt when the user was
//!   never asked;
//! - `notifications_open_settings`: this app's page in System Settings >
//!   Notifications, where the user turns notifications back on (a fixed
//!   address built from the app's own bundle identifier; the page passes
//!   nothing).
//!
//! macOS: `UNUserNotificationCenter` with time-interval triggers. The center
//! needs a real app bundle: in a bare binary (`cargo tauri dev`) it aborts the
//! process, so there everything answers [`Permission::Unsupported`] and plans
//! nothing. Windows (D5) and Linux answer the same until then.

use serde::Serialize;

/// The system's notification permission, in the words of the Capacitor
/// plugin's `display` field (`prompt` = not asked yet), plus `unsupported`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    Granted,
    Denied,
    Prompt,
    Unsupported,
}

/// One notification handed to the system: an identifier of the app's own,
/// its text and the delay from now. Title and body are plain text the app
/// checked (`crate::usable_text`); the system rejects a delay under a second.
#[derive(Clone, Debug, PartialEq)]
pub struct Planned<'a> {
    pub identifier: &'a str,
    pub title: &'a str,
    pub body: &'a str,
    pub delay_secs: f64,
}

/// The system did not take one of the notifications; none of them is left
/// pending.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScheduleFailed;

/// The current permission. Blocks until the system answers: call from a
/// blocking thread.
pub fn status() -> Permission {
    platform::status()
}

/// Asks for the permission when it was never asked (shows the system prompt),
/// then reports it. Answers right away when the user already decided. Blocks
/// until the user answers: call from a blocking thread.
pub fn request_permission() -> Permission {
    platform::request_permission()
}

/// Removes the pending notifications with the app's `owned` identifiers, then
/// plans `planned` (each identifier must be one of `owned`). Without the
/// permission nothing is planned and no error is raised: reminders are best
/// effort. When the system refuses one, all of `owned` are removed again, so
/// no half-planned set is left behind. Blocks: call from a blocking thread.
pub fn replace_pending(owned: &[&str], planned: &[Planned]) -> Result<(), ScheduleFailed> {
    platform::replace_pending(owned, planned)
}

/// Removes the pending notifications with these identifiers.
pub fn remove_pending(owned: &[&str]) {
    platform::remove_pending(owned)
}

/// The current permission. Never fails.
#[tauri::command]
pub async fn notifications_status() -> Permission {
    tauri::async_runtime::spawn_blocking(status)
        .await
        .unwrap_or(Permission::Unsupported)
}

/// Ask for the permission when it was never asked, then report it. Never
/// fails.
#[tauri::command]
pub async fn notifications_request_permission() -> Permission {
    tauri::async_runtime::spawn_blocking(request_permission)
        .await
        .unwrap_or(Permission::Unsupported)
}

/// Open this app's page in System Settings > Notifications. Answers whether it
/// was opened (false outside an app bundle and where the shell has no
/// notifications).
#[tauri::command]
pub fn notifications_open_settings() -> bool {
    platform::open_settings()
}

/// System Settings > Notifications, on the page of the app with this bundle
/// identifier (macOS 13 and later; the apps need 14).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn notification_settings_url(bundle_id: &str) -> Option<String> {
    let valid = !bundle_id.is_empty()
        && bundle_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    valid.then(|| {
        format!(
            "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={bundle_id}"
        )
    })
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ptr::NonNull;
    use std::sync::mpsc;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::Bool;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSArray, NSBundle, NSError, NSString, NSURL};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent,
        UNNotificationContent, UNNotificationRequest, UNNotificationSettings,
        UNNotificationTrigger, UNTimeIntervalNotificationTrigger, UNUserNotificationCenter,
    };

    use super::{notification_settings_url, Permission, Planned, ScheduleFailed};

    /// The notification center, or `None` outside an app bundle.
    ///
    /// `currentNotificationCenter` raises an Objective-C exception (and takes
    /// the process down) when the process has no bundle record, which is the
    /// case for the bare binary of `cargo tauri dev`, even though it carries
    /// an embedded Info.plist with a bundle identifier.
    fn center() -> Option<Retained<UNUserNotificationCenter>> {
        let bundle = NSBundle::mainBundle();
        let in_app_bundle = bundle.bundlePath().to_string().ends_with(".app");
        (in_app_bundle && bundle.bundleIdentifier().is_some())
            .then(UNUserNotificationCenter::currentNotificationCenter)
    }

    fn permission(status: UNAuthorizationStatus) -> Permission {
        match status {
            UNAuthorizationStatus::NotDetermined => Permission::Prompt,
            UNAuthorizationStatus::Denied => Permission::Denied,
            // Provisional (quiet delivery) and ephemeral still deliver.
            _ => Permission::Granted,
        }
    }

    fn status_of(center: &UNUserNotificationCenter) -> Permission {
        let (sender, receiver) = mpsc::channel::<UNAuthorizationStatus>();
        // Called once, on a private queue.
        let handler = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            // SAFETY: the framework passes a valid settings object.
            let status = unsafe { settings.as_ref() }.authorizationStatus();
            let _ = sender.send(status);
        });
        center.getNotificationSettingsWithCompletionHandler(&handler);
        // The framework keeps its own reference; a block released without a
        // call closes the channel and ends the wait below.
        drop(handler);
        receiver
            .recv()
            .map(permission)
            .unwrap_or(Permission::Unsupported)
    }

    pub(super) fn status() -> Permission {
        center().map_or(Permission::Unsupported, |center| status_of(&center))
    }

    pub(super) fn request_permission() -> Permission {
        let Some(center) = center() else {
            return Permission::Unsupported;
        };
        let current = status_of(&center);
        if current != Permission::Prompt {
            return current;
        }
        let (sender, receiver) = mpsc::channel::<Option<String>>();
        // Called once the user answers the prompt, or right away with an error
        // when the system declines to show it; the outcome is read back from
        // the settings below.
        let handler = RcBlock::new(move |_granted: Bool, error: *mut NSError| {
            // SAFETY: when not null, the framework passes a valid NSError for
            // the duration of the call.
            let refusal =
                unsafe { error.as_ref() }.map(|error| error.localizedDescription().to_string());
            let _ = sender.send(refusal);
        });
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
            &handler,
        );
        drop(handler);
        if let Ok(Some(reason)) = receiver.recv() {
            // The system did not ask (seen with a build that had only the
            // linker's ad hoc signature, smoke 2026-11-23). The permission
            // stays undecided and the page says notifications are still off.
            eprintln!("[desktop] the system did not ask about notifications: {reason}");
        }
        status_of(&center)
    }

    fn remove_from(center: &UNUserNotificationCenter, owned: &[&str]) {
        let identifiers: Vec<Retained<NSString>> =
            owned.iter().map(|id| NSString::from_str(id)).collect();
        center.removePendingNotificationRequestsWithIdentifiers(&NSArray::from_retained_slice(
            &identifiers,
        ));
    }

    pub(super) fn remove_pending(owned: &[&str]) {
        if let Some(center) = center() {
            remove_from(&center, owned);
        }
    }

    pub(super) fn replace_pending(
        owned: &[&str],
        planned: &[Planned],
    ) -> Result<(), ScheduleFailed> {
        let Some(center) = center() else {
            // Same as a missing permission: nothing to plan, nothing to report.
            return Ok(());
        };
        remove_from(&center, owned);
        if planned.is_empty() || status_of(&center) != Permission::Granted {
            return Ok(());
        }
        for notification in planned {
            if !owned.contains(&notification.identifier) {
                remove_from(&center, owned);
                return Err(ScheduleFailed);
            }
            let content = UNMutableNotificationContent::new();
            content.setTitle(&NSString::from_str(notification.title));
            content.setBody(&NSString::from_str(notification.body));
            let content: &UNNotificationContent = &content;
            let trigger = UNTimeIntervalNotificationTrigger::triggerWithTimeInterval_repeats(
                notification.delay_secs,
                false,
            );
            let trigger: &UNNotificationTrigger = &trigger;
            let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
                &NSString::from_str(notification.identifier),
                content,
                Some(trigger),
            );
            let (sender, receiver) = mpsc::channel::<bool>();
            let handler = RcBlock::new(move |error: *mut NSError| {
                let _ = sender.send(error.is_null());
            });
            center.addNotificationRequest_withCompletionHandler(&request, Some(&handler));
            drop(handler);
            if receiver.recv() != Ok(true) {
                // Leave no half-planned set behind.
                remove_from(&center, owned);
                return Err(ScheduleFailed);
            }
        }
        Ok(())
    }

    pub(super) fn open_settings() -> bool {
        // Same condition as the notification center: a bare binary has no
        // page in System Settings.
        if center().is_none() {
            return false;
        }
        let Some(identifier) = NSBundle::mainBundle().bundleIdentifier() else {
            return false;
        };
        let Some(url) = notification_settings_url(&identifier.to_string())
            .and_then(|url| NSURL::URLWithString(&NSString::from_str(&url)))
        else {
            return false;
        };
        NSWorkspace::sharedWorkspace().openURL(&url)
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{Permission, Planned, ScheduleFailed};

    pub(super) fn status() -> Permission {
        Permission::Unsupported
    }

    pub(super) fn request_permission() -> Permission {
        Permission::Unsupported
    }

    pub(super) fn replace_pending(
        _owned: &[&str],
        _planned: &[Planned],
    ) -> Result<(), ScheduleFailed> {
        // Nothing to plan without a notification center (Windows in D5).
        Ok(())
    }

    pub(super) fn remove_pending(_owned: &[&str]) {}

    pub(super) fn open_settings() -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_serializes_for_the_page() {
        assert_eq!(serde_json::to_value(Permission::Prompt).unwrap(), "prompt");
        assert_eq!(
            serde_json::to_value(Permission::Unsupported).unwrap(),
            "unsupported"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_binary_has_no_notification_center() {
        // The test binary is not an app bundle: everything must degrade to
        // "unsupported" instead of aborting the process.
        let planned = [Planned {
            identifier: "eu.reapps.test.1",
            title: "t",
            body: "b",
            delay_secs: 60.0,
        }];
        assert_eq!(status(), Permission::Unsupported);
        assert_eq!(request_permission(), Permission::Unsupported);
        assert_eq!(replace_pending(&["eu.reapps.test.1"], &planned), Ok(()));
        assert_eq!(replace_pending(&[], &[]), Ok(()));
        remove_pending(&["eu.reapps.test.1"]);
        assert!(!notifications_open_settings());
    }

    #[test]
    fn settings_open_on_the_page_of_this_app() {
        assert_eq!(
            notification_settings_url("eu.reapps.notes").as_deref(),
            Some("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=eu.reapps.notes")
        );
        assert_eq!(
            notification_settings_url("eu.reapps.notes.dev").as_deref(),
            Some("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=eu.reapps.notes.dev")
        );
    }

    #[test]
    fn an_unexpected_bundle_identifier_opens_nothing() {
        assert_eq!(notification_settings_url(""), None);
        assert_eq!(notification_settings_url("eu.reapps&x=1"), None);
        assert_eq!(notification_settings_url("eu reapps"), None);
    }
}
