//! No keyboard or pointer dispatch on the private X server, even with matching focus.
use super::*;
use crate::backend::{DesktopBackend, TargetIdentityRequest, WindowIdentity};
use x11rb::protocol::Event;

pub(super) fn verify(
    backend: &impl DesktopBackend,
    target: &WindowIdentity,
    display: &str,
    original: u32,
) {
    let (c, n) = x11rb::connect(Some(display)).unwrap();
    let root = c.setup().roots[n].root;
    let blocked = c.generate_id().unwrap();
    c.create_window(
        x11rb::COPY_DEPTH_FROM_PARENT,
        blocked,
        root,
        500,
        300,
        100,
        100,
        0,
        WindowClass::INPUT_OUTPUT,
        c.setup().roots[n].root_visual,
        &CreateWindowAux::new().event_mask(
            EventMask::KEY_PRESS
                | EventMask::KEY_RELEASE
                | EventMask::BUTTON_PRESS
                | EventMask::BUTTON_RELEASE,
        ),
    )
    .unwrap()
    .check()
    .unwrap();
    c.map_window(blocked).unwrap().check().unwrap();
    let active = c
        .intern_atom(false, b"_NET_ACTIVE_WINDOW")
        .unwrap()
        .reply()
        .unwrap()
        .atom;
    let focus = |window| {
        c.change_property32(PropMode::REPLACE, root, active, AtomEnum::WINDOW, &[window])
            .unwrap()
            .check()
            .unwrap();
        c.set_input_focus(InputFocus::PARENT, window, x11rb::CURRENT_TIME)
            .unwrap()
            .check()
            .unwrap();
        c.flush().unwrap();
    };
    let identity = backend
        .target_identity(TargetIdentityRequest {
            window_id: target.window_id.clone(),
        })
        .unwrap();
    let action = |value| {
        let mut request: ActRequest = serde_json::from_value(value).unwrap();
        request.expected_target = Some(identity.clone());
        request
    };
    for (window, phase) in [(original, "approved focus"), (blocked, "blocked focus")] {
        focus(window);
        for value in [
            serde_json::json!({"op":"click","x":30,"y":40}),
            serde_json::json!({"op":"type","text":"native fixture"}),
            serde_json::json!({"op":"key","keys":"ctrl+a"}),
            serde_json::json!({"op":"scroll","deltaY":120}),
        ] {
            assert_x11_refusal(&backend.act(action(value)).unwrap_err());
        }
        assert_no_effects(&c, phase);
    }
}

pub(super) fn assert_no_effects(c: &impl Connection, phase: &str) {
    c.get_input_focus().unwrap().reply().unwrap();
    while let Some(event) = c.poll_for_event().unwrap() {
        assert!(
            !matches!(
                event,
                Event::KeyPress(_)
                    | Event::KeyRelease(_)
                    | Event::ButtonPress(_)
                    | Event::ButtonRelease(_)
            ),
            "blocked window received input ({phase})"
        );
    }
}
