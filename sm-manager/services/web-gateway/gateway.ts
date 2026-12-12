import type { ServerWebSocket } from "bun";
import { deviceDashboardRequest } from "./home-assistant";
import { booksApi } from "./books";
import { widgetRequest } from "./widgets";
import { isAllowedLogin, ownerAuth, type OwnerAuthConfig } from "./owner-auth";
import { authorizedLocal, validateLocalAuth, type LocalAuth } from "./local-auth";
import { RecentHistory } from "./recent-history";
import { parseRecentTarget } from "../../packages/recent-conversations";
export type GatewayConfig = {
  port: number;
  publicOrigin: string;
  monitorOrigin: string;
  ovisOrigin: string;
  stappOrigin?: string;
  stappToken?: string;
  booksUrl?: string;
  ownerLogin?: string;
  allowedLogins?: string[];
  ownerAuth?: OwnerAuthConfig;
  ovisToken?: string;
  localAuth?: LocalAuth;
  monitorToken?: string;
  recentHistoryPath?: string;
  homeAssistantConfigPath?: string;
};
type Bridge = {
  upstream: WebSocket;
  client?: ServerWebSocket<Bridge>;
  pending: (string | Uint8Array)[];
  bytes: number;
  closed: boolean;
};
const MAX_QUEUE = 4 * 1024 * 1024;
const hop = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];
const blocked =
  /^\/api\/(?:updates\/(?:install|cancel|check)|herdr\/update|runtime\/move)(?:\/|$)/;
// Cross-site links may open the app shell; APIs, assets and embedded documents
// still require the usual origin checks. Keep these routes aligned with web.py.
const shellPath =
  /^\/(?:overview|projects|containers|github|storage|artifacts|audiobookshelf|shopping-stats|device-dashboard|wren|zed|dbs|air-quality|faceplate|assistant|notes(?:\/\d+)?|devices(?:\/\d+)?|agents(?:\/(?:token-activity|(?:chat|session)\/.*))?|planner\/(?:tasks|calendar|contacts|journals))?$/;
const closeCode = (code: number) =>
  code === 1000 || code === 1001 || (code >= 3000 && code <= 4999)
    ? code
    : 1011;
export function createGateway(config: GatewayConfig) {
  const publicUrl = new URL(config.publicOrigin),
    monitor = new URL(config.monitorOrigin),
    ovis = new URL(config.ovisOrigin),
    stapp = config.stappOrigin ? new URL(config.stappOrigin) : null;
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(monitor.hostname) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(ovis.hostname) ||
    (stapp && !["127.0.0.1", "localhost", "[::1]"].includes(stapp.hostname))
  )
    throw new Error("Upstreams must use loopback");
  if (config.localAuth) {
    validateLocalAuth(config.localAuth, config.monitorToken);
    if (publicUrl.protocol !== "https:" || !config.ownerLogin)
      throw new Error("Local authentication requires a private HTTPS owner origin");
  }
  const auth = config.ownerAuth
    ? ownerAuth(config.publicOrigin, config.ownerLogin ?? "", config.ownerAuth, config.allowedLogins)
    : null;
  const publicHosts = new Map(
    [publicUrl, ...(auth ? [auth.origin] : [])].map((url) => [url.host, url]),
  );
  const books = booksApi(config.booksUrl);
  const recentHistory = new RecentHistory(config.recentHistoryPath);
  const server = Bun.serve<Bridge>({
    hostname: "127.0.0.1",
    port: config.port,
    maxRequestBodySize: 64 * 1024 * 1024,
    idleTimeout: 60,
    async fetch(request, server) {
      if (
        request.method === "POST" &&
        (/^\/api\/artifacts\/[a-f0-9]{32}\/publish$/.test(
          new URL(request.url).pathname,
        ) ||
          new URL(request.url).pathname === "/notes/api/import/enex" ||
          /^\/notes\/api\/\d+\/attachments$/.test(
            new URL(request.url).pathname,
          ))
      )
        server.timeout(request, 255);
      const url = new URL(request.url),
        host = request.headers.get("host") ?? "";
      const localHosts = new Set([
        `127.0.0.1:${server.port}`,
        `localhost:${server.port}`,
      ]);
      const publicHost = publicHosts.get(host);
      const local = localHosts.has(host);
      if (!publicHost && !local)
        return new Response("Host not allowed", { status: 403 });
      if (local && (config.localAuth || auth)) {
        if (request.method === "GET" && !request.headers.has("upgrade") &&
            request.headers.get("accept")?.includes("text/html") &&
            shellPath.test(url.pathname) && !url.pathname.startsWith("//")) {
          // A __Host- session belongs to HTTPS. Never issue or copy one on localhost.
          const destination = new URL(publicUrl.origin);
          destination.pathname = url.pathname;
          destination.search = url.search;
          return new Response(null, {status: 302, headers: {
            location: destination.href, "cache-control": "no-store", "referrer-policy": "no-referrer",
          }});
        }
        if (!config.localAuth || !authorizedLocal(request, url, config.localAuth))
          return new Response("Local credential required", {status: 401, headers: {"cache-control": "no-store"}});
      }
      // These two GET endpoints use a one-use code plus the vanity-domain nonce cookie.
      // Cross-site navigation is necessary for the Tailscale identity handoff.
      if (
        auth &&
        ["/_st/auth/login", "/_st/auth/callback"].includes(url.pathname)
      )
        return (
          auth.check(request) ??
          new Response("Invalid sign-in request", { status: 400 })
        );
      const origin = request.headers.get("origin");
      // Python verifies the expiring capability for this artifact revision. No
      // library APIs, source files or writes are authorized by a preview URL.
      const artifactPreview =
        request.method === "GET" &&
        /^\/api\/artifact-preview\/[a-f0-9]{32}\/[1-9]\d*\/\d{10}\/[a-f0-9]{64}\/.+$/.test(
          url.pathname,
        );
      const pageNavigation =
        request.method === "GET" &&
        request.headers.get("sec-fetch-mode") === "navigate" &&
        request.headers.get("sec-fetch-dest") === "document" &&
        shellPath.test(url.pathname) &&
        !url.searchParams.getAll("st-embedded").includes("1");
      if (
        !artifactPreview &&
        ((request.headers.get("sec-fetch-site") === "cross-site" &&
          !pageNavigation) ||
          (origin &&
            !new Set([publicHost?.origin, `http://${host}`]).has(origin)))
      )
        return new Response("Origin not allowed", { status: 403 });
      if (config.localAuth && !local && !auth && !artifactPreview &&
          !isAllowedLogin(request.headers.get("tailscale-user-login"), config.ownerLogin, config.allowedLogins))
        return new Response("Household access required", {status: 403});
      const denial =
        !artifactPreview && !local && auth?.check(request);
      if (denial) return denial;
      if (url.pathname.startsWith("/api/books/")) {
        // The NAS proxy signs in as one person. Never share that account with guest sessions.
        const owner = !local && (auth && publicHost === publicUrl
          ? auth.isOwner(request)
          : isAllowedLogin(request.headers.get("tailscale-user-login"), config.ownerLogin));
        if (!owner) return new Response("Owner required", { status: 403 });
        return books(request);
      }
      if (url.pathname.startsWith("/api/widgets/") || url.pathname === "/api/task-date") return widgetRequest(request, config);
      if (/^\/ovis(?:\/|$)/.test(url.pathname))
        return new Response("Not found", { status: 404 });
      if (url.pathname === "/api/gateway-health")
        return Response.json(
          { status: "ok" },
          { headers: { "cache-control": "no-store" } },
        );
      if (url.pathname === "/api/device-dashboard") {
        if (!auth && !localHosts.has(host) &&
            !isAllowedLogin(request.headers.get("tailscale-user-login"), config.ownerLogin, config.allowedLogins))
          return Response.json({ error: "Household access required." }, { status: 403 });
        return deviceDashboardRequest(request, config.homeAssistantConfigPath);
      }
      const recentRoute = url.pathname === "/api/recent-conversations";
      const ovisRoute =
        url.pathname === "/agents/ws" ||
        url.pathname.startsWith("/agents/api/") ||
        url.pathname.startsWith("/agents/assets/") ||
        url.pathname.startsWith("/agents/media/") ||
        url.pathname.startsWith("/agents/page-media/");
      const wrenRoute = url.pathname === "/api/wren" || url.pathname.startsWith("/api/wren/");
      const shoppingRoute = url.pathname === "/api/shopping" || url.pathname.startsWith("/api/shopping/");
      if ((wrenRoute || shoppingRoute) && !auth && !localHosts.has(host) &&
          !isAllowedLogin(request.headers.get("tailscale-user-login"), config.ownerLogin, config.allowedLogins))
        return Response.json({ error: shoppingRoute ? "Shopping history requires owner access." : "Wren requires owner access." }, { status: 403 });
      const devicesRoute =
        url.pathname === "/devices/api" ||
        url.pathname.startsWith("/devices/api/");
      // Notes and Devices are both served by STapp; Devices maps to /api/devices.
      const notesRoute =
        devicesRoute ||
        url.pathname === "/notes/api" ||
        url.pathname.startsWith("/notes/api/");
      if (
        (ovisRoute || recentRoute || notesRoute || url.pathname === "/api/agent-token-activity") &&
        !auth &&
        host === publicUrl.host &&
        config.ownerLogin &&
        !isAllowedLogin(request.headers.get("tailscale-user-login"), config.ownerLogin, config.allowedLogins)
      )
        return new Response(
          notesRoute
            ? `${devicesRoute ? "Devices" : "Notes"} owner access required`
            : "Agents owner access required",
          { status: 403 },
        );
      if (recentRoute) {
        const json = (body: unknown, status = 200) => Response.json(body, {
          status, headers: { "cache-control": "no-store" },
        });
        if (request.method === "GET") return json({ items: recentHistory.list() });
        if (request.method !== "POST") return json({ error: "Use GET or POST" }, 405);
        if (request.headers.get("content-type") !== "application/json")
          return json({ error: "Expected JSON" }, 400);
        // Bound even chunked requests before parsing or touching persistent state.
        const reader = request.body?.getReader();
        if (!reader) return json({ error: "Expected a target" }, 400);
        const chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 32 * 1024) {
            void reader.cancel();
            return json({ error: "Target too large" }, 413);
          }
          chunks.push(value);
        }
        let target;
        try {
          target = parseRecentTarget(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          return json({ error: "Invalid recent conversation target" }, 400);
        }
        return json({ items: recentHistory.visit(target) });
      }
      if (notesRoute && !stapp)
        return Response.json(
          { error: `${devicesRoute ? "Devices" : "Notes"} service is not configured` },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      const target = new URL(
        ovisRoute ? ovis : notesRoute && stapp ? stapp : monitor,
      );
      target.pathname = ovisRoute
        ? url.pathname.slice(7)
        : devicesRoute
          ? "/api/devices" + url.pathname.slice(12)
          : notesRoute
            ? "/api/notes" + url.pathname.slice(10)
            : url.pathname;
      target.search = url.search;
      if (
        ovisRoute &&
        (blocked.test(target.pathname) ||
          (request.method !== "GET" &&
            /^\/api\/(?:access\/tailscale\/serve|runtime)(?:\/|$)/.test(
              target.pathname,
            )))
      )
        return Response.json(
          {
            error: {
              code: "managed_by_st",
              message: "This installation is updated by S.T.",
            },
          },
          { status: 403 },
        );
      const headers = new Headers(request.headers);
      hop.forEach((h) => headers.delete(h));
      headers.delete("x-st-local");
      headers.delete("x-st-monitor");
      if (config.monitorToken && !ovisRoute && !notesRoute)
        headers.set("x-st-monitor", config.monitorToken);
      // The gateway only listens on loopback. The public ingress is the owned Tailscale
      // Serve route, which supplies identity. Keep its identity and public Host intact:
      // treating the downstream peer as a fresh local owner would bypass Ovis policy.
      headers.set("host", host);
      headers.set("x-forwarded-host", host);
      headers.delete("forwarded");
      if (publicHost)
        headers.set("x-forwarded-proto", publicHost.protocol.slice(0, -1));
      else {
        headers.delete("tailscale-user-login");
        headers.delete("tailscale-user-name");
        headers.delete("tailscale-user-profile-pic");
        headers.delete("x-forwarded-for");
        headers.delete("x-forwarded-host");
        headers.delete("x-real-ip");
        headers.delete("via");
        headers.delete("x-forwarded-proto");
      }
      // The private backend credential is added only after ingress authorization; it never reaches a browser.
      if (ovisRoute && config.ovisToken)
        headers.set("authorization", `Bearer ${config.ovisToken}`);
      if (wrenRoute || shoppingRoute) {
        server.timeout(request, 60);
        headers.set("host", monitor.host);
        headers.delete("origin");
      }
      if (notesRoute && stapp) {
        headers.set("host", stapp.host);
        headers.delete("origin");
        headers.delete("sec-fetch-site");
        if (config.stappToken)
          headers.set("authorization", `Bearer ${config.stappToken}`);
      }
      if (url.pathname === "/agents/ws") {
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
          return new Response("WebSocket upgrade required", { status: 426 });
        target.protocol = "ws:";
        headers.delete("sec-websocket-key");
        headers.delete("sec-websocket-version");
        headers.delete("sec-websocket-extensions");
        return await new Promise<Response | undefined>((resolve) => {
          const upstream = new WebSocket(target.href, {
            headers: Object.fromEntries(headers),
            perMessageDeflate: false,
          });
          upstream.binaryType = "arraybuffer";
          const bridge: Bridge = {
            upstream,
            pending: [],
            bytes: 0,
            closed: false,
          };
          let settled = false;
          const refuse = () => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(
                new Response("Agents connection unavailable or unauthorized", {
                  status: 502,
                }),
              );
            }
          };
          const timer = setTimeout(() => {
            refuse();
            upstream.close();
          }, 10000);
          request.signal.addEventListener(
            "abort",
            () => {
              if (!settled) {
                refuse();
                upstream.close();
              }
            },
            { once: true },
          );
          upstream.onopen = () => {
            clearTimeout(timer);
            if (settled || request.signal.aborted) {
              upstream.close();
              return;
            }
            settled = true;
            if (server.upgrade(request, { data: bridge })) {
              resolve(undefined);
            } else {
              upstream.close();
              resolve(new Response("Upgrade failed", { status: 400 }));
            }
          };
          upstream.onmessage = (event) => {
            const data =
              typeof event.data === "string"
                ? event.data
                : new Uint8Array(event.data as ArrayBuffer);
            if (bridge.closed) return;
            if (bridge.client) {
              if (bridge.client.getBufferedAmount() > MAX_QUEUE) {
                bridge.client.close(1013, "Slow connection");
                upstream.close();
                return;
              }
              bridge.client.send(data);
            } else {
              bridge.bytes +=
                typeof data === "string"
                  ? Buffer.byteLength(data)
                  : data.byteLength;
              if (bridge.bytes > MAX_QUEUE) {
                bridge.closed = true;
                upstream.close();
                return;
              }
              bridge.pending.push(data);
            }
          };
          upstream.onclose = (event) => {
            clearTimeout(timer);
            refuse();
            bridge.closed = true;
            bridge.client?.close(
              closeCode(event.code),
              "Upstream disconnected",
            );
          };
          upstream.onerror = () => {
            refuse();
            bridge.client?.close(1011, "Upstream unavailable");
          };
        });
      }
      try {
        const response = await fetch(target, {
          method: request.method,
          headers,
          body:
            request.method === "GET" || request.method === "HEAD"
              ? undefined
              : request.body,
          redirect: "manual",
          decompress: false,
          signal: request.signal,
        });
        const outgoing = new Headers(response.headers);
        hop.forEach((h) => outgoing.delete(h));
        if (response.status >= 300 && response.status < 400 && ovisRoute) {
          const next = outgoing.get("location");
          if (next) {
            const location = new URL(next, target);
            if (location.origin !== target.origin)
              return new Response("Unexpected upstream redirect", {
                status: 502,
              });
            outgoing.set(
              "location",
              "/agents" + location.pathname + location.search + location.hash,
            );
          }
        }
        return new Response(response.body, {
          status: response.status,
          headers: outgoing,
        });
      } catch {
        return Response.json(
          {
            error: ovisRoute
              ? "Agents temporarily unavailable"
              : notesRoute
                ? "Notes temporarily unavailable"
                : "Monitor temporarily unavailable",
          },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }
    },
    websocket: {
      open(client) {
        const bridge = client.data;
        bridge.client = client;
        if (bridge.closed) {
          client.close(1011, "Upstream closed");
          return;
        }
        for (const data of bridge.pending) client.send(data);
        bridge.pending = [];
        bridge.bytes = 0;
      },
      message(client, message) {
        const upstream = client.data.upstream;
        if (upstream.readyState !== WebSocket.OPEN) {
          client.close(1011, "Upstream disconnected");
          return;
        }
        if (upstream.bufferedAmount > MAX_QUEUE) {
          client.close(1013, "Slow connection");
          upstream.close();
          return;
        }
        upstream.send(message);
      },
      close(client) {
        client.data.closed = true;
        client.data.upstream.close(1000, "Viewer detached");
      },
      maxPayloadLength: MAX_QUEUE,
      backpressureLimit: MAX_QUEUE,
      closeOnBackpressureLimit: true,
      idleTimeout: 120,
      sendPings: true,
    },
  });
  const stop = server.stop.bind(server);
  server.stop = (async (...args: Parameters<typeof stop>) => {
    await stop(...args);
    recentHistory.close();
  }) as typeof server.stop;
  return server;
}
