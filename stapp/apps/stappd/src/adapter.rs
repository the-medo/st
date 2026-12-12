//! Runs one of STapp's small Python adapters: a JSON request on stdin, `{"result"}` or `{"error"}` back.
use anyhow::{bail, Context, Result};
use serde_json::Value;
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

/// The adapter beside the stappd binary, or the path in `override_var` (tests use that).
pub fn script(override_var: &str, file: &str) -> Result<PathBuf> {
    Ok(std::env::var_os(override_var)
        .map(PathBuf::from)
        .unwrap_or(std::env::current_exe()?.with_file_name(file)))
}

pub async fn run(
    script: PathBuf,
    message: &Value,
    label: &str,
    max_bytes: usize,
    timeout: Duration,
) -> Result<Value> {
    let exchange = async {
        let mut child =
            Command::new(std::env::var("STAPP_PYTHON").unwrap_or_else(|_| "python3".into()))
                .arg(script)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true)
                .spawn()
                .with_context(|| format!("Start {label} adapter"))?;
        let mut input = child.stdin.take().context("Missing adapter input")?;
        input.write_all(&serde_json::to_vec(message)?).await?;
        drop(input);
        let mut data = Vec::new();
        child
            .stdout
            .take()
            .context("Missing adapter output")?
            .take(max_bytes as u64 + 1)
            .read_to_end(&mut data)
            .await?;
        anyhow::ensure!(data.len() <= max_bytes, "{label} response too large");
        anyhow::ensure!(child.wait().await?.success(), "{label} adapter failed");
        let reply: Value = serde_json::from_slice(&data)
            .with_context(|| format!("Invalid {label} adapter response"))?;
        if let Some(error) = reply["error"].as_str() {
            bail!("{error}");
        }
        Ok(reply["result"].clone())
    };
    tokio::time::timeout(timeout, exchange)
        .await
        .with_context(|| format!("{label} timed out"))?
}
