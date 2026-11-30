//! Axum HTTP handlers for `/api/notes/*`, proxied through ST's web-gateway
//! (or accessed directly by the owner over private Tailscale Serve).
use crate::enex::import_enex_file;
use crate::notes_store::{
    add_attachment, create_note, create_notebook, delete_attachment, delete_note, delete_notebook,
    empty_trash, get_attachment, get_note, list_notes, sidebar, update_note, update_notebook,
    CreateNoteInput, ListParams, NotesError, UpdateNoteInput, MAX_ATTACHMENT_BYTES,
};
use crate::{auth, App, HttpError};
use axum::extract::{DefaultBodyLimit, Multipart, Path as Param, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::Response;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use uuid::Uuid;

fn map_err(e: NotesError) -> HttpError {
    match e {
        NotesError::NotFound(m) => (StatusCode::NOT_FOUND, m),
        NotesError::Conflict(m) => (StatusCode::CONFLICT, m),
        NotesError::BadRequest(m) => (StatusCode::BAD_REQUEST, m),
        NotesError::Internal(e) => (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
    }
}

pub fn router() -> Router<App> {
    let attachment_upload = Router::new()
        .route("/api/notes/{id}/attachments", post(upload_attachment))
        .layer(DefaultBodyLimit::max(MAX_ATTACHMENT_BYTES + 1024 * 1024));

    let enex_upload = Router::new()
        .route("/api/notes/import/enex", post(import_enex))
        .layer(DefaultBodyLimit::max(512 * 1024 * 1024));

    let json_routes = Router::new()
        .route("/api/notes/sidebar", get(get_sidebar))
        .route("/api/notes", get(get_notes).post(post_note))
        .route(
            "/api/notes/{id}",
            get(get_one).patch(patch_note).delete(remove_note),
        )
        .route("/api/notes/trash/empty", post(post_empty_trash))
        .route("/api/notes/notebooks", post(post_notebook))
        .route(
            "/api/notes/notebooks/{id}",
            patch(patch_notebook).delete(remove_notebook),
        )
        .route(
            "/api/notes/attachments/{att_id}",
            get(serve_attachment).delete(remove_attachment),
        )
        .layer(DefaultBodyLimit::max(16 * 1024 * 1024));

    Router::new()
        .merge(json_routes)
        .merge(attachment_upload)
        .merge(enex_upload)
}

async fn get_sidebar(State(a): State<App>, h: HeaderMap) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let store = a.store.lock().unwrap();
    Ok(Json(sidebar(&store.db).map_err(map_err)?))
}

async fn get_notes(
    State(a): State<App>,
    h: HeaderMap,
    Query(params): Query<ListParams>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let store = a.store.lock().unwrap();
    Ok(Json(list_notes(&store.db, &params).map_err(map_err)?))
}

async fn get_one(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let store = a.store.lock().unwrap();
    Ok(Json(get_note(&store.db, id).map_err(map_err)?))
}

async fn post_note(
    State(a): State<App>,
    h: HeaderMap,
    Json(input): Json<CreateNoteInput>,
) -> Result<(StatusCode, Json<Value>), HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let created = create_note(&mut store.db, input).map_err(map_err)?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn patch_note(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
    Json(input): Json<UpdateNoteInput>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let updated = update_note(&mut store.db, id, input).map_err(map_err)?;
    Ok(Json(updated))
}

#[derive(Debug, Default, Deserialize)]
struct DeleteNoteQuery {
    permanent: Option<bool>,
    version: Option<i64>,
}

async fn remove_note(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
    Query(q): Query<DeleteNoteQuery>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let assets_dir = store.assets_dir.clone();
    let res = delete_note(
        &mut store.db,
        &assets_dir,
        id,
        q.version,
        q.permanent.unwrap_or(false),
    )
    .map_err(map_err)?;
    Ok(Json(res))
}

async fn post_empty_trash(State(a): State<App>, h: HeaderMap) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let assets_dir = store.assets_dir.clone();
    Ok(Json(empty_trash(&mut store.db, &assets_dir).map_err(map_err)?))
}

#[derive(Debug, Deserialize)]
struct NotebookCreate {
    name: String,
    stack: Option<String>,
}

async fn post_notebook(
    State(a): State<App>,
    h: HeaderMap,
    Json(input): Json<NotebookCreate>,
) -> Result<(StatusCode, Json<Value>), HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let created =
        create_notebook(&mut store.db, &input.name, input.stack.as_deref()).map_err(map_err)?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[derive(Debug, Deserialize)]
struct NotebookUpdate {
    name: Option<String>,
    stack: Option<Option<String>>,
}

async fn patch_notebook(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
    Json(input): Json<NotebookUpdate>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let stack_ref = input
        .stack
        .as_ref()
        .map(|opt| opt.as_deref());
    let updated =
        update_notebook(&mut store.db, id, input.name.as_deref(), stack_ref).map_err(map_err)?;
    Ok(Json(updated))
}

#[derive(Debug, Default, Deserialize)]
struct DeleteNotebookQuery {
    move_to: Option<i64>,
}

async fn remove_notebook(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
    Query(q): Query<DeleteNotebookQuery>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    Ok(Json(
        delete_notebook(&mut store.db, id, q.move_to).map_err(map_err)?,
    ))
}

async fn upload_attachment(
    State(a): State<App>,
    h: HeaderMap,
    Param(note_id): Param<i64>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<Value>), HttpError> {
    auth(&a, &h)?;
    let mut filename = String::from("attachment");
    let mut mime = String::from("application/octet-stream");
    let mut data: Option<Vec<u8>> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("Invalid multipart: {e}")))?
    {
        let field_name = field.name().unwrap_or("").to_string();
        if field_name == "file" || data.is_none() {
            if let Some(name) = field.file_name() {
                if !name.trim().is_empty() {
                    filename = name.to_string();
                }
            }
            if let Some(ct) = field.content_type() {
                if !ct.trim().is_empty() {
                    mime = ct.to_string();
                }
            }
            let bytes = field
                .bytes()
                .await
                .map_err(|e| (StatusCode::BAD_REQUEST, format!("Upload read failed: {e}")))?;
            data = Some(bytes.to_vec());
            if field_name == "file" {
                break;
            }
        }
    }

    let Some(bytes) = data else {
        return Err((StatusCode::BAD_REQUEST, "Missing file field".into()));
    };
    let mut store = a.store.lock().unwrap();
    let assets_dir = store.assets_dir.clone();
    let meta = add_attachment(
        &mut store.db,
        &assets_dir,
        note_id,
        &filename,
        &mime,
        &bytes,
        None,
        None,
    )
    .map_err(map_err)?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::to_value(meta).unwrap_or_else(|_| json!({}))),
    ))
}

async fn serve_attachment(
    State(a): State<App>,
    h: HeaderMap,
    Param(att_id): Param<String>,
) -> Result<Response, HttpError> {
    auth(&a, &h)?;
    let (meta, path) = {
        let store = a.store.lock().unwrap();
        get_attachment(&store.db, &store.assets_dir, &att_id).map_err(map_err)?
    };
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|_| (StatusCode::NOT_FOUND, "Attachment file unavailable".into()))?;

    let encoded_name = utf8_percent_encode(&meta.filename, NON_ALPHANUMERIC).to_string();
    let safe_ascii: String = meta
        .filename
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let inline_safe = matches!(
        meta.mime.as_str(),
        "image/png"
            | "image/jpeg"
            | "image/jpg"
            | "image/gif"
            | "image/webp"
            | "application/pdf"
            | "text/plain"
    );
    let disp_kind = if inline_safe { "inline" } else { "attachment" };
    let disposition =
        format!("{disp_kind}; filename=\"{safe_ascii}\"; filename*=UTF-8''{encoded_name}");

    let mut resp = Response::new(axum::body::Body::from(bytes));
    let headers = resp.headers_mut();
    if let Ok(ct) = meta.mime.parse() {
        headers.insert(header::CONTENT_TYPE, ct);
    }
    if let Ok(cd) = disposition.parse() {
        headers.insert(header::CONTENT_DISPOSITION, cd);
    }
    headers.insert(
        header::CACHE_CONTROL,
        "private, max-age=31536000, immutable".parse().unwrap(),
    );
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    // Sandbox non-PDF attachments (especially SVG) so scripts cannot execute on direct open.
    if meta.mime != "application/pdf" {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"
                .parse()
                .unwrap(),
        );
    }
    Ok(resp)
}

async fn remove_attachment(
    State(a): State<App>,
    h: HeaderMap,
    Param(att_id): Param<String>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let assets_dir = store.assets_dir.clone();
    Ok(Json(
        delete_attachment(&mut store.db, &assets_dir, &att_id).map_err(map_err)?,
    ))
}

async fn import_enex(
    State(a): State<App>,
    h: HeaderMap,
    mut multipart: Multipart,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let temp_dir = a.data.join("tmp-enex");
    fs::create_dir_all(&temp_dir)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut notebook_override: Option<String> = None;
    let mut saved_files: Vec<(std::path::PathBuf, String)> = Vec::new();

    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("Invalid multipart: {e}")))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "notebook" {
            if let Ok(text) = field.text().await {
                let trimmed = text.trim().to_string();
                if !trimmed.is_empty() {
                    notebook_override = Some(trimmed);
                }
            }
            continue;
        }
        let orig_name = field
            .file_name()
            .unwrap_or("import.enex")
            .to_string();
        let tmp_path = temp_dir.join(format!("{}.enex", Uuid::new_v4()));
        let mut out = fs::File::create(&tmp_path)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        while let Some(chunk) = field
            .chunk()
            .await
            .map_err(|e| (StatusCode::BAD_REQUEST, format!("Upload chunk failed: {e}")))?
        {
            out.write_all(&chunk)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        }
        saved_files.push((tmp_path, orig_name));
    }

    if saved_files.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "No .enex files uploaded".into()));
    }

    let a_clone = a.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<Value, NotesError> {
        let mut combined = crate::enex::ImportSummary::default();
        for (tmp_path, orig_name) in &saved_files {
            let nb = notebook_override.clone().unwrap_or_else(|| {
                orig_name
                    .strip_suffix(".enex")
                    .or_else(|| orig_name.strip_suffix(".ENEX"))
                    .unwrap_or(orig_name)
                    .trim()
                    .to_string()
            });
            let part = {
                let mut store = a_clone.store.lock().unwrap();
                let assets_dir = store.assets_dir.clone();
                import_enex_file(&mut store.db, &assets_dir, tmp_path, Some(&nb))
            };
            let _ = fs::remove_file(tmp_path);
            let part = part?;
            combined.files_processed += part.files_processed;
            for n in part.notebooks_touched {
                if !combined.notebooks_touched.contains(&n) {
                    combined.notebooks_touched.push(n);
                }
            }
            combined.notes_imported += part.notes_imported;
            combined.notes_skipped += part.notes_skipped;
            combined.attachments_imported += part.attachments_imported;
            combined.bytes_written += part.bytes_written;
            combined.errors.extend(part.errors);
        }
        Ok(serde_json::to_value(combined).unwrap_or_else(|_| json!({})))
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(map_err)?;

    Ok(Json(result))
}
