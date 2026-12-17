//! Native Linux foreground input is routed only through the scoped Wayland backend.

pub(super) fn with_scoped_wayland<T>(
    wayland: bool,
    operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    if !wayland {
        return Err("DESKTOP_INPUT_REFUSED: X11 foreground input is unavailable because delivery cannot be confined to the approved window. Use authorized accessibility actions or a supported Wayland session.".into());
    }
    operation()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn x11_refuses_without_invoking_even_a_ready_dispatcher() {
        let dispatched = Cell::new(0);
        let result = with_scoped_wayland(false, || {
            dispatched.set(dispatched.get() + 1);
            Ok(())
        });
        assert_eq!(dispatched.get(), 0);
        let error = result.unwrap_err();
        assert!(error.starts_with("DESKTOP_INPUT_REFUSED:"));
        assert!(error.contains("X11"));
    }

    #[test]
    fn scoped_wayland_preserves_dispatch_and_provider_errors() {
        assert_eq!(with_scoped_wayland(true, || Ok(7)), Ok(7));
        assert_eq!(
            with_scoped_wayland(true, || Err::<(), _>("provider unavailable".into())),
            Err("provider unavailable".into())
        );
    }
}
