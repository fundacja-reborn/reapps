//! Shared code of the Reborn desktop shells (Tauri 2): everything re/notes and
//! re/task do the same way, so a fix to the credential store or the lock lands
//! in one place for both apps.
//!
//! Each app keeps a thin shell in `apps/<app>/src-tauri`: its own commands
//! (re/task: task reminders), its menu items, its capabilities and config.
//! The shell registers the commands it uses from
//! here in its own `generate_handler!` and grants each one in its own
//! capability, as with its own commands: nothing in this crate is callable by
//! a page unless the app's `build.rs`, `generate_handler!` and capability all
//! list it (`desktop-capabilities.spec.ts` of each app compares the three).
//!
//! What is here:
//! - [`shell`]: the builder with the plugins and the menu, the main window
//!   with its link policy and title bar colour, the Time Machine exclusion
//!   before anything else runs;
//! - [`secure_storage`]: refresh token and master key in the OS credential
//!   store (`secure_storage_*`);
//! - [`app_lock`]: the system unlock prompt (`app_lock_*`);
//! - [`backup_exclusion`]: the webview's data kept out of Time Machine;
//! - [`external_links`]: web pages and mail open in the default app;
//! - [`file_export`]: "Save as..." for exports (`file_export_save`);
//! - [`app_info`]: version and build for Settings (`app_info`);
//! - [`menu`]: the app menu from an app's [`menu::MenuSpec`], in the app's
//!   language (`desktop_menu_localize`);
//! - [`notifications`]: the system notification center for reminders the
//!   system delivers while the app is closed, its permission
//!   (`notifications_*`) and clicks on a notification;
//! - [`folder_fs`]: access to folders the user linked through the system
//!   dialog, for the automated backup and re/notes' folder sync
//!   (`folder_fs_*`);
//! - [`backup_reminder`]: the notification that asks the user to open the app
//!   when the automated backup is overdue (`backup_reminder_*`).
//!
//! Zero Knowledge rules hold for every module: no user data in logs or error
//! messages, nothing here talks to the network except the HTTP plugin the page
//! uses for the API.

pub mod app_info;
pub mod app_lock;
pub mod backup_exclusion;
pub mod backup_reminder;
pub mod external_links;
pub mod file_export;
pub mod folder_fs;
pub mod menu;
pub mod notifications;
pub mod secure_storage;
pub mod shell;

/// A text from the page that may go into a system surface (a menu item, a
/// notification): trimmed, not empty, at most `max_chars` characters and
/// without control characters. `None` otherwise.
pub fn usable_text(text: &str, max_chars: usize) -> Option<&str> {
    let text = text.trim();
    let ok = !text.is_empty()
        && text.chars().count() <= max_chars
        && !text.chars().any(char::is_control);
    ok.then_some(text)
}

#[cfg(test)]
mod tests {
    use super::usable_text;

    #[test]
    fn page_text_is_trimmed() {
        assert_eq!(usable_text("  Kopiuj  ", 100), Some("Kopiuj"));
        assert_eq!(
            usable_text("Zakończ re/notes", 100),
            Some("Zakończ re/notes")
        );
        assert_eq!(usable_text("إنهاء re/notes", 100), Some("إنهاء re/notes"));
    }

    #[test]
    fn empty_long_or_control_text_is_rejected() {
        assert_eq!(usable_text("", 100), None);
        assert_eq!(usable_text("   ", 100), None);
        assert_eq!(usable_text(&"a".repeat(101), 100), None);
        assert_eq!(usable_text(&"ä".repeat(100), 100), Some(&*"ä".repeat(100)));
        assert_eq!(usable_text("Copy\nPaste", 100), None);
        assert_eq!(usable_text("Copy\u{0}", 100), None);
    }
}
