import { Body, Controller, HttpCode, Inject, Post, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";

import type { PhotoQuoteAnalyzer } from "../quotes/photoQuoteAnalyzer.js";
import { parsePhotoQuoteDraftRequest, type PhotoQuoteDraft } from "../quotes/photoQuoteDraft.js";
import { LocalLoopbackRoute } from "./localLoopbackRoute.js";
import { JarvisProblem } from "./problemDetails.js";
import { HTTP_PHOTO_QUOTE_ANALYZER } from "./tokens.js";

function clientAbortSignal(request: FastifyRequest): AbortSignal {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  request.raw.once("aborted", abort);
  request.raw.socket.once("close", abort);
  return controller.signal;
}

/**
 * Quote from photos (#949). Read-only: photos are analysed in memory and
 * discarded; no quote is created. The measured values go into createQuote.
 */
@Controller("api/v1/quotes/photo-drafts")
export class PhotoQuoteDraftController {
  constructor(
    @Inject(HTTP_PHOTO_QUOTE_ANALYZER) private readonly analyzer: PhotoQuoteAnalyzer | null,
  ) {}

  // The browser HUD's DRAFT SCOPE button posts here without a token on a
  // loopback bind, like its other buttons (owner request, 7 Dec 2026).
  @LocalLoopbackRoute()
  @Post()
  @HttpCode(200)
  async draft(
    @Body() body: unknown,
    @Req() request: FastifyRequest,
  ): Promise<{ data: PhotoQuoteDraft }> {
    if (!this.analyzer) {
      throw new JarvisProblem(
        503,
        "photo-quote-unavailable",
        "Quote From Photos Unavailable",
        "The photo vision provider is not configured.",
      );
    }
    const parsed = parsePhotoQuoteDraftRequest(body);
    if (!parsed.ok) {
      throw new JarvisProblem(
        422,
        "invalid-photo-quote",
        "Invalid Photo Quote Request",
        parsed.detail,
      );
    }
    const result = await this.analyzer.analyze(parsed.value, clientAbortSignal(request));
    if (result.status === "unavailable") {
      throw new JarvisProblem(
        503,
        `photo-quote-${result.reason}`,
        "Quote From Photos Unavailable",
        "The photos could not be analysed. Nothing was drafted; try again or quote from site notes.",
      );
    }
    return { data: result.draft };
  }
}
