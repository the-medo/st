//! Axum HTTP handlers for `/api/devices/*`, proxied through ST's web gateway
//! for the SM Manager Devices page.
use crate::devices_store::{
    attach_document, create_device, delete_device, detach_document, get_device, list_devices,
    set_thumbnail, update_device, ListParams, MAX_THUMBNAIL_BYTES,
};
use crate::notes_store::NotesError;
use crate::{auth, App, HttpError};
use axum::extract::{Path as Param, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Map, Value};

fn map_err(e: NotesError) -> HttpError {
    match e {
        NotesError::NotFound(m) => (StatusCode::NOT_FOUND, m),
        NotesError::Conflict(m) => (StatusCode::CONFLICT, m),
        NotesError::BadRequest(m) => (StatusCode::BAD_REQUEST, m),
        NotesError::Internal(e) => (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
    }
}

pub fn router() -> Router<App> {
    Router::new()
        .route("/api/devices", get(list).post(create))
        .route("/api/devices/{id}", get(one).patch(update).delete(remove))
        .route("/api/devices/{id}/documents", axum::routing::post(attach))
        .route("/api/devices/{id}/documents/{paperless_id}", delete(detach))
        .route(
            "/api/devices/{id}/thumbnail",
            axum::routing::put(put_thumbnail)
                .delete(remove_thumbnail)
                .layer(axum::extract::DefaultBodyLimit::max(
                    MAX_THUMBNAIL_BYTES + 1024,
                )),
        )
}

async fn list(
    State(a): State<App>,
    h: HeaderMap,
    Query(params): Query<ListParams>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let store = a.store.lock().unwrap();
    Ok(Json(list_devices(&store.db, &params).map_err(map_err)?))
}

async fn one(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let store = a.store.lock().unwrap();
    Ok(Json(get_device(&store.db, id).map_err(map_err)?))
}

async fn create(
    State(a): State<App>,
    h: HeaderMap,
    Json(input): Json<Map<String, Value>>,
) -> Result<(StatusCode, Json<Value>), HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let created = create_device(&mut store.db, &input).map_err(map_err)?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn update(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
    Json(input): Json<Map<String, Value>>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    Ok(Json(
        update_device(&mut store.db, id, &input).map_err(map_err)?,
    ))
}

#[derive(Debug, Default, Deserialize)]
struct VersionQuery {
    version: Option<i64>,
}

async fn remove(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
    Query(q): Query<VersionQuery>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    Ok(Json(
        delete_device(&mut store.db, id, q.version).map_err(map_err)?,
    ))
}

async fn attach(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
    Json(input): Json<Map<String, Value>>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    Ok(Json(
        attach_document(&mut store.db, id, &input).map_err(map_err)?,
    ))
}

async fn detach(
    State(a): State<App>,
    h: HeaderMap,
    Param((id, paperless_id)): Param<(i64, i64)>,
    Query(q): Query<VersionQuery>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    Ok(Json(
        detach_document(&mut store.db, id, paperless_id, q.version).map_err(map_err)?,
    ))
}

/// The raw image is the request body; its type is detected from the bytes.
async fn put_thumbnail(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
    Query(q): Query<VersionQuery>,
    body: axum::body::Bytes,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let assets_dir = store.assets_dir.clone();
    Ok(Json(
        set_thumbnail(&mut store.db, &assets_dir, id, Some(&body), q.version).map_err(map_err)?,
    ))
}

async fn remove_thumbnail(
    State(a): State<App>,
    h: HeaderMap,
    Param(id): Param<i64>,
    Query(q): Query<VersionQuery>,
) -> Result<Json<Value>, HttpError> {
    auth(&a, &h)?;
    let mut store = a.store.lock().unwrap();
    let assets_dir = store.assets_dir.clone();
    Ok(Json(
        set_thumbnail(&mut store.db, &assets_dir, id, None, q.version).map_err(map_err)?,
    ))
}
