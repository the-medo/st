import { createRoot } from "react-dom/client";
import { HouseReplay } from "./HouseReplay";
import { Faceplate } from "./Faceplate";
import { HousePreview } from "./DroidHouse";
import "@st/theme/theme.css";
import "./faceplate.css";

const query = new URLSearchParams(location.search);
const replay = query.get("replay");
const preview = query.get("house") === "map";
createRoot(document.getElementById("app")!).render(preview && replay ? <HouseReplay id={replay}/> : preview ? <HousePreview /> : <Faceplate />);
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
