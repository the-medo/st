mod adapter;
mod assistant;
mod devices;
mod devices_http;
mod devices_store;
mod droid;
mod droid_proposals;
mod enex;
mod lamp;
mod night_mode;
mod notes;
mod notes_http;
mod notes_store;
mod photos;
mod planner;
mod room_reply;
mod store;
use anyhow::{bail, Context, Result};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path as Param, Query, State},
    http::{header, HeaderMap, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use st_core::{data_dir, field, safe_name, socket_path, MAX_LINE};
use std::{
    collections::HashMap,
    env, fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use store::{EditResult, Store};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
};
use tower_http::services::ServeDir;
#[derive(Clone)]
pub(crate) struct App {
    pub(crate) store: Arc<Mutex<Store>>,
    pub(crate) data: PathBuf,
    owner: String,
    origin: String,
    panel_key: String,
    proposal_ready: Arc<tokio::sync::Notify>,
    night_control: Arc<tokio::sync::Mutex<()>>,
    gateway_token: String,
    claims: Arc<Mutex<HashMap<String, (Instant, String)>>>,
    attention: tokio::sync::watch::Sender<HashMap<String, u64>>,
    planner: Option<planner::Client>,
}
pub(crate) type HttpError = (StatusCode, String);
fn err(e: impl std::fmt::Display) -> HttpError {
    (StatusCode::BAD_REQUEST, e.to_string())
}
fn stable_key(value: &str) -> uuid::Uuid {
    uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, value.as_bytes())
}
fn is_panel(a: &App, h: &HeaderMap) -> bool {
    !a.panel_key.is_empty()
        && h.get("authorization")
            .and_then(|x| x.to_str().ok())
            .and_then(|x| x.strip_prefix("Bearer "))
            == Some(&a.panel_key)
}
fn is_gateway(a: &App, h: &HeaderMap) -> bool {
    let bearer = h
        .get("authorization")
        .and_then(|x| x.to_str().ok())
        .and_then(|x| x.strip_prefix("Bearer "));
    if !a.gateway_token.is_empty() && bearer == Some(&a.gateway_token) {
        return true;
    }
    !a.panel_key.is_empty() && bearer == Some(&a.panel_key)
}
pub(crate) fn auth(a: &App, h: &HeaderMap) -> Result<(), HttpError> {
    if is_panel(a, h)
        || is_gateway(a, h)
        || (!a.owner.is_empty()
            && h.get("tailscale-user-login").and_then(|x| x.to_str().ok()) == Some(&a.owner))
    {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            "Use the configured private Serve URL or panel credential".into(),
        ))
    }
}
async fn headers(State(a): State<App>, req: axum::extract::Request, next: Next) -> Response {
    let h = req.headers();
    let path = req.uri().path().to_string();
    let origin = h.get("origin").and_then(|x| x.to_str().ok());
    let host = h.get("host").and_then(|x| x.to_str().ok()).unwrap_or("");
    let loopback_host =
        host.split(':').next() == Some("127.0.0.1") || host.split(':').next() == Some("localhost");
    let trusted_notes_proxy = (path.starts_with("/api/notes") || path.starts_with("/api/devices"))
        && loopback_host
        && is_gateway(&a, h);
    let faceplate_shell = path == "/";
    let preview_page = faceplate_shell || path == "/droid-world/workshop/index.html";
    // Chromium forwards the shell navigation through its offline service worker
    // with destination "empty". The request still has mode "navigate".
    let preview_navigation = preview_page
        && req.method() == Method::GET
        && h.get("sec-fetch-mode").is_some_and(|v| v == "navigate")
        && h.get("sec-fetch-dest")
            .is_some_and(|v| v == "document" || (faceplate_shell && v == "empty"));
    if !trusted_notes_proxy
        && (!(host == a.origin.trim_start_matches("https://") || loopback_host)
            || origin.is_some_and(|o| o != a.origin)
            || (h.get("sec-fetch-site").is_some_and(|v| v == "cross-site") && !preview_navigation))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    // ServeDir percent-decodes paths and ignores current-directory components.
    let decoded = percent_encoding::percent_decode_str(&path).decode_utf8_lossy();
    let mut parts =
        Path::new(decoded.as_ref())
            .components()
            .filter_map(|component| match component {
                std::path::Component::Normal(value) => value.to_str(),
                _ => None,
            });
    let property = parts.next() == Some("droid-world");
    let resource = parts.next();
    let release = property && matches!(resource, Some("releases" | "replay-release"));
    let property_state = property && resource == Some("state.json") && parts.next().is_none();
    let embedded = path.starts_with("/api/asset/app/");
    let is_attachment = path.starts_with("/api/notes/attachments/");
    let mut resp = next.run(req).await;
    resp.headers_mut()
        .insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    resp.headers_mut()
        .insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    if property_state {
        resp.headers_mut()
            .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    }
    if release {
        if resource == Some("releases")
            && (resp.status().is_success() || resp.status() == StatusCode::NOT_MODIFIED)
        {
            resp.headers_mut().insert(
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable".parse().unwrap(),
            );
        }
        resp.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            droid::RELEASE_CSP.parse().unwrap(),
        );
    } else if !is_attachment {
        resp.headers_mut().insert(header::CONTENT_SECURITY_POLICY,(if embedded {"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; form-action 'none'; base-uri 'none'"} else {"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}).parse().unwrap());
    }
    resp
}
async fn snapshot(State(a): State<App>, h: HeaderMap) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    Ok(Json(display_snapshot(&a).await.map_err(err)?))
}
// The collector's clock and deduplication state stay outside the static web root.
// Never pass its internal event history or door readings through to the panel.
async fn household(State(a): State<App>, h: HeaderMap) -> Result<Response, HttpError> {
    auth(&a, &h)?;
    let reading = tokio::fs::read(a.data.join("household.json"))
        .await
        .ok()
        .filter(|data| data.len() <= 8192)
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
        .filter(|value| {
            value["sampledAt"]
                .as_u64()
                .is_some_and(|at| (epoch_ms() / 1000).abs_diff(at) <= 45)
        })
        .and_then(|mut value| {
            value.as_object_mut()?.retain(|key, _| {
                matches!(key.as_str(), "sampledAt" | "signals" | "trip" | "notices")
            });
            value["signals"].as_object_mut()?.retain(|key, _| {
                matches!(
                    key.as_str(),
                    "washer"
                        | "printer"
                        | "purifier"
                        | "agents"
                        | "lights"
                        | "game"
                        | "movie"
                        | "parcel"
                        | "rain"
                        | "openMeteo"
                )
            });
            Some(value)
        });
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(reading)).into_response())
}
async fn gallery_next(
    State(a): State<App>,
    h: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, HttpError> {
    auth(&a, &h)?;
    let previous = params
        .get("previous")
        .map(|id| uuid::Uuid::parse_str(id))
        .transpose()
        .map_err(err)?;
    gallery_response(
        "gallery_next",
        json!({"previous":previous.map(|id| id.to_string())}),
    )
    .await
}
async fn gallery_page(
    State(a): State<App>,
    h: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, HttpError> {
    auth(&a, &h)?;
    let cursor = params.get("cursor");
    if cursor.is_some_and(|s| s.is_empty() || s.len() > 1024) {
        return Err(err("Invalid gallery cursor"));
    }
    gallery_response("gallery_page", json!({"cursor":cursor})).await
}
async fn gallery_photo(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Response, HttpError> {
    auth(&a, &h)?;
    let id = uuid::Uuid::parse_str(&id).map_err(err)?;
    let cached = params.get("cached").is_some_and(|s| s == "1");
    gallery_response(
        "gallery_photo",
        json!({"id":id.to_string(), "cached":cached}),
    )
    .await
}
async fn gallery_response(name: &str, args: Value) -> Result<Response, HttpError> {
    let value = photos::request(&json!({"name":name, "args":args}))
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e.to_string()))?;
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(value)).into_response())
}
async fn replay_release(
    Param(revision): Param<String>,
) -> Result<axum::response::Html<String>, StatusCode> {
    if revision.len() != 24 || !revision.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(StatusCode::NOT_FOUND);
    }
    let path = droid::web_root()
        .join("droid-world/releases")
        .join(revision)
        .join("index.html");
    let mut html = tokio::fs::read_to_string(path)
        .await
        .map_err(|_| StatusCode::NOT_FOUND)?;
    let head = html
        .find("</head>")
        .ok_or(StatusCode::UNPROCESSABLE_ENTITY)?;
    html.insert_str(
        head,
        concat!(
            "<script>",
            include_str!("../../kiosk/scripts/replay-clock.js"),
            "</script>"
        ),
    );
    Ok(axum::response::Html(html))
}
fn epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn listen_state(a: &App, device: &str, listening: bool) {
    if !matches!(device, "room" | "pc") {
        return;
    }
    a.attention.send_if_modified(|leases| {
        if listening {
            leases.insert(device.to_owned(), epoch_ms() + 8_000);
            true
        } else {
            leases.remove(device).is_some()
        }
    });
}

async fn display_snapshot(a: &App) -> Result<Value> {
    let mut value = a.store.lock().unwrap().snapshot()?;
    if let Some(client) = &a.planner {
        let remote = client.display().await;
        let records = value["records"].as_array_mut().unwrap();
        records.clear();
        records.extend(
            remote["records"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|r| {
                    r["kind"] != "task"
                        || r["project_id"].is_null()
                        || remote["projects"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .any(|project| {
                                project["id"] == r["project_id"]
                                    && project["visible_on_screen"] != false
                            })
                })
                .cloned(),
        );
        value["task_projects"] = remote["projects"].clone();
        value["planner_status"] = remote["status"].clone();
    }
    value["listeningUntil"] = json!(a.attention.borrow().values().max().copied().unwrap_or(0));
    if let Some(until) = droid::delivery_focus_until(epoch_ms() as f64 / 1000.) {
        value["deliveryUntil"] = json!(until * 1000.);
    }
    Ok(value)
}
fn planner_error(error: anyhow::Error) -> HttpError {
    let status = error
        .downcast_ref::<planner::Failure>()
        .and_then(|e| StatusCode::from_u16(e.status).ok())
        .unwrap_or(StatusCode::SERVICE_UNAVAILABLE);
    (status, error.to_string())
}
async fn planner_read(State(a): State<App>, h: HeaderMap) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let client = a.planner.as_ref().ok_or((
        StatusCode::SERVICE_UNAVAILABLE,
        "Planner is not configured".into(),
    ))?;
    Ok(Json(
        client
            .request("list", json!({"fresh":true}), None)
            .await
            .map_err(planner_error)?,
    ))
}
async fn planner_write(
    State(a): State<App>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let client = a.planner.as_ref().ok_or((
        StatusCode::SERVICE_UNAVAILABLE,
        "Planner is not configured".into(),
    ))?;
    let action = field(&v, "action").map_err(err)?;
    if action == "parse_task" {
        return Ok(Json(
            client
                .request(action, v["args"].clone(), None)
                .await
                .map_err(planner_error)?,
        ));
    }
    if !matches!(action, "save" | "complete" | "delete") {
        return Err(err("Unknown planner action"));
    }
    let key = field(&v, "idempotency_key").map_err(err)?;
    Ok(Json(
        client
            .request(action, v["args"].clone(), Some(format!("http/{key}")))
            .await
            .map_err(planner_error)?,
    ))
}
async fn view(
    State(a): State<App>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    {
        let mut store = a.store.lock().unwrap();
        if v.as_object().is_none_or(|fields| fields.len() != 1) {
            return Err(err("Choose a view, theme or house settings per request"));
        }
        if let Some(house) = v.get("house") {
            store
                .call(
                    "room",
                    &json!({"op":"tools","name":"set_house","args":house}),
                )
                .map_err(err)?;
        } else if v.get("theme").is_some() {
            store
                .set_theme(field(&v, "theme").map_err(err)?)
                .map_err(err)?;
        } else {
            store
                .call("room", &json!({"op":"tools","name":"show_view","args":v}))
                .map_err(err)?;
        }
    }
    Ok(Json(display_snapshot(&a).await.map_err(err)?))
}
async fn edit_record(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<String>,
    Json(patch): Json<Value>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    if !patch.is_object() {
        return Err(err("Expected an edit object"));
    }
    if let Some(client) = &a.planner {
        if uuid::Uuid::parse_str(&id).is_ok() {
            let mut args = patch.clone();
            args["id"] = json!(id);
            let action = if patch["done"] == true {
                "complete"
            } else {
                "save"
            };
            if action == "complete" {
                if patch.as_object().is_none_or(|p| p.len() != 2) {
                    return Err(err("Expected completion and version"));
                }
                args.as_object_mut().unwrap().remove("done");
            }
            let operation = json!([id, patch]).to_string();
            // The expected version makes a retry of a checkbox completion unique
            // to that occurrence, even if the HTTP reply was lost.
            client
                .request(
                    action,
                    args,
                    Some(format!("panel/{}", stable_key(&operation))),
                )
                .await
                .map_err(planner_error)?;
            return Ok(Json(display_snapshot(&a).await.map_err(err)?));
        }
    }
    let id = id.parse::<i64>().map_err(err)?;
    let result = {
        let mut store = a.store.lock().unwrap();
        if a.planner.is_some() {
            let kind: Option<String> = store
                .db
                .query_row("SELECT kind FROM records WHERE id=?", [id], |r| r.get(0))
                .ok();
            if kind.as_deref().is_some_and(|k| k != "note") {
                return Err(err("Use the migrated planner record"));
            }
        }
        store.edit_record(id, &patch).map_err(err)?
    };
    match result {
        EditResult::Saved => Ok(Json(display_snapshot(&a).await.map_err(err)?)),
        EditResult::Missing => Err((StatusCode::NOT_FOUND, "Record no longer exists".into())),
        EditResult::Conflict => Err((StatusCode::CONFLICT, "Record has changed".into())),
    }
}
#[derive(serde::Deserialize, Default)]
struct EventOptions {
    #[serde(default)]
    selection_only: bool,
    #[serde(default)]
    attention: bool,
}

async fn updates(
    State(a): State<App>,
    Query(options): Query<EventOptions>,
    h: HeaderMap,
) -> Result<impl IntoResponse, HttpError> {
    use axum::response::sse::{Event, KeepAlive, Sse};
    auth(&a, &h)?;
    let stream = async_stream::stream! {
        let mut attention = a.attention.subscribe();
        let snapshot_after = |delay: bool| {
            let app = &a;
            let selection_only = options.selection_only;
            async move {
                if delay { tokio::time::sleep(Duration::from_secs(1)).await; }
                if selection_only {
                    app.store.lock().unwrap().view_selection()
                } else {
                    display_snapshot(app).await
                }
            }
        };
        let pending = snapshot_after(false);
        tokio::pin!(pending);
        let mut last = String::new();
        let direct_attention = options.attention && !options.selection_only;
        if direct_attention {
            let deadline = attention.borrow_and_update().values().max().copied().unwrap_or(0);
            yield Ok::<_, std::convert::Infallible>(Event::default().event("attention").data(deadline.to_string()));
        }
        loop {
            tokio::select! {
                snapshot = &mut pending => {
                    if let Ok(value) = snapshot {
                        let current = value.to_string();
                        if current != last {
                            yield Ok(Event::default().data(&current));
                            last = current;
                        }
                    }
                    pending.set(snapshot_after(true));
                }
                changed = attention.changed(), if direct_attention => {
                    if changed.is_err() { break; }
                    // A planner or calendar request can still be in flight when the mic opens.
                    let deadline = attention.borrow_and_update().values().max().copied().unwrap_or(0);
                    yield Ok(Event::default().event("attention").data(deadline.to_string()));
                }
            }
        }
    };
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}
async fn upload_frame(
    State(a): State<App>,
    h: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, HttpError> {
    if !is_panel(&a, &h) {
        return Err((StatusCode::UNAUTHORIZED, "Panel credential required".into()));
    }
    if !body.starts_with(b"\x89PNG\r\n\x1a\n") || body.len() < 33 {
        return Err(err("Expected PNG"));
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let record = json!({"display":"SCR-SM1","timestamp":stamp,"image":format!("data:image/png;base64,{}",STANDARD.encode(&body))});
    let tmp = a.data.join(format!(".frame-{}", uuid::Uuid::new_v4()));
    fs::write(&tmp, record.to_string()).map_err(err)?;
    fs::rename(tmp, a.data.join("frame.json")).map_err(err)?;
    Ok(StatusCode::NO_CONTENT)
}
async fn frame(State(a): State<App>, h: HeaderMap) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let path = a.data.join("frame.json");
    if !path.exists() {
        return Ok(Json(Value::Null));
    }
    Ok(Json(
        serde_json::from_slice(&fs::read(path).map_err(err)?).map_err(err)?,
    ))
}
async fn asset(
    State(a): State<App>,
    h: HeaderMap,
    Param((kind, name)): Param<(String, String)>,
) -> Result<Response, HttpError> {
    // A sandboxed custom app is a fixed, self-contained HTML file. Media IDs never resolve a client path.
    auth(&a, &h)?;
    safe_name(&name).map_err(err)?;
    let (folder, ext, mime) = match kind.as_str() {
        "photo" => ("photos", "jpg", "image/jpeg"),
        "app" => ("apps", "html", "text/html; charset=utf-8"),
        _ => return Err(err("Unknown asset type")),
    };
    if kind == "app" {
        let html = a
            .store
            .lock()
            .unwrap()
            .db
            .query_row("SELECT html FROM apps WHERE name=?", [name], |r| {
                r.get::<_, String>(0)
            })
            .map_err(|_| (StatusCode::NOT_FOUND, "App unavailable".into()))?;
        return Ok(([(header::CONTENT_TYPE, mime)], html).into_response());
    }
    let data = fs::read(a.data.join(folder).join(format!("{name}.{ext}")))
        .map_err(|_| (StatusCode::NOT_FOUND, "Asset unavailable".into()))?;
    Ok(([(header::CONTENT_TYPE, mime)], data).into_response())
}
async fn call(a: &App, device: &str, v: &Value) -> Result<Value> {
    if v["op"] == "lamp" {
        return lamp::request(device, v).await;
    }
    if v["op"] == "room_reply_intent" || v["op"] == "room_reply_available" {
        let context = room_reply::invitation(&a.store.lock().unwrap().db, device, v)?;
        if v["op"] == "room_reply_available" {
            return Ok(json!(context.is_some()));
        }
        return match context {
            Some(context) => room_reply::decide(context, field(v, "text")?).await,
            None => Ok(json!("expired")),
        };
    }
    if v["op"] == "tools" {
        let name = v["name"].as_str().unwrap_or("");
        anyhow::ensure!(v["args"].is_object(), "Expected tool arguments");
        if name == "set_night_mode" {
            return night_mode::tool(a, device, v).await;
        }
        if let Some(op) = name.strip_prefix("droid_") {
            return droid::tool(a, device, v, op).await;
        }
        if v["planner"] == true {
            anyhow::ensure!(
                a.planner.is_some(),
                "Planner unavailable: configure STAPP_PLANNER_SOCKET"
            );
        }
        if matches!(
            name,
            "list_notes"
                | "search_notes"
                | "get_note"
                | "save_note"
                | "delete_note"
                | "list_notebooks"
                | "create_notebook"
                | "rename_notebook"
                | "delete_notebook"
                | "list_tags"
                | "empty_trash"
                | "add_attachment"
                | "delete_attachment"
                | "import_enex"
        ) {
            return a.store.lock().unwrap().notes(device, v);
        }
        if devices::is_device_tool(name) {
            return a.store.lock().unwrap().devices(device, v);
        }
        if matches!(
            name,
            "photos_status" | "photos_albums" | "photos_recent" | "photos_search" | "photos_show"
        ) {
            a.store.lock().unwrap().authorize_tool(device, v)?;
            let result = photos::request(&json!({"name":name,"args":v["args"]})).await?;
            if name != "photos_show" {
                return Ok(result);
            }
            // Recheck the request lease after the network operation, before changing the panel.
            a.store.lock().unwrap().authorize_tool(device, v)?;
            let id = uuid::Uuid::parse_str(field(&result, "id")?)?;
            let view = format!("immich-{id}");
            let bytes = STANDARD.decode(field(&result, "data")?)?;
            anyhow::ensure!(
                bytes.len() <= 5_000_000 && bytes.starts_with(&[255, 216, 255]),
                "Invalid photo preview"
            );
            let folder = a.data.join("photos");
            fs::create_dir_all(&folder)?;
            let temp = folder.join(format!("{}.tmp", uuid::Uuid::new_v4()));
            fs::write(&temp, bytes)?;
            fs::rename(temp, folder.join(format!("{view}.jpg")))?;
            let mut save = v.clone();
            save["name"] = json!("save_view");
            save["key"] = json!(format!("{}/save", v["key"].as_str().unwrap_or("owner")));
            save["args"] = json!({"name":view,"spec":{"kind":"photo","asset":view}});
            a.store.lock().unwrap().call(device, &save)?;
            let mut show = v.clone();
            show["name"] = json!("show_view");
            show["key"] = json!(format!("{}/show", v["key"].as_str().unwrap_or("owner")));
            show["args"] = json!({"name":view});
            return a.store.lock().unwrap().call(device, &show);
        }
        if name == "save_record" && v["args"]["kind"] == "note" {
            let mut forwarded = v.clone();
            forwarded["name"] = json!("save_note");
            if let Some(obj) = forwarded["args"].as_object_mut() {
                obj.remove("kind");
            }
            return a.store.lock().unwrap().notes(device, &forwarded);
        }
        if let Some(client) = &a.planner {
            let remote = matches!(
                name,
                "list_task_projects"
                    | "save_task_project"
                    | "complete_task"
                    | "delete_record"
                    | "get_record"
            ) || name == "list_records"
                || (name == "save_record" && v["args"]["kind"] != "note");
            if remote {
                a.store.lock().unwrap().authorize_tool(device, v)?;
                if name == "list_records" || name == "list_task_projects" {
                    let remote = client.request("list", json!({"fresh":true}), None).await?;
                    if name == "list_task_projects" {
                        return Ok(remote["projects"].clone());
                    }
                    return Ok(remote["records"].clone());
                }
                let mut args = v["args"].clone();
                let action = match name {
                    "get_record" => "get",
                    "complete_task" => "complete",
                    "delete_record" => "delete",
                    "save_task_project" => {
                        args["kind"] = json!("project");
                        "save"
                    }
                    _ => "save",
                };
                let key = if action == "get" {
                    None
                } else if let Some(job) = v["job"].as_str() {
                    Some(format!("mcp/{job}/{}", field(v, "key")?))
                } else {
                    Some(format!(
                        "owner/{}",
                        v["key"]
                            .as_str()
                            .unwrap_or(&uuid::Uuid::new_v4().to_string())
                    ))
                };
                return client.request(action, args, key).await;
            }
        }
    }
    if v["op"] == "release_wake" {
        let key = format!("{device}/{}", field(v, "id")?);
        let mut claims = a.claims.lock().unwrap();
        if claims.values().any(|(_, id)| id == &key) {
            claims.retain(|_, (_, id)| id != &key);
            listen_state(a, device, false);
        }
        return Ok(json!(true));
    }
    if v["op"] == "wake" {
        let token = field(v, "id")?;
        uuid::Uuid::parse_str(token)?;
        let overlapping = env::var("STAPP_OVERLAP").as_deref() == Ok("1");
        let now = Instant::now();
        let group = if overlapping { "shared" } else { device };
        if overlapping && device == "room" {
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        let mut map = a.claims.lock().unwrap();
        map.retain(|_, (when, _)| now.saturating_duration_since(*when) < Duration::from_secs(300));
        let winner = &map
            .entry(group.to_string())
            .or_insert((now, format!("{device}/{token}")))
            .1;
        let accepted = winner == &format!("{device}/{token}");
        if accepted {
            listen_state(a, device, true);
        }
        return Ok(json!({"accepted":accepted}));
    }
    if v["op"] == "ask" && v.get("wake").is_some() {
        let key = format!("{device}/{}", field(v, "wake")?);
        anyhow::ensure!(v["wake"] == v["id"], "Wake and request IDs must match");
        let mut claims = a.claims.lock().unwrap();
        let mut store = a.store.lock().unwrap();
        let existing=store.db.query_row("SELECT EXISTS(SELECT 1 FROM jobs WHERE id=?1 AND device=?2 UNION ALL SELECT 1 FROM voice_answers WHERE id=?1 AND device=?2)",rusqlite::params![field(v,"id")?,device],|r|r.get::<_,bool>(0))?;
        anyhow::ensure!(
            existing
                || claims
                    .values()
                    .any(|(t, id)| id == &key && t.elapsed() < Duration::from_secs(300)),
            "Wake claim expired"
        );
        let reply = store.call(device, v)?;
        claims.retain(|_, (_, id)| id != &key);
        listen_state(a, device, false);
        return Ok(reply);
    }
    if v["op"] == "import_photo" {
        let name = field(v, "name")?;
        safe_name(name)?;
        store::editable_view(&a.store.lock().unwrap().db, name)?;
        let bytes = STANDARD.decode(field(v, "data")?)?;
        anyhow::ensure!(bytes.starts_with(&[255, 216, 255]), "Expected a JPEG file");
        let dir = a.data.join("photos");
        fs::create_dir_all(&dir)?;
        let temp = dir.join(uuid::Uuid::new_v4().to_string());
        fs::write(&temp, bytes)?;
        fs::rename(temp, dir.join(format!("{name}.jpg")))?;
        return a.store.lock().unwrap().call(device,&json!({"op":"tools","name":"save_view","args":{"name":name,"spec":{"kind":"photo","asset":name}}}));
    }
    let result = a.store.lock().unwrap().call(device, v)?;
    if v["op"] == "voice_sync" {
        listen_state(
            a,
            device,
            v["report"]["state"] == "listening" && v["report"]["muted"] != true,
        );
    }
    Ok(result)
}
async fn connection(a: App, s: UnixStream) -> Result<()> {
    let (read, mut write) = s.into_split();
    let mut read = BufReader::new(read);
    loop {
        let mut line = String::new();
        let n = (&mut read)
            .take((MAX_LINE + 1) as u64)
            .read_line(&mut line)
            .await?;
        if n == 0 {
            return Ok(());
        }
        if n > MAX_LINE {
            bail!("Line too large")
        }
        let result = async {
            let v: Value = serde_json::from_str(&line)?;
            let device = field(&v, "device")?;
            anyhow::ensure!(
                matches!(device, "pc" | "room" | "tv" | "phone" | "owner"),
                "Unknown device"
            );
            call(&a, device, &v).await
        }
        .await;
        let msg = match result {
            Ok(v) => json!({"result":v}),
            Err(e) => json!({"error":format!("{e:#}")}),
        };
        write.write_all(msg.to_string().as_bytes()).await?;
        write.write_all(b"\n").await?;
    }
}
#[tokio::main]
async fn main() -> Result<()> {
    let data = data_dir();
    fs::create_dir_all(&data)?;
    fs::set_permissions(&data, fs::Permissions::from_mode(0o700))?;
    let socket = socket_path();
    if socket.exists() {
        if UnixStream::connect(&socket).await.is_ok() {
            bail!("STapp already running")
        }
        fs::remove_file(&socket)?
    }
    let sock = UnixListener::bind(&socket)?;
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600))?;
    let store = Store::open(
        &data,
        env::var_os("STAPP_PROJECTS_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|| data.join("projects")),
    )?;
    let app = App {
        store: Arc::new(Mutex::new(store)),
        panel_key: env::var("STAPP_PANEL_KEY").unwrap_or_default(),
        gateway_token: env::var("STAPP_GATEWAY_TOKEN").unwrap_or_default(),
        owner: env::var("STAPP_OWNER").unwrap_or_default(),
        origin: env::var("STAPP_ORIGIN").unwrap_or_default(),
        data,
        claims: Default::default(),
        attention: tokio::sync::watch::channel(HashMap::new()).0,
        proposal_ready: Default::default(),
        night_control: Default::default(),
        planner: planner::Client::from_env(),
    };
    tokio::spawn(droid_proposals::deliver(app.clone()));
    let ipc = app.clone();
    tokio::spawn(async move {
        while let Ok((s, _)) = sock.accept().await {
            let a = ipc.clone();
            tokio::spawn(connection(a, s));
        }
    });
    let web = droid::web_root();
    anyhow::ensure!(
        Path::new(&web).join("index.html").is_file(),
        "Build the kiosk first"
    );
    let display_routes = Router::new()
        .route(
            "/api/health",
            get(|| async { Json(json!({"status":"ok"})) }),
        )
        .route("/api/display", get(snapshot).post(view))
        .route("/api/household", get(household))
        .route("/api/records/{id}", post(edit_record))
        .route("/api/planner", get(planner_read).post(planner_write))
        .route("/api/events", get(updates))
        .route("/api/faceplate-power", get(night_mode::stream))
        .route("/api/frame", get(frame).post(upload_frame))
        .route("/api/asset/gallery/next", get(gallery_next))
        .route("/api/asset/gallery/photos", get(gallery_page))
        .route("/api/asset/gallery/photo/{id}", get(gallery_photo))
        .route("/api/asset/{kind}/{name}", get(asset))
        .route(
            "/droid-world/replay-release/{revision}/index.html",
            get(replay_release),
        )
        .fallback_service(ServeDir::new(web))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024));
    let routes = Router::new()
        .merge(notes_http::router())
        .merge(devices_http::router())
        .merge(display_routes)
        .layer(middleware::from_fn_with_state(app.clone(), headers))
        .with_state(app);
    let port = env::var("STAPP_PORT")
        .unwrap_or_else(|_| "18641".into())
        .parse::<u16>()?;
    axum::serve(
        tokio::net::TcpListener::bind(("127.0.0.1", port))
            .await
            .context("Bind loopback display listener")?,
        routes,
    )
    .await?;
    Ok(())
}
