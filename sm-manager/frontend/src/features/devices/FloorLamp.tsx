import { useId, useRef, useState } from "react";
import { ArrowDownUp, Palette, Sun } from "lucide-react";
import type { ConnectedDevice, Control, FloorLampLayout } from "../../../../packages/device-dashboard";
import { Modal } from "../../components/Ui";
import { api } from "../../lib/api";
import { endpoint, Setting, useDeviceCommand } from "./deviceControls";

const sockets = ["Top", "Middle", "Bottom"] as const;

function LampSilhouette({ bulbs }: { bulbs: (ConnectedDevice | undefined)[] }) {
  const id = useId();
  const metal = `url(#${id}-metal)`;
  return (
    <svg
      className="dd-lamp-art"
      viewBox="0 0 142 390"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label="Black floor lamp with three cylindrical shades, pointing right, left and right"
    >
      <defs>
        <linearGradient id={id + "-metal"}>
          <stop stopColor="#25272a" />
          <stop offset=".24" stopColor="#434649" />
          <stop offset=".63" stopColor="#1f2021" />
          <stop offset="1" stopColor="#313335" />
        </linearGradient>
      </defs>
      <g className="dd-guides" fill="none" strokeDasharray="2 4">
        <path d="M92 49H142 M43 147H142 M100 245H142" />
      </g>
      <path d="M74 370c22 9 44-1 67 1" fill="none" stroke="#37383a" strokeWidth="2" />
      <ellipse cx="67" cy="374" rx="33" ry="3" fill="currentColor" opacity=".09" />
      <path d="M34 365q33-11 65 0v5c-1 10-63 10-65 0z" fill="#222426" stroke="#656668" strokeWidth=".8" />
      <ellipse cx="66.5" cy="365" rx="32.5" ry="7" fill={metal} />
      <path d="M64 17h5v348q-2.5 2-5 0z" fill={metal} stroke="#68696a" strokeWidth=".7" />
      <path d="M67 43h10 M67 143H40 M67 242l17-4" stroke="#535456" strokeWidth="4.3" strokeLinecap="round" />
      {[
        [82, 49, -15],
        [37, 147, 15],
        [92, 245, -15],
      ].map(([x, y, angle], i) => {
        const bulb = bulbs[i];
        const on = bulb?.available && bulb.status === "on";
        const rgb = bulb?.controls.find((c) => c.kind === "color");
        return (
          <g key={i} transform={`translate(${x} ${y}) rotate(${angle})`}>
            <path d="M-11-18Q0-22 11-18v35q-11 5-22 0z" fill={metal} stroke="#6b6d6e" strokeWidth=".8" />
            <ellipse cy="-18" rx="11" ry="2.5" fill="#555759" />
            <ellipse
              cy="17"
              rx="10.8"
              ry="2.5"
              fill={on ? (rgb?.kind === "color" && rgb.value) || "#b7b7ad" : "#1d1f20"}
            />
          </g>
        );
      })}
    </svg>
  );
}

function BulbControls({
  device,
  position,
  refresh,
  stale,
}: {
  device: ConnectedDevice;
  position: string;
  refresh: () => void;
  stale: boolean;
}) {
  const { busy, notice, send } = useDeviceCommand(device, refresh);
  const [editing, setEditing] = useState(false);
  const [brightness, setBrightness] = useState<number | null>(null);
  const pendingLevel = useRef<number | null>(null);
  const heading = useId();
  const power = device.controls.find((c) => c.kind === "power");
  const level = device.controls.find(
    (c): c is Extract<Control, { kind: "range" }> => c.key === "brightness" && c.kind === "range",
  );
  const colours = device.controls.filter((c) => c.key === "color" || c.key === "temperature");
  const rgb = colours.find((c) => c.kind === "color");
  const temp = colours.find((c) => c.kind === "range");
  const mode =
    device.readings.find((r) => r.label === "Scene")?.value ??
    (rgb?.kind === "color" ? rgb.value : null) ??
    (temp?.kind === "range" && temp.value ? temp.value + " K" : null);
  const disabled = !device.available || stale || busy;
  const percent = brightness ?? level?.value;
  async function commitBrightness() {
    const next = pendingLevel.current;
    pendingLevel.current = null;
    if (level && next !== null && next !== level.value && !disabled) await send(level, next);
    setBrightness(null);
  }
  return (
    <article className="dd-socket" aria-labelledby={heading} data-device="light">
      <header>
        <div>
          <h3 id={heading}>{position} bulb</h3>
          <span className="dd-lamp-mode">
            {device.available ? mode || (device.status === "on" ? "On" : "Off") : "Unavailable"}
          </span>
        </div>
        {power && (
          <fieldset disabled={disabled}>
            <Setting control={power} send={send} />
          </fieldset>
        )}
      </header>
      <fieldset className="dd-socket-tools" disabled={disabled} aria-label={position + " bulb controls"}>
        {level && (
          <label className="dd-dimmer">
            <Sun size={15} aria-hidden="true" />
            <input
              aria-label="Brightness"
              type="range"
              min={level.min}
              max={level.max}
              step={level.step}
              value={percent ?? level.min}
              onChange={(e) => {
                pendingLevel.current = e.currentTarget.valueAsNumber;
                setBrightness(pendingLevel.current);
              }}
              onPointerUp={() => void commitBrightness()}
              onKeyUp={() => void commitBrightness()}
              onBlur={() => void commitBrightness()}
              onPointerCancel={() => {
                pendingLevel.current = null;
                setBrightness(null);
              }}
            />
            <span>{percent == null ? "—" : percent + "%"}</span>
          </label>
        )}
        {colours.length > 0 && (
          <button
            className="dd-colours"
            aria-label="Adjust colour"
            title="Adjust colour"
            onClick={() => setEditing(true)}
          >
            <Palette size={16} aria-hidden="true" />
          </button>
        )}
      </fieldset>
      {notice.text && (
        <span className={notice.error ? "dd-socket-error" : "dd-sr-only"} role={notice.error ? "alert" : "status"}>
          {notice.text}
        </span>
      )}
      {editing && (
        <Modal title={position + " bulb"} close={() => setEditing(false)}>
          <p className="dd-modal-note">
            {device.name}
            {mode ? " · " + mode : ""}
          </p>
          <fieldset className="dd-colour-settings" disabled={disabled}>
            {colours.map((c) => (
              <Setting key={c.key} control={c} send={send} />
            ))}
          </fieldset>
          {notice.text && <p role={notice.error ? "alert" : "status"}>{notice.text}</p>}
        </Modal>
      )}
    </article>
  );
}

function ArrangeBulbs({
  layout,
  devices,
  close,
  refresh,
}: {
  layout: FloorLampLayout;
  devices: ConnectedDevice[];
  close: () => void;
  refresh: () => void;
}) {
  const [order, setOrder] = useState([...layout.bulbs]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal title="Arrange bulbs" close={close}>
      <p className="dd-modal-note">
        {layout.arranged
          ? "Match each shade to its WiZ bulb."
          : "These positions are provisional. Match each shade to its WiZ bulb."}
      </p>
      <form
        className="dd-arrange"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await api(endpoint, {
              method: "POST",
              headers: { "content-type": "application/json", "x-st-device-control": "1" },
              body: JSON.stringify({ lampOrder: order }),
            });
            refresh();
            close();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not save bulb positions.");
            setBusy(false);
          }
        }}
      >
        {sockets.map((s, i) => (
          <label key={s}>
            {s} shade
            <select
              value={order[i]}
              disabled={busy}
              onChange={(e) => {
                const next = [...order],
                  other = next.indexOf(e.target.value);
                [next[i], next[other]] = [next[other]!, next[i]!];
                setOrder(next);
              }}
            >
              {layout.bulbs.map((id) => (
                <option key={id} value={id}>
                  {devices.find((d) => d.id === id)?.name ?? "Missing bulb · " + id.slice(-6)}
                </option>
              ))}
            </select>
          </label>
        ))}
        {error && <p role="alert">{error}</p>}
        <button className="dd-save" disabled={busy}>
          {busy ? "Saving…" : "Save positions"}
        </button>
      </form>
    </Modal>
  );
}

export function FloorLamp({
  layout,
  devices,
  stale,
  refresh,
}: {
  layout: FloorLampLayout;
  devices: ConnectedDevice[];
  stale: boolean;
  refresh: () => void;
}) {
  const [arranging, setArranging] = useState(false);
  const bulbs = layout.bulbs.map((id) => devices.find((d) => d.kind === "light" && d.id === id));
  const lit = bulbs.filter((d) => d?.available && d.status === "on").length;
  return (
    <section className="dd-group dd-fixture" aria-label="Living room floor lamp">
      <div className="dd-fixture-heading">
        <div>
          <h2>Living room floor lamp</h2>
          <p>{lit} of 3 bulbs on</p>
        </div>
        <button type="button" className="dd-arrange-button" disabled={stale} onClick={() => setArranging(true)}>
          <ArrowDownUp size={14} />
          Arrange bulbs
        </button>
      </div>
      <div className="dd-fixture-body">
        <LampSilhouette bulbs={bulbs} />
        {sockets.map((position, i) =>
          bulbs[i] ? (
            <BulbControls
              key={layout.bulbs[i]}
              position={position}
              device={bulbs[i]!}
              refresh={refresh}
              stale={stale}
            />
          ) : (
            <div key={layout.bulbs[i]} className="dd-socket">
              <h3>{position} bulb</h3>
              <span className="dd-lamp-mode">Unavailable</span>
            </div>
          ),
        )}
      </div>
      {arranging && (
        <ArrangeBulbs layout={layout} devices={devices} refresh={refresh} close={() => setArranging(false)} />
      )}
    </section>
  );
}
