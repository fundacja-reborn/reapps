//! What re/task puts into the standard app menu (`reborn_desktop::menu`):
//! its name and, in File, "New Task" (Cmd+N) and "Back Up Now".
//!
//! Both items only send an event to the page ([`NEW_TASK_EVENT`],
//! [`BACKUP_NOW_EVENT`]); the page decides what they do on the screen it
//! shows ("New Task": the quick-add field of the open list or view, as the
//! "+" of the side rail). Their texts, and those that carry the app's name,
//! are the `desktop.menu.*` keys of the task translations; the English ones
//! here equal those in `en/desktop.json` (`desktop-menu.spec.ts` checks both).

use reborn_desktop::menu::{MenuAction, MenuSpec};

/// Event the page listens to; the menu emits it for "New Task".
pub const NEW_TASK_EVENT: &str = "desktop-menu:new-task";

/// Event the page listens to; the menu emits it for "Back Up Now". The page
/// writes an automatic backup right away, or opens the backup settings when
/// automatic backup is not set up. The same event as in re/notes.
pub const BACKUP_NOW_EVENT: &str = "desktop-menu:backup-now";

const NEW_TASK: MenuAction = MenuAction {
    id: "new-task",
    text_key: "new_task",
    accelerator: Some("CmdOrCtrl+N"),
    event: NEW_TASK_EVENT,
};

/// No shortcut, as in re/notes: a backup is not an everyday action.
const BACKUP_NOW: MenuAction = MenuAction {
    id: "backup-now",
    text_key: "backup_now",
    accelerator: None,
    event: BACKUP_NOW_EVENT,
};

/// English texts of the items that name the app and of re/task's own items,
/// until the page sends those of its language.
const TEXTS: &[(&str, &str)] = &[
    ("about", "About re/task"),
    ("hide", "Hide re/task"),
    ("quit", "Quit re/task"),
    ("new_task", "New Task"),
    ("backup_now", "Back Up Now"),
];

pub const MENU: MenuSpec = MenuSpec {
    app_name: "re/task",
    texts: TEXTS,
    file_groups: &[&[NEW_TASK], &[BACKUP_NOW]],
};

#[cfg(test)]
mod tests {
    use super::*;
    use reborn_desktop::menu::event_for_item;

    #[test]
    fn the_menu_spec_is_complete() {
        assert_eq!(MENU.check(), Ok(()));
    }

    #[test]
    fn only_our_items_send_events() {
        assert_eq!(
            event_for_item(&MENU, "settings"),
            Some("desktop-menu:settings")
        );
        assert_eq!(
            event_for_item(&MENU, "new-task"),
            Some("desktop-menu:new-task")
        );
        assert_eq!(
            event_for_item(&MENU, "backup-now"),
            Some("desktop-menu:backup-now")
        );
        assert_eq!(event_for_item(&MENU, "quit"), None);
    }
}
