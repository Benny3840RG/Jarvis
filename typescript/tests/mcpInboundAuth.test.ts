import assert from "node:assert/strict";
import { createServer } from "node:net";
import { describe, it } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { resolveJarvisMcpConfig, type JarvisMcpConfig } from "../src/mcp/config.js";
import { startJarvisMcpHttpServer } from "../src/mcp/httpServer.js";
import { JarvisApiClient } from "../src/mcp/jarvisApiClient.js";

const SERVICE = "service-token-for-mcp-auth-tests";
const BEARER = "mcp-bearer-token-0123456789abcdefghijkl";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

describe("MCP inbound auth configuration", () => {
  it("requires a bearer token by default", () => {
    assert.throws(
      () => resolveJarvisMcpConfig({ JARVIS_SERVICE_TOKEN: SERVICE }),
      /JARVIS_MCP_BEARER_TOKEN is required/,
    );
    assert.throws(
      () => resolveJarvisMcpConfig({ JARVIS_SERVICE_TOKEN: SERVICE, JARVIS_MCP_AUTH: "bearer" }),
      /JARVIS_MCP_BEARER_TOKEN is required/,
    );
  });

  it("accepts a strong bearer token", () => {
    const config = resolveJarvisMcpConfig({
      JARVIS_SERVICE_TOKEN: SERVICE,
      JARVIS_MCP_BEARER_TOKEN: BEARER,
    });
    assert.deepEqual(config.inboundAuth, { kind: "bearer", token: BEARER });
  });

  it("refuses a short or spaced token without echoing it", () => {
    for (const [value, pattern] of [
      ["short-token", /at least 32/],
      ["has whitespace in the middle of it 0123456789", /whitespace/],
    ] as const) {
      assert.throws(
        () =>
          resolveJarvisMcpConfig({ JARVIS_SERVICE_TOKEN: SERVICE, JARVIS_MCP_BEARER_TOKEN: value }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, pattern);
          assert.ok(!error.message.includes(value));
          return true;
        },
      );
    }
  });

  it("refuses a bearer token equal to the service token", () => {
    const shared = "same-token-used-twice-0123456789abcdef";
    assert.throws(
      () =>
        resolveJarvisMcpConfig({
          JARVIS_SERVICE_TOKEN: shared,
          JARVIS_MCP_BEARER_TOKEN: shared,
        }),
      /different from JARVIS_SERVICE_TOKEN/,
    );
  });

  it("allows an explicit opt-out, but not combined with a token", () => {
    assert.deepEqual(
      resolveJarvisMcpConfig({ JARVIS_SERVICE_TOKEN: SERVICE, JARVIS_MCP_AUTH: "none" })
        .inboundAuth,
      { kind: "none" },
    );
    assert.throws(
      () =>
        resolveJarvisMcpConfig({
          JARVIS_SERVICE_TOKEN: SERVICE,
          JARVIS_MCP_AUTH: "none",
          JARVIS_MCP_BEARER_TOKEN: BEARER,
        }),
      /JARVIS_MCP_AUTH=none/,
    );
  });

  it("refuses an unknown auth mode", () => {
    assert.throws(
      () => resolveJarvisMcpConfig({ JARVIS_SERVICE_TOKEN: SERVICE, JARVIS_MCP_AUTH: "basic" }),
      /JARVIS_MCP_AUTH must be bearer or none/,
    );
  });
});

const BROWSER_ORIGIN = "http://127.0.0.1:3000";

describe("MCP inbound auth at the HTTP boundary", () => {
  async function start(): Promise<{
    url: string;
    backendCalls: () => number;
    close: () => Promise<void>;
  }> {
    const config: JarvisMcpConfig = {
      host: "127.0.0.1",
      port: await freePort(),
      inboundAuth: { kind: "bearer", token: BEARER },
      allowedOrigins: [BROWSER_ORIGIN],
      api: { baseUrl: new URL("http://127.0.0.1:3000/"), serviceToken: SERVICE },
    };
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const running = await startJarvisMcpHttpServer(
      config,
      new JarvisApiClient(config.api, fetchImpl),
    );
    return { url: running.url, backendCalls: () => calls, close: running.close };
  }

  const initialize = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "auth-test", version: "0.0.0" },
    },
  });

  it("refuses a request with no token or a wrong token, before any tool runs", async () => {
    const server = await start();
    try {
      for (const authorization of [undefined, "Bearer wrong-token", `Basic ${BEARER}`, BEARER]) {
        const response = await fetch(server.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(authorization === undefined ? {} : { authorization }),
          },
          body: initialize,
        });
        assert.equal(response.status, 401, `authorization ${String(authorization)}`);
        assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer/);
        assert.doesNotMatch(await response.text(), new RegExp(BEARER));
      }
      assert.equal(server.backendCalls(), 0);
    } finally {
      await server.close();
    }
  });

  it("serves a client that sends the token", async () => {
    const server = await start();
    const client = new Client({ name: "auth-test", version: "0.0.0" });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: { Authorization: `Bearer ${BEARER}` } },
        }),
      );
      const tools = await client.listTools();
      assert.ok(tools.tools.length > 0);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("leaves liveness and CORS preflight without a token", async () => {
    const server = await start();
    try {
      const health = await fetch(server.url.replace(/\/mcp$/, "/"));
      assert.equal(health.status, 200);
      const preflight = await fetch(server.url, {
        method: "OPTIONS",
        headers: { "Access-Control-Request-Method": "POST" },
      });
      assert.equal(preflight.status, 204);
    } finally {
      await server.close();
    }
  });

  it("lets an allowed browser origin send the Authorization header", async () => {
    const server = await start();
    try {
      const preflight = await fetch(server.url, {
        method: "OPTIONS",
        headers: {
          Origin: BROWSER_ORIGIN,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "authorization, content-type",
        },
      });
      assert.equal(preflight.status, 204);
      const allowed = (preflight.headers.get("access-control-allow-headers") ?? "")
        .split(",")
        .map((name) => name.trim().toLowerCase());
      assert.ok(allowed.includes("authorization"), `allowed headers: ${allowed.join(", ")}`);
      assert.equal(preflight.headers.get("access-control-allow-origin"), BROWSER_ORIGIN);
    } finally {
      await server.close();
    }
  });
});
