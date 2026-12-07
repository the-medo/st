//! Unix-socket RPC tools for S.T. Notes (`st notes` CLI & assistant tools),
//! backed by the new `notes`/`notebooks`/`tags`/`notes_fts` tables with
//! optimistic concurrency and durable operation receipts.
use crate::enex::import_enex_path;
use crate::notes_store::{
    add_attachment, create_note, create_notebook, delete_attachment, delete_note, delete_notebook,
    empty_trash, get_note, list_notes, sidebar, update_note, update_notebook, CreateNoteInput,
    ListParams, UpdateNoteInput,
};
use crate::store::Store;
use anyhow::{anyhow, ensure, Context, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use st_core::field;
use std::fs;
use std::path::Path;

fn guess_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("pdf") => "application/pdf",
        Some("txt" | "md") => "text/plain",
        Some("json") => "application/json",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("mp4") => "video/mp4",
        _ => "application/octet-stream",
    }
}

fn str_vec(v: Option<&Value>) -> Result<Option<Vec<String>>> {
    let Some(val) = v else {
        return Ok(None);
    };
    let arr = val.as_array().context("Expected array of tag strings")?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        out.push(item.as_str().context("Expected string tag")?.to_string());
    }
    Ok(Some(out))
}

impl Store {
    pub fn notes(&mut self, device: &str, request: &Value) -> Result<Value> {
        self.authorize_tool(device, request)?;
        let name = field(request, "name")?;
        let args = request["args"]
            .as_object()
            .context("Expected note arguments")?;

        if name == "list_notebooks" {
            let sb = sidebar(&self.db).map_err(|e| anyhow!("{e}"))?;
            return Ok(sb["notebooks"].clone());
        }

        if name == "create_notebook" {
            let nb_name = args
                .get("name")
                .and_then(Value::as_str)
                .context("Expected notebook name")?;
            let stack = args.get("stack").and_then(Value::as_str);
            return create_notebook(&mut self.db, nb_name, stack).map_err(|e| anyhow!("{e}"));
        }

        if name == "rename_notebook" {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .context("Expected integer notebook ID")?;
            let nb_name = args.get("name").and_then(Value::as_str);
            let stack = args.get("stack").map(|v| v.as_str());
            return update_notebook(&mut self.db, id, nb_name, stack).map_err(|e| anyhow!("{e}"));
        }

        if name == "delete_notebook" {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .context("Expected integer notebook ID")?;
            let move_to = args.get("move_to").and_then(Value::as_i64);
            return delete_notebook(&mut self.db, id, move_to).map_err(|e| anyhow!("{e}"));
        }

        if name == "list_tags" {
            let sb = sidebar(&self.db).map_err(|e| anyhow!("{e}"))?;
            return Ok(sb["tags"].clone());
        }

        if name == "empty_trash" {
            ensure!(
                device == "owner",
                "Emptying trash requires local owner access"
            );
            return empty_trash(&mut self.db, &self.assets_dir).map_err(|e| anyhow!("{e}"));
        }

        if name == "add_attachment" {
            ensure!(
                device == "owner",
                "Adding attachments via path requires local owner access"
            );
            let note_id = args
                .get("note_id")
                .and_then(Value::as_i64)
                .context("Expected integer note_id")?;
            let path = Path::new(
                args.get("path")
                    .and_then(Value::as_str)
                    .context("Expected file path")?,
            );
            let bytes = fs::read(path).with_context(|| format!("Read {}", path.display()))?;
            let filename = args
                .get("filename")
                .and_then(Value::as_str)
                .or_else(|| path.file_name().and_then(|s| s.to_str()))
                .unwrap_or("attachment");
            let mime = args
                .get("mime")
                .and_then(Value::as_str)
                .unwrap_or_else(|| guess_mime(path));
            let meta = add_attachment(
                &mut self.db,
                &self.assets_dir,
                note_id,
                filename,
                mime,
                &bytes,
                None,
                None,
            )
            .map_err(|e| anyhow!("{e}"))?;
            return Ok(serde_json::to_value(meta)?);
        }

        if name == "delete_attachment" {
            ensure!(
                device == "owner",
                "Deleting attachments requires local owner access"
            );
            let att_id = args
                .get("id")
                .and_then(Value::as_str)
                .context("Expected attachment ID")?;
            return delete_attachment(&mut self.db, &self.assets_dir, att_id)
                .map_err(|e| anyhow!("{e}"));
        }

        if name == "import_enex" {
            ensure!(device == "owner", "ENEX import requires local owner access");
            let path = args
                .get("path")
                .and_then(Value::as_str)
                .context("Expected path to .enex file or directory")?;
            let notebook = args.get("notebook").and_then(Value::as_str);
            let summary =
                import_enex_path(&mut self.db, &self.assets_dir, Path::new(path), notebook)
                    .map_err(|e| anyhow!("{e}"))?;
            return Ok(serde_json::to_value(summary)?);
        }

        if name == "list_notes" || name == "search_notes" {
            let params = ListParams {
                notebook_id: args.get("notebook_id").and_then(Value::as_i64),
                notebook: args
                    .get("notebook")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                tag: args.get("tag").and_then(Value::as_str).map(str::to_string),
                tag_id: args.get("tag_id").and_then(Value::as_i64),
                q: args
                    .get("q")
                    .or_else(|| args.get("search"))
                    .or_else(|| args.get("query"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                pinned: args.get("pinned").and_then(Value::as_bool),
                trashed: args.get("trashed").and_then(Value::as_bool),
                sort: args.get("sort").and_then(Value::as_str).map(str::to_string),
                limit: args.get("limit").and_then(Value::as_i64),
                offset: args.get("offset").and_then(Value::as_i64),
            };
            let res = list_notes(&self.db, &params).map_err(|e| anyhow!("{e}"))?;
            if name == "list_notes" && args.get("envelope").and_then(Value::as_bool) != Some(true) {
                return Ok(res["notes"].clone());
            }
            return Ok(res);
        }

        if name == "get_note" {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .context("Notes use integer IDs")?;
            return get_note(&self.db, id).map_err(|e| anyhow!("{e}"));
        }

        // Write operations with durable operation receipts
        let key = request["key"].as_str().map(str::to_string);
        let scope = format!("{device}/{}", request["job"].as_str().unwrap_or("owner"));
        let payload = json!({"name": name, "args": args}).to_string();
        if let Some(ref k) = key {
            if let Some((previous, result)) = self
                .db
                .query_row(
                    "SELECT request,result FROM note_operations WHERE scope=? AND op_key=?",
                    params![scope, k],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?
            {
                ensure!(
                    previous == payload,
                    "Operation key already used for a different note change"
                );
                return Ok(serde_json::from_str(&result)?);
            }
        }

        let result = if name == "delete_note" {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .context("Missing note ID")?;
            let version = args.get("version").and_then(Value::as_i64);
            let permanent = args
                .get("permanent")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            delete_note(&mut self.db, &self.assets_dir, id, version, permanent)
                .map_err(|e| anyhow!("{e}"))?
        } else {
            ensure!(name == "save_note", "Unknown note operation");
            ensure!(
                args.keys().all(|k| matches!(
                    k.as_str(),
                    "id" | "version"
                        | "title"
                        | "body"
                        | "content_html"
                        | "content_md"
                        | "notebook_id"
                        | "notebook"
                        | "tags"
                        | "is_pinned"
                        | "is_trashed"
                        | "source_url"
                )),
                "Unknown note field"
            );
            let id = args
                .get("id")
                .map(|v| v.as_i64().context("Notes use integer IDs"))
                .transpose()?;
            if let Some(id) = id {
                let input = UpdateNoteInput {
                    version: args.get("version").and_then(Value::as_i64),
                    title: args
                        .get("title")
                        .map(|v| {
                            v.as_str()
                                .context("Expected note title")
                                .map(str::to_string)
                        })
                        .transpose()?,
                    notebook_id: args.get("notebook_id").and_then(Value::as_i64),
                    notebook: args
                        .get("notebook")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    content_html: args
                        .get("content_html")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    content_md: args
                        .get("content_md")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    body: args
                        .get("body")
                        .map(|v| v.as_str().context("Expected note text").map(str::to_string))
                        .transpose()?,
                    source_url: args
                        .get("source_url")
                        .map(|v| v.as_str().map(str::to_string)),
                    tags: str_vec(args.get("tags"))?,
                    is_pinned: args.get("is_pinned").and_then(Value::as_bool),
                    is_trashed: args.get("is_trashed").and_then(Value::as_bool),
                };
                update_note(&mut self.db, id, input).map_err(|e| anyhow!("{e}"))?
            } else {
                ensure!(
                    !args.contains_key("version"),
                    "A version requires a note ID"
                );
                let title = args
                    .get("title")
                    .and_then(Value::as_str)
                    .context("Expected note title")?
                    .trim();
                ensure!(!title.is_empty(), "Expected non-empty note title");
                let input = CreateNoteInput {
                    client_id: None,
                    title: Some(title.to_string()),
                    notebook_id: args.get("notebook_id").and_then(Value::as_i64),
                    notebook: args
                        .get("notebook")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    content_html: args
                        .get("content_html")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    content_md: args
                        .get("content_md")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    body: args
                        .get("body")
                        .map(|v| v.as_str().context("Expected note text").map(str::to_string))
                        .transpose()?,
                    source_url: args
                        .get("source_url")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    tags: str_vec(args.get("tags"))?,
                    is_pinned: args.get("is_pinned").and_then(Value::as_bool),
                };
                create_note(&mut self.db, input).map_err(|e| anyhow!("{e}"))?
            }
        };

        if let Some(ref k) = key {
            self.db.execute(
                "INSERT INTO note_operations(scope,op_key,request,result) VALUES(?,?,?,?)",
                params![scope, k, payload, result.to_string()],
            )?;
        }
        Ok(result)
    }
}
