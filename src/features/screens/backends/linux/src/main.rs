//! The Linux screen backend. It reads JSON-line commands on stdin and writes packets on stdout,
//! answering the same contract as the macOS backend for every local X display.

mod frames;
mod keys;
mod pixels;
mod x11;

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::sync::Arc;
use std::{process, thread};
use x11::{Action, Capture, CaptureOptions, Displays, Input};

/// Why a command failed, as the server shows it.
#[derive(Debug)]
pub struct Failure(pub String);

impl<E: std::fmt::Display> From<E> for Failure {
    fn from(error: E) -> Failure {
        Failure(error.to_string())
    }
}

pub fn fail<T>(message: impl Into<String>) -> Result<T, Failure> {
    Err(Failure(message.into()))
}

/// Writes a packet: two big-endian 32-bit lengths, JSON metadata, then a binary payload. Holding
/// stdout's lock for the whole packet keeps threads' packets whole.
pub fn send(metadata: &Value, payload: &[u8]) {
    let json = metadata.to_string();
    let mut output = io::stdout().lock();
    let written = output
        .write_all(&(json.len() as u32).to_be_bytes())
        .and_then(|_| output.write_all(&(payload.len() as u32).to_be_bytes()))
        .and_then(|_| output.write_all(json.as_bytes()))
        .and_then(|_| output.write_all(payload))
        .and_then(|_| output.flush());
    if let Err(error) = written {
        eprintln!("Screen output failed: {error}");
        process::exit(1);
    }
}

fn reply(id: i64, result: Result<(Value, Vec<u8>), Failure>) {
    match result {
        Ok((value, payload)) => send(
            &json!({ "type": "reply", "requestId": id, "ok": true, "value": value }),
            &payload,
        ),
        Err(Failure(error)) => send(
            &json!({ "type": "reply", "requestId": id, "ok": false, "error": error }),
            &[],
        ),
    }
}

/// A request from the server, which names its method and gives its parameters.
#[derive(Deserialize)]
#[serde(tag = "method", content = "params", rename_all = "camelCase")]
#[serde(rename_all_fields = "camelCase")]
enum Command {
    List {},
    Thumbnail {
        screen_id: String,
        size: usize,
        quality: f64,
    },
    Start {
        screen_id: String,
        capture: CaptureOptions,
    },
    Resize {
        screen_id: String,
        width: usize,
        height: usize,
    },
    Stop {
        screen_id: String,
    },
    Focus {
        screen_id: String,
    },
    Input {
        screen_id: String,
        actions: Vec<Action>,
    },
    ReleaseInput {},
}

fn main() {
    // Ctrl+C in a terminal signals the server's whole process group. The server ends this backend
    // by closing its stdin, so it can release held input first.
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
        libc::signal(libc::SIGINT, libc::SIG_IGN);
    }
    let displays = Arc::new(Displays::default());
    let mut captures = HashMap::new();
    let mut input = Input::default();
    for line in io::stdin().lock().lines() {
        let Some(request) = line
            .ok()
            .and_then(|line| serde_json::from_str::<Value>(&line).ok())
        else {
            eprintln!("Screen input failed: Invalid screen command.");
            process::exit(1);
        };
        let id = request["id"].as_i64().unwrap_or(1);
        if let Err(failure) = answer(id, &request, &displays, &mut captures, &mut input) {
            reply(id, Err(failure));
        }
    }
    input.release();
    process::exit(0);
}

/// Runs a request and replies to it. Requests run one at a time, in order, except lists and
/// thumbnails: they touch no capture or held input, so they reply from threads of their own.
fn answer(
    id: i64,
    request: &Value,
    displays: &Arc<Displays>,
    captures: &mut HashMap<String, Capture>,
    input: &mut Input,
) -> Result<(), Failure> {
    let displays = displays.clone();
    let find = |screen_id: &str| {
        captures
            .get(screen_id)
            .ok_or_else(|| Failure("Screen not found.".into()))
    };
    let mut value = Value::Null;
    match Command::deserialize(request)? {
        Command::List {} => {
            thread::spawn(move || reply(id, Ok((displays.list(), Vec::new()))));
            return Ok(());
        }
        Command::Thumbnail {
            screen_id,
            size,
            quality,
        } => {
            thread::spawn(move || {
                let thumbnail = displays
                    .resolve(&screen_id)
                    .and_then(|(display, source)| display.thumbnail(&source, size, quality));
                reply(id, thumbnail.map(|jpeg| (Value::Null, jpeg)));
            });
            return Ok(());
        }
        Command::Start { screen_id, capture } => {
            if captures.contains_key(&screen_id) {
                return fail("Duplicate screen.");
            }
            let (display, source) = displays.resolve(&screen_id)?;
            value = Value::String(display.title(&source));
            let capture = Capture::start(screen_id.clone(), display, source, capture)?;
            captures.insert(screen_id, capture);
        }
        Command::Resize {
            screen_id,
            width,
            height,
        } => find(&screen_id)?.resize(width, height),
        Command::Stop { screen_id } => {
            // Stopping a screen that never started, or already stopped, does nothing.
            captures.remove(&screen_id);
            if input
                .screen
                .as_ref()
                .is_some_and(|(screen, _)| *screen == screen_id)
            {
                input.release();
            }
        }
        Command::Focus { screen_id } => input.focus(find(&screen_id)?)?,
        Command::Input { screen_id, actions } => {
            input.send(&screen_id, find(&screen_id)?, &actions)?
        }
        Command::ReleaseInput {} => input.release(),
    }
    reply(id, Ok((value, Vec::new())));
    Ok(())
}
