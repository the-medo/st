import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PropertyHouse } from "./PropertyHouse";
import { defaultHouse, roomById, type HouseSettings, type Job } from "./scenes/house/plan";
import { emptyMemory, propertyProtocol, lightingMode, readJob, readObjects } from "./propertyProtocol";
import "@st/theme/theme.css";
import "./faceplate.css";

const embedded = parent !== window;
const hostOrigin = location.origin;
function send(type: string, value?: string) {
  if (embedded) parent.postMessage({protocol: propertyProtocol, type, value}, hostOrigin);
}

function Property() {
  const [settings, setSettings] = useState<HouseSettings>(defaultHouse);
  const [job, setJob] = useState<Job | null>(null);
  const [objects, setObjects] = useState(emptyMemory);
  useEffect(() => {
    function configure(event: MessageEvent) {
      if (!embedded || event.source !== parent || event.origin !== hostOrigin ||
          event.data?.protocol !== propertyProtocol || event.data.type !== "context") return;
      const selection = event.data.settings;
      if (!selection || !lightingMode(selection.lighting)) return;
      const camera = typeof selection.camera === "string" && Object.hasOwn(roomById, selection.camera)
        ? selection.camera : "follow";
      setSettings(previous => previous.camera === camera && previous.lighting === selection.lighting
        ? previous : {camera, lighting: selection.lighting});
      const next = readJob(event.data.job);
      setJob(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
      const memory = readObjects(event.data.objects);
      setObjects(previous => JSON.stringify(previous) === JSON.stringify(memory) ? previous : memory);
    }
    window.addEventListener("message", configure);
    send("ready");
    return () => window.removeEventListener("message", configure);
  }, []);
  return <main className="shell" data-theme="bluehour"><div className="console scene-layout">
    <section className="stage" aria-label="S.T.’s house" onClick={event => {
      if (event.target instanceof Element && event.target.closest(".scene")) send("controls");
    }}>
      <PropertyHouse settings={settings} job={job} objects={objects} startOnMap={location.hash === "#map"}
        onChange={patch => {
          if (embedded) {
            if (patch.camera !== undefined) send("camera", patch.camera);
            if (patch.lighting !== undefined) send("lighting", patch.lighting);
          } else setSettings(previous => ({...previous, ...patch}));
        }} />
    </section>
  </div></main>;
}
createRoot(document.getElementById("app")!).render(<Property />);
