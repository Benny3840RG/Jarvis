import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bundleHud } from "../src/mcp/hud/bundle.mjs";
import { MEASUREMENT_CHECKLIST, PHOTO_QUOTE_LIMITS } from "../src/quotes/photoQuoteDraft.js";

const widget = bundleHud();
const helpers = widget.match(
  /(const PHOTO_QUOTE_MAX_PHOTOS[\s\S]*?function photoQuoteProblem\(status, type\) \{[\s\S]*?\n {8}\})/,
)?.[1];

type Section = { title: string; items: { text: string; tag?: string }[] };
type Api = {
  PHOTO_QUOTE_MAX_PHOTOS: number;
  PHOTO_QUOTE_MAX_BASE64: number;
  PHOTO_QUOTE_SHRINK_STEPS: [number, number][];
  photoQuoteFit(width: number, height: number, maxEdge: number): { width: number; height: number };
  photoQuoteBase64(dataUrl: string): { mediaType: string; data: string } | null;
  photoQuoteSections(draft: unknown): Section[];
  photoQuoteProblem(status: number, type: string): string;
  photoQuoteOpenProblem(name: string, type: string, size?: number, reason?: string): string;
};

function load(): Api {
  assert.ok(helpers, "quote-from-photos helpers not found in the bundled HUD");
  return new Function(
    `${helpers}\nreturn { PHOTO_QUOTE_MAX_PHOTOS, PHOTO_QUOTE_MAX_BASE64, PHOTO_QUOTE_SHRINK_STEPS, photoQuoteFit, photoQuoteBase64, photoQuoteSections, photoQuoteProblem, photoQuoteOpenProblem };`,
  )() as Api;
}

const draft = {
  status: "draft-needs-site-measurements",
  notice: "Scope suggestions only. Quantities are not measured from photos.",
  photoCount: 2,
  photoSummaries: [{ photo: 1, description: "Rear courtyard." }],
  observations: [
    {
      category: "access",
      finding: "Side gate looks narrow.",
      photos: [2],
      certainty: "needs-site-check",
    },
    {
      category: "existing-surface",
      finding: "Cracked slab.",
      photos: [1, 2],
      certainty: "visible",
    },
  ],
  suggestedScope: ["Break out the slab."],
  questionsForClient: ["Is the gate removable?"],
  photoLimitations: ["Fence line not shown."],
  measurementsRequired: MEASUREMENT_CHECKLIST,
};

describe("HUD quote from photos", () => {
  it("matches the API's photo limits", () => {
    const api = load();
    assert.equal(api.PHOTO_QUOTE_MAX_PHOTOS, PHOTO_QUOTE_LIMITS.maxPhotos);
    assert.equal(api.PHOTO_QUOTE_MAX_BASE64, PHOTO_QUOTE_LIMITS.maxPhotoBase64Chars);
  });

  it("shrinks the long edge to the limit and never enlarges", () => {
    const api = load();
    assert.deepEqual(api.photoQuoteFit(4032, 3024, 1280), { width: 1280, height: 960 });
    assert.deepEqual(api.photoQuoteFit(3024, 4032, 1280), { width: 960, height: 1280 });
    assert.deepEqual(api.photoQuoteFit(800, 600, 1280), { width: 800, height: 600 });
  });

  it("splits a JPEG data URL and rejects anything else", () => {
    const api = load();
    assert.deepEqual(api.photoQuoteBase64("data:image/jpeg;base64,/9j/4AAQ"), {
      mediaType: "image/jpeg",
      data: "/9j/4AAQ",
    });
    assert.equal(api.photoQuoteBase64("data:image/png;base64,iVBO"), null);
    assert.equal(api.photoQuoteBase64("not a data url"), null);
  });

  it("orders the draft as checklist first, then findings with photo and certainty", () => {
    const api = load();
    const sections = api.photoQuoteSections(draft);
    assert.deepEqual(
      sections.map((section) => section.title),
      [
        "Measure on site",
        "Seen in the photos",
        "Suggested scope",
        "Ask the client",
        "Not shown in the photos",
      ],
    );
    assert.equal(sections[0]!.items.length, MEASUREMENT_CHECKLIST.length);
    assert.match(sections[0]!.items[0]!.text, /Full paved area/);
    assert.deepEqual(sections[1]!.items[0], {
      text: "Side gate looks narrow. (photo 2)",
      tag: "check on site",
    });
    assert.deepEqual(sections[1]!.items[1], {
      text: "Cracked slab. (photos 1, 2)",
      tag: "visible",
    });
  });

  it("drops empty sections but always keeps the measurement checklist", () => {
    const api = load();
    const sections = api.photoQuoteSections({
      ...draft,
      observations: [],
      suggestedScope: [],
      questionsForClient: [],
      photoLimitations: [],
    });
    assert.deepEqual(
      sections.map((section) => section.title),
      ["Measure on site"],
    );
  });

  it("explains each failure in plain words", () => {
    const api = load();
    assert.match(
      api.photoQuoteProblem(503, "urn:jarvis:problem:photo-quote-unavailable"),
      /not switched on/i,
    );
    assert.match(api.photoQuoteProblem(503, "urn:jarvis:problem:photo-quote-refused"), /declined/i);
    assert.match(api.photoQuoteProblem(413, ""), /too large/i);
    assert.match(api.photoQuoteProblem(422, ""), /photos/i);
    assert.match(
      api.photoQuoteProblem(503, "urn:jarvis:problem:photo-quote-timeout"),
      /try again/i,
    );
  });

  it("names the photo it could not open, with iPhone steps for HEIC", () => {
    const api = load();
    const heic = api.photoQuoteOpenProblem("Backfill.heic", "");
    assert.match(heic, /Backfill\.heic/);
    assert.match(heic, /HEIC/);
    assert.match(heic, /Photos library/);
    assert.match(heic, /Most Compatible/);
    assert.match(api.photoQuoteOpenProblem("IMG_1.HEIF", ""), /HEIC/);
    assert.match(api.photoQuoteOpenProblem("photo", "image/heic"), /HEIC/);
    const other = api.photoQuoteOpenProblem("site.png", "image/png");
    assert.match(other, /site\.png/);
    assert.doesNotMatch(other, /HEIC/);
  });

  it("says when the phone handed over an empty photo, and shows size and type otherwise", () => {
    const api = load();
    const empty = api.photoQuoteOpenProblem("IMG_1756.jpeg", "image/jpeg", 0);
    assert.match(empty, /IMG_1756\.jpeg/);
    assert.match(empty, /empty/);
    assert.match(empty, /iCloud/);
    const failed = api.photoQuoteOpenProblem("IMG_1756.jpeg", "image/jpeg", 3_456_789);
    assert.match(failed, /3\.3 MB, image\/jpeg/);
    assert.match(api.photoQuoteOpenProblem("x.jpg", "", 2048), /2 KB, unknown type/);
  });

  it("keeps shrinking a detailed photo until it fits, never growing between steps", () => {
    const api = load();
    const steps = api.PHOTO_QUOTE_SHRINK_STEPS;
    assert.deepEqual(steps[0], [1280, 0.82]);
    for (let i = 1; i < steps.length; i++) {
      const [edge, quality] = steps[i];
      const [prevEdge, prevQuality] = steps[i - 1];
      assert.ok(
        edge < prevEdge || (edge === prevEdge && quality < prevQuality),
        `step ${i} must be smaller`,
      );
    }
    // Benny's phone: a 4032x2268 gravel photo was 750 KB of base64 at 1280 px, q0.82.
    // A quarter of the pixels at a lower quality is the floor before giving up.
    const [lastEdge, lastQuality] = steps[steps.length - 1];
    assert.ok(lastEdge <= 640 && lastQuality <= 0.5);
  });

  it("says a photo was too detailed to shrink, instead of that it could not be opened", () => {
    const api = load();
    const message = api.photoQuoteOpenProblem(
      "IMG_1756.jpeg",
      "image/jpeg",
      4_618_067,
      "too-large",
    );
    assert.match(message, /IMG_1756\.jpeg/);
    assert.match(message, /too detailed/);
    assert.doesNotMatch(message, /could not open/);
  });

  it("has the panel, hidden until the browser HUD shows it, with a photo picker", () => {
    assert.match(widget, /id="photo-quote" hidden/);
    assert.match(
      widget,
      /id="photo-quote-files"[^>]*type="file"[^>]*accept="image\/\*"[^>]*multiple/,
    );
    assert.match(widget, /id="photo-quote-submit"/);
  });

  it("puts a Quote from photos button on the Today screen, hidden until the browser HUD shows it", () => {
    assert.match(widget, /<button[^>]*id="today-photo-quote"[^>]*hidden/);
  });

  it("renders model text with text nodes, never innerHTML", () => {
    const piece = widget.match(/function renderPhotoQuoteDraft[\s\S]*?\n {8}\}/)?.[0];
    assert.ok(piece, "renderPhotoQuoteDraft not found");
    assert.doesNotMatch(piece, /innerHTML/);
  });
});

describe("HUD quote from photos: stale answers", () => {
  type Fake = Record<string, unknown> & {
    textContent?: string;
    hidden?: boolean;
    disabled?: boolean;
    files?: unknown[];
    value?: string;
    listeners: Record<string, (event: unknown) => void>;
    children: unknown[];
  };
  function element(extra: Partial<Fake> = {}): Fake {
    const el: Fake = {
      listeners: {},
      children: [],
      dataset: {},
      ...extra,
    };
    el.addEventListener = (name: string, fn: (event: unknown) => void) => {
      el.listeners[name] = fn;
    };
    el.append = (...nodes: unknown[]) => el.children.push(...nodes);
    el.replaceChildren = () => {
      el.children = [];
    };
    return el;
  }

  function harness() {
    const piece = widget.match(
      /( {8}\/\/ Quote from photos \(#949\)[\s\S]*?function bindPhotoQuote\(\) \{[\s\S]*?\n {8}\})/,
    )?.[1];
    assert.ok(piece, "quote-from-photos piece not found");
    const els: Record<string, Fake> = {
      "photo-quote": element({ hidden: true }),
      "photo-quote-files": element({ files: [{ name: "a.jpg" }] }),
      "photo-quote-form": element(),
      "photo-quote-notes": element({ value: "" }),
      "photo-quote-submit": element({ disabled: true }),
      "photo-quote-status": element({ textContent: "" }),
      "photo-quote-result": element({ hidden: true }),
      "today-photo-quote": element({ hidden: true }),
    };
    const views: string[] = [];
    const started: unknown[] = [];
    let scrolled = 0;
    els["photo-quote"]!.scrollIntoView = () => {
      scrolled += 1;
    };
    const pending: ((value: unknown) => void)[] = [];
    const env = {
      byId: (id: string) => els[id] ?? null,
      text: (el: Fake | null, value: unknown) => {
        if (el) el.textContent = value == null ? "" : String(value);
      },
      document: { createElement: () => element() },
      location: { pathname: "/hud" },
      fetch: () => new Promise((resolve) => pending.push(resolve)),
      activateNamedView: (name: string) => views.push(name),
      startQuoteFromPhotoDraft: (value: unknown) => started.push(value),
    };
    const api = new Function(
      ...Object.keys(env),
      `${piece}\nphotoQuoteShrink = async () => ({ mediaType: "image/jpeg", data: "/9j/" });\nbindPhotoQuote();\nreturn { draftPhotoQuote };`,
    )(...Object.values(env)) as { draftPhotoQuote(): Promise<void> };
    const answer = () =>
      pending.shift()!({ ok: true, status: 200, json: async () => ({ data: draft }) });
    return { els, api, pending, answer, views, started, scrolled: () => scrolled };
  }

  it("the Today button opens Operations at the photo panel", () => {
    const { els, views, scrolled } = harness();
    assert.equal(els["today-photo-quote"]!.hidden, false);
    els["today-photo-quote"]!.listeners.click!({});
    assert.deepEqual(views, ["operations"]);
    assert.equal(scrolled(), 1);
  });

  it("ignores an answer for photos that were swapped while it was being drafted", async () => {
    const { els, api, pending, answer } = harness();
    const running = api.draftPhotoQuote();
    while (!pending.length) await new Promise((resolve) => setImmediate(resolve));
    els["photo-quote-files"]!.files = [{ name: "b.jpg" }, { name: "c.jpg" }];
    els["photo-quote-files"]!.listeners.change!({});
    answer();
    await running;
    assert.equal(els["photo-quote-result"]!.hidden, true);
    assert.equal(els["photo-quote-status"]!.textContent, "2 photos ready.");
  });

  it("offers to start a quote from the draft's scope", async () => {
    const { els, api, pending, answer, started } = harness();
    const running = api.draftPhotoQuote();
    while (!pending.length) await new Promise((resolve) => setImmediate(resolve));
    answer();
    await running;
    const button = (els["photo-quote-result"]!.children as Fake[]).find(
      (child) => child.textContent === "START A QUOTE FROM THIS",
    );
    assert.ok(button, "start-a-quote button not shown");
    button.listeners.click!({});
    assert.equal(started.length, 1);
    assert.deepEqual(
      (started[0] as { suggestedScope: string[] }).suggestedScope,
      draft.suggestedScope,
    );
  });

  it("clears a shown draft as soon as the selection changes", async () => {
    const { els, api, pending, answer } = harness();
    const running = api.draftPhotoQuote();
    while (!pending.length) await new Promise((resolve) => setImmediate(resolve));
    answer();
    await running;
    assert.equal(els["photo-quote-result"]!.hidden, false);
    els["photo-quote-files"]!.listeners.change!({});
    assert.equal(els["photo-quote-result"]!.hidden, true);
    assert.equal(els["photo-quote-result"]!.children.length, 0);
  });
});
