/**
 * Quote from photos (#949).
 *
 * Photos are evidence for a quote's scope, never for its measurements: one
 * picture cannot give reliable square metres (perspective, lens distortion and
 * uneven ground all skew it). So the model only reports what is visible, each
 * finding tied to the photo it came from, and every draft carries the fixed
 * checklist of measurements to take on site. No schema in this module has a
 * field that can hold a dimension or a price.
 */
import { z } from "zod";

export const PHOTO_QUOTE_LIMITS = Object.freeze({
  maxPhotos: 4,
  /**
   * Per-photo base64 length. Four photos plus JSON overhead stay under the
   * HTTP adapter's existing 1 MiB body limit; the device resizes to fit.
   */
  maxPhotoBase64Chars: 240_000,
  maxNotesChars: 2_000,
});

export const PHOTO_MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type PhotoMediaType = (typeof PHOTO_MEDIA_TYPES)[number];

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function hasSignature(mediaType: PhotoMediaType, data: string): boolean {
  const head = Buffer.from(data.slice(0, 16), "base64");
  switch (mediaType) {
    case "image/jpeg":
      return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case "image/png":
      return (
        head.length >= 8 &&
        head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      );
    case "image/webp":
      return (
        head.length >= 12 &&
        head.subarray(0, 4).toString("latin1") === "RIFF" &&
        head.subarray(8, 12).toString("latin1") === "WEBP"
      );
  }
}

const photoSchema = z
  .object({
    mediaType: z.enum(PHOTO_MEDIA_TYPES),
    data: z
      .string()
      .min(4)
      .max(PHOTO_QUOTE_LIMITS.maxPhotoBase64Chars)
      .refine((value) => value.length % 4 === 0 && BASE64.test(value), {
        message: "data must be standard base64 without line breaks",
      }),
  })
  .strict()
  .refine((photo) => hasSignature(photo.mediaType, photo.data), {
    message: "data does not match the declared mediaType",
  });

const requestSchema = z
  .object({
    photos: z.array(photoSchema).min(1).max(PHOTO_QUOTE_LIMITS.maxPhotos),
    notes: z.string().trim().min(1).max(PHOTO_QUOTE_LIMITS.maxNotesChars).optional(),
  })
  .strict();

export type PhotoQuoteDraftRequest = z.infer<typeof requestSchema>;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; detail: string };

export function parsePhotoQuoteDraftRequest(body: unknown): ParseResult<PhotoQuoteDraftRequest> {
  const parsed = requestSchema.safeParse(body);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issue = parsed.error.issues[0];
  const path = issue?.path.length ? issue.path.join(".") : "body";
  return { ok: false, detail: `${path}: ${issue?.message ?? "invalid request"}` };
}

export const OBSERVATION_CATEGORIES = [
  "existing-surface",
  "access",
  "drainage-and-fall",
  "retained-features",
  "services",
  "ground-and-base",
  "edges-and-boundaries",
  "risk",
  "other",
] as const;

const text = (max: number) => z.string().trim().min(1).max(max);
const photoRefs = z.array(z.number().int().min(1).max(PHOTO_QUOTE_LIMITS.maxPhotos)).min(1).max(4);

/** What the vision model may return. Strict: an extra key (say, an area) fails. */
export const photoObservationsSchema = z
  .object({
    photoSummaries: z
      .array(z.object({ photo: photoRefs.element, description: text(400) }).strict())
      .max(PHOTO_QUOTE_LIMITS.maxPhotos),
    observations: z
      .array(
        z
          .object({
            category: z.enum(OBSERVATION_CATEGORIES),
            finding: text(400),
            photos: photoRefs,
            certainty: z.enum(["visible", "needs-site-check"]),
          })
          .strict(),
      )
      .max(30),
    suggestedScope: z.array(text(300)).max(15),
    questionsForClient: z.array(text(300)).max(10),
    photoLimitations: z.array(text(300)).max(10),
  })
  .strict();

export type PhotoObservations = z.infer<typeof photoObservationsSchema>;

/** JSON schema handed to the model's structured output; mirrors the Zod schema above. */
export const PHOTO_OBSERVATIONS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "photoSummaries",
    "observations",
    "suggestedScope",
    "questionsForClient",
    "photoLimitations",
  ],
  properties: {
    photoSummaries: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["photo", "description"],
        properties: { photo: { type: "integer" }, description: { type: "string" } },
      },
    },
    observations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["category", "finding", "photos", "certainty"],
        properties: {
          category: { type: "string", enum: [...OBSERVATION_CATEGORIES] },
          finding: { type: "string" },
          photos: { type: "array", items: { type: "integer" } },
          certainty: { type: "string", enum: ["visible", "needs-site-check"] },
        },
      },
    },
    suggestedScope: { type: "array", items: { type: "string" } },
    questionsForClient: { type: "array", items: { type: "string" } },
    photoLimitations: { type: "array", items: { type: "string" } },
  },
} as const;

export type MeasurementItem = Readonly<{ id: string; label: string; how: string }>;

/** Fixed on-site checklist. Matches the measured inputs `PavingJobInput` needs. */
export const MEASUREMENT_CHECKLIST: readonly MeasurementItem[] = Object.freeze([
  {
    id: "full-area-m2",
    label: "Full paved area (m²)",
    how: "Tape or laser each rectangle; sketch irregular shapes and split them.",
  },
  {
    id: "courtyard-area-m2",
    label: "Courtyard / option area (m²)",
    how: "Measure separately if it is priced as its own option.",
  },
  {
    id: "levels-and-fall",
    label: "Levels and drainage fall",
    how: "Level or laser from the house slab to the drainage point.",
  },
  {
    id: "excavation-depth",
    label: "Excavation depth",
    how: "Dig a test hole; confirm existing slab thickness and base.",
  },
  {
    id: "access-width",
    label: "Narrowest access width",
    how: "Measure gates and paths machinery or barrows must pass.",
  },
  {
    id: "services",
    label: "Underground services",
    how: "Request a Before You Dig Australia (BYDA) referral; mark visible pits and meters.",
  },
]);

export type PhotoQuoteDraft = Readonly<{
  status: "draft-needs-site-measurements";
  notice: string;
  photoCount: number;
  photoSummaries: PhotoObservations["photoSummaries"];
  observations: PhotoObservations["observations"];
  suggestedScope: string[];
  questionsForClient: string[];
  photoLimitations: string[];
  measurementsRequired: readonly MeasurementItem[];
}>;

export class PhotoReferenceError extends Error {}

export function buildPhotoQuoteDraft(
  observations: PhotoObservations,
  photoCount: number,
): PhotoQuoteDraft {
  const cited = [
    ...observations.photoSummaries.map((summary) => summary.photo),
    ...observations.observations.flatMap((observation) => observation.photos),
  ];
  const unknown = cited.find((photo) => photo > photoCount);
  if (unknown !== undefined) {
    throw new PhotoReferenceError(
      `Model cited photo ${unknown}, but only ${photoCount} were sent.`,
    );
  }
  return {
    status: "draft-needs-site-measurements",
    notice:
      "Scope suggestions only. Quantities are not measured from photos: take every listed " +
      "measurement on site before pricing, then create the quote with the measured values.",
    photoCount,
    photoSummaries: observations.photoSummaries,
    observations: observations.observations,
    suggestedScope: observations.suggestedScope,
    questionsForClient: observations.questionsForClient,
    photoLimitations: observations.photoLimitations,
    measurementsRequired: MEASUREMENT_CHECKLIST,
  };
}
