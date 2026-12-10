import { useEffect, useState } from "react";
import App from "./App";

const preference = "stapp-faceplate-night-mode";

function lastNightMode() {
  try { return localStorage.getItem(preference) === "on"; }
  catch { return false; }
}

export function Faceplate() {
  // Wait for the initial power event before starting a cached WebGL scene.
  const [night, setNight] = useState<boolean | null>(null);
  useEffect(() => {
    const power = new EventSource("/api/faceplate-power");
    const offline = () => setNight(previous => previous ?? lastNightMode());
    // Let the installed offline dashboard open even if the network connection stalls.
    const startup = window.setTimeout(offline, 4000);
    power.onerror = offline;
    power.onmessage = ({ data }) => {
      clearTimeout(startup);
      if (data !== "true" && data !== "false") return offline();
      const asleep = data === "true";
      try { localStorage.setItem(preference, asleep ? "on" : "off"); }
      catch { /* The live control also works without storage. */ }
      setNight(asleep);
    };
    return () => { clearTimeout(startup); power.close(); };
  }, []);
  useEffect(() => {
    if (!night) return;
    const title = document.title;
    document.title = title + " (night mode)";
    return () => { document.title = title; };
  }, [night]);
  return night === false ? <App /> : <main aria-label={night ? "Faceplate standby" : "Connecting faceplate"} style={{ position: "fixed", inset: 0, background: "black" }} />;
}
