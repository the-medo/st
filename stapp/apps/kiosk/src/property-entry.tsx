import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { readHousehold, type Household } from "./household";
import { PropertyHouse } from "./PropertyHouse";
import { defaultHouse, roomById, type HouseSettings, type Job } from "./scenes/house/plan";
import { emptyMemory, readDeliveries, type Delivery, propertyProtocol, lightingMode, readJob, readObjects } from "./propertyProtocol";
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
  const [listening, setListening] = useState(false);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [household, setHousehold] = useState<Household>();
  const [showHousehold, setShowHousehold] = useState(false);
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
      setListening(event.data.listening === true);
      const home = readHousehold(event.data.household);
      setHousehold(old => JSON.stringify(old) === JSON.stringify(home) ? old : home);
      setShowHousehold(event.data.showHousehold === true);
      const orders = readDeliveries(event.data.deliveries);
      setDeliveries(old => JSON.stringify(old) === JSON.stringify(orders) ? old : orders);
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
      <PropertyHouse household={household} onHousehold={showHousehold ? () => send("household") : undefined} listening={listening} deliveries={deliveries} settings={settings} job={job} objects={objects} startOnMap={location.hash === "#map"}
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
