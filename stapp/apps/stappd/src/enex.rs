//! Streaming Evernote `.enex` importer: decodes resources directly to the NAS
//! blob store, converts ENML to sanitized HTML, preserves tags & timestamps,
//! and indexes everything into SQLite FTS5.
use crate::notes_store::{
    ensure_notebook, escape_html, html_to_text, now_unix, sanitize_html, set_note_tags, store_blob,
    sync_note_fts, NotesError, NotesResult,
};
use anyhow::{Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::NaiveDateTime;
use md5::Md5;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Debug, Default, Serialize)]
pub struct ImportSummary {
    pub files_processed: usize,
    pub notebooks_touched: Vec<String>,
    pub notes_imported: usize,
    pub notes_skipped: usize,
    pub attachments_imported: usize,
    pub bytes_written: u64,
    pub errors: Vec<String>,
}

struct ParsedResource {
    att_id: String,
    md5_hex: String,
    sha256: String,
    rel_path: String,
    filename: String,
    mime: String,
    size_bytes: i64,
    width: Option<i64>,
    height: Option<i64>,
}

#[derive(Default)]
struct RawNote {
    title: String,
    content: String,
    created: String,
    updated: String,
    source_url: Option<String>,
    tags: Vec<String>,
    resources: Vec<RawResource>,
}

#[derive(Default)]
struct RawResource {
    data_b64: String,
    mime: String,
    width: Option<i64>,
    height: Option<i64>,
    filename: Option<String>,
}

fn parse_evernote_time(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    NaiveDateTime::parse_from_str(s, "%Y%m%dT%H%M%SZ")
        .or_else(|_| NaiveDateTime::parse_from_str(s, "%Y%m%dT%H%M%S"))
        .ok()
        .map(|dt| dt.and_utc().timestamp())
}

fn ext_for_mime(mime: &str) -> &'static str {
    match mime.to_ascii_lowercase().as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        "application/pdf" => "pdf",
        "text/plain" => "txt",
        "text/html" => "html",
        "audio/mpeg" => "mp3",
        "audio/wav" => "wav",
        "video/mp4" => "mp4",
        _ => "bin",
    }
}

fn decode_base64_relaxed(raw: &str) -> Result<Vec<u8>> {
    let cleaned: Vec<u8> = raw.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    STANDARD
        .decode(&cleaned)
        .context("Decode base64 resource data")
}

fn attr_val(e: &BytesStart<'_>, name: &[u8]) -> Option<String> {
    for attr in e.attributes().flatten() {
        if attr.key.as_ref().eq_ignore_ascii_case(name) {
            if let Ok(val) = attr.unescape_value() {
                return Some(val.into_owned());
            }
        }
    }
    None
}

fn render_en_media(e: &BytesStart<'_>, by_md5: &HashMap<String, &ParsedResource>) -> String {
    let hash = attr_val(e, b"hash")
        .map(|h| h.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let Some(res) = by_md5.get(&hash) else {
        return String::new();
    };
    let url = format!("/notes/api/attachments/{}", res.att_id);
    if res.mime.starts_with("image/") {
        let mut attrs = format!(
            "src=\"{}\" alt=\"{}\"",
            escape_html(&url),
            escape_html(&res.filename)
        );
        if let Some(w) = attr_val(e, b"width").filter(|v| v.chars().all(|c| c.is_ascii_digit())) {
            attrs.push_str(&format!(" width=\"{w}\""));
        } else if let Some(w) = res.width {
            if w > 0 {
                attrs.push_str(&format!(" width=\"{w}\""));
            }
        }
        format!("<img {attrs} />")
    } else {
        format!(
            "<p class=\"st-attachment-embed\" data-attachment-id=\"{}\"><a href=\"{}\" data-attachment-id=\"{}\" target=\"_blank\" rel=\"noopener noreferrer\">{}</a></p>",
            escape_html(&res.att_id),
            escape_html(&url),
            escape_html(&res.att_id),
            escape_html(&res.filename)
        )
    }
}

fn write_open_tag(out: &mut String, name: &str, e: &BytesStart<'_>, self_closing: bool) {
    out.push('<');
    out.push_str(name);
    for attr in e.attributes().flatten() {
        let key = String::from_utf8_lossy(attr.key.as_ref()).to_ascii_lowercase();
        if matches!(
            key.as_str(),
            "href" | "src" | "alt" | "title" | "width" | "height" | "colspan" | "rowspan"
        ) {
            if let Ok(val) = attr.unescape_value() {
                out.push(' ');
                out.push_str(&key);
                out.push_str("=\"");
                out.push_str(&escape_html(&val));
                out.push('"');
            }
        }
    }
    if self_closing {
        out.push_str(" />");
    } else {
        out.push('>');
    }
}

fn enml_to_html(enml: &str, resources: &[ParsedResource]) -> String {
    let by_md5: HashMap<String, &ParsedResource> =
        resources.iter().map(|r| (r.md5_hex.clone(), r)).collect();

    let mut reader = Reader::from_str(enml);
    reader.config_mut().check_end_names = false;
    reader.config_mut().trim_text(false);

    let mut out = String::with_capacity(enml.len().min(131_072));
    let mut skip_depth: usize = 0;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if skip_depth > 0 {
                    skip_depth += 1;
                    continue;
                }
                match name.as_str() {
                    "en-note" => {}
                    "script" | "style" => {
                        skip_depth = 1;
                    }
                    "en-crypt" => {
                        skip_depth = 1;
                        out.push_str("<p><em>[Encrypted Evernote block]</em></p>");
                    }
                    "en-media" => {
                        out.push_str(&render_en_media(&e, &by_md5));
                    }
                    "en-todo" => {
                        let checked = attr_val(&e, b"checked")
                            .is_some_and(|v| v.eq_ignore_ascii_case("true"));
                        if checked {
                            out.push_str("<input type=\"checkbox\" checked disabled /> ");
                        } else {
                            out.push_str("<input type=\"checkbox\" disabled /> ");
                        }
                    }
                    _ => write_open_tag(&mut out, &name, &e, false),
                }
            }
            Ok(Event::Empty(e)) => {
                if skip_depth > 0 {
                    continue;
                }
                let name = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                match name.as_str() {
                    "en-note" | "script" | "style" => {}
                    "en-crypt" => out.push_str("<p><em>[Encrypted Evernote block]</em></p>"),
                    "en-media" => out.push_str(&render_en_media(&e, &by_md5)),
                    "en-todo" => {
                        let checked = attr_val(&e, b"checked")
                            .is_some_and(|v| v.eq_ignore_ascii_case("true"));
                        if checked {
                            out.push_str("<input type=\"checkbox\" checked disabled /> ");
                        } else {
                            out.push_str("<input type=\"checkbox\" disabled /> ");
                        }
                    }
                    _ => write_open_tag(&mut out, &name, &e, true),
                }
            }
            Ok(Event::End(e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if skip_depth > 0 {
                    skip_depth -= 1;
                    continue;
                }
                if !matches!(
                    name.as_str(),
                    "en-note" | "en-media" | "en-todo" | "en-crypt" | "script" | "style"
                ) {
                    out.push_str("</");
                    out.push_str(&name);
                    out.push('>');
                }
            }
            Ok(Event::Text(e)) => {
                if skip_depth == 0 {
                    if let Ok(t) = e.unescape() {
                        out.push_str(&escape_html(&t));
                    }
                }
            }
            Ok(Event::CData(e)) => {
                if skip_depth == 0 {
                    let t = String::from_utf8_lossy(e.as_ref());
                    out.push_str(&escape_html(&t));
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }

    sanitize_html(&out)
}

fn import_single_note(
    db: &mut Connection,
    assets_dir: &Path,
    notebook_id: i64,
    notebook_name: &str,
    raw: RawNote,
    summary: &mut ImportSummary,
) -> Result<()> {
    let title = {
        let t = raw.title.trim();
        if t.is_empty() {
            "Untitled note".to_string()
        } else {
            t.chars().take(1000).collect()
        }
    };
    let created_at = parse_evernote_time(&raw.created).unwrap_or_else(now_unix);
    let updated_at = parse_evernote_time(&raw.updated).unwrap_or(created_at);

    // Deterministic guid for idempotent re-imports
    let mut guid_hash = Sha256::new();
    guid_hash.update(notebook_name.as_bytes());
    guid_hash.update(b"|");
    guid_hash.update(title.as_bytes());
    guid_hash.update(b"|");
    guid_hash.update(created_at.to_string().as_bytes());
    guid_hash.update(b"|");
    guid_hash.update(raw.content.as_bytes());
    let guid = format!("enex:{}", hex::encode(guid_hash.finalize()));

    let exists: Option<i64> = db
        .query_row("SELECT id FROM notes WHERE guid = ?", [&guid], |r| r.get(0))
        .optional()?;
    if exists.is_some() {
        summary.notes_skipped += 1;
        return Ok(());
    }

    let mut parsed_resources = Vec::with_capacity(raw.resources.len());
    for (idx, res) in raw.resources.into_iter().enumerate() {
        if res.data_b64.trim().is_empty() {
            continue;
        }
        let bytes = match decode_base64_relaxed(&res.data_b64) {
            Ok(b) if !b.is_empty() => b,
            Ok(_) => continue,
            Err(err) => {
                summary
                    .errors
                    .push(format!("Resource decode failed in note '{title}': {err}"));
                continue;
            }
        };
        let mut md5_h = Md5::new();
        md5_h.update(&bytes);
        let md5_hex = hex::encode(md5_h.finalize());

        let mime = {
            let m = res.mime.trim().to_ascii_lowercase();
            if m.is_empty() {
                "application/octet-stream".to_string()
            } else {
                m
            }
        };
        let filename = res
            .filename
            .as_deref()
            .and_then(|f| Path::new(f).file_name().and_then(|n| n.to_str()))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                s.chars()
                    .filter(|c| !c.is_control())
                    .take(240)
                    .collect::<String>()
            })
            .unwrap_or_else(|| format!("attachment-{}.{}", idx + 1, ext_for_mime(&mime)));

        let (sha256, rel_path) = store_blob(assets_dir, &bytes)?;
        summary.bytes_written += bytes.len() as u64;
        parsed_resources.push(ParsedResource {
            att_id: Uuid::new_v4().to_string(),
            md5_hex,
            sha256,
            rel_path,
            filename,
            mime,
            size_bytes: bytes.len() as i64,
            width: res.width,
            height: res.height,
        });
    }

    let content_html = enml_to_html(&raw.content, &parsed_resources);
    let content_text = html_to_text(&content_html);

    let tx = db.transaction()?;
    tx.execute(
        "INSERT INTO notes(guid, notebook_id, title, content_html, content_md, content_text, source_url, is_pinned, is_trashed, created_at, updated_at, version)
         VALUES(?, ?, ?, ?, '', ?, ?, 0, 0, ?, ?, 1)",
        params![
            guid,
            notebook_id,
            title,
            content_html,
            content_text,
            raw.source_url,
            created_at,
            updated_at
        ],
    )?;
    let note_id = tx.last_insert_rowid();

    if !raw.tags.is_empty() {
        set_note_tags(&tx, note_id, &raw.tags).map_err(|e| anyhow::anyhow!("{e}"))?;
    }
    for res in &parsed_resources {
        tx.execute(
            "INSERT INTO note_attachments(id, note_id, filename, mime, size_bytes, sha256, rel_path, width, height, created_at)
             VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                res.att_id,
                note_id,
                res.filename,
                res.mime,
                res.size_bytes,
                res.sha256,
                res.rel_path,
                res.width,
                res.height,
                created_at
            ],
        )?;
    }
    sync_note_fts(&tx, note_id)?;
    tx.commit()?;

    summary.notes_imported += 1;
    summary.attachments_imported += parsed_resources.len();
    Ok(())
}

pub fn import_enex_file(
    db: &mut Connection,
    assets_dir: &Path,
    path: &Path,
    notebook_override: Option<&str>,
) -> NotesResult<ImportSummary> {
    let file = File::open(path)
        .with_context(|| format!("Open ENEX file {}", path.display()))
        .map_err(|e| NotesError::BadRequest(e.to_string()))?;

    let notebook_name = notebook_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            path.file_name()
                .and_then(|n| n.to_str())
                .map(|n| {
                    n.strip_suffix(".enex")
                        .or_else(|| n.strip_suffix(".ENEX"))
                        .unwrap_or(n)
                })
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Imported")
                .to_string()
        });

    let notebook_id = ensure_notebook(db, &notebook_name, None)?;
    let mut summary = ImportSummary {
        files_processed: 1,
        notebooks_touched: vec![notebook_name.clone()],
        ..Default::default()
    };

    let mut reader = Reader::from_reader(BufReader::with_capacity(256 * 1024, file));
    reader.config_mut().trim_text(false);
    let mut buf = Vec::with_capacity(64 * 1024);

    let mut current_note: Option<RawNote> = None;
    let mut current_res: Option<RawResource> = None;
    let mut path_stack: Vec<String> = Vec::new();
    let mut text_buf = String::new();

    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                path_stack.push(tag.clone());
                text_buf.clear();
                if tag == "note" && current_note.is_none() {
                    current_note = Some(RawNote::default());
                } else if tag == "resource" && current_note.is_some() && current_res.is_none() {
                    current_res = Some(RawResource::default());
                }
            }
            Ok(Event::Text(e)) => {
                if current_note.is_some() {
                    if let Ok(t) = e.unescape() {
                        text_buf.push_str(&t);
                    }
                }
            }
            Ok(Event::CData(e)) => {
                if current_note.is_some() {
                    text_buf.push_str(&String::from_utf8_lossy(e.as_ref()));
                }
            }
            Ok(Event::End(e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                let parent = path_stack
                    .len()
                    .checked_sub(2)
                    .and_then(|i| path_stack.get(i))
                    .map(String::as_str);

                if let Some(res) = current_res.as_mut() {
                    match (parent, tag.as_str()) {
                        (Some("resource"), "data") => {
                            res.data_b64 = std::mem::take(&mut text_buf);
                        }
                        (Some("resource"), "mime") => {
                            res.mime = std::mem::take(&mut text_buf).trim().to_string();
                        }
                        (Some("resource"), "width") => {
                            res.width = text_buf.trim().parse::<i64>().ok();
                            text_buf.clear();
                        }
                        (Some("resource"), "height") => {
                            res.height = text_buf.trim().parse::<i64>().ok();
                            text_buf.clear();
                        }
                        (Some("resource-attributes"), "file-name") => {
                            let name = text_buf.trim().to_string();
                            if !name.is_empty() {
                                res.filename = Some(name);
                            }
                            text_buf.clear();
                        }
                        _ => {}
                    }
                    if tag == "resource" {
                        if let (Some(note), Some(finished)) =
                            (current_note.as_mut(), current_res.take())
                        {
                            note.resources.push(finished);
                        }
                    }
                } else if let Some(note) = current_note.as_mut() {
                    match (parent, tag.as_str()) {
                        (Some("note"), "title") => {
                            note.title = std::mem::take(&mut text_buf);
                        }
                        (Some("note"), "content") => {
                            note.content = std::mem::take(&mut text_buf);
                        }
                        (Some("note"), "created") => {
                            note.created = std::mem::take(&mut text_buf);
                        }
                        (Some("note"), "updated") => {
                            note.updated = std::mem::take(&mut text_buf);
                        }
                        (Some("note"), "tag") => {
                            let t = text_buf.trim().to_string();
                            if !t.is_empty() {
                                note.tags.push(t);
                            }
                            text_buf.clear();
                        }
                        (Some("note-attributes"), "source-url") => {
                            let u = text_buf.trim().to_string();
                            if !u.is_empty() {
                                note.source_url = Some(u);
                            }
                            text_buf.clear();
                        }
                        _ => {}
                    }
                    if tag == "note" {
                        if let Some(finished) = current_note.take() {
                            if let Err(err) = import_single_note(
                                db,
                                assets_dir,
                                notebook_id,
                                &notebook_name,
                                finished,
                                &mut summary,
                            ) {
                                summary.errors.push(format!("Note import error: {err:#}"));
                            }
                        }
                    }
                }
                path_stack.pop();
            }
            Ok(Event::Eof) => break,
            Err(err) => {
                return Err(NotesError::BadRequest(format!(
                    "Malformed ENEX XML near byte {}: {err}",
                    reader.buffer_position()
                )));
            }
            _ => {}
        }
    }

    Ok(summary)
}

pub fn import_enex_path(
    db: &mut Connection,
    assets_dir: &Path,
    path: &Path,
    notebook_override: Option<&str>,
) -> NotesResult<ImportSummary> {
    if path.is_file() {
        return import_enex_file(db, assets_dir, path, notebook_override);
    }
    if !path.is_dir() {
        return Err(NotesError::BadRequest(format!(
            "Path does not exist: {}",
            path.display()
        )));
    }
    let mut files: Vec<PathBuf> = fs::read_dir(path)
        .with_context(|| format!("Read directory {}", path.display()))
        .map_err(|e| NotesError::BadRequest(e.to_string()))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.to_ascii_lowercase().ends_with(".enex"))
        })
        .collect();
    files.sort();
    if files.is_empty() {
        return Err(NotesError::BadRequest(format!(
            "No .enex files found in {}",
            path.display()
        )));
    }

    let mut total = ImportSummary::default();
    for file in files {
        let part = import_enex_file(db, assets_dir, &file, notebook_override)?;
        total.files_processed += part.files_processed;
        for nb in part.notebooks_touched {
            if !total.notebooks_touched.contains(&nb) {
                total.notebooks_touched.push(nb);
            }
        }
        total.notes_imported += part.notes_imported;
        total.notes_skipped += part.notes_skipped;
        total.attachments_imported += part.attachments_imported;
        total.bytes_written += part.bytes_written;
        total.errors.extend(part.errors);
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes_store::{
        add_attachment, create_note, delete_note, get_attachment, get_note, list_notes, sidebar,
        update_note, CreateNoteInput, ListParams, NotesError, UpdateNoteInput,
    };
    use crate::store::Store;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("st-notes-test-{name}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn notes_crud_fts_and_blob_cleanup() {
        let dir = temp_dir("crud");
        let mut store = Store::open(&dir, dir.join("projects")).unwrap();
        let created = create_note(
            &mut store.db,
            CreateNoteInput {
                title: Some("Boiler maintenance".into()),
                notebook: Some("Household".into()),
                content_html: Some(
                    "<p>Check pressure gauge at <b>1.5 bar</b></p><script>alert(1)</script>".into(),
                ),
                tags: Some(vec!["home".into(), "plumbing".into()]),
                ..Default::default()
            },
        )
        .unwrap();
        let id = created["id"].as_i64().unwrap();
        assert_eq!(created["version"].as_i64(), Some(1));
        assert!(!created["content_html"]
            .as_str()
            .unwrap()
            .contains("<script>"));
        assert!(created["content_text"]
            .as_str()
            .unwrap()
            .contains("1.5 bar"));

        // FTS5 search
        let found = list_notes(
            &store.db,
            &ListParams {
                q: Some("pressure".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(found["total"].as_i64(), Some(1));
        assert_eq!(found["notes"][0]["id"].as_i64(), Some(id));

        // Optimistic concurrency conflict
        let err = update_note(
            &mut store.db,
            id,
            UpdateNoteInput {
                version: Some(99),
                title: Some("Stale".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, NotesError::Conflict(_)));

        // Attachment stored on disk + cleaned up on permanent delete
        let payload = b"\x89PNG\r\n\x1a\nfake-png-bytes";
        let att = add_attachment(
            &mut store.db,
            &store.assets_dir,
            id,
            "gauge.png",
            "image/png",
            payload,
            Some(100),
            Some(80),
        )
        .unwrap();
        let (_, blob_path) = get_attachment(&store.db, &store.assets_dir, &att.id).unwrap();
        assert!(blob_path.is_file());

        // Soft delete hides from active list & FTS, permanent delete removes blob
        delete_note(&mut store.db, &store.assets_dir, id, None, false).unwrap();
        assert_eq!(
            sidebar(&store.db).unwrap()["counts"]["trashed"].as_i64(),
            Some(1)
        );
        delete_note(&mut store.db, &store.assets_dir, id, None, true).unwrap();
        assert!(!blob_path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enex_streaming_import_is_idempotent_and_maps_media() {
        let dir = temp_dir("enex");
        let mut store = Store::open(&dir, dir.join("projects")).unwrap();

        let png_bytes = b"\x89PNG\r\n\x1a\nhello-image";
        let mut md5_h = Md5::new();
        md5_h.update(png_bytes);
        let png_md5 = hex::encode(md5_h.finalize());
        let png_b64 = STANDARD.encode(png_bytes);

        let pdf_bytes = b"%PDF-1.4\n%fake";
        let mut pdf_md5_h = Md5::new();
        pdf_md5_h.update(pdf_bytes);
        let pdf_md5 = hex::encode(pdf_md5_h.finalize());
        let pdf_b64 = STANDARD.encode(pdf_bytes);

        let enex_xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<en-export>
  <note>
    <title>Solar Manual</title>
    <content><![CDATA[<?xml version="1.0" encoding="UTF-8"?><en-note><div><en-todo checked="true"/>Install inverter</div><en-media type="image/png" hash="{png_md5}"/><en-media type="application/pdf" hash="{pdf_md5}"/></en-note>]]></content>
    <created>20250115T102030Z</created>
    <updated>20250116T112233Z</updated>
    <tag>solar</tag>
    <tag>manuals</tag>
    <note-attributes><source-url>https://example.com/solar</source-url></note-attributes>
    <resource>
      <data encoding="base64">{png_b64}</data>
      <mime>image/png</mime>
      <width>640</width>
      <height>480</height>
      <resource-attributes><file-name>diagram.png</file-name></resource-attributes>
    </resource>
    <resource>
      <data encoding="base64">{pdf_b64}</data>
      <mime>application/pdf</mime>
      <resource-attributes><file-name>inverter.pdf</file-name></resource-attributes>
    </resource>
  </note>
</en-export>"#
        );

        let enex_dir = dir.join("enex");
        fs::create_dir_all(&enex_dir).unwrap();
        // Leading-dot filename just like Evernote "...SORTED.enex"
        fs::write(enex_dir.join("...SORTED.enex"), enex_xml).unwrap();

        let first = import_enex_path(&mut store.db, &store.assets_dir, &enex_dir, None).unwrap();
        assert_eq!(first.notes_imported, 1);
        assert_eq!(first.attachments_imported, 2);
        assert_eq!(first.notebooks_touched, vec!["...SORTED".to_string()]);

        let list = list_notes(
            &store.db,
            &ListParams {
                q: Some("inverter".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(list["total"].as_i64(), Some(1));
        let note_id = list["notes"][0]["id"].as_i64().unwrap();
        let full = get_note(&store.db, note_id).unwrap();
        assert_eq!(full["notebook_name"].as_str(), Some("...SORTED"));
        assert_eq!(full["attachments"].as_array().unwrap().len(), 2);
        assert!(full["content_html"]
            .as_str()
            .unwrap()
            .contains("/notes/api/attachments/"));

        // Second import is idempotent
        let second = import_enex_path(&mut store.db, &store.assets_dir, &enex_dir, None).unwrap();
        assert_eq!(second.notes_imported, 0);
        assert_eq!(second.notes_skipped, 1);

        // Home dashboard no longer includes notes widget
        let snap = store.snapshot().unwrap();
        let widgets = snap["spec"]["widgets"].as_array().unwrap();
        assert!(!widgets.iter().any(|w| w == "notes"));
        let _ = fs::remove_dir_all(&dir);
    }
}
