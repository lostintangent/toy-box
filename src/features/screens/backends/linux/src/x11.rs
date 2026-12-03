//! X11 hosts: every local X display, listed, captured and driven through x11rb's pure-Rust client.
//! Displays are independent, so one going away ends only its own captures.

use crate::frames::{self, Frames};
use crate::pixels::Rect;
use crate::{fail, keys, send, Failure};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use std::{fs, ptr};
use x11rb::connection::{Connection, RequestConnection};
use x11rb::protocol::composite::{ConnectionExt as _, Redirect};
use x11rb::protocol::damage::{ConnectionExt as _, ReportLevel};
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::res::{ClientIdMask, ClientIdSpec, ConnectionExt as _};
use x11rb::protocol::shm::ConnectionExt as _;
use x11rb::protocol::xfixes::ConnectionExt as _;
use x11rb::protocol::xproto::{
    self, AtomEnum, ClientMessageEvent, ConfigureWindowAux, ConnectionExt as _, EventMask,
    GetPropertyReply, ImageFormat, InputFocus, MapState, Mapping, MappingNotifyEvent, StackMode,
    WindowClass,
};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;
use x11rb::{CURRENT_TIME, NONE};

/// SendEvent's destination for the focused window, or the one under the pointer within it.
const INPUT_FOCUS: xproto::Window = 1;

const UNAVAILABLE: &str = "Screen is unavailable. Its display or window may have closed.";

x11rb::atom_manager! {
    Atoms: AtomsCookie {
        _NET_ACTIVE_WINDOW,
        _NET_CLIENT_LIST,
        _NET_SUPPORTED,
        _NET_WM_NAME,
        _NET_WM_PID,
        UTF8_STRING,
        WM_STATE,
    }
}

/// Every X display this host serves, each with one connection kept while it lives.
#[derive(Default)]
pub struct Displays(Mutex<HashMap<u32, Arc<Display>>>);

impl Displays {
    /// Agents start displays after the backend does, so every call rescans the sockets.
    fn all(&self) -> Vec<Arc<Display>> {
        let numbers = display_numbers();
        self.0
            .lock()
            .unwrap()
            .retain(|number, _| numbers.contains(number));
        numbers
            .into_iter()
            .filter_map(|number| self.get(number).ok())
            .collect()
    }

    fn get(&self, number: u32) -> Result<Arc<Display>, Failure> {
        let cached = self.0.lock().unwrap().get(&number).cloned();
        if let Some(display) = cached.filter(|display| display.alive()) {
            return Ok(display);
        }
        let display = Arc::new(Display::connect(number)?);
        self.0.lock().unwrap().insert(number, display.clone());
        Ok(display)
    }

    pub fn list(&self) -> Value {
        let (mut displays, mut windows) = (Vec::new(), Vec::new());
        for display in self.all() {
            // A display that fails partway, such as an Xvfb exiting, is left out.
            if let Ok((monitors, listed)) = display.list() {
                displays.extend(monitors);
                windows.extend(listed);
            }
        }
        json!({ "displays": displays, "windows": windows })
    }

    /// The display or window an ID names now.
    pub fn resolve(&self, id: &str) -> Result<(Arc<Display>, Source), Failure> {
        let mut parts = id.splitn(4, ':');
        let (Some("x11"), Some(number), Some(kind), Some(name)) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return fail(UNAVAILABLE);
        };
        let display = self.get(number.parse().map_err(|_| Failure(UNAVAILABLE.into()))?)?;
        let source = match kind {
            "display" if !display.xwayland => {
                display
                    .monitor(name)?
                    .ok_or_else(|| Failure(UNAVAILABLE.into()))?;
                Source::Monitor(name.to_string())
            }
            "window" => {
                let window = name
                    .split(':')
                    .next()
                    .and_then(|xid| xid.parse().ok())
                    .ok_or_else(|| Failure(UNAVAILABLE.into()))?;
                if !display.is_listable(window) || display.window_id(window) != id {
                    return fail(UNAVAILABLE);
                }
                Source::Window(window)
            }
            _ => return fail(UNAVAILABLE),
        };
        Ok((display, source))
    }
}

/// The display numbers with a local socket.
fn display_numbers() -> BTreeSet<u32> {
    let entries = fs::read_dir("/tmp/.X11-unix")
        .into_iter()
        .flatten()
        .flatten();
    entries
        .filter_map(|entry| entry.file_name().to_str()?.strip_prefix('X')?.parse().ok())
        .collect()
}

#[derive(Clone)]
pub enum Source {
    /// A RandR monitor, by name.
    Monitor(String),
    Window(xproto::Window),
}

pub struct Display {
    number: u32,
    conn: RustConnection,
    root: xproto::Window,
    atoms: Atoms,
    /// XWayland's root draws nothing, so it lists only windows.
    xwayland: bool,
    shm: bool,
}

impl Display {
    fn connect(number: u32) -> Result<Display, Failure> {
        // x11rb reads `XAUTHORITY` or `~/.Xauthority`, and connects without a cookie when neither
        // has one, which is how Xvfb and WSLg accept clients.
        let (conn, screen) = RustConnection::connect(Some(&format!(":{number}")))?;
        let root = conn.setup().roots[screen].root;
        let atoms = Atoms::new(&conn)?.reply()?;
        // Each extension refuses requests until its version is negotiated.
        conn.damage_query_version(1, 1)?.reply()?;
        conn.xfixes_query_version(5, 0)?.reply()?;
        conn.composite_query_version(0, 4)?.reply()?;
        conn.xtest_get_version(2, 2)?.reply()?;
        let _ = conn.randr_query_version(1, 5).map(|cookie| cookie.reply());
        let _ = conn.res_query_version(1, 2).map(|cookie| cookie.reply());
        let shm = conn
            .shm_query_version()
            .ok()
            .and_then(|cookie| cookie.reply().ok());
        let xwayland = conn.extension_information("XWAYLAND")?.is_some();
        Ok(Display {
            number,
            root,
            atoms,
            xwayland,
            shm: shm
                .is_some_and(|version| (version.major_version, version.minor_version) >= (1, 2)),
            conn,
        })
    }

    fn alive(&self) -> bool {
        self.conn
            .get_input_focus()
            .is_ok_and(|cookie| cookie.reply().is_ok())
    }

    fn list(&self) -> Result<(Vec<Value>, Vec<Value>), Failure> {
        let monitors = if self.xwayland {
            Vec::new()
        } else {
            self.monitors()?
        };
        let count = monitors.len();
        let displays = monitors
            .into_iter()
            .map(|(name, _)| {
                let title = self.monitor_title(&name, count);
                json!({ "id": format!("x11:{}:display:{name}", self.number), "title": title })
            })
            .collect();
        let windows = self
            .windows()?
            .into_iter()
            .map(|window| {
                let (title, application) = self.names(window);
                json!({ "id": self.window_id(window), "title": title, "application": application })
            })
            .collect();
        Ok((displays, windows))
    }

    /// RandR monitors in root coordinates. Xvfb, Xorg and the desktops all report them.
    fn monitors(&self) -> Result<Vec<(String, Rect)>, Failure> {
        let reply = self.conn.randr_get_monitors(self.root, true)?.reply()?;
        let names: Vec<_> = reply
            .monitors
            .iter()
            .map(|monitor| self.conn.get_atom_name(monitor.name))
            .collect::<Result<_, _>>()?;
        reply
            .monitors
            .iter()
            .zip(names)
            .map(|(monitor, name)| {
                let rect = Rect {
                    x: monitor.x.max(0) as usize,
                    y: monitor.y.max(0) as usize,
                    width: monitor.width as usize,
                    height: monitor.height as usize,
                };
                Ok((
                    String::from_utf8_lossy(&name.reply()?.name).into_owned(),
                    rect,
                ))
            })
            .collect()
    }

    fn monitor(&self, name: &str) -> Result<Option<Rect>, Failure> {
        Ok(self
            .monitors()?
            .into_iter()
            .find(|(monitor, _)| monitor == name)
            .map(|(_, rect)| rect))
    }

    /// Managed windows when a window manager lists them, or else the clients of the root's
    /// children, keeping those that are on screen and large enough to be an app's window.
    fn windows(&self) -> Result<Vec<xproto::Window>, Failure> {
        let clients = self.property32(self.root, self.atoms._NET_CLIENT_LIST);
        let candidates = match clients {
            Some(clients) => clients,
            None => {
                let children = self.conn.query_tree(self.root)?.reply()?.children;
                children
                    .into_iter()
                    .map(|child| self.client(child))
                    .collect()
            }
        };
        Ok(candidates
            .into_iter()
            .filter(|&window| self.is_listable(window))
            .collect())
    }

    /// The app's window within a top-level one, which window managers mark with `WM_STATE`: the
    /// window itself, or a child of the frame it was reparented into. A bare server marks neither.
    fn client(&self, window: xproto::Window) -> xproto::Window {
        let managed = |window| self.property(window, self.atoms.WM_STATE).is_some();
        if managed(window) {
            return window;
        }
        let tree = self
            .conn
            .query_tree(window)
            .ok()
            .and_then(|cookie| cookie.reply().ok());
        tree.and_then(|tree| tree.children.into_iter().find(|&child| managed(child)))
            .unwrap_or(window)
    }

    fn is_listable(&self, window: xproto::Window) -> bool {
        let attributes = self
            .conn
            .get_window_attributes(window)
            .ok()
            .and_then(|cookie| cookie.reply().ok());
        let geometry = self
            .conn
            .get_geometry(window)
            .ok()
            .and_then(|cookie| cookie.reply().ok());
        matches!((attributes, geometry), (Some(attributes), Some(geometry))
            if attributes.map_state == MapState::VIEWABLE
                && attributes.class == WindowClass::INPUT_OUTPUT
                && !attributes.override_redirect
                && geometry.width > 40
                && geometry.height > 40)
    }

    /// The window's ID, which names its process and that process's start, so a saved ID never
    /// follows a reused window ID to another app.
    fn window_id(&self, window: xproto::Window) -> String {
        let process = self
            .pid(window)
            .and_then(|pid| Some((pid, process_start(pid)?)));
        match process {
            Some((pid, start)) => format!("x11:{}:window:{window}:{pid}:{start}", self.number),
            None => format!("x11:{}:window:{window}", self.number),
        }
    }

    fn pid(&self, window: xproto::Window) -> Option<u32> {
        let spec = ClientIdSpec {
            client: window,
            mask: ClientIdMask::LOCAL_CLIENT_PID,
        };
        let from_server = self
            .conn
            .res_query_client_ids(&[spec])
            .ok()
            .and_then(|cookie| cookie.reply().ok());
        from_server
            .and_then(|reply| reply.ids.first()?.value.first().copied())
            .or_else(|| {
                self.property32(window, self.atoms._NET_WM_PID)?
                    .first()
                    .copied()
            })
    }

    pub fn title(&self, source: &Source) -> String {
        match source {
            Source::Monitor(name) => {
                self.monitor_title(name, self.monitors().map_or(1, |monitors| monitors.len()))
            }
            Source::Window(window) => self.names(*window).0,
        }
    }

    /// A lone monitor is named for its display, which agents know as `DISPLAY`.
    fn monitor_title(&self, name: &str, monitors: usize) -> String {
        if monitors == 1 {
            format!("Display :{}", self.number)
        } else {
            format!("{name} on :{}", self.number)
        }
    }

    /// A window's title, falling back to its application, and its application.
    fn names(&self, window: xproto::Window) -> (String, String) {
        let application = self.application(window);
        let title = self.window_title(window).or_else(|| application.clone());
        (
            title.unwrap_or_else(|| "Window".into()),
            application.unwrap_or_default(),
        )
    }

    fn window_title(&self, window: xproto::Window) -> Option<String> {
        [
            self.property(window, self.atoms._NET_WM_NAME),
            self.property(window, AtomEnum::WM_NAME.into()),
        ]
        .into_iter()
        .flatten()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .find(|title| !title.is_empty())
    }

    /// The application's class from `WM_CLASS`, falling back to its instance name, then to the
    /// name of its process.
    fn application(&self, window: xproto::Window) -> Option<String> {
        let class = self
            .property(window, AtomEnum::WM_CLASS.into())
            .unwrap_or_default();
        let mut names = class
            .split(|&byte| byte == 0)
            .filter(|name| !name.is_empty());
        let instance = names.next();
        let named = names
            .next()
            .or(instance)
            .map(|name| String::from_utf8_lossy(name).into_owned());
        named.or_else(|| {
            Some(
                fs::read_to_string(format!("/proc/{}/comm", self.pid(window)?))
                    .ok()?
                    .trim()
                    .to_string(),
            )
        })
    }

    fn property(&self, window: xproto::Window, atom: xproto::Atom) -> Option<Vec<u8>> {
        Some(self.property_reply(window, atom)?.value)
    }

    fn property32(&self, window: xproto::Window, atom: xproto::Atom) -> Option<Vec<u32>> {
        let reply = self.property_reply(window, atom)?;
        let values = reply.value32()?.collect();
        Some(values)
    }

    fn property_reply(
        &self,
        window: xproto::Window,
        atom: xproto::Atom,
    ) -> Option<GetPropertyReply> {
        let cookie = self
            .conn
            .get_property(false, window, atom, AtomEnum::ANY, 0, u32::MAX);
        cookie
            .ok()?
            .reply()
            .ok()
            .filter(|reply| reply.type_ != NONE)
    }

    /// Redirects a window offscreen, so it can be read even where it's covered. Automatic
    /// redirection keeps it drawing on screen, and the server counts each redirect until its
    /// unredirect, so captures, thumbnails and a compositor's own redirection don't interfere.
    fn redirect(&self, window: xproto::Window) {
        let _ = self
            .conn
            .composite_redirect_window(window, Redirect::AUTOMATIC)
            .map(|cookie| cookie.check());
    }

    fn unredirect(&self, window: xproto::Window) {
        let _ = self
            .conn
            .composite_unredirect_window(window, Redirect::AUTOMATIC);
        let _ = self.conn.flush();
    }

    /// A window's offscreen pixmap and where its contents start within it, past the border.
    fn window_pixmap(
        &self,
        window: xproto::Window,
    ) -> Result<(xproto::Pixmap, u16, u16, u16), Failure> {
        let geometry = self
            .conn
            .get_geometry(window)?
            .reply()
            .map_err(|_| Failure("The window closed.".into()))?;
        let pixmap = self.conn.generate_id()?;
        self.conn
            .composite_name_window_pixmap(window, pixmap)?
            .check()?;
        Ok((
            pixmap,
            geometry.border_width,
            geometry.width,
            geometry.height,
        ))
    }

    /// Reads a rectangle of a drawable as packed BGRX.
    fn image(
        &self,
        drawable: xproto::Drawable,
        x: i16,
        y: i16,
        width: u16,
        height: u16,
    ) -> Result<Vec<u8>, Failure> {
        let reply = self
            .conn
            .get_image(ImageFormat::Z_PIXMAP, drawable, x, y, width, height, !0)?
            .reply()?;
        require_bgrx(reply.depth)?;
        Ok(reply.data)
    }

    pub fn thumbnail(
        &self,
        source: &Source,
        size: usize,
        quality: f64,
    ) -> Result<Vec<u8>, Failure> {
        let (pixels, width, height) = match source {
            Source::Monitor(name) => {
                let rect = self
                    .monitor(name)?
                    .ok_or_else(|| Failure(UNAVAILABLE.into()))?;
                let (width, height) = (rect.width as u16, rect.height as u16);
                (
                    self.image(self.root, rect.x as i16, rect.y as i16, width, height)?,
                    width,
                    height,
                )
            }
            Source::Window(window) => {
                self.redirect(*window);
                let read =
                    self.window_pixmap(*window)
                        .and_then(|(pixmap, border, width, height)| {
                            let pixels =
                                self.image(pixmap, border as i16, border as i16, width, height);
                            let _ = self.conn.free_pixmap(pixmap);
                            Ok((pixels?, width, height))
                        });
                self.unredirect(*window);
                read?
            }
        };
        frames::thumbnail(&pixels, width as usize, height as usize, size, quality)
    }

    fn input(&self, kind: u8, detail: u8, x: i16, y: i16) -> Result<(), Failure> {
        self.conn
            .xtest_fake_input(kind, detail, CURRENT_TIME, self.root, x, y, 0)?;
        Ok(())
    }

    /// Whether keyboard focus is on the window, inside it, or on a frame around it.
    fn has_focus(&self, window: xproto::Window) -> Result<bool, Failure> {
        let focus = self.conn.get_input_focus()?.reply()?.focus;
        if focus == NONE || focus == u32::from(InputFocus::POINTER_ROOT) || focus == self.root {
            return Ok(false);
        }
        Ok(self.is_within(focus, window)? || self.is_within(window, focus)?)
    }

    fn is_within(
        &self,
        mut window: xproto::Window,
        ancestor: xproto::Window,
    ) -> Result<bool, Failure> {
        while window != self.root && window != NONE {
            if window == ancestor {
                return Ok(true);
            }
            window = self.conn.query_tree(window)?.reply()?.parent;
        }
        Ok(false)
    }

    /// Raises a window and gives it focus, through the window manager when there is one.
    fn focus(&self, window: xproto::Window) -> Result<(), Failure> {
        let supported = self
            .property32(self.root, self.atoms._NET_SUPPORTED)
            .unwrap_or_default();
        if supported.contains(&self.atoms._NET_ACTIVE_WINDOW) {
            // Source 2 is a pager, which window managers obey without focus-stealing checks.
            let event = ClientMessageEvent::new(
                32,
                window,
                self.atoms._NET_ACTIVE_WINDOW,
                [2, CURRENT_TIME, 0, 0, 0],
            );
            let mask = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
            self.conn
                .send_event(false, self.root, mask, event)?
                .check()?;
        } else {
            self.conn.configure_window(
                window,
                &ConfigureWindowAux::new().stack_mode(StackMode::ABOVE),
            )?;
            self.conn
                .set_input_focus(InputFocus::PARENT, window, CURRENT_TIME)?
                .check()?;
        }
        for _ in 0..20 {
            if self.has_focus(window)? {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(10));
        }
        fail("The window did not receive focus.")
    }

    /// Types text through the keymap. Characters it lacks borrow spare keycodes, one each, which
    /// stay mapped until the next text or release: X apps read the keymap lazily, when they handle
    /// a key, so restoring it at once would lose those characters.
    fn type_text(&self, text: &str, borrowed: &mut Vec<u8>) -> Result<(), Failure> {
        let restored = self.restore_keys(borrowed)?;
        let setup = self.conn.setup();
        let (first, count) = (setup.min_keycode, setup.max_keycode - setup.min_keycode + 1);
        let mapping = self.conn.get_keyboard_mapping(first, count)?.reply()?;
        let per = mapping.keysyms_per_keycode as usize;
        let mut keys: HashMap<u32, (u8, bool)> = HashMap::new();
        for (index, keysyms) in mapping.keysyms.chunks(per).enumerate().rev() {
            for (level, &keysym) in keysyms.iter().take(2).enumerate().rev() {
                keys.insert(keysym, (first + index as u8, level == 1));
            }
        }
        let mut spares = mapping
            .keysyms
            .chunks(per)
            .enumerate()
            .filter(|(_, keysyms)| keysyms.iter().all(|&keysym| keysym == 0))
            .map(|(index, _)| first + index as u8);
        let shift = keys
            .get(&0xffe1)
            .map_or(keys::keycode("ShiftLeft").unwrap(), |&(keycode, _)| keycode);
        let mut presses = Vec::new();
        for character in text.chars() {
            let keysym = keys::keysym(character);
            let key = match keys.get(&keysym) {
                Some(&key) => key,
                None => {
                    let Some(spare) = spares.next() else {
                        return fail("The text has more characters the keyboard map lacks than it has spare keys. Send it in smaller pieces.");
                    };
                    self.conn
                        .change_keyboard_mapping(1, spare, per as u8, &vec![keysym; per])?;
                    borrowed.push(spare);
                    keys.insert(keysym, (spare, false));
                    (spare, false)
                }
            };
            presses.push(key);
        }
        if restored || !borrowed.is_empty() {
            // The server sends no MappingNotify for a core remap to clients that use XKB, such as
            // Chromium, so they'd keep reading these keycodes as before. One sent to the focused
            // client has it reread the keymap before the keys arrive.
            let event = MappingNotifyEvent {
                response_type: xproto::MAPPING_NOTIFY_EVENT,
                sequence: 0,
                request: Mapping::KEYBOARD,
                first_keycode: first,
                count,
            };
            self.conn
                .send_event(false, INPUT_FOCUS, EventMask::NO_EVENT, event)?;
        }
        for (keycode, shifted) in presses {
            if shifted {
                self.input(xproto::KEY_PRESS_EVENT, shift, 0, 0)?;
            }
            self.input(xproto::KEY_PRESS_EVENT, keycode, 0, 0)?;
            self.input(xproto::KEY_RELEASE_EVENT, keycode, 0, 0)?;
            if shifted {
                self.input(xproto::KEY_RELEASE_EVENT, shift, 0, 0)?;
            }
        }
        Ok(())
    }

    /// Unmaps the keycodes text borrowed, and returns whether there were any.
    fn restore_keys(&self, borrowed: &mut Vec<u8>) -> Result<bool, Failure> {
        if borrowed.is_empty() {
            return Ok(false);
        }
        let per = self
            .conn
            .get_keyboard_mapping(self.conn.setup().min_keycode, 1)?
            .reply()?
            .keysyms_per_keycode;
        for keycode in borrowed.drain(..) {
            self.conn
                .change_keyboard_mapping(1, keycode, per, &vec![0; per as usize])?;
        }
        self.conn.flush()?;
        Ok(true)
    }
}

/// A process's start time in clock ticks since boot.
fn process_start(pid: u32) -> Option<u64> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // Fields after the parenthesized command start at the third, and the start time is the 22nd.
    stat.rsplit_once(')')?
        .1
        .split_whitespace()
        .nth(19)?
        .parse()
        .ok()
}

fn require_bgrx(depth: u8) -> Result<(), Failure> {
    if depth == 24 || depth == 32 {
        Ok(())
    } else {
        fail(format!("Screens can't read a {depth}-bit X display."))
    }
}

/// One screen's capture, which paces itself on its own thread.
pub struct Capture {
    pub display: Arc<Display>,
    pub source: Source,
    maximum: Arc<Mutex<(usize, usize)>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

#[derive(Deserialize)]
pub struct CaptureOptions {
    pub fps: u32,
    pub quality: f64,
    pub width: usize,
    pub height: usize,
}

impl Capture {
    /// Starts capturing, once the source has been prepared for reading.
    pub fn start(
        id: String,
        display: Arc<Display>,
        source: Source,
        options: CaptureOptions,
    ) -> Result<Capture, Failure> {
        let maximum = Arc::new(Mutex::new((options.width, options.height)));
        let stop = Arc::new(AtomicBool::new(false));
        let (ready, started) = mpsc::channel();
        let thread = {
            let (display, maximum, stop) = (display.clone(), maximum.clone(), stop.clone());
            let source = source.clone();
            thread::spawn(move || {
                let stream = match Stream::open(&display, source, options.quality, &maximum) {
                    Ok(stream) => stream,
                    Err(failure) => return drop(ready.send(Err(failure))),
                };
                let _ = ready.send(Ok(()));
                if let Err(Failure(reason)) = stream.run(&id, options.fps, &stop) {
                    send(
                        &json!({ "type": "state", "screenId": id, "status": "ended", "reason": reason }),
                        &[],
                    );
                }
            })
        };
        started.recv().unwrap_or_else(|_| fail(UNAVAILABLE))?;
        Ok(Capture {
            display,
            source,
            maximum,
            stop,
            thread: Some(thread),
        })
    }

    pub fn resize(&self, width: usize, height: usize) {
        *self.maximum.lock().unwrap() = (width, height);
    }

    /// Where the captured pixels are on the root window now.
    fn root_rect(&self) -> Result<(i32, i32, usize, usize), Failure> {
        match &self.source {
            Source::Monitor(name) => {
                let rect = self
                    .display
                    .monitor(name)?
                    .ok_or_else(|| Failure(UNAVAILABLE.into()))?;
                Ok((rect.x as i32, rect.y as i32, rect.width, rect.height))
            }
            Source::Window(window) => {
                let conn = &self.display.conn;
                let geometry = conn
                    .get_geometry(*window)?
                    .reply()
                    .map_err(|_| Failure("The window closed.".into()))?;
                let origin = conn
                    .translate_coordinates(*window, self.display.root, 0, 0)?
                    .reply()?;
                Ok((
                    origin.dst_x as i32,
                    origin.dst_y as i32,
                    geometry.width as usize,
                    geometry.height as usize,
                ))
            }
        }
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// A capture's server-side resources and frame state, owned by its thread.
struct Stream {
    display: Arc<Display>,
    source: Source,
    damage: u32,
    parts: u32,
    /// A window's offscreen pixmap, and its border, which the pixmap includes.
    pixmap: Option<(xproto::Pixmap, u16)>,
    /// The source's rectangle in its drawable: the monitor on the root, or the window's size.
    bounds: Rect,
    shm: Option<Shm>,
    frames: Frames,
    maximum: Arc<Mutex<(usize, usize)>>,
}

impl Stream {
    fn open(
        display: &Arc<Display>,
        source: Source,
        quality: f64,
        maximum: &Arc<Mutex<(usize, usize)>>,
    ) -> Result<Stream, Failure> {
        let conn = &display.conn;
        let mut stream = Stream {
            display: display.clone(),
            source,
            damage: conn.generate_id()?,
            parts: conn.generate_id()?,
            pixmap: None,
            bounds: Rect::default(),
            shm: None,
            frames: Frames::new(quality)?,
            maximum: maximum.clone(),
        };
        let drawable = match stream.source {
            Source::Monitor(_) => display.root,
            Source::Window(window) => {
                display.redirect(window);
                window
            }
        };
        conn.damage_create(stream.damage, drawable, ReportLevel::NON_EMPTY)?
            .check()?;
        conn.xfixes_create_region(stream.parts, &[])?.check()?;
        stream.measure()?;
        Ok(stream)
    }

    fn run(mut self, id: &str, fps: u32, stop: &AtomicBool) -> Result<(), Failure> {
        let interval = Duration::from_secs_f64(1.0 / fps.max(1) as f64);
        let mut deadline = Instant::now();
        let mut live = false;
        while !stop.load(Ordering::Relaxed) {
            if let Some((frame, payload)) = self.tick()? {
                if !live {
                    live = true;
                    send(
                        &json!({ "type": "state", "screenId": id, "status": "live" }),
                        &[],
                    );
                }
                let mut metadata = json!({ "type": "frame", "screenId": id, "sequence": frame.sequence, "width": frame.width, "height": frame.height });
                if let Some(region) = frame.region {
                    metadata["region"] = json!({ "x": region.x, "y": region.y, "width": region.width, "height": region.height });
                }
                send(&metadata, &payload);
            }
            deadline = (deadline + interval).max(Instant::now());
            thread::sleep(deadline.saturating_duration_since(Instant::now()));
        }
        Ok(())
    }

    /// Reads back what X reports damaged since the last tick, and makes a frame of it.
    fn tick(&mut self) -> Result<Option<(frames::Frame, Vec<u8>)>, Failure> {
        let display = self.display.clone();
        let conn = &display.conn;
        while conn.poll_for_event()?.is_some() {}
        let resized = self.measure()?;
        // Subtracting before reading back keeps anything drawn during the readback for next time.
        conn.damage_subtract(self.damage, NONE, self.parts)?;
        let extents = conn.xfixes_fetch_region(self.parts)?.reply()?.extents;
        let (width, height) = (self.bounds.width, self.bounds.height);
        let damage = if resized {
            Rect::full(width, height)
        } else {
            let (left, top) = (
                extents.x as i64 - self.bounds.x as i64,
                extents.y as i64 - self.bounds.y as i64,
            );
            let (right, bottom) = (left + extents.width as i64, top + extents.height as i64);
            let clamp = |value: i64, limit: usize| value.clamp(0, limit as i64) as usize;
            let (x, y) = (clamp(left, width), clamp(top, height));
            Rect {
                x,
                y,
                width: clamp(right, width) - x,
                height: clamp(bottom, height) - y,
            }
        };
        let source = (self.bounds.width, self.bounds.height);
        let refit = self.frames.refit(source, *self.maximum.lock().unwrap());
        if damage.is_empty() && !refit {
            return Ok(None);
        }
        if !damage.is_empty() {
            self.read(damage)?;
        }
        self.frames.frame(damage)
    }

    /// Updates the source's bounds, and returns whether its size changed.
    fn measure(&mut self) -> Result<bool, Failure> {
        let bounds = match &self.source {
            Source::Monitor(name) => self
                .display
                .monitor(name)?
                .ok_or_else(|| Failure("The display's monitor was removed.".into()))?,
            Source::Window(window) => {
                let geometry = self
                    .display
                    .conn
                    .get_geometry(*window)?
                    .reply()
                    .map_err(|_| Failure("The window closed.".into()))?;
                Rect::full(geometry.width as usize, geometry.height as usize)
            }
        };
        if bounds == self.bounds {
            return Ok(false);
        }
        self.bounds = bounds;
        if let Source::Window(window) = self.source {
            if let Some((pixmap, _)) = self.pixmap.take() {
                let _ = self.display.conn.free_pixmap(pixmap);
            }
            let (pixmap, border, _, _) = self.display.window_pixmap(window)?;
            self.pixmap = Some((pixmap, border));
        }
        let bytes = bounds.width * bounds.height * 4;
        self.shm = None;
        if self.display.shm {
            self.shm = Shm::new(&self.display, bytes).ok();
        }
        Ok(true)
    }

    /// Copies a damaged rectangle of the source into the frames' shadow of it.
    fn read(&mut self, rect: Rect) -> Result<(), Failure> {
        let conn = &self.display.conn;
        let (drawable, x, y) = match self.pixmap {
            Some((pixmap, border)) => (pixmap, rect.x + border as usize, rect.y + border as usize),
            None => (
                self.display.root,
                self.bounds.x + rect.x,
                self.bounds.y + rect.y,
            ),
        };
        let (x, y, width, height) = (x as i16, y as i16, rect.width as u16, rect.height as u16);
        let row_bytes = rect.width * 4;
        let copy = |source: &mut Vec<u8>, pixels: &[u8]| {
            for row in 0..rect.height {
                let start = ((rect.y + row) * self.bounds.width + rect.x) * 4;
                source[start..start + row_bytes]
                    .copy_from_slice(&pixels[row * row_bytes..(row + 1) * row_bytes]);
            }
        };
        match &self.shm {
            Some(shm) => {
                let format = u8::from(ImageFormat::Z_PIXMAP);
                let reply = conn
                    .shm_get_image(drawable, x, y, width, height, !0, format, shm.segment, 0)?
                    .reply()?;
                require_bgrx(reply.depth)?;
                copy(&mut self.frames.source, shm.bytes(row_bytes * rect.height));
            }
            None => {
                let pixels = self.display.image(drawable, x, y, width, height)?;
                copy(&mut self.frames.source, &pixels);
            }
        }
        Ok(())
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.shm = None;
        let conn = &self.display.conn;
        let _ = conn.damage_destroy(self.damage);
        let _ = conn.xfixes_destroy_region(self.parts);
        if let Some((pixmap, _)) = self.pixmap {
            let _ = conn.free_pixmap(pixmap);
        }
        if let Source::Window(window) = self.source {
            self.display.unredirect(window);
        }
        let _ = conn.flush();
    }
}

/// A shared memory segment the server writes images into, passed as a file descriptor so it works
/// where SysV IPC is namespaced.
struct Shm {
    display: Arc<Display>,
    segment: u32,
    memory: *mut u8,
    size: usize,
}

impl Shm {
    fn new(display: &Arc<Display>, size: usize) -> Result<Shm, Failure> {
        let size = size.max(1);
        let segment = display.conn.generate_id()?;
        // SAFETY: memfd_create returns a new descriptor, which OwnedFd takes ownership of.
        let fd = unsafe { libc::memfd_create(c"toy-box-screen".as_ptr(), libc::MFD_CLOEXEC) };
        if fd < 0 {
            return fail("Unable to create shared memory.");
        }
        let fd = unsafe { OwnedFd::from_raw_fd(fd) };
        if unsafe { libc::ftruncate(fd.as_raw_fd(), size as libc::off_t) } != 0 {
            return fail("Unable to size shared memory.");
        }
        // SAFETY: the mapping is private to this struct and unmapped once, when it drops.
        let memory = unsafe {
            libc::mmap(
                ptr::null_mut(),
                size,
                libc::PROT_READ | libc::PROT_WRITE,
                libc::MAP_SHARED,
                fd.as_raw_fd(),
                0,
            )
        };
        if memory == libc::MAP_FAILED {
            return fail("Unable to map shared memory.");
        }
        let shm = Shm {
            display: display.clone(),
            segment,
            memory: memory.cast(),
            size,
        };
        display
            .conn
            .shm_attach_fd(shm.segment, fd, false)?
            .check()?;
        Ok(shm)
    }

    fn bytes(&self, length: usize) -> &[u8] {
        // SAFETY: the server has finished writing once its reply arrives, and length fits the mapping.
        unsafe { std::slice::from_raw_parts(self.memory, length.min(self.size)) }
    }
}

impl Drop for Shm {
    fn drop(&mut self) {
        let _ = self.display.conn.shm_detach(self.segment);
        unsafe { libc::munmap(self.memory.cast(), self.size) };
    }
}

/// Input a controlling viewer sends to one screen, and what it holds there until it's released.
#[derive(Default)]
pub struct Input {
    /// The screen receiving input, and its display.
    pub screen: Option<(String, Arc<Display>)>,
    /// The release events for keys and buttons held down.
    held: Vec<(u8, u8)>,
    /// Spare keycodes text mapped to characters the keymap lacks.
    borrowed: Vec<u8>,
    /// Scroll that hasn't added up to a wheel click yet.
    scroll: (f64, f64),
}

/// Input a controlling viewer sends, positioned as fractions of the frame.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Action {
    Pointer {
        x: f64,
        y: f64,
        phase: Phase,
        button: Option<u8>,
    },
    Scroll {
        x: f64,
        y: f64,
        dx: f64,
        dy: f64,
    },
    Key {
        code: String,
        down: bool,
    },
    Text {
        text: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Move,
    Down,
    Up,
}

/// How far a page scrolls for one wheel click, which X has instead of pixel deltas.
const SCROLL_PIXELS_PER_CLICK: f64 = 50.0;

impl Input {
    pub fn send(&mut self, id: &str, capture: &Capture, actions: &[Action]) -> Result<(), Failure> {
        let display = &capture.display;
        if let Source::Window(window) = capture.source {
            if !display.has_focus(window)? {
                return fail("The source app lost focus. Take control again before sending input.");
            }
        }
        if self.screen.as_ref().map(|(screen, _)| screen.as_str()) != Some(id) {
            self.release();
            self.screen = Some((id.to_string(), display.clone()));
        }
        let (left, top, width, height) = capture.root_rect()?;
        // Moves the pointer to a position given as fractions of the frame.
        let point = |x: f64, y: f64| -> Result<(i16, i16), Failure> {
            let (x, y) = (x * width as f64, y * height as f64);
            if !(0.0..width as f64).contains(&x) || !(0.0..height as f64).contains(&y) {
                return fail("Pointer is outside the captured content.");
            }
            let (x, y) = ((left + x as i32) as i16, (top + y as i32) as i16);
            display.input(xproto::MOTION_NOTIFY_EVENT, 0, x, y)?;
            Ok((x, y))
        };
        for action in actions {
            match action {
                Action::Pointer {
                    x,
                    y,
                    phase,
                    button,
                } => {
                    let (x, y) = point(*x, *y)?;
                    // DOM buttons are left, middle and right; X numbers them 1, 2 and 3.
                    let button = button.unwrap_or(0) + 1;
                    match phase {
                        Phase::Move => {}
                        Phase::Down => {
                            display.input(xproto::BUTTON_PRESS_EVENT, button, x, y)?;
                            self.held.push((xproto::BUTTON_RELEASE_EVENT, button));
                        }
                        Phase::Up => {
                            display.input(xproto::BUTTON_RELEASE_EVENT, button, x, y)?;
                            self.held
                                .retain(|&held| held != (xproto::BUTTON_RELEASE_EVENT, button));
                        }
                    }
                }
                Action::Scroll { x, y, dx, dy } => {
                    let (x, y) = point(*x, *y)?;
                    self.scroll.0 += dx;
                    self.scroll.1 += dy;
                    // Buttons 4 and 5 scroll up and down, and 6 and 7 left and right.
                    for (total, back, forward) in
                        [(&mut self.scroll.1, 4, 5), (&mut self.scroll.0, 6, 7)]
                    {
                        let clicks = (*total / SCROLL_PIXELS_PER_CLICK).trunc();
                        *total -= clicks * SCROLL_PIXELS_PER_CLICK;
                        let button = if clicks < 0.0 { back } else { forward };
                        for _ in 0..clicks.abs() as u32 {
                            display.input(xproto::BUTTON_PRESS_EVENT, button, x, y)?;
                            display.input(xproto::BUTTON_RELEASE_EVENT, button, x, y)?;
                        }
                    }
                }
                Action::Key { code, down } => {
                    let Some(keycode) = keys::keycode(code) else {
                        return fail("Unsupported physical key.");
                    };
                    if *down {
                        display.input(xproto::KEY_PRESS_EVENT, keycode, 0, 0)?;
                        self.held.push((xproto::KEY_RELEASE_EVENT, keycode));
                    } else {
                        display.input(xproto::KEY_RELEASE_EVENT, keycode, 0, 0)?;
                        self.held
                            .retain(|&held| held != (xproto::KEY_RELEASE_EVENT, keycode));
                    }
                }
                Action::Text { text } => display.type_text(text, &mut self.borrowed)?,
            }
        }
        display.conn.flush()?;
        Ok(())
    }

    /// Lets go of every key and button held down, and the keycodes text borrowed.
    pub fn release(&mut self) {
        let Input {
            screen,
            held,
            mut borrowed,
            ..
        } = std::mem::take(self);
        if let Some((_, display)) = screen {
            for (event, detail) in held {
                let _ = display.input(event, detail, 0, 0);
            }
            let _ = display.restore_keys(&mut borrowed);
            let _ = display.conn.flush();
        }
    }

    /// Releases held input, then raises the window a capture shows.
    pub fn focus(&mut self, capture: &Capture) -> Result<(), Failure> {
        self.release();
        match capture.source {
            Source::Window(window) => capture.display.focus(window),
            Source::Monitor(_) => Ok(()),
        }
    }
}
