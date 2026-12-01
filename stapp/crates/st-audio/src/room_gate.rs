use super::{primed_stream, RATE};
use sherpa_onnx::{KeywordSpotter, OnlineStream};
use std::collections::VecDeque;

const ONSET_LEVEL: f32 = 0.003;

/// WebRTC uses 20 ms frames. Keep checking for the keyword across short pauses
/// between "Okay", "S" and "T", and let the streaming decoder see its trailing silence.
pub(super) struct SpeechGate {
    vad: webrtc_vad::Vad,
    frame: Vec<i16>,
    remaining: usize,
    onset_wait: usize,
    open: bool,
}
impl SpeechGate {
    pub(super) fn new() -> Self {
        Self {
            vad: webrtc_vad::Vad::new_with_rate_and_mode(
                webrtc_vad::SampleRate::Rate16kHz,
                webrtc_vad::VadMode::LowBitrate,
            ),
            frame: Vec::with_capacity(RATE / 50),
            remaining: 0,
            onset_wait: 0,
            open: false,
        }
    }
    fn speech(&mut self, samples: &[f32]) -> bool {
        let mut pass = self.remaining > 0;
        for &sample in samples {
            self.frame.push((sample * 32768.) as i16);
            if self.frame.len() == RATE / 50 {
                if self
                    .vad
                    .is_voice_segment(&self.frame)
                    .expect("fixed 20 ms VAD frame")
                {
                    self.remaining = RATE;
                }
                pass |= self.remaining > 0;
                self.remaining = self.remaining.saturating_sub(self.frame.len());
                self.frame.clear();
            }
        }
        // VAD can open on the faint breath before the first letter. Allow up
        // to 100 ms to locate the onset; very soft voices still reach KWS.
        if !pass {
            self.onset_wait = 0;
        } else if !self.open
            && self.onset_wait < RATE / 10
            && !samples.iter().any(|v| v.abs() >= ONSET_LEVEL)
        {
            self.onset_wait += samples.len();
            return false;
        }
        pass
    }
    pub(super) fn feed(
        &mut self,
        samples: &[f32],
        previous: &VecDeque<f32>,
        kws: &KeywordSpotter,
        stream: &mut OnlineStream,
    ) -> bool {
        let speech = self.speech(samples);
        let opening = speech && !self.open;
        if !speech && self.open {
            // Disjoint speech bursts must not combine into one wake phrase.
            *stream = primed_stream(kws);
        }
        self.open = speech;
        if opening {
            // Place a quiet-room onset consistently on the decoder's frame grid.
            // Keep the original audio, including soft consonants before the onset.
            let start = previous.len().saturating_sub(RATE / 3);
            let mut onset: Vec<_> = previous.range(start..).copied().collect();
            onset.extend_from_slice(samples);
            if let Some(first) = onset.iter().position(|v| v.abs() >= ONSET_LEVEL) {
                let lead = RATE / 10;
                if first < lead {
                    stream.accept_waveform(RATE as i32, &vec![0.; lead - first]);
                }
                stream.accept_waveform(RATE as i32, &onset[first.saturating_sub(lead)..]);
            } else {
                stream.accept_waveform(RATE as i32, &onset);
            }
        } else if speech {
            stream.accept_waveform(RATE as i32, samples);
        }
        speech
    }
}
