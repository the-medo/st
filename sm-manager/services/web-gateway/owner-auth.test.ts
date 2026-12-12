import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createGateway } from "./gateway";

test.each(["owner@example.test", "MEMBER@example.test"])("vanity domain verifies allowed login %s and keeps backend credentials private", async (loginName) => {
  const backend = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      Response.json({
        authenticated:
          request.headers.get("authorization") === "Bearer backend-fixture",
        origin: request.headers.get("origin"),
      }),
  });
  const config = {
    port: 0,
    publicOrigin: "https://st.example.test",
    monitorOrigin: `http://127.0.0.1:${backend.port}`,
    ovisOrigin: `http://127.0.0.1:${backend.port}`,
    ownerLogin: "owner@example.test",
    allowedLogins: ["member@example.test"],
    ovisToken: "backend-fixture",
    ownerAuth: {
      origin: "https://node.example.ts.net:8790",
      sessionSecret: "test-secret-that-is-long-enough-for-a-signature",
    },
  };
  let gateway = createGateway(config);
  try {
    const request = (
      url: string,
      headers: Record<string, string> = {},
      method = "GET",
    ) => {
      const target = new URL(url);
      return fetch(
        `http://127.0.0.1:${gateway.port}${target.pathname}${target.search}`,
        {
          redirect: "manual",
          method,
          headers: { host: target.host, ...headers },
        },
      );
    };
    expect(
      (
        await request(config.publicOrigin + "/agents/api/health", {
          "tailscale-user-login": loginName,
        })
      ).status,
    ).toBe(401);
    expect((await request(config.publicOrigin + "/api/recent-conversations")).status).toBe(401);
    expect((await request(config.publicOrigin + "/api/recent-conversations", {}, "POST")).status).toBe(401);
    const first = await request(config.publicOrigin + "/agents?view=chat", {
      accept: "text/html",
    });
    expect(first.status).toBe(302);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const nonce = first.headers.get("set-cookie")!.split(";")[0]!;
    const login = first.headers.get("location")!;
    expect(new URL(login).origin).toBe(config.ownerAuth.origin);
    expect(
      (await request(login, { "tailscale-user-login": "other@example.test" }))
        .status,
    ).toBe(403);
    const approval = await request(login, {
      "tailscale-user-login": loginName,
      "sec-fetch-site": "cross-site",
    });
    expect(approval.status).toBe(302);
    const callback = approval.headers.get("location")!;
    expect((await request(callback)).status).toBe(403);
    expect((await request(callback, { cookie: nonce }, "POST")).status).toBe(
      403,
    );
    const complete = await request(callback, {
      cookie: nonce,
      "sec-fetch-site": "cross-site",
    });
    expect(complete.status).toBe(302);
    expect(complete.headers.get("location")).toBe(
      config.publicOrigin + "/agents?view=chat",
    );
    const session = complete.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-st_owner="))!;
    expect(session).toContain("Secure; HttpOnly; SameSite=Lax");
    expect(session).not.toContain(config.ovisToken);
    expect((await request(callback, { cookie: nonce })).status).toBe(403);
    const cookie = session.split(";")[0]!;
    // This gateway has no library configured. Only the owner reaches the handler.
    expect((await request(config.publicOrigin + "/api/books/library", { cookie })).status)
      .toBe(loginName === config.ownerLogin ? 503 : 403);
    expect((await request(config.publicOrigin + "/api/recent-conversations", { cookie })).status).toBe(200);
    const response = await request(config.publicOrigin + "/agents/api/health", {
      cookie,
      origin: config.publicOrigin,
    });
    expect(await response.json()).toMatchObject({
      authenticated: true,
      origin: config.publicOrigin,
    });
    expect(
      (
        await request(config.publicOrigin + "/agents/api/health", {
          cookie,
          origin: "https://evil.example",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(config.publicOrigin + "/agents/api/health", {
          cookie: cookie + "x",
        })
      ).status,
    ).toBe(401);
    gateway.stop(true);
    gateway = createGateway(config);
    expect(
      (await request(config.publicOrigin + "/agents/api/health", { cookie }))
        .status,
    ).toBe(200);
    expect(
      (
        await request(config.ownerAuth.origin + "/agents/api/health", {
          "tailscale-user-login": loginName,
        })
      ).status,
    ).toBe(200);
    expect(
      (await request(config.ownerAuth.origin + "/agents/api/health")).status,
    ).toBe(403);
    expect((await request(config.ownerAuth.origin + "/api/widgets/connection", {
      "tailscale-user-login": loginName,
    })).status).toBe(200);
    // Removing a member revokes their existing cookie without logging out the owner.
    gateway.stop(true);
    gateway = createGateway({ ...config, allowedLogins: [] });
    const expected = loginName === config.ownerLogin ? 200 : 401;
    expect((await request(config.publicOrigin + "/agents/api/health", { cookie })).status).toBe(expected);
    expect((await request(config.ownerAuth.origin + "/agents/api/health", {
      "tailscale-user-login": loginName,
    })).status).toBe(expected === 200 ? 200 : 403);
    // Owner cookies issued before household access was added remain valid.
    const legacy = `${Math.floor(Date.now() / 1000) + 3600}.legacy-owner-nonce`;
    const signature = createHmac("sha256", config.ownerAuth.sessionSecret).update(legacy).digest("base64url");
    expect((await request(config.publicOrigin + "/agents/api/health", {
      cookie: `__Host-st_owner=${legacy}.${signature}`,
    })).status).toBe(200);
  } finally {
    gateway.stop(true);
    backend.stop(true);
  }
});

test("direct Tailscale routes grant listed members access and reject missing or unlisted identities", async () => {
  const backend = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ ok: true, records: [], projects: [] }) });
  const origin = "https://node.example.ts.net:8790";
  const gateway = createGateway({ port: 0, publicOrigin: origin,
    monitorOrigin: `http://127.0.0.1:${backend.port}`, ovisOrigin: `http://127.0.0.1:${backend.port}`,
    stappOrigin: `http://127.0.0.1:${backend.port}`, stappToken: "fixture",
    ownerLogin: "owner@example.test", allowedLogins: ["member@example.test"],
  });
  try {
    for (const path of ["/agents/api/health", "/api/recent-conversations", "/notes/api", "/devices/api",
      "/api/wren", "/api/shopping", "/api/widgets/connection", "/api/widgets/planner"]) {
      for (const login of ["owner@example.test", "MEMBER@example.test", "stranger@example.test", ""]) {
        const response = await fetch(`http://127.0.0.1:${gateway.port}${path}`, {
          headers: { host: new URL(origin).host, "tailscale-user-login": login, "x-st-widget": "1" },
        });
        expect(response.status, `${path}: ${login}`).toBe(login === "owner@example.test" || login === "MEMBER@example.test" ? 200 : 403);
      }
    }
  } finally {
    gateway.stop(true);
    backend.stop(true);
  }
});
