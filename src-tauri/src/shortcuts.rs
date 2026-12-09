// Global shortcuts — driven by settings, re-registrable at runtime — plus
// the double-tap capture hook (doubletap.rs) that lives alongside them.

use std::sync::Mutex;

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::doubletap::DoubleTap;
use crate::panel::off_main;
use crate::settings::Settings;

/// Which global shortcuts registered after a settings save.
#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SaveSettingsResult {
    pub toggle_panel_ok: bool,
    pub capture_clipboard_ok: bool,
    pub snap_window_ok: bool,
}

#[derive(Clone, Copy)]
enum Action {
    Toggle,
    Capture,
    Snap,
}

/// Electron-style accelerators → what the global-hotkey parser accepts.
pub fn normalize_accelerator(accelerator: &str) -> String {
    accelerator
        .split('+')
        .map(|part| match part {
            "Plus" => "Equal",
            "Return" => "Enter",
            "Esc" => "Escape",
            other => other,
        })
        .collect::<Vec<_>>()
        .join("+")
}

pub fn parse_accelerator(accelerator: &str) -> Option<Shortcut> {
    normalize_accelerator(accelerator).parse::<Shortcut>().ok()
}

#[derive(Default)]
pub struct Shortcuts {
    double_tap: Mutex<Option<DoubleTap>>,
}

impl Shortcuts {
    /// (Re-)register everything from the settings. Reports which shortcuts took.
    pub fn apply(&self, app: &AppHandle, settings: &Settings) -> SaveSettingsResult {
        let gs = app.global_shortcut();
        if let Err(err) = gs.unregister_all() {
            eprintln!("[oxide] could not clear global shortcuts: {err}");
        }
        let sc = &settings.shortcuts;
        let result = SaveSettingsResult {
            toggle_panel_ok: register(app, &sc.toggle_panel, Action::Toggle),
            capture_clipboard_ok: register(app, &sc.capture_clipboard, Action::Capture),
            snap_window_ok: register(app, &sc.snap_window, Action::Snap),
        };

        let mut double_tap = self.double_tap.lock().unwrap_or_else(|e| e.into_inner());
        let wanted = sc.double_shift_capture.then_some((sc.double_shift_window_ms, sc.double_tap_key));
        let running = double_tap.as_ref().map(DoubleTap::config);
        if wanted != running {
            if let Some(old) = double_tap.take() {
                old.stop();
            }
            if let Some((tap_ms, key)) = wanted {
                let app = app.clone();
                *double_tap = DoubleTap::start(tap_ms, key, move || crate::capture_clipboard(&app));
            }
        }
        result
    }

    pub fn dispose(&self, app: &AppHandle) {
        let _ = app.global_shortcut().unregister_all();
        if let Some(old) = self.double_tap.lock().unwrap_or_else(|e| e.into_inner()).take() {
            old.stop();
        }
    }
}

fn register(app: &AppHandle, accelerator: &str, action: Action) -> bool {
    if accelerator.is_empty() {
        return true; // left unset on purpose — nothing to register
    }
    let Some(shortcut) = parse_accelerator(accelerator) else {
        eprintln!("[oxide] invalid shortcut {accelerator}");
        return false;
    };
    let result = app.global_shortcut().on_shortcut(shortcut, move |app, _shortcut, event| {
        if event.state != ShortcutState::Pressed {
            return;
        }
        match action {
            Action::Toggle => off_main(app, |panel| panel.toggle()),
            Action::Capture => {
                let app = app.clone();
                std::thread::spawn(move || crate::capture_clipboard(&app));
            }
            Action::Snap => {
                let app2 = app.clone();
                off_main(app, move |panel| {
                    let s = app2.state_settings();
                    panel.snap_to(s.snap_position, s.snap_display);
                });
            }
        }
    });
    match result {
        Ok(()) => true,
        Err(err) => {
            eprintln!("[oxide] could not register {accelerator} (in use?): {err}");
            false
        }
    }
}

/// Small helper so closures can read the current settings.
trait SettingsExt {
    fn state_settings(&self) -> Settings;
}

impl SettingsExt for AppHandle {
    fn state_settings(&self) -> Settings {
        use tauri::Manager;
        self.state::<crate::AppCtx>().settings.current()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_every_accelerator_the_recorder_can_produce() {
        for acc in [
            "CommandOrControl+Shift+Space",
            "CommandOrControl+Shift+C",
            "CommandOrControl+Shift+M",
            "Alt+Shift+1",
            "CommandOrControl+Alt+F12",
            "CommandOrControl+Plus",
            "CommandOrControl+Up",
            "CommandOrControl+PageDown",
            "Shift+Alt+,",
            "CommandOrControl+/",
            "CommandOrControl+Enter",
            "CommandOrControl+Backspace",
            "CommandOrControl+Delete",
        ] {
            assert!(parse_accelerator(acc).is_some(), "{acc} did not parse");
        }
        assert!(parse_accelerator("Nonsense+Key").is_none());
    }
}
