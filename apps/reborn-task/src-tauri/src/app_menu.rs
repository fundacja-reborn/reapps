//! What re/task puts into the standard app menu (`reborn_desktop::menu`):
//! its name and, in File, "New Task" (Cmd+N).
//!
//! The item only sends an event to the page ([`NEW_TASK_EVENT`]); the page
//! decides what it does on the screen it shows (the quick-add field of the
//! open list or view, as the "+" of the side rail). Its text, and those that
//! carry the app's name, are the `desktop.menu.*` keys of the task
//! translations; the English ones here equal those in `en/desktop.json`
//! (`desktop-menu.spec.ts` checks both).

use reborn_desktop::menu::{MenuAction, MenuSpec};

/// Event the page listens to; the menu emits it for "New Task".
pub const NEW_TASK_EVENT: &str = "desktop-menu:new-task";

const NEW_TASK: MenuAction = MenuAction {
    id: "new-task",
    text_key: "new_task",
    accelerator: Some("CmdOrCtrl+N"),
    event: NEW_TASK_EVENT,
};

/// English texts of the items that name the app and of re/task's own item,
/// until the page sends those of its language.
const TEXTS: &[(&str, &str)] = &[
    ("about", "About re/task"),
    ("hide", "Hide re/task"),
    ("quit", "Quit re/task"),
    ("new_task", "New Task"),
];

pub const MENU: MenuSpec = MenuSpec {
    app_name: "re/task",
    texts: TEXTS,
    file_groups: &[&[NEW_TASK]],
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
        assert_eq!(event_for_item(&MENU, "quit"), None);
    }
}
