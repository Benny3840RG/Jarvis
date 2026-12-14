import assert from "node:assert/strict";
import { createServer } from "node:net";
import { describe, it } from "node:test";

import type { JarvisMcpConfig } from "../src/mcp/config.js";
import { startJarvisMcpHttpServer } from "../src/mcp/httpServer.js";
import { JarvisApiClient } from "../src/mcp/jarvisApiClient.js";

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

describe("Jarvis MCP HTTP boundary", () => {
  it("serves a local health endpoint without exposing credentials", async () => {
    const config: JarvisMcpConfig = {
      inboundAuth: { kind: "none" },
      host: "127.0.0.1",
      port: await freePort(),
      api: {
        baseUrl: new URL("http://127.0.0.1:3000/"),
        serviceToken: "never-print-this-token",
      },
    };
    const client = new JarvisApiClient(config.api, (async () => {
      throw new Error("The health endpoint must not call Jarvis HTTP.");
    }) as typeof fetch);
    const running = await startJarvisMcpHttpServer(config, client);
    try {
      const response = await fetch(running.url.replace(/\/mcp$/, "/"));
      const body = await response.text();
      assert.equal(response.status, 200);
      assert.match(body, /jarvis-mcp-preview/);
      assert.doesNotMatch(body, /never-print-this-token/);
    } finally {
      await running.close();
    }
  });

  it("rejects cross-origin browser requests before privileged MCP handling", async () => {
    const config: JarvisMcpConfig = {
      inboundAuth: { kind: "none" },
      host: "127.0.0.1",
      port: await freePort(),
      api: {
        baseUrl: new URL("http://127.0.0.1:3000/"),
        serviceToken: "never-print-this-token",
      },
    };
    const running = await startJarvisMcpHttpServer(config);
    try {
      const response = await fetch(running.url, {
        method: "OPTIONS",
        headers: {
          Origin: "https://evil.example",
          "Access-Control-Request-Method": "POST",
        },
      });
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("access-control-allow-origin"), null);
    } finally {
      await running.close();
    }
  });

  it("emits CORS only for an explicitly configured origin", async () => {
    const config: JarvisMcpConfig = {
      inboundAuth: { kind: "none" },
      host: "127.0.0.1",
      port: await freePort(),
      allowedOrigins: ["http://127.0.0.1:3000"],
      api: {
        baseUrl: new URL("http://127.0.0.1:3000/"),
        serviceToken: "never-print-this-token",
      },
    };
    const running = await startJarvisMcpHttpServer(config);
    try {
      const response = await fetch(running.url, {
        method: "OPTIONS",
        headers: {
          Origin: "http://127.0.0.1:3000",
          "Access-Control-Request-Method": "POST",
        },
      });
      assert.equal(response.status, 204);
      assert.equal(response.headers.get("access-control-allow-origin"), "http://127.0.0.1:3000");
    } finally {
      await running.close();
    }
  });

  it("rejects an over-large request body with 413 before handling it", async () => {
    const config: JarvisMcpConfig = {
      inboundAuth: { kind: "none" },
      host: "127.0.0.1",
      port: await freePort(),
      api: {
        baseUrl: new URL("http://127.0.0.1:3000/"),
        serviceToken: "never-print-this-token",
      },
    };
    const client = new JarvisApiClient(config.api, (async () => {
      throw new Error("An over-large body must be rejected before reaching Jarvis HTTP.");
    }) as typeof fetch);
    const running = await startJarvisMcpHttpServer(config, client);
    try {
      // Comfortably over the 1 MiB cap; the body never reaches the MCP handler.
      const response = await fetch(running.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "x".repeat(2 * 1024 * 1024),
      });
      assert.equal(response.status, 413);
    } finally {
      await running.close();
    }
  });
});
