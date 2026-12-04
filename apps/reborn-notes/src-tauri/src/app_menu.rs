//! What re/notes puts into the standard app menu (`reborn_desktop::menu`):
//! its name and, in File, "New Note" (Cmd+N) and "Back Up Now".
//!
//! Both items only send an event to the page ([`NEW_NOTE_EVENT`],
//! [`BACKUP_NOW_EVENT`]); the page decides what they do on the screen it
//! shows. Their texts, and those that carry the app's name, are the
//! `desktop.menu.*` keys of the notes translations; the English ones here
//! equal those in `en.json` (`desktop-menu.spec.ts` checks both).

use reborn_desktop::menu::{MenuAction, MenuSpec};

/// Event the page listens to; the menu emits it for "New Note".
pub const NEW_NOTE_EVENT: &str = "desktop-menu:new-note";

/// Event the page listens to; the menu emits it for "Back Up Now". The page
/// writes an automatic backup right away, or opens the backup settings when
/// automatic backup is not set up.
pub const BACKUP_NOW_EVENT: &str = "desktop-menu:backup-now";

const NEW_NOTE: MenuAction = MenuAction {
    id: "new-note",
    text_key: "new_note",
    accelerator: Some("CmdOrCtrl+N"),
    event: NEW_NOTE_EVENT,
};

/// No shortcut: the editor owns the free combinations, and a backup is not
/// an everyday action.
const BACKUP_NOW: MenuAction = MenuAction {
    id: "backup-now",
    text_key: "backup_now",
    accelerator: None,
    event: BACKUP_NOW_EVENT,
};

/// English texts of the items that name the app and of re/notes' own items,
/// until the page sends those of its language.
const TEXTS: &[(&str, &str)] = &[
    ("about", "About re/notes"),
    ("hide", "Hide re/notes"),
    ("quit", "Quit re/notes"),
    ("new_note", "New Note"),
    ("backup_now", "Back Up Now"),
];

pub const MENU: MenuSpec = MenuSpec {
    app_name: "re/notes",
    texts: TEXTS,
    file_groups: &[&[NEW_NOTE], &[BACKUP_NOW]],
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
            event_for_item(&MENU, "new-note"),
            Some("desktop-menu:new-note")
        );
        assert_eq!(
            event_for_item(&MENU, "backup-now"),
            Some("desktop-menu:backup-now")
        );
        assert_eq!(event_for_item(&MENU, "quit"), None);
    }
}
