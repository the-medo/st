import { useEffect, useState } from "react";

const api = "/agents/api/medo/mobile/push";
const scope = "/st-phone-push/";
const optedIn = "st-phone-push-enrolled";

async function active(registration: ServiceWorkerRegistration) {
  if (registration.active?.state === "activated") return;
  const worker = registration.installing || registration.waiting || registration.active;
  if (!worker) throw new Error("The notification service did not start.");
  await new Promise<void>((resolve, reject) => {
    function changed() {
      if (worker!.state === "activated") { clearTimeout(timer); worker!.removeEventListener("statechange", changed); resolve(); }
      else if (worker!.state === "redundant") failed();
    }
    function failed() {
      clearTimeout(timer); worker!.removeEventListener("statechange", changed);
      reject(new Error("The notification service did not start. Try again."));
    }
    const timer = setTimeout(failed, 10000);
    worker.addEventListener("statechange", changed);
    changed();
  });
}

let enrollment: Promise<void> | undefined;
async function registerPhone() {
  const registration = await navigator.serviceWorker.register("/st-phone-push.js", { scope });
  await active(registration);
  const response = await fetch(api);
  if (!response.ok) throw new Error("Could not reach S.T. Check your connection.");
  const {public_key} = await response.json();
  const key = Uint8Array.from(atob(public_key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  let subscription = await registration.pushManager.getSubscription();
  const currentKey = subscription?.options.applicationServerKey;
  if (subscription && (!currentKey || key.length !== currentKey.byteLength || !key.every((b, i) => new Uint8Array(currentKey)[i] === b))) {
    await subscription.unsubscribe();
    subscription = null;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    subscription ??= await registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:key});
    const result = await fetch(api + "/subscribe", {method:"POST", headers:{"content-type":"application/json"},
      body:JSON.stringify({subscription:subscription.toJSON()})});
    if (result.ok) { localStorage.setItem(optedIn, "1"); return; }
    if (result.status !== 410 || attempt !== 0) break;
    await subscription.unsubscribe();
    subscription = null;
  }
  throw new Error("Could not register this phone. Try again.");
}

function enroll() {
  enrollment ??= registerPhone().finally(() => { enrollment = undefined; });
  return enrollment;
}

export function PhoneNotifications() {
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!supported || Notification.permission !== "granted" || !localStorage.getItem(optedIn)) return;
    let live = true;
    enroll().then(() => { if (live) setReady(true); }, () => { if (live) setError("Reconnect this phone to receive alerts."); });
    return () => { live = false; };
  }, [supported]);
  async function connect() {
    setBusy(true); setError("");
    try {
      if (await Notification.requestPermission() !== "granted")
        throw new Error("Allow notifications for S.T. in Chrome’s site settings.");
      await enroll(); setReady(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not enable phone notifications.");
    } finally { setBusy(false); }
  }
  if (!supported) return <small>Phone notifications require Chrome notification support.</small>;
  return <div>{ready ? <small role="status">Phone registered for mobile mode</small> :
    <button className="home-monitor-link" type="button" disabled={busy} onClick={() => void connect()}>
      {busy ? "Connecting…" : "Enable phone notifications"}
    </button>}{error && <small role="alert">{error}</small>}</div>;
}
