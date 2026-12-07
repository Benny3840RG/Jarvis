import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEASUREMENT_CHECKLIST,
  PHOTO_QUOTE_LIMITS,
  buildPhotoQuoteDraft,
  parsePhotoQuoteDraftRequest,
  photoObservationsSchema,
} from "../src/quotes/photoQuoteDraft.js";

const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString("base64");
const tinyPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");

function photo(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { mediaType: "image/jpeg", data: tinyJpeg, ...overrides };
}

describe("parsePhotoQuoteDraftRequest", () => {
  it("accepts one to four photos with optional notes", () => {
    const parsed = parsePhotoQuoteDraftRequest({
      photos: [photo(), photo({ mediaType: "image/png", data: tinyPng })],
      notes: "Back courtyard, client wants charcoal pavers",
    });
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.value.photos.length, 2);
      assert.equal(parsed.value.notes, "Back courtyard, client wants charcoal pavers");
    }
  });

  it("rejects no photos, too many photos and unknown fields", () => {
    assert.equal(parsePhotoQuoteDraftRequest({ photos: [] }).ok, false);
    const tooMany = Array.from({ length: PHOTO_QUOTE_LIMITS.maxPhotos + 1 }, () => photo());
    assert.equal(parsePhotoQuoteDraftRequest({ photos: tooMany }).ok, false);
    assert.equal(
      parsePhotoQuoteDraftRequest({ photos: [photo()], areaSquareMetres: 40 }).ok,
      false,
    );
  });

  it("rejects unsupported media types, non-base64 data and oversized photos", () => {
    assert.equal(
      parsePhotoQuoteDraftRequest({ photos: [photo({ mediaType: "image/gif" })] }).ok,
      false,
    );
    assert.equal(
      parsePhotoQuoteDraftRequest({ photos: [photo({ data: "not base64!!" })] }).ok,
      false,
    );
    const huge = "A".repeat(PHOTO_QUOTE_LIMITS.maxPhotoBase64Chars + 4);
    assert.equal(parsePhotoQuoteDraftRequest({ photos: [photo({ data: huge })] }).ok, false);
  });

  it("rejects data whose bytes do not match the declared media type", () => {
    const png = tinyPng;
    assert.equal(parsePhotoQuoteDraftRequest({ photos: [photo({ data: png })] }).ok, false);
    assert.equal(
      parsePhotoQuoteDraftRequest({ photos: [photo({ mediaType: "image/png", data: png })] }).ok,
      true,
    );
  });
});

const observations = {
  photoSummaries: [
    { photo: 1, description: "Rear courtyard with cracked concrete slab beside the house." },
    { photo: 2, description: "Side path, narrow gate to the street." },
  ],
  observations: [
    {
      category: "existing-surface",
      finding: "Cracked concrete slab covers most of the courtyard.",
      photos: [1],
      certainty: "visible",
    },
    {
      category: "access",
      finding: "Side gate looks narrow; a bobcat may not fit.",
      photos: [2],
      certainty: "needs-site-check",
    },
  ],
  suggestedScope: ["Break out and remove the existing concrete slab."],
  questionsForClient: ["Is the side gate removable?"],
  photoLimitations: ["No photo shows the back fence line."],
};

describe("photoObservationsSchema", () => {
  it("accepts well-formed model output", () => {
    assert.equal(photoObservationsSchema.safeParse(observations).success, true);
  });

  it("has no field that can carry a dimension", () => {
    const withArea = { ...observations, areaSquareMetres: 42 };
    assert.equal(photoObservationsSchema.safeParse(withArea).success, false);
  });

  it("rejects an observation that cites no photo", () => {
    const bad = {
      ...observations,
      observations: [{ ...observations.observations[0], photos: [] }],
    };
    assert.equal(photoObservationsSchema.safeParse(bad).success, false);
  });
});

describe("buildPhotoQuoteDraft", () => {
  it("rejects observations citing a photo that was not sent", () => {
    const parsed = photoObservationsSchema.parse(observations);
    assert.throws(() => buildPhotoQuoteDraft(parsed, 1), /photo 2/);
  });

  it("always returns the on-site measurement checklist and a draft-only status", () => {
    const draft = buildPhotoQuoteDraft(photoObservationsSchema.parse(observations), 2);
    assert.equal(draft.status, "draft-needs-site-measurements");
    assert.deepEqual(draft.measurementsRequired, MEASUREMENT_CHECKLIST);
    assert.ok(draft.measurementsRequired.some((m) => m.id === "full-area-m2"));
    assert.match(draft.notice, /not measured from photos/i);
    assert.equal(draft.observations.length, 2);
    assert.equal(draft.photoCount, 2);
  });

  it("never emits a numeric dimension in the draft", () => {
    const draft = buildPhotoQuoteDraft(photoObservationsSchema.parse(observations), 2);
    const json = JSON.stringify(draft);
    assert.doesNotMatch(json, /areaSquareMetres|squareMetres"\s*:\s*\d/);
  });
});
