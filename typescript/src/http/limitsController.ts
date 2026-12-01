import { Controller, Get, Header, Inject, Res } from "@nestjs/common";
import type { FastifyReply } from "fastify";

import { renderLimitsPage } from "../settings/limits/page.js";
import type { LimitsReader } from "../settings/limits/liveLimits.js";
import type { CredentialsRuntime } from "../settings/credentialsStatus.js";
import { JarvisProblem } from "./problemDetails.js";
import { PublicRoute } from "./publicRoute.js";
import { HTTP_CREDENTIALS, HTTP_LIMITS } from "./tokens.js";

@Controller()
export class LimitsController {
  constructor(
    @Inject(HTTP_CREDENTIALS) private readonly credentials: CredentialsRuntime,
    @Inject(HTTP_LIMITS) private readonly limits: LimitsReader,
  ) {}

  @PublicRoute()
  @Get("settings/limits")
  @Header("Referrer-Policy", "no-referrer")
  async page(@Res({ passthrough: true }) reply: FastifyReply): Promise<string> {
    if (!this.credentials.serveLocalPage) {
      throw new JarvisProblem(
        404,
        "not-found",
        "Not Found",
        "The local limits page is only served on a loopback bind.",
      );
    }
    reply.header("Content-Type", "text/html; charset=utf-8");
    reply.header("Cache-Control", "no-store");
    reply.header(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'",
    );
    return renderLimitsPage(await this.limits());
  }
}
