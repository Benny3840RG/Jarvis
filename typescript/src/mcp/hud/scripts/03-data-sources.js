        // DATA LIST: every source the HUD reads, whether its last read worked, and how fresh it is.
        const DATA_SOURCE_KEYS = ["store", "tasks", "reminders", "quotes", "inbox", "activity", "approvals", "feeds"];
        const DATA_SOURCE_LABELS = { store: "STORE", tasks: "TASKS", reminders: "REMINDERS", quotes: "QUOTES", inbox: "INBOX", activity: "ACTIVITY", approvals: "APPROVALS", feeds: "LIVE FEEDS" };
        const LIVE_FEED_LABELS = { github: "GITHUB", network: "NETWORK", host: "HOST" };
        /** A cached reading older than this many TTLs is stale: GitHub 5 min, network and host 15 s. */
        const DATA_SOURCE_MAX_AGE_MS = { github: 15 * 60000, network: 90000, host: 90000 };
        function plural(count, word) { return count + " " + word + (count === 1 ? "" : "s"); }
        function shortAge(ms) { if (!Number.isFinite(ms) || ms < 0) return "—"; const s = Math.round(ms / 1000); if (s < 60) return s + " s ago"; const min = Math.round(s / 60); return min < 60 ? min + " min ago" : Math.round(min / 60) + " h ago"; }
        function cachedReading(reading, maxAgeMs, now, okText) { if (!reading || typeof reading !== "object") return { text: "not read here", state: "unknown" }; const age = now - Date.parse(reading.readAt); if (!Number.isFinite(age)) return { text: "no read time", state: "unknown" }; return age > maxAgeMs ? { text: "stale · " + shortAge(age), state: "warn" } : { text: okText + " · " + shortAge(age), state: "ok" }; }
        /** GitHub, network and host each have their own plate; here only whether each cached reading is fresh. */
        function liveFeedReadings(s, now) { const dev = s.development; return { github: dev && dev.rateLimitedUntil ? { text: "rate limited", state: "warn" } : dev && dev.error && !dev.main ? { text: "unreachable", state: "bad" } : cachedReading(dev, DATA_SOURCE_MAX_AGE_MS.github, now, "read"), network: cachedReading(s.network, DATA_SOURCE_MAX_AGE_MS.network, now, "read"), host: cachedReading(s.host, DATA_SOURCE_MAX_AGE_MS.host, now, "read") }; }
        function liveFeedsReading(feeds) { const keys = Object.keys(LIVE_FEED_LABELS); const read = keys.filter((key) => feeds[key].state !== "unknown"); if (!read.length) return { text: "not read here", state: "unknown", look: [] }; const look = read.filter((key) => feeds[key].state !== "ok"); if (look.length) { const first = look[0]; return { text: LIVE_FEED_LABELS[first].toLowerCase() + " " + feeds[first].text + (look.length > 1 ? " +" + (look.length - 1) : ""), state: look.some((key) => feeds[key].state === "bad") ? "bad" : "warn", look: look.map((key) => LIVE_FEED_LABELS[key]) }; } return { text: read.length + " of " + read.length + " fresh", state: "ok", look: [] }; }
        function dataSourceReadings(s, now, staleMs) {
          const none = { text: "—", state: "unknown" };
          const rows = {}; DATA_SOURCE_KEYS.forEach((key) => { rows[key] = none; });
          const status = s.status;
          if (!status) return rows;
          const stale = !s.lastStatusAt || now - s.lastStatusAt > staleMs;
          const fresh = (reading) => (stale && reading.state === "ok" ? { text: "stale · " + reading.text, state: "warn" } : reading);
          const provider = status.provider && typeof status.provider === "object" ? status.provider : null;
          if (provider) { const authOk = provider.authentication === "ok" || provider.authentication === "not-required"; const healthy = provider.reachability === "ok" && authOk && provider.schemaCompatibility === "compatible"; rows.store = fresh(healthy ? { text: String(provider.name || "store") + " · healthy", state: "ok" } : provider.reachability !== "ok" ? { text: "unreachable", state: "bad" } : { text: !authOk ? "auth " + provider.authentication : "schema " + provider.schemaCompatibility, state: "warn" }); }
          if (s.tasksLoaded) rows.tasks = fresh({ text: plural(s.tasks.filter((task) => !task.completed).length, "open task"), state: "ok" });
          if (s.remindersLoaded) rows.reminders = fresh({ text: plural(s.reminders.length, "reminder"), state: "ok" });
          if (s.quoteRegisterStatus === "ready") rows.quotes = fresh({ text: plural(s.quotes.length, "quote") + " in register", state: "ok" }); else if (s.quoteRegisterStatus) rows.quotes = { text: "register unavailable", state: "unknown" };
          if (s.inbox === null) rows.inbox = { text: "read failed", state: "bad" }; else if (s.inbox && Array.isArray(s.inbox.items)) { const sources = Array.isArray(s.inbox.sources) ? s.inbox.sources : []; const failing = sources.filter((source) => source.status === "unavailable" || source.status === "failed").length; rows.inbox = fresh(failing ? { text: plural(failing, "feed") + " failing", state: "warn" } : { text: plural(s.inbox.items.length, "item"), state: "ok" }); }
          const activity = s.activity;
          if (activity && activity.status === "available") rows.activity = fresh({ text: Array.isArray(activity.events) && activity.events[0] ? "last " + relativeAge(activity.events[0].occurredAt, now) : "no events yet", state: "ok" }); else if (activity && activity.status === "unavailable") rows.activity = { text: "unavailable", state: "unknown" };
          const approvals = s.approvals;
          if (approvals && approvals.status === "ready") rows.approvals = fresh({ text: approvals.proposedCount ? approvals.proposedCount + (approvals.capped ? "+" : "") + " waiting" : "none waiting", state: "ok" }); else if (approvals && approvals.status === "unavailable") rows.approvals = { text: "unavailable", state: "unknown" };
          rows.feeds = liveFeedsReading(liveFeedReadings(s, now));
          return rows;
        }
        function dataSourcesSummary(s, rows, now) { if (!s.status) return "UNKNOWN · no snapshot yet"; const read = DATA_SOURCE_KEYS.filter((key) => rows[key].state !== "unknown"); const bad = DATA_SOURCE_KEYS.filter((key) => rows[key].state === "bad" || rows[key].state === "warn").flatMap((key) => (key === "feeds" && rows.feeds.look && rows.feeds.look.length ? rows.feeds.look : [DATA_SOURCE_LABELS[key]])); const age = s.lastStatusAt ? " · " + shortAge(now - s.lastStatusAt) : ""; return bad.length ? "Check " + bad.join(", ") + age : read.length ? "All " + read.length + " live sources healthy" + age : "UNKNOWN · nothing read yet"; }
        function renderDataSources(now) { const rows = dataSourceReadings(state, now, STATUS_STALE_MS); renderReadingRows("src", DATA_SOURCE_KEYS, rows); text(byId("data-sources-state"), dataSourcesSummary(state, rows, now)); }
