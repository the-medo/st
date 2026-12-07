//! Evernote-style notes storage: SQLite WAL + FTS5 metadata/text and
//! content-addressed attachment blobs (typically on a mounted NAS directory).
use anyhow::{anyhow, ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const MAX_TITLE_BYTES: usize = 4_000;
pub const MAX_CONTENT_BYTES: usize = 8 * 1024 * 1024; // 8 MiB per note HTML/MD
pub const MAX_ATTACHMENT_BYTES: usize = 64 * 1024 * 1024; // 64 MiB per attachment

#[derive(Debug)]
pub enum NotesError {
    NotFound(String),
    Conflict(String),
    BadRequest(String),
    Internal(anyhow::Error),
}

impl std::fmt::Display for NotesError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound(m) | Self::Conflict(m) | Self::BadRequest(m) => write!(f, "{m}"),
            Self::Internal(e) => write!(f, "{e:#}"),
        }
    }
}

impl std::error::Error for NotesError {}

impl From<anyhow::Error> for NotesError {
    fn from(e: anyhow::Error) -> Self {
        Self::Internal(e)
    }
}

impl From<rusqlite::Error> for NotesError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Internal(e.into())
    }
}

pub type NotesResult<T> = std::result::Result<T, NotesError>;

pub fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn default_assets_dir(data: &Path) -> PathBuf {
    std::env::var_os("STAPP_NOTES_ASSETS_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| data.join("notes-assets"))
}

pub fn sanitize_html(html: &str) -> String {
    let mut builder = ammonia::Builder::default();
    let tags: HashSet<&str> = [
        "a",
        "abbr",
        "b",
        "blockquote",
        "br",
        "caption",
        "code",
        "col",
        "colgroup",
        "dd",
        "del",
        "details",
        "div",
        "dl",
        "dt",
        "em",
        "figcaption",
        "figure",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "hr",
        "i",
        "img",
        "input",
        "ins",
        "kbd",
        "label",
        "li",
        "mark",
        "ol",
        "p",
        "pre",
        "q",
        "s",
        "small",
        "span",
        "strong",
        "sub",
        "summary",
        "sup",
        "table",
        "tbody",
        "td",
        "tfoot",
        "th",
        "thead",
        "tr",
        "u",
        "ul",
    ]
    .into_iter()
    .collect();
    builder.tags(tags);
    builder.add_tag_attributes("a", &["href", "title", "target", "data-attachment-id"]);
    builder.add_tag_attributes("img", &["src", "alt", "title", "width", "height"]);
    builder.add_tag_attributes("td", &["colspan", "rowspan"]);
    builder.add_tag_attributes("th", &["colspan", "rowspan"]);
    builder.add_tag_attributes("col", &["span"]);
    builder.add_tag_attributes("colgroup", &["span"]);
    builder.add_tag_attributes("input", &["type", "checked", "disabled"]);
    builder.add_tag_attributes("ul", &["data-type"]);
    builder.add_tag_attributes("li", &["data-type", "data-checked"]);
    builder.add_tag_attributes("label", &["contenteditable"]);
    builder.add_tag_attributes("code", &["class"]);
    builder.add_tag_attributes("pre", &["class"]);
    builder.add_tag_attributes(
        "p",
        &["class", "data-attachment-id", "data-filename", "data-mime"],
    );
    builder.add_tag_attributes(
        "div",
        &["class", "data-attachment-id", "data-filename", "data-mime"],
    );
    builder.add_tag_attributes("span", &["class"]);
    builder.url_schemes(HashSet::from(["http", "https", "mailto"]));
    builder.url_relative(ammonia::UrlRelative::PassThrough);
    builder.link_rel(Some("noopener noreferrer"));
    builder.clean(html).to_string()
}

pub fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len().min(65_536));
    let mut in_tag = false;
    let mut tag_name = String::new();
    let mut reading_tag_name = false;
    let mut chars = html.chars().peekable();
    while let Some(c) = chars.next() {
        if in_tag {
            if c == '>' {
                in_tag = false;
                let lower = tag_name.to_ascii_lowercase();
                if matches!(
                    lower.as_str(),
                    "p" | "/p"
                        | "div"
                        | "/div"
                        | "br"
                        | "li"
                        | "/li"
                        | "tr"
                        | "/tr"
                        | "h1"
                        | "/h1"
                        | "h2"
                        | "/h2"
                        | "h3"
                        | "/h3"
                        | "h4"
                        | "/h4"
                        | "h5"
                        | "/h5"
                        | "h6"
                        | "/h6"
                        | "blockquote"
                        | "/blockquote"
                        | "pre"
                        | "/pre"
                        | "hr"
                ) && !out.ends_with('\n')
                {
                    out.push('\n');
                }
                tag_name.clear();
            } else if reading_tag_name {
                if c.is_ascii_whitespace() || c == '/' && !tag_name.is_empty() {
                    reading_tag_name = false;
                } else {
                    tag_name.push(c);
                }
            }
            continue;
        }
        if c == '<' {
            in_tag = true;
            reading_tag_name = true;
            tag_name.clear();
            continue;
        }
        if c == '&' {
            let mut entity = String::new();
            let mut closed = false;
            while let Some(&next) = chars.peek() {
                if next == ';' {
                    chars.next();
                    closed = true;
                    break;
                }
                if entity.len() > 10 || next.is_whitespace() || next == '<' {
                    break;
                }
                entity.push(next);
                chars.next();
            }
            if closed {
                match entity.as_str() {
                    "amp" => out.push('&'),
                    "lt" => out.push('<'),
                    "gt" => out.push('>'),
                    "quot" => out.push('"'),
                    "apos" | "#39" | "#x27" => out.push('\''),
                    "nbsp" | "#160" => out.push(' '),
                    s if s.starts_with("#x") || s.starts_with("#X") => {
                        if let Ok(code) = u32::from_str_radix(&s[2..], 16) {
                            if let Some(ch) = char::from_u32(code) {
                                out.push(ch);
                            }
                        }
                    }
                    s if s.starts_with('#') => {
                        if let Ok(code) = s[1..].parse::<u32>() {
                            if let Some(ch) = char::from_u32(code) {
                                out.push(ch);
                            }
                        }
                    }
                    _ => {
                        out.push('&');
                        out.push_str(&entity);
                        out.push(';');
                    }
                }
            } else {
                out.push('&');
                out.push_str(&entity);
            }
            continue;
        }
        out.push(c);
    }
    let mut normalized = String::with_capacity(out.len());
    let mut prev_blank = false;
    for line in out.lines() {
        let trimmed = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if trimmed.is_empty() {
            if !normalized.is_empty() && !prev_blank {
                normalized.push('\n');
                prev_blank = true;
            }
        } else {
            if !normalized.is_empty() {
                normalized.push('\n');
            }
            normalized.push_str(&trimmed);
            prev_blank = false;
        }
    }
    normalized.trim().to_string()
}

pub fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

pub fn text_to_html(text: &str) -> String {
    if text.trim().is_empty() {
        return String::new();
    }
    text.split("\n\n")
        .map(|para| format!("<p>{}</p>", escape_html(para).replace('\n', "<br />")))
        .collect::<Vec<_>>()
        .join("")
}

pub fn snippet_from_text(text: &str, max_chars: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = flat.chars();
    let taken: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{taken}…")
    } else {
        taken
    }
}

pub fn fts_query(raw: &str) -> Option<String> {
    let mut tokens = Vec::new();
    for part in raw.split_whitespace() {
        let cleaned: String = part
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_')
            .collect();
        if !cleaned.is_empty() {
            tokens.push(format!("\"{cleaned}\"*"));
        }
    }
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" AND "))
    }
}

pub fn store_blob(assets_dir: &Path, bytes: &[u8]) -> Result<(String, String)> {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let sha = hex::encode(hasher.finalize());
    let rel_path = format!("blobs/{}/{}", &sha[0..2], sha);
    let full_path = assets_dir.join(&rel_path);
    if !full_path.exists() {
        if let Some(parent) = full_path.parent() {
            fs::create_dir_all(parent).with_context(|| {
                format!("Create notes attachment directory {}", parent.display())
            })?;
        }
        let tmp = full_path.with_extension(format!("tmp-{}", Uuid::new_v4()));
        fs::write(&tmp, bytes)
            .with_context(|| format!("Write notes attachment blob {}", tmp.display()))?;
        if let Err(err) = fs::rename(&tmp, &full_path) {
            let _ = fs::remove_file(&tmp);
            if !full_path.exists() {
                return Err(err).with_context(|| {
                    format!("Persist notes attachment blob {}", full_path.display())
                });
            }
        }
    }
    Ok((sha, rel_path))
}

pub fn resolve_blob_path(assets_dir: &Path, rel_path: &str) -> Result<PathBuf> {
    ensure!(
        rel_path.starts_with("blobs/") && !rel_path.contains("..") && !rel_path.contains('\\'),
        "Invalid attachment path"
    );
    let full = assets_dir.join(rel_path);
    Ok(full)
}

fn cleanup_unused_blobs(db: &Connection, assets_dir: &Path, hashes: &[String]) {
    let mut unique: HashSet<&str> = HashSet::new();
    for sha in hashes {
        if !unique.insert(sha.as_str()) {
            continue;
        }
        let count: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM note_attachments WHERE sha256 = ?",
                [sha],
                |r| r.get(0),
            )
            .unwrap_or(1);
        if count == 0 && sha.len() >= 2 {
            let rel = format!("blobs/{}/{}", &sha[0..2], sha);
            if let Ok(path) = resolve_blob_path(assets_dir, &rel) {
                let _ = fs::remove_file(path);
            }
        }
    }
}

pub fn ensure_notebook(db: &Connection, name: &str, stack: Option<&str>) -> NotesResult<i64> {
    let name = name.trim();
    if name.is_empty() || name.len() > 255 {
        return Err(NotesError::BadRequest("Invalid notebook name".into()));
    }
    if let Some(id) = db
        .query_row("SELECT id FROM notebooks WHERE name = ?", [name], |r| {
            r.get::<_, i64>(0)
        })
        .optional()?
    {
        return Ok(id);
    }
    let now = now_unix();
    db.execute(
        "INSERT INTO notebooks(name, stack, sort_order, created_at, updated_at) VALUES(?, ?, 0, ?, ?)",
        params![name, stack, now, now],
    )?;
    Ok(db.last_insert_rowid())
}

pub fn default_notebook_id(db: &Connection) -> NotesResult<i64> {
    if let Some(id) = db
        .query_row(
            "SELECT id FROM notebooks ORDER BY sort_order ASC, id ASC LIMIT 1",
            [],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
    {
        return Ok(id);
    }
    ensure_notebook(db, "Inbox", None)
}

pub fn set_note_tags(db: &Connection, note_id: i64, tags: &[String]) -> NotesResult<Vec<String>> {
    db.execute("DELETE FROM note_tags WHERE note_id = ?", [note_id])?;
    let mut clean: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in tags {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.len() > 120 {
            continue;
        }
        let key = trimmed.to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let tag_id: i64 = match db
            .query_row("SELECT id FROM tags WHERE name = ?", [trimmed], |r| {
                r.get(0)
            })
            .optional()?
        {
            Some(id) => id,
            None => {
                db.execute("INSERT INTO tags(name) VALUES(?)", [trimmed])?;
                db.last_insert_rowid()
            }
        };
        db.execute(
            "INSERT OR IGNORE INTO note_tags(note_id, tag_id) VALUES(?, ?)",
            params![note_id, tag_id],
        )?;
        clean.push(trimmed.to_string());
    }
    clean.sort();
    Ok(clean)
}

pub fn note_tags_for(db: &Connection, note_id: i64) -> Result<Vec<String>> {
    let mut stmt = db.prepare(
        "SELECT t.name FROM tags t JOIN note_tags nt ON nt.tag_id = t.id WHERE nt.note_id = ? ORDER BY LOWER(t.name) ASC",
    )?;
    let list = stmt
        .query_map([note_id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(list)
}

pub fn sync_note_fts(db: &Connection, note_id: i64) -> Result<()> {
    db.execute("DELETE FROM notes_fts WHERE rowid = ?", [note_id])?;
    let row: Option<(String, String, i64)> = db
        .query_row(
            "SELECT title, content_text, is_trashed FROM notes WHERE id = ?",
            [note_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    if let Some((title, content_text, is_trashed)) = row {
        if is_trashed == 0 {
            let tags = note_tags_for(db, note_id)?.join(" ");
            db.execute(
                "INSERT INTO notes_fts(rowid, title, content_text, tags_text) VALUES(?, ?, ?, ?)",
                params![note_id, title, content_text, tags],
            )?;
        }
    }
    Ok(())
}

#[derive(Debug, Default, Deserialize)]
pub struct ListParams {
    pub notebook_id: Option<i64>,
    pub notebook: Option<String>,
    pub tag: Option<String>,
    pub tag_id: Option<i64>,
    pub q: Option<String>,
    pub pinned: Option<bool>,
    pub trashed: Option<bool>,
    pub sort: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
pub struct CreateNoteInput {
    pub client_id: Option<String>,
    pub title: Option<String>,
    pub notebook_id: Option<i64>,
    pub notebook: Option<String>,
    pub content_html: Option<String>,
    pub content_md: Option<String>,
    pub body: Option<String>,
    pub source_url: Option<String>,
    pub tags: Option<Vec<String>>,
    pub is_pinned: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
pub struct UpdateNoteInput {
    pub version: Option<i64>,
    pub title: Option<String>,
    pub notebook_id: Option<i64>,
    pub notebook: Option<String>,
    pub content_html: Option<String>,
    pub content_md: Option<String>,
    pub body: Option<String>,
    pub source_url: Option<Option<String>>,
    pub tags: Option<Vec<String>>,
    pub is_pinned: Option<bool>,
    pub is_trashed: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct AttachmentMeta {
    pub id: String,
    pub note_id: i64,
    pub filename: String,
    pub mime: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub rel_path: String,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub created_at: i64,
    pub url: String,
}

fn attachments_for(db: &Connection, note_id: i64) -> Result<Vec<AttachmentMeta>> {
    let mut stmt = db.prepare(
        "SELECT id, note_id, filename, mime, size_bytes, sha256, rel_path, width, height, created_at
         FROM note_attachments WHERE note_id = ? ORDER BY created_at ASC, id ASC",
    )?;
    let list = stmt
        .query_map([note_id], |r| {
            let id: String = r.get(0)?;
            Ok(AttachmentMeta {
                url: format!("/notes/api/attachments/{id}"),
                id,
                note_id: r.get(1)?,
                filename: r.get(2)?,
                mime: r.get(3)?,
                size_bytes: r.get(4)?,
                sha256: r.get(5)?,
                rel_path: r.get(6)?,
                width: r.get(7)?,
                height: r.get(8)?,
                created_at: r.get(9)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(list)
}

pub fn sidebar(db: &Connection) -> NotesResult<Value> {
    let mut nb_stmt = db.prepare(
        "SELECT nb.id, nb.name, nb.stack, nb.sort_order, nb.created_at, nb.updated_at,
                COUNT(n.id) AS note_count
         FROM notebooks nb
         LEFT JOIN notes n ON n.notebook_id = nb.id AND n.is_trashed = 0
         GROUP BY nb.id
         ORDER BY nb.sort_order ASC, LOWER(nb.name) ASC",
    )?;
    let notebooks: Vec<Value> = nb_stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "stack": r.get::<_, Option<String>>(2)?,
                "sort_order": r.get::<_, i64>(3)?,
                "created_at": r.get::<_, i64>(4)?,
                "updated_at": r.get::<_, i64>(5)?,
                "note_count": r.get::<_, i64>(6)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut tag_stmt = db.prepare(
        "SELECT t.id, t.name, COUNT(n.id) AS note_count
         FROM tags t
         LEFT JOIN note_tags nt ON nt.tag_id = t.id
         LEFT JOIN notes n ON n.id = nt.note_id AND n.is_trashed = 0
         GROUP BY t.id
         HAVING note_count > 0
         ORDER BY LOWER(t.name) ASC",
    )?;
    let tags: Vec<Value> = tag_stmt
        .query_map([], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "note_count": r.get::<_, i64>(2)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let (all_count, pinned_count, trashed_count): (i64, i64, i64) = db.query_row(
        "SELECT
            COALESCE(SUM(CASE WHEN is_trashed = 0 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN is_trashed = 0 AND is_pinned = 1 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN is_trashed = 1 THEN 1 ELSE 0 END), 0)
         FROM notes",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;

    Ok(json!({
        "notebooks": notebooks,
        "tags": tags,
        "counts": {
            "all": all_count,
            "pinned": pinned_count,
            "trashed": trashed_count,
        }
    }))
}

pub fn list_notes(db: &Connection, p: &ListParams) -> NotesResult<Value> {
    let limit = p.limit.unwrap_or(100).clamp(1, 500);
    let offset = p.offset.unwrap_or(0).max(0);
    let trashed = if p.trashed.unwrap_or(false) { 1 } else { 0 };

    let mut conditions = vec!["n.is_trashed = ?".to_string()];
    let mut binds: Vec<rusqlite::types::Value> = vec![trashed.into()];

    if let Some(nb_id) = p.notebook_id {
        conditions.push("n.notebook_id = ?".to_string());
        binds.push(nb_id.into());
    } else if let Some(ref nb_name) = p.notebook {
        if !nb_name.trim().is_empty() {
            conditions.push("LOWER(nb.name) = LOWER(?)".to_string());
            binds.push(nb_name.trim().to_string().into());
        }
    }
    if p.pinned == Some(true) {
        conditions.push("n.is_pinned = 1".to_string());
    }
    if let Some(tag_id) = p.tag_id {
        conditions.push(
            "EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_id = ?)"
                .to_string(),
        );
        binds.push(tag_id.into());
    } else if let Some(ref tag) = p.tag {
        if !tag.trim().is_empty() {
            conditions.push(
                "EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = n.id AND LOWER(t.name) = LOWER(?))"
                    .to_string(),
            );
            binds.push(tag.trim().to_string().into());
        }
    }

    let raw_q = p.q.as_deref().map(str::trim).unwrap_or("");
    let fts_match = if !raw_q.is_empty() && trashed == 0 {
        fts_query(raw_q)
    } else {
        None
    };

    let mut join_fts = String::new();
    let mut snippet_expr = "''".to_string();
    let order_by = if let Some(ref m) = fts_match {
        join_fts = "JOIN notes_fts ON notes_fts.rowid = n.id".to_string();
        conditions.push("notes_fts MATCH ?".to_string());
        binds.push(m.clone().into());
        snippet_expr = "snippet(notes_fts, 1, '[[H]]', '[[/H]]', '…', 22)".to_string();
        "bm25(notes_fts, 5.0, 1.0, 2.0) ASC, n.updated_at DESC"
    } else {
        if !raw_q.is_empty() {
            let pattern = format!("%{}%", raw_q.to_lowercase());
            conditions.push("(LOWER(n.title) LIKE ? OR LOWER(n.content_text) LIKE ?)".to_string());
            binds.push(pattern.clone().into());
            binds.push(pattern.into());
        }
        match p.sort.as_deref() {
            Some("created_desc") => "n.is_pinned DESC, n.created_at DESC, n.id DESC",
            Some("title_asc") => "n.is_pinned DESC, LOWER(n.title) ASC, n.id DESC",
            _ => "n.is_pinned DESC, n.updated_at DESC, n.id DESC",
        }
    };

    let where_clause = conditions.join(" AND ");
    let count_sql = format!(
        "SELECT COUNT(*) FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id {join_fts} WHERE {where_clause}"
    );
    let total: i64 = db.query_row(&count_sql, rusqlite::params_from_iter(binds.iter()), |r| {
        r.get(0)
    })?;

    let mut query_binds = binds.clone();
    query_binds.push(limit.into());
    query_binds.push(offset.into());

    let sql = format!(
        "SELECT n.id, n.notebook_id, nb.name, n.title, n.content_text, n.is_pinned, n.is_trashed,
                n.created_at, n.updated_at, n.version, {snippet_expr} AS fts_snip
         FROM notes n
         JOIN notebooks nb ON nb.id = n.notebook_id
         {join_fts}
         WHERE {where_clause}
         ORDER BY {order_by}
         LIMIT ? OFFSET ?"
    );

    let mut stmt = db.prepare(&sql)?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(query_binds.iter()), |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)? != 0,
                r.get::<_, i64>(6)? != 0,
                r.get::<_, i64>(7)?,
                r.get::<_, i64>(8)?,
                r.get::<_, i64>(9)?,
                r.get::<_, String>(10)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let ids: Vec<i64> = rows.iter().map(|r| r.0).collect();
    let mut tags_map: HashMap<i64, Vec<String>> = HashMap::new();
    let mut att_map: HashMap<i64, (i64, i64, Option<String>)> = HashMap::new();

    if !ids.is_empty() {
        let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let tag_sql = format!(
            "SELECT nt.note_id, t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
             WHERE nt.note_id IN ({placeholders}) ORDER BY LOWER(t.name) ASC"
        );
        let mut tstmt = db.prepare(&tag_sql)?;
        let mut trows = tstmt.query(rusqlite::params_from_iter(ids.iter()))?;
        while let Some(r) = trows.next()? {
            tags_map
                .entry(r.get::<_, i64>(0)?)
                .or_default()
                .push(r.get::<_, String>(1)?);
        }

        let att_sql = format!(
            "SELECT note_id, id, mime FROM note_attachments
             WHERE note_id IN ({placeholders}) ORDER BY created_at ASC, id ASC"
        );
        let mut astmt = db.prepare(&att_sql)?;
        let mut arows = astmt.query(rusqlite::params_from_iter(ids.iter()))?;
        while let Some(r) = arows.next()? {
            let note_id: i64 = r.get(0)?;
            let att_id: String = r.get(1)?;
            let mime: String = r.get(2)?;
            let entry = att_map.entry(note_id).or_insert((0, 0, None));
            entry.0 += 1;
            if mime == "application/pdf" {
                entry.1 += 1;
            }
            if entry.2.is_none()
                && matches!(
                    mime.as_str(),
                    "image/png" | "image/jpeg" | "image/webp" | "image/gif"
                )
            {
                entry.2 = Some(format!("/notes/api/attachments/{att_id}"));
            }
        }
    }

    let notes: Vec<Value> = rows
        .into_iter()
        .map(
            |(
                id,
                notebook_id,
                notebook_name,
                title,
                content_text,
                is_pinned,
                is_trashed,
                created_at,
                updated_at,
                version,
                fts_snip,
            )| {
                let snippet = if !fts_snip.trim().is_empty() {
                    fts_snip
                } else {
                    snippet_from_text(&content_text, 160)
                };
                let (attachment_count, pdf_count, thumbnail_url) =
                    att_map.remove(&id).unwrap_or((0, 0, None));
                json!({
                    "id": id,
                    "notebook_id": notebook_id,
                    "notebook_name": notebook_name,
                    "title": title,
                    "snippet": snippet,
                    "tags": tags_map.remove(&id).unwrap_or_default(),
                    "is_pinned": is_pinned,
                    "is_trashed": is_trashed,
                    "created_at": created_at,
                    "updated_at": updated_at,
                    "version": version,
                    "attachment_count": attachment_count,
                    "pdf_count": pdf_count,
                    "thumbnail_url": thumbnail_url,
                })
            },
        )
        .collect();

    Ok(json!({
        "notes": notes,
        "total": total,
        "limit": limit,
        "offset": offset,
    }))
}

pub fn get_note(db: &Connection, id: i64) -> NotesResult<Value> {
    let row = db
        .query_row(
            "SELECT n.id, n.guid, n.notebook_id, nb.name, n.title, n.content_html, n.content_md,
                    n.content_text, n.source_url, n.is_pinned, n.is_trashed, n.created_at,
                    n.updated_at, n.version
             FROM notes n
             JOIN notebooks nb ON nb.id = n.notebook_id
             WHERE n.id = ?",
            [id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, i64>(9)? != 0,
                    r.get::<_, i64>(10)? != 0,
                    r.get::<_, i64>(11)?,
                    r.get::<_, i64>(12)?,
                    r.get::<_, i64>(13)?,
                ))
            },
        )
        .optional()?;
    let Some((
        id,
        guid,
        notebook_id,
        notebook_name,
        title,
        content_html,
        content_md,
        content_text,
        source_url,
        is_pinned,
        is_trashed,
        created_at,
        updated_at,
        version,
    )) = row
    else {
        return Err(NotesError::NotFound(format!("Unknown note {id}")));
    };

    let tags = note_tags_for(db, id)?;
    let attachments = attachments_for(db, id)?;

    Ok(json!({
        "id": id,
        "guid": guid,
        "notebook_id": notebook_id,
        "notebook_name": notebook_name,
        "title": title,
        "content_html": content_html,
        "content_md": content_md,
        "content_text": content_text,
        "body": content_text,
        "source_url": source_url,
        "tags": tags,
        "attachments": attachments,
        "is_pinned": is_pinned,
        "is_trashed": is_trashed,
        "created_at": created_at,
        "updated_at": updated_at,
        "version": version,
    }))
}

pub fn create_note(db: &mut Connection, input: CreateNoteInput) -> NotesResult<Value> {
    let title = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Untitled note");
    if title.len() > MAX_TITLE_BYTES {
        return Err(NotesError::BadRequest("Note title is too long".into()));
    }

    let (raw_html, content_md) = match (input.content_html, input.content_md, input.body) {
        (Some(html), md, _) => (html, md.unwrap_or_default()),
        (None, Some(md), _) => (text_to_html(&md), md),
        (None, None, Some(body)) => (text_to_html(&body), body),
        (None, None, None) => (String::new(), String::new()),
    };
    if raw_html.len() > MAX_CONTENT_BYTES || content_md.len() > MAX_CONTENT_BYTES {
        return Err(NotesError::BadRequest("Note body is too large".into()));
    }
    let content_html = sanitize_html(&raw_html);
    let content_text = html_to_text(&content_html);

    let tx = db.transaction()?;
    // A mobile draft may be submitted again after its first response was lost.
    let guid = if let Some(client_id) = input.client_id {
        let guid = Uuid::parse_str(&client_id)
            .map_err(|_| NotesError::BadRequest("Invalid note client ID".into()))?
            .to_string();
        let existing: Option<i64> = tx
            .query_row("SELECT id FROM notes WHERE guid = ?", [&guid], |r| r.get(0))
            .optional()?;
        if let Some(id) = existing {
            return get_note(&tx, id);
        }
        guid
    } else {
        Uuid::new_v4().to_string()
    };
    let notebook_id = if let Some(nb_id) = input.notebook_id {
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM notebooks WHERE id = ?)",
            [nb_id],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(NotesError::BadRequest(format!("Unknown notebook {nb_id}")));
        }
        nb_id
    } else if let Some(ref name) = input.notebook {
        ensure_notebook(&tx, name, None)?
    } else {
        default_notebook_id(&tx)?
    };

    let now = now_unix();
    tx.execute(
        "INSERT INTO notes(guid, notebook_id, title, content_html, content_md, content_text, source_url, is_pinned, is_trashed, created_at, updated_at, version)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1)",
        params![
            guid,
            notebook_id,
            title,
            content_html,
            content_md,
            content_text,
            input.source_url,
            if input.is_pinned.unwrap_or(false) { 1 } else { 0 },
            now,
            now
        ],
    )?;
    let id = tx.last_insert_rowid();
    if let Some(tags) = input.tags {
        set_note_tags(&tx, id, &tags)?;
    }
    sync_note_fts(&tx, id)?;
    tx.commit()?;
    get_note(db, id)
}

pub fn update_note(db: &mut Connection, id: i64, input: UpdateNoteInput) -> NotesResult<Value> {
    let tx = db.transaction()?;
    let existing = tx
        .query_row(
            "SELECT notebook_id, title, content_html, content_md, content_text, source_url, is_pinned, is_trashed, version
             FROM notes WHERE id = ?",
            [id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, i64>(6)? != 0,
                    r.get::<_, i64>(7)? != 0,
                    r.get::<_, i64>(8)?,
                ))
            },
        )
        .optional()?;
    let Some((
        mut notebook_id,
        mut title,
        mut content_html,
        mut content_md,
        mut content_text,
        mut source_url,
        mut is_pinned,
        mut is_trashed,
        version,
    )) = existing
    else {
        return Err(NotesError::NotFound(format!("Unknown note {id}")));
    };

    if let Some(expected) = input.version {
        if expected != version {
            return Err(NotesError::Conflict(
                "Note changed; reload before editing".into(),
            ));
        }
    }

    if let Some(nb_id) = input.notebook_id {
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM notebooks WHERE id = ?)",
            [nb_id],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(NotesError::BadRequest(format!("Unknown notebook {nb_id}")));
        }
        notebook_id = nb_id;
    } else if let Some(ref name) = input.notebook {
        notebook_id = ensure_notebook(&tx, name, None)?;
    }

    if let Some(t) = input.title {
        let trimmed = t.trim();
        if trimmed.is_empty() || trimmed.len() > MAX_TITLE_BYTES {
            return Err(NotesError::BadRequest("Invalid note title".into()));
        }
        title = trimmed.to_string();
    }

    if let Some(html) = input.content_html {
        if html.len() > MAX_CONTENT_BYTES {
            return Err(NotesError::BadRequest("Note body is too large".into()));
        }
        content_html = sanitize_html(&html);
        content_text = html_to_text(&content_html);
        if let Some(md) = input.content_md {
            if md.len() > MAX_CONTENT_BYTES {
                return Err(NotesError::BadRequest("Note markdown is too large".into()));
            }
            content_md = md;
        }
    } else if let Some(md) = input.content_md {
        if md.len() > MAX_CONTENT_BYTES {
            return Err(NotesError::BadRequest("Note markdown is too large".into()));
        }
        content_html = sanitize_html(&text_to_html(&md));
        content_text = html_to_text(&content_html);
        content_md = md;
    } else if let Some(body) = input.body {
        if body.len() > MAX_CONTENT_BYTES {
            return Err(NotesError::BadRequest("Note body is too large".into()));
        }
        content_html = sanitize_html(&text_to_html(&body));
        content_text = html_to_text(&content_html);
        content_md = body;
    }

    if let Some(src) = input.source_url {
        source_url = src;
    }
    if let Some(p) = input.is_pinned {
        is_pinned = p;
    }
    if let Some(tr) = input.is_trashed {
        is_trashed = tr;
    }

    let now = now_unix();
    tx.execute(
        "UPDATE notes
         SET notebook_id = ?, title = ?, content_html = ?, content_md = ?, content_text = ?,
             source_url = ?, is_pinned = ?, is_trashed = ?, updated_at = ?, version = version + 1
         WHERE id = ?",
        params![
            notebook_id,
            title,
            content_html,
            content_md,
            content_text,
            source_url,
            if is_pinned { 1 } else { 0 },
            if is_trashed { 1 } else { 0 },
            now,
            id
        ],
    )?;

    if let Some(tags) = input.tags {
        set_note_tags(&tx, id, &tags)?;
    }
    sync_note_fts(&tx, id)?;
    tx.commit()?;
    get_note(db, id)
}

pub fn delete_note(
    db: &mut Connection,
    assets_dir: &Path,
    id: i64,
    expected_version: Option<i64>,
    permanent: bool,
) -> NotesResult<Value> {
    let tx = db.transaction()?;
    let existing: Option<(i64, i64)> = tx
        .query_row(
            "SELECT version, is_trashed FROM notes WHERE id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((version, _is_trashed)) = existing else {
        return Err(NotesError::NotFound(format!("Unknown note {id}")));
    };
    if let Some(expected) = expected_version {
        if expected != version {
            return Err(NotesError::Conflict(
                "Note changed; reload before deleting".into(),
            ));
        }
    }

    let mut orphan_candidates = Vec::new();
    if permanent {
        let mut stmt = tx.prepare("SELECT sha256 FROM note_attachments WHERE note_id = ?")?;
        orphan_candidates = stmt
            .query_map([id], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        tx.execute("DELETE FROM notes_fts WHERE rowid = ?", [id])?;
        tx.execute("DELETE FROM notes WHERE id = ?", [id])?;
    } else {
        tx.execute(
            "UPDATE notes SET is_trashed = 1, is_pinned = 0, updated_at = ?, version = version + 1 WHERE id = ?",
            params![now_unix(), id],
        )?;
        tx.execute("DELETE FROM notes_fts WHERE rowid = ?", [id])?;
    }
    tx.commit()?;
    if !orphan_candidates.is_empty() {
        cleanup_unused_blobs(db, assets_dir, &orphan_candidates);
    }
    Ok(json!({ "id": id, "deleted": true, "permanent": permanent }))
}

pub fn empty_trash(db: &mut Connection, assets_dir: &Path) -> NotesResult<Value> {
    let tx = db.transaction()?;
    let mut stmt = tx.prepare(
        "SELECT a.sha256 FROM note_attachments a JOIN notes n ON n.id = a.note_id WHERE n.is_trashed = 1",
    )?;
    let hashes: Vec<String> = stmt
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);

    let mut id_stmt = tx.prepare("SELECT id FROM notes WHERE is_trashed = 1")?;
    let ids: Vec<i64> = id_stmt
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(id_stmt);

    for id in &ids {
        tx.execute("DELETE FROM notes_fts WHERE rowid = ?", [id])?;
    }
    let deleted = tx.execute("DELETE FROM notes WHERE is_trashed = 1", [])?;
    tx.commit()?;
    if !hashes.is_empty() {
        cleanup_unused_blobs(db, assets_dir, &hashes);
    }
    Ok(json!({ "deleted": deleted }))
}

pub fn create_notebook(db: &mut Connection, name: &str, stack: Option<&str>) -> NotesResult<Value> {
    let name = name.trim();
    if name.is_empty() || name.len() > 255 {
        return Err(NotesError::BadRequest("Invalid notebook name".into()));
    }
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM notebooks WHERE LOWER(name) = LOWER(?))",
        [name],
        |r| r.get(0),
    )?;
    if exists {
        return Err(NotesError::Conflict("Notebook already exists".into()));
    }
    let now = now_unix();
    db.execute(
        "INSERT INTO notebooks(name, stack, sort_order, created_at, updated_at) VALUES(?, ?, 0, ?, ?)",
        params![name, stack.map(str::trim).filter(|s| !s.is_empty()), now, now],
    )?;
    let id = db.last_insert_rowid();
    Ok(json!({
        "id": id,
        "name": name,
        "stack": stack,
        "sort_order": 0,
        "created_at": now,
        "updated_at": now,
        "note_count": 0
    }))
}

pub fn update_notebook(
    db: &mut Connection,
    id: i64,
    name: Option<&str>,
    stack: Option<Option<&str>>,
) -> NotesResult<Value> {
    let existing: Option<(String, Option<String>)> = db
        .query_row(
            "SELECT name, stack FROM notebooks WHERE id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((mut current_name, mut current_stack)) = existing else {
        return Err(NotesError::NotFound(format!("Unknown notebook {id}")));
    };
    if let Some(n) = name {
        let trimmed = n.trim();
        if trimmed.is_empty() || trimmed.len() > 255 {
            return Err(NotesError::BadRequest("Invalid notebook name".into()));
        }
        let clash: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM notebooks WHERE LOWER(name) = LOWER(?) AND id != ?)",
            params![trimmed, id],
            |r| r.get(0),
        )?;
        if clash {
            return Err(NotesError::Conflict("Notebook name already in use".into()));
        }
        current_name = trimmed.to_string();
    }
    if let Some(s) = stack {
        current_stack = s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    }
    let now = now_unix();
    db.execute(
        "UPDATE notebooks SET name = ?, stack = ?, updated_at = ? WHERE id = ?",
        params![current_name, current_stack, now, id],
    )?;
    Ok(json!({
        "id": id,
        "name": current_name,
        "stack": current_stack,
        "updated_at": now
    }))
}

pub fn delete_notebook(db: &mut Connection, id: i64, move_to: Option<i64>) -> NotesResult<Value> {
    let tx = db.transaction()?;
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM notebooks WHERE id = ?)",
        [id],
        |r| r.get(0),
    )?;
    if !exists {
        return Err(NotesError::NotFound(format!("Unknown notebook {id}")));
    }
    let count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM notes WHERE notebook_id = ?",
        [id],
        |r| r.get(0),
    )?;
    if count > 0 {
        let Some(target) = move_to else {
            return Err(NotesError::Conflict(
                "Notebook still contains notes; move them or specify move_to_notebook_id".into(),
            ));
        };
        if target == id {
            return Err(NotesError::BadRequest(
                "Target notebook must be different".into(),
            ));
        }
        let target_exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM notebooks WHERE id = ?)",
            [target],
            |r| r.get(0),
        )?;
        if !target_exists {
            return Err(NotesError::BadRequest(format!(
                "Unknown target notebook {target}"
            )));
        }
        tx.execute(
            "UPDATE notes SET notebook_id = ?, updated_at = ? WHERE notebook_id = ?",
            params![target, now_unix(), id],
        )?;
    }
    tx.execute("DELETE FROM notebooks WHERE id = ?", [id])?;
    tx.commit()?;
    Ok(json!({ "id": id, "deleted": true }))
}

pub fn add_attachment(
    db: &mut Connection,
    assets_dir: &Path,
    note_id: i64,
    filename: &str,
    mime: &str,
    bytes: &[u8],
    width: Option<i64>,
    height: Option<i64>,
) -> NotesResult<AttachmentMeta> {
    if bytes.is_empty() || bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err(NotesError::BadRequest(
            "Attachment is empty or exceeds 64 MiB limit".into(),
        ));
    }
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM notes WHERE id = ?)",
        [note_id],
        |r| r.get(0),
    )?;
    if !exists {
        return Err(NotesError::NotFound(format!("Unknown note {note_id}")));
    }
    let clean_name = Path::new(filename)
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("attachment")
        .chars()
        .filter(|c| !c.is_control())
        .take(240)
        .collect::<String>();
    let clean_mime = mime.trim().to_ascii_lowercase();
    let mime_val = if clean_mime.is_empty() || clean_mime.len() > 120 {
        "application/octet-stream".to_string()
    } else {
        clean_mime
    };

    let (sha256, rel_path) = store_blob(assets_dir, bytes)?;
    let att_id = Uuid::new_v4().to_string();
    let now = now_unix();
    db.execute(
        "INSERT INTO note_attachments(id, note_id, filename, mime, size_bytes, sha256, rel_path, width, height, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params![
            att_id,
            note_id,
            clean_name,
            mime_val,
            bytes.len() as i64,
            sha256,
            rel_path,
            width,
            height,
            now
        ],
    )?;
    db.execute(
        "UPDATE notes SET updated_at = ?, version = version + 1 WHERE id = ?",
        params![now, note_id],
    )?;

    Ok(AttachmentMeta {
        url: format!("/notes/api/attachments/{att_id}"),
        id: att_id,
        note_id,
        filename: clean_name,
        mime: mime_val,
        size_bytes: bytes.len() as i64,
        sha256,
        rel_path,
        width,
        height,
        created_at: now,
    })
}

pub fn get_attachment(
    db: &Connection,
    assets_dir: &Path,
    att_id: &str,
) -> NotesResult<(AttachmentMeta, PathBuf)> {
    let row = db
        .query_row(
            "SELECT id, note_id, filename, mime, size_bytes, sha256, rel_path, width, height, created_at
             FROM note_attachments WHERE id = ?",
            [att_id],
            |r| {
                let id: String = r.get(0)?;
                Ok(AttachmentMeta {
                    url: format!("/notes/api/attachments/{id}"),
                    id,
                    note_id: r.get(1)?,
                    filename: r.get(2)?,
                    mime: r.get(3)?,
                    size_bytes: r.get(4)?,
                    sha256: r.get(5)?,
                    rel_path: r.get(6)?,
                    width: r.get(7)?,
                    height: r.get(8)?,
                    created_at: r.get(9)?,
                })
            },
        )
        .optional()?;
    let Some(meta) = row else {
        return Err(NotesError::NotFound("Unknown attachment".into()));
    };
    let path = resolve_blob_path(assets_dir, &meta.rel_path)
        .map_err(|e| NotesError::Internal(anyhow!(e)))?;
    if !path.is_file() {
        return Err(NotesError::NotFound(
            "Attachment file missing from storage".into(),
        ));
    }
    Ok((meta, path))
}

pub fn delete_attachment(
    db: &mut Connection,
    assets_dir: &Path,
    att_id: &str,
) -> NotesResult<Value> {
    let tx = db.transaction()?;
    let existing: Option<(i64, String)> = tx
        .query_row(
            "SELECT note_id, sha256 FROM note_attachments WHERE id = ?",
            [att_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((note_id, sha256)) = existing else {
        return Err(NotesError::NotFound("Unknown attachment".into()));
    };
    tx.execute("DELETE FROM note_attachments WHERE id = ?", [att_id])?;
    tx.execute(
        "UPDATE notes SET updated_at = ?, version = version + 1 WHERE id = ?",
        params![now_unix(), note_id],
    )?;
    tx.commit()?;
    cleanup_unused_blobs(db, assets_dir, &[sha256]);
    Ok(json!({ "id": att_id, "deleted": true }))
}
