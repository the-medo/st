import type { Playback } from "./HouseReplay";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  cameraId, defaultHouse, lightingMode, propertyProtocol, readJob, revisionId,
  type HouseSettings, type PropertyJob,
} from "./propertyProtocol";

type Props = {
  settings: HouseSettings;
  onChange: (patch: Partial<HouseSettings>) => void;
  startOnMap?: boolean;
  draft?: string | null;
  onControls?: () => void;
  playback?: Playback;
};

type World = { revision: string | null; job: PropertyJob | null };
const lastWorld = "stapp-property-revision";
function cachedWorld(): World {
  let revision: string | null = null;
  try { revision = localStorage.getItem(lastWorld); } catch { /* Local storage is optional. */ }
  return { revision: revisionId(revision) ? revision : null, job: null };
}

export function DroidHouse({ settings, onChange, onControls, draft, playback, startOnMap = false }: Props) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [world, setWorld] = useState(cachedWorld);
  const [unavailable, setUnavailable] = useState(false);
  const before = playback && playback.epoch < playback.record.job.buildAt;
  const revision = playback ? (before ? playback.record.baseRevision : playback.record.revision)
    : draft == null ? world.revision : revisionId(draft) ? draft : null;
  const job = playback ? (before ? {id:playback.record.job.id, phase:"designing", startedAt:playback.record.job.startedAt}
    : playback.record.job) : draft == null ? world.job : null;
  const replaying = !!playback;
  const clock = useRef(playback);
  clock.current = playback;

  useEffect(() => {
    if (draft != null || replaying) return;
    let cancelled = false, timer: ReturnType<typeof setTimeout>;
    const abort = new AbortController();
    async function poll() {
      try {
        const response = await fetch("/droid-world/state.json", {signal: abort.signal, cache: "no-store"});
        if (!response.ok) throw new Error("Property state unavailable");
        const state = await response.json();
        if (state.revision !== null && !revisionId(state.revision)) throw new Error("Invalid revision");
        if (cancelled) return;
        const job = readJob(state.job);
        const beforeBuild = job?.phase === "building" && job.baseRevision && job.buildAt !== undefined &&
          Math.floor(Date.now() / 1000) < job.buildAt;
        const next: World = beforeBuild
          ? {revision: job.baseRevision!, job: {id: job.id, phase: "designing", startedAt: job.startedAt}}
          : {revision: state.revision, job};
        setWorld(previous => previous.revision === next.revision && JSON.stringify(previous.job) === JSON.stringify(next.job) ? previous : next);
        setUnavailable(false);
        try {
          if (next.revision) localStorage.setItem(lastWorld, next.revision);
          else localStorage.removeItem(lastWorld);
        } catch { /* The live frame still works. */ }
      } catch {
        if (!cancelled) setUnavailable(true);
      } finally {
        if (!cancelled) timer = setTimeout(poll, 2000);
      }
    }
    void poll();
    return () => { cancelled = true; clearTimeout(timer); abort.abort(); };
  }, [draft, replaying]);

  // A sandboxed document has an opaque origin, so the exact WindowProxy authenticates the channel.
  const sync = useCallback(() => {
    if (clock.current) iframe.current?.contentWindow?.postMessage({
      protocol:propertyProtocol, type:"clock", epoch:clock.current.epoch, playing:clock.current.playing,
    }, "*");
    iframe.current?.contentWindow?.postMessage({protocol: propertyProtocol, type: "context", settings, job}, "*");
  }, [settings.camera, settings.lighting, job]);
  useEffect(() => {
    if (playback) sync();
  }, [playback?.epoch, playback?.playing, sync]);
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (!iframe.current || event.source !== iframe.current.contentWindow || event.origin !== "null") return;
      const message = event.data;
      if (!message || message.protocol !== propertyProtocol) return;
      if (message.type === "ready") sync();
      if (message.type === "controls") onControls?.();
      if (message.type === "camera" && cameraId(message.value)) onChange({camera: message.value});
      if (message.type === "lighting" && lightingMode(message.value)) onChange({lighting: message.value});
    }
    window.addEventListener("message", receive);
    sync();
    return () => window.removeEventListener("message", receive);
  }, [sync, onChange, onControls, revision]);

  if (!revision) return <div className="scene"><p role="status" className="house-fallback">
    {draft != null ? "This house revision is unavailable." : unavailable ? "The house is offline." : "Preparing S.T.’s house…"}
  </p></div>;
  const src = playback ? `/droid-world/replay-release/${revision}/index.html?at=${before ? playback.record.job.startedAt : playback.record.job.buildAt}`
    : `/droid-world/releases/${revision}/index.html${startOnMap ? "#map" : ""}`;
  return <iframe ref={iframe} key={revision} className="property-frame" title="S.T.’s house"
    sandbox="allow-scripts" referrerPolicy="no-referrer" onLoad={sync}
    src={src} />;
}

export function HousePreview() {
  const [settings, setSettings] = useState(defaultHouse);
  const draft = new URLSearchParams(location.search).get("draft");
  return <main className="shell" data-theme="bluehour"><div className="console scene-layout">
    <section className="stage" aria-label="S.T.’s house">
      <DroidHouse settings={settings} onChange={patch => setSettings(previous => ({...previous, ...patch}))}
        startOnMap draft={draft} />
    </section>
  </div></main>;
}
