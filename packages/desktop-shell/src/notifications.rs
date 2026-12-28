//! Notifications the system delivers while the app is closed: the desktop
//! counterpart of `@capacitor/local-notifications` on the phones.
//!
//! The core both apps build their reminders on (the overdue-backup reminder
//! of both, [`crate::backup_reminder`]; re/task: task reminders,
//! `task_reminders.rs` of its shell). An app plans its own notifications
//! under identifiers
//! of its own ([`replace_pending`], [`show_now`]); the page never names a whole
//! identifier, so it can only replace or cancel the app's own reminders, never
//! post or remove any other notification.
//!
//! An app that wants its notifications also while it is in front, and to
//! learn which one the user clicked, installs the delegate with [`observe`]
//! (re/task). Without it macOS silences a notification that arrives while the
//! app is the active one, and a click only brings the app forward (re/notes:
//! the backup reminder asks to open the app, so neither matters there; in
//! re/task the backup reminder is shown in front as well, and its click is
//! not one of a task reminder, so it only brings the app forward).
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

/// The identifiers of the pending notifications that start with `prefix` (an
/// app's own namespace, e.g. `eu.reapps.task.reminder.`). Empty without a
/// notification center. Blocks: call from a blocking thread.
pub fn pending_identifiers(prefix: &str) -> Vec<String> {
    with_prefix(platform::pending_identifiers(), prefix)
}

/// Shows a notification right away, under the app's own `identifier` (it
/// replaces a delivered or pending one with the same identifier). Without the
/// permission nothing is shown and no error is raised. Blocks: call from a
/// blocking thread.
pub fn show_now(identifier: &str, title: &str, body: &str) -> Result<(), ScheduleFailed> {
    platform::show_now(identifier, title, body)
}

/// Shows the app's notifications also while it is the active app, and calls
/// `on_click` with the identifier of a notification the user clicks (only
/// the click on the notification itself, not on a button of it). Call once,
/// from the app's `setup`: that runs while the app finishes launching, so a
/// click that started the app is reported too. Later calls do nothing.
///
/// `on_click` may run on any thread. Without a notification center nothing
/// is installed.
pub fn observe(on_click: impl Fn(&str) + Send + Sync + 'static) {
    platform::observe(Box::new(on_click))
}

/// How a notification is shown while the app is active: the same as in the
/// background (a banner with its sound, kept in Notification Center).
#[cfg(target_os = "macos")]
const FOREGROUND_PRESENTATION: objc2_user_notifications::UNNotificationPresentationOptions =
    objc2_user_notifications::UNNotificationPresentationOptions::Banner
        .union(objc2_user_notifications::UNNotificationPresentationOptions::List)
        .union(objc2_user_notifications::UNNotificationPresentationOptions::Sound);

/// The identifiers of `all` that start with `prefix`. An empty prefix matches
/// nothing: an app never owns every notification.
fn with_prefix(all: Vec<String>, prefix: &str) -> Vec<String> {
    if prefix.is_empty() {
        return Vec::new();
    }
    all.into_iter()
        .filter(|id| id.starts_with(prefix))
        .collect()
}

/// What [`observe`] calls on a click.
type OnClick = Box<dyn Fn(&str) + Send + Sync>;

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

    use std::sync::OnceLock;

    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread};
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSArray, NSBundle, NSError, NSString, NSURL};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent,
        UNNotification, UNNotificationContent, UNNotificationDefaultActionIdentifier,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
        UNNotificationSettings, UNNotificationTrigger, UNTimeIntervalNotificationTrigger,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };

    use super::{
        notification_settings_url, OnClick, Permission, Planned, ScheduleFailed,
        FOREGROUND_PRESENTATION,
    };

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
            let trigger = UNTimeIntervalNotificationTrigger::triggerWithTimeInterval_repeats(
                notification.delay_secs,
                false,
            );
            let trigger: &UNNotificationTrigger = &trigger;
            let added = add(
                &center,
                notification.identifier,
                notification.title,
                notification.body,
                Some(trigger),
            );
            if !added {
                // Leave no half-planned set behind.
                remove_from(&center, owned);
                return Err(ScheduleFailed);
            }
        }
        Ok(())
    }

    /// Hands one request to the center and waits for its answer: whether it
    /// was taken. Without a trigger the system shows it right away.
    fn add(
        center: &UNUserNotificationCenter,
        identifier: &str,
        title: &str,
        body: &str,
        trigger: Option<&UNNotificationTrigger>,
    ) -> bool {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        let content: &UNNotificationContent = &content;
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(identifier),
            content,
            trigger,
        );
        let (sender, receiver) = mpsc::channel::<bool>();
        let handler = RcBlock::new(move |error: *mut NSError| {
            let _ = sender.send(error.is_null());
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&handler));
        drop(handler);
        receiver.recv() == Ok(true)
    }

    pub(super) fn show_now(
        identifier: &str,
        title: &str,
        body: &str,
    ) -> Result<(), ScheduleFailed> {
        let Some(center) = center() else {
            return Ok(());
        };
        if status_of(&center) != Permission::Granted {
            return Ok(());
        }
        if add(&center, identifier, title, body, None) {
            Ok(())
        } else {
            Err(ScheduleFailed)
        }
    }

    pub(super) fn pending_identifiers() -> Vec<String> {
        let Some(center) = center() else {
            return Vec::new();
        };
        let (sender, receiver) = mpsc::channel::<Vec<String>>();
        // Called once, on a private queue.
        let handler = RcBlock::new(move |requests: NonNull<NSArray<UNNotificationRequest>>| {
            // SAFETY: the framework passes a valid array for the duration of
            // the call.
            let requests = unsafe { requests.as_ref() };
            let identifiers = requests
                .to_vec()
                .iter()
                .map(|request| request.identifier().to_string())
                .collect();
            let _ = sender.send(identifiers);
        });
        center.getPendingNotificationRequestsWithCompletionHandler(&handler);
        drop(handler);
        receiver.recv().unwrap_or_default()
    }

    /// What the delegate calls on a click; set once by [`observe`].
    static ON_CLICK: OnceLock<OnClick> = OnceLock::new();

    define_class!(
        // SAFETY:
        // - The superclass NSObject has no subclassing requirements.
        // - `Delegate` does not implement `Drop`.
        // Not main-thread-only: the center may call its delegate on a queue
        // of its own, and nothing here touches AppKit.
        #[unsafe(super(NSObject))]
        #[name = "RebornDesktopNotificationDelegate"]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                completion_handler: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                completion_handler.call((FOREGROUND_PRESENTATION,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                completion_handler: &DynBlock<dyn Fn()>,
            ) {
                // SAFETY: a constant string the framework exports.
                let default_action = unsafe { UNNotificationDefaultActionIdentifier };
                if response.actionIdentifier().isEqualToString(default_action) {
                    if let Some(on_click) = ON_CLICK.get() {
                        let identifier = response.notification().request().identifier();
                        on_click(&identifier.to_string());
                    }
                }
                completion_handler.call(());
            }
        }
    );

    impl Delegate {
        fn new() -> Retained<Self> {
            let this = Self::alloc().set_ivars(());
            // SAFETY: NSObject's designated initializer.
            unsafe { msg_send![super(this), init] }
        }
    }

    pub(super) fn observe(on_click: OnClick) {
        let Some(center) = center() else {
            return;
        };
        if ON_CLICK.set(on_click).is_err() {
            // Installed already.
            return;
        }
        let delegate = Delegate::new();
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The center holds its delegate weakly: this one lives as long as the
        // process.
        std::mem::forget(delegate);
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
    use super::{OnClick, Permission, Planned, ScheduleFailed};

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

    pub(super) fn pending_identifiers() -> Vec<String> {
        Vec::new()
    }

    pub(super) fn show_now(
        _identifier: &str,
        _title: &str,
        _body: &str,
    ) -> Result<(), ScheduleFailed> {
        Ok(())
    }

    pub(super) fn observe(_on_click: OnClick) {}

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
        assert_eq!(pending_identifiers("eu.reapps.test."), Vec::<String>::new());
        assert_eq!(show_now("eu.reapps.test.now", "t", "b"), Ok(()));
        observe(|_| panic!("no click without a notification center"));
        assert!(!notifications_open_settings());
    }

    #[test]
    fn only_identifiers_of_the_app_namespace_are_its_own() {
        let all = vec![
            "eu.reapps.task.reminder.a1".to_owned(),
            "eu.reapps.notes.backup-reminder.1".to_owned(),
            "eu.reapps.task.reminder.b2".to_owned(),
            "eu.reapps.task.reminders".to_owned(),
            // The backup reminder of the same app is not a task reminder.
            "eu.reapps.task.backup-reminder.1".to_owned(),
        ];
        assert_eq!(
            with_prefix(all.clone(), "eu.reapps.task.reminder."),
            vec!["eu.reapps.task.reminder.a1", "eu.reapps.task.reminder.b2"]
        );
        assert_eq!(with_prefix(all, ""), Vec::<String>::new());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_notification_in_front_shows_as_in_the_background() {
        use objc2_user_notifications::UNNotificationPresentationOptions as Options;
        assert!(FOREGROUND_PRESENTATION.contains(Options::Banner));
        assert!(FOREGROUND_PRESENTATION.contains(Options::List));
        assert!(FOREGROUND_PRESENTATION.contains(Options::Sound));
        // No badge: the apps keep no count on the Dock icon.
        assert!(!FOREGROUND_PRESENTATION.contains(Options::Badge));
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
