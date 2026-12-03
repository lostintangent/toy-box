//! Physical keys: a DOM `code` becomes its Linux evdev code plus 8, the keycode under the evdev
//! keymaps Xorg, Xvfb and XWayland use by default.

#[rustfmt::skip]
const EVDEV: &[(&str, u8)] = &[
    ("Escape", 1), ("Digit1", 2), ("Digit2", 3), ("Digit3", 4), ("Digit4", 5),
    ("Digit5", 6), ("Digit6", 7), ("Digit7", 8), ("Digit8", 9), ("Digit9", 10),
    ("Digit0", 11), ("Minus", 12), ("Equal", 13), ("Backspace", 14), ("Tab", 15),
    ("KeyQ", 16), ("KeyW", 17), ("KeyE", 18), ("KeyR", 19), ("KeyT", 20),
    ("KeyY", 21), ("KeyU", 22), ("KeyI", 23), ("KeyO", 24), ("KeyP", 25),
    ("BracketLeft", 26), ("BracketRight", 27), ("Enter", 28), ("ControlLeft", 29),
    ("KeyA", 30), ("KeyS", 31), ("KeyD", 32), ("KeyF", 33), ("KeyG", 34),
    ("KeyH", 35), ("KeyJ", 36), ("KeyK", 37), ("KeyL", 38), ("Semicolon", 39),
    ("Quote", 40), ("Backquote", 41), ("ShiftLeft", 42), ("Backslash", 43),
    ("KeyZ", 44), ("KeyX", 45), ("KeyC", 46), ("KeyV", 47), ("KeyB", 48),
    ("KeyN", 49), ("KeyM", 50), ("Comma", 51), ("Period", 52), ("Slash", 53),
    ("ShiftRight", 54), ("NumpadMultiply", 55), ("AltLeft", 56), ("Space", 57),
    ("CapsLock", 58), ("F1", 59), ("F2", 60), ("F3", 61), ("F4", 62), ("F5", 63),
    ("F6", 64), ("F7", 65), ("F8", 66), ("F9", 67), ("F10", 68), ("NumLock", 69),
    ("ScrollLock", 70), ("Numpad7", 71), ("Numpad8", 72), ("Numpad9", 73),
    ("NumpadSubtract", 74), ("Numpad4", 75), ("Numpad5", 76), ("Numpad6", 77),
    ("NumpadAdd", 78), ("Numpad1", 79), ("Numpad2", 80), ("Numpad3", 81),
    ("Numpad0", 82), ("NumpadDecimal", 83), ("IntlBackslash", 86), ("F11", 87),
    ("F12", 88), ("NumpadEnter", 96), ("ControlRight", 97), ("NumpadDivide", 98),
    ("PrintScreen", 99), ("AltRight", 100), ("Home", 102), ("ArrowUp", 103),
    ("PageUp", 104), ("ArrowLeft", 105), ("ArrowRight", 106), ("End", 107),
    ("ArrowDown", 108), ("PageDown", 109), ("Insert", 110), ("Delete", 111),
    ("NumpadEqual", 117), ("Pause", 119), ("MetaLeft", 125), ("MetaRight", 126),
    ("ContextMenu", 127),
];

/// The X keycode for a DOM `code`, if it names a key this table knows.
pub fn keycode(code: &str) -> Option<u8> {
    EVDEV
        .iter()
        .find(|(name, _)| *name == code)
        .map(|(_, evdev)| evdev + 8)
}

/// The keysym that types a character.
pub fn keysym(character: char) -> u32 {
    match character {
        '\n' | '\r' => 0xff0d,
        '\t' => 0xff09,
        '\u{8}' => 0xff08,
        ' '..='~' | '\u{a0}'..='\u{ff}' => character as u32,
        _ => 0x0100_0000 | character as u32,
    }
}
