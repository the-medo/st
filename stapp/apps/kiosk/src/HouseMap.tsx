import { Compass, Crosshair, Moon, ScanEye, Sun, SunMoon, X } from "lucide-react";
import { memo } from "react";
import { Dialog } from "./Dialog";
import {
  activityLabel, doors, doorTo, doorWidth, roomById, roomDepth, rooms, roomWidth,
  type DroidActivity, type Lighting, type Room, type RoomId,
} from "./scenes/house/plan";
import "./house-map.css";

type Resident = { room: RoomId; x: number; z: number; activity: DroidActivity; label?: string; construction?: { target: RoomId; stage: number } };
type Props = {
  open: boolean; resident: Resident; pinned: RoomId | null; lighting: Lighting;
  onClose: () => void; onWatch: (room: RoomId | null) => void; onLighting: (value: Lighting) => void;
};

const unit = 20;
const width = roomWidth * unit, depth = roomDepth * unit;
const minCol = Math.min(...rooms.map(room => room.col)), minRow = Math.min(...rooms.map(room => room.row));
const columns = Math.max(...rooms.map(room => room.col)) - minCol + 1;
const rows = Math.max(...rooms.map(room => room.row)) - minRow + 1;
const planWidth = columns * width, planDepth = rows * depth;

// The plan drawings use a 160 × 120 room grid with north at the top.
function Rosette({ x, y, r = 5 }: { x: number; y: number; r?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${r / 6})`}>
      <circle r="5.6" fill="var(--map-paper)" />
      {[0, 60, 120, 180, 240, 300].map(angle =>
        <ellipse key={angle} cx="0" cy="-2.5" rx="1.55" ry="3.1" transform={`rotate(${angle})`} fill="var(--map-leaf)" />)}
      <circle r="1.1" fill="currentColor" />
    </g>
  );
}

function Chair({ x, y, angle = 0 }: { x: number; y: number; angle?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${angle})`}>
      <rect x="-10" y="-10" width="20" height="23" rx="3.2" fill="var(--map-soft)" />
      <rect x="-8" y="-7" width="16" height="14" rx="2.5" />
      <rect x="-11" y="-11" width="22" height="5" rx="1.8" />
      <path d="M-9 10h18" />
    </g>
  );
}

function Furniture({ room }: { room: Room }) {
  switch (room.kind) {
    case "garden": return <>
      <path d="M56 0v30q0 12 18 18l6 3M5 61l38 3" strokeWidth="4" opacity=".3" />
      {[[31,23],[16,34],[138,22],[131,85],[27,93]].map(([x,y]) => <Rosette key={x} x={x} y={y} r={10} />)}
      <rect x="98" y="12" width="35" height="14" rx="2" /><path d="M100 16h31m-31 6h31" />
    </>;
    case "extension": return null;
    case "greenhouse": return <>
      <rect x="12" y="12" width="54" height="30" rx="1.8" />
      <rect x="15" y="15" width="48" height="24" rx="1" fill="var(--map-soft)" />
      {[24, 39, 54].map(x => [21, 33].map(y => <Rosette key={x + "-" + y} x={x} y={y} r={4.6} />))}
      <rect x="99" y="12" width="48" height="21" rx="1.5" />
      {[108, 123, 138].map(x => <Rosette key={x} x={x} y={22} r={6.2} />)}
      <rect x="10" y="86" width="30" height="16" rx="1.5" />
      <circle cx="18" cy="94" r="3.5" /><circle cx="29" cy="94" r="3.5" />
    </>;
    case "patio": return <>
      <g transform="translate(30 31)">
        <path d="M-21 -10l11 -11h20l11 11v17l-12 12h-18l-12 -12z" fill="var(--map-soft)" />
        <path d="M0 0l-21 -10m21 10l-10 -21m10 21l10 -21M0 0l21 -10M0 0l21 7M0 0l9 19M0 0l-9 19M0 0l-21 7" opacity=".6" />
        <circle r="2" fill="currentColor" />
      </g>
      <circle cx="38" cy="60" r="8" />
      <g transform="translate(119 48) rotate(-8)">
        <rect x="-12" y="-24" width="24" height="43" rx="2.5" fill="var(--map-soft)" />
        <path d="M-8 -21v36m5 -36v36m6 -36v36m5 -36v36M-12 -6h24" opacity=".7" />
        <path d="M-15 -8v19m30 -19v19" strokeWidth="2" />
      </g>
      <path d="M56 8h29m5 0h8M56 11h20" opacity=".58" />
    </>;
    case "reading": return <>
      <rect x="18" y="16" width="44" height="15" rx="1.2" />
      <path d="M20 20h40m-20 1v8m5 -7v7m4 -7v7m4 -7v7m4 -7v7" opacity=".75" />
      <Rosette x={28} y={21} r={6.5} />
      <rect x="53" y="39" width="77" height="43" rx="2" fill="var(--map-soft)" opacity=".55" />
      <rect x="56" y="42" width="71" height="37" rx="1" opacity=".6" />
      <Chair x={120} y={43} angle={-15} />
      <Rosette x={142} y={76} r={9} />
    </>;
    case "kitchen": return <>
      <path d="M9 10h43v14H25v23H9z" fill="var(--map-soft)" />
      <rect x="13" y="13" width="15" height="8" rx="2" />
      <path d="M20 13v-3m14 4h13m-13 3h13m-13 3h13" />
      <rect x="107" y="11" width="43" height="17" rx="1" />
      {[115, 128, 141].map((x, i) => <g key={x}><circle cx={x} cy="19" r="4.3" /><circle cx={x} cy="19" r={i === 1 ? 2 : 1.4} /></g>)}
      <rect x="12" y="76" width="19" height="30" rx="2" />
      <path d="M12 86h19m-4 3v7" />
    </>;
    case "workroom": return <>
      {[10, 34].map(x => <g key={x}>
        <rect x={x} y="12" width="21" height="22" rx="1.4" fill="var(--map-soft)" />
        {[16, 21, 26].map(y => <g key={y}><path d={`M${x + 3} ${y}h10`} /><circle cx={x + 16} cy={y} r=".9" fill="currentColor" /></g>)}
      </g>)}
      <rect x="95" y="16" width="56" height="24" rx="1.7" fill="var(--map-soft)" />
      <path d="M99 23l20 -2m4 0l22 2" strokeWidth="2.8" />
      <rect x="109" y="30" width="22" height="5" rx="1" />
      <circle cx="135" cy="32" r="1.6" />
      <Chair x={118} y={53} angle={173} />
    </>;
    case "charging": return <>
      <g transform="translate(43 37)">
        <ellipse rx="23" ry="18" fill="var(--map-soft)" /><ellipse rx="17.5" ry="13" />
        <path d="M-17 8v-15q17 -11 34 0v15" strokeWidth="2.1" />
        <path d="M1 -7l-6 7h5l-2 6 8 -9H1z" fill="currentColor" stroke="none" />
      </g>
      <rect x="109" y="13" width="35" height="18" rx="2" />
      <path d="M114 17h17m-17 4h12m-12 4h14" opacity=".72" /><circle cx="138" cy="20" r="2.4" />
    </>;
  }
}

function Doorways() {
  const edges = rooms.flatMap(({ id, col, row }) => {
    const edges = [];
    // Both sliding leaves retract into the shared wall on either side of the crossing.
    for (const axis of ["east", "south"] as const) {
      const across = rooms.find(other => other.col === col + Number(axis === "east") && other.row === row + Number(axis === "south"));
      if (!across) continue;
      const connected = doors.some(([a, b]) => (a === id && b === across.id) || (a === across.id && b === id));
      const local = doorTo(id, across.id);
      const gap = unit * doorWidth;
      const length = axis === "east" ? depth : width;
      const middle = axis === "east" ? (roomDepth / 2 + local.z) * unit : (roomWidth / 2 + local.x) * unit;
      const start = middle - gap / 2, end = middle + gap / 2;
      const transform = axis === "east"
        ? `translate(${(col + 1) * width} ${row * depth})`
        : `translate(${col * width} ${(row + 1) * depth}) matrix(0 1 1 0 0 0)`;
      edges.push(<g key={id + axis} transform={transform}>
        <path className="house-map-wall" d={connected ? `M0 0V${start}M0 ${end}V${length}` : `M0 0V${length}`} />
        {connected && [start, end].map((jamb, index) => <g key={index} transform={`translate(0 ${jamb}) scale(1 ${index ? -1 : 1})`}>
          <rect className="house-map-pocket" x="-2.25" y={-gap / 2} width="4.5" height={gap / 2} />
          <path className="house-map-door" d={`M0 ${-gap / 2 + 3.3}V3.3`} />
          <path className="house-map-slide" d="M4.8 7V-4m-1.6 2.4L4.8 -4l1.6 2.4" />
        </g>)}
      </g>);
    }
    return edges;
  });
  return <>{edges}</>;
}

function Footprint({ room, stage }: { room: Room; stage: number }) {
  return <>{room.parts?.filter(p => p.stage < stage).map((part, i) => {
    const [x, , z] = part.position, [w, , d] = part.size;
    return <g key={i} transform={`translate(${width/2+x*unit} ${depth/2+z*unit}) rotate(${-(part.rotation?.[1] ?? 0)*180/Math.PI})`}
      fill={part.color} fillOpacity=".42">
      {part.shape === "box"
        ? <rect x={-w*unit/2} y={-d*unit/2} width={w*unit} height={d*unit} />
        : <ellipse rx={w*unit/2} ry={d*unit/2} />}
    </g>;
  })}</>;
}
const Blueprint = memo(function Blueprint({ site, stage }: { site?: string; stage: number }) {
  return <>
    {rooms.map(room => <g key={room.id} transform={`translate(${room.col * width} ${room.row * depth})`}>
      <rect width={width} height={depth} fill={room.paper} />
      <g className="house-map-fixtures" color={room.ink}>
        <Furniture room={room} /><Footprint room={room} stage={room.id === site ? stage : Infinity} />
      </g>
      {[[0,-1],[1,0],[0,1],[-1,0]].map(([dc,dr],i) =>
        rooms.some(other => other.col === room.col+dc && other.row===room.row+dr) ? null :
          <path key={i} className="house-map-perimeter" d={[`M0 0H${width}`,`M${width} 0v${depth}`,
            `M0 ${depth}H${width}`,`M0 0V${depth}`][i]} />)}
    </g>)}
    <Doorways />
  </>;
});

function ResidentMark({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`} className="house-map-mark">
    <circle r="9.3" fill="#aa4429" fillOpacity=".14" />
    <circle r="6.8" fill="#a84328" stroke="#fff9e9" strokeWidth="1.6" />
    <rect x="-4.2" y="-2.1" width="8.4" height="4.7" rx="1.9" fill="#fff5df" />
    <circle cx="-1.9" cy=".2" r="1.1" fill="#603323" /><circle cx="1.9" cy=".2" r="1.1" fill="#603323" />
  </g>;
}

export function HouseMap({ open, onClose, resident, pinned, onWatch, lighting, onLighting }: Props) {
  const here = roomById[resident.room];
  const watch = (room: RoomId | null) => { onWatch(room); onClose(); };
  const lightingModes = [["auto", "Auto", SunMoon], ["day", "Day", Sun], ["night", "Night", Moon]] as const;
  const markerX = (here.col + 0.5) * width + resident.x * unit;
  const markerY = (here.row + 0.5) * depth + resident.z * unit;

  return (
    <Dialog open={open} onClose={onClose} className="house-map-dialog" labelledBy="house-map-title" dismissOnBackdrop>
      {open && <>
        <header className="house-map-header">
          <div className="house-map-title"><Compass size={24} aria-hidden="true" /><h2 id="house-map-title">House map</h2></div>
          <div className="house-map-resident" aria-live="polite">
            <svg viewBox="-10 -10 20 20" aria-hidden="true"><ResidentMark x={0} y={0} /></svg>
            <div><strong>S.T. · {here.name}</strong><span>{resident.label ?? activityLabel[resident.activity]}</span></div>
          </div>
          <button type="button" className="house-map-close" onClick={onClose} aria-label="Close house map"><X size={20} /></button>
        </header>
        <div className="house-map-sheet">
          <div className="house-map-drawing" style={{
            aspectRatio: planWidth / planDepth,
            width: `min(calc(100cqw - 30px), calc(${100*planWidth/planDepth}cqh - ${30*planWidth/planDepth}px))`,
            minWidth: `${columns * 64}px`,
          }}>
            <svg className="house-map-lines" viewBox={`${minCol*width} ${minRow*depth} ${planWidth} ${planDepth}`} aria-hidden="true">
              <Blueprint site={resident.construction?.target} stage={Math.ceil(resident.construction?.stage ?? 0)} />
              <ResidentMark x={markerX} y={markerY} />
            </svg>
            <div className="house-map-room-targets" role="group" aria-label="Watch a room" style={{ gridTemplateColumns: `repeat(${columns},1fr)`, gridTemplateRows: `repeat(${rows},1fr)` }}>
              {rooms.map(room => {
                const nearLabel = resident.room === room.id && resident.z > 0.70 && Math.abs(resident.x) < 3.2;
                return <button key={room.id} type="button" aria-label={`Watch ${room.name}`} aria-pressed={pinned === room.id}
                  style={{ gridColumn: room.col - minCol + 1, gridRow: room.row - minRow + 1 }} onClick={() => watch(room.id)}>
                  <span className={nearLabel ? "house-map-room-label raised" : "house-map-room-label"}>
                    {pinned === room.id && <ScanEye size={14} aria-hidden="true" />}{room.name}
                  </span>
                </button>;
              })}
            </div>
          </div>
        </div>
        <footer className="house-map-footer">
          <button type="button" className="house-map-follow" aria-pressed={pinned === null} onClick={() => watch(null)}>
            <Crosshair size={17} />Follow S.T.
          </button>
          <div className="house-map-lighting" role="group" aria-label="House lighting">
            <span>Lights</span>
            <div>{lightingModes.map(([value, name, Icon]) =>
              <button type="button" key={value} aria-pressed={lighting === value} onClick={() => onLighting(value)}><Icon size={16} />{name}</button>)}</div>
          </div>
        </footer>
      </>}
    </Dialog>
  );
}
