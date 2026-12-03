use crate::App;
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use st_core::field;
use std::{io::Read, path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};
use uuid::Uuid;

pub const RELEASE_CSP: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

pub fn web_root() -> PathBuf {
    std::env::var_os("STAPP_WEB")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("apps/kiosk/dist"))
}

pub fn delivery_focus_until(now: f64) -> Option<f64> {
    let file = std::fs::File::open(web_root().join("droid-world/state.json")).ok()?;
    let state: Value = serde_json::from_reader(file.take(131072)).ok()?;
    state["deliveries"].as_array()?.iter().find_map(|order| {
        let start = order["startedAt"].as_f64()?;
        let until = order["unloadedAt"].as_f64()? + 10.;
        (start <= now && now < until).then_some(until)
    })
}

pub fn published_room(id: &str) -> bool {
    if st_core::safe_name(id).is_err() {
        return false;
    }
    let Ok(file) = std::fs::File::open(web_root().join("droid-world/state.json")) else {
        return false;
    };
    let mut bytes = Vec::new();
    if file.take(131073).read_to_end(&mut bytes).is_err() || bytes.len() > 131072 {
        return false;
    }
    let Ok(state) = serde_json::from_slice::<Value>(&bytes) else {
        return false;
    };
    state["rooms"]
        .as_array()
        .is_some_and(|rooms| rooms.iter().any(|room| room.as_str() == Some(id)))
}

pub async fn tool(app: &App, device: &str, request: &Value, op: &str) -> Result<Value> {
    let args = request["args"]
        .as_object()
        .context("Expected droid arguments")?;
    let allowed: &[&str] = match op {
        "order" => &["item", "id"],
        "catalogue" => &[],
        "objects" => &["object"],
        "set_object" => &["object", "state", "placement", "expectedVersion"],
        "query" => &["prompt", "id", "reply_language"],
        "steer" => &["prompt", "id"],
        "status" | "replay" | "preview" | "publish" => &["id"],
        "undo" => &[],
        _ => bail!("Unknown droid operation"),
    };
    ensure!(
        args.keys().all(|k| allowed.contains(&k.as_str())),
        "Unknown droid argument"
    );
    let job = request
        .get("job")
        .map(|_| field(request, "job"))
        .transpose()?;
    if matches!(op, "preview" | "publish" | "undo") {
        ensure!(
            device == "owner" && job.is_none(),
            "This operation requires the owner CLI"
        );
    }
    let original_request: Option<String> = {
        let store = app.store.lock().unwrap();
        store.authorize_tool(device, request)?;
        if let Some(job) = job.filter(|_| matches!(op, "query" | "steer")) {
            Some(
                store
                    .db
                    .query_row("SELECT prompt FROM jobs WHERE id=?1", [job], |row| {
                        row.get(0)
                    })?,
            )
        } else {
            None
        }
    };
    if op == "catalogue" {
        return helper(&json!({"op":"catalogue"})).await;
    }
    if op == "order" {
        let item = field(&request["args"], "item")?;
        ensure!(
            !item.is_empty() && item.len() <= 120,
            "Invalid virtual item"
        );
        ensure!(
            job.is_none() || args.get("id").is_none(),
            "Voice orders use the request ID"
        );
        let id =
            Uuid::parse_str(job.unwrap_or(args.get("id").and_then(Value::as_str).unwrap_or("")))?;
        return helper(&json!({"op":"order", "item":item, "id":id.to_string()})).await;
    }
    if matches!(op, "objects" | "set_object") {
        return object_tool(device, request, op, job).await;
    }
    let mut message = json!({"op":op,"device":device});
    let id = args
        .get("id")
        .map(|v| {
            Uuid::parse_str(v.as_str().context("Expected a droid job ID")?)
                .context("Invalid droid job ID")
        })
        .transpose()?;
    if let Some(id) = id {
        message["id"] = json!(id.to_string());
    }
    if matches!(op, "query" | "steer") {
        let prompt = match &original_request {
            Some(transcript) => transcript.as_str(),
            None => field(&request["args"], "prompt")?,
        };
        ensure!(prompt.chars().count() <= 16000, "Droid request too long");
        message["prompt"] = json!(prompt);
    }
    if op == "query" {
        let build_id = if let Some(job) = job {
            ensure!(id.is_none(), "The voice request supplies the droid job ID");
            Uuid::parse_str(job)?
        } else {
            id.unwrap_or_else(Uuid::new_v4)
        };
        message["id"] = json!(build_id.to_string());
        if job.is_some() {
            message["request_key"] = json!(format!("voice/{device}/{build_id}"));
            app.store.lock().unwrap().db.execute(
                "INSERT OR IGNORE INTO droid_proposals(job) VALUES(?1)",
                [build_id.to_string()],
            )?;
            app.proposal_ready.notify_one();
        }
    }
    if op == "steer" {
        let key = if let Some(job) = job {
            format!("voice/steer/{device}/{job}")
        } else {
            let submission = request
                .get("key")
                .map(|_| {
                    Uuid::parse_str(field(request, "key")?)
                        .context("Invalid steering submission ID")
                })
                .transpose()?
                .unwrap_or_else(Uuid::new_v4);
            format!("{device}/steer/{submission}")
        };
        message["request_key"] = json!(key);
    }
    let result = helper(&message).await?;
    ensure!(result.is_object(), "Invalid droid response");
    if op == "query" {
        ensure!(result["id"] == message["id"], "Unexpected droid job ID");
        field(&result, "status")?;
    } else if matches!(op, "status" | "steer") {
        field(&result, "status")?;
    } else {
        field(&result, "revision")?;
        field(&result, "url")?;
    }
    if op == "replay" {
        Uuid::parse_str(field(&result, "id")?)?;
    }
    if job.is_some() && op == "query" {
        let language = args
            .get("reply_language")
            .and_then(Value::as_str)
            .unwrap_or("en");
        let receipt = match language.split(['-', '_']).next() {
            Some("en") => Some("I’ve received the request for my house."),
            Some("cs") => Some("Mám tvůj požadavek na úpravu domečku."),
            _ => None,
        };
        return Ok(
            json!({"event":"enrolled", "id":result["id"], "status":result["status"], "model":result["model"], "receipt":receipt}),
        );
    }
    Ok(result)
}

async fn object_tool(device: &str, request: &Value, op: &str, job: Option<&str>) -> Result<Value> {
    let args = &request["args"];
    let mut message = json!({"device":device, "op":op});
    for key in ["object", "state", "placement"] {
        if args.get(key).is_some() {
            let id = field(args, key)?;
            st_core::safe_name(id)?;
            message[key] = json!(id);
        }
    }
    if op == "set_object" {
        field(args, "object")?;
        ensure!(
            args.get("state").is_some() || args.get("placement").is_some(),
            "Choose a virtual object state or placement"
        );
        if let Some(version) = args.get("expectedVersion") {
            message["expectedVersion"] = json!(version
                .as_u64()
                .context("Expected an unsigned object version")?);
        }
        let key = if let Some(job) = job {
            // A native tool-call ID can change on retry. Identify each requested
            // object edit by its contents within the authoritative device and job.
            let action = json!([args["object"], args["state"], args["placement"]]);
            format!(
                "voice/{device}/{job}/object/{}",
                crate::stable_key(&action.to_string())
            )
        } else {
            let id = request
                .get("key")
                .map(|_| {
                    Uuid::parse_str(field(request, "key")?).context("Invalid object submission ID")
                })
                .transpose()?
                .unwrap_or_else(Uuid::new_v4);
            format!("{device}/object/{id}")
        };
        message["request_key"] = json!(key);
    }
    let result = helper(&message).await?;
    if let Some(id) = args.get("object") {
        let object = &result["object"];
        ensure!(
            object["id"] == *id && object["version"].is_u64(),
            "Invalid virtual object response"
        );
        for key in ["state", "placement"] {
            if let Some(expected) = args.get(key) {
                ensure!(object[key] == *expected, "Unconfirmed virtual object {key}");
            }
        }
    } else {
        ensure!(
            result["objects"].is_array(),
            "Missing virtual object inventory"
        );
    }
    Ok(result)
}

pub(super) async fn helper(message: &Value) -> Result<Value> {
    // A status response can contain the original request and 32 Unicode steering messages.
    const MAX_REPLY: usize = 512 * 1024;
    let path = std::env::var_os("STAPP_DROID_HELPER")
        .map(PathBuf::from)
        .unwrap_or(std::env::current_exe()?.with_file_name("droid_property.py"));
    let exchange = async {
        let mut child =
            Command::new(std::env::var_os("STAPP_PYTHON").unwrap_or_else(|| "python3".into()))
                .arg(path)
                .arg("rpc")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .spawn()
                .context("Start droid property helper")?;
        let mut input = child.stdin.take().context("Missing droid helper input")?;
        input.write_all(&serde_json::to_vec(message)?).await?;
        drop(input);
        let mut data = Vec::new();
        child
            .stdout
            .take()
            .context("Missing droid helper output")?
            .take(MAX_REPLY as u64 + 1)
            .read_to_end(&mut data)
            .await?;
        ensure!(data.len() <= MAX_REPLY, "Droid helper response too large");
        let status = child.wait().await?;
        let reply: Value =
            serde_json::from_slice(&data).context("Invalid droid helper response")?;
        if !status.success() {
            bail!(
                "{}",
                reply["error"]
                    .as_str()
                    .unwrap_or("Droid property helper failed")
            );
        }
        Ok(reply)
    };
    let timeout = if matches!(message["op"].as_str(), Some("preview" | "publish")) {
        390
    } else {
        18
    };
    tokio::time::timeout(Duration::from_secs(timeout), exchange)
        .await
        .context("Droid property helper timed out")?
}
