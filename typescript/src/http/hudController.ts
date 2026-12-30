import { readFileSync } from "node:fs";

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Logger,
  Optional,
  Post,
  Res,
} from "@nestjs/common";
import type { FastifyReply } from "fastify";

import type { ToolActionService } from "../actions/toolActions.js";
import type { AssetStore } from "../assets/asset.js";
import type { DevelopmentLiveWorkSource } from "../development/liveWork.js";
import type { EnquiryStore } from "../enquiries/enquiry.js";
import type { ErrandStore } from "../errands/errand.js";
import type { InvoiceStore } from "../invoices/invoice.js";
import type { ActivityEventReader } from "../operations/activityTimeline.js";
import type { PersistenceProvider } from "../persistence/persistence.js";
import type { ProjectStore } from "../projects/project.js";
import type { QuoteStore } from "../quotes/quote.js";
import type { QuoteDeliveryRepository } from "../quotes/quoteDeliveryRepository.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import type { CredentialsRuntime } from "../settings/credentialsStatus.js";
import type { HttpAppConfig } from "./config.js";
import type { LimitsReader } from "../settings/limits/liveLimits.js";
import { readHudSnapshot } from "./hudSnapshot.js";
import { LocalLoopbackRoute } from "./localLoopbackRoute.js";
import { createElevenLabsSpeechFromEnv, type NolanSpeech } from "../voice/elevenLabsSpeech.js";
import {
  createElevenLabsTranscriptionFromEnv,
  type NolanTranscription,
} from "../voice/elevenLabsTranscription.js";
import { guardedGitHubFetch } from "../development/githubReadEgress.js";
import {
  cachedReader,
  DEVELOPMENT_STATUS_TTL_MS,
  HUD_GITHUB_REPOSITORY,
  createGitHubReadCache,
  readDevelopmentStatus,
} from "./developmentStatus.js";
import { nodeHostTelemetryDeps, readHostTelemetry } from "./hostTelemetry.js";
import {
  NETWORK_TELEMETRY_TTL_MS,
  nodeNetworkTelemetryDeps,
  readNetworkTelemetry,
} from "./networkTelemetry.js";
import type { WorkbenchService } from "../workbench/workbenchService.js";
import { JarvisProblem } from "./problemDetails.js";
import { PublicRoute } from "./publicRoute.js";
import { SystemStatusService } from "./systemStatusService.js";
import {
  HTTP_ACTIVITY_EVENTS,
  HTTP_APP_CONFIG,
  HTTP_ASSET_STORE,
  HTTP_CREDENTIALS,
  HTTP_DEVELOPMENT_LIVE_WORK,
  HTTP_LIMITS,
  HTTP_WORKBENCH,
  HTTP_ENQUIRY_STORE,
  HTTP_ERRAND_STORE,
  HTTP_INVOICE_STORE,
  HTTP_PERSISTENCE,
  HTTP_PROJECT_STORE,
  HTTP_QUOTE_DELIVERY_REPOSITORY,
  HTTP_QUOTE_REPOSITORY,
  HTTP_QUOTE_STORE,
  HTTP_TOOL_ACTIONS,
} from "./tokens.js";
import { bundleHud, bundleSwarm } from "../mcp/hud/bundle.mjs";

const HUD_HTML = bundleHud();
const SWARM_HTML = bundleSwarm();
// The iPhone Home Screen icon (owner request, 5 Dec 2026). Read once at start-up.
const HUD_ICON = readFileSync(new URL("../mcp/assets/nolan-icon.png", import.meta.url));

// media-src blob: lets the page play NOLAN's ElevenLabs reply, fetched same-origin and played from a blob URL.
const HUD_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: 'self'; font-src data:; media-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'";

function speechProblem(status: number, slug: string, detail: string): JarvisProblem {
  return new JarvisProblem(status, slug, "Speech Unavailable", detail);
}

function loopbackOnly(): JarvisProblem {
  return new JarvisProblem(
    404,
    "not-found",
    "Not Found",
    "The local HUD is only served on a loopback bind.",
  );
}

@Controller()
export class HudController {
  /** Cached per controller: GitHub is read at most every 5 minutes, the network every 15 s. */
  private readonly githubReadCache = createGitHubReadCache();
  private readonly developmentStatus = cachedReader(
    () =>
      readDevelopmentStatus({
        // Same egress guard as the GitHub read plane: fixed api.github.com origin, no redirects.
        fetch: (url, init) => guardedGitHubFetch(globalThis.fetch, url, init),
        repository: HUD_GITHUB_REPOSITORY,
        sourceVersion: this.config.sourceVersion,
        now: () => new Date(),
        cache: this.githubReadCache,
      }),
    DEVELOPMENT_STATUS_TTL_MS,
  );
  private readonly networkTelemetry = cachedReader(
    () => readNetworkTelemetry(nodeNetworkTelemetryDeps()),
    NETWORK_TELEMETRY_TTL_MS,
  );

  constructor(
    @Inject(HTTP_CREDENTIALS) private readonly credentials: CredentialsRuntime,
    @Inject(SystemStatusService) private readonly status: SystemStatusService,
    @Inject(HTTP_PERSISTENCE) private readonly persistence: PersistenceProvider,
    @Inject(HTTP_APP_CONFIG) private readonly config: HttpAppConfig,
    @Inject(HTTP_PROJECT_STORE) private readonly projects: ProjectStore,
    @Inject(HTTP_QUOTE_STORE) private readonly quotes: QuoteStore,
    @Inject(HTTP_ASSET_STORE) private readonly assets: AssetStore,
    @Inject(HTTP_ENQUIRY_STORE) private readonly enquiries: EnquiryStore,
    @Inject(HTTP_INVOICE_STORE) private readonly invoices: InvoiceStore,
    @Inject(HTTP_ERRAND_STORE) private readonly errands: ErrandStore,
    @Inject(HTTP_QUOTE_REPOSITORY) private readonly quoteRepository: QuoteRepository | null,
    @Inject(HTTP_QUOTE_DELIVERY_REPOSITORY)
    private readonly quoteDeliveries: QuoteDeliveryRepository | null,
    @Inject(HTTP_ACTIVITY_EVENTS) private readonly activity: ActivityEventReader | null,
    @Inject(HTTP_DEVELOPMENT_LIVE_WORK)
    private readonly liveWork: DevelopmentLiveWorkSource | null,
    @Optional()
    @Inject(HTTP_TOOL_ACTIONS)
    private readonly toolActions?: ToolActionService | null,
    @Optional()
    @Inject(HTTP_LIMITS)
    private readonly limits?: LimitsReader,
    @Optional()
    @Inject(HTTP_WORKBENCH)
    private readonly workbench?: WorkbenchService | null,
  ) {}

  @PublicRoute()
  @Get("hud")
  @Header("Referrer-Policy", "no-referrer")
  page(@Res({ passthrough: true }) reply: FastifyReply): string {
    if (!this.credentials.serveLocalPage) throw loopbackOnly();
    reply.header("Content-Type", "text/html; charset=utf-8");
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Security-Policy", HUD_CSP);
    return HUD_HTML;
  }

  /** NOLAN as a swarm over the harbour (owner request, 26 Dec 2026). Same voice, same limits as /hud. */
  @PublicRoute()
  @Get("nolan")
  @Header("Referrer-Policy", "no-referrer")
  swarm(@Res({ passthrough: true }) reply: FastifyReply): string {
    if (!this.credentials.serveLocalPage) throw loopbackOnly();
    reply.header("Content-Type", "text/html; charset=utf-8");
    reply.header("Cache-Control", "no-store");
    reply.header("Content-Security-Policy", HUD_CSP);
    return SWARM_HTML;
  }

  @PublicRoute()
  @Get("hud/icon.png")
  @Header("Referrer-Policy", "no-referrer")
  icon(@Res({ passthrough: true }) reply: FastifyReply): Buffer {
    if (!this.credentials.serveLocalPage) throw loopbackOnly();
    reply.header("Content-Type", "image/png");
    reply.header("Cache-Control", "public, max-age=86400");
    reply.header("X-Content-Type-Options", "nosniff");
    return HUD_ICON;
  }

  @PublicRoute()
  @Get("api/v1/hud/snapshot")
  @Header("Referrer-Policy", "no-referrer")
  @Header("Cache-Control", "no-store")
  async snapshot(): Promise<Awaited<ReturnType<typeof readHudSnapshot>>> {
    if (!this.credentials.serveLocalPage) throw loopbackOnly();
    return readHudSnapshot({
      status: this.status,
      persistence: this.persistence,
      config: this.config,
      projects: this.projects,
      quotes: this.quotes,
      assets: this.assets,
      enquiries: this.enquiries,
      invoices: this.invoices,
      errands: this.errands,
      quoteRepository: this.quoteRepository,
      quoteDeliveryRepository: this.quoteDeliveries,
      activity: this.activity,
      liveWork: this.liveWork,
      credentials: this.credentials,
      toolActions: this.toolActions ?? null,
      limits: this.limits ?? null,
      host: () => readHostTelemetry(nodeHostTelemetryDeps()),
      development: this.developmentStatus,
      network: this.networkTelemetry,
      workbench: this.workbench ? () => (this.workbench as WorkbenchService).view() : null,
    });
  }

  /** ElevenLabs voice for NOLAN; null when no key or voice id is configured. */
  private readonly speech: NolanSpeech | null = createElevenLabsSpeechFromEnv();

  /**
   * NOLAN's spoken reply as MP3, in the configured ElevenLabs voice (owner
   * request, 2 Dec 2026). The HUD posts the text it is about to speak; with no
   * voice configured this answers 503 and the page keeps the browser voice.
   * Loopback and same-origin only, like the HUD's other buttons.
   */
  @LocalLoopbackRoute()
  @Post("api/v1/hud/speech")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async speak(
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Buffer> {
    if (!this.credentials.serveLocalPage) throw loopbackOnly();
    if (!this.speech) {
      throw speechProblem(503, "speech-not-configured", "No ElevenLabs voice is configured.");
    }
    const text =
      body && typeof body === "object" && typeof (body as { text?: unknown }).text === "string"
        ? (body as { text: string }).text
        : null;
    if (text === null) throw speechProblem(400, "invalid-speech-request", "Send { text }.");
    const result = await this.speech.synthesize(text);
    if (!result.ok) {
      if (result.reason === "empty" || result.reason === "too-long") {
        throw speechProblem(400, "invalid-speech-request", `The text is ${result.reason}.`);
      }
      if (result.reason === "rate-limited") {
        throw speechProblem(429, "speech-rate-limited", "The hourly speech limit is reached.");
      }
      throw speechProblem(502, "speech-provider-failed", "ElevenLabs did not return audio.");
    }
    reply.header("Content-Type", result.contentType);
    reply.header("X-Nolan-Voice", "elevenlabs");
    return result.audio;
  }

  private readonly logger = new Logger("PhoneVoice");
  private readonly transcription: NolanTranscription | null =
    createElevenLabsTranscriptionFromEnv();

  /**
   * One spoken sentence recorded by the phone HUD, as text (owner request,
   * 25 Dec 2026). The text goes back to the page, which sends it on exactly as
   * it would its own speech recognition; nothing is acted on here. The log
   * holds lengths and outcomes, never what was said.
   */
  @LocalLoopbackRoute()
  @Post("api/v1/hud/transcribe")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async transcribe(@Body() body: unknown): Promise<{ text: string }> {
    if (!this.credentials.serveLocalPage) throw loopbackOnly();
    if (!this.transcription) {
      throw speechProblem(503, "transcription-not-configured", "No ElevenLabs key is configured.");
    }
    if (!Buffer.isBuffer(body)) {
      throw speechProblem(400, "invalid-recording", "Send a WAV recording as audio/wav.");
    }
    const startedAt = Date.now();
    const result = await this.transcription.transcribe(body);
    if (!result.ok) {
      this.logger.warn(`Transcription failed: ${result.reason} ${result.status ?? ""}`.trim());
      if (result.reason === "not-a-recording") {
        throw speechProblem(400, "invalid-recording", "Send up to 25 seconds of 16-bit mono WAV.");
      }
      if (result.reason === "rate-limited") {
        throw speechProblem(429, "transcription-rate-limited", "The hourly limit is reached.");
      }
      throw speechProblem(502, "transcription-provider-failed", "ElevenLabs returned no text.");
    }
    this.logger.log(
      `Heard ${result.seconds.toFixed(1)} s, ${result.text.length} characters, in ${Date.now() - startedAt} ms`,
    );
    return { text: result.text };
  }
}
