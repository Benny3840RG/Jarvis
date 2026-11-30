import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post } from "@nestjs/common";

import { PersistenceSettingsService } from "../settings/persistenceSettingsService.js";
import { parsePersistenceAction } from "../settings/persistenceSettings.js";
import { LocalLoopbackRoute } from "./localLoopbackRoute.js";
import { JarvisProblem } from "./problemDetails.js";

@Controller("api/v1/settings/persistence")
export class PersistenceSettingsController {
  constructor(
    @Inject(PersistenceSettingsService)
    private readonly settings: PersistenceSettingsService,
  ) {}

  // Read-only. The HUD page reads it without a token on a loopback bind (owner decision, 1 Dec 2026).
  @LocalLoopbackRoute()
  @Get()
  read() {
    return this.settings.read();
  }

  @Post("actions")
  @HttpCode(HttpStatus.OK)
  async act(@Body() body: unknown) {
    const parsed = parsePersistenceAction(body);
    if (!parsed.ok) {
      throw new JarvisProblem(
        HttpStatus.UNPROCESSABLE_ENTITY,
        "invalid-persistence-action",
        "Invalid Persistence Action",
        parsed.detail,
      );
    }
    return this.settings.run(parsed.action);
  }
}
