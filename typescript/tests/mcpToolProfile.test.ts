import assert from "node:assert/strict";
import { createServer } from "node:net";
import { describe, it } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import {
  grantableMcpTools,
  readOnlyMcpTools,
  resolveMcpCapabilityGrant,
} from "../src/mcp/capabilityGuard.js";
import { resolveJarvisMcpConfig, type JarvisMcpConfig } from "../src/mcp/config.js";
import { startJarvisMcpHttpServer } from "../src/mcp/httpServer.js";
import { JarvisApiClient } from "../src/mcp/jarvisApiClient.js";
import { MCP_TOOL_OPERATIONS } from "../src/mcp/operationContract.js";

const BASE_ENV = {
  JARVIS_SERVICE_TOKEN: "service-token-for-mcp-profile-tests",
  JARVIS_MCP_BEARER_TOKEN: "mcp-bearer-token-for-profile-tests-0123",
  JARVIS_MCP_HOST: "127.0.0.1",
} satisfies NodeJS.ProcessEnv;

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

describe("MCP read-only tool set", () => {
  it("contains exactly the tools whose every declared operation is a GET", () => {
    const expected = Object.entries(MCP_TOOL_OPERATIONS)
      .filter(([, operations]) => operations.every((operation) => operation.method === "GET"))
      .map(([tool]) => tool)
      .sort();
    assert.deepEqual(readOnlyMcpTools(), expected);
    assert.ok(readOnlyMcpTools().includes("list_tasks"));
    assert.ok(readOnlyMcpTools().includes("show_jarvis_dashboard"));
    for (const write of ["create_task", "delete_task", "run_persistence_settings_action"]) {
      assert.ok(!readOnlyMcpTools().includes(write), `${write} must not be read-only`);
    }
  });

  it("is a strict subset of the declared surface", () => {
    const all = new Set(grantableMcpTools());
    assert.ok(readOnlyMcpTools().every((tool) => all.has(tool)));
    assert.ok(readOnlyMcpTools().length < all.size);
  });
});

describe("JARVIS_MCP_PROFILE configuration", () => {
  it("defaults to the full profile", () => {
    assert.equal(resolveJarvisMcpConfig(BASE_ENV).toolProfile, "full");
  });

  it("accepts read-only and full, ignoring case and surrounding space", () => {
    assert.equal(
      resolveJarvisMcpConfig({ ...BASE_ENV, JARVIS_MCP_PROFILE: " Read-Only " }).toolProfile,
      "read-only",
    );
    assert.equal(
      resolveJarvisMcpConfig({ ...BASE_ENV, JARVIS_MCP_PROFILE: "full" }).toolProfile,
      "full",
    );
  });

  it("refuses an unknown profile", () => {
    assert.throws(
      () => resolveJarvisMcpConfig({ ...BASE_ENV, JARVIS_MCP_PROFILE: "readonly" }),
      /JARVIS_MCP_PROFILE must be full or read-only/,
    );
  });
});

describe("Capability grant under the read-only profile", () => {
  it("grants the read-only set when no allowlist is configured", () => {
    assert.deepEqual(resolveMcpCapabilityGrant(undefined, "read-only").sort(), readOnlyMcpTools());
  });

  it("keeps an allowlist that only names read tools", () => {
    assert.deepEqual(resolveMcpCapabilityGrant(["list_tasks", "get_task"], "read-only").sort(), [
      "get_task",
      "list_tasks",
    ]);
  });

  it("refuses an allowlist that names a write tool", () => {
    assert.throws(
      () => resolveMcpCapabilityGrant(["list_tasks", "create_task"], "read-only"),
      /"create_task" is a write tool/,
    );
  });

  it("leaves the full profile unchanged", () => {
    assert.deepEqual(resolveMcpCapabilityGrant(undefined, "full"), grantableMcpTools());
  });
});

describe("Read-only profile at the MCP boundary", () => {
  async function start(overrides: Partial<JarvisMcpConfig>): Promise<{
    client: Client;
    backendCalls: () => number;
    close: () => Promise<void>;
  }> {
    const config: JarvisMcpConfig = {
      host: "127.0.0.1",
      port: await freePort(),
      inboundAuth: { kind: "none" },
      api: {
        baseUrl: new URL("http://127.0.0.1:3000/"),
        serviceToken: BASE_ENV.JARVIS_SERVICE_TOKEN,
      },
      ...overrides,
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
    const client = new Client({ name: "profile-test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(running.url)));
    return {
      client,
      backendCalls: () => calls,
      close: async () => {
        await client.close();
        await running.close();
      },
    };
  }

  it("lists only read tools", async () => {
    const { client, close } = await start({ toolProfile: "read-only" });
    try {
      const listed = (await client.listTools()).tools.map((tool) => tool.name).sort();
      assert.deepEqual(listed, readOnlyMcpTools());
    } finally {
      await close();
    }
  });

  it("refuses a write tool without calling Jarvis", async () => {
    const { client, backendCalls, close } = await start({ toolProfile: "read-only" });
    try {
      const outcome = await client
        .callTool({ name: "create_task", arguments: { title: "should not exist" } })
        .then(
          (result) => ({ isError: result.isError === true }),
          () => ({ isError: true }),
        );
      assert.equal(outcome.isError, true);
      assert.equal(backendCalls(), 0);
    } finally {
      await close();
    }
  });

  it("hides tools outside a configured allowlist under the full profile too", async () => {
    const { client, close } = await start({ capabilities: ["list_tasks", "create_task"] });
    try {
      const listed = (await client.listTools()).tools.map((tool) => tool.name).sort();
      assert.deepEqual(listed, ["create_task", "list_tasks"]);
    } finally {
      await close();
    }
  });

  it("still lists every tool by default", async () => {
    const { client, close } = await start({});
    try {
      const listed = (await client.listTools()).tools.map((tool) => tool.name).sort();
      assert.deepEqual(listed, grantableMcpTools());
    } finally {
      await close();
    }
  });
});
