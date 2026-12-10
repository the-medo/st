import { CalendarDays, Cpu, Headphones, Link as LinkIcon, Monitor, MonitorSmartphone, NotebookPen, Printer, ShoppingBasket, Wind, type LucideIcon } from "lucide-react";
import { ArtifactIcon } from "../components/ArtifactIcon";
import herdrLogo from "../assets/herdr.svg";
import audiobookshelfLogo from "../assets/service-logos/audiobookshelf.svg";
import immichLogo from "../assets/service-logos/immich.svg";
import paperlessLogo from "../assets/service-logos/paperless-ngx.png";
import { PhoneNotifications } from "./PhoneNotifications";
import { HomeTokenActivity } from "./token-activity/HomeTokenActivity";
import { MediaServer, isMediaService } from "./media/MediaServer";
import "./home-dashboard.css";
import { useEffect, useState } from "react";
import { isWorkmode, withWorkmode } from "../lib/workmode";
import { Link, useLocation } from "react-router";
import { segments, type ChartPoint } from "../components/Chart";
import { Notice } from "../components/Ui";
import { usePoll } from "../lib/api";
import type { History, Service, Snapshot, UiConfig } from "../lib/types";

const serviceIcons: Record<string, LucideIcon | typeof ArtifactIcon> = {
  calendar: CalendarDays, air: Wind, screen: Monitor, system: Cpu,
  shopping: ShoppingBasket, devices: MonitorSmartphone, notes: NotebookPen, artifacts: ArtifactIcon, headphones: Headphones, printer: Printer,
};

const integrationLogos: Record<string, string> = {
  photos: immichLogo, documents: paperlessLogo, agents: herdrLogo, assistant: "/st-logo-dark.svg",
};

const productLogos = new Map([
  ["audiobookshelf", audiobookshelfLogo], ["prusa local", "/prusa-connect.svg"],
  ["immich", immichLogo], ["paperless-ngx", paperlessLogo],
]);

function ServiceMark({ service }: { service: Service }) {
  // Configured links may use a generic icon ID like "headphones".
  const logo = integrationLogos[service.icon] ?? productLogos.get(service.name.trim().toLowerCase());
  if (logo) return <img src={logo} alt="" width="34" height="34" />;
  const Icon = serviceIcons[service.icon] ?? LinkIcon;
  return <Icon size={28} aria-hidden="true" />;
}

function ServiceCard({ service, workmode }: { service: Service; workmode: boolean }) {
  const { url, name, description, tone } = service;
  const contents = (
    <>
      <span className="home-service-mark"><ServiceMark service={service} /></span>
      <span className="home-service-copy">
        <strong>{name}</strong>
        <span className="home-service-description">{description}</span>
      </span>
    </>
  );
  const className = `home-service-card service-${tone}`;
  if (/^https:/i.test(url)) {
    return (
      <a className={className} href={url} target="_blank" rel="noopener noreferrer"
        aria-label={`${name} (opens in a new tab)`}>{contents}</a>
    );
  }
  const path = url.startsWith("#") || url.startsWith("/#") ? "/" + url.split("#")[1] : url;
  return <Link className={className} to={withWorkmode(path, workmode)}>{contents}</Link>;
}

function Sparkline({ points, gap }: { points: ChartPoint[]; gap: number }) {
  const end = Date.now() / 1000;
  const start = end - 900;
  const x = (time: number) => 2 + ((time - start) / 900) * 236;
  const y = (value: number) =>
    60 - (Math.max(0, Math.min(100, value)) / 100) * 54;
  const lines = segments(
    points.filter((p) => p.timestamp >= start && p.timestamp <= end),
    gap,
  );
  return (
    <div
      className="home-sparkline"
      role="img"
      aria-label="Usage over the last 15 minutes"
    >
      {lines.length ? (
        <svg viewBox="0 0 240 64" preserveAspectRatio="none" aria-hidden="true">
          {[0, 50, 100].map((value) => (
            <path
              key={value}
              className="spark-grid"
              d={`M0 ${y(value)} H240`}
            />
          ))}
          {lines.map((line, i) => {
            const path = line
              .map((p) => `${x(p.timestamp)},${y(p.value!)}`)
              .join(" ");
            return (
              <g key={i}>
                <polygon
                  className="spark-fill"
                  points={`${x(line[0]!.timestamp)},64 ${path} ${x(line.at(-1)!.timestamp)},64`}
                />
                <polyline className="spark-line" points={path} />
              </g>
            );
          })}
        </svg>
      ) : (
        <span className="home-chart-empty">Waiting for history…</span>
      )}
    </div>
  );
}

export function Home({
  snapshot,
  config,
  error,
}: {
  snapshot: Snapshot | null;
  config: UiConfig | null;
  error: string;
}) {
  const [widgetsLink, setWidgetsLink] = useState("");
  useEffect(() => {
    if (!/Android/i.test(navigator.userAgent)) return;
    const controller = new AbortController();
    fetch("/api/widgets/connection", { signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const { api } = await response.json();
      if (typeof api === "string")
        setWidgetsLink("stwidgets://connect?api=" + encodeURIComponent(api));
    }).catch(() => {});
    return () => controller.abort();
  }, []);
  const workmode = isWorkmode(useLocation().search);
  const history = usePoll<History>("/api/history?hours=0.25&entity=host");
  const stale =
    !snapshot ||
    snapshot.stale ||
    Date.now() / 1000 - snapshot.timestamp >
      Math.max(30, snapshot.interval * 3);
  return (
    <section
      className="st-home home"
      data-stale={stale || !!error}
      aria-label="Home dashboard"
    >
      <div className="home-layout">
        <aside className="home-system" aria-labelledby="home-system-title">
          <h2 className="home-section-label" id="home-system-title">
            At a glance
          </h2>
          {(["memory_bytes", "cpu_percent"] as const).map((key, i) => (
            <Link
              to={withWorkmode("/overview", workmode)}
              className={`home-stat ${i ? "home-cpu" : "home-ram"}`}
              key={key}
              aria-label={`${i ? "CPU" : "RAM"} usage · Open Overview`}
            >
              <div className="home-stat-heading">
                <h3>{i ? "CPU" : "RAM"}</h3>
                <span>{i ? "Processor" : "Memory"}</span>
              </div>
              <div className="home-stat-value">
                <span>
                  {i
                    ? (snapshot?.system.cpu_percent?.toFixed(1) ?? "—")
                    : snapshot && snapshot.system.memory_total > 0
                      ? (snapshot.system.memory_used / 1e9).toFixed(1)
                      : "—"}
                </span>
                <small>{i ? "%" : "GB"}</small>
              </div>
              <p className="home-stat-detail">
                {snapshot
                  ? i
                    ? `${snapshot.system.cores} logical cores`
                    : `of ${(snapshot.system.memory_total / 1e9).toFixed(1)} GB · ${((snapshot.system.memory_used / snapshot.system.memory_total) * 100).toFixed(1)}%`
                  : "Waiting for a sample"}
              </p>
              <Sparkline
                gap={history.data?.bucket_seconds ?? 10}
                points={
                  history.data?.points.map((p) => ({
                    timestamp: p.timestamp,
                    value:
                      key === "memory_bytes"
                        ? p.memory_bytes == null ||
                          !snapshot?.system.memory_total
                          ? null
                          : (p.memory_bytes / snapshot.system.memory_total) *
                            100
                        : p.cpu_percent,
                  })) ?? []
                }
              />
              <div className="home-stat-footer">
                <span>Last 15 min</span>
                <span>0–100%</span>
              </div>
            </Link>
          ))}
          <div className="home-system-links">
            <p className="home-metrics-status" role="status">
              {stale || error
                ? "Last known readings · reconnecting"
                : `Updated every ${snapshot?.interval ?? 5}s`}
            </p>
            <Link
              className="home-monitor-link"
              to={withWorkmode("/overview", workmode)}
            >
              View system monitor
            </Link>
            {widgetsLink && <><a className="home-monitor-link" href={widgetsLink}>Connect Android widgets</a><PhoneNotifications /></>}
          </div>
          {history.error && <Notice retry={history.refresh}>Resource history unavailable.</Notice>}
        </aside>
        <section className="home-services" aria-labelledby="home-services-title">
          <h1 id="home-services-title">Your services</h1>
          {!config && <Notice>Loading services…</Notice>}
          {config && <MediaServer services={config.services.filter(isMediaService)} />}
          {config && <ul className="home-service-list">
            {config.services.filter(service => !isMediaService(service)).map(service => <li key={service.url + service.name}>
              <ServiceCard service={service} workmode={workmode} />
            </li>)}
          </ul>}
        </section>
        <HomeTokenActivity workmode={workmode} />
      </div>
    </section>
  );
}
