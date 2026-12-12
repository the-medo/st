import { useEffect, useMemo, useRef, useState } from "react";
import type { Household } from "./household";
import { Radio, Map as MapIcon } from "lucide-react";
import { HouseMap } from "./HouseMap";
import {emptyMemory,type ObjectMemory,type Delivery} from "./propertyProtocol";
import { activityLabel, lightsOff, roomById, type HouseSettings, type Job } from "./scenes/house/plan";
import { createHouseWorld } from "./scenes/house/life";
import type { createHouse } from "./scenes/house/renderer";

type Props = {
  settings: HouseSettings;
  onChange: (patch: Partial<HouseSettings>) => void;
  startOnMap?: boolean;
  job: Job | null;
  household?: Household;
  onHousehold?: () => void;
  objects?:ObjectMemory; listening?:boolean; deliveries?: Delivery[];
};


export function PropertyHouse({ household, onHousehold, settings, onChange, job, objects=emptyMemory, listening=false, deliveries, startOnMap = false }: Props) {
  const world = useMemo(()=>createHouseWorld(objects, undefined, deliveries, household),[objects, deliveries, household]);
  const host = useRef<HTMLDivElement>(null);
  const engine = useRef<Awaited<ReturnType<typeof createHouse>> | null>(null);
  const [mapOpen, setMapOpen] = useState(startOnMap);
  const [resident, setResident] = useState(() => world.life.sample(Date.now() / 1000, job));
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const epoch = Date.now()/1000;
  const order = deliveries?.find(d => epoch >= d.startedAt && epoch < d.unloadedAt + 10);
  const attending = listening || !!order;
  const showMap = mapOpen && !attending;
  const pinned = attending || settings.camera === "follow" || !Object.hasOwn(roomById, settings.camera) ? null : settings.camera;
  const liveOptions = useRef({ pinned, lighting: settings.lighting, mapOpen:showMap, job, world, listening });
  const room = pinned ?? resident.room;
  const here = room === resident.room;
  const caption = here
    ? resident.label ?? activityLabel[resident.activity]
    : `S.T. is in the ${roomById[resident.room].name.toLowerCase()}`;

  useEffect(() => {
    liveOptions.current = { pinned, lighting: settings.lighting, mapOpen:showMap, job, world, listening };
    engine.current?.configure(pinned, settings.lighting, showMap, job, world, listening);
  }, [pinned, settings.lighting, showMap, job, world, listening]);

  // The resident's route is a function of time. Reopening the house immediately finds him again.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    function tick() {
      const next = world.life.sample(Date.now() / 1000, job);
      setResident((previous) =>
        deliveries?.some(d => Date.now()/1000 >= d.startedAt-1 && Date.now()/1000 <= d.clearAt+1) || mapOpen || previous.activity !== next.activity || previous.room !== next.room || previous.label !== next.label ? next : previous,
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
  }, [mapOpen, job, world, deliveries]);

  useEffect(() => {
    const container = host.current!;
    let cancelled = false;
    import("./scenes/house/renderer")
      .then(async ({ createHouse }) => {
        if (cancelled) return;
        const house = await createHouse(container,liveOptions.current.world);
        if (cancelled) return house.dispose();
        engine.current = house;
        if (new URLSearchParams(location.search).has("rehearse")) {
          // Local Chromium validation calls this inside the opaque document.
          Object.defineProperty(window, "__stContact", {configurable:true, value:(id:string,target:string) => house.inspectContact(id,target)});
          Object.defineProperty(window, "__stInspectFixture", {configurable:true, value:(id:string) => house.inspectFixture(id)});
          Object.defineProperty(window, "__stInspectItem", {configurable:true, value:(id: string) => house.inspectItem(id)});
          Object.defineProperty(window, "__stRehearse", {configurable:true, value:(id: string) => house.rehearse(id)});
        }
        const opts = liveOptions.current;
        house.configure(opts.pinned, opts.lighting, opts.mapOpen, opts.job, opts.world, opts.listening);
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
        data-listening={listening}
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
      {order && !listening && <output className="delivery-countdown" aria-live="off">{order.name} · {epoch < order.arrivesAt
        ? "Van in " + Math.ceil(order.arrivesAt - epoch) + "s" : epoch < order.unloadedAt ? "Van at the door" : "Delivered"}</output>}
      {onHousehold && !attending && !showMap && <button
        className="household-launch" data-live={!!household} aria-haspopup="dialog"
        aria-label="Around the house" onClick={onHousehold}>
        <Radio size={18}/>{household ? "Live" : "Household"}
      </button>}
      {!listening && <button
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
      </button>}
      <HouseMap
        open={showMap}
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
