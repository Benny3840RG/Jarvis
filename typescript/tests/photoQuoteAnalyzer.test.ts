import assert from "node:assert/strict";
import { describe, it } from "node:test";

import Anthropic from "@anthropic-ai/sdk";

import {
  createAnthropicPhotoQuoteAnalyzer,
  resolvePhotoQuoteConfig,
  type PhotoQuoteMessages,
} from "../src/quotes/photoQuoteAnalyzer.js";
import type { PhotoQuoteDraftRequest } from "../src/quotes/photoQuoteDraft.js";

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64");
const request: PhotoQuoteDraftRequest = {
  photos: [{ mediaType: "image/jpeg", data: jpeg }],
  notes: "Front path",
};

const goodOutput = {
  photoSummaries: [{ photo: 1, description: "Front path of broken pavers." }],
  observations: [
    {
      category: "existing-surface",
      finding: "Clay pavers lifted by a tree root.",
      photos: [1],
      certainty: "visible",
    },
  ],
  suggestedScope: ["Lift and relay the front path."],
  questionsForClient: [],
  photoLimitations: ["The far end of the path is out of frame."],
};

function textBlock(text: string) {
  return { type: "text" as const, text, citations: null };
}

type Call = Parameters<PhotoQuoteMessages["create"]>;

function fake(
  response: Awaited<ReturnType<PhotoQuoteMessages["create"]>> | Error,
  calls: Call[] = [],
): PhotoQuoteMessages {
  return {
    async create(...args) {
      calls.push(args);
      if (response instanceof Error) throw response;
      return response;
    },
  };
}

const config = { model: "claude-opus-5-5", timeoutMs: 60_000, apiKey: "test" };

describe("createAnthropicPhotoQuoteAnalyzer", () => {
  it("sends every photo as an image block with the notes, and builds the draft", async () => {
    const calls: Call[] = [];
    const analyzer = createAnthropicPhotoQuoteAnalyzer(config, {
      client: fake(
        { stop_reason: "end_turn", content: [textBlock(JSON.stringify(goodOutput))] },
        calls,
      ),
    });
    const result = await analyzer.analyze(request);
    assert.equal(result.status, "drafted");
    if (result.status === "drafted") {
      assert.equal(result.draft.observations.length, 1);
      assert.ok(result.draft.measurementsRequired.length > 0);
    }
    const params = calls[0]![0];
    assert.equal(params.model, "claude-opus-5-5");
    assert.equal(params.output_config?.format?.type, "json_schema");
    const content = params.messages[0]!.content;
    assert.ok(Array.isArray(content));
    const images = content.filter((block) => block.type === "image");
    assert.equal(images.length, 1);
    const texts = content.filter((block) => block.type === "text");
    assert.ok(texts.some((block) => block.type === "text" && block.text.includes("Front path")));
    assert.match(String(params.system), /never estimate|do not estimate/i);
  });

  it("returns unavailable on refusal or max_tokens without reading content", async () => {
    for (const stop_reason of ["refusal", "max_tokens"] as const) {
      const analyzer = createAnthropicPhotoQuoteAnalyzer(config, {
        client: fake({ stop_reason, content: [textBlock(JSON.stringify(goodOutput))] }),
      });
      const result = await analyzer.analyze(request);
      assert.equal(result.status, "unavailable");
    }
  });

  it("rejects malformed or dimension-bearing model output", async () => {
    for (const text of ["not json", JSON.stringify({ ...goodOutput, areaSquareMetres: 30 })]) {
      const analyzer = createAnthropicPhotoQuoteAnalyzer(config, {
        client: fake({ stop_reason: "end_turn", content: [textBlock(text)] }),
      });
      const result = await analyzer.analyze(request);
      assert.deepEqual(result, { status: "unavailable", reason: "invalid-output" });
    }
  });

  it("rejects output citing photos that were not sent", async () => {
    const bad = {
      ...goodOutput,
      observations: [{ ...goodOutput.observations[0], photos: [3] }],
    };
    const analyzer = createAnthropicPhotoQuoteAnalyzer(config, {
      client: fake({ stop_reason: "end_turn", content: [textBlock(JSON.stringify(bad))] }),
    });
    assert.deepEqual(await analyzer.analyze(request), {
      status: "unavailable",
      reason: "invalid-output",
    });
  });

  it("maps provider errors to unavailable", async () => {
    const analyzer = createAnthropicPhotoQuoteAnalyzer(config, {
      client: fake(new Anthropic.APIConnectionTimeoutError()),
    });
    assert.deepEqual(await analyzer.analyze(request), { status: "unavailable", reason: "timeout" });
  });
});

describe("resolvePhotoQuoteConfig", () => {
  it("is disabled unless explicitly enabled with a credential", () => {
    assert.equal(resolvePhotoQuoteConfig({}), null);
    assert.equal(resolvePhotoQuoteConfig({ JARVIS_PHOTO_QUOTE_PROVIDER: "anthropic" }), null);
    assert.equal(
      resolvePhotoQuoteConfig({ JARVIS_PHOTO_QUOTE_PROVIDER: "other", ANTHROPIC_API_KEY: "k" }),
      null,
    );
  });

  it("defaults the model and accepts an override", () => {
    const env = { JARVIS_PHOTO_QUOTE_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" };
    assert.equal(resolvePhotoQuoteConfig(env)?.model, "claude-opus-5-5");
    assert.equal(
      resolvePhotoQuoteConfig({ ...env, JARVIS_PHOTO_QUOTE_MODEL: "claude-sonnet-5-5" })?.model,
      "claude-sonnet-5-5",
    );
  });
});
