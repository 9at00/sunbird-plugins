//! Keeps the last seconds of what Discord plays, and of the microphone, in
//! memory, and writes them to a file when asked. Loaded by the voice-replay
//! plugin through Sunbird. Nothing touches the disk or the network until a
//! save.

mod capture;
pub mod ring;

use std::{
    ffi::c_void,
    io::Write,
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard, OnceLock, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    thread::JoinHandle,
};

use capture::{Shared, Source, now};
use ring::{CHANNELS, RATE, Ring, frame_at};
use windows::Win32::{
    System::{Com::CoTaskMemFree, SystemInformation::GetLocalTime},
    UI::Shell::{FOLDERID_Music, KF_FLAG_DEFAULT, SHGetKnownFolderPath},
};

/// One stay in a voice channel. It can still be saved after it ends.
struct Recording {
    shared: Arc<Shared>,
    threads: Vec<JoinHandle<()>>,
}

impl Recording {
    fn start(seconds: u32, microphone: bool, muted: bool) -> Self {
        let shared = Arc::new(Shared {
            ring: Mutex::new(Ring::new(seconds.clamp(5, 300), frame_at(now()))),
            stop: AtomicBool::new(false),
            muted: AtomicBool::new(muted),
            log,
        });
        let sources = [Some(Source::Process), microphone.then_some(Source::Microphone)];
        let threads = sources
            .into_iter()
            .flatten()
            .map(|source| {
                let shared = Arc::clone(&shared);
                std::thread::spawn(move || capture::run(source, &shared))
            })
            .collect();
        Self { shared, threads }
    }

    fn running(&self) -> bool {
        !self.shared.stop.load(Ordering::Acquire)
    }

    fn stop(&mut self) {
        if self.running() {
            self.shared.ring().advance(frame_at(now()));
        }
        self.shared.stop.store(true, Ordering::Release);
        for thread in self.threads.drain(..) {
            let _ = thread.join();
        }
    }

    fn save(&self) -> Result<(PathBuf, usize), String> {
        let samples = {
            let mut ring = self.shared.ring();
            if self.running() {
                ring.advance(frame_at(now()));
            }
            ring.copy()
        };
        let seconds = samples.len() / CHANNELS / RATE as usize;
        if seconds == 0 {
            return Err("nothing recorded yet".to_owned());
        }
        let folder = music()?.join("Voice Replays");
        std::fs::create_dir_all(&folder).map_err(|err| err.to_string())?;
        // SAFETY: always safe.
        let t = unsafe { GetLocalTime() };
        let name = format!(
            "{:04}-{:02}-{:02} {:02}-{:02}-{:02}",
            t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond
        );
        let bytes = ring::wav(&samples);
        for copy in 1..100 {
            let path = folder.join(if copy == 1 {
                format!("{name}.wav")
            } else {
                format!("{name} ({copy}).wav")
            });
            match std::fs::File::create_new(&path) {
                Ok(mut file) => {
                    file.write_all(&bytes).map_err(|err| err.to_string())?;
                    return Ok((path, seconds));
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(err) => return Err(err.to_string()),
            }
        }
        Err("too many files with that name".to_owned())
    }
}

fn music() -> Result<PathBuf, String> {
    // SAFETY: the string is copied, then freed once.
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_Music, KF_FLAG_DEFAULT, None)
            .map_err(|err| err.to_string())?;
        let folder = path.to_string().map_err(|err| err.to_string());
        CoTaskMemFree(Some(path.0.cast::<c_void>()));
        folder.map(PathBuf::from)
    }
}

static RECORDING: Mutex<Option<Recording>> = Mutex::new(None);

fn recording() -> MutexGuard<'static, Option<Recording>> {
    RECORDING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The start of Sunbird's `Api`, version 1.
#[repr(C)]
pub struct Api {
    version: u32,
    context: usize,
    log: unsafe extern "C" fn(usize, u32, *const u8, usize),
}

type Log = (usize, unsafe extern "C" fn(usize, u32, *const u8, usize));
static LOG: OnceLock<Mutex<Option<Log>>> = OnceLock::new();

fn log(level: u32, text: &str) {
    let to = *LOG
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if let Some((context, log)) = to {
        // SAFETY: Sunbird's own function, for the life of the process.
        unsafe { log(context, level, text.as_ptr(), text.len()) };
    }
}

/// # Safety
/// `api` is null or Sunbird's.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sunbird_native_init(api: *const Api) -> i32 {
    // SAFETY: as documented.
    let Some(api) = (unsafe { api.as_ref() }) else {
        return 1;
    };
    if api.version != 1 {
        return 2;
    }
    *LOG.get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some((api.context, api.log));
    0
}

#[unsafe(no_mangle)]
pub extern "C" fn sunbird_native_unload() {
    if let Some(mut old) = recording().take() {
        old.stop();
    }
}

type Reply = unsafe extern "C" fn(*mut c_void, *const u8, usize);

/// Runs `answer` on the argument's text and replies with what it returns.
unsafe fn respond(
    arg: *const u8,
    len: usize,
    reply: Reply,
    slot: *mut c_void,
    answer: fn(&str) -> String,
) {
    let arg = if arg.is_null() {
        &[]
    } else {
        // SAFETY: Sunbird passes `len` readable bytes.
        unsafe { std::slice::from_raw_parts(arg, len) }
    };
    let arg = String::from_utf8_lossy(arg).into_owned();
    let text = std::panic::catch_unwind(|| answer(&arg))
        .unwrap_or_else(|_| "error: the recorder failed".to_owned());
    // SAFETY: `reply` copies the bytes.
    unsafe { reply(slot, text.as_ptr(), text.len()) };
}

/// `<seconds> <microphone 0/1> <muted 0/1>`: forgets the last recording and
/// starts one.
pub fn start(arg: &str) -> String {
    let mut parts = arg.split(' ').map(|part| part.parse::<u32>().ok());
    let mut next = || parts.next().flatten();
    let (Some(seconds), Some(microphone), Some(muted)) = (next(), next(), next()) else {
        return "error: bad argument".to_owned();
    };
    let mut held = recording();
    if let Some(mut old) = held.take() {
        old.stop();
    }
    *held = Some(Recording::start(seconds, microphone != 0, muted != 0));
    "ok".to_owned()
}

/// `0` or `1`.
pub fn mute(arg: &str) -> String {
    if let Some(held) = &*recording() {
        held.shared.muted.store(arg == "1", Ordering::Release);
    }
    "ok".to_owned()
}

/// Keeps what was recorded for one more save.
pub fn stop(_: &str) -> String {
    if let Some(held) = &mut *recording() {
        held.stop();
    }
    "ok".to_owned()
}

/// `<seconds>\n<path>`, or `error: <why>`.
pub fn save(_: &str) -> String {
    match recording().as_ref().map(Recording::save) {
        Some(Ok((path, seconds))) => format!("{seconds}\n{}", path.display()),
        Some(Err(err)) => format!("error: {err}"),
        None => "error: nothing recorded yet".to_owned(),
    }
}

/// Which sources this computer can record, without recording.
pub fn check() -> [windows::core::Result<()>; 2] {
    [Source::Process.check(), Source::Microphone.check()]
}

macro_rules! exports {
    ($($export:ident => $answer:ident,)*) => {$(
        /// # Safety
        /// Called by Sunbird's `native.call`.
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn $export(
            arg: *const u8,
            len: usize,
            reply: Reply,
            slot: *mut c_void,
        ) {
            // SAFETY: as documented.
            unsafe { respond(arg, len, reply, slot, $answer) }
        }
    )*};
}

exports! {
    voice_replay_start => start,
    voice_replay_mute => mute,
    voice_replay_stop => stop,
    voice_replay_save => save,
}
