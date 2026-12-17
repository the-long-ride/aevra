//! Platform-scoped foreground input; unbound X11 input is never dispatched.
use crate::backend::ActRequest;
#[cfg(target_os = "macos")]
use crate::portable_action::prepare;
#[cfg(target_os = "macos")]
use crate::portable_contract::{KeySink, TextSink};
#[cfg(target_os = "macos")]
use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};

#[cfg(target_os = "linux")]
#[path = "portable_input_linux_policy.rs"]
mod linux_policy;
#[cfg(target_os = "macos")]
fn error(_: impl std::fmt::Display) -> String {
    "DESKTOP_OUTCOME_UNKNOWN: native input was refused or interrupted; observe before sending further input".into()
}
#[cfg(target_os = "macos")]
fn open() -> Result<Enigo, String> {
    crate::portable_pixels::ensure_session()?;
    Enigo::new(&Settings{open_prompt_to_get_permissions:false,release_keys_when_dropped:true,..Settings::default()})
        .map_err(|_|"DESKTOP_PERMISSION_REQUIRED: native input unavailable; grant Accessibility on macOS, then reconnect".into())
}
#[cfg(target_os = "linux")]
pub fn require_available() -> Result<(), String> {
    linux_policy::with_scoped_wayland(crate::wayland::active(), || Ok(()))
}

#[cfg(target_os = "macos")]
pub fn require_available() -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "linux")]
pub fn pointer() -> Result<(i32, i32), String> {
    linux_policy::with_scoped_wayland(crate::wayland::active(), crate::wayland::pointer)
}
#[cfg(target_os = "macos")]
pub fn pointer() -> Result<(i32, i32), String> {
    use core_graphics::{
        event::CGEvent,
        event_source::{CGEventSource, CGEventSourceStateID},
    };
    let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|_| "DESKTOP_INPUT_REFUSED: Quartz pointer source unavailable".to_string())?;
    let event = CGEvent::new(source)
        .map_err(|_| "DESKTOP_INPUT_REFUSED: Quartz pointer location unavailable".to_string())?;
    let p = event.location();
    // Quartz already uses the global top-left logical coordinate system. Do
    // not flip with a physical display height (incorrect on Retina displays).
    crate::portable_contract::logical_pointer(p.x, p.y)
}
#[cfg(target_os = "linux")]
pub fn ready() -> bool {
    linux_policy::with_scoped_wayland(crate::wayland::active(), || Ok(crate::wayland::ready()))
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
pub fn ready() -> bool {
    open().is_ok()
}
#[cfg(target_os = "macos")]
fn key(name: &str) -> Result<Key, String> {
    Ok(match name {
        "ctrl" => Key::Control,
        "alt" => Key::Alt,
        "shift" => Key::Shift,
        "meta" => Key::Meta,
        "enter" | "return" => Key::Return,
        "escape" | "esc" => Key::Escape,
        "tab" => Key::Tab,
        "space" => Key::Space,
        "backspace" => Key::Backspace,
        "delete" | "del" => Key::Delete,
        #[cfg(not(target_os = "macos"))]
        "insert" => Key::Insert,
        "up" => Key::UpArrow,
        "down" => Key::DownArrow,
        "left" => Key::LeftArrow,
        "right" => Key::RightArrow,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" => Key::PageUp,
        "pagedown" => Key::PageDown,
        "f1" => Key::F1,
        "f2" => Key::F2,
        "f3" => Key::F3,
        "f4" => Key::F4,
        "f5" => Key::F5,
        "f6" => Key::F6,
        "f7" => Key::F7,
        "f8" => Key::F8,
        "f9" => Key::F9,
        "f10" => Key::F10,
        "f11" => Key::F11,
        "f12" => Key::F12,
        "f13" => Key::F13,
        "f14" => Key::F14,
        "f15" => Key::F15,
        "f16" => Key::F16,
        "f17" => Key::F17,
        "f18" => Key::F18,
        "f19" => Key::F19,
        "f20" => Key::F20,
        #[cfg(not(target_os = "macos"))]
        "f21" => Key::F21,
        #[cfg(not(target_os = "macos"))]
        "f22" => Key::F22,
        #[cfg(not(target_os = "macos"))]
        "f23" => Key::F23,
        #[cfg(not(target_os = "macos"))]
        "f24" => Key::F24,
        _ if name.len() == 1 => Key::Unicode(name.chars().next().expect("validated key name")),
        _ => {
            return Err("DESKTOP_INPUT_REFUSED: key is unavailable on this operating system".into())
        }
    })
}
#[cfg(target_os = "macos")]
struct Sink(Enigo);
#[cfg(target_os = "macos")]
impl KeySink for Sink {
    type Key = Key;
    fn key(&mut self, key: &Key, down: bool) -> Result<(), String> {
        self.0
            .key(
                *key,
                if down {
                    Direction::Press
                } else {
                    Direction::Release
                },
            )
            .map_err(error)
    }
}
#[cfg(target_os = "macos")]
impl TextSink for Sink {
    fn text(&mut self, text: &str) -> Result<(), String> {
        self.0.text(text).map_err(error)
    }
}

#[cfg(target_os = "macos")]
impl crate::input_executor::InputSink for Sink {
    fn move_pointer(&mut self, x: i32, y: i32) -> Result<(), String> {
        self.0.move_mouse(x, y, Coordinate::Abs).map_err(error)
    }
    fn button(&mut self, down: bool) -> Result<(), String> {
        self.0
            .button(
                Button::Left,
                if down {
                    Direction::Press
                } else {
                    Direction::Release
                },
            )
            .map_err(error)
    }
    fn scroll(&mut self, steps: i32) -> Result<(), String> {
        self.0.scroll(steps, Axis::Vertical).map_err(error)
    }
}
#[cfg(target_os = "linux")]
pub fn perform(
    request: &ActRequest,
    guard: impl FnMut() -> Result<(), String>,
) -> Result<bool, String> {
    linux_policy::with_scoped_wayland(crate::wayland::active(), || {
        crate::wayland_input::perform(request, guard)
    })
}

#[cfg(target_os = "macos")]
pub fn perform(
    request: &ActRequest,
    mut guard: impl FnMut() -> Result<(), String>,
) -> Result<bool, String> {
    let action = prepare(request, key)?;
    guard()?;
    let mut sink = Sink(open()?);
    crate::input_executor::execute(&mut sink, action, guard)
}
