//! SM Manager owns the paired display, its saved preference and all power changes.
use crate::{auth, App, HttpError};
use anyhow::{ensure, Context, Result};
use axum::{
    extract::State,
    http::HeaderMap,
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse,
    },
};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env,
    io::ErrorKind,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
};

#[derive(Deserialize, Default)]
struct MonitorConfig {
    faceplate_edid_sha256: Option<String>,
    data_dir: Option<PathBuf>,
}

#[derive(Deserialize)]
struct Preference {
    fingerprint: String,
    night_mode: bool,
}

async fn read_optional<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match fs::read(path).await {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

async fn requested() -> Result<bool> {
    let home = PathBuf::from(env::var_os("HOME").context("Missing home directory")?);
    let config_file = env::var_os("STAPP_MONITOR_CONFIG")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            env::var_os("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".config"))
                .join("sm-manager/config.json")
        });
    let config = read_optional::<MonitorConfig>(&config_file)
        .await?
        .unwrap_or_default();
    let Some(edid) = config.faceplate_edid_sha256 else {
        return Ok(false);
    };
    if edid.len() != 64 || !edid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(false);
    }
    let directory = config
        .data_dir
        .map(|dir| match dir.strip_prefix("~") {
            Ok(rest) => home.join(rest),
            Err(_) => dir,
        })
        .unwrap_or_else(|| {
            env::var_os("XDG_DATA_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".local/share"))
                .join("sm-manager")
        });
    let saved = read_optional::<Preference>(&directory.join("faceplate-night-mode.json")).await?;
    Ok(saved.is_some_and(|p| p.night_mode && edid.eq_ignore_ascii_case(&p.fingerprint)))
}

pub async fn stream(
    State(app): State<App>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, HttpError> {
    auth(&app, &headers)?;
    let events = async_stream::stream! {
        let mut previous = None;
        loop {
            // Null lets the client retain its last state during a read failure.
            let night = requested().await.ok();
            if previous != Some(night) {
                previous = Some(night);
                yield Ok::<_, std::convert::Infallible>(Event::default().data(json!(night).to_string()));
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    };
    Ok(Sse::new(events).keep_alive(KeepAlive::default()))
}

pub async fn tool(app: &App, device: &str, request: &Value) -> Result<Value> {
    let args = &request["args"];
    let night = args["enabled"]
        .as_bool()
        .context("Expected enabled to be true or false")?;
    ensure!(
        args.as_object().is_some_and(|o| o.len() == 1),
        "Unexpected night mode arguments"
    );
    let _guard = app.night_control.lock().await;
    let job = request["job"].as_str();
    let key = format!("night/{}/{}", night, request["key"].as_str().unwrap_or(""));
    {
        let store = app.store.lock().unwrap();
        store.authorize_tool(device, request)?;
        if let Some(job) = job {
            let saved: Option<String> = store
                .db
                .query_row(
                    "SELECT result FROM operations WHERE job=? AND op_key=?",
                    params![job, key],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(saved) = saved {
                return Ok(serde_json::from_str(&saved)?);
            }
        }
    }
    let result = set(night).await?;
    if let Some(job) = job {
        app.store.lock().unwrap().db.execute(
            "INSERT INTO operations VALUES(?,?,?)",
            params![job, key, result.to_string()],
        )?;
    }
    Ok(result)
}

async fn set(night: bool) -> Result<Value> {
    let runtime = env::var_os("XDG_RUNTIME_DIR").context("Faceplate helper is unavailable")?;
    let request = async {
        let mut socket =
            UnixStream::connect(PathBuf::from(runtime).join("sm-manager/faceplate.sock"))
                .await
                .context("Faceplate helper is unavailable")?;
        socket
            .write_all(if night { b"on\n" } else { b"off\n" })
            .await?;
        let mut bytes = Vec::new();
        socket.take(8193).read_to_end(&mut bytes).await?;
        ensure!(bytes.len() <= 8192, "Invalid faceplate helper response");
        let receipt: Value = serde_json::from_slice(&bytes)?;
        if let Some(reason) = receipt["error"].as_str() {
            anyhow::bail!("{reason}");
        }
        ensure!(
            receipt["available"] == true
                && receipt["night_mode"].as_bool() == Some(night)
                && receipt["night_mode_requested"].as_bool() == Some(night),
            "Faceplate did not confirm night mode"
        );
        Ok(json!({"night_mode":night}))
    };
    tokio::time::timeout(Duration::from_secs(18), request)
        .await
        .context("Faceplate did not respond")?
}
