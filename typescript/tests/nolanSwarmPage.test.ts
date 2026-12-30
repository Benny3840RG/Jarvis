import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { runInNewContext } from "node:vm";

import type { NestFastifyApplication } from "@nestjs/platform-fastify";

import { createJarvisHttpApp } from "../src/http/app.js";
import { HUD_DIR, bundleHud, bundleSwarm } from "../src/mcp/hud/bundle.mjs";
import { JSONPersistence } from "../src/persistence/jsonPersistence.js";
import { captureCredentials } from "../src/settings/credentialsStatus.js";

const VOICE = /\/\/ BEGIN voice-console[\s\S]*?\/\/ END voice-console/;
const html = bundleSwarm();
const source = (path: string) => readFileSync(new URL(path, HUD_DIR), "utf8");

type Bee = { a: number; b: number; c: number; d: number };
type Sky = { width: number; height: number; horizon: number; sun: number; top: number };
type Scene = {
  swarmLoudness(samples: Float32Array, rate: number): number[];
  swarmTarget(
    mode: string,
    bee: Bee,
    time: number,
    sky: Sky,
    history: number[],
  ): { x: number; y: number; glow: number };
};
const scene = runInNewContext(
  `${source("swarm/scene.js")}\n({ swarmLoudness, swarmTarget })`,
  {},
) as Scene;

describe("NOLAN swarm page", () => {
  it("is one self-contained page that runs the full HUD's own voice console", () => {
    assert.match(html, /^<!doctype html>/i);
    assert.equal(html.match(/<script\b/gi)?.length, 1);
    assert.doesNotMatch(html, /(?:src|href)="https?:|url\(["']?https?:/i, "no remote resources");
    assert.doesNotMatch(html, /\/\*hud:|\{\{hud-asset:/);
    assert.equal(html.match(VOICE)?.[0], bundleHud().match(VOICE)?.[0]);
  });

  it("has every control the voice console needs to hear and speak", () => {
    for (const id of [
      "voice-profiles",
      "voice-enable",
      "voice-stop",
      "voice-attention",
      "voice-transcript",
      "voice-result",
      "voice-pending",
      "voice-output-status",
      "voice-typed",
      "voice-text",
    ])
      assert.equal(html.split(`id="${id}"`).length, 2, `${id} appears once`);
  });

  it("measures his voice against its own loudest moment", () => {
    const rate = 1000;
    const samples = new Float32Array(rate);
    for (let i = 500; i < 1000; i += 1) samples[i] = i % 2 ? 0.2 : -0.2;
    const levels = scene.swarmLoudness(samples, rate);
    assert.equal(levels.length, 50);
    assert.equal(levels[10], 0);
    assert.equal(levels[40], 1);
    assert.ok(scene.swarmLoudness(new Float32Array(100), rate).every((level) => level === 0));
  });

  it("keeps the swarm on the sky, clear of the sun, on a laptop, a phone and a low window", () => {
    const skies: Sky[] = [
      { width: 1440, height: 900, horizon: 670, sun: 100, top: 76 },
      { width: 390, height: 700, horizon: 406, sun: 100, top: 57 },
      { width: 1000, height: 480, horizon: 300, sun: 100, top: 42 },
    ];
    for (const sky of skies)
      for (const mode of ["idle", "listening", "muted", "thinking", "speaking"])
        for (let i = 0; i < 400; i += 1) {
          const bee = {
            a: i / 400,
            b: ((i * 7) % 400) / 400,
            c: ((i * 13) % 400) / 400,
            d: ((i * 29) % 400) / 400,
          };
          const { x, y, glow } = scene.swarmTarget(mode, bee, i / 3, sky, new Array(48).fill(1));
          const where = `${mode} at ${sky.width}: ${x}, ${y}`;
          assert.ok(Number.isFinite(x + y + glow), where);
          assert.ok(x > -20 && x < sky.width + 20, where);
          assert.ok(y > -20 && y <= sky.horizon, where);
          if (mode === "speaking") assert.ok(y < sky.horizon - sky.sun + 20, where);
        }
  });

  it("moves the globe with his voice", () => {
    const sky = { width: 1440, height: 900, horizon: 670, sun: 100, top: 76 };
    const bee = { a: 0, b: 0.5, c: 0.5, d: 0.5 };
    const quiet = scene.swarmTarget("speaking", bee, 0, sky, new Array(48).fill(0));
    const loud = scene.swarmTarget("speaking", bee, 0, sky, new Array(48).fill(1));
    assert.ok(loud.x - quiet.x > 40, "a loud word pushes the swarm out");
    assert.ok(loud.glow > quiet.glow);
  });
});

describe("the living sky", () => {
  const { startSky, SKY_SHADER, paintShore } = runInNewContext(
    `${source("swarm/shore.js")}\n${source("swarm/sky.js")}\n({ startSky, SKY_SHADER, paintShore })`,
    {},
  ) as {
    startSky(canvas: object): null | { draw(...args: unknown[]): void };
    SKY_SHADER: string;
    paintShore(canvas: object, sky: Sky, scale: number): void;
  };
  /** A graphics chip that accepts everything and notes what it was told. */
  function chip(links = true) {
    const told: string[] = [];
    return {
      told,
      gl: new Proxy({} as Record<string, unknown>, {
        get: (_, name: string) => {
          if (name === "getProgramParameter") return () => links;
          if (name === "getUniformLocation") return (_program: unknown, uniform: string) => uniform;
          if (name.startsWith("uniform")) return (uniform: string) => told.push(uniform);
          if (name === "drawArrays") return () => told.push("drawn");
          return () => ({});
        },
      }),
    };
  }
  function canvas(gl: unknown) {
    const listeners: Record<string, (event: object) => void> = {};
    return {
      width: 1,
      height: 1,
      hidden: false,
      getContext: () => gl,
      addEventListener: (name: string, run: (event: object) => void) => (listeners[name] = run),
      listeners,
    };
  }
  const place = { width: 1440, height: 900, horizon: 670, sun: 100, top: 76 };

  it("leaves the plain dusk showing where the browser cannot paint it", () => {
    for (const gl of [null, chip(false).gl]) {
      const page = canvas(gl);
      assert.equal(startSky(page), null);
      assert.equal(page.hidden, true);
    }
  });

  it("draws the shore at any window size", () => {
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
      [320, 480],
      [1000, 480],
    ] as const) {
      let strokes = 0;
      const pen = new Proxy({} as Record<string, unknown>, {
        get:
          (_, name: string) =>
          (...values: unknown[]) => {
            strokes += 1;
            for (const value of values)
              if (typeof value === "number") assert.ok(Number.isFinite(value), `${name} ${width}`);
            return { addColorStop() {} };
          },
        set: () => true,
      });
      const drawing = { width: 0, height: 0, getContext: () => pen };
      paintShore(drawing, { width, height, horizon: height * 0.6, sun: 100, top: 50 }, 1);
      assert.equal(drawing.width, width);
      assert.ok(strokes > 500);
    }
  });

  it("tells the picture everything it asks for", () => {
    const { gl, told } = chip();
    startSky(canvas(gl))?.draw(place, 1, [0, 0, 0, 0], 0);
    const asked = [...SKY_SHADER.matchAll(/uniform \w+ (\w+);/g)].map((match) => match[1]);
    assert.deepEqual([...told].sort(), [...asked, "drawn"].sort());
  });

  it("carries on after a phone takes the graphics away and gives them back", () => {
    const { gl, told } = chip();
    const page = canvas(gl);
    const heavens = startSky(page);
    const draws = () => told.filter((item) => item === "drawn").length;
    page.listeners.webglcontextlost?.({ preventDefault() {} });
    heavens?.draw(place, 1, [0, 0, 0, 0], 0);
    assert.equal(draws(), 0);
    page.listeners.webglcontextrestored?.({});
    heavens?.draw(place, 2, [0, 0, 0, 0], 0);
    assert.equal(draws(), 1);
  });
});

class Fake {
  textContent = "";
  value = "";
  disabled = false;
  hidden = false;
  clicks = 0;
  attributes: Record<string, string | boolean> = {};
  listeners: Record<string, () => void> = {};
  classList = { toggle() {} };
  addEventListener(name: string, listener: () => void) {
    this.listeners[name] = listener;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  toggleAttribute(name: string, on: boolean) {
    this.attributes[name] = on;
  }
  click() {
    this.clicks += 1;
    this.listeners.click?.();
  }
}

function page(voice: { busy?: boolean; thinking?: boolean; mic?: string }) {
  const elements: Record<string, Fake> = {};
  const byId = (id: string) => (elements[id] ??= new Fake());
  const calls: string[] = [];
  const dataset: Record<string, string> = { nolanMic: voice.mic ?? "off" };
  let read: () => { mode: string; level: number } = () => assert.fail("the scene never started");
  const script = source("swarm/page.js")
    .replace("/*hud:include swarm/shore.js*/", "")
    .replace("/*hud:include swarm/sky.js*/", "")
    .replace("/*hud:include swarm/scene.js*/", "")
    .replace(
      "/*hud:voice-console*/",
      `function setupVoiceConsole() { hudVoice = {
        busy: () => !!voice.busy, thinking: () => !!voice.thinking, browserVoice: () => false,
        hush: () => calls.push("hush"), listen: () => calls.push("listen") }; }
       hooks.audio = onNolanAudio;`,
    );
  const hooks: { audio?: (audio: object, blob: object) => void } = {};
  runInNewContext(script, {
    voice,
    calls,
    hooks,
    window: {},
    performance: { now: () => 0 },
    document: { getElementById: byId, body: { dataset } },
    MutationObserver: class {
      observe() {}
    },
    startSwarm: (_canvas: Fake, _sky: Fake, _sun: Fake, _water: Fake, reader: typeof read) =>
      (read = reader),
  });
  return { sun: byId("sun"), byId, calls, hooks, dataset, read: () => read() };
}

describe("NOLAN swarm sun button", () => {
  it("turns the microphone on when nothing is happening", () => {
    const { sun, byId, read } = page({});
    assert.equal(read().mode, "idle");
    assert.equal(byId("sun-label").textContent, "Talk");
    sun.click();
    assert.equal(byId("voice-enable").clicks, 1);
  });

  it("keeps Stop and the active swarm while muted, including after a reply", () => {
    const voice = { mic: "on", busy: false };
    const h = page(voice);
    assert.equal(h.read().mode, "listening");
    h.dataset.nolanMic = "muted";
    assert.equal(h.read().mode, "muted");
    assert.equal(h.byId("sun-label").textContent, "Stop");
    voice.busy = true;
    assert.equal(h.read().mode, "thinking");
    h.hooks.audio?.({ paused: false, ended: false, currentTime: 0 }, {});
    assert.equal(h.read().mode, "speaking");
    voice.busy = false;
    assert.equal(h.read().mode, "muted");
    h.sun.click();
    assert.deepEqual(h.calls, ["hush"]);
    assert.equal(h.byId("voice-enable").clicks, 0);
  });

  it("gets his attention back when the microphone is on but waiting for his name", () => {
    const { sun, calls } = page({ mic: "waiting" });
    sun.click();
    assert.deepEqual(calls, ["listen"]);
  });

  it("stops a request he is still working on", () => {
    const { sun, byId, read } = page({ thinking: true, mic: "on" });
    assert.equal(read().mode, "thinking");
    sun.click();
    assert.equal(byId("voice-stop").clicks, 1);
  });

  it("hushes him without ending the conversation", () => {
    const state = page({ busy: true, mic: "on" });
    assert.equal(state.read().mode, "thinking", "fetching his voice is not speaking yet");
    state.hooks.audio?.({ paused: false, ended: false, currentTime: 0 }, {});
    assert.equal(state.read().mode, "speaking");
    assert.equal(state.byId("sun-label").textContent, "Stop");
    state.sun.click();
    assert.deepEqual(state.calls, ["hush"]);
    assert.equal(state.byId("voice-stop").clicks, 0);
  });
});

describe("GET /nolan", () => {
  const open: NestFastifyApplication[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((app) => app.close()));
  });
  async function get(host: string) {
    const token = "swarm-service-token-value";
    const app = await createJarvisHttpApp({
      config: {
        version: "0.1.0",
        sourceVersion: "swarm-test",
        deploymentVersion: null,
        timezone: "Australia/Melbourne",
        currentToken: token,
      },
      credentialsRuntime: captureCredentials({
        serviceToken: token,
        httpHost: host,
        httpPort: 3000,
        mcpHost: "127.0.0.1",
        mcpPort: 8787,
        remoteGatewayEnabled: false,
        tlsTerminated: false,
        oidcConfigured: false,
        originsConfigured: false,
        persistenceProvider: "json",
      }),
      persistence: new JSONPersistence(),
      providerName: "json",
      logger: false,
    });
    open.push(app);
    return { response: await app.inject({ method: "GET", url: "/nolan" }), token };
  }

  it("serves the page on loopback with the HUD's strict policy and no token", async () => {
    const { response, token } = await get("127.0.0.1");
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers["content-type"]), /text\/html/);
    assert.match(String(response.headers["content-security-policy"]), /default-src 'none'/);
    assert.match(String(response.headers["content-security-policy"]), /connect-src 'self'/);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.body.includes(token), false);
  });

  it("is not served on any other bind", async () => {
    assert.equal((await get("0.0.0.0")).response.statusCode, 404);
  });
});
