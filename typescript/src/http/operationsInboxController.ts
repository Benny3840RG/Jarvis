import { Controller, Get, Inject } from "@nestjs/common";

import type { AssetStore } from "../assets/asset.js";
import { readLifecycleQuoteRegister } from "../briefs/lifecycleBriefQuotes.js";
import { buildOperationsInbox, type OperationsInbox } from "../operations/operationsInbox.js";
import type { PersistenceProvider } from "../persistence/persistence.js";
import { quoteFollowUps } from "../quotes/quoteFollowUp.js";
import type { QuoteDeliveryRepository } from "../quotes/quoteDeliveryRepository.js";
import type { QuoteRepository } from "../quotes/quoteRepository.js";
import { resolveReminderTimezone } from "../reminders/due.js";
import type { HttpAppConfig } from "./config.js";
import {
  HTTP_APP_CONFIG,
  HTTP_ASSET_STORE,
  HTTP_PERSISTENCE,
  HTTP_QUOTE_DELIVERY_REPOSITORY,
  HTTP_QUOTE_REPOSITORY,
} from "./tokens.js";

/**
 * Read-only Operations Inbox: what genuinely needs the operator's attention
 * now, derived only from existing authoritative stores. Each source is read
 * independently — see `buildOperationsInbox` — so one source failing never
 * fails this whole response or hides another source's items.
 */
@Controller("api/v1/operations/inbox")
export class OperationsInboxController {
  constructor(
    @Inject(HTTP_PERSISTENCE) private readonly persistence: PersistenceProvider,
    @Inject(HTTP_ASSET_STORE) private readonly assets: AssetStore,
    @Inject(HTTP_APP_CONFIG) private readonly config: HttpAppConfig,
    @Inject(HTTP_QUOTE_REPOSITORY) private readonly quoteRepository: QuoteRepository | null,
    @Inject(HTTP_QUOTE_DELIVERY_REPOSITORY)
    private readonly quoteDeliveries: QuoteDeliveryRepository | null,
  ) {}

  @Get()
  async get(): Promise<{ data: OperationsInbox }> {
    return {
      data: await buildOperationsInbox({
        now: Date.now(),
        listReminders: () => this.persistence.listReminders(),
        listAssets: () => this.assets.list(),
        ...(this.quoteRepository ? { listQuoteFollowUps: () => this.followUps() } : {}),
      }),
    };
  }

  private async followUps() {
    const repository = this.quoteRepository;
    if (!repository) throw new Error("no quote repository");
    const now = Date.now();
    const register = await readLifecycleQuoteRegister(repository, this.quoteDeliveries);
    return quoteFollowUps(register.summaries, now, {
      timezone: resolveReminderTimezone(this.config.timezone),
    });
  }
}
