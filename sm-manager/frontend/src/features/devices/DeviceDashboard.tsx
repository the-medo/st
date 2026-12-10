import { useId } from "react";
import { Fan, Lightbulb, RefreshCw, WashingMachine } from "lucide-react";
import { Link } from "react-router";
import type { ConnectedDevice, DeviceDashboardData } from "../../../../packages/device-dashboard";
import { usePoll } from "../../lib/api";
import { Notice } from "../../components/Ui";
import { endpoint, Setting, useDeviceCommand } from "./deviceControls";
import { FloorLamp } from "./FloorLamp";
import "./device-dashboard.css";

const icons = { light: Lightbulb, purifier: Fan, washer: WashingMachine };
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
  const { busy, notice, send } = useDeviceCommand(device, refresh);
  const titleId = useId();
  const Icon = icons[device.kind];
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
  const { data, at, error, refresh } = usePoll<DeviceDashboardData>(endpoint, 10000, true, "when-stale");
  const devices = data?.devices ?? [];
  const lamp = data?.floorLamp;
  const groups = [
    { title: "Lighting", items: devices.filter((d) => d.kind === "light" && !lamp?.bulbs.includes(d.id)) },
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
      <div className={lamp ? "dd-room-layout" : undefined}>
        {lamp && <FloorLamp layout={lamp} devices={devices} stale={Boolean(error)} refresh={refresh} />}
        <div>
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
        </div>
      </div>
      <Link to="/devices" className="dd-inventory">
        Device inventory
      </Link>
    </section>
  );
}
