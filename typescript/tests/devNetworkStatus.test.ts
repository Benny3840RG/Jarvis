import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  cachedReader,
  createGitHubReadCache,
  readDevelopmentStatus,
  summariseCheckRuns,
  type DevelopmentStatusDeps,
} from "../src/http/developmentStatus.js";
import {
  parseDefaultRoute,
  parseWireless,
  readNetworkTelemetry,
  type NetworkTelemetryDeps,
} from "../src/http/networkTelemetry.js";

const MAIN = "164afab2a957428d867b92b53bc49408fe3524e7";

function github(
  routes: Record<string, unknown>,
  calls: string[] = [],
): DevelopmentStatusDeps["fetch"] {
  return async (url) => {
    calls.push(url);
    const path = url.replace("https://api.github.com/repos/Benny3840RG/Jarvis", "");
    if (!(path in routes)) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => routes[path] };
  };
}

const ROUTES = {
  "/commits/main": {
    sha: MAIN,
    commit: {
      message: "feat(hud): host gauges (#920)\n\nbody",
      committer: { date: "2026-12-01T13:50:14Z" },
    },
  },
  [`/commits/${MAIN}/check-runs?per_page=100`]: {
    check_runs: [
      { name: "test", status: "completed", conclusion: "success" },
      { name: "deploy", status: "completed", conclusion: "skipped" },
    ],
  },
  "/pulls?state=open&per_page=100": [{}, {}, {}],
};

function devDeps(
  sourceVersion: string,
  routes: Record<string, unknown>,
  calls?: string[],
): DevelopmentStatusDeps {
  return {
    fetch: github(routes, calls),
    repository: "Benny3840RG/Jarvis",
    sourceVersion,
    now: () => new Date("2026-12-02T02:00:00Z"),
  };
}

describe("DEV STATUS from GitHub", () => {
  it("reads main, CI and open PRs, and matches the running commit", async () => {
    const calls: string[] = [];
    const status = await readDevelopmentStatus(devDeps(MAIN, ROUTES, calls));
    assert.deepEqual(status.deployed, { sha: MAIN, matchesMain: true, behindBy: 0 });
    assert.deepEqual(status.main, {
      sha: MAIN,
      title: "feat(hud): host gauges (#920)",
      committedAt: "2026-12-01T13:50:14Z",
    });
    assert.deepEqual(status.ci, { state: "passing", failing: [] });
    assert.equal(status.openPullRequests, 3);
    assert.equal(status.error, undefined);
    assert.equal(calls.length, 3, "no compare call when the running commit is main");
  });

  it("counts how far the running commit is behind main", async () => {
    const status = await readDevelopmentStatus(
      devDeps("d6ba3b3a", { ...ROUTES, [`/compare/d6ba3b3a...${MAIN}`]: { ahead_by: 2 } }),
    );
    assert.deepEqual(status.deployed, { sha: "d6ba3b3a", matchesMain: false, behindBy: 2 });
  });

  it("still says not main when GitHub cannot compare the running commit", async () => {
    const status = await readDevelopmentStatus(devDeps("0123abcd", ROUTES));
    assert.deepEqual(status.deployed, { sha: "0123abcd", matchesMain: false, behindBy: null });
    assert.equal(status.error, undefined);
    assert.equal(status.ci?.state, "passing");
  });

  it("leaves matchesMain unknown for a non-commit source version like development", async () => {
    const status = await readDevelopmentStatus(devDeps("development", ROUTES));
    assert.equal(status.deployed.matchesMain, null);
    assert.equal(status.ci?.state, "passing");
  });

  it("reports GitHub failures as an error with nothing guessed", async () => {
    const status = await readDevelopmentStatus(devDeps(MAIN, {}));
    assert.equal(status.error, "GitHub answered 404");
    assert.equal(status.main, null);
    assert.equal(status.ci, null);
    assert.equal(status.openPullRequests, null);
  });

  it("re-reads with If-None-Match and reuses the cached body on a 304", async () => {
    const cache = createGitHubReadCache();
    const sent: Array<Record<string, string>> = [];
    let modified = true;
    const deps: DevelopmentStatusDeps = {
      ...devDeps(MAIN, ROUTES),
      cache,
      fetch: async (url, init) => {
        sent.push(init.headers);
        const path = url.replace("https://api.github.com/repos/Benny3840RG/Jarvis", "");
        const etag = `"${path}"`;
        const headers = { get: (name: string) => (name === "etag" ? etag : null) };
        if (!modified && init.headers["If-None-Match"] === etag) {
          return { ok: false, status: 304, headers, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          headers,
          json: async () => (ROUTES as Record<string, unknown>)[path],
        };
      },
    };
    const first = await readDevelopmentStatus(deps);
    assert.ok(sent.every((headers) => !("If-None-Match" in headers)));
    modified = false;
    sent.length = 0;
    const second = await readDevelopmentStatus(deps);
    assert.equal(sent.length, 3);
    assert.ok(sent.every((headers) => headers["If-None-Match"]));
    assert.deepEqual(second, first);
  });

  it("backs off until GitHub's reset time once the rate limit is spent", async () => {
    const cache = createGitHubReadCache();
    const calls: string[] = [];
    let now = new Date("2026-12-02T02:00:00Z");
    const reset = Date.parse("2026-12-02T02:30:00Z") / 1000;
    const deps: DevelopmentStatusDeps = {
      ...devDeps(MAIN, ROUTES),
      cache,
      now: () => now,
      fetch: async (url) => {
        calls.push(url);
        const headers = {
          get: (name: string) =>
            name === "x-ratelimit-remaining"
              ? "0"
              : name === "x-ratelimit-reset"
                ? String(reset)
                : null,
        };
        return { ok: false, status: 403, headers, json: async () => ({}) };
      },
    };
    const limited = await readDevelopmentStatus(deps);
    assert.equal(limited.error, "GitHub rate limit reached");
    assert.equal(limited.rateLimitedUntil, "2026-12-02T02:30:00.000Z");
    assert.equal(limited.main, null);
    assert.equal(calls.length, 1);
    now = new Date("2026-12-02T02:20:00Z");
    const waiting = await readDevelopmentStatus(deps);
    assert.equal(waiting.rateLimitedUntil, "2026-12-02T02:30:00.000Z");
    assert.equal(calls.length, 1, "no call is made before the reset time");
    now = new Date("2026-12-02T02:31:00Z");
    await readDevelopmentStatus(deps);
    assert.equal(calls.length, 2);
  });

  it("treats a 403 with quota left as a plain failure", async () => {
    const status = await readDevelopmentStatus({
      ...devDeps(MAIN, ROUTES),
      cache: createGitHubReadCache(),
      fetch: async () => ({
        ok: false,
        status: 403,
        headers: { get: (name: string) => (name === "x-ratelimit-remaining" ? "42" : null) },
        json: async () => ({}),
      }),
    });
    assert.equal(status.error, "GitHub answered 403");
    assert.equal(status.rateLimitedUntil, undefined);
  });

  it("summarises check runs: failing beats running beats passing", () => {
    assert.deepEqual(summariseCheckRuns([]), { state: "none", failing: [] });
    assert.deepEqual(
      summariseCheckRuns([
        { name: "b", status: "completed", conclusion: "failure" },
        { name: "a", status: "completed", conclusion: "timed_out" },
        { name: "c", status: "in_progress", conclusion: null },
      ]),
      { state: "failing", failing: ["a", "b"] },
    );
    assert.deepEqual(summariseCheckRuns([{ name: "c", status: "queued", conclusion: null }]), {
      state: "running",
      failing: [],
    });
  });

  it("caches a reading for its TTL and shares one in-flight read", async () => {
    let clock = 0;
    let reads = 0;
    const read = cachedReader(
      async () => ++reads,
      1000,
      () => clock,
    );
    assert.deepEqual(await Promise.all([read(), read()]), [1, 1]);
    clock = 999;
    assert.equal(await read(), 1);
    clock = 1000;
    assert.equal(await read(), 2);
  });
});

const ROUTE_TABLE =
  "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n" +
  "wlp8s0\t00000000\t0104A8C0\t0003\t0\t0\t600\t00000000\n" +
  "wlp8s0\t0004A8C0\t00000000\t0001\t0\t0\t600\t00FCFFFF\n";
const WIRELESS =
  "Inter-| sta-|   Quality        |   Discarded packets               | Missed | WE\n" +
  " face | tus | link level noise |  nwid  crypt   frag  retry   misc | beacon | 22\n" +
  "wlp8s0: 0000   53.  -57.  -256        0      0      0      0     83        0\n";

function netDeps(overrides: Partial<NetworkTelemetryDeps> = {}): NetworkTelemetryDeps {
  const files: Record<string, string> = {
    "/proc/net/route": ROUTE_TABLE,
    "/proc/net/wireless": WIRELESS,
  };
  return {
    readText: async (file) => {
      if (!(file in files)) throw new Error("ENOENT");
      return files[file]!;
    },
    interfaces: () => ({
      wlp8s0: [{ address: "192.168.5.11", family: "IPv4", internal: false } as never],
      tailscale0: [{ address: "100.108.241.116", family: "IPv4", internal: false } as never],
    }),
    connectMs: async (host) => (host === "1.1.1.1" ? 9 : 14),
    convexUrl: "https://outgoing-ram-798.convex.cloud",
    now: () => new Date("2026-12-02T02:00:00Z"),
    ...overrides,
  };
}

describe("NETWORK INTEGRITY from the host", () => {
  it("parses the default route and Wi-Fi quality", () => {
    assert.deepEqual(parseDefaultRoute(ROUTE_TABLE), { iface: "wlp8s0", gateway: "192.168.4.1" });
    assert.deepEqual(parseWireless(WIRELESS, "wlp8s0"), { qualityPercent: 76, signalDbm: -57 });
    assert.equal(parseWireless(WIRELESS, "enp9s0"), null);
  });

  it("reads internet, Convex, Wi-Fi, LAN and Tailscale", async () => {
    const n = await readNetworkTelemetry(netDeps());
    assert.deepEqual(n.internet, { reachable: true, ms: 9 });
    assert.deepEqual(n.convex, { reachable: true, ms: 14, host: "outgoing-ram-798.convex.cloud" });
    assert.deepEqual(n.wifi, { interface: "wlp8s0", qualityPercent: 76, signalDbm: -57 });
    assert.deepEqual(n.lan, {
      interface: "wlp8s0",
      address: "192.168.5.11",
      gateway: "192.168.4.1",
    });
    assert.deepEqual(n.tailscale, { up: true, address: "100.108.241.116" });
  });

  it("reports failures and absences as such", async () => {
    const n = await readNetworkTelemetry(
      netDeps({
        connectMs: async () => null,
        convexUrl: undefined,
        readText: async () => Promise.reject(new Error("ENOENT")),
        interfaces: () => ({}),
      }),
    );
    assert.deepEqual(n.internet, { reachable: false, ms: null });
    assert.equal(n.convex, null);
    assert.equal(n.wifi, null);
    assert.equal(n.lan, null);
    assert.equal(n.tailscale, null);
  });
});
