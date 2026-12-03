#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
mod fluid;
#[cfg(target_os = "linux")]
mod leds;
mod management;
mod output;
mod reply;
mod ui;
use anyhow::{Context, Result};
use clap::Parser;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::{json, Value};
use st_audio::{Engine, Event, Resampler, Transcriber};
use st_core::{exchange, Client};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering},
        mpsc::{sync_channel, Receiver, SyncSender},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Parser, Clone)]
struct Args {
    #[arg(long, env = "STAPP_SSH")]
    ssh: Option<String>,
    #[arg(long, env = "STAPP_DEVICE", default_value = "room")]
    device: String,
    #[arg(long, env = "STAPP_MIC")]
    mic: Option<String>,
    #[arg(long, env = "STAPP_SPEAKER")]
    speaker: Option<String>,
    #[arg(long, env = "STAPP_MODELS")]
    models: Option<PathBuf>,
    #[arg(long, env = "STAPP_CLIENT_STATE")]
    state: Option<PathBuf>,
    #[arg(long, env = "STAPP_LANGUAGE", default_value = "")]
    language: String,
    #[arg(long)]
    list: bool,
    #[arg(long)]
    record_once: bool,
    /// Run wake/VAD on a WAV fixture without a microphone or network.
    #[arg(long)]
    check_audio: Option<PathBuf>,
    /// Exercise the room gate and shared Fluid socket with a WAV; never submit a request.
    #[arg(long, conflicts_with = "check_audio")]
    check_room_audio: Option<PathBuf>,
    #[arg(long)]
    transcribe: Option<PathBuf>,
    #[arg(long)]
    synthesize: Option<String>,
    #[arg(long)]
    output: Option<PathBuf>,
    #[arg(long)]
    control: Option<String>,
    #[arg(long)]
    config: Option<PathBuf>,
}
fn atomic_write(path: &Path, value: &str) -> Result<()> {
    let tmp = path.with_extension("new");
    std::fs::write(&tmp, value)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}
fn input<T: cpal::SizedSample + cpal::Sample>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    tx: SyncSender<Vec<f32>>,
    lost: Arc<AtomicU64>,
    failed: Arc<AtomicBool>,
    suspended: Arc<AtomicU8>,
) -> Result<cpal::Stream>
where
    f32: cpal::FromSample<T>,
{
    let channels = config.channels as usize;
    Ok(device.build_input_stream(
        config,
        move |samples: &[T], _| {
            if suspended.load(Ordering::Relaxed) != 0 {
                return;
            }
            let mono = samples
                .chunks_exact(channels)
                .map(|f| f.iter().map(|x| x.to_sample::<f32>()).sum::<f32>() / channels as f32)
                .collect();
            if tx.try_send(mono).is_err() {
                lost.fetch_add(1, Ordering::Relaxed);
            }
        },
        move |_| {
            failed.store(true, Ordering::Relaxed);
        },
        None,
    )?)
}
fn deliver(
    args: Args,
    state: PathBuf,
    suspended: Arc<AtomicU8>,
    stage: Arc<AtomicU8>,
    invitations: SyncSender<reply::Invitation>,
) {
    let mut client = Client::new(args.ssh.as_deref(), &args.device);
    let cursor = state.join("cursor");
    let mut after = std::fs::read_to_string(&cursor)
        .ok()
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    let mut voice = None;
    let mut acknowledgement: Option<(Vec<f32>, u32)> = None;
    let mut used = Instant::now();
    loop {
        if state.join("quit").exists() {
            return;
        }
        if used.elapsed() > Duration::from_secs(300) {
            voice = None;
            acknowledgement = None;
        }
        match client.exchange(&json!({"op":"inbox","after":after})) {
            Ok(events) => {
                let _ = std::fs::remove_file(state.join("delivery-error.txt"));
                for event in events.as_array().into_iter().flatten() {
                    let seq = event["seq"].as_i64().unwrap_or(after);
                    let kind = event["kind"].as_str().unwrap_or("");
                    // Routing and accepted events are metadata, not a second acknowledgement.
                    if matches!(
                        kind,
                        "acknowledged"
                            | "droid_proposal"
                            | "question"
                            | "completed"
                            | "failed"
                            | "interrupted"
                            | "cancelled"
                    ) {
                        let _ = atomic_write(&state.join("last-result.json"), &event.to_string());
                        let text = event["payload"]["speech_text"]
                            .as_str()
                            .or_else(|| event["text"].as_str())
                            .unwrap_or("");
                        // Persist before playback: at-most-once speech across restart. A crash
                        // can skip audio, while the complete durable text remains available.
                        if atomic_write(&cursor, &seq.to_string()).is_err() {
                            break;
                        }
                        after = seq;
                        let cancelled = event["id"]
                            .as_str()
                            .is_some_and(|id| state.join("cancelled").join(id).exists());
                        if !text.is_empty()
                            && !state.join("muted").exists()
                            && (!cancelled || kind == "cancelled")
                        {
                            while (matches!(stage.load(Ordering::Relaxed), 1 | 2 | reply::OFFERED)
                                || suspended.load(Ordering::Relaxed) & 4 != 0)
                                && !state.join("quit").exists()
                            {
                                thread::sleep(Duration::from_millis(100));
                            }
                            if state.join("muted").exists()
                                || state.join("quit").exists()
                                || (kind != "cancelled"
                                    && event["id"].as_str().is_some_and(|id| {
                                        state.join("cancelled").join(id).exists()
                                    }))
                            {
                                continue;
                            }
                            let _ = std::fs::remove_file(state.join("stop-speech"));
                            suspended.fetch_or(1, Ordering::Relaxed);
                            let _ = std::fs::write(state.join("speaking"), "");
                            let result = (|| -> Result<()> {
                                if voice.is_none() {
                                    voice =
                                        Some(output::Speaker::new(args.models.as_ref().unwrap())?);
                                }
                                let speech = if text.split_whitespace().count() > 60 {
                                    "Please check the full response in your conversation."
                                } else {
                                    text
                                };
                                let (samples, rate) =
                                    if kind == "acknowledged" && acknowledgement.is_some() {
                                        acknowledgement.as_ref().unwrap().clone()
                                    } else {
                                        let audio = voice.as_ref().unwrap().synthesize(speech)?;
                                        let value =
                                            (audio.samples().to_vec(), audio.sample_rate() as u32);
                                        if kind == "acknowledged" {
                                            acknowledgement = Some(value.clone());
                                        }
                                        value
                                    };
                                let speaker = management::configured(&args, &state).speaker;
                                let stop = state.join("stop-speech");
                                output::play(samples, rate, speaker.as_deref(), &stop)?;
                                if args.device == "room"
                                    && !args.record_once
                                    && !stop.exists()
                                    && !state.join("muted").exists()
                                {
                                    if speech == text {
                                        if let Some(invite) = reply::Invitation::from_event(event) {
                                            if stage
                                                .compare_exchange(
                                                    0,
                                                    reply::OFFERED,
                                                    Ordering::SeqCst,
                                                    Ordering::Relaxed,
                                                )
                                                .is_ok()
                                            {
                                                if invitations.try_send(invite).is_ok() {
                                                    return Ok(());
                                                }
                                                stage.store(0, Ordering::Release);
                                            }
                                        }
                                    }
                                    output::conversation_cue(false, speaker.as_deref(), &stop)?;
                                }
                                Ok(())
                            })();
                            if let Err(e) = result {
                                let _ =
                                    atomic_write(&state.join("speech-error.txt"), &e.to_string());
                            }
                            let _ = std::fs::remove_file(state.join("speaking"));
                            suspended.fetch_and(!1, Ordering::Relaxed);
                            used = Instant::now();
                        }
                    } else {
                        after = seq;
                        let _ = atomic_write(&cursor, &after.to_string());
                    }
                }
            }
            Err(e) => {
                let _ = atomic_write(&state.join("delivery-error.txt"), &e.to_string());
            }
        }
        thread::sleep(Duration::from_millis(700));
    }
}
fn submit_outbox(args: Args, state: PathBuf, wake: Receiver<()>) {
    let mut client = Client::new(args.ssh.as_deref(), &args.device);
    loop {
        if state.join("quit").exists() {
            return;
        }
        let mut files: Vec<_> = std::fs::read_dir(state.join("outbox"))
            .into_iter()
            .flatten()
            .filter_map(|x| x.ok())
            .map(|x| x.path())
            .filter(|p| p.extension().is_some_and(|e| e == "json"))
            .collect();
        files.sort();
        for path in files {
            let request = std::fs::read_to_string(&path)
                .ok()
                .and_then(|v| serde_json::from_str::<Value>(&v).ok());
            if let Some(req) = request {
                let marker = state
                    .join("cancelled")
                    .join(req["id"].as_str().unwrap_or("invalid"));
                if marker.exists() {
                    match client.exchange(&json!({"op":"cancel","id":req["id"]})) {
                        Ok(_) => {
                            let _ = std::fs::rename(&path, path.with_extension("cancelled"));
                        }
                        Err(e) if e.to_string().contains("No cancellable request") => {
                            let _ = std::fs::rename(&path, path.with_extension("cancelled"));
                        }
                        Err(_) => break,
                    }
                    continue;
                }
                let _ = atomic_write(
                    &state.join("last-request.json"),
                    &json!({"id":req["id"]}).to_string(),
                );
                match client.exchange(&req) {
                    Ok(result) => {
                        if marker.exists() {
                            // A stop can arrive while submission is in flight. Keep the
                            // durable outbox until the next pass confirms cancellation.
                            continue;
                        }
                        if result["expired"] == true {
                            let _ = atomic_write(
                                &state.join("submission-error.txt"),
                                "The invitation expired before delivery. Wake S.T. to try again.",
                            );
                        } else {
                            let _ =
                                atomic_write(&state.join("last-request.json"), &result.to_string());
                            let _ = std::fs::remove_file(state.join("submission-error.txt"));
                        }
                        let _ = std::fs::remove_file(path);
                    }
                    Err(e) => {
                        let _ = atomic_write(&state.join("submission-error.txt"), &e.to_string());
                        if e.to_string().contains("Wake claim expired") {
                            let _ = client.exchange(&json!({"op":"wake","id":req["id"]}));
                        }
                        break;
                    }
                }
            }
        }
        let _ = wake.recv_timeout(Duration::from_secs(2));
    }
}
fn release(claim: &mut Option<String>, client: &mut Client) {
    if let Some(id) = claim.take() {
        let _ = client.exchange(&json!({"op":"release_wake","id":id}));
    }
}
fn listen(
    args: &Args,
    state: &Path,
    stage: &AtomicU8,
    suspended: Arc<AtomicU8>,
    engine: &mut Engine,
    asr: &mut Transcriber,
    wake_submit: &SyncSender<()>,
    invitations: &Receiver<reply::Invitation>,
) -> Result<()> {
    let mut client = Client::new(args.ssh.as_deref(), &args.device);
    let host = cpal::default_host();
    let device = match args.mic.as_ref() {
        Some(name) => host
            .input_devices()?
            .find(|d| d.name().ok().as_ref() == Some(name)),
        None => host.default_input_device(),
    }
    .context("Selected microphone unavailable")?;
    let supported = device.default_input_config()?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let (tx, rx) = sync_channel(100);
    let lost = Arc::new(AtomicU64::new(0));
    let failed = Arc::new(AtomicBool::new(false));
    let stream = match format {
        cpal::SampleFormat::F32 => input::<f32>(
            &device,
            &config,
            tx,
            lost.clone(),
            failed.clone(),
            suspended.clone(),
        )?,
        cpal::SampleFormat::I16 => input::<i16>(
            &device,
            &config,
            tx,
            lost.clone(),
            failed.clone(),
            suspended.clone(),
        )?,
        cpal::SampleFormat::U16 => input::<u16>(
            &device,
            &config,
            tx,
            lost.clone(),
            failed.clone(),
            suspended.clone(),
        )?,
        cpal::SampleFormat::I32 => input::<i32>(
            &device,
            &config,
            tx,
            lost.clone(),
            failed.clone(),
            suspended.clone(),
        )?,
        _ => anyhow::bail!("Unsupported microphone format"),
    };
    let room = cfg!(target_os = "linux") && args.device == "room";
    let mut fluid = None;
    let mut resampler = Resampler::new(config.sample_rate.0);
    let mut claim = None;
    let mut manual = args.record_once;
    let mut test_id: Option<String> = None;
    let mut dropped = 0;
    let mut was_suspended = false;
    let mut invitation: Option<reply::Invitation> = None;
    let mut reply_started = Instant::now();
    let cue = |listening| -> Result<()> {
        suspended.fetch_or(2, Ordering::SeqCst);
        let result = output::conversation_cue(
            listening,
            args.speaker.as_deref(),
            &state.join("stop-speech"),
        );
        while rx.try_recv().is_ok() {}
        suspended.fetch_and(!2, Ordering::SeqCst);
        result
    };
    stream.play()?;
    let _ = std::fs::remove_file(state.join("capture-error.txt"));
    stage.store(0, Ordering::Relaxed);
    if args.record_once {
        engine.start_manual();
        fluid = room.then(|| fluid::Recording::start(args.ssh.clone()));
        let id = uuid::Uuid::new_v4().to_string();
        atomic_write(
            &state.join("active-capture.json"),
            &json!({"id":id}).to_string(),
        )?;
        claim = Some(id);
        stage.store(1, Ordering::Relaxed);
    }
    loop {
        if state.join("quit").exists() || state.join("reload").exists() {
            release(&mut claim, &mut client);
            return Ok(());
        }
        if failed.load(Ordering::Relaxed) {
            release(&mut claim, &mut client);
            anyhow::bail!("Microphone disconnected; reopening");
        }
        let paused = suspended.load(Ordering::Relaxed) != 0 || state.join("muted").exists();
        if paused || was_suspended {
            if !was_suspended || !paused {
                invitation.take();
                fluid.take();
                engine.reset();
                resampler = Resampler::new(config.sample_rate.0);
            }
            release(&mut claim, &mut client);
            while rx.try_recv().is_ok() {}
            was_suspended = paused;
            if state.join("muted").exists() {
                let _ = invitations.try_recv();
                stage.store(0, Ordering::Release);
            } else {
                // The delivery thread may reserve the next reply while capture is suspended.
                let _ = stage.try_update(Ordering::AcqRel, Ordering::Acquire, |current| {
                    (current != reply::OFFERED).then_some(0)
                });
            }
            thread::sleep(Duration::from_millis(50));
            continue;
        }
        if state.join("stop").exists() {
            invitation.take();
            let _ = invitations.try_recv();
            fluid.take();
            engine.reset();
            resampler = Resampler::new(config.sample_rate.0);
            while rx.try_recv().is_ok() {}
            release(&mut claim, &mut client);
            let _ = std::fs::remove_file(state.join("stop"));
            stage.store(0, Ordering::Relaxed);
        }
        if let Ok(offer) = invitations.try_recv() {
            let stop = state.join("stop-speech");
            if claim.is_none()
                && stage.load(Ordering::Acquire) == reply::OFFERED
                && !stop.exists()
                && client.exchange(&offer.probe()).ok() == Some(json!(true))
                && offer.offered.elapsed() < reply::WINDOW
                && !state.join("muted").exists()
                && !stop.exists()
            {
                cue(true)?;
                if !stop.exists() && !state.join("muted").exists() {
                    engine.reset();
                    engine.start_reply();
                    resampler = Resampler::new(config.sample_rate.0);
                    reply_started = Instant::now();
                    invitation = Some(offer);
                    manual = true;
                    test_id = None;
                    let id = uuid::Uuid::new_v4().to_string();
                    atomic_write(
                        &state.join("active-capture.json"),
                        &json!({"id":id}).to_string(),
                    )?;
                    claim = Some(id);
                    stage.store(1, Ordering::Release);
                } else {
                    stage.store(0, Ordering::Release);
                }
            } else if stage
                .compare_exchange(reply::OFFERED, 0, Ordering::SeqCst, Ordering::Relaxed)
                .is_ok()
                && !stop.exists()
            {
                cue(false)?;
            }
        }
        if invitation.is_some()
            && !engine.heard_speech()
            && reply_started.elapsed() >= reply::WINDOW
        {
            invitation.take();
            claim.take();
            engine.reset();
            cue(false)?;
            stage.store(0, Ordering::Release);
            continue;
        }
        if state.join("capture-command.json").exists() {
            let command: Value = serde_json::from_str(&std::fs::read_to_string(
                state.join("capture-command.json"),
            )?)?;
            std::fs::remove_file(state.join("capture-command.json"))?;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_secs();
            if now.saturating_sub(command["created"].as_u64().unwrap_or(0)) > 30 {
                atomic_write(
                    &state.join("capture-error.txt"),
                    "The recording request expired; press the button again.",
                )?;
                continue;
            }
            if claim.is_none() {
                engine.start_manual();
                fluid = room.then(|| fluid::Recording::start(args.ssh.clone()));
                manual = true;
                test_id = if command["action"] == "test_recording" {
                    command["id"].as_str().map(str::to_owned)
                } else {
                    None
                };
                let id = uuid::Uuid::new_v4().to_string();
                atomic_write(
                    &state.join("active-capture.json"),
                    &json!({"id":id}).to_string(),
                )?;
                claim = Some(id);
                stage.store(1, Ordering::Relaxed);
                output::earcon(args.speaker.as_deref(), false, &state.join("stop-speech"));
            }
        }
        let count = lost.load(Ordering::Relaxed);
        if count != dropped {
            dropped = count;
            invitation.take();
            fluid.take();
            stage.store(0, Ordering::Relaxed);
            engine.reset();
            resampler = Resampler::new(config.sample_rate.0);
            release(&mut claim, &mut client);
            while rx.try_recv().is_ok() {}
            let _ = atomic_write(
                &state.join("capture-error.txt"),
                "Audio overflow; incomplete utterance discarded",
            );
        }
        let samples = match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(v) => v,
            Err(_) => {
                asr.unload_if_idle();
                continue;
            }
        };
        let audio = resampler.push(&samples);
        match engine.push(&audio) {
            Some(Event::Wake) => {
                manual = false;
                test_id = None;
                let id = uuid::Uuid::new_v4().to_string();
                stage.store(1, Ordering::Relaxed);
                let _ = std::fs::remove_file(state.join("stop-speech"));
                output::earcon(args.speaker.as_deref(), false, &state.join("stop-speech"));
                match client.exchange(&json!({"op":"wake","id":id})) {
                    Ok(v) if v["accepted"] == true => {
                        fluid = room.then(|| fluid::Recording::start(args.ssh.clone()));
                        atomic_write(
                            &state.join("active-capture.json"),
                            &json!({"id":id}).to_string(),
                        )?;
                        claim = Some(id);
                    }
                    _ => {
                        engine.reset();
                        stage.store(0, Ordering::Relaxed);
                    }
                }
            }
            Some(Event::Dictation(audio)) | Some(Event::Limit(audio)) => {
                if let Some(id) = claim.take() {
                    if invitation.is_none() {
                        output::earcon(args.speaker.as_deref(), true, &state.join("stop-speech"));
                    }
                    stage.store(2, Ordering::Relaxed);
                    suspended.fetch_or(2, Ordering::Relaxed);
                    let text = match fluid.take() {
                        Some(recording) => recording.finish(&audio),
                        None if room && invitation.is_some() => {
                            fluid::Recording::start(args.ssh.clone()).finish(&audio)
                        }
                        None => asr.transcribe_raw(&audio),
                    };
                    suspended.fetch_and(!2, Ordering::Relaxed);
                    while rx.try_recv().is_ok() {}
                    let invited = invitation.take();
                    let raw = match text {
                        Ok(raw) => raw,
                        Err(err) => {
                            let _ = client.exchange(&json!({"op":"release_wake","id":id}));
                            if invited.is_some() && !state.join("muted").exists() {
                                let _ = cue(false);
                            }
                            if let Some(test) = test_id.take() {
                                atomic_write(
                                    &state.join("test-recording.json"),
                                    &json!({"id":test,"status":"error","error":err.to_string()})
                                        .to_string(),
                                )?;
                            }
                            return Err(err);
                        }
                    };
                    if state.join("stop").exists()
                        || state.join("muted").exists()
                        || state.join("quit").exists()
                        || state.join("cancelled").join(&id).exists()
                    {
                        let _ = client.exchange(&json!({"op":"release_wake","id":id}));
                        stage.store(0, Ordering::Relaxed);
                        if args.record_once {
                            return Ok(());
                        }
                        continue;
                    }
                    if let Some(test) = test_id.take() {
                        atomic_write(
                            &state.join("test-recording.json"),
                            &json!({"id":test,"text":raw,"status":"completed"}).to_string(),
                        )?;
                        stage.store(0, Ordering::Relaxed);
                        continue;
                    }
                    let text = if manual {
                        raw
                    } else {
                        match st_audio::confirmed_wake(&raw) {
                            Some(text) => text,
                            None => {
                                let _ = client.exchange(&json!({"op":"release_wake","id":id}));
                                atomic_write(
                                    &state.join("capture-error.txt"),
                                    "Wake phrase was not confirmed; nothing submitted",
                                )?;
                                stage.store(0, Ordering::Relaxed);
                                continue;
                            }
                        }
                    };
                    if !text.trim().is_empty() {
                        let mut req = json!({"op":"ask","id":id,"text":text,"voice":true});
                        let lower = text.to_lowercase();
                        let followup =
                            ["follow up", "follow-up", "followup"].iter().any(|prefix| {
                                lower.strip_prefix(prefix).is_some_and(|rest| {
                                    rest.chars().next().is_none_or(|c| !c.is_alphanumeric())
                                })
                            });
                        if let Some(offer) = invited {
                            let decision = client.exchange(&offer.decision(&text));
                            if !matches!(decision.as_ref(), Ok(v) if *v=="continue") {
                                if let Err(e) = decision {
                                    atomic_write(&state.join("capture-error.txt"), &e.to_string())?;
                                }
                                cue(false)?;
                                stage.store(0, Ordering::Release);
                                continue;
                            }
                            if state.join("stop-speech").exists()
                                || state.join("muted").exists()
                                || state.join("quit").exists()
                            {
                                stage.store(0, Ordering::Release);
                                continue;
                            }
                            offer.bind(&mut req);
                        } else if followup {
                            if let Ok(previous) =
                                std::fs::read_to_string(state.join("last-result.json"))
                            {
                                if let Ok(value) = serde_json::from_str::<Value>(&previous) {
                                    if matches!(
                                        value["kind"].as_str(),
                                        Some("completed" | "failed" | "interrupted")
                                    ) {
                                        req["parent"] = value["id"].clone();
                                    }
                                }
                            }
                        }
                        if !manual {
                            req["wake"] = json!(id);
                        }
                        // Keep the same UUID and payload across transport retries.
                        let outbox = state.join("outbox");
                        std::fs::create_dir_all(&outbox)?;
                        let stamp = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)?
                            .as_millis();
                        let path = outbox.join(format!("{stamp}-{id}.json"));
                        atomic_write(&path, &req.to_string())?;
                        let _ = wake_submit.try_send(());
                        if args.record_once {
                            // Submission thread is disabled in one-shot mode; retain on failure.
                            let result = exchange(&req, args.ssh.as_deref(), &args.device)?;
                            atomic_write(&state.join("last-request.json"), &result.to_string())?;
                            std::fs::remove_file(path)?;
                        }
                        stage.store(3, Ordering::Relaxed);
                    } else {
                        if invited.is_some() {
                            cue(false)?;
                        }
                        let _ = client.exchange(&json!({"op":"release_wake","id":id}));
                    }
                    if args.record_once {
                        return Ok(());
                    }
                }
                stage.store(0, Ordering::Relaxed);
            }
            Some(Event::Empty) => {
                if invitation.take().is_some() {
                    cue(false)?;
                }
                fluid.take();
                if let Some(test) = test_id.take() {
                    atomic_write(
                        &state.join("test-recording.json"),
                        &json!({"id":test,"text":"","status":"empty"}).to_string(),
                    )?;
                }
                release(&mut claim, &mut client);
                stage.store(0, Ordering::Relaxed);
            }
            None => {}
        }
        if invitation.is_some() && fluid.is_none() && engine.heard_speech() && room {
            fluid = Some(fluid::Recording::start(args.ssh.clone()));
        }
        if let (Some(recording), Some(audio)) = (&mut fluid, engine.captured()) {
            recording.feed(audio);
        }
        asr.unload_if_idle();
    }
}
fn control(args: &Args, state: &Path, command: &str) -> Result<()> {
    match command {
        "mute" | "stop" | "quit" => {
            let file = if command == "mute" { "muted" } else { command };
            std::fs::write(state.join(file), "")?;
            if command == "stop" || command == "mute" || command == "quit" {
                std::fs::write(state.join("stop-speech"), "")?;
                let _ = std::fs::remove_file(state.join("capture-command.json"));
            }
            if command == "stop" {
                let markers = state.join("cancelled");
                std::fs::create_dir_all(&markers)?;
                let mut ids = Vec::new();
                for name in [
                    "last-request.json",
                    "last-result.json",
                    "active-capture.json",
                ] {
                    if let Ok(previous) = std::fs::read_to_string(state.join(name)) {
                        if let Ok(value) = serde_json::from_str::<Value>(&previous) {
                            if let Some(id) = value["id"].as_str() {
                                ids.push(id.to_string());
                            }
                        }
                    }
                }
                if let Ok(files) = std::fs::read_dir(state.join("outbox")) {
                    for file in files
                        .flatten()
                        .filter(|f| f.path().extension().is_some_and(|e| e == "json"))
                    {
                        if let Ok(value) =
                            serde_json::from_str::<Value>(&std::fs::read_to_string(file.path())?)
                        {
                            if let Some(id) = value["id"].as_str() {
                                ids.push(id.to_string());
                            }
                        }
                    }
                }
                for id in ids {
                    uuid::Uuid::parse_str(&id)?;
                    std::fs::write(markers.join(&id), "")?;
                    let _ = exchange(
                        &json!({"op":"cancel","id":id}),
                        args.ssh.as_deref(),
                        &args.device,
                    );
                }
            }
        }
        "unmute" => {
            let _ = std::fs::remove_file(state.join("muted"));
        }
        _ => anyhow::bail!("Use mute, unmute, stop or quit"),
    };
    Ok(())
}
fn main() -> Result<()> {
    // JSON config keeps Windows startup independent of a shell/environment wrapper.
    let first = Args::parse();
    if let Some(path) = first.config {
        let config: Value =
            serde_json::from_str(std::fs::read_to_string(path)?.trim_start_matches('\u{feff}'))?;
        for (k, v) in config.as_object().context("Invalid client config")? {
            if k.starts_with("STAPP_") {
                std::env::set_var(k, v.as_str().context("Expected string setting")?);
            }
        }
    }
    let mut args = Args::parse();
    if args.list {
        let host = cpal::default_host();
        for d in host.input_devices()? {
            println!("input: {}", d.name()?);
        }
        for d in host.output_devices()? {
            println!("output: {}", d.name()?);
        }
        return Ok(());
    }
    let base = PathBuf::from(
        std::env::var_os(if cfg!(windows) {
            "LOCALAPPDATA"
        } else {
            "HOME"
        })
        .context("Missing home directory")?,
    );
    let models = args
        .models
        .get_or_insert_with(|| {
            if cfg!(windows) {
                base.join("STapp/models")
            } else {
                base.join(".cache/stapp/models")
            }
        })
        .clone();
    let state = args.state.clone().unwrap_or_else(|| {
        if cfg!(windows) {
            base.join("STapp/state")
        } else {
            base.join(".local/share/stapp-room")
        }
    });
    std::fs::create_dir_all(&state)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&state, std::fs::Permissions::from_mode(0o700))?;
    }
    if let Some(command) = &args.control {
        return control(&args, &state, command);
    }
    let room = cfg!(target_os = "linux") && args.device == "room";
    if let Some(path) = args.check_audio.as_ref().or(args.check_room_audio.as_ref()) {
        let shared = args.check_room_audio.is_some();
        anyhow::ensure!(
            !shared || room,
            "Room fixture requires the Linux room device"
        );
        let mut fluid = None;
        let wave =
            sherpa_onnx::Wave::read(path.to_str().context("WAV path")?).context("Read WAV")?;
        let mut r = Resampler::new(wave.sample_rate() as u32);
        let mut audio = r.push(wave.samples());
        audio.extend(vec![0.; 6 * st_audio::RATE]);
        let mut engine = Engine::new(&models, room)?;
        let mut asr = Transcriber::new(&models, &args.language);
        let mut wakes = 0;
        let mut confirmed = 0;
        for chunk in audio.chunks(512) {
            match engine.push(chunk) {
                Some(Event::Wake) => {
                    wakes += 1;
                    fluid = shared.then(|| fluid::Recording::start(args.ssh.clone()));
                    println!("wake");
                }
                Some(Event::Dictation(samples)) | Some(Event::Limit(samples)) => {
                    let raw = match fluid.take() {
                        Some(recording) => recording.finish(&samples)?,
                        None => asr.transcribe_raw(&samples)?,
                    };
                    if let Some(text) = st_audio::confirmed_wake(&raw) {
                        if !text.is_empty() {
                            confirmed += 1;
                            println!("transcript: {text}");
                        }
                    } else {
                        println!("rejected wake phrase");
                    }
                }
                Some(Event::Empty) => {
                    fluid.take();
                    println!("empty");
                }
                None => {}
            }
            if let (Some(recording), Some(audio)) = (&mut fluid, engine.captured()) {
                recording.feed(audio);
            }
        }
        println!("wake_count: {wakes}");
        println!("confirmed_count: {confirmed}");
        return Ok(());
    }
    if let Some(path) = args.transcribe {
        let wave =
            sherpa_onnx::Wave::read(path.to_str().context("WAV path")?).context("Read WAV")?;
        let mut r = Resampler::new(wave.sample_rate() as u32);
        let audio = r.push(wave.samples());
        println!(
            "{}",
            Transcriber::new(&models, &args.language).transcribe(&audio)?
        );
        return Ok(());
    }
    if let Some(text) = args.synthesize {
        let speaker = output::Speaker::new(&models)?;
        let audio = speaker.synthesize(&text)?;
        anyhow::ensure!(
            audio.save(
                args.output
                    .context("Use --output WAV")?
                    .to_str()
                    .context("Output path")?
            ),
            "Save WAV"
        );
        return Ok(());
    }
    // OS file lock releases on crashes and prevents duplicate listeners.
    use fs2::FileExt;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(state.join("listener.lock"))?;
    lock.try_lock_exclusive()
        .context("An ST voice listener is already running")?;
    let _ = std::fs::remove_file(state.join("quit"));
    let _ = std::fs::remove_file(state.join("speaking"));
    let _ = std::fs::remove_file(state.join("active-capture.json"));
    let _ = std::fs::remove_file(state.join("capture-command.json"));
    let stage = Arc::new(AtomicU8::new(0));
    let ui_stage = stage.clone();
    thread::spawn(move || ui::run(ui_stage));
    let suspended = Arc::new(AtomicU8::new(0));
    #[cfg(target_os = "linux")]
    if room {
        let stage = stage.clone();
        let suspended = suspended.clone();
        thread::spawn(move || leds::follow(stage, suspended));
    }
    let (invite_tx, invite_rx) = sync_channel(1);
    let delivery_args = args.clone();
    let delivery_state = state.clone();
    let delivery_pause = suspended.clone();
    let delivery_stage = stage.clone();
    thread::spawn(move || {
        deliver(
            delivery_args,
            delivery_state,
            delivery_pause,
            delivery_stage,
            invite_tx,
        )
    });
    let (wake_submit, wake_retry) = sync_channel(1);
    let send_args = args.clone();
    let send_state = state.clone();
    if !args.record_once {
        thread::spawn(move || submit_outbox(send_args, send_state, wake_retry));
    }
    let management_args = args.clone();
    let management_state = state.clone();
    let management_stage = stage.clone();
    let management_pause = suspended.clone();
    if !args.record_once {
        thread::spawn(move || {
            management::run(
                management_args,
                management_state,
                management_stage,
                management_pause,
            )
        });
    }
    args = management::configured(&args, &state);
    let mut engine = Engine::new(&models, room)?;
    let mut asr = Transcriber::new(&models, &args.language);
    loop {
        if state.join("quit").exists() {
            break;
        }
        if state.join("reload").exists() {
            let _ = std::fs::remove_file(state.join("reload"));
            args = management::configured(&args, &state);
            engine.reset();
        }
        match listen(
            &args,
            &state,
            &stage,
            suspended.clone(),
            &mut engine,
            &mut asr,
            &wake_submit,
            &invite_rx,
        ) {
            Ok(()) if state.join("reload").exists() => {
                let _ = std::fs::remove_file(state.join("reload"));
                args = management::configured(&args, &state);
                engine.reset();
                stage.store(0, Ordering::Relaxed);
            }
            Ok(()) => break,
            Err(e) => {
                if args.record_once {
                    return Err(e);
                }
                stage.store(4, Ordering::Relaxed);
                atomic_write(&state.join("capture-error.txt"), &e.to_string())?;
                engine.reset();
                thread::sleep(Duration::from_secs(2));
            }
        }
    }
    stage.store(255, Ordering::Relaxed);
    Ok(())
}
