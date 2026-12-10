import { useId, useRef, useState } from "react";
import { Check, Fan, Lightbulb, Power, RefreshCw, WashingMachine, X } from "lucide-react";
import { Link } from "react-router";
import type { ConnectedDevice, Control } from "../../../../packages/device-dashboard";
import { api, usePoll } from "../../lib/api";
import { Notice } from "../../components/Ui";
import "./device-dashboard.css";

const endpoint = "/api/device-dashboard";
const icons = { light: Lightbulb, purifier: Fan, washer: WashingMachine };
type Send = (control: Control, value?: boolean | string | number) => Promise<boolean>;

function Setting({ control, send }: { control: Control; send: Send }) {
  const id = useId();
  const colourInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  if (control.kind === "power") {
    return (
      <button
        type="button"
        className="dd-power"
        role="switch"
        aria-label="Power"
        aria-checked={control.value}
        onClick={() => void send(control, !control.value)}
      >
        <Power size={15} />
        {control.value ? "On" : "Off"}
      </button>
    );
  }
  if (control.kind === "button")
    return (
      <button type="button" className="dd-command" onClick={() => void send(control)}>
        {control.label}
      </button>
    );
  if (control.kind === "choice")
    return (
      <div className="dd-setting">
        <label htmlFor={id}>{control.label}</label>
        <select
          id={id}
          value={control.options.includes(control.value ?? "") ? control.value! : ""}
          onChange={(e) => void send(control, e.target.value)}
        >
          <option value="" disabled>
            {control.key === "preset" ? "No preset" : "Choose…"}
          </option>
          {control.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
    );

  const isRange = control.kind === "range";
  const displayed = draft ?? control.value;
  const choosingColour = !isRange && displayed === null;
  return (
    <form
      className="dd-edit"
      onSubmit={async (e) => {
        e.preventDefault();
        if (draft !== null && (await send(control, isRange ? Number(draft) : draft))) setDraft(null);
      }}
    >
      <label htmlFor={id}>{!isRange && draft !== null ? "New colour" : control.label}</label>
      {isRange && <output htmlFor={id}>{displayed === null ? "—" : displayed + " " + control.unit}</output>}
      <div className="dd-edit-line">
        {isRange ? (
          <input
            id={id}
            type="range"
            min={control.min}
            max={control.max}
            step={control.step}
            value={displayed ?? control.min}
            onChange={(e) => setDraft(e.target.value)}
          />
        ) : (
          <>
            {choosingColour && (
              <button
                type="button"
                className="dd-pick"
                onClick={() => {
                  setDraft("#ffffff");
                  colourInput.current?.click();
                }}
              >
                Choose colour…
              </button>
            )}
            <input
              id={id}
              ref={colourInput}
              type="color"
              hidden={choosingColour}
              value={displayed ?? "#ffffff"}
              onChange={(e) => setDraft(e.target.value)}
            />
            {draft !== null && (
              <button
                type="button"
                className="dd-apply"
                aria-label="Discard colour edit"
                onClick={() => setDraft(null)}
              >
                <X size={16} />
              </button>
            )}
          </>
        )}
        <button
          type="submit"
          className="dd-apply"
          disabled={draft === null}
          aria-label={`Apply ${control.label.toLowerCase()}`}
          title={`Apply ${control.label.toLowerCase()}`}
        >
          <Check size={16} />
        </button>
      </div>
    </form>
  );
}

function formatTime(iso: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "at an unknown time";
  return (
    <time dateTime={iso}>
      {date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })}
    </time>
  );
}

function DevicePanel({
  device,
  stale,
  refresh,
}: {
  device: ConnectedDevice;
  stale: boolean;
  refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [notice, setNotice] = useState({ text: "", error: false });
  const titleId = useId();
  const Icon = icons[device.kind];
  const send: Send = async (control, value) => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setNotice({ text: "Sending…", error: false });
    try {
      await api(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-st-device-control": "1" },
        body: JSON.stringify({ device: device.id, control: control.key, value }),
      });
      setNotice({ text: `${control.label} command sent.`, error: false });
      return true;
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Command failed.", error: true });
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
      refresh();
    }
  };
  const power = device.controls.find((c) => c.kind === "power");
  const disabled = !device.available || stale || busy;
  return (
    <article className="dd-card" aria-labelledby={titleId} data-device={device.kind} aria-busy={busy}>
      <header className="dd-card-head">
        <span className="dd-icon">
          <Icon size={22} aria-hidden="true" />
        </span>
        <div>
          <h3 id={titleId}>{device.name}</h3>
          {(!power || !device.available) && (
            <span
              className="dd-state"
              data-active={device.available && !["off", "idle"].includes(device.status.toLowerCase())}
            >
              {device.status}
            </span>
          )}
        </div>
        {power && (
          <fieldset className="dd-power-wrap" disabled={disabled}>
            <Setting control={power} send={send} />
          </fieldset>
        )}
      </header>
      {device.readings.length > 0 && (
        <dl className="dd-readings">
          {device.readings.map((r) => (
            <div key={r.label}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {device.consumption && (
        <section className="dd-consumption" aria-label="Washer consumption sensors">
          <h4>Washer consumption sensors</h4>
          <p>
            The washer reports these readings without a usage period. Xiaomi Home’s usage history is unavailable
            here.
          </p>
          <dl className="dd-readings">
            {device.consumption.map((r) => (
              <div key={r.label}>
                <dt>{r.label}</dt>
                <dd>{r.value}</dd>
                {r.lastChanged && <dd className="dd-reading-time">Last changed {formatTime(r.lastChanged)}</dd>}
              </div>
            ))}
          </dl>
        </section>
      )}
      <fieldset className="dd-controls" disabled={disabled} aria-label={`${device.name} controls`}>
        {device.controls
          .filter((c) => c.kind !== "power")
          .map((control) => (
            <Setting key={control.key} control={control} send={send} />
          ))}
      </fieldset>
      {notice.text && (
        <div role={notice.error ? "alert" : "status"} className="dd-feedback" data-error={notice.error}>
          {notice.text}
        </div>
      )}
    </article>
  );
}

export default function DeviceDashboard() {
  const { data, at, error, refresh } = usePoll<{ devices: ConnectedDevice[] }>(
    endpoint,
    10000,
    true,
    "when-stale",
  );
  const devices = data?.devices ?? [];
  const groups = [
    { title: "Lighting", items: devices.filter((d) => d.kind === "light") },
    { title: "Appliances", items: devices.filter((d) => d.kind !== "light") },
  ];
  return (
    <section className="device-dashboard">
      <header className="dd-header">
        <div>
          <h1>Device dashboard</h1>
          <p>
            {data
              ? `${devices.filter((d) => d.available).length} of ${devices.length} devices online`
              : "Home Assistant"}
          </p>
        </div>
        <div className="dd-update">
          {at > 0 && (
            <span title="Checks Home Assistant every 10 seconds while this page is visible">
              Last checked {new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
          <button
            type="button"
            className="dd-refresh"
            onClick={refresh}
            aria-label="Refresh devices"
            title="Refresh devices"
          >
            <RefreshCw size={17} />
          </button>
        </div>
      </header>
      {error && <Notice retry={refresh}>{error}</Notice>}
      {!data && !error && <p role="status">Loading devices…</p>}
      {data && !devices.length && <Notice>No supported Home Assistant devices are connected.</Notice>}
      {groups
        .filter((group) => group.items.length > 0)
        .map(({ title, items }) => (
          <section key={title} className="dd-group">
            <h2>{title}</h2>
            <div className="dd-grid">
              {items.map((device) => (
                <DevicePanel key={device.id} device={device} stale={Boolean(error)} refresh={refresh} />
              ))}
            </div>
          </section>
        ))}
      <Link to="/devices" className="dd-inventory">
        Device inventory
      </Link>
    </section>
  );
}
