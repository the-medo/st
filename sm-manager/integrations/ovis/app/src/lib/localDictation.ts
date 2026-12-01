import { getTransport } from "./transport.ts";

export function supportsLocalDictation(): boolean {
  return typeof AudioWorkletNode !== "undefined" && typeof AudioContext !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

/** One take owns its microphone, server-side recording, and ordered upload queue. */
export function startLocalDictation(ready: () => void, partial: (text: string) => void, failed: (error: unknown) => void) {
  const controller = new AbortController();
  const context = new AudioContext();
  let stream: MediaStream | undefined;
  let node: AudioWorkletNode | undefined;
  let session = "";
  let sequence = 0;
  let rms = 0;
  let stopped = false;
  let flushed: (() => void) | undefined;
  let lastText = "";

  async function post(action: string, pcm?: ArrayBuffer, signal: AbortSignal = controller.signal) {
    const response = await getTransport().fetch("/api/voice/local", {
      method: "POST", credentials: "same-origin", signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      headers: { "content-type": "application/octet-stream", "x-dictation-action": action,
        "x-recording": session, "x-sequence": String(sequence) },
      ...(pcm ? { body: pcm } : {}),
    });
    if (!response.ok) throw new Error("Local dictation failed (" + response.status + ")");
    return await response.json() as { session?: string; text?: string };
  }

  function closeMic() {
    flushed?.();
    flushed = undefined;
    if (node) {
      node.port.onmessage = null;
      node.disconnect();
      node.port.close();
      node = undefined;
    }
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    if (context.state !== "closed") void context.close().catch(() => undefined);
  }

  function cancel() {
    if (stopped) return;
    stopped = true;
    closeMic();
    controller.abort();
    if (session) cancelRemote();
  }

  function cancelRemote() {
    void post("cancel", undefined, AbortSignal.timeout(3000)).catch(() => undefined);
  }

  function fail(error: unknown) {
    if (stopped) return;
    cancel();
    failed(error);
  }

  let uploaded = Promise.resolve();

  async function capture() {
    const opened = navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
    } }).then(mic => {
      if (stopped) mic.getTracks().forEach(track => track.stop());
      else stream = mic;
    });
    await Promise.all([opened, context.resume(),
      context.audioWorklet.addModule(new URL("./local-pcm.worklet.js?no-inline", import.meta.url).href)]);
    if (stopped || !stream) return;
    // A permission prompt can stay open indefinitely. Start the session once
    // capture is available and queue microphone packets during cold startup.
    uploaded = post("start", undefined, AbortSignal.timeout(30_000)).then(reply => {
      if (!reply.session) throw new Error("Missing local recording");
      session = reply.session;
      if (stopped) cancelRemote();
    }).catch(fail);
    const source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, "agents-dictation-pcm", { channelCount: 1, channelCountMode: "explicit" });
    node.onprocessorerror = () => fail(new Error("Audio processor stopped"));
    node.port.onmessage = ({ data }) => {
      if (data === "flushed") { flushed?.(); return; }
      const pcm = data.pcm as Int16Array<ArrayBuffer>;
      rms = data.rms;
      uploaded = uploaded.then(async () => {
        if (stopped) return;
        const reply = await post("audio", pcm.buffer);
        sequence++;
        if (!stopped && reply.text && reply.text !== lastText) {
          lastText = reply.text;
          partial(lastText);
        }
      }).catch(fail);
    };
    source.connect(node);
    // The processor writes only zeros to this output; connecting it keeps the graph rendering.
    node.connect(context.destination);
    ready();
  }
  void capture().catch(fail);

  async function finish(): Promise<string> {
    if (node && !stopped) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Microphone did not finish")), 2000);
        flushed = () => { clearTimeout(timer); resolve(); };
        node!.port.postMessage("flush");
      });
    }
    closeMic();
    await uploaded;
    if (stopped) return "";
    const reply = await post("finish");
    stopped = true;
    return reply.text ?? "";
  }

  return { finish, cancel, level: () => rms };
}
