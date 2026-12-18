import { JsonReminderDeliveryStore } from "../reminders/reminderDeliveryStore.js";
import type { ReminderDeliveryStore } from "../reminders/reminderDeliveryStore.js";
import { ConvexReminderDeliveryStore } from "./convexReminderDeliveries.js";
import { resolvePersistenceProviderName } from "./providerSelection.js";

/** Delivery records live with the reminders: Convex when PERSISTENCE_PROVIDER=convex, else JSON. */
export function createReminderDeliveryStoreFromEnv(): ReminderDeliveryStore {
  return resolvePersistenceProviderName() === "convex"
    ? new ConvexReminderDeliveryStore()
    : new JsonReminderDeliveryStore();
}
