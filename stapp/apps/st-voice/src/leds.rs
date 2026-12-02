//! Optional local feedback for the room client. Only the LED service touches hardware.
use std::{
    os::unix::net::UnixDatagram,
    path::PathBuf,
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};

fn cue(stage: u8, suspended: u8) -> &'static str {
    if suspended & 1 != 0 {
        return "voice speaking";
    }
    match stage {
        1 => "voice listening",
        2 => "voice transcribing",
        _ => "voice idle",
    }
}

pub fn follow(stage: Arc<AtomicU8>, suspended: Arc<AtomicU8>) {
    let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR") else {
        return;
    };
    let Ok(socket) = UnixDatagram::unbound() else {
        return;
    };
    if socket.set_nonblocking(true).is_err() {
        return;
    }
    let path = PathBuf::from(runtime).join("stapp-faceplate-leds.sock");
    let mut previous = "";
    let mut sent = Instant::now();
    loop {
        let current = stage.load(Ordering::Acquire);
        let message = cue(current, suspended.load(Ordering::Acquire));
        if message != previous
            || (message != "voice idle" && sent.elapsed() >= Duration::from_secs(1))
        {
            let _ = socket.send_to(message.as_bytes(), &path);
            previous = message;
            sent = Instant::now();
        }
        if current == 255 {
            return;
        }
        thread::sleep(Duration::from_millis(40));
    }
}
