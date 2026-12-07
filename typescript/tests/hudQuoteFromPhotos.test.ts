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
  photoQuoteFit(width: number, height: number, maxEdge: number): { width: number; height: number };
  photoQuoteBase64(dataUrl: string): { mediaType: string; data: string } | null;
  photoQuoteSections(draft: unknown): Section[];
  photoQuoteProblem(status: number, type: string): string;
};

function load(): Api {
  assert.ok(helpers, "quote-from-photos helpers not found in the bundled HUD");
  return new Function(
    `${helpers}\nreturn { PHOTO_QUOTE_MAX_PHOTOS, PHOTO_QUOTE_MAX_BASE64, photoQuoteFit, photoQuoteBase64, photoQuoteSections, photoQuoteProblem };`,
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

  it("has the panel, hidden until the browser HUD shows it, with a photo picker", () => {
    assert.match(widget, /id="photo-quote" hidden/);
    assert.match(
      widget,
      /id="photo-quote-files"[^>]*type="file"[^>]*accept="image\/\*"[^>]*multiple/,
    );
    assert.match(widget, /id="photo-quote-submit"/);
  });

  it("renders model text with text nodes, never innerHTML", () => {
    const piece = widget.match(/function renderPhotoQuoteDraft[\s\S]*?\n {8}\}/)?.[0];
    assert.ok(piece, "renderPhotoQuoteDraft not found");
    assert.doesNotMatch(piece, /innerHTML/);
  });
});
