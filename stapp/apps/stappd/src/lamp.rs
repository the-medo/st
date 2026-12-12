//! The living-room floor lamp for the TV: reads and switches its three bulbs through the device
//! dashboard on this host (lamp.py). Only devices that sit in the living room may use it.
use crate::adapter;
use anyhow::{ensure, Result};
use serde_json::{Map, Value};
use std::time::Duration;

/// The TV, and the owner's own `stctl` on the host for checks.
pub fn allowed(device: &str) -> bool {
    matches!(device, "tv" | "owner")
}

/// `{"op":"lamp"}` reads the bulbs; adding `"on"` switches one `"bulb"`, or every bulb without one.
pub fn message(device: &str, v: &Value) -> Result<Value> {
    ensure!(
        allowed(device),
        "The floor lamp can only be switched from the living-room TV"
    );
    let mut message = Map::new();
    if let Some(on) = v.get("on") {
        ensure!(on.is_boolean(), "Expected \"on\" to be true or false");
        message.insert("on".into(), on.clone());
    }
    if let Some(bulb) = v.get("bulb") {
        ensure!(
            bulb.as_str()
                .is_some_and(|id| !id.is_empty() && id.len() <= 200),
            "Expected a bulb id"
        );
        ensure!(
            message.contains_key("on"),
            "Say whether to turn the bulb on or off"
        );
        message.insert("bulb".into(), bulb.clone());
    }
    Ok(Value::Object(message))
}

pub async fn request(device: &str, v: &Value) -> Result<Value> {
    let message = message(device, v)?;
    let script = adapter::script("STAPP_LAMP_SCRIPT", "lamp.py")?;
    // lamp.py stops itself after 14 s; the bridge waits 20 s for any reply.
    adapter::run(script, &message, "Lamp", 64_000, Duration::from_secs(17)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_the_tv_and_owner_may_use_the_lamp() {
        for device in ["tv", "owner"] {
            assert_eq!(message(device, &json!({"op":"lamp"})).unwrap(), json!({}));
        }
        for device in ["room", "pc", "phone"] {
            assert!(message(device, &json!({"op":"lamp"})).is_err());
        }
    }

    #[test]
    fn requests_are_reduced_to_bulb_and_power() {
        let v = json!({"op":"lamp","bulb":"light-1","on":true,"device":"room","extra":1});
        assert_eq!(
            message("tv", &v).unwrap(),
            json!({"bulb":"light-1","on":true})
        );
        assert_eq!(
            message("tv", &json!({"on":false})).unwrap(),
            json!({"on":false})
        );
        assert!(message("tv", &json!({"bulb":"light-1"})).is_err());
        assert!(message("tv", &json!({"on":"yes"})).is_err());
        assert!(message("tv", &json!({"bulb":7,"on":true})).is_err());
    }
}
