import { Clapperboard, FolderOpen, Link as LinkIcon, MoveHorizontal, ShieldCheck } from "lucide-react";
import { useId, useState, type CSSProperties } from "react";
import type { Service } from "../../lib/types";
import audiobookshelf from "../../assets/service-logos/audiobookshelf.svg";
import jellyfin from "../../assets/service-logos/jellyfin.png";
import seerr from "../../assets/service-logos/seerr.svg";
import sonarr from "../../assets/service-logos/sonarr.png";
import radarr from "../../assets/service-logos/radarr.png";
import chaptarr from "../../assets/service-logos/chaptarr.png";
import prowlarr from "../../assets/service-logos/prowlarr.png";
import qbittorrent from "../../assets/service-logos/qbittorrent.svg";
import "./media-server.css";

// One coordinate system keeps the HTML links and their SVG connections aligned.
// The diagram describes the deployed topology; it is not a live health display.
const WIDTH = 640;
const HEIGHT = 600;
type Position = { x: number; y: number; width: number; height: number };
const appNodes = [
  { id: "seerr", logo: seerr, description: "Requests", x: 18, y: 32, width: 142, height: 62 },
  { id: "prowlarr", logo: prowlarr, description: "Find releases", x: 18, y: 244, width: 142, height: 62 },
  { id: "sonarr", logo: sonarr, description: "TV series", x: 244, y: 88, width: 142, height: 62 },
  { id: "radarr", logo: radarr, description: "Movies", x: 244, y: 174, width: 142, height: 62 },
  { id: "chaptarr", logo: chaptarr, description: "Books & audio", x: 244, y: 260, width: 142, height: 62 },
  { id: "qbittorrent", logo: qbittorrent, description: "Downloads", x: 464, y: 143, width: 146, height: 64 },
  { id: "jellyfin", logo: jellyfin, description: "Movies & TV", x: 18, y: 397, width: 166, height: 62 },
  { id: "audiobookshelf", logo: audiobookshelf, description: "Read & listen", x: 18, y: 503, width: 166, height: 62 },
] as const;
const storageNodes = [
  { id: "downloads", name: "Downloads", description: "Incoming files", x: 466, y: 397, width: 144, height: 62 },
  { id: "video", name: "Movies & TV", description: "Media library", x: 244, y: 397, width: 142, height: 62 },
  { id: "books", name: "Books & audio", description: "Media library", x: 244, y: 503, width: 142, height: 62 },
] as const;
const connections = [
  { from: "seerr", to: "sonarr", path: "M160 63 H184 Q194 63 194 73 V102 Q194 112 204 112 H240" },
  { from: "seerr", to: "radarr", path: "M160 63 H184 Q194 63 194 73 V188 Q194 198 204 198 H240" },
  { from: "prowlarr", to: "sonarr", path: "M160 275 H206 Q216 275 216 265 V144 Q216 134 226 134 H240" },
  { from: "prowlarr", to: "radarr", path: "M160 275 H206 Q216 275 216 265 V230 Q216 220 226 220 H240" },
  { from: "prowlarr", to: "chaptarr", path: "M160 275 H206 Q216 275 216 285 V288 Q216 298 226 298 H240" },
  { from: "sonarr", to: "qbittorrent", path: "M386 119 H415 Q425 119 425 129 V165 Q425 175 435 175 H460" },
  { from: "radarr", to: "qbittorrent", path: "M386 205 H415 Q425 205 425 195 V185 Q425 175 435 175 H460" },
  { from: "chaptarr", to: "qbittorrent", path: "M386 291 H415 Q425 291 425 281 V185 Q425 175 435 175 H460" },
  { from: "qbittorrent", to: "downloads", path: "M537 207 V393" },
  { from: "downloads", to: "video", path: "M466 428 H390" },
  { from: "downloads", to: "books", path: "M466 428 H432 Q420 428 420 440 V522 Q420 534 408 534 H390" },
  { from: "video", to: "jellyfin", path: "M244 428 H188" },
  { from: "books", to: "audiobookshelf", path: "M244 534 H188" },
];
const appId = (service: Service) => service.name.trim().toLowerCase();
export const isMediaService = (service: Service) => service.category.trim().toLowerCase() === "media";
const position = ({ x, y, width, height }: Position): CSSProperties => ({
  left: `${x / WIDTH * 100}%`, top: `${y / HEIGHT * 100}%`,
  width: `${width / WIDTH * 100}%`, height: `${height / HEIGHT * 100}%`,
});

export function MediaServer({ services }: { services: Service[] }) {
  const id = useId();
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const active = hovered ?? focused;
  if (!services.length) return null;
  const nodes = appNodes.flatMap(node => {
    const service = services.find(item => appId(item) === node.id);
    return service ? [{ ...node, service }] : [];
  });
  const available = new Set<string>(nodes.map(node => node.id));
  if (available.has("qbittorrent")) available.add("downloads");
  if (["jellyfin", "sonarr", "radarr"].some(name => available.has(name))) available.add("video");
  if (["audiobookshelf", "chaptarr"].some(name => available.has(name))) available.add("books");
  const extras = services.filter(service => !nodes.some(node => node.service === service));
  const hasRequests = available.has("seerr") && (available.has("sonarr") || available.has("radarr"));
  const hasIndexers = available.has("prowlarr") && ["sonarr", "radarr", "chaptarr"].some(name => available.has(name));
  return <section className="media-server" aria-labelledby={`${id}-title`}>
    <header className="media-header">
      <h2 id={`${id}-title`}><Clapperboard size={18} aria-hidden="true" />Media server</h2>
      <span>Click an app to open it</span>
    </header>
    {!!nodes.length && <>
      <p className="media-sr-only" id={`${id}-description`}>
        Seerr sends requests to Sonarr and Radarr. Prowlarr finds releases for Sonarr, Radarr and Chaptarr.
        These library managers send downloads to qBittorrent, which runs through Gluetun's VPN.
        Completed downloads are imported by the managers into the movie, TV, book and audiobook libraries.
        Jellyfin plays movies and TV; Audiobookshelf opens books and audiobooks. App links open in a new tab.
      </p>
      <div className="media-map-scroll" tabIndex={0} role="group" aria-label="Media stack diagram"
        aria-describedby={`${id}-description`}>
        <div className="media-map" style={{ aspectRatio: `${WIDTH} / ${HEIGHT}` }}>
          {available.has("qbittorrent") && <div className="media-vpn" style={position({ x: 452, y: 100, width: 170, height: 168 })}>
            <span className="media-vpn-label"><ShieldCheck size={13} aria-hidden="true" />VPN · Gluetun</span>
            <span className="media-vpn-note">VPN drops, downloads stop</span>
          </div>}
          <svg className="media-wires" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true">
            <defs>
              <marker id={`${id}-arrow`} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
                <path d="M0 0 L7 3.5 L0 7 Z" fill="#78bd9e" />
              </marker>
              <marker id={`${id}-arrow-active`} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
                <path d="M0 0 L7 3.5 L0 7 Z" fill="#b2f3c9" />
              </marker>
            </defs>
            {connections.filter(edge => available.has(edge.from) && available.has(edge.to)).map(edge => {
              const highlighted = active === edge.from || active === edge.to;
              return <path key={`${edge.from}-${edge.to}`} d={edge.path} className="media-wire"
                data-from={edge.from} data-to={edge.to} data-highlight={active ? highlighted : undefined}
                markerEnd={`url(#${id}-arrow${highlighted ? "-active" : ""})`} />;
            })}
            {hasRequests && <text x="193" y="45" className="media-wire-label">requests</text>}
            {hasIndexers && <text x="90" y="329" className="media-wire-label">finds releases</text>}
            {available.has("qbittorrent") && <text x="539" y="356" className="media-wire-label media-wire-label-backed">downloads</text>}
            {available.has("downloads") && (available.has("video") || available.has("books")) && <text x="439" y="480" className="media-wire-label">imported</text>}
            {available.has("video") && available.has("jellyfin") && <text x="214" y="414" className="media-wire-label">plays</text>}
            {available.has("books") && available.has("audiobookshelf") && <text x="214" y="520" className="media-wire-label">plays</text>}
          </svg>
          {nodes.map(node => <a className="media-node media-app" key={node.id} style={position(node)}
            href={node.service.url} target="_blank" rel="noopener noreferrer" data-app={node.id}
            aria-label={`${node.service.name} (opens in a new tab)`}
            onPointerEnter={() => setHovered(node.id)} onPointerLeave={() => setHovered(null)}
            onFocus={() => setFocused(node.id)} onBlur={() => setFocused(null)}>
            <img src={node.logo} alt="" width="26" height="26" />
            <span><strong>{node.service.name}</strong><small>{node.description}</small></span>
          </a>)}
          {storageNodes.filter(node => available.has(node.id)).map(node => <div key={node.id}
            className="media-node media-storage" style={position(node)}>
            <FolderOpen size={22} aria-hidden="true" /><span><strong>{node.name}</strong><small>{node.description}</small></span>
          </div>)}
        </div>
      </div>
      <div className="media-map-footer">
        <span className="media-legend"><i className="media-legend-app" />Apps<i className="media-legend-folder" />Library folders</span>
        <span className="media-scroll-hint"><MoveHorizontal size={13} aria-hidden="true" />Scroll to explore</span>
        <span className="media-hover-hint">Hover to follow connections</span>
      </div>
    </>}
    {!!extras.length && <ul className="media-extra-links">
      {extras.map(service => <li key={service.name + service.url}>
        <a href={service.url} target="_blank" rel="noopener noreferrer" aria-label={`${service.name} (opens in a new tab)`}>
          <LinkIcon size={16} aria-hidden="true" />{service.name}
        </a>
      </li>)}
    </ul>}
  </section>;
}
