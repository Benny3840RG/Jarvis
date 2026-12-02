        // Quote follow-up on the HUD (owner decision, 2 Dec 2026): the same rule as NOLAN's spoken answer and the inbox.
        const QUOTE_CHASE_AFTER_DAYS = 7;
        const QUOTE_EXPIRING_WITHIN_DAYS = 7;
        const QUOTE_DAY_MS = 86400000;
        function quoteDaysBetween(fromDay, toDay) { const a = Date.parse(fromDay + "T00:00:00Z"); const b = Date.parse(toDay + "T00:00:00Z"); return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / QUOTE_DAY_MS) : null; }
        function quoteShortDate(day) { const at = Date.parse(day + "T12:00:00Z"); return Number.isFinite(at) ? new Date(at).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" }).toUpperCase() : day; }
        /** Follow-up state for one register row, or null when it is not an open, finalized quote. */
        function quoteFollowUpInfo(quote, now) {
          if (!quote || quote.revisionStatus !== "finalized" || quote.commercialStatus !== "open") return null;
          const sentAt = quote.sent && typeof quote.sent.at === "string" ? Date.parse(quote.sent.at) : NaN;
          const days = Number.isFinite(sentAt) ? Math.max(0, Math.floor((now - sentAt) / QUOTE_DAY_MS)) : null;
          const toExpiry = typeof quote.validUntil === "string" ? quoteDaysBetween(localDay(now), quote.validUntil) : null;
          const expiring = toExpiry !== null && toExpiry >= 0 && toExpiry <= QUOTE_EXPIRING_WITHIN_DAYS;
          const due = days !== null && days >= QUOTE_CHASE_AFTER_DAYS;
          const parts = [days === null ? "NOT SENT" : (due ? "CHASE · " : "") + "SENT " + (days === 0 ? "TODAY" : days + " D AGO")];
          if (expiring) parts.push(toExpiry === 0 ? "EXPIRES TODAY" : "EXPIRES " + quoteShortDate(quote.validUntil));
          return { label: parts.join(" · "), state: due ? "due" : expiring ? "expiring" : days === null ? "unsent" : "waiting", daysSinceSent: days };
        }
        function quotesToChase(quotes, now) { return Array.isArray(quotes) ? quotes.filter((quote) => { const info = quoteFollowUpInfo(quote, now); return !!info && info.state === "due"; }).length : 0; }
        function renderQuoteChase(now) {
          const ready = state.quoteRegisterStatus === "ready";
          const count = ready ? quotesToChase(state.quotes, now) : 0;
          const banner = byId("today-quotes");
          if (banner) { banner.hidden = count === 0; text(banner, count === 1 ? "1 quote to chase" : count + " quotes to chase"); }
          return count;
        }
