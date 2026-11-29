//! Window drag on macOS: the mini player and the main window's caption bar.
//!
//! `performWindowDragWithEvent:` uses the event's location as the point the
//! cursor holds on to, so that event has to be the mouse-down, in this window's
//! coordinates. tao's `start_dragging` passes along whatever `NSApp.currentEvent`
//! is by the time the IPC call arrives. The webview's mouse-down travels through
//! the WebContent process and back first, so by then the current event is often
//! a different one. tao also rebuilds one event kind from
//! `NSEvent::mouseLocation`, which is in *screen* coordinates, as a window
//! event. Either way AppKit gets a grab point that isn't under the cursor, and
//! the window jumps on the first move so that point lands there. In the mini
//! window that point came out as the top-left corner.
//!
//! So: use the current event only when it really is this window's left
//! mouse-down or drag. Otherwise build a mouse-down at the cursor's current
//! position in window coordinates (`mouseLocationOutsideOfEventStream`).

use objc2_app_kit::{NSApplication, NSEvent, NSEventModifierFlags, NSEventType, NSWindow};
use objc2_foundation::{MainThreadMarker, NSProcessInfo};

pub fn start(ns_window: &NSWindow, mtm: MainThreadMarker) -> Result<(), String> {
    // The button may already be up: a quick click (typically the click that
    // activates an unfocused window) finishes before the IPC call lands. A drag
    // started then has no mouse-up left to end it, so the window follows the
    // cursor until the next click. No button held, no drag.
    if NSEvent::pressedMouseButtons() & 1 == 0 {
        log::debug!("Window drag: left button already released, not dragging");
        return Ok(());
    }
    let window_number = ns_window.windowNumber();
    let current = NSApplication::sharedApplication(mtm).currentEvent();
    let usable = current.as_ref().filter(|e| {
        let kind = e.r#type();
        (kind == NSEventType::LeftMouseDown || kind == NSEventType::LeftMouseDragged)
            && e.windowNumber() == window_number
    });
    if let Some(event) = usable {
        ns_window.performWindowDragWithEvent(event);
        return Ok(());
    }

    log::debug!(
        "Window drag: current event is {:?}, building a mouse-down at the cursor",
        current.as_ref().map(|e| e.r#type().0)
    );
    let flags = current
        .as_ref()
        .map(|e| e.modifierFlags())
        .unwrap_or(NSEventModifierFlags::empty());
    let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseDown,
        ns_window.mouseLocationOutsideOfEventStream(),
        flags,
        NSProcessInfo::processInfo().systemUptime(),
        window_number,
        None,
        0,
        1,
        1.0,
    )
    .ok_or_else(|| "Couldn't build the mouse-down for a window drag".to_string())?;
    ns_window.performWindowDragWithEvent(&event);
    Ok(())
}

/// What a double click on the caption bar does: the user's choice in System
/// Settings → Desktop & Dock → "Double-click a window's title bar to".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DoubleClickAction {
    Zoom,
    Minimize,
    Nothing,
}

/// `AppleActionOnDoubleClick` is "Maximize" (Zoom), "Fill", "Minimize" or
/// "None". Unset, the older `AppleMiniaturizeOnDoubleClick` bool decides, and
/// with neither macOS zooms.
fn action_from_defaults(action: Option<&str>, miniaturize: bool) -> DoubleClickAction {
    match action {
        Some("Minimize") => DoubleClickAction::Minimize,
        Some("None") => DoubleClickAction::Nothing,
        Some(_) => DoubleClickAction::Zoom,
        None if miniaturize => DoubleClickAction::Minimize,
        None => DoubleClickAction::Zoom,
    }
}

pub fn double_click_action() -> DoubleClickAction {
    use objc2_foundation::{NSString, NSUserDefaults};
    let defaults = NSUserDefaults::standardUserDefaults();
    let action = defaults
        .stringForKey(&NSString::from_str("AppleActionOnDoubleClick"))
        .map(|s| s.to_string());
    let miniaturize = defaults.boolForKey(&NSString::from_str("AppleMiniaturizeOnDoubleClick"));
    action_from_defaults(action.as_deref(), miniaturize)
}

/// The user's double-click speed (System Settings → Accessibility), in ms.
pub fn double_click_interval_ms() -> u32 {
    interval_ms_from_secs(NSEvent::doubleClickInterval())
}

/// Seconds → ms, held to a sane range; anything unreadable is AppKit's default.
fn interval_ms_from_secs(secs: f64) -> u32 {
    if secs.is_finite() && secs > 0.0 {
        (secs * 1000.0).round().clamp(150.0, 5000.0) as u32
    } else {
        500
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn double_click_follows_the_system_setting() {
        assert_eq!(action_from_defaults(Some("Maximize"), false), DoubleClickAction::Zoom);
        assert_eq!(action_from_defaults(Some("Fill"), false), DoubleClickAction::Zoom);
        assert_eq!(action_from_defaults(Some("Minimize"), false), DoubleClickAction::Minimize);
        assert_eq!(action_from_defaults(Some("None"), true), DoubleClickAction::Nothing);
        assert_eq!(action_from_defaults(None, true), DoubleClickAction::Minimize);
        assert_eq!(action_from_defaults(None, false), DoubleClickAction::Zoom);
    }

    #[test]
    fn double_click_interval_is_in_ms_and_bounded() {
        assert_eq!(interval_ms_from_secs(0.5), 500);
        assert_eq!(interval_ms_from_secs(0.8), 800);
        assert_eq!(interval_ms_from_secs(0.01), 150);
        assert_eq!(interval_ms_from_secs(60.0), 5000);
        assert_eq!(interval_ms_from_secs(f64::NAN), 500);
        assert_eq!(interval_ms_from_secs(0.0), 500);
    }
}
