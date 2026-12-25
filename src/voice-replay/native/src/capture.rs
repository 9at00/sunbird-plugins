//! Reads one source of sound into the ring until told to stop.

use std::{
    ffi::c_void,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};

use windows::{
    Win32::{
        Foundation::{CloseHandle, HANDLE},
        Media::Audio::*,
        System::{
            Com::{
                BLOB, CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                StructuredStorage::{
                    PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
                },
            },
            Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
            Threading::{CreateEventW, GetCurrentProcessId, WaitForSingleObject},
            Variant::VT_BLOB,
        },
    },
    core::{Interface, Ref, Result, implement},
};

use crate::ring::{CHANNELS, Cursor, RATE, Ring, frame_at};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Source {
    /// What this process and the ones it started play, and nothing else on the
    /// computer.
    Process,
    /// Windows' default communications microphone.
    Microphone,
}

/// Now, on the clock WASAPI stamps packets with, in 100 ns units.
pub fn now() -> i64 {
    let (mut count, mut per_second) = (0, 1);
    // SAFETY: both write to live integers and cannot fail on Windows XP on.
    unsafe {
        let _ = QueryPerformanceCounter(&mut count);
        let _ = QueryPerformanceFrequency(&mut per_second);
    }
    (i128::from(count) * 10_000_000 / i128::from(per_second)) as i64
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Activated(mpsc::Sender<()>);

impl IActivateAudioInterfaceCompletionHandler_Impl for Activated_Impl {
    fn ActivateCompleted(&self, _: Ref<'_, IActivateAudioInterfaceAsyncOperation>) -> Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

/// Windows' loopback of one process, from Windows 10 2004 on.
fn process_client() -> Result<IAudioClient> {
    let mut asked = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                // SAFETY: always safe.
                TargetProcessId: unsafe { GetCurrentProcessId() },
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };
    // Borrows `asked`, so it must not be dropped, which would free it.
    let params = std::mem::ManuallyDrop::new(PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_BLOB,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 {
                    blob: BLOB {
                        cbSize: size_of_val(&asked) as u32,
                        pBlobData: (&raw mut asked).cast(),
                    },
                },
            }),
        },
    });
    let (done, wait) = mpsc::channel();
    let handler: IActivateAudioInterfaceCompletionHandler = Activated(done).into();
    // SAFETY: `asked` and `params` outlive the activation, which is waited for.
    unsafe {
        let operation = ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&raw const *params),
            &handler,
        )?;
        let _ = wait.recv();
        let (mut result, mut client) = (Default::default(), None);
        operation.GetActivateResult(&mut result, &mut client)?;
        result.ok()?;
        client
            .ok_or_else(windows::core::Error::empty)?
            .cast::<IAudioClient>()
    }
}

fn microphone_client() -> Result<IAudioClient> {
    // SAFETY: COM runs on this thread.
    unsafe {
        let devices: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        devices
            .GetDefaultAudioEndpoint(eCapture, eCommunications)?
            .Activate(CLSCTX_ALL, None)
    }
}

struct Event(HANDLE);

impl Drop for Event {
    fn drop(&mut self) {
        // SAFETY: owned, and closed once.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct Open {
    client: IAudioClient,
    reader: IAudioCaptureClient,
    ready: Event,
}

impl Source {
    fn open(self) -> Result<Open> {
        let client = match self {
            Self::Process => process_client()?,
            Self::Microphone => microphone_client()?,
        };
        let block = CHANNELS as u16 * 2;
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: CHANNELS as u16,
            nSamplesPerSec: RATE as u32,
            nAvgBytesPerSec: RATE as u32 * u32::from(block),
            nBlockAlign: block,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        let mut flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        if self == Self::Process {
            flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
        }
        // SAFETY: `format` is read during the call, and the event outlives the
        // client in `Open`.
        unsafe {
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 2_000_000, 0, &format, None)?;
            let ready = Event(CreateEventW(None, false, false, None)?);
            client.SetEventHandle(ready.0)?;
            let reader = client.GetService()?;
            Ok(Open { client, reader, ready })
        }
    }

    /// Whether this computer can record it, without recording.
    pub fn check(self) -> Result<()> {
        // SAFETY: always safe.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        self.open().map(drop)
    }
}

/// What every source of one recording shares.
pub struct Shared {
    pub ring: Mutex<Ring>,
    pub stop: AtomicBool,
    /// The user is muted, so the microphone's sound is left out.
    pub muted: AtomicBool,
    pub log: fn(u32, &str),
}

impl Shared {
    pub fn ring(&self) -> std::sync::MutexGuard<'_, Ring> {
        self.ring.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }
}

/// Runs until `shared.stop`, opening the device again when it goes away.
pub fn run(source: Source, shared: &Arc<Shared>) {
    // SAFETY: always safe.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let mut told = false;
    while !shared.stopped() {
        match source.open().and_then(|open| {
            told = false;
            read(source, &open, shared)
        }) {
            Ok(()) => return,
            Err(err) => {
                if !std::mem::replace(&mut told, true) {
                    (shared.log)(1, &format!("{source:?} stopped, trying again: {err}"));
                }
                for _ in 0..20 {
                    if shared.stopped() {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        }
    }
}

fn read(source: Source, open: &Open, shared: &Shared) -> Result<()> {
    let mut cursor = Cursor::default();
    // SAFETY: every packet is read before it is released, and `buffer` holds
    // `frames` frames of the format `open` asked for.
    unsafe {
        open.client.Start()?;
        while !shared.stopped() {
            WaitForSingleObject(open.ready.0, 100);
            while open.reader.GetNextPacketSize()? > 0 {
                let mut buffer = std::ptr::null_mut();
                let (mut frames, mut flags, mut heard) = (0, 0, 0u64);
                open.reader.GetBuffer(
                    &mut buffer,
                    &mut frames,
                    &mut flags,
                    None,
                    Some(&mut heard),
                )?;
                let count = i64::from(frames);
                let ends = now();
                let mut heard = heard as i64;
                // A driver without times: it was heard just now.
                if (ends - heard).abs() > 10_000_000 {
                    heard = ends - count * 10_000_000 / RATE;
                }
                let from = cursor.place(frame_at(heard), count);
                let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0
                    || (source == Source::Microphone && shared.muted.load(Ordering::Acquire));
                if !silent && !buffer.is_null() && frames > 0 {
                    let samples = std::slice::from_raw_parts(
                        buffer.cast::<c_void>().cast::<i16>(),
                        frames as usize * CHANNELS,
                    );
                    shared.ring().mix(from, samples);
                }
                open.reader.ReleaseBuffer(frames)?;
            }
        }
        open.client.Stop()
    }
}
