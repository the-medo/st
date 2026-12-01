//! Stream one room utterance to the shared worker while the microphone keeps running.
use anyhow::{Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use st_core::Client;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread,
};

const PACKET: usize = st_audio::RATE / 2;

enum Packet {
    Audio(Vec<u8>),
    Finish(Vec<u8>),
}

pub struct Recording {
    tx: mpsc::Sender<Packet>,
    cancelled: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<Result<String>>>,
    sent: usize,
}

impl Recording {
    pub fn start(host: Option<String>) -> Self {
        let (tx, rx) = mpsc::channel();
        let cancelled = Arc::new(AtomicBool::new(false));
        let stop = cancelled.clone();
        let worker = thread::spawn(move || {
            let mut client = Client::new(host.as_deref(), "room");
            let start = client.exchange(&json!({"op":"room_dictation","action":"start"}))?;
            let session = start["session"].as_str().context("Missing Fluid session")?;
            let result = (|| {
                for (seq, packet) in rx.iter().enumerate() {
                    if stop.load(Ordering::Acquire) {
                        break;
                    }
                    let (action, bytes) = match packet {
                        Packet::Audio(bytes) => ("audio", bytes),
                        Packet::Finish(bytes) => ("finish", bytes),
                    };
                    let reply = client.exchange(&json!({"op":"room_dictation","action":action,"session":session,"seq":seq,"pcm":STANDARD.encode(bytes)}))?;
                    if action == "finish" {
                        return Ok(reply["text"]
                            .as_str()
                            .context("Missing Fluid transcript")?
                            .to_owned());
                    }
                }
                anyhow::bail!("Room recording cancelled")
            })();
            if result.is_err() {
                let _ = client
                    .exchange(&json!({"op":"room_dictation","action":"cancel","session":session}));
            }
            result
        });
        Self {
            tx,
            cancelled,
            worker: Some(worker),
            sent: 0,
        }
    }
    pub fn feed(&mut self, audio: &[f32]) {
        while audio.len() - self.sent >= PACKET {
            let end = self.sent + PACKET;
            let _ = self.tx.send(Packet::Audio(pcm(&audio[self.sent..end])));
            self.sent = end;
        }
    }
    pub fn finish(mut self, audio: &[f32]) -> Result<String> {
        self.feed(audio);
        let _ = self.tx.send(Packet::Finish(pcm(&audio[self.sent..])));
        self.worker
            .take()
            .unwrap()
            .join()
            .map_err(|_| anyhow::anyhow!("Fluid transcription thread stopped"))?
    }
}
impl Drop for Recording {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}
fn pcm(samples: &[f32]) -> Vec<u8> {
    samples
        .iter()
        .flat_map(|x| ((*x * 32768.) as i16).to_le_bytes())
        .collect()
}
