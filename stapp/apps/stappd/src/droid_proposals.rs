use crate::{droid, App};
use anyhow::{ensure, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::json;
use std::time::Duration;

struct Pending {
    id: String,
    device: String,
    status: String,
    delay: i64,
}

fn pending(app: &App) -> Result<Option<Pending>> {
    let store = app.store.lock().unwrap();
    Ok(store
        .db
        .query_row(
            "SELECT j.id,j.device,j.status,p.next_check-unixepoch() FROM droid_proposals p
         JOIN jobs j ON j.id=p.job WHERE p.next_check IS NOT NULL ORDER BY p.next_check LIMIT 1",
            [],
            |row| {
                Ok(Pending {
                    id: row.get(0)?,
                    device: row.get(1)?,
                    status: row.get(2)?,
                    delay: row.get(3)?,
                })
            },
        )
        .optional()?)
}

fn retry(app: &App, id: &str, seconds: u32) -> Result<()> {
    app.store.lock().unwrap().db.execute(
        "UPDATE droid_proposals SET next_check=unixepoch()+? WHERE job=? AND next_check IS NOT NULL",
        params![seconds, id],
    )?;
    Ok(())
}

fn finish(app: &App, id: &str, proposal: Option<&str>) -> Result<()> {
    let mut store = app.store.lock().unwrap();
    let tx = store.db.transaction()?;
    let pending = tx.execute(
        "UPDATE droid_proposals SET next_check=NULL WHERE job=? AND next_check IS NOT NULL",
        [id],
    )?;
    if pending == 1 {
        let (kind, body, payload) = if let Some(text) = proposal {
            (
                "droid_proposal",
                text,
                json!({"speech_text":text, "droid_job":id}),
            )
        } else {
            ("droid_proposal_closed", "", json!({"droid_job":id}))
        };
        tx.execute(
            "INSERT INTO events(job,kind,body,payload) VALUES(?,?,?,?)",
            params![id, kind, body, payload.to_string()],
        )?;
    }
    tx.commit()?;
    Ok(())
}

async fn check(app: &App, item: &Pending) -> Result<()> {
    match item.status.as_str() {
        // Preserve the order of the voice receipt and its asynchronous follow-up.
        "queued" | "running" | "waiting" => return retry(app, &item.id, 2),
        "cancelled" | "failed" => return finish(app, &item.id, None),
        _ => {}
    }
    let status = droid::helper(&json!({"op":"status", "id":item.id, "device":item.device})).await?;
    ensure!(status["id"] == item.id, "Incorrect proposal job");
    if let Some(text) = status["proposal"]
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        // Keep the full builder-written design note together in the device conversation.
        ensure!(text.len() <= 16_000, "Proposal too long");
        return finish(app, &item.id, Some(text));
    }
    if matches!(
        status["status"].as_str(),
        Some("queued" | "designing" | "building")
    ) || matches!(
        status["phase"].as_str(),
        Some("planning" | "coding" | "review" | "constructing")
    ) {
        return retry(app, &item.id, 3);
    }
    finish(app, &item.id, None)
}

pub async fn deliver(app: App) {
    loop {
        let delay = match pending(&app) {
            Ok(Some(item)) if item.delay <= 0 => {
                if check(&app, &item).await.is_err() && retry(&app, &item.id, 15).is_err() {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
                continue;
            }
            Ok(Some(item)) => Duration::from_secs(item.delay as u64),
            Ok(None) => {
                app.proposal_ready.notified().await;
                continue;
            }
            Err(_) => Duration::from_secs(5),
        };
        tokio::select! { _ = tokio::time::sleep(delay) => {}, _ = app.proposal_ready.notified() => {} }
    }
}
