import { Controller, HttpCode, HttpStatus, Inject, Param, Post } from "@nestjs/common";

import { acknowledgeReminderDelivery } from "../reminders/reminderAlertRuntime.js";
import type { ReminderDeliveryRecord } from "../reminders/reminderDelivery.js";
import type { ReminderDeliveryStore } from "../reminders/reminderDeliveryStore.js";
import { LocalLoopbackRoute } from "./localLoopbackRoute.js";
import { JarvisProblem } from "./problemDetails.js";
import { HTTP_REMINDER_DELIVERY_STORE } from "./tokens.js";

const DELIVERY_ID_PATTERN = /^[A-Za-z0-9-]{1,128}$/;

/** What an acknowledgement answers with: delivery state only, never reminder content. */
function acknowledgementResponse(record: ReminderDeliveryRecord) {
  return {
    data: {
      deliveryId: record.deliveryId,
      status: record.status,
      ackState: record.ackState ?? "pending",
      ...(record.acknowledgedAt === undefined ? {} : { acknowledgedAt: record.acknowledgedAt }),
    },
  };
}

/**
 * Persistent Presence v1: the notification's OK button lands here. The phone
 * reaches it over Tailscale Serve, which proves who is asking; the button
 * carries only the opaque delivery id, never a credential. Off a loopback bind
 * the normal service-token check applies.
 */
@Controller("api/v1/reminder-deliveries")
export class ReminderDeliveryController {
  constructor(
    @Inject(HTTP_REMINDER_DELIVERY_STORE) private readonly store: ReminderDeliveryStore | null,
  ) {}

  @LocalLoopbackRoute()
  @Post(":deliveryId/acknowledge")
  @HttpCode(HttpStatus.OK)
  async acknowledge(@Param("deliveryId") deliveryId: string) {
    if (!this.store) {
      throw new JarvisProblem(
        HttpStatus.SERVICE_UNAVAILABLE,
        "reminder-deliveries-unavailable",
        "Reminder Deliveries Unavailable",
        "Reminder delivery tracking is not configured on this Jarvis.",
      );
    }
    if (!DELIVERY_ID_PATTERN.test(deliveryId)) {
      throw new JarvisProblem(
        HttpStatus.UNPROCESSABLE_ENTITY,
        "invalid-delivery-id",
        "Invalid Delivery Id",
        "The delivery id is not valid.",
      );
    }
    let record: ReminderDeliveryRecord | null;
    try {
      record = await acknowledgeReminderDelivery(this.store, deliveryId);
    } catch {
      throw new JarvisProblem(
        HttpStatus.SERVICE_UNAVAILABLE,
        "reminder-delivery-store-failed",
        "Reminder Delivery Store Failed",
        "The acknowledgement could not be recorded. Try again.",
      );
    }
    if (!record) {
      throw new JarvisProblem(
        HttpStatus.NOT_FOUND,
        "reminder-delivery-not-found",
        "Reminder Delivery Not Found",
        "No reminder delivery has that id.",
      );
    }
    return acknowledgementResponse(record);
  }
}
