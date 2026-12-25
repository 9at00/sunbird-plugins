//! Records a quiet tone this program plays itself, saves it, measures the file
//! and deletes it. The microphone is opened but never read.
use std::{f64::consts::TAU, thread::sleep, time::Duration};
use voice_replay::{check, ring, save, start, stop};
use windows::{Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY}, core::PCWSTR};

fn level(samples: &[f64], hz: f64) -> f64 {
    let (mut re, mut im) = (0.0, 0.0);
    for (i, s) in samples.iter().enumerate() {
        let a = TAU * hz * i as f64 / 48_000.0;
        re += s * a.cos();
        im += s * a.sin();
    }
    2.0 * re.hypot(im) / samples.len() as f64
}

fn main() {
    let [process, microphone] = check();
    println!("process loopback: {process:?}\nmicrophone opens: {microphone:?}");
    let tone: Vec<i16> = (0..48_000 * 8)
        .flat_map(|i| [((TAU * 440.0 * f64::from(i) / 48_000.0).sin() * 500.0) as i16; 2])
        .collect();
    let file = ring::wav(&tone);
    println!("start: {}", start("5 0 0"));
    sleep(Duration::from_millis(1500));
    unsafe { PlaySoundW(PCWSTR(file.as_ptr().cast()), None, SND_MEMORY | SND_ASYNC).unwrap() };
    sleep(Duration::from_millis(1800));
    for step in ["early", "full", "stopped"] {
        if step == "stopped" { stop(""); sleep(Duration::from_millis(500)); }
        let saved = save("");
        let (seconds, path) = saved.split_once('\n').expect(&saved);
        let bytes = std::fs::read(path).unwrap();
        std::fs::remove_file(path).unwrap();
        let left: Vec<f64> = bytes[44..].chunks_exact(4).map(|b| f64::from(i16::from_le_bytes([b[0], b[1]]))).collect();
        let last = &left[left.len() - 48_000..left.len() - 4_800];
        let jump = last.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0.0, f64::max);
        let quiet = last.chunks(480).filter(|c| c.iter().all(|s| *s == 0.0)).count();
        println!("{step}: {seconds}s {:.2}s, 440Hz {:.1}, 700Hz {:.1}, biggest step {jump}, silent bits {quiet}, first second peak {}",
            left.len() as f64 / 48_000.0, level(last, 440.0), level(last, 700.0), left[..48_000].iter().fold(0.0f64, |a, b| a.max(b.abs())));
        if step == "early" { sleep(Duration::from_millis(4000)); }
    }
}
