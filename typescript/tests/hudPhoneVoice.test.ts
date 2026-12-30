import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";

const html = bundleHud();

describe("HUD everyday views on a phone", () => {
  it("hides the system chips on Voice, Task Board and Reminders as well as Today", () => {
    for (const view of ["today", "voice", "board", "reminders"]) {
      assert.match(
        html,
        new RegExp(`body\\[data-console-view="${view}"\\] \\.telemetry`),
        `${view} hides telemetry on a phone`,
      );
    }
  });

  it("shows spoken-reply problems but not routine voice diagnostics on a phone", () => {
    assert.match(
      html,
      /#voice-latency, #voice-output-status:not\(\[data-tone="warn"\]\) \{ display: none; \}/,
    );
  });

  it("explains the voice screen in plain words", () => {
    assert.match(html, /If I get it wrong, say “Nolan undo”\./);
    assert.match(html, /id="voice-result" data-tone="muted">Ready when you are\.</);
    assert.doesNotMatch(html, /fails closed\.<\/p>/);
  });
});

describe("HUD glass overlay on a phone", () => {
  it("drops the desktop CRT glass on a phone so cards do not sit in a second window", () => {
    const phone = html.slice(
      html.indexOf("@media (max-width: 760px)", html.indexOf(".rail-more {")),
    );
    assert.match(phone, /\.crt-glass \{ display: none; \}/);
  });
});

describe("HUD bottom bar on a phone", () => {
  const phoneCss = html.slice(html.indexOf("/* Phone: the same HUD, laid out for one hand"));

  it("keeps the phone-only controls off the desktop", () => {
    assert.match(phoneCss, /^\s*\.phone-mic, \.phone-settings \{ display: none; \}/m);
    assert.match(
      html,
      /<button class="rail-button phone-mic" type="button" id="phone-mic" aria-label="Talk to NOLAN">/,
    );
  });

  it("pins the section rail to the bottom with Talk in the middle", () => {
    assert.match(phoneCss, /@media \(max-width: 760px\)/);
    assert.match(phoneCss, /\.team-nav \{\s*position: fixed; left: 0; right: 0; bottom: 0;/);
    assert.match(phoneCss, /\.nav-stack > \.phone-mic \{ order: 3; \}/);
    assert.match(phoneCss, /env\(safe-area-inset-bottom\)/);
  });

  it("puts Settings inside More on a phone", () => {
    const more = html.slice(
      html.indexOf('id="rail-more"'),
      html.indexOf("</div>", html.indexOf('id="rail-more"')),
    );
    assert.match(more, /data-phone-view="settings"/);
  });

  it("starts or stops the microphone from the Talk button in the same tap", () => {
    assert.match(html, /byId\(micOn \? "voice-stop" : "voice-enable"\)/);
    assert.match(
      html,
      /document\.body\.dataset\.nolanMic = state\.micMuted \? "muted" : !state\.recognition \? "off" : /,
    );
  });

  it("opens from the Home Screen in Safari, where speech recognition works", () => {
    // iPhone speech recognition fails in a full-screen (standalone) Home
    // Screen web app, so the HUD must not ask to be one.
    assert.match(html, /viewport-fit=cover/);
    assert.doesNotMatch(html, /apple-mobile-web-app-capable/);
    assert.doesNotMatch(html, /name="mobile-web-app-capable"/);
    assert.match(html, /<meta name="apple-mobile-web-app-title" content="NOLAN" \/>/);
  });
});

describe("NOLAN's voice on an iPhone", () => {
  it("unlocks one audio player on the first tap and reuses it for every reply", () => {
    assert.match(html, /\["pointerdown", "touchend", "keydown"\]\.forEach/);
    assert.match(html, /var audio = nolanAudioPlayer\(\) \|\| new window\.Audio\(\);/);
    assert.match(html, /audio\.src = url;/);
    assert.doesNotMatch(html, /new window\.Audio\(url\)/);
  });

  it("plays the unlock clip from a blob, which the page's media-src allows", () => {
    assert.match(html, /var SILENT_CLIP = "data:audio\/mpeg;base64,[A-Za-z0-9+/=]+";/);
    assert.match(html, /player\.src = silentClip\(\);/);
  });

  it("falls back to the browser voice for one reply only when playback is refused", () => {
    assert.match(
      html,
      /error\.name === "NotAllowedError"\) \{ nolanPlayerUnlocked = false; useBrowser\(part\); \}\s+else fallBack\(part\);/,
    );
  });
});

describe("Approvals from the HUD", () => {
  it("lists Approvals under More with a live count, without adding a view", () => {
    const more = html.slice(
      html.indexOf('id="rail-more"'),
      html.indexOf("</div>", html.indexOf('id="rail-more"')),
    );
    assert.match(more, /<a class="rail-button rail-approvals" href="\/settings\/approvals">/);
    assert.match(more, /id="nav-approvals-count"/);
    assert.match(html, /text\(approvalsCount, waiting\)/);
  });
});
