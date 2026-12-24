import { v } from "convex/values";

/** Persistent Presence v1: reminder delivery choices, stored only when not the default. */
export const reminderPriorityValidator = v.union(v.literal("normal"), v.literal("important"));
export const reminderDeliveryMechanismValidator = v.union(
  v.literal("server"),
  v.literal("apple-reminders"),
);

export const reminderDeliveryFieldValidators = {
  priority: v.optional(reminderPriorityValidator),
  deliveryMechanism: v.optional(reminderDeliveryMechanismValidator),
};

type DeliveryFields = {
  priority?: "normal" | "important";
  deliveryMechanism?: "server" | "apple-reminders";
};

/** Keep only non-default values, so default reminders match the pre-existing shape. */
export function storedDeliveryFields(source: DeliveryFields): DeliveryFields {
  return {
    ...(source.priority === "important" ? { priority: "important" as const } : {}),
    ...(source.deliveryMechanism === "apple-reminders"
      ? { deliveryMechanism: "apple-reminders" as const }
      : {}),
  };
}

export const reminderDeliveryStatusValidator = v.union(
  v.literal("sending"),
  v.literal("retrying"),
  v.literal("sent"),
  v.literal("failed"),
  v.literal("expired"),
);
export const reminderAckStateValidator = v.union(
  v.literal("pending"),
  v.literal("acknowledged"),
  v.literal("unconfirmed"),
);
export const reminderSendReasonValidator = v.union(
  v.literal("first"),
  v.literal("interrupted"),
  v.literal("transport-retry"),
  v.literal("ack-retry"),
);
export const reminderDeliveryEventValidator = v.object({
  at: v.number(),
  kind: v.union(
    v.literal("claimed"),
    v.literal("sent"),
    v.literal("send-failed"),
    v.literal("gave-up"),
    v.literal("expired"),
    v.literal("acknowledged"),
    v.literal("unconfirmed"),
    v.literal("completion-conflict"),
    v.literal("restored"),
  ),
  detail: v.optional(v.string()),
});
