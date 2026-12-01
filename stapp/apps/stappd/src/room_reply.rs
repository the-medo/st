use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};

/// Resolve the exact invitation against current job state. A newer question on
/// the same job, a web answer, or a previous follow-up invalidates the old cue.
pub fn invitation(db: &Connection, device: &str, req: &Value) -> Result<Option<Value>> {
    anyhow::ensure!(device == "room", "Room reply requires the room device");
    let seq = req["reply_event"]
        .as_i64()
        .context("Missing invitation sequence")?;
    let id = st_core::field(req, "reply_to")?;
    // A user may start just before expiry and finish a full 120-second recording.
    let grace_seconds = if req["op"] == "room_reply_available" {
        0
    } else {
        150
    };
    let row = db.query_row(
        "SELECT e.body,e.payload FROM events e JOIN jobs j ON e.job=j.id
         WHERE e.seq=?1 AND j.id=?2 AND j.device=?3 AND j.room_voice=1
           AND ((e.kind='question' AND j.status='waiting') OR (e.kind='completed' AND j.status='completed' AND j.thread IS NOT NULL))
           AND e.seq=(SELECT max(seq) FROM events WHERE job=j.id AND kind IN ('question','completed','failed','interrupted','cancelled'))
           AND NOT EXISTS(SELECT 1 FROM jobs WHERE reply_event=e.seq)
           AND (e.kind='question' OR NOT EXISTS(SELECT 1 FROM jobs newer WHERE newer.thread=j.thread AND newer.rowid>j.rowid))
           AND json_extract(e.payload,'$.invite_until')+?4 >= unixepoch()",
        params![seq,id,device,grace_seconds], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))
    ).optional()?;
    let Some((text, payload)) = row else {
        return Ok(None);
    };
    let data: Value = serde_json::from_str(&payload)?;
    Ok(Some(
        json!({"mode":data["reply_mode"],"previous":data["speech_text"].as_str().unwrap_or(&text)}),
    ))
}

pub async fn decide(mut context: Value, text: &str) -> Result<Value> {
    anyhow::ensure!(text.len() <= 32000, "Reply too long");
    context["text"] = json!(text);
    let script = std::env::var_os("STAPP_ROOM_REPLY_SCRIPT")
        .map(PathBuf::from)
        .unwrap_or(std::env::current_exe()?.with_file_name("room_reply.py"));
    let exchange = async {
        let mut child =
            Command::new(std::env::var("STAPP_PYTHON").unwrap_or_else(|_| "python3".into()))
                .arg(script)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .kill_on_drop(true)
                .spawn()?;
        let mut input = child.stdin.take().context("Missing classifier input")?;
        input.write_all(&serde_json::to_vec(&context)?).await?;
        drop(input);
        let output = child.wait_with_output().await?;
        anyhow::ensure!(output.status.success(), "Reply classifier unavailable");
        let choice = std::str::from_utf8(&output.stdout)?.trim();
        anyhow::ensure!(
            matches!(choice, "continue" | "close" | "background"),
            "Invalid reply decision"
        );
        Ok(json!(choice))
    };
    tokio::time::timeout(Duration::from_secs(4), exchange)
        .await
        .context("Reply decision timed out")?
}
