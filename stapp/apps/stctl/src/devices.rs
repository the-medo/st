//! `st devices`: owned devices with Paperless documents and a linked note.
use crate::planner::{json_input, Body, Client};
use anyhow::{ensure, Context, Result};
use clap::{Args, Subcommand};
use serde_json::{json, Value};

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

#[derive(Args, Default)]
pub struct Fields {
    #[arg(long)]
    brand: Option<String>,
    #[arg(long)]
    model: Option<String>,
    /// Free-form group shown on the Devices page, e.g. Network or Music.
    #[arg(long)]
    category: Option<String>,
    #[arg(long, value_parser = ["planned", "ordered", "owned", "rented", "returned", "sold", "retired"])]
    status: Option<String>,
    /// One-line description shown in lists.
    #[arg(long)]
    summary: Option<String>,
    #[arg(long)]
    location: Option<String>,
    #[arg(long)]
    serial: Option<String>,
    #[arg(long)]
    shop: Option<String>,
    #[arg(long)]
    order: Option<String>,
    /// Purchase date, YYYY-MM-DD.
    #[arg(long)]
    bought: Option<String>,
    #[arg(long)]
    price: Option<f64>,
    /// Three-letter code such as CZK.
    #[arg(long)]
    currency: Option<String>,
    /// YYYY-MM-DD.
    #[arg(long)]
    warranty_until: Option<String>,
    #[arg(long)]
    product_url: Option<String>,
    #[arg(long)]
    support_url: Option<String>,
    /// Clear a field, e.g. --clear serial_number. Repeatable.
    #[arg(long = "clear")]
    clear: Vec<String>,
}

impl Fields {
    fn apply(self, args: &mut Value) {
        let pairs = [
            ("brand", self.brand),
            ("model", self.model),
            ("category", self.category),
            ("status", self.status),
            ("summary", self.summary),
            ("location", self.location),
            ("serial_number", self.serial),
            ("shop", self.shop),
            ("order_number", self.order),
            ("purchased_on", self.bought),
            ("currency", self.currency),
            ("warranty_until", self.warranty_until),
            ("product_url", self.product_url),
            ("support_url", self.support_url),
        ];
        for (key, value) in pairs {
            if let Some(value) = value {
                args[key] = json!(value);
            }
        }
        if let Some(price) = self.price {
            args["price"] = json!(price);
        }
        for key in self.clear {
            args[key.as_str()] = Value::Null;
        }
    }
}

#[derive(Subcommand)]
pub enum DeviceOp {
    /// List devices, optionally filtered.
    List {
        /// Match name, brand, model, category, summary, location, shop or serial.
        #[arg(long)]
        search: Option<String>,
        #[arg(long)]
        category: Option<String>,
        #[arg(long)]
        status: Option<String>,
    },
    /// Show a device with its documents and note.
    Get { id: i64 },
    /// Add a device; its note is created in the Devices notebook.
    Add {
        name: String,
        #[command(flatten)]
        fields: Fields,
        /// Text for the personal part of the note, below the managed details.
        #[command(flatten)]
        body: Body,
    },
    /// Change fields; the current version is read unless --version is given.
    Edit {
        id: i64,
        #[arg(long)]
        name: Option<String>,
        #[command(flatten)]
        fields: Fields,
        #[arg(long)]
        version: Option<i64>,
    },
    /// Remove a device and move its note to the trash.
    Delete {
        id: i64,
        #[arg(long)]
        version: Option<i64>,
    },
    /// Create or edit from a JSON object (or @file, @- for stdin) with save_device fields.
    Save { json: String },
    /// Append a dated entry (a fix or an answered question) to the device's note.
    Log { id: i64, text: String },
    /// Set the device's thumbnail from a PNG, JPEG or WebP file (at most 2 MiB;
    /// about 512 px is plenty), or remove it with --clear.
    Thumbnail {
        id: i64,
        #[arg(required_unless_present = "clear", conflicts_with = "clear")]
        file: Option<std::path::PathBuf>,
        #[arg(long)]
        clear: bool,
    },
    /// Link or unlink Paperless documents.
    Docs {
        #[command(subcommand)]
        command: DocOp,
    },
}

#[derive(Subcommand)]
pub enum DocOp {
    /// Link a Paperless document, or update an existing link.
    Add {
        device_id: i64,
        paperless_id: i64,
        #[arg(long, default_value = "manual", value_parser = ["manual", "quick_start", "invoice", "warranty", "datasheet", "other"])]
        kind: String,
        #[arg(long)]
        title: String,
        /// Short language code such as en, cs or sk.
        #[arg(long)]
        language: Option<String>,
        /// Where the file was downloaded from.
        #[arg(long)]
        source_url: Option<String>,
    },
    Remove {
        device_id: i64,
        paperless_id: i64,
    },
}

impl Client<'_> {
    fn device_version(&self, id: i64) -> Result<Value> {
        Ok(self.call("get_device", json!({"id": id}))?["version"].clone())
    }

    pub fn devices(&self, command: DeviceOp) -> Result<Value> {
        match command {
            DeviceOp::List {
                search,
                category,
                status,
            } => {
                let mut args = json!({});
                if let Some(q) = search {
                    args["q"] = json!(q);
                }
                if let Some(c) = category {
                    args["category"] = json!(c);
                }
                if let Some(s) = status {
                    args["status"] = json!(s);
                }
                self.call("list_devices", args)
            }
            DeviceOp::Get { id } => self.call("get_device", json!({"id": id})),
            DeviceOp::Add { name, fields, body } => {
                let mut args = json!({"name": name});
                fields.apply(&mut args);
                body.apply(&mut args)?;
                self.write("save_device", args)
            }
            DeviceOp::Edit {
                id,
                name,
                fields,
                version,
            } => {
                let mut args = json!({});
                if let Some(name) = name {
                    args["name"] = json!(name);
                }
                fields.apply(&mut args);
                ensure!(
                    !args.as_object().unwrap().is_empty(),
                    "Supply at least one field to edit"
                );
                args["id"] = json!(id);
                args["version"] = match version {
                    Some(v) => json!(v),
                    None => self.device_version(id)?,
                };
                self.write("save_device", args)
            }
            DeviceOp::Delete { id, version } => {
                let version = match version {
                    Some(v) => json!(v),
                    None => self.device_version(id)?,
                };
                self.write("delete_device", json!({"id": id, "version": version}))
            }
            DeviceOp::Save { json } => {
                let mut args = json_input(&json)?;
                if let Some(id) = args.get("id").and_then(Value::as_i64) {
                    if args.get("version").is_none() {
                        args["version"] = self.device_version(id)?;
                    }
                }
                self.write("save_device", args)
            }
            DeviceOp::Log { id, text } => {
                self.write("log_device_note", json!({"device_id": id, "text": text}))
            }
            DeviceOp::Thumbnail { id, file, clear } => {
                let mut args = json!({"device_id": id, "clear": clear});
                if let Some(file) = file {
                    let path = std::fs::canonicalize(&file)
                        .with_context(|| format!("Locate {}", file.display()))?;
                    args["path"] = json!(path.to_string_lossy());
                    args.as_object_mut().unwrap().remove("clear");
                }
                self.write("set_device_thumbnail", args)
            }
            DeviceOp::Docs { command } => match command {
                DocOp::Add {
                    device_id,
                    paperless_id,
                    kind,
                    title,
                    language,
                    source_url,
                } => {
                    let mut args = json!({
                        "device_id": device_id,
                        "paperless_id": paperless_id,
                        "kind": kind,
                        "title": title,
                    });
                    if let Some(language) = language {
                        args["language"] = json!(language);
                    }
                    if let Some(url) = source_url {
                        args["source_url"] = json!(url);
                    }
                    self.write("attach_device_document", args)
                }
                DocOp::Remove {
                    device_id,
                    paperless_id,
                } => self.write(
                    "detach_device_document",
                    json!({"device_id": device_id, "paperless_id": paperless_id}),
                ),
            },
        }
    }
}
