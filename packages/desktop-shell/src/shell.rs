//! The start of a desktop shell, the same for every app: the builder with the
//! plugins and the menu, and the main window.
//!
//! Each shell bundles the same static SPA build as its Capacitor shells and
//! loads it from the local `tauri://localhost` origin. Loading code locally,
//! never over the network, is the point (structural mitigation of CORE-12).
//!
//! An app's `run()` is then:
//!
//! ```ignore
//! let context = tauri::generate_context!();
//! reborn_desktop::shell::builder(&context, &SHELL)
//!     .setup(|app| {
//!         // the app's own state
//!         reborn_desktop::shell::open_main_window(app.handle(), &SHELL)?;
//!         Ok(())
//!     })
//!     .invoke_handler(tauri::generate_handler![/* the app's command list */])
//!     .run(context)
//! ```
//!
//! Window chrome: a transparent title bar (`tauri.conf.json` of the app) over
//! the window background in the app's colour ([`ShellSpec::title_bar_color`]).
//! Window size and position persist through `tauri-plugin-window-state` (Rust
//! side only).
//!
//! The webview's data (IndexedDB with decrypted shadow indexes) is kept out of
//! Time Machine at every launch, before anything else ([`builder`]).
//!
//! The main window is created here, not from the config (`create: false` in
//! the app's `tauri.conf.json`), to hand it the link policy of
//! `external_links`: web pages and mail open in the default app, the window
//! itself never leaves the bundled app.

use tauri::webview::NewWindowResponse;
use tauri::window::Color;
use tauri::{AppHandle, Builder, Context, Manager, Runtime, Webview, WebviewWindowBuilder, Wry};
use tauri_plugin_window_state::StateFlags;

use crate::{backup_exclusion, backup_reminder, external_links, menu};

/// Label of the only window, from the app's `tauri.conf.json`. Every
/// capability of the app names this window.
pub const MAIN_WINDOW: &str = "main";

/// What differs between the apps in the parts of the shell built here.
pub struct ShellSpec {
    /// Colour of the native window, seen through the transparent title bar
    /// (the app's brand colour).
    pub title_bar_color: Color,
    /// The app menu (macOS).
    pub menu: menu::MenuSpec,
    /// The identifiers of the app's overdue-backup reminders in the
    /// notification center (`backup_reminder_*` commands).
    pub backup_reminders: backup_reminder::Identifiers,
}

/// The builder every shell starts from: the Time Machine exclusion of the
/// webview's data, the plugins, the identifiers of the app's backup reminders
/// (state of the `backup_reminder_*` commands) and, on macOS, the app menu.
///
/// The exclusion runs here, before the window (and with it WebKit) exists, so
/// on a fresh install the flag is set before the first write to the webview's
/// store.
pub fn builder(context: &Context<Wry>, spec: &'static ShellSpec) -> Builder<Wry> {
    backup_exclusion::exclude_web_data(&context.config().identifier);

    let builder = tauri::Builder::default()
        .manage(spec.backup_reminders)
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(window_state_flags())
                .build(),
        );

    // The menu bar is a macOS thing; Windows and Linux get none (D5).
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(move |app| {
            let (menu, texts) = menu::build(app, &spec.menu)?;
            app.manage(texts);
            Ok(menu)
        })
        .on_menu_event(move |app, event| {
            use tauri::Emitter;
            if let Some(name) = menu::event_for_item(&spec.menu, event.id().as_ref()) {
                // Best effort: without a listener (page still loading) the
                // click simply does nothing.
                let _ = app.emit(name, ());
            }
        });
    #[cfg(not(target_os = "macos"))]
    let _ = spec;

    builder
}

/// Creates the main window with its link policy and title bar colour. Call
/// from the app's `setup`.
pub fn open_main_window<R: Runtime>(app: &AppHandle<R>, spec: &ShellSpec) -> tauri::Result<()> {
    create_main_window(app)?;
    paint_title_bar(app, spec.title_bar_color);
    #[cfg(debug_assertions)]
    allow_devtools_shortcut(app);
    Ok(())
}

/// Creates the main window from its entry in `tauri.conf.json`, with the link
/// policy of `external_links`.
fn create_main_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN_WINDOW)
        .cloned()
        .ok_or_else(|| tauri::Error::WindowNotFound)?;
    WebviewWindowBuilder::from_config(app, &config)?
        .on_navigation(external_links::on_navigation)
        .on_new_window(|url, _features| {
            external_links::on_new_window(&url);
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

/// Paints the native window (not the webview) in `color`, so the transparent
/// title bar shows it.
///
/// Not through `backgroundColor` in `tauri.conf.json`: that one goes to the
/// webview too, where wry turns off the WKWebView's own background through
/// `drawsBackground`, a private WebKit key (a risk for Mac App Store review,
/// D4). The webview keeps its default opaque background, the page paints its
/// own, and WebKit gets the simpler opaque case. (Stale paint in the re/notes
/// editor is a separate WebKit issue, see its `src/lib/editor/desktop-repaint.ts`.)
fn paint_title_bar<R: Runtime>(app: &AppHandle<R>, color: Color) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let webview: &Webview<R> = window.as_ref();
    // Best effort: a failure leaves the system title bar color, nothing else.
    let _ = webview.window().set_background_color(Some(color));
}

/// What the window remembers between launches. Not the full screen state: a
/// window restored straight into full screen opens in its own Space, which is
/// more surprising than helpful. Not visibility or decorations either - the
/// window always opens visible, with the chrome from `tauri.conf.json`.
fn window_state_flags() -> StateFlags {
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED
}

/// Debug builds only: lets Cmd+Option+I open the Web Inspector.
///
/// Tauri injects that shortcut into debug builds, and it goes through the IPC
/// command `plugin:webview|internal_toggle_devtools`, which `core:default`
/// used to grant. The page's capability no longer includes it, so the debug
/// build adds it at runtime. Release builds compile neither the shortcut nor
/// the command (no `devtools` feature), and their capabilities stay exactly
/// as written in the app's `capabilities/`.
///
/// Public for the app's ACL tests (`capability_tests.rs`).
#[cfg(debug_assertions)]
pub fn allow_devtools_shortcut<R: Runtime>(app: &AppHandle<R>) {
    use tauri::ipc::CapabilityBuilder;
    let capability = CapabilityBuilder::new("debug-devtools-shortcut")
        .window(MAIN_WINDOW)
        .permission("core:webview:allow-internal-toggle-devtools");
    // A failure only costs the shortcut; the Inspector stays reachable from
    // the context menu and from Safari's Develop menu.
    if let Err(error) = app.add_capability(capability) {
        eprintln!("[desktop] devtools shortcut unavailable: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_remembers_its_frame_but_not_full_screen() {
        let flags = window_state_flags();
        assert!(flags.contains(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED));
        assert!(!flags.contains(StateFlags::FULLSCREEN));
        assert!(!flags.contains(StateFlags::VISIBLE));
        assert!(!flags.contains(StateFlags::DECORATIONS));
    }
}
