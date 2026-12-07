//! Unix-socket RPC tools for S.T. Devices (`st devices` CLI and assistant
//! tools). Writes keep durable operation receipts like notes do.
use crate::devices_store::{
    attach_document, create_device, delete_device, detach_document, get_device, list_devices,
    log_note, set_thumbnail, update_device, ListParams, MAX_THUMBNAIL_BYTES,
};
use crate::store::Store;
use anyhow::{anyhow, ensure, Context, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use st_core::field;

pub fn is_device_tool(name: &str) -> bool {
    matches!(
        name,
        "list_devices"
            | "get_device"
            | "save_device"
            | "delete_device"
            | "attach_device_document"
            | "detach_device_document"
            | "log_device_note"
            | "set_device_thumbnail"
    )
}

fn id(args: &serde_json::Map<String, Value>, key: &str) -> Result<i64> {
    args.get(key)
        .and_then(Value::as_i64)
        .with_context(|| format!("Expected integer {key}"))
}

impl Store {
    pub fn devices(&mut self, device: &str, request: &Value) -> Result<Value> {
        self.authorize_tool(device, request)?;
        let name = field(request, "name")?;
        let args = request["args"]
            .as_object()
            .context("Expected device arguments")?;

        if name == "list_devices" {
            let params = ListParams {
                q: args
                    .get("q")
                    .or_else(|| args.get("query"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
                category: args
                    .get("category")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                status: args
                    .get("status")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            };
            return list_devices(&self.db, &params).map_err(|e| anyhow!("{e}"));
        }
        if name == "get_device" {
            return get_device(&self.db, id(args, "id")?).map_err(|e| anyhow!("{e}"));
        }

        let key = request["key"].as_str().map(str::to_string);
        let scope = format!(
            "devices/{device}/{}",
            request["job"].as_str().unwrap_or("owner")
        );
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
                    "Operation key already used for a different device change"
                );
                return Ok(serde_json::from_str(&result)?);
            }
        }

        let result = match name {
            "save_device" => match args.get("id") {
                Some(device_id) => {
                    let device_id = device_id.as_i64().context("Devices use integer IDs")?;
                    ensure!(
                        args.contains_key("version"),
                        "Send the device's current version when editing"
                    );
                    update_device(&mut self.db, device_id, args)
                }
                None => create_device(&mut self.db, args),
            },
            "delete_device" => {
                let version = args.get("version").and_then(Value::as_i64);
                ensure!(version.is_some(), "Send the device's current version");
                delete_device(&mut self.db, id(args, "id")?, version)
            }
            "attach_device_document" => attach_document(&mut self.db, id(args, "device_id")?, args),
            "detach_device_document" => detach_document(
                &mut self.db,
                id(args, "device_id")?,
                id(args, "paperless_id")?,
                args.get("version").and_then(Value::as_i64),
            ),
            "log_device_note" => log_note(
                &mut self.db,
                id(args, "device_id")?,
                args.get("text")
                    .and_then(Value::as_str)
                    .context("Expected log text")?,
            ),
            "set_device_thumbnail" => {
                let image = match args.get("path").and_then(Value::as_str) {
                    Some(_) if args.get("clear").and_then(Value::as_bool) == Some(true) => {
                        return Err(anyhow!("Send either path or clear, not both"))
                    }
                    Some(path) => {
                        // Like note attachments by path, only the local owner may read files.
                        ensure!(
                            device == "owner",
                            "Thumbnails by path require local owner access"
                        );
                        let bytes = std::fs::metadata(path)
                            .ok()
                            .filter(|m| m.is_file() && m.len() <= MAX_THUMBNAIL_BYTES as u64)
                            .context("Thumbnail must be an image file of at most 2 MiB")
                            .and_then(|_| {
                                std::fs::read(path).with_context(|| format!("Read {path}"))
                            })?;
                        Some(bytes)
                    }
                    None => {
                        ensure!(
                            args.get("clear").and_then(Value::as_bool) == Some(true),
                            "Send an image path, or clear: true to remove the thumbnail"
                        );
                        None
                    }
                };
                set_thumbnail(
                    &mut self.db,
                    &self.assets_dir,
                    id(args, "device_id")?,
                    image.as_deref(),
                    args.get("version").and_then(Value::as_i64),
                )
            }
            _ => return Err(anyhow!("Unknown device operation")),
        }
        .map_err(|e| anyhow!("{e}"))?;

        if let Some(ref k) = key {
            self.db.execute(
                "INSERT INTO note_operations(scope,op_key,request,result) VALUES(?,?,?,?)",
                params![scope, k, payload, result.to_string()],
            )?;
        }
        Ok(result)
    }
}
