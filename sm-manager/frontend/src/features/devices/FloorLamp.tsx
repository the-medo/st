import { type CSSProperties, useEffect, useId, useState } from "react";
import { ArrowDownUp, Pipette, Sun, Thermometer } from "lucide-react";
import type { ConnectedDevice, Control, FloorLampLayout } from "../../../../packages/device-dashboard";
import { Modal } from "../../components/Ui";
import { api } from "../../lib/api";
import { endpoint, Setting, useDeviceCommand } from "./deviceControls";

const sockets = [
  { position: "Top", x: 82, angle: -15 },
  { position: "Middle", x: 37, angle: 15 },
  { position: "Bottom", x: 92, angle: -15 },
] as const;

function LampSilhouette({ bulbs }: { bulbs: (ConnectedDevice | undefined)[] }) {
  const id = useId();
  const metal = `url(#${id}-metal)`;
  return (
    <svg className="dd-lamp-art" viewBox="0 0 142 432" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id={id + "-metal"}>
          <stop stopColor="#25272a" />
          <stop offset=".24" stopColor="#434649" />
          <stop offset=".63" stopColor="#1f2021" />
          <stop offset="1" stopColor="#313335" />
        </linearGradient>
        <filter id={id + "-soft-edge"} x="-40%" y="-20%" width="180%" height="150%">
          <feGaussianBlur stdDeviation="1.7" />
        </filter>
      </defs>
      <g className="dd-guides" fill="none" strokeDasharray="2 4">
        <path d="M92 56H142 M43 168H142 M100 280H142" />
      </g>
      <path d="M74 412c22 9 44-1 67 1" fill="none" stroke="#37383a" strokeWidth="2" />
      <ellipse cx="67" cy="416" rx="33" ry="3" fill="currentColor" opacity=".09" />
      <path d="M34 407q33-11 65 0v5c-1 10-63 10-65 0z" fill="#222426" stroke="#656668" strokeWidth=".8" />
      <ellipse cx="66.5" cy="407" rx="32.5" ry="7" fill={metal} />
      <path d="M64 24h5v383q-2.5 2-5 0z" fill={metal} stroke="#68696a" strokeWidth=".7" />
      <path d="M67 50h10 M67 164H40 M67 277l17-4" stroke="#535456" strokeWidth="4.3" strokeLinecap="round" />
      {sockets.map(({ x, angle, position }, i) => {
        const bulb = bulbs[i];
        const on = bulb?.available && bulb.status === "on";
        const colour = bulb?.displayColor ?? bulb?.controls.find((c) => c.kind === "color")?.value ?? "#f6f3eb";
        const level = bulb?.controls.find((c) => c.kind === "range" && c.key === "brightness");
        const brightness = level?.kind === "range" ? (level.value ?? 100) : 100;
        const beamId = id + "-beam-" + i;
        return (
          <g key={position} transform={`translate(${x} ${56 + 112 * i}) rotate(${angle})`}>
            {on && (
              <g className="dd-light-beam" opacity={0.28 + (0.72 * brightness) / 100}>
                <defs>
                  <linearGradient id={beamId} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="17" y2="84">
                    <stop stopColor={colour} stopOpacity=".95" />
                    <stop offset=".35" stopColor={colour} stopOpacity=".48" />
                    <stop offset="1" stopColor={colour} stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path d="M-10 17h20l18 68h-56z" fill={`url(#${beamId})`} filter={`url(#${id}-soft-edge)`} />
              </g>
            )}
            <path d="M-11-18Q0-22 11-18v35q-11 5-22 0z" fill={metal} stroke="#6b6d6e" strokeWidth=".8" />
            <ellipse cy="-18" rx="11" ry="2.5" fill="#555759" />
            <ellipse cy="17" rx="10.8" ry="2.5" fill={on ? colour : "#1d1f20"} />
          </g>
        );
      })}
    </svg>
  );
}

function BulbColourPicker({
  deviceId,
  position,
  reported,
  select,
}: {
  deviceId: string;
  position: string;
  reported: string | null | undefined;
  select: (colour: string) => Promise<boolean>;
}) {
  const storageKey = "st.floor-lamp.colour." + deviceId;
  const [lastColour, setLastColour] = useState<string | null>(() => {
    if (reported) return reported;
    try {
      const saved = localStorage.getItem(storageKey);
      return saved && /^#[0-9a-f]{6}$/i.test(saved) ? saved : null;
    } catch {
      return null;
    }
  });
  const [sendingColour, setSendingColour] = useState<string | null>(null);
  useEffect(() => {
    if (reported) setLastColour(reported);
  }, [reported]);
  useEffect(() => {
    if (!lastColour) return;
    try {
      localStorage.setItem(storageKey, lastColour);
    } catch {
      /* The in-memory swatch also works with browser storage disabled. */
    }
  }, [lastColour, storageKey]);

  const colour = sendingColour ?? lastColour;
  const hint = sendingColour
    ? "Selected " + sendingColour
    : colour && colour !== reported
      ? "Last colour " + colour
      : (colour ?? "Choose colour");
  const seed = colour ?? "#f6f3eb";
  async function commit(value: string) {
    setSendingColour(value);
    if (await select(value)) {
      // A newer colour report can arrive before the command acknowledgement.
      setLastColour((current) => (current === lastColour ? value : current));
    }
    setSendingColour(null);
  }
  return (
    <label className="dd-colour-swatch" title={hint}>
      <span aria-hidden="true" style={{ backgroundColor: colour ?? undefined }}>
        {!colour && <Pipette size={14} />}
      </span>
      <input
        type="color"
        aria-label={position + " bulb colour"}
        aria-description={hint}
        defaultValue={seed}
        onClick={(e) => {
          e.currentTarget.value = seed;
        }}
        ref={(input) => {
          if (!input) return;
          // Submit only the committed selection, after any intermediate input events.
          input.onchange = () => {
            if (!input.matches(":disabled")) void commit(input.value);
          };
          return () => {
            input.onchange = null;
          };
        }}
      />
    </label>
  );
}

function BulbDimmer({
  level,
  lit,
  send,
}: {
  level: Extract<Control, { kind: "range" }>;
  lit: boolean;
  send: (control: Control, value: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const [submitted, setSubmitted] = useState<{ level: typeof level; value: number } | null>(null);
  const percent = draft ?? (submitted?.level === level ? submitted.value : level.value);
  async function commit(value: number) {
    const willBeLit = value > 0;
    if (value !== level.value || lit !== willBeLit) {
      if (await send(level, value)) setSubmitted({ level, value });
    }
    setDraft(null);
  }
  return (
    <div className="dd-dimmer">
      <Sun size={15} aria-hidden="true" />
      <input
        aria-label="Brightness"
        aria-valuetext={percent == null ? "Unknown brightness" : percent + "%"}
        type="range"
        min={level.min}
        max={level.max}
        step={level.step}
        value={percent ?? level.min}
        onInput={(e) => setDraft(e.currentTarget.valueAsNumber)}
        onPointerCancel={() => setDraft(null)}
        ref={(input) => {
          if (!input) return;
          // Let the browser finish the drag before committing its final value.
          input.onchange = () => {
            if (!input.matches(":disabled")) void commit(input.valueAsNumber);
          };
          return () => {
            input.onchange = null;
          };
        }}
      />
      <span>{percent == null ? "—" : percent + "%"}</span>
    </div>
  );
}

function BulbControls({
  device,
  index,
  refresh,
  stale,
}: {
  device: ConnectedDevice;
  index: number;
  refresh: () => void;
  stale: boolean;
}) {
  const { position, x } = sockets[index]!;
  const { busy, notice, send } = useDeviceCommand(device, refresh);
  const [editingTemperature, setEditingTemperature] = useState(false);
  const heading = useId();
  const power = device.controls.find((c) => c.kind === "power");
  const level = device.controls.find(
    (c): c is Extract<Control, { kind: "range" }> => c.key === "brightness" && c.kind === "range",
  );
  const rgb = device.controls.find((c) => c.kind === "color");
  const temp = device.controls.find(
    (c): c is Extract<Control, { kind: "range" }> => c.kind === "range" && c.key === "temperature",
  );
  const lit = device.available && device.status === "on";
  const displayColor = lit ? (device.displayColor ?? rgb?.value) : undefined;
  const scene = device.readings.find((r) => r.label === "Scene")?.value;
  const subtitle = !device.available
    ? "Unavailable"
    : lit
      ? (scene ?? (temp?.value ? temp.value + " K" : null))
      : null;
  const disabled = !device.available || stale || busy;
  const whiteKelvin = temp && Math.max(temp.min, Math.min(temp.max, 2700));
  return (
    <>
      <button
        type="button"
        role="switch"
        className="dd-shade-hit"
        aria-label={position + " shade"}
        aria-checked={lit}
        style={{
          gridRow: index + 1,
          marginInlineStart: `clamp(0px, calc(50% + ${x - 71 - 22}px), calc(100% - 44px))`,
        }}
        disabled={!power || disabled}
        onClick={() => power && void send(power, !power.value)}
      />
      <article
        className="dd-socket"
        aria-labelledby={heading}
        data-device="light"
        data-lit={lit}
        style={{ gridRow: index + 1, "--bulb-colour": displayColor ?? undefined } as CSSProperties}
      >
        <header>
          <div>
            <h3 id={heading}>{position} bulb</h3>
            {subtitle && <span className="dd-lamp-mode">{subtitle}</span>}
          </div>
          {power && (
            <fieldset disabled={disabled}>
              <Setting control={power} send={send} />
            </fieldset>
          )}
        </header>
        <fieldset className="dd-socket-tools" disabled={disabled} aria-label={position + " bulb controls"}>
          {level && <BulbDimmer level={level} lit={lit} send={send} />}
          {(temp || rgb) && (
            <button
              type="button"
              className="dd-white-reset"
              title={whiteKelvin ? `Warm white · ${whiteKelvin} K` : "White"}
              onClick={() => {
                if (temp && whiteKelvin) void send(temp, whiteKelvin);
                else if (rgb) void send(rgb, "#ffffff");
              }}
            >
              {whiteKelvin ? "Warm white" : "White"}
            </button>
          )}
          {temp && (
            <button
              type="button"
              className="dd-temperature"
              aria-label="Adjust white temperature"
              title="White temperature"
              onClick={() => setEditingTemperature(true)}
            >
              <Thermometer size={16} aria-hidden="true" />
            </button>
          )}
          {rgb && (
            <BulbColourPicker
              deviceId={device.id}
              position={position}
              reported={displayColor}
              select={(value) => send(rgb, value)}
            />
          )}
        </fieldset>
        {notice.text && !notice.error && (
          <span className="dd-sr-only" role="status">
            {notice.text}
          </span>
        )}
        {editingTemperature && temp && (
          <Modal title={position + " bulb"} close={() => setEditingTemperature(false)}>
            <fieldset className="dd-colour-settings" disabled={disabled}>
              <Setting control={temp} send={send} />
            </fieldset>
            {notice.text && <p role={notice.error ? "alert" : "status"}>{notice.text}</p>}
          </Modal>
        )}
      </article>
      {notice.error && (
        <p className="dd-socket-error" role="alert" style={{ gridRow: 5 + index }}>
          {position} bulb · {notice.text}
        </p>
      )}
    </>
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
        {sockets.map(({ position }, i) => (
          <label key={position}>
            {position} shade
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
        {sockets.map(({ position }, i) =>
          bulbs[i] ? (
            <BulbControls key={layout.bulbs[i]} index={i} device={bulbs[i]!} refresh={refresh} stale={stale} />
          ) : (
            <div key={layout.bulbs[i]} className="dd-socket" style={{ gridRow: i + 1 }}>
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
