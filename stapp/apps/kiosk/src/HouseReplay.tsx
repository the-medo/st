import { useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { DroidHouse } from "./DroidHouse";
import { defaultHouse, readJob, readObjects, revisionId, type ObjectMemory, type PropertyJob } from "./propertyProtocol";

export type ReplayRecord = {stageAt: number; revision: string; baseRevision: string; job: PropertyJob & {buildAt: number; clearAt: number};
  objectFrames: {at: number; objects: ObjectMemory; baseObjects?: ObjectMemory}[]};
export type Playback = {record: ReplayRecord; epoch: number; playing: boolean};
function recording(raw: Record<string, unknown>, id: string): ReplayRecord {
  const job = readJob(raw.job);
  if (!revisionId(raw.revision) || !revisionId(raw.baseRevision) || !job || job.id !== id ||
      job.phase !== "building" || job.buildAt === undefined || job.clearAt === undefined ||
      job.buildAt < job.startedAt || job.clearAt <= job.buildAt) throw new Error("Invalid recording");
  const stageAt = typeof raw.stageAt === "number" && raw.stageAt >= job.buildAt && raw.stageAt < job.clearAt
    ? raw.stageAt : job.buildAt;
  const objectFrames = Array.isArray(raw.objectFrames) ? raw.objectFrames
    .filter(f => f && typeof f.at === "number" && Number.isFinite(f.at))
    .map(f => ({at: f.at, objects: readObjects(f.objects), ...(f.baseObjects ? {baseObjects:readObjects(f.baseObjects)} : {})})) : [];
  return {stageAt, objectFrames, revision: raw.revision, baseRevision: raw.baseRevision, job: {...job, buildAt:job.buildAt, clearAt:job.clearAt}};
}
const timestamp = (s: number) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");

export function HouseReplay({id}: {id: string}) {
  const [record, setRecord] = useState<ReplayRecord | null>(null);
  const [failed, setFailed] = useState(false);
  const [settings, setSettings] = useState(defaultHouse);
  const [playing, setPlaying] = useState(true);
  const [time, setTime] = useState(0);
  const anchor = useRef({time:0, wall:performance.now()});
  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) throw new Error("Invalid replay ID");
      const response = await fetch("/droid-world/replays/" + id + ".json", {signal:abort.signal});
      if (!response.ok) throw new Error("Replay unavailable");
      const result = recording(await response.json(), id);
      if (abort.signal.aborted) return;
      anchor.current = {time:0, wall:performance.now()};
      setRecord(result);
    }
    void load().catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [id]);
  const duration = record ? record.job.clearAt - record.job.startedAt : 0;
  useEffect(() => {
    if (!playing || !record) return;
    const tick = () => {
      const t = Math.min(duration, anchor.current.time + (performance.now() - anchor.current.wall) / 1000);
      setTime(t);
      if (t >= duration) setPlaying(false);
    };
    const timer = setInterval(tick, 150);
    return () => clearInterval(timer);
  }, [duration, playing, record]);
  function seek(t: number, run = playing) {
    anchor.current = {time:t, wall:performance.now()};
    setTime(t);
    setPlaying(run);
  }
  if (!record) return <main className="shell" data-theme="bluehour"><p className="house-fallback" role="status">
    {failed ? "This construction replay is unavailable." : "Loading construction replay…"}
  </p></main>;
  return <main className="shell" data-theme="bluehour"><div className="console scene-layout replay-layout">
    <section className="stage" aria-label="Construction replay">
      <DroidHouse settings={settings} onChange={patch => setSettings(previous => ({...previous, ...patch}))}
        playback={{record, epoch:record.job.startedAt + time, playing}} />
    </section>
    <footer className="replay-controls" aria-label="Playback controls">
      <button aria-label="Restart replay" title="Restart" onClick={() => seek(0, true)}><RotateCcw size={18}/></button>
      <button aria-label={playing ? "Pause replay" : "Play replay"} title={playing ? "Pause" : "Play"}
        onClick={() => seek(time >= duration ? 0 : time, !playing)}>{playing ? <Pause size={18}/> : <Play size={18}/>}</button>
      <button className="replay-build" onClick={() => seek(record.stageAt - record.job.startedAt)} aria-label="Jump to building">Build</button>
      <label className="replay-position">Construction replay
        <input aria-label="Replay position" type="range" min="0" max={duration} step="0.1" value={time}
          onChange={event => seek(Number(event.target.value))} />
      </label>
      <output aria-label="Replay time">{timestamp(time)} / {timestamp(duration)}</output>
    </footer>
  </div></main>;
}
