//! The application menu on macOS, built from an app's [`MenuSpec`].
//!
//! macOS expects a menu bar: without the Edit menu Cmd+C / V / A do not reach
//! the webview at all. This one is the standard set, in the order of Apple's
//! guidelines:
//!
//! - <app>: About, Settings... (Cmd+,), Services, Hide, Hide Others,
//!   Show All, Quit;
//! - File: the app's own items ([`MenuSpec::file_groups`]; re/notes: New Note
//!   (Cmd+N), Back Up Now), Close Window (Cmd+W);
//! - Edit: Undo, Redo, Cut, Copy, Paste, Select All;
//! - View: full screen;
//! - Window: Minimize, Zoom.
//!
//! "Settings..." and the app's own items only send an event to the page
//! ([`OPEN_SETTINGS_EVENT`], [`MenuAction::event`]); the page decides what
//! they do on the screen it shows.
//!
//! The texts follow the app's language, not the system's: the page sends them
//! at startup and on every language change (`desktop_menu_localize`, keys
//! `desktop.menu.*` in the app's translations). Until then the menu shows the
//! English texts: [`COMMON_TEXTS`] here, plus the app's own
//! ([`MenuSpec::texts`]: the items that carry the app's name and the app's own
//! items). Items macOS adds itself (dictation and emoji in Edit, the window
//! list, the full screen item, which AppKit retitles) stay in the system
//! language.
//!
//! Windows and Linux get no menu bar (D5), so [`build`] only runs on macOS and
//! the localize command is a no-op elsewhere.

use std::collections::HashMap;

use tauri::menu::{
    AboutMetadata, IsMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu,
};
use tauri::{AppHandle, Manager, Runtime, Wry};

use crate::{app_info, usable_text};

/// Menu id of "Settings...".
pub const SETTINGS_ITEM_ID: &str = "settings";

/// Event the page listens to; the menu emits it for "Settings...".
pub const OPEN_SETTINGS_EVENT: &str = "desktop-menu:settings";

/// Upper bound for one menu text from the page.
const MAX_TEXT_CHARS: usize = 100;

/// English texts of the items every app has, until the page sends those of
/// its language. The keys are the `desktop.menu.*` keys of the translations;
/// each app's `desktop-menu.spec.ts` checks that its English texts equal these
/// plus the app's own ([`MenuSpec::texts`]).
pub const COMMON_TEXTS: &[(&str, &str)] = &[
    ("settings", "Settings…"),
    ("services", "Services"),
    ("hide_others", "Hide Others"),
    ("show_all", "Show All"),
    ("file", "File"),
    ("edit", "Edit"),
    ("undo", "Undo"),
    ("redo", "Redo"),
    ("cut", "Cut"),
    ("copy", "Copy"),
    ("paste", "Paste"),
    ("select_all", "Select All"),
    ("view", "View"),
    ("window", "Window"),
    ("minimize", "Minimize"),
    ("zoom", "Zoom"),
    ("close_window", "Close Window"),
];

/// The keys every app defines in [`MenuSpec::texts`]: the items whose English
/// text names the app ("About re/notes", "Hide re/notes", "Quit re/notes").
pub const APP_TEXT_KEYS: [&str; 3] = ["about", "hide", "quit"];

/// One item of the app's own in the File menu. A click sends [`Self::event`]
/// to the page.
#[derive(Debug)]
pub struct MenuAction {
    /// Menu id, unique in the menu.
    pub id: &'static str,
    /// Translation key (`desktop.menu.<key>`), also the key of the item's
    /// English text in [`MenuSpec::texts`].
    pub text_key: &'static str,
    /// Keyboard shortcut, e.g. `CmdOrCtrl+N`.
    pub accelerator: Option<&'static str>,
    /// Event the page listens to.
    pub event: &'static str,
}

/// What an app puts into the standard menu.
#[derive(Debug)]
pub struct MenuSpec {
    /// The app's name as users see it (the bundle name cannot contain the
    /// slash): the About panel and the first menu.
    pub app_name: &'static str,
    /// English texts of the [`APP_TEXT_KEYS`] items and of the app's own items,
    /// by translation key.
    pub texts: &'static [(&'static str, &'static str)],
    /// The app's items at the top of the File menu, in groups with a separator
    /// after each; "Close Window" ends the menu.
    pub file_groups: &'static [&'static [MenuAction]],
}

impl MenuSpec {
    /// The English text of `key`: the app's own, then the common one. Empty
    /// for an unknown key.
    pub fn default_text(&self, key: &str) -> &'static str {
        self.texts
            .iter()
            .chain(COMMON_TEXTS.iter())
            .find(|(k, _)| *k == key)
            .map(|(_, text)| *text)
            .unwrap_or("")
    }

    fn actions(&self) -> impl Iterator<Item = &MenuAction> {
        self.file_groups.iter().flat_map(|group| group.iter())
    }

    /// Whether the spec is complete and consistent: every item has a usable
    /// English text, keys and ids are unique, no id takes the one of
    /// "Settings...". For each app's tests.
    pub fn check(&self) -> Result<(), String> {
        let mut keys: Vec<&str> = self
            .texts
            .iter()
            .chain(COMMON_TEXTS.iter())
            .map(|(key, _)| *key)
            .collect();
        let count = keys.len();
        keys.sort_unstable();
        keys.dedup();
        if keys.len() != count {
            return Err("a text key is defined twice".into());
        }
        for (key, text) in self.texts.iter().chain(COMMON_TEXTS.iter()) {
            if usable_text(text, MAX_TEXT_CHARS) != Some(*text) {
                return Err(format!("the English text of {key} is not usable"));
            }
        }
        for key in APP_TEXT_KEYS {
            if !self.texts.iter().any(|(k, _)| *k == key) {
                return Err(format!("no English text for {key}"));
            }
        }
        let mut ids = vec![SETTINGS_ITEM_ID];
        for action in self.actions() {
            if !self.texts.iter().any(|(k, _)| *k == action.text_key) {
                return Err(format!("no English text for {}", action.text_key));
            }
            if ids.contains(&action.id) {
                return Err(format!("menu id {} is used twice", action.id));
            }
            ids.push(action.id);
        }
        Ok(())
    }
}

/// The event a click on a menu item of ours sends to the page, if any.
pub fn event_for_item(spec: &MenuSpec, id: &str) -> Option<&'static str> {
    if id == SETTINGS_ITEM_ID {
        return Some(OPEN_SETTINGS_EVENT);
    }
    spec.actions()
        .find(|action| action.id == id)
        .map(|action| action.event)
}

/// The menu items whose text the page translates, by translation key.
pub struct MenuTexts<R: Runtime> {
    items: Vec<(&'static str, MenuItemKind<R>)>,
}

impl<R: Runtime> MenuTexts<R> {
    fn track(&mut self, key: &'static str, item: &dyn IsMenuItem<R>) {
        self.items.push((key, item.kind()));
    }

    /// Set the texts the page sent. Unknown keys and unusable texts are
    /// skipped; an item without a text keeps the one it has.
    fn apply(&self, texts: &HashMap<String, String>) -> tauri::Result<()> {
        for (key, item) in &self.items {
            let Some(text) = texts.get(*key).and_then(|t| usable_text(t, MAX_TEXT_CHARS)) else {
                continue;
            };
            match item {
                MenuItemKind::MenuItem(i) => i.set_text(text)?,
                MenuItemKind::Submenu(i) => i.set_text(text)?,
                MenuItemKind::Predefined(i) => i.set_text(text)?,
                MenuItemKind::Check(i) => i.set_text(text)?,
                MenuItemKind::Icon(i) => i.set_text(text)?,
            }
        }
        Ok(())
    }
}

/// Build the menu, plus the handles to translate it later.
pub fn build<R: Runtime>(
    app: &AppHandle<R>,
    spec: &MenuSpec,
) -> tauri::Result<(Menu<R>, MenuTexts<R>)> {
    let mut texts = MenuTexts { items: Vec::new() };
    let text = |key: &str| spec.default_text(key);
    let info = app_info::read(app);
    // The About panel reads "Version 0.1.0 (1)": the version and the build.
    let about_metadata = AboutMetadata {
        name: Some(spec.app_name.into()),
        version: Some(info.version),
        short_version: Some(info.build),
        ..Default::default()
    };

    let about = PredefinedMenuItem::about(app, Some(text("about")), Some(about_metadata))?;
    let settings = MenuItem::with_id(
        app,
        SETTINGS_ITEM_ID,
        text("settings"),
        true,
        Some("CmdOrCtrl+,"),
    )?;
    let services = PredefinedMenuItem::services(app, Some(text("services")))?;
    let hide = PredefinedMenuItem::hide(app, Some(text("hide")))?;
    let hide_others = PredefinedMenuItem::hide_others(app, Some(text("hide_others")))?;
    let show_all = PredefinedMenuItem::show_all(app, Some(text("show_all")))?;
    let quit = PredefinedMenuItem::quit(app, Some(text("quit")))?;
    // macOS always titles the first menu with the bundle name, whatever the
    // text here.
    let app_menu = Submenu::with_items(
        app,
        spec.app_name,
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &services,
            &PredefinedMenuItem::separator(app)?,
            &hide,
            &hide_others,
            &show_all,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    for (key, item) in [
        ("about", &about as &dyn IsMenuItem<R>),
        ("settings", &settings),
        ("services", &services),
        ("hide", &hide),
        ("hide_others", &hide_others),
        ("show_all", &show_all),
        ("quit", &quit),
    ] {
        texts.track(key, item);
    }

    let file_menu = Submenu::new(app, text("file"), true)?;
    texts.track("file", &file_menu);
    for group in spec.file_groups {
        for action in group.iter() {
            let item = MenuItem::with_id(
                app,
                action.id,
                text(action.text_key),
                true,
                action.accelerator,
            )?;
            file_menu.append(&item)?;
            texts.track(action.text_key, &item);
        }
        file_menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    let close_window = PredefinedMenuItem::close_window(app, Some(text("close_window")))?;
    file_menu.append(&close_window)?;
    texts.track("close_window", &close_window);

    let undo = PredefinedMenuItem::undo(app, Some(text("undo")))?;
    let redo = PredefinedMenuItem::redo(app, Some(text("redo")))?;
    let cut = PredefinedMenuItem::cut(app, Some(text("cut")))?;
    let copy = PredefinedMenuItem::copy(app, Some(text("copy")))?;
    let paste = PredefinedMenuItem::paste(app, Some(text("paste")))?;
    let select_all = PredefinedMenuItem::select_all(app, Some(text("select_all")))?;
    let edit_menu = Submenu::with_items(
        app,
        text("edit"),
        true,
        &[
            &undo,
            &redo,
            &PredefinedMenuItem::separator(app)?,
            &cut,
            &copy,
            &paste,
            &select_all,
        ],
    )?;
    for (key, item) in [
        ("edit", &edit_menu as &dyn IsMenuItem<R>),
        ("undo", &undo),
        ("redo", &redo),
        ("cut", &cut),
        ("copy", &copy),
        ("paste", &paste),
        ("select_all", &select_all),
    ] {
        texts.track(key, item);
    }

    // AppKit names the full screen item itself ("Enter Full Screen" / "Exit
    // Full Screen", in the system language), so it has no translation key.
    let view_menu = Submenu::with_items(
        app,
        text("view"),
        true,
        &[&PredefinedMenuItem::fullscreen(app, None)?],
    )?;
    texts.track("view", &view_menu);

    let minimize = PredefinedMenuItem::minimize(app, Some(text("minimize")))?;
    let zoom = PredefinedMenuItem::maximize(app, Some(text("zoom")))?;
    // "Close Window" sits in File, as in Apple's apps (Notes, TextEdit).
    let window_menu = Submenu::with_items(app, text("window"), true, &[&minimize, &zoom])?;
    // macOS appends the window list and "Bring All to Front" to this menu.
    window_menu.set_as_windows_menu_for_nsapp()?;
    for (key, item) in [
        ("window", &window_menu as &dyn IsMenuItem<R>),
        ("minimize", &minimize),
        ("zoom", &zoom),
    ] {
        texts.track(key, item);
    }

    let menu = Menu::with_items(
        app,
        &[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu],
    )?;
    Ok((menu, texts))
}

/// Translate the menu into the app's language. `texts` maps the keys of
/// `desktop.menu.*` to their texts; unknown keys and unusable texts are
/// ignored. No-op where the shell has no menu (Windows, Linux).
#[tauri::command]
pub fn desktop_menu_localize(app: AppHandle, texts: HashMap<String, String>) -> Result<(), String> {
    match app.try_state::<MenuTexts<Wry>>() {
        Some(menu) => menu.apply(&texts).map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NEW_ITEM: MenuAction = MenuAction {
        id: "new-item",
        text_key: "new_item",
        accelerator: Some("CmdOrCtrl+N"),
        event: "desktop-menu:new-item",
    };

    const SPEC: MenuSpec = MenuSpec {
        app_name: "re/test",
        texts: &[
            ("about", "About re/test"),
            ("hide", "Hide re/test"),
            ("quit", "Quit re/test"),
            ("new_item", "New Item"),
        ],
        file_groups: &[&[NEW_ITEM]],
    };

    #[test]
    fn a_complete_spec_passes_the_check() {
        assert_eq!(SPEC.check(), Ok(()));
    }

    #[test]
    fn common_texts_have_unique_usable_keys() {
        let mut keys: Vec<&str> = COMMON_TEXTS.iter().map(|(k, _)| *k).collect();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), COMMON_TEXTS.len());
        for (key, text) in COMMON_TEXTS {
            assert_eq!(
                usable_text(text, MAX_TEXT_CHARS),
                Some(*text),
                "default text of {key}"
            );
        }
        for key in APP_TEXT_KEYS {
            assert!(!COMMON_TEXTS.iter().any(|(k, _)| *k == key), "{key}");
        }
    }

    #[test]
    fn app_texts_come_first_then_the_common_ones() {
        assert_eq!(SPEC.default_text("quit"), "Quit re/test");
        assert_eq!(SPEC.default_text("new_item"), "New Item");
        assert_eq!(SPEC.default_text("settings"), "Settings…");
        assert_eq!(SPEC.default_text("no_such_item"), "");
    }

    #[test]
    fn only_our_items_send_events() {
        assert_eq!(
            event_for_item(&SPEC, "settings"),
            Some("desktop-menu:settings")
        );
        assert_eq!(
            event_for_item(&SPEC, "new-item"),
            Some("desktop-menu:new-item")
        );
        assert_eq!(event_for_item(&SPEC, "quit"), None);
    }

    #[test]
    fn an_incomplete_spec_fails_the_check() {
        let missing_app_name = MenuSpec {
            texts: &[("about", "About"), ("hide", "Hide"), ("new_item", "New")],
            ..SPEC
        };
        assert!(missing_app_name.check().is_err());

        let duplicate_key = MenuSpec {
            texts: &[
                ("about", "About"),
                ("hide", "Hide"),
                ("quit", "Quit"),
                ("new_item", "New"),
                ("copy", "Copy that"),
            ],
            ..SPEC
        };
        assert!(duplicate_key.check().is_err());

        let action_without_text = MenuSpec {
            texts: &[("about", "About"), ("hide", "Hide"), ("quit", "Quit")],
            ..SPEC
        };
        assert!(action_without_text.check().is_err());

        const SETTINGS_TWICE: MenuAction = MenuAction {
            id: SETTINGS_ITEM_ID,
            ..NEW_ITEM
        };
        let taken_id = MenuSpec {
            file_groups: &[&[SETTINGS_TWICE]],
            ..SPEC
        };
        assert!(taken_id.check().is_err());

        let unusable_text = MenuSpec {
            texts: &[
                ("about", "About"),
                ("hide", "Hide"),
                ("quit", "Quit\nnow"),
                ("new_item", "New"),
            ],
            ..SPEC
        };
        assert!(unusable_text.check().is_err());
    }
}
