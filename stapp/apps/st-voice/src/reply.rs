use serde_json::{json, Value};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const WINDOW: Duration = Duration::from_secs(6);
pub const OFFERED: u8 = 5;

/// Kept in memory only. A playback cursor already consumed before a restart
/// cannot arm a microphone a second time.
pub struct Invitation {
    job: String,
    sequence: i64,
    question: bool,
    pub offered: Instant,
}
impl Invitation {
    pub fn from_event(event: &Value) -> Option<Self> {
        let until = event["payload"]["invite_until"].as_u64()?;
        if SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs() > until {
            return None;
        }
        let question = match (
            event["kind"].as_str()?,
            event["payload"]["reply_mode"].as_str()?,
        ) {
            ("question", "answer") => true,
            ("completed", "anything_else" | "follow_up") => false,
            _ => return None,
        };
        Some(Self {
            job: event["id"].as_str()?.to_owned(),
            sequence: event["seq"].as_i64()?,
            question,
            offered: Instant::now(),
        })
    }
    pub fn probe(&self) -> Value {
        json!({"op":"room_reply_available","reply_event":self.sequence,"reply_to":self.job})
    }
    pub fn decision(&self, text: &str) -> Value {
        json!({"op":"room_reply_intent","reply_event":self.sequence,"reply_to":self.job,"text":text})
    }
    pub fn bind(&self, request: &mut Value) {
        request["reply_to"] = json!(self.job);
        request["reply_event"] = json!(self.sequence);
        if !self.question {
            request["parent"] = json!(self.job);
        }
    }
}
