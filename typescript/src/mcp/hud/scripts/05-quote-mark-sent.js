        // "Mark as sent" in the quote inspector (owner decision, 2 Dec 2026): records a send made outside
        // Jarvis so follow-up counts from it. Browser HUD only; it sends nothing to anyone.
        function quoteSendDay(ms) { return new Date(ms).toLocaleDateString("en-AU", { day: "numeric", month: "short" }); }
        function quoteSendStatus(quote, summary) {
          const external = quote && quote.revision && quote.revision.externalSend;
          if (external) return "Marked sent by hand to " + external.recipient + " on " + quoteSendDay(external.sentAt) + ".";
          const sent = summary && summary.sent;
          if (sent && sent.source === "jarvis") return "Jarvis sent it to " + sent.to + " on " + quoteSendDay(Date.parse(sent.at)) + ".";
          return "No send on record. Follow-up starts once it is marked sent.";
        }
        /** ISO time for a picked day: now for today, else midday that day (local time). */
        function quoteSendInstant(day, now) {
          if (!day || day === localDay(now)) return new Date(now).toISOString();
          const parts = String(day).split("-").map(Number);
          return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0).toISOString();
        }
        function renderQuoteSend() {
          const panel = byId("quote-send");
          if (!panel) return;
          const quote = state.selectedQuote;
          const finalized = typeof location !== "undefined" && location.pathname === "/hud" && state.quoteDetailState === "ready" && !!quote && !!quote.revision && !!quote.aggregate && quote.revision.status === "finalized";
          const status = finalized ? quote.aggregate.commercialStatus : null;
          const answered = (status === "accepted" || status === "declined") && quote.aggregate.commercialRevision === quote.revision.revision;
          const editable = finalized && status === "open";
          panel.hidden = !(editable || answered);
          if (panel.hidden) return;
          const form = byId("quote-send-form"); if (form) form.hidden = !editable;
          const outcome = byId("quote-outcome"); if (outcome) outcome.hidden = !editable;
          const reopen = byId("quote-outcome-reopen"); if (reopen) reopen.hidden = !answered;
          if (answered) {
            text(byId("quote-send-status"), "Marked " + status + (quote.aggregate.commercialRecordedAt ? " on " + quoteSendDay(quote.aggregate.commercialRecordedAt) : "") + ". Its follow-up is closed.");
            const clearSend = byId("quote-send-clear"); if (clearSend) clearSend.hidden = true;
            return;
          }
          text(byId("quote-send-status"), quoteSendStatus(quote, state.selectedQuoteSummary));
          const clear = byId("quote-send-clear");
          if (clear) clear.hidden = !quote.revision.externalSend;
          const date = byId("quote-send-date");
          if (date) { const now = Date.now(); date.max = localDay(now); date.min = localDay(now - 365 * 86400000); if (!date.value) date.value = localDay(now); }
        }
        async function saveQuoteOutcome(path, body, done) {
          const quote = state.selectedQuote;
          if (!quote || !quote.revision) return;
          await hudJson("/api/v1/quotes/" + encodeURIComponent(quote.aggregate.quoteId) + path, { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(Object.assign({ revision: quote.revision.revision, expectedAggregateVersion: quote.aggregate.aggregateVersion }, body || {})) });
          await callTool("show_jarvis_dashboard").catch(() => { /* the next poll catches up */ });
          await openQuote(state.selectedQuoteSummary || { quoteId: quote.aggregate.quoteId });
          toast(done);
        }
        async function saveQuoteSend(method, body) {
          const quote = state.selectedQuote;
          if (!quote || !quote.revision) return;
          const path = "/api/v1/quotes/" + encodeURIComponent(quote.aggregate.quoteId) + "/revisions/" + encodeURIComponent(String(quote.revision.revision)) + "/sent";
          const init = { method, headers: { accept: "application/json" } };
          if (body) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
          await hudJson(path, init);
          await callTool("show_jarvis_dashboard").catch(() => { /* the next poll catches up */ });
          const summary = (state.quotes || []).find((row) => row.quoteId === quote.aggregate.quoteId) || state.selectedQuoteSummary;
          if (summary) await openQuote(summary);
        }
        /** Wires the inspector form once; called with the HUD's other buttons, never at load. */
        function bindQuoteSend() {
          [["quote-outcome-accepted", "accepted"], ["quote-outcome-declined", "declined"]].forEach(([id, outcome]) => {
            const button = byId(id);
            if (button) button.addEventListener("click", async () => {
              button.disabled = true;
              try { await saveQuoteOutcome("/commercial-outcome", { outcome }, "Marked " + outcome + ". Its follow-up is closed."); } catch { toast("Could not record that.", true); } finally { button.disabled = false; }
            });
          });
          const reopenButton = byId("quote-outcome-reopen");
          if (reopenButton) reopenButton.addEventListener("click", async () => {
            reopenButton.disabled = true;
            try { await saveQuoteOutcome("/commercial-outcome/reopen", null, "Reopened. It's back to open."); } catch { toast("Could not reopen that quote.", true); } finally { reopenButton.disabled = false; }
          });
          const quoteSendForm = byId("quote-send-form");
          if (quoteSendForm) quoteSendForm.addEventListener("submit", async (event) => {
            event.preventDefault();
            const recipient = byId("quote-send-recipient").value.trim();
            if (!recipient) { toast("Say who it was sent to.", true); return; }
            const button = byId("quote-send-submit"); button.disabled = true;
            try {
              await saveQuoteSend("POST", { recipient, sentAt: quoteSendInstant(byId("quote-send-date").value, Date.now()) });
              byId("quote-send-recipient").value = "";
              toast("Marked as sent. Follow-up will count from then.");
            } catch { toast("Could not mark that quote as sent.", true); } finally { button.disabled = false; }
          });
          const quoteSendClear = byId("quote-send-clear");
          if (quoteSendClear) quoteSendClear.addEventListener("click", async () => {
            quoteSendClear.disabled = true;
            try { await saveQuoteSend("DELETE"); toast("Hand-marked send removed."); } catch { toast("Could not remove that.", true); } finally { quoteSendClear.disabled = false; }
          });
        }
