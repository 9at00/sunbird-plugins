//! The last seconds of sound, 48 kHz stereo, that several sources mix into by
//! the time each sample was heard.

pub const RATE: i64 = 48_000;
pub const CHANNELS: usize = 2;

pub struct Ring {
    samples: Vec<i16>,
    frames: i64,
    /// The first frame recorded, and the one after the last, on the clock that
    /// [`frame_at`] counts by.
    start: i64,
    head: i64,
}

/// The frame heard at `hns`, in 100 ns units.
pub fn frame_at(hns: i64) -> i64 {
    (i128::from(hns) * i128::from(RATE) / 10_000_000) as i64
}

impl Ring {
    pub fn new(seconds: u32, now: i64) -> Self {
        let frames = i64::from(seconds.max(1)) * RATE;
        Self {
            samples: vec![0; frames as usize * CHANNELS],
            frames,
            start: now,
            head: now,
        }
    }

    fn at(&self, frame: i64) -> usize {
        frame.rem_euclid(self.frames) as usize * CHANNELS
    }

    /// Makes room up to `to`, silent until something mixes in.
    pub fn advance(&mut self, to: i64) {
        if to - self.head >= self.frames {
            self.samples.fill(0);
        } else {
            for frame in self.head..to {
                let at = self.at(frame);
                self.samples[at..at + CHANNELS].fill(0);
            }
        }
        self.head = self.head.max(to);
    }

    /// Adds interleaved `samples` from frame `from` on. What is older than the
    /// ring is left out.
    pub fn mix(&mut self, from: i64, samples: &[i16]) {
        self.advance(from + (samples.len() / CHANNELS) as i64);
        let oldest = (self.head - self.frames).max(self.start);
        for (frame, heard) in (from..).zip(samples.chunks_exact(CHANNELS)) {
            if frame >= oldest {
                let at = self.at(frame);
                for (into, sample) in self.samples[at..at + CHANNELS].iter_mut().zip(heard) {
                    *into = into.saturating_add(*sample);
                }
            }
        }
    }

    /// Everything held, oldest first.
    pub fn copy(&self) -> Vec<i16> {
        let from = (self.head - self.frames).max(self.start);
        (from..self.head)
            .flat_map(|frame| {
                let at = self.at(frame);
                self.samples[at..at + CHANNELS].iter().copied()
            })
            .collect()
    }
}

/// Turns the times a source gives its packets into frames that follow each
/// other, so jitter leaves no clicks, and catches up after a real gap.
#[derive(Default)]
pub struct Cursor(Option<i64>);

impl Cursor {
    pub fn place(&mut self, heard: i64, frames: i64) -> i64 {
        const SLACK: i64 = RATE / 20;
        let from = match self.0 {
            Some(next) if (heard - next).abs() < SLACK => next,
            _ => heard,
        };
        self.0 = Some(from + frames);
        from
    }
}

/// A WAV file of `samples`.
pub fn wav(samples: &[i16]) -> Vec<u8> {
    let bytes = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + bytes as usize);
    out.extend(b"RIFF");
    out.extend((36 + bytes).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend((CHANNELS as u16).to_le_bytes());
    out.extend((RATE as u32).to_le_bytes());
    out.extend((RATE as u32 * CHANNELS as u32 * 2).to_le_bytes());
    out.extend((CHANNELS as u16 * 2).to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(bytes.to_le_bytes());
    out.extend(samples.iter().flat_map(|sample| sample.to_le_bytes()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_the_last_seconds() {
        let mut ring = Ring::new(1, 1000);
        for second in 0..3i16 {
            let from = 1000 + i64::from(second) * RATE;
            ring.mix(from, &vec![second + 1; RATE as usize * 2]);
        }
        assert_eq!(ring.copy(), vec![3; RATE as usize * 2]);
    }

    #[test]
    fn a_short_recording_is_as_long_as_it_is() {
        let mut ring = Ring::new(60, 500);
        ring.mix(500, &[7, 8, 9, 10]);
        assert_eq!(ring.copy(), [7, 8, 9, 10]);
    }

    #[test]
    fn two_sources_mix_and_do_not_wrap() {
        let mut ring = Ring::new(1, 0);
        ring.mix(0, &[100, 100, 30_000, -30_000]);
        ring.mix(0, &[5, -5, 30_000, -30_000]);
        assert_eq!(ring.copy(), [105, 95, i16::MAX, i16::MIN]);
    }

    #[test]
    fn a_gap_is_silent_and_old_sound_does_not_come_back() {
        let mut ring = Ring::new(1, 0);
        ring.mix(0, &vec![9; RATE as usize * 2]);
        ring.advance(RATE + RATE / 2);
        let held = ring.copy();
        assert!(held[..RATE as usize].iter().all(|&sample| sample == 9));
        assert!(held[RATE as usize..].iter().all(|&sample| sample == 0));
        ring.advance(10 * RATE);
        assert!(ring.copy().iter().all(|&sample| sample == 0));
    }

    #[test]
    fn late_and_early_sound_is_left_out() {
        let mut ring = Ring::new(1, 100);
        ring.mix(98, &[1, 1, 2, 2, 3, 3]);
        assert_eq!(ring.copy(), [3, 3]);
        ring.advance(100 + 5 * RATE);
        ring.mix(200, &[50; 20]);
        assert!(ring.copy().iter().all(|&sample| sample == 0));
    }

    #[test]
    fn jitter_is_joined_and_a_gap_is_kept() {
        let mut cursor = Cursor::default();
        assert_eq!(cursor.place(1000, 480), 1000);
        assert_eq!(cursor.place(1500, 480), 1480);
        assert_eq!(cursor.place(1900, 480), 1960);
        assert_eq!(cursor.place(90_000, 480), 90_000);
    }

    #[test]
    fn wav_header() {
        let file = wav(&[1, -1]);
        assert_eq!(file.len(), 48);
        assert_eq!(&file[..4], b"RIFF");
        assert_eq!(file[40..44], 4u32.to_le_bytes());
        assert_eq!(file[44..], [1, 0, 255, 255]);
    }
}
