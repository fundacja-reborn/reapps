//! re/task desktop shell (Tauri 2).
//!
//! A thin shell over the code both desktop apps share
//! (`packages/desktop-shell`, crate `reborn_desktop`): the builder with the
//! plugins and the menu, the main window, the Time Machine exclusion of the
//! webview's data and most commands come from there. What is re/task's own
//! lives here: its brand colour, the identifiers of its backup reminders, its
//! menu items "New Task" and "Back Up Now" (`app_menu`) and its task reminders
//! (`task_reminders`).
//!
//! The native surface is deliberately small. re/task's own commands:
//! - `task_reminders_*`: task reminders the system delivers while the app is
//!   closed (macOS notification center), with a generic text only.
//!
//! Commands from the shared crate:
//! - `secure_storage_*`: refresh token and master key in the OS credential
//!   store;
//! - `folder_fs_*`: access to the folder the user picked for the automated
//!   backup through the system dialog. Not `folder_fs_is_same_directory`:
//!   re/task has no folder sync, so nothing compares two linked folders;
//! - `backup_reminder_*`: the system notification that reminds the user to
//!   open the app when the automated backup is overdue (macOS);
//! - `file_export_save`: "Save as..." for the data export and the recovery
//!   codes;
//! - `app_lock_*`: the system unlock prompt for App Lock (Touch ID or the
//!   account password on macOS);
//! - `app_info`: version and build of the app for Settings and the update
//!   gate;
//! - `desktop_menu_localize`: the app menu in the app's language (macOS);
//! - `notifications_*`: the notification permission and the way to System
//!   Settings when it is off.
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
//! Build variants: `tauri.conf.json` (development, `eu.reapps.task.dev`),
//! merged with `tauri.appstore.conf.json` for the Mac App Store or
//! `tauri.dev-sandbox.conf.json` for a sandboxed development build
//! (`scripts/build-desktop-mas.mjs --app=task`).

mod app_menu;
#[cfg(test)]
mod capability_tests;
mod task_reminders;

use reborn_desktop::shell::{self, ShellSpec};
use reborn_desktop::{backup_reminder, folder_fs};
use tauri::window::Color;
use tauri::Manager;

/// The overdue-backup reminders of re/task in the notification center. Not in
/// the namespace of the task reminders (`eu.reapps.task.reminder.`), so a
/// re-plan of those leaves them alone and a click on one is not taken for a
/// task. Never change them: a reminder an installed version planned is
/// replaced or cancelled only under the identifier it was planned with.
const BACKUP_REMINDERS: backup_reminder::Identifiers = backup_reminder::Identifiers([
    "eu.reapps.task.backup-reminder.1",
    "eu.reapps.task.backup-reminder.2",
]);

/// What this shell puts into the shared parts: the brand green (#43A047, the
/// `theme-color` of the web app and the status bar band of the phone apps)
/// seen through the transparent title bar, the menu and the identifiers of
/// its backup reminders.
static SHELL: ShellSpec = ShellSpec {
    title_bar_color: Color(0x43, 0xA0, 0x47, 0xFF),
    menu: app_menu::MENU,
    backup_reminders: BACKUP_REMINDERS,
};

pub fn run() {
    let context = tauri::generate_context!();
    shell::builder(&context, &SHELL)
        .setup(|app| {
            // The backup folder the user linked (`folder_fs_*`).
            app.manage(folder_fs::FolderGrants::load(app.handle()));
            // Before the window: a click on a reminder that started the app is
            // reported while launching finishes.
            task_reminders::observe(app.handle());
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
            backup_reminder::backup_reminder_cancel,
            task_reminders::task_reminders_schedule,
            task_reminders::task_reminders_show_now,
            task_reminders::task_reminders_cancel,
            task_reminders::task_reminders_take_tap
        ])
        .run(context)
        .expect("error while running the re/task desktop shell");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_reminders_have_identifiers_of_their_own() {
        assert_eq!(BACKUP_REMINDERS.check(), Ok(()));
        assert_eq!(
            BACKUP_REMINDERS.0,
            [
                "eu.reapps.task.backup-reminder.1",
                "eu.reapps.task.backup-reminder.2",
            ]
        );
        assert_eq!(SHELL.backup_reminders, BACKUP_REMINDERS);
        // Outside the namespace of the task reminders: `task_reminders_*`
        // replaces and cancels everything pending under that prefix.
        for identifier in BACKUP_REMINDERS.0 {
            assert!(!identifier.starts_with(task_reminders::PREFIX));
        }
    }
}
