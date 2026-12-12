use crate::adapter;
use anyhow::Result;
use serde_json::Value;
use std::time::Duration;

pub async fn request(message: &Value) -> Result<Value> {
    let script = adapter::script("STAPP_PHOTOS_SCRIPT", "photos.py")?;
    adapter::run(
        script,
        message,
        "Immich",
        7_000_000,
        Duration::from_secs(30),
    )
    .await
}
