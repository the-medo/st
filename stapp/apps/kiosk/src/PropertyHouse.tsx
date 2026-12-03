import { useEffect, useRef, useState } from "react";
import { Map as MapIcon } from "lucide-react";
import { HouseMap } from "./HouseMap";
import { activityLabel, lightsOff, roomById, type HouseSettings, type Job } from "./scenes/house/plan";
import { sampleLife } from "./scenes/house/life";
import type { createHouse } from "./scenes/house/renderer";

type Props = {
  settings: HouseSettings;
  onChange: (patch: Partial<HouseSettings>) => void;
  startOnMap?: boolean;
  job: Job | null;
};


export function PropertyHouse({ settings, onChange, job, startOnMap = false }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const engine = useRef<Awaited<ReturnType<typeof createHouse>> | null>(null);
  const [mapOpen, setMapOpen] = useState(startOnMap);
  const [resident, setResident] = useState(() => sampleLife(Date.now() / 1000, job));
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const pinned = settings.camera === "follow" || !Object.hasOwn(roomById, settings.camera) ? null : settings.camera;
  const liveOptions = useRef({ pinned, lighting: settings.lighting, mapOpen, job });
  const room = pinned ?? resident.room;
  const here = room === resident.room;
  const caption = here
    ? resident.label ?? activityLabel[resident.activity]
    : `S.T. is in the ${roomById[resident.room].name.toLowerCase()}`;

  useEffect(() => {
    liveOptions.current = { pinned, lighting: settings.lighting, mapOpen, job };
    engine.current?.configure(pinned, settings.lighting, mapOpen, job);
  }, [pinned, settings.lighting, mapOpen, job]);

  // The resident's route is a function of time. Reopening the house immediately finds him again.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    function tick() {
      const next = sampleLife(Date.now() / 1000, job);
      setResident((previous) =>
        mapOpen || previous.activity !== next.activity || previous.room !== next.room || previous.label !== next.label ? next : previous,
      );
    }
    function visibility() {
      clearInterval(timer);
      if (!document.hidden) {
        tick();
        timer = setInterval(tick, mapOpen ? 180 : 500);
      }
    }
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [mapOpen, job]);

  useEffect(() => {
    const container = host.current!;
    let cancelled = false;
    import("./scenes/house/renderer")
      .then(async ({ createHouse }) => {
        if (cancelled) return;
        const house = await createHouse(container);
        if (cancelled) return house.dispose();
        engine.current = house;
        if (new URLSearchParams(location.search).has("rehearse")) {
          // Local Chromium validation calls this inside the opaque document.
          Object.defineProperty(window, "__stContact", {configurable:true, value:(id:string,target:string) => house.inspectContact(id,target)});
          Object.defineProperty(window, "__stInspectItem", {configurable:true, value:(id: string) => house.inspectItem(id)});
          Object.defineProperty(window, "__stRehearse", {configurable:true, value:(id: string) => house.rehearse(id)});
        }
        const opts = liveOptions.current;
        house.configure(opts.pinned, opts.lighting, opts.mapOpen, opts.job);
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      engine.current?.dispose();
      engine.current = null;
    };
  }, []);

  return (
    <>
      <div
        ref={host}
        className="scene"
        data-room={room}
        data-resident-room={resident.room}
        data-activity={resident.activity}
        data-lighting={lightsOff(settings.lighting) ? "night" : "day"}
      >
        {ready && (
          <span className="scene-description">
            {roomById[room].name}. {caption}.
          </span>
        )}
        {failed && (
          <p className="house-fallback">3D rendering is unavailable. Follow S.T. on the house map.</p>
        )}
      </div>
      <button
        className="house-map-launch"
        aria-label="Open house map"
        aria-haspopup="dialog"
        onClick={() => setMapOpen(true)}
      >
        <MapIcon size={20} aria-hidden="true" />
        <span>
          <strong>{roomById[room].name}</strong>
          <small>{caption}</small>
        </span>
      </button>
      <HouseMap
        open={mapOpen}
        onClose={() => setMapOpen(false)}
        resident={resident}
        pinned={pinned}
        lighting={settings.lighting}
        onLighting={(lighting) => onChange({ lighting })}
        onWatch={(target) => {
          onChange({ camera: target ?? "follow" });
          setMapOpen(false);
        }}
      />
    </>
  );
}
