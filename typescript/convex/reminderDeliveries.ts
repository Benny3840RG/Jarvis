import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";

import { requireOwner } from "./authHelpers.js";
import type { Doc } from "./_generated/dataModel.js";
import { mutation, query } from "./_generated/server.js";
import {
  reminderAckStateValidator,
  reminderDeliveryEventValidator,
  reminderDeliveryStatusValidator,
  reminderPriorityValidator,
  reminderSendReasonValidator,
} from "./reminderDeliveryValidators.js";

/**
 * Persistent Presence v1: durable reminder delivery records, owner-scoped and
 * authenticated by the shared service token like every other Jarvis table.
 * `put` is a compare-and-set on `version`, inside one transaction, so two
 * workers racing for the same occurrence cannot both win.
 */

const recordFields = {
  deliveryId: v.string(),
  reminderId: v.string(),
  dueAt: v.number(),
  priority: reminderPriorityValidator,
  status: reminderDeliveryStatusValidator,
  ackState: v.optional(reminderAckStateValidator),
  sendReason: v.optional(reminderSendReasonValidator),
  attempts: v.number(),
  sends: v.number(),
  ackRetries: v.number(),
  late: v.boolean(),
  firstSentAt: v.optional(v.number()),
  lastSentAt: v.optional(v.number()),
  acknowledgedAt: v.optional(v.number()),
  nextAttemptAt: v.optional(v.number()),
  leaseOwner: v.optional(v.string()),
  leaseUntil: v.optional(v.number()),
  lastError: v.optional(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
  version: v.number(),
  events: v.array(reminderDeliveryEventValidator),
};

export const reminderDeliveryRecordValidator = v.object(recordFields);

const MAX_EVENTS = 32;
const MAX_PAGE = 200;

function publicRecord(row: Doc<"reminderDeliveries">) {
  const { _id, _creationTime, ownerId, ...record } = row;
  void _id;
  void _creationTime;
  void ownerId;
  return record;
}

export const listPage = query({
  args: {
    serviceToken: v.string(),
    paginationOpts: paginationOptsValidator,
    dueAtOrAfter: v.optional(v.number()),
  },
  returns: paginationResultValidator(reminderDeliveryRecordValidator),
  handler: async (ctx, args) => {
    const ownerId = requireOwner(args.serviceToken);
    if (args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > MAX_PAGE) {
      throw new Error(`Reminder delivery page size must be from 1 to ${MAX_PAGE}.`);
    }
    const page = await ctx.db
      .query("reminderDeliveries")
      .withIndex("by_owner_and_dueAt", (q) =>
        args.dueAtOrAfter === undefined
          ? q.eq("ownerId", ownerId)
          : q.eq("ownerId", ownerId).gte("dueAt", args.dueAtOrAfter),
      )
      .paginate(args.paginationOpts);
    return { ...page, page: page.page.map(publicRecord) };
  },
});

export const getByDeliveryId = query({
  args: { serviceToken: v.string(), deliveryId: v.string() },
  returns: v.union(reminderDeliveryRecordValidator, v.null()),
  handler: async (ctx, args) => {
    const ownerId = requireOwner(args.serviceToken);
    const row = await ctx.db
      .query("reminderDeliveries")
      .withIndex("by_owner_and_deliveryId", (q) =>
        q.eq("ownerId", ownerId).eq("deliveryId", args.deliveryId),
      )
      .unique();
    return row === null ? null : publicRecord(row);
  },
});

export const put = mutation({
  args: {
    serviceToken: v.string(),
    record: reminderDeliveryRecordValidator,
    expectedVersion: v.number(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const ownerId = requireOwner(args.serviceToken);
    const { record, expectedVersion } = args;
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      throw new Error("Reminder delivery expected version must be a whole number from 0.");
    }
    if (record.version !== expectedVersion + 1) {
      throw new Error("Reminder delivery record version must be the expected version plus one.");
    }
    if (record.events.length > MAX_EVENTS) {
      throw new Error("Reminder delivery record has too many events.");
    }
    for (const field of ["deliveryId", "reminderId"] as const) {
      if (record[field].length === 0 || record[field].length > 200) {
        throw new Error(`Reminder delivery record has an invalid ${field}.`);
      }
    }
    const existing = await ctx.db
      .query("reminderDeliveries")
      .withIndex("by_owner_and_reminderId_and_dueAt", (q) =>
        q.eq("ownerId", ownerId).eq("reminderId", record.reminderId).eq("dueAt", record.dueAt),
      )
      .unique();
    if ((existing?.version ?? 0) !== expectedVersion) return false;
    if (existing && existing.deliveryId !== record.deliveryId) {
      throw new Error("A reminder delivery id cannot change.");
    }
    const sameId = await ctx.db
      .query("reminderDeliveries")
      .withIndex("by_owner_and_deliveryId", (q) =>
        q.eq("ownerId", ownerId).eq("deliveryId", record.deliveryId),
      )
      .unique();
    if (sameId && (!existing || sameId._id !== existing._id)) {
      throw new Error("Reminder delivery id is already used by another reminder.");
    }
    if (existing) {
      await ctx.db.replace("reminderDeliveries", existing._id, { ownerId, ...record });
    } else {
      await ctx.db.insert("reminderDeliveries", { ownerId, ...record });
    }
    return true;
  },
});

export const getTrackingSince = query({
  args: { serviceToken: v.string() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    const ownerId = requireOwner(args.serviceToken);
    const row = await ctx.db
      .query("reminderDeliveryTracking")
      .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
      .unique();
    return row?.trackingSince ?? null;
  },
});

export const initTrackingSince = mutation({
  args: { serviceToken: v.string(), at: v.number() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const ownerId = requireOwner(args.serviceToken);
    if (!Number.isFinite(args.at)) {
      throw new Error("Reminder delivery tracking start must be finite.");
    }
    const row = await ctx.db
      .query("reminderDeliveryTracking")
      .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
      .unique();
    if (row) return row.trackingSince;
    await ctx.db.insert("reminderDeliveryTracking", { ownerId, trackingSince: args.at });
    return args.at;
  },
});
