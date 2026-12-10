//! The paired room and TV bridges run as the owner of the private Fluid worker socket.
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::{
    io::{Read, Write},
    os::unix::{
        fs::{FileTypeExt, MetadataExt},
        net::UnixStream,
    },
    path::PathBuf,
    time::Duration,
};

pub(super) fn exchange(device: &str, msg: &Value) -> Result<Value> {
    ensure!(
        matches!(device, "room" | "tv"),
        "Dictation requires a paired room or TV device"
    );
    let action = super::field(msg, "action")?;
    let path = match std::env::var_os("XDG_RUNTIME_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => PathBuf::from(format!(
            "/run/user/{}",
            std::fs::metadata("/proc/self")?.uid()
        )),
    }
    .join("st-agents-dictation.sock");
    if action == "status" {
        return Ok(
            serde_json::json!({"configured": path.metadata().is_ok_and(|m| m.file_type().is_socket())}),
        );
    }
    ensure!(
        matches!(action, "start" | "audio" | "finish" | "cancel"),
        "Unknown dictation action"
    );
    let mut headers = String::new();
    if action != "start" {
        let session = super::field(msg, "session")?;
        ensure!(
            session.len() <= 80
                && session
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')),
            "Invalid dictation session"
        );
        headers.push_str(&format!("X-Recording: {session}\r\n"));
    }
    let mut pcm = Vec::new();
    if matches!(action, "audio" | "finish") {
        let seq = msg["seq"].as_u64().context("Missing packet sequence")?;
        headers.push_str(&format!("X-Sequence: {seq}\r\n"));
        let data = msg["pcm"].as_str().context("Missing audio")?;
        ensure!(
            data.len() <= 32000_usize.div_ceil(3) * 4,
            "Dictation packet too large"
        );
        pcm = STANDARD.decode(data)?;
        ensure!(
            pcm.len() <= 32000 && pcm.len() % 2 == 0,
            "Invalid 16 kHz PCM packet"
        );
    }
    let mut socket =
        UnixStream::connect(path).context("Connect to shared Fluid dictation socket")?;
    socket.set_read_timeout(Some(Duration::from_secs(18)))?;
    socket.set_write_timeout(Some(Duration::from_secs(5)))?;
    write!(
        socket,
        "POST /{action} HTTP/1.0\r\nContent-Length: {}\r\n{headers}\r\n",
        pcm.len()
    )?;
    socket.write_all(&pcm)?;
    let mut reply = String::new();
    socket.take(65537).read_to_string(&mut reply)?;
    ensure!(reply.len() <= 65536, "Fluid response too large");
    let (head, body) = reply
        .split_once("\r\n\r\n")
        .context("Invalid Fluid response")?;
    let result: Value = serde_json::from_str(body)?;
    ensure!(
        head.lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            == Some("200"),
        "Fluid: {}",
        result["error"].as_str().unwrap_or("request failed")
    );
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_the_paired_room_and_tv_can_forward_audio() {
        let spoof = json!({"op":"room_dictation", "action":"status", "device":"room"});
        assert!(exchange("pc", &spoof).is_err());
        assert!(exchange("phone", &spoof).is_err());
        assert!(exchange("tv", &spoof).is_ok());
    }
    #[test]
    fn rejects_invalid_packet_and_headers_before_connecting() {
        let invalid = json!({"action":"audio","session":"abc","seq":0,"pcm":"AA=="});
        assert!(exchange("room", &invalid)
            .unwrap_err()
            .to_string()
            .contains("PCM"));
        let invalid = json!({"action":"cancel","session":"abc\r\nOther: 1"});
        assert!(exchange("room", &invalid)
            .unwrap_err()
            .to_string()
            .contains("session"));
    }
}
