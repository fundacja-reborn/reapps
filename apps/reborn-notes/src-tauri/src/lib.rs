//! re/notes desktop shell (Tauri 2).
//!
//! A thin shell over the code both desktop apps share
//! (`packages/desktop-shell`, crate `reborn_desktop`): the builder with the
//! plugins and the menu, the main window, the Time Machine exclusion of the
//! webview's data and every command come from there. What is re/notes' own
//! lives here: its brand colour, the identifiers of its backup reminders and
//! the menu items "New Note" and "Back Up Now" (`app_menu`).
//!
//! The native surface is deliberately small. Commands from the shared crate:
//! - `secure_storage_*`: refresh token and master key in the OS credential
//!   store;
//! - `folder_fs_*`: access to folders the user linked through the system
//!   dialog (folder sync, automated backup);
//! - `backup_reminder_*`: the system notification that reminds the user to
//!   open the app when the automated backup is overdue (macOS);
//! - `file_export_save`: "Save as..." for exports;
//! - `app_lock_*`: the system unlock prompt for App Lock (Touch ID or the
//!   account password on macOS);
//! - `app_info`: version and build of the app for Settings;
//! - `notifications_*`: the notification permission for the backup reminder,
//!   and the way to its page in System Settings when notifications are off;
//! - `desktop_menu_localize`: the app menu in the app's language (macOS).
//!
//! What the page may call is listed in `capabilities/default.json`: each of
//! the commands registered below by its own `allow-*` permission (`build.rs`
//! declares them to the ACL, so an unlisted command is refused) and event
//! listening for the app menu. HTTP to the API origin is one more capability
//! per build (`http-local` for development, `http-production` for the Mac App
//! Store), chosen in `app > security > capabilities` of the build's config.
//! Nothing else from Tauri's core: the page cannot rebuild the menu, move or
//! close the window, or read paths.
//!
//! Build variants: `tauri.conf.json` (development, `eu.reapps.notes.dev`),
//! merged with `tauri.appstore.conf.json` for the Mac App Store or
//! `tauri.dev-sandbox.conf.json` for a sandboxed development build
//! (`scripts/build-desktop-mas.mjs`).

mod app_menu;
#[cfg(test)]
mod capability_tests;

use reborn_desktop::shell::{self, ShellSpec};
use reborn_desktop::{backup_reminder, folder_fs};
use tauri::window::Color;
use tauri::Manager;

/// The overdue-backup reminders of re/notes in the notification center.
/// Never change them: a reminder an installed version planned is replaced or
/// cancelled only under the identifier it was planned with.
const BACKUP_REMINDERS: backup_reminder::Identifiers = backup_reminder::Identifiers([
    "eu.reapps.notes.backup-reminder.1",
    "eu.reapps.notes.backup-reminder.2",
]);

/// What this shell puts into the shared parts: the brand yellow (#FFD43B)
/// seen through the transparent title bar, the menu and the identifiers of
/// its backup reminders.
static SHELL: ShellSpec = ShellSpec {
    title_bar_color: Color(0xFF, 0xD4, 0x3B, 0xFF),
    menu: app_menu::MENU,
    backup_reminders: BACKUP_REMINDERS,
};

pub fn run() {
    let context = tauri::generate_context!();
    shell::builder(&context, &SHELL)
        .setup(|app| {
            app.manage(folder_fs::FolderGrants::load(app.handle()));
            shell::open_main_window(app.handle(), &SHELL)?;
            Ok(())
        })
        // Each command also needs its name in `build.rs` and its `allow-*`
        // permission in `capabilities/default.json`, or the page is refused.
        .invoke_handler(tauri::generate_handler![
            reborn_desktop::secure_storage::secure_storage_get,
            reborn_desktop::secure_storage::secure_storage_set,
            reborn_desktop::secure_storage::secure_storage_remove,
            folder_fs::folder_fs_pick_directory,
            folder_fs::folder_fs_list_files,
            folder_fs::folder_fs_read_file,
            folder_fs::folder_fs_is_same_directory,
            folder_fs::folder_fs_describe_directory,
            folder_fs::folder_fs_write_file,
            folder_fs::folder_fs_delete_file,
            folder_fs::folder_fs_release_directory,
            reborn_desktop::file_export::file_export_save,
            reborn_desktop::app_lock::app_lock_status,
            reborn_desktop::app_lock::app_lock_authenticate,
            reborn_desktop::app_info::app_info,
            reborn_desktop::menu::desktop_menu_localize,
            reborn_desktop::notifications::notifications_status,
            reborn_desktop::notifications::notifications_request_permission,
            reborn_desktop::notifications::notifications_open_settings,
            backup_reminder::backup_reminder_schedule,
            backup_reminder::backup_reminder_cancel
        ])
        .run(context)
        .expect("error while running the re/notes desktop shell");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_reminders_keep_the_identifiers_of_the_installed_versions() {
        assert_eq!(BACKUP_REMINDERS.check(), Ok(()));
        assert_eq!(
            BACKUP_REMINDERS.0,
            [
                "eu.reapps.notes.backup-reminder.1",
                "eu.reapps.notes.backup-reminder.2",
            ]
        );
        assert_eq!(SHELL.backup_reminders, BACKUP_REMINDERS);
    }
}
