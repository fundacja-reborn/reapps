//! re/task desktop shell (Tauri 2).
//!
//! A thin shell over the code both desktop apps share
//! (`packages/desktop-shell`, crate `reborn_desktop`): the builder with the
//! plugins and the menu, the main window, the Time Machine exclusion of the
//! webview's data and most commands come from there. What is re/task's own
//! lives here: its brand colour, its menu item "New Task" (`app_menu`) and
//! its task reminders (`task_reminders`).
//!
//! The native surface is deliberately small. re/task's own commands:
//! - `task_reminders_*`: task reminders the system delivers while the app is
//!   closed (macOS notification center), with a generic text only.
//!
//! Commands from the shared crate:
//! - `secure_storage_*`: refresh token and master key in the OS credential
//!   store;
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
use tauri::window::Color;

/// What this shell puts into the shared parts: the brand green (#43A047, the
/// `theme-color` of the web app and the status bar band of the phone apps)
/// seen through the transparent title bar, and the menu.
static SHELL: ShellSpec = ShellSpec {
    title_bar_color: Color(0x43, 0xA0, 0x47, 0xFF),
    menu: app_menu::MENU,
};

pub fn run() {
    let context = tauri::generate_context!();
    shell::builder(&context, &SHELL)
        .setup(|app| {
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
            reborn_desktop::file_export::file_export_save,
            reborn_desktop::app_lock::app_lock_status,
            reborn_desktop::app_lock::app_lock_authenticate,
            reborn_desktop::app_info::app_info,
            reborn_desktop::menu::desktop_menu_localize,
            reborn_desktop::notifications::notifications_status,
            reborn_desktop::notifications::notifications_request_permission,
            reborn_desktop::notifications::notifications_open_settings,
            task_reminders::task_reminders_schedule,
            task_reminders::task_reminders_show_now,
            task_reminders::task_reminders_cancel,
            task_reminders::task_reminders_take_tap
        ])
        .run(context)
        .expect("error while running the re/task desktop shell");
}
