//! Owned devices: structured facts in `devices`, Paperless document links in
//! `device_documents`, and one S.T. note per device in the Devices notebook.
//!
//! The note's leading "Device details" block (up to its first `<hr>`) is
//! rendered from the database on every change. Everything after that line
//! belongs to people and agents: setup notes, fixes and answered questions.
use crate::notes_store::{
    add_attachment, delete_attachment, ensure_notebook, escape_html, html_to_text, note_tags_for,
    now_unix, sanitize_html, set_note_tags, sync_note_fts, text_to_html, NotesError, NotesResult,
    MAX_CONTENT_BYTES,
};
use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub const NOTEBOOK: &str = "Devices";
pub const TAG: &str = "devices";
pub const STATUSES: &[&str] = &[
    "planned", "ordered", "owned", "rented", "returned", "sold", "retired",
];
pub const DOCUMENT_KINDS: &[&str] = &[
    "manual",
    "quick_start",
    "invoice",
    "warranty",
    "datasheet",
    "other",
];
const CARD_HEADING: &str = "<h2>Device details</h2>";
const COLUMNS: &str = "id, note_id, name, brand, model, category, status, summary, location,
    serial_number, shop, order_number, purchased_on, price, currency, warranty_until,
    product_url, support_url,
    (SELECT a.id FROM note_attachments a WHERE a.id = devices.thumbnail_id),
    created_at, updated_at, version";
/// Thumbnails are resized by the page or agent before upload; this only caps abuse.
pub const MAX_THUMBNAIL_BYTES: usize = 2 * 1024 * 1024;

fn bad(message: impl Into<String>) -> NotesError {
    NotesError::BadRequest(message.into())
}

#[derive(Debug, Clone, Default)]
pub struct Device {
    pub id: i64,
    pub note_id: i64,
    pub name: String,
    pub brand: Option<String>,
    pub model: Option<String>,
    pub category: Option<String>,
    pub status: String,
    pub summary: Option<String>,
    pub location: Option<String>,
    pub serial_number: Option<String>,
    pub shop: Option<String>,
    pub order_number: Option<String>,
    pub purchased_on: Option<String>,
    pub price: Option<f64>,
    pub currency: Option<String>,
    pub warranty_until: Option<String>,
    pub product_url: Option<String>,
    pub support_url: Option<String>,
    pub thumbnail_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub version: i64,
}

impl Device {
    fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            note_id: r.get(1)?,
            name: r.get(2)?,
            brand: r.get(3)?,
            model: r.get(4)?,
            category: r.get(5)?,
            status: r.get(6)?,
            summary: r.get(7)?,
            location: r.get(8)?,
            serial_number: r.get(9)?,
            shop: r.get(10)?,
            order_number: r.get(11)?,
            purchased_on: r.get(12)?,
            price: r.get(13)?,
            currency: r.get(14)?,
            warranty_until: r.get(15)?,
            product_url: r.get(16)?,
            support_url: r.get(17)?,
            thumbnail_id: r.get(18)?,
            created_at: r.get(19)?,
            updated_at: r.get(20)?,
            version: r.get(21)?,
        })
    }

    fn text_slot(&mut self, key: &str) -> Option<&mut Option<String>> {
        Some(match key {
            "brand" => &mut self.brand,
            "model" => &mut self.model,
            "category" => &mut self.category,
            "summary" => &mut self.summary,
            "location" => &mut self.location,
            "serial_number" => &mut self.serial_number,
            "shop" => &mut self.shop,
            "order_number" => &mut self.order_number,
            "purchased_on" => &mut self.purchased_on,
            "currency" => &mut self.currency,
            "warranty_until" => &mut self.warranty_until,
            "product_url" => &mut self.product_url,
            "support_url" => &mut self.support_url,
            _ => return None,
        })
    }

    /// Apply a partial update. Strings are trimmed; null or "" clears a field.
    pub fn apply(&mut self, fields: &Map<String, Value>) -> NotesResult<()> {
        for (key, value) in fields {
            match key.as_str() {
                "name" => {
                    let name = value
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| bad("Device name is required"))?;
                    if name.chars().count() > 200 {
                        return Err(bad("Device name is too long"));
                    }
                    self.name = name.to_string();
                }
                "status" => {
                    let status = value.as_str().map(str::trim).unwrap_or("");
                    if !STATUSES.contains(&status) {
                        return Err(bad(format!(
                            "Device status must be one of: {}",
                            STATUSES.join(", ")
                        )));
                    }
                    self.status = status.to_string();
                }
                "price" => {
                    self.price = match value {
                        Value::Null => None,
                        Value::Number(n) => {
                            let price = n.as_f64().filter(|p| p.is_finite() && *p >= 0.0);
                            Some(price.ok_or_else(|| bad("Price must be a positive number"))?)
                        }
                        Value::String(s) if s.trim().is_empty() => None,
                        Value::String(s) => Some(
                            s.trim()
                                .replace(' ', "")
                                .replace(',', ".")
                                .parse::<f64>()
                                .ok()
                                .filter(|p| p.is_finite() && *p >= 0.0)
                                .ok_or_else(|| bad("Price must be a positive number"))?,
                        ),
                        _ => return Err(bad("Price must be a number")),
                    };
                }
                other => {
                    let text = match value {
                        Value::Null => None,
                        Value::String(s) => Some(s.trim()).filter(|s| !s.is_empty()),
                        _ => return Err(bad(format!("{other} must be text"))),
                    };
                    let checked = match (other, text) {
                        (_, None) => None,
                        ("purchased_on" | "warranty_until", Some(date)) => {
                            NaiveDate::parse_from_str(date, "%Y-%m-%d")
                                .map_err(|_| bad(format!("{other} must be a YYYY-MM-DD date")))?;
                            Some(date.to_string())
                        }
                        ("currency", Some(code)) => {
                            if code.len() != 3 || !code.chars().all(|c| c.is_ascii_alphabetic()) {
                                return Err(bad("Currency must be a three-letter code"));
                            }
                            Some(code.to_ascii_uppercase())
                        }
                        ("product_url" | "support_url", Some(url)) => {
                            if !(url.starts_with("https://") || url.starts_with("http://"))
                                || url.len() > 2_000
                            {
                                return Err(bad(format!("{other} must be an http(s) URL")));
                            }
                            Some(url.to_string())
                        }
                        (_, Some(text)) => {
                            if text.chars().count() > 2_000 {
                                return Err(bad(format!("{other} is too long")));
                            }
                            Some(text.to_string())
                        }
                    };
                    let slot = self
                        .text_slot(other)
                        .ok_or_else(|| bad(format!("Unknown device field {other}")))?;
                    *slot = checked;
                }
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct Document {
    pub paperless_id: i64,
    pub kind: String,
    pub title: String,
    pub language: Option<String>,
    pub source_url: Option<String>,
    pub added_at: i64,
}

/// The household Paperless address, for links. Read at use so a deployment
/// change needs no S.T. restart.
pub fn paperless_url() -> Option<String> {
    let raw = std::env::var("STAPP_PAPERLESS_URL")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| {
            let path = PathBuf::from(std::env::var_os("HOME")?)
                .join(".config/stapp/paperless-deployment.json");
            let config: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
            config["url"].as_str().map(str::to_string)
        })?;
    let url = raw.trim().trim_end_matches('/');
    (url.starts_with("https://") || url.starts_with("http://")).then(|| url.to_string())
}

fn document_url(base: Option<&str>, id: i64) -> Option<String> {
    base.map(|b| format!("{b}/documents/{id}/details"))
}

fn load(db: &Connection, id: i64) -> NotesResult<Device> {
    db.query_row(
        &format!("SELECT {COLUMNS} FROM devices WHERE id = ?"),
        [id],
        Device::from_row,
    )
    .optional()?
    .ok_or_else(|| NotesError::NotFound(format!("Unknown device {id}")))
}

fn documents(db: &Connection, device_id: i64) -> NotesResult<Vec<Document>> {
    let mut stmt = db.prepare(
        "SELECT paperless_id, kind, title, language, source_url, added_at
         FROM device_documents WHERE device_id = ?
         ORDER BY CASE kind WHEN 'manual' THEN 0 WHEN 'quick_start' THEN 1 WHEN 'invoice' THEN 2
                  WHEN 'warranty' THEN 3 WHEN 'datasheet' THEN 4 ELSE 5 END, title",
    )?;
    let rows = stmt
        .query_map([device_id], |r| {
            Ok(Document {
                paperless_id: r.get(0)?,
                kind: r.get(1)?,
                title: r.get(2)?,
                language: r.get(3)?,
                source_url: r.get(4)?,
                added_at: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn kind_label(kind: &str) -> &'static str {
    match kind {
        "manual" => "Manual",
        "quick_start" => "Quick start",
        "invoice" => "Invoice",
        "warranty" => "Warranty",
        "datasheet" => "Datasheet",
        _ => "Document",
    }
}

fn format_price(price: f64) -> String {
    let text = format!("{price:.2}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn link(url: &str, label: &str) -> String {
    format!(
        "<a href=\"{}\">{}</a>",
        escape_html(url),
        escape_html(label)
    )
}

/// The managed block at the top of the device's note, ending with `<hr>`.
pub fn render_card(device: &Device, docs: &[Document], paperless: Option<&str>) -> String {
    let mut items: Vec<(String, String)> = Vec::new();
    let mut push = |label: &str, value: String| items.push((label.into(), value));
    let product = match (device.brand.as_deref(), device.model.as_deref()) {
        // "Raspberry Pi" + "Raspberry Pi 5" reads as the model alone.
        (Some(brand), Some(model)) if model.to_lowercase().starts_with(&brand.to_lowercase()) => {
            model.to_string()
        }
        (brand, model) => [brand, model]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" "),
    };
    if !product.is_empty() {
        push("Brand and model", escape_html(&product));
    }
    if let Some(category) = &device.category {
        push("Category", escape_html(category));
    }
    push("Status", escape_html(&device.status));
    let mut bought = Vec::new();
    if let Some(date) = &device.purchased_on {
        bought.push(escape_html(date));
    }
    if let Some(shop) = &device.shop {
        bought.push(format!("at {}", escape_html(shop)));
    }
    if let Some(order) = &device.order_number {
        bought.push(format!("(order {})", escape_html(order)));
    }
    if let Some(price) = device.price {
        let currency = device.currency.as_deref().unwrap_or("");
        bought.push(
            format!("for {} {}", format_price(price), escape_html(currency))
                .trim_end()
                .to_string(),
        );
    }
    if !bought.is_empty() {
        push("Bought", bought.join(" "));
    }
    if let Some(warranty) = &device.warranty_until {
        push("Warranty until", escape_html(warranty));
    }
    if let Some(serial) = &device.serial_number {
        push("Serial number", escape_html(serial));
    }
    if let Some(location) = &device.location {
        push("Location", escape_html(location));
    }
    if let Some(url) = &device.product_url {
        push("Product page", link(url, url));
    }
    if let Some(url) = &device.support_url {
        push("Support", link(url, url));
    }

    let mut html = String::from(CARD_HEADING);
    html.push_str(
        "<p><em>Maintained from the S.T. Devices page; this section is replaced on every change. \
         Write your own notes below the line.</em></p>",
    );
    if let Some(summary) = &device.summary {
        html.push_str(&format!("<p>{}</p>", escape_html(summary)));
    }
    html.push_str("<ul>");
    for (label, value) in items {
        html.push_str(&format!(
            "<li><p><strong>{}:</strong> {value}</p></li>",
            escape_html(&label)
        ));
    }
    html.push_str("</ul>");
    if !docs.is_empty() {
        html.push_str("<h3>Documents</h3><ul>");
        for doc in docs {
            let mut label = format!("{}: {}", kind_label(&doc.kind), doc.title);
            if let Some(language) = &doc.language {
                label.push_str(&format!(" ({language})"));
            }
            let entry = match document_url(paperless, doc.paperless_id) {
                Some(url) => link(&url, &label),
                None => escape_html(&label),
            };
            html.push_str(&format!(
                "<li><p>{entry} · Paperless #{}</p></li>",
                doc.paperless_id
            ));
        }
        html.push_str("</ul>");
    }
    html.push_str("<hr>");
    html
}

/// Replace the managed block, or put a new one on top when it is missing.
/// Text after the block's line is never changed.
pub fn merge_card(existing_html: &str, card: &str) -> String {
    let current = existing_html.trim_start();
    if current.starts_with(CARD_HEADING) {
        if let Some(end) = current.find("<hr>") {
            return format!("{card}{}", &current[end + "<hr>".len()..]);
        }
    }
    format!("{card}{current}")
}

fn write_note(db: &Connection, device: &Device, paperless: Option<&str>) -> NotesResult<()> {
    let docs = documents(db, device.id)?;
    let card = render_card(device, &docs, paperless);
    let existing: String = db.query_row(
        "SELECT content_html FROM notes WHERE id = ?",
        [device.note_id],
        |r| r.get(0),
    )?;
    let html = sanitize_html(&merge_card(&existing, &card));
    if html.len() > MAX_CONTENT_BYTES {
        return Err(bad("Device note is too large"));
    }
    db.execute(
        "UPDATE notes SET title = ?, content_html = ?, content_text = ?, updated_at = ?,
                version = version + 1
         WHERE id = ?",
        params![
            device.name,
            html,
            html_to_text(&html),
            now_unix(),
            device.note_id
        ],
    )?;
    let mut tags = note_tags_for(db, device.note_id)?;
    if !tags.iter().any(|t| t.eq_ignore_ascii_case(TAG)) {
        tags.push(TAG.into());
        set_note_tags(db, device.note_id, &tags)?;
    }
    sync_note_fts(db, device.note_id)?;
    Ok(())
}

fn device_json(db: &Connection, device: &Device, paperless: Option<&str>) -> NotesResult<Value> {
    let docs = documents(db, device.id)?;
    Ok(json!({
        "id": device.id,
        "note_id": device.note_id,
        "name": device.name,
        "brand": device.brand,
        "model": device.model,
        "category": device.category,
        "status": device.status,
        "summary": device.summary,
        "location": device.location,
        "serial_number": device.serial_number,
        "shop": device.shop,
        "order_number": device.order_number,
        "purchased_on": device.purchased_on,
        "price": device.price,
        "currency": device.currency,
        "warranty_until": device.warranty_until,
        "product_url": device.product_url,
        "support_url": device.support_url,
        "thumbnail_url": device.thumbnail_id.as_ref().map(|id| format!("/notes/api/attachments/{id}")),
        "created_at": device.created_at,
        "updated_at": device.updated_at,
        "version": device.version,
        "documents": docs.iter().map(|d| json!({
            "paperless_id": d.paperless_id,
            "kind": d.kind,
            "title": d.title,
            "language": d.language,
            "source_url": d.source_url,
            "added_at": d.added_at,
            "url": document_url(paperless, d.paperless_id),
        })).collect::<Vec<_>>(),
    }))
}

#[derive(Debug, Default, serde::Deserialize)]
pub struct ListParams {
    pub q: Option<String>,
    pub category: Option<String>,
    pub status: Option<String>,
}

pub fn list_devices(db: &Connection, p: &ListParams) -> NotesResult<Value> {
    let paperless = paperless_url();
    let mut stmt = db.prepare(&format!(
        "SELECT {COLUMNS} FROM devices ORDER BY LOWER(COALESCE(category, '~')), LOWER(name)"
    ))?;
    let all = stmt
        .query_map([], Device::from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut categories: Vec<String> = all.iter().filter_map(|d| d.category.clone()).collect();
    categories.sort_by_key(|c| c.to_lowercase());
    categories.dedup();
    let needle = p.q.as_deref().map(str::trim).filter(|q| !q.is_empty());
    let needle = needle.map(str::to_lowercase);
    let mut out = Vec::new();
    for device in &all {
        if p.category
            .as_deref()
            .is_some_and(|c| device.category.as_deref() != Some(c))
            || p.status.as_deref().is_some_and(|s| device.status != s)
        {
            continue;
        }
        if let Some(needle) = &needle {
            let hay = [
                Some(device.name.as_str()),
                device.brand.as_deref(),
                device.model.as_deref(),
                device.category.as_deref(),
                device.summary.as_deref(),
                device.location.as_deref(),
                device.shop.as_deref(),
                device.serial_number.as_deref(),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
            if !needle.split_whitespace().all(|word| hay.contains(word)) {
                continue;
            }
        }
        out.push(device_json(db, device, paperless.as_deref())?);
    }
    Ok(json!({
        "devices": out,
        "categories": categories,
        "statuses": STATUSES,
        "document_kinds": DOCUMENT_KINDS,
        "paperless_url": paperless,
        "notebook": NOTEBOOK,
    }))
}

pub fn get_device(db: &Connection, id: i64) -> NotesResult<Value> {
    let paperless = paperless_url();
    let device = load(db, id)?;
    let mut value = device_json(db, &device, paperless.as_deref())?;
    let note = db
        .query_row(
            "SELECT n.title, n.content_html, n.content_text, n.version, n.updated_at, n.is_trashed,
                    nb.name
             FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id WHERE n.id = ?",
            [device.note_id],
            |r| {
                Ok(json!({
                    "id": device.note_id,
                    "title": r.get::<_, String>(0)?,
                    "content_html": r.get::<_, String>(1)?,
                    "content_text": r.get::<_, String>(2)?,
                    "version": r.get::<_, i64>(3)?,
                    "updated_at": r.get::<_, i64>(4)?,
                    "is_trashed": r.get::<_, i64>(5)? != 0,
                    "notebook": r.get::<_, String>(6)?,
                }))
            },
        )
        .optional()?;
    value["note"] = match note {
        Some(mut note) => {
            note["tags"] = json!(note_tags_for(db, device.note_id)?);
            note
        }
        None => Value::Null,
    };
    value["paperless_url"] = json!(paperless);
    Ok(value)
}

fn split_fields(input: &Map<String, Value>, extra: &[&str]) -> Map<String, Value> {
    input
        .iter()
        .filter(|(k, _)| !extra.contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

/// Create a device and its note. `body` is optional plain text for the
/// personal part of the note, below the managed details.
pub fn create_device(db: &mut Connection, input: &Map<String, Value>) -> NotesResult<Value> {
    if input.contains_key("id") || input.contains_key("version") {
        return Err(bad("A new device has no id or version"));
    }
    let mut device = Device {
        status: "owned".into(),
        ..Default::default()
    };
    if !input.contains_key("name") {
        return Err(bad("Device name is required"));
    }
    device.apply(&split_fields(input, &["body"]))?;
    let body = match input.get("body") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) => text.clone(),
        Some(_) => return Err(bad("body must be text")),
    };
    if body.len() > MAX_CONTENT_BYTES {
        return Err(bad("Device note is too large"));
    }
    let personal = if body.trim().is_empty() {
        "<h2>Notes</h2><p></p>".to_string()
    } else {
        format!("<h2>Notes</h2>{}", text_to_html(&body))
    };
    let now = now_unix();
    let tx = db.transaction()?;
    let notebook = ensure_notebook(&tx, NOTEBOOK, None)?;
    tx.execute(
        "INSERT INTO notes(guid, notebook_id, title, content_html, content_md, content_text,
                           source_url, is_pinned, is_trashed, created_at, updated_at, version)
         VALUES(?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 1)",
        params![
            uuid::Uuid::new_v4().to_string(),
            notebook,
            device.name,
            sanitize_html(&personal),
            body,
            html_to_text(&personal),
            device.product_url,
            now,
            now
        ],
    )?;
    device.note_id = tx.last_insert_rowid();
    set_note_tags(&tx, device.note_id, &[TAG.to_string()])?;
    tx.execute(
        "INSERT INTO devices(note_id, name, brand, model, category, status, summary, location,
             serial_number, shop, order_number, purchased_on, price, currency, warranty_until,
             product_url, support_url, created_at, updated_at, version)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
        params![
            device.note_id,
            device.name,
            device.brand,
            device.model,
            device.category,
            device.status,
            device.summary,
            device.location,
            device.serial_number,
            device.shop,
            device.order_number,
            device.purchased_on,
            device.price,
            device.currency,
            device.warranty_until,
            device.product_url,
            device.support_url,
            now,
            now
        ],
    )?;
    device.id = tx.last_insert_rowid();
    write_note(&tx, &device, paperless_url().as_deref())?;
    tx.commit()?;
    get_device(db, device.id)
}

fn check_version(device: &Device, input: &Map<String, Value>) -> NotesResult<()> {
    match input.get("version") {
        None | Some(Value::Null) => Ok(()),
        Some(v) => match v.as_i64() {
            Some(expected) if expected == device.version => Ok(()),
            Some(_) => Err(NotesError::Conflict(
                "Device changed; reload before editing".into(),
            )),
            None => Err(bad("Device version must be an integer")),
        },
    }
}

fn save(tx: &Connection, device: &mut Device) -> NotesResult<()> {
    device.updated_at = now_unix();
    device.version += 1;
    tx.execute(
        "UPDATE devices SET name = ?, brand = ?, model = ?, category = ?, status = ?, summary = ?,
             location = ?, serial_number = ?, shop = ?, order_number = ?, purchased_on = ?,
             price = ?, currency = ?, warranty_until = ?, product_url = ?, support_url = ?,
             updated_at = ?, version = ?
         WHERE id = ?",
        params![
            device.name,
            device.brand,
            device.model,
            device.category,
            device.status,
            device.summary,
            device.location,
            device.serial_number,
            device.shop,
            device.order_number,
            device.purchased_on,
            device.price,
            device.currency,
            device.warranty_until,
            device.product_url,
            device.support_url,
            device.updated_at,
            device.version,
            device.id
        ],
    )?;
    write_note(tx, device, paperless_url().as_deref())
}

pub fn update_device(
    db: &mut Connection,
    id: i64,
    input: &Map<String, Value>,
) -> NotesResult<Value> {
    let tx = db.transaction()?;
    let mut device = load(&tx, id)?;
    check_version(&device, input)?;
    let fields = split_fields(input, &["id", "version"]);
    if fields.is_empty() {
        return Err(bad("Supply at least one device field to change"));
    }
    device.apply(&fields)?;
    save(&tx, &mut device)?;
    tx.commit()?;
    get_device(db, id)
}

/// Remove the device record and move its note to the trash, where it can
/// still be restored or read.
pub fn delete_device(db: &mut Connection, id: i64, version: Option<i64>) -> NotesResult<Value> {
    let tx = db.transaction()?;
    let device = load(&tx, id)?;
    if version.is_some_and(|v| v != device.version) {
        return Err(NotesError::Conflict(
            "Device changed; reload before deleting".into(),
        ));
    }
    // stappd does not enable SQLite foreign keys, so remove links explicitly;
    // a later device could otherwise reuse this ID and inherit them.
    tx.execute("DELETE FROM device_documents WHERE device_id = ?", [id])?;
    tx.execute("DELETE FROM devices WHERE id = ?", [id])?;
    tx.execute(
        "UPDATE notes SET is_trashed = 1, updated_at = ?, version = version + 1 WHERE id = ?",
        params![now_unix(), device.note_id],
    )?;
    sync_note_fts(&tx, device.note_id)?;
    tx.commit()?;
    Ok(json!({"deleted": id, "note_id": device.note_id, "note_trashed": true}))
}

/// Link a Paperless document, or update the link's kind, title or language.
pub fn attach_document(
    db: &mut Connection,
    device_id: i64,
    input: &Map<String, Value>,
) -> NotesResult<Value> {
    for key in input.keys() {
        if !matches!(
            key.as_str(),
            "device_id"
                | "id"
                | "version"
                | "paperless_id"
                | "kind"
                | "title"
                | "language"
                | "source_url"
        ) {
            return Err(bad(format!("Unknown document field {key}")));
        }
    }
    let paperless_id = input
        .get("paperless_id")
        .and_then(Value::as_i64)
        .filter(|id| *id > 0)
        .ok_or_else(|| bad("paperless_id must be a positive integer"))?;
    let kind = input
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("manual");
    if !DOCUMENT_KINDS.contains(&kind) {
        return Err(bad(format!(
            "Document kind must be one of: {}",
            DOCUMENT_KINDS.join(", ")
        )));
    }
    let title = input
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty() && t.chars().count() <= 300)
        .ok_or_else(|| bad("Document title is required (at most 300 characters)"))?;
    let language = match input.get("language") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.trim().is_empty() => None,
        Some(Value::String(s))
            if s.trim().len() <= 16
                && s.trim()
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-') =>
        {
            Some(s.trim().to_ascii_lowercase())
        }
        _ => return Err(bad("Language must be a short code such as en or cs")),
    };
    let source_url = match input.get("source_url") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.trim().is_empty() => None,
        Some(Value::String(s))
            if (s.starts_with("https://") || s.starts_with("http://")) && s.len() <= 2_000 =>
        {
            Some(s.trim().to_string())
        }
        _ => return Err(bad("source_url must be an http(s) URL")),
    };
    let tx = db.transaction()?;
    let mut device = load(&tx, device_id)?;
    check_version(&device, input)?;
    tx.execute(
        "INSERT INTO device_documents(device_id, paperless_id, kind, title, language, source_url, added_at)
         VALUES(?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, paperless_id) DO UPDATE SET
             kind = excluded.kind, title = excluded.title, language = excluded.language,
             source_url = COALESCE(excluded.source_url, device_documents.source_url)",
        params![device_id, paperless_id, kind, title, language, source_url, now_unix()],
    )?;
    save(&tx, &mut device)?;
    tx.commit()?;
    get_device(db, device_id)
}

pub fn detach_document(
    db: &mut Connection,
    device_id: i64,
    paperless_id: i64,
    version: Option<i64>,
) -> NotesResult<Value> {
    let tx = db.transaction()?;
    let mut device = load(&tx, device_id)?;
    if version.is_some_and(|v| v != device.version) {
        return Err(NotesError::Conflict(
            "Device changed; reload before editing".into(),
        ));
    }
    let removed = tx.execute(
        "DELETE FROM device_documents WHERE device_id = ? AND paperless_id = ?",
        params![device_id, paperless_id],
    )?;
    if removed == 0 {
        return Err(NotesError::NotFound(format!(
            "Paperless document {paperless_id} is not linked to device {device_id}"
        )));
    }
    save(&tx, &mut device)?;
    tx.commit()?;
    get_device(db, device_id)
}

/// Append a dated paragraph to the personal part of the device's note, for
/// fixes and answered questions. Does not change the device record.
pub fn log_note(db: &mut Connection, device_id: i64, text: &str) -> NotesResult<Value> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 20_000 {
        return Err(bad("Log text must be 1 to 20000 characters"));
    }
    let tx = db.transaction()?;
    let device = load(&tx, device_id)?;
    let (existing, trashed): (String, i64) = tx.query_row(
        "SELECT content_html, is_trashed FROM notes WHERE id = ?",
        [device.note_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if trashed != 0 {
        return Err(NotesError::Conflict(
            "The device's note is in the trash; restore it first".into(),
        ));
    }
    let date = chrono::Local::now().date_naive().format("%Y-%m-%d");
    let entry = text_to_html(text).replacen("<p>", &format!("<p><strong>{date}:</strong> "), 1);
    let html = sanitize_html(&format!("{existing}{entry}"));
    if html.len() > MAX_CONTENT_BYTES {
        return Err(bad("Device note is too large"));
    }
    tx.execute(
        "UPDATE notes SET content_html = ?, content_text = ?, updated_at = ?, version = version + 1
         WHERE id = ?",
        params![html, html_to_text(&html), now_unix(), device.note_id],
    )?;
    sync_note_fts(&tx, device.note_id)?;
    tx.commit()?;
    get_device(db, device_id)
}

/// The image type from its first bytes; the client's declared type is ignored.
fn thumbnail_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Store a product image on the device's note and show it as the device's
/// thumbnail, replacing (and deleting) the previous one. `None` removes it.
pub fn set_thumbnail(
    db: &mut Connection,
    assets_dir: &Path,
    id: i64,
    image: Option<&[u8]>,
    version: Option<i64>,
) -> NotesResult<Value> {
    let device = load(db, id)?;
    if version.is_some_and(|v| v != device.version) {
        return Err(NotesError::Conflict(
            "Device changed; reload before editing".into(),
        ));
    }
    let new_id = match image {
        None => None,
        Some(bytes) => {
            if bytes.is_empty() || bytes.len() > MAX_THUMBNAIL_BYTES {
                return Err(bad("Thumbnail must be an image of at most 2 MiB"));
            }
            let mime = thumbnail_mime(bytes)
                .ok_or_else(|| bad("Thumbnail must be a PNG, JPEG or WebP image"))?;
            let extension = mime.trim_start_matches("image/");
            let meta = add_attachment(
                db,
                assets_dir,
                device.note_id,
                &format!("thumbnail.{extension}"),
                mime,
                bytes,
                None,
                None,
            )?;
            Some(meta.id)
        }
    };
    if new_id.is_none() && device.thumbnail_id.is_none() {
        return get_device(db, id);
    }
    db.execute(
        "UPDATE devices SET thumbnail_id = ?, updated_at = ?, version = version + 1 WHERE id = ?",
        params![new_id, now_unix(), id],
    )?;
    if let Some(old) = device.thumbnail_id {
        match delete_attachment(db, assets_dir, &old) {
            Ok(_) | Err(NotesError::NotFound(_)) => {}
            Err(e) => return Err(e),
        }
    }
    get_device(db, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_appends_to_the_personal_section() {
        let mut db = db();
        let device = create_device(&mut db, &map(json!({"name": "Printer"}))).unwrap();
        let id = device["id"].as_i64().unwrap();
        let logged = log_note(&mut db, id, "Nozzle <0.6> swapped").unwrap();
        let html = logged["note"]["content_html"].as_str().unwrap();
        assert!(html.contains(":</strong> Nozzle &lt;0.6&gt; swapped</p>"));
        assert_eq!(logged["version"], device["version"]);
        let updated = update_device(&mut db, id, &map(json!({"location": "Workroom"}))).unwrap();
        assert!(updated["note"]["content_html"]
            .as_str()
            .unwrap()
            .contains("Nozzle &lt;0.6&gt; swapped"));
        assert!(log_note(&mut db, id, "  ").is_err());
    }

    #[test]
    fn a_new_device_never_inherits_deleted_links() {
        let mut db = db();
        let old = create_device(&mut db, &map(json!({"name": "Old"}))).unwrap();
        let id = old["id"].as_i64().unwrap();
        attach_document(
            &mut db,
            id,
            &map(json!({"paperless_id": 7, "title": "Manual"})),
        )
        .unwrap();
        delete_device(&mut db, id, None).unwrap();
        let new = create_device(&mut db, &map(json!({"name": "New"}))).unwrap();
        assert_eq!(new["id"], id, "SQLite reuses the highest free ID");
        assert_eq!(new["documents"], json!([]));
    }

    #[test]
    fn thumbnails_replace_and_clear() {
        let mut db = db();
        db.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        let assets =
            std::env::temp_dir().join(format!("st-devices-thumbs-{}", uuid::Uuid::new_v4()));
        let device = create_device(&mut db, &map(json!({"name": "Speaker"}))).unwrap();
        let id = device["id"].as_i64().unwrap();
        let png = b"\x89PNG\r\n\x1a\nfirst".as_slice();
        let stale = device["version"].as_i64().unwrap() - 1;
        assert!(matches!(
            set_thumbnail(&mut db, &assets, id, Some(png), Some(stale)),
            Err(NotesError::Conflict(_))
        ));
        assert!(matches!(
            set_thumbnail(&mut db, &assets, id, Some(b"<svg/>"), None),
            Err(NotesError::BadRequest(_))
        ));
        let first =
            set_thumbnail(&mut db, &assets, id, Some(png), device["version"].as_i64()).unwrap();
        let first_url = first["thumbnail_url"].as_str().unwrap().to_string();
        assert!(first_url.starts_with("/notes/api/attachments/"));
        assert_eq!(first["version"], device["version"].as_i64().unwrap() + 1);
        let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
        let second = set_thumbnail(&mut db, &assets, id, Some(&jpeg), None).unwrap();
        assert_ne!(second["thumbnail_url"].as_str().unwrap(), first_url);
        let attachments: i64 = db
            .query_row("SELECT COUNT(*) FROM note_attachments", [], |r| r.get(0))
            .unwrap();
        assert_eq!(attachments, 1, "the replaced image is deleted");
        let attachment = second["thumbnail_url"]
            .as_str()
            .unwrap()
            .rsplit('/')
            .next()
            .unwrap()
            .to_string();
        db.execute_batch("PRAGMA foreign_keys = OFF").unwrap();
        delete_attachment(&mut db, &assets, &attachment).unwrap();
        assert!(get_device(&db, id).unwrap()["thumbnail_url"].is_null());
        let third = set_thumbnail(&mut db, &assets, id, Some(png), None).unwrap();
        assert!(third["thumbnail_url"].is_string());
        let cleared = set_thumbnail(&mut db, &assets, id, None, None).unwrap();
        assert!(cleared["thumbnail_url"].is_null());
        let _ = std::fs::remove_dir_all(assets);
    }

    fn db() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("../migrations/001.sql"))
            .unwrap();
        db.execute_batch(include_str!("../migrations/007.sql"))
            .unwrap();
        db.execute_batch(include_str!("../migrations/014.sql"))
            .unwrap();
        db
    }

    fn map(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn create_update_and_keep_personal_notes() {
        std::env::set_var("STAPP_PAPERLESS_URL", "https://docs.example/");
        let mut db = db();
        let created = create_device(
            &mut db,
            &map(
                json!({"name": "NAS", "brand": "Synology", "model": "DS925neo+",
                         "category": "Network", "purchased_on": "2026-11-19", "price": "12 990",
                         "currency": "czk", "body": "Bay 1 holds the 16 TB disk."}),
            ),
        )
        .unwrap();
        assert_eq!(created["status"], "owned");
        assert_eq!(created["price"], 12990.0);
        assert_eq!(created["currency"], "CZK");
        let note = &created["note"];
        assert_eq!(note["notebook"], NOTEBOOK);
        assert_eq!(note["tags"], json!([TAG]));
        let html = note["content_html"].as_str().unwrap();
        assert!(html.starts_with(CARD_HEADING));
        assert!(html.contains("Synology DS925neo+"));
        assert!(html.ends_with("<hr><h2>Notes</h2><p>Bay 1 holds the 16 TB disk.</p>"));

        // Personal edits below the line survive managed updates.
        let id = created["id"].as_i64().unwrap();
        let note_id = created["note_id"].as_i64().unwrap();
        db.execute(
            "UPDATE notes SET content_html = content_html || '<p>Fan replaced.</p>' WHERE id = ?",
            [note_id],
        )
        .unwrap();
        let updated = attach_document(
            &mut db,
            id,
            &map(
                json!({"paperless_id": 42, "kind": "manual", "title": "User guide",
                         "language": "EN", "version": 1}),
            ),
        )
        .unwrap();
        assert_eq!(updated["version"], 2);
        assert_eq!(
            updated["documents"][0]["url"],
            "https://docs.example/documents/42/details"
        );
        let html = updated["note"]["content_html"].as_str().unwrap();
        assert_eq!(html.matches(CARD_HEADING).count(), 1);
        assert!(html.contains("Manual: User guide (en)"));
        assert!(html.contains("Bay 1 holds the 16 TB disk."));
        assert!(html.ends_with("<p>Fan replaced.</p>"));

        let stale = update_device(&mut db, id, &map(json!({"version": 1, "location": "Hall"})));
        assert!(matches!(stale, Err(NotesError::Conflict(_))));
        let renamed = update_device(
            &mut db,
            id,
            &map(json!({"version": 2, "name": "Living-room NAS"})),
        )
        .unwrap();
        assert_eq!(renamed["note"]["title"], "Living-room NAS");

        let listed = list_devices(
            &db,
            &ListParams {
                q: Some("synology nas".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(listed["devices"].as_array().unwrap().len(), 1);
        assert_eq!(listed["categories"], json!(["Network"]));

        let detached = detach_document(&mut db, id, 42, None).unwrap();
        assert!(!detached["note"]["content_html"]
            .as_str()
            .unwrap()
            .contains("User guide"));

        let deleted = delete_device(&mut db, id, Some(4)).unwrap();
        assert_eq!(deleted["note_trashed"], true);
        let trashed: i64 = db
            .query_row(
                "SELECT is_trashed FROM notes WHERE id = ?",
                [note_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(trashed, 1);
    }

    #[test]
    fn rejects_invalid_fields() {
        let mut db = db();
        for bad_input in [
            json!({"brand": "No name"}),
            json!({"name": "X", "status": "lost"}),
            json!({"name": "X", "purchased_on": "19.11.2026"}),
            json!({"name": "X", "product_url": "javascript:alert(1)"}),
            json!({"name": "X", "colour": "red"}),
            json!({"name": "X", "price": -1}),
        ] {
            assert!(create_device(&mut db, &map(bad_input)).is_err());
        }
    }

    #[test]
    fn card_is_prepended_when_the_heading_was_removed() {
        let merged = merge_card("<p>Mine</p>", "<h2>Device details</h2><hr>");
        assert_eq!(merged, "<h2>Device details</h2><hr><p>Mine</p>");
        let replaced = merge_card(
            "<h2>Device details</h2><p>old</p><hr><p>Mine</p>",
            "<h2>Device details</h2><p>new</p><hr>",
        );
        assert_eq!(replaced, "<h2>Device details</h2><p>new</p><hr><p>Mine</p>");
    }
}
