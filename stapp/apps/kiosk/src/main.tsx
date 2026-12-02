import { createRoot } from "react-dom/client";
import App from "./App";
import { HousePreview } from "./DroidHouse";
import "@st/theme/theme.css";
import "./faceplate.css";

const housePreview = new URLSearchParams(location.search).get("house") === "map";
createRoot(document.getElementById("app")!).render(housePreview ? <HousePreview /> : <App />);
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
