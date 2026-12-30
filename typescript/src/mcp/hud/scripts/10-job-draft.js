        // Job draft on the phone (NOLAN job workbench): the job we're on and its quote as the
        // quote register holds it, read from the snapshot. Display only: no send, approve or edit control.
        function jobDraftMoney(cents) { return typeof cents === "number" && Number.isFinite(cents) ? aud.format(cents / 100) : "UNKNOWN"; }
        function jobDraftLine(label, value) { const row = document.createElement("li"); const name = document.createElement("strong"); const detail = document.createElement("span"); text(name, label); text(detail, value); row.append(name, " ", detail); return row; }
        function renderJobDraft(current) {
          const mount = byId("today-job-draft");
          if (!mount) return;
          const view = current && current.workbench;
          if (!view || typeof view !== "object" || !view.context) { mount.hidden = true; return; }
          const context = view.context;
          if (!context.activeProjectTitle && !Array.isArray(context.pendingChoice)) { mount.hidden = true; return; }
          mount.hidden = false;
          const status = byId("today-job-draft-status");
          const lines = byId("today-job-draft-lines");
          const open = byId("today-job-draft-open");
          const said = byId("today-job-draft-said");
          if (lines) lines.replaceChildren();
          const quote = view.quote;
          if (Array.isArray(context.pendingChoice)) {
            if (status) text(status, "NOLAN asked which job: " + context.pendingChoice.join(" or "));
          } else if (status) {
            const quoteLabel = quote && typeof quote === "object" ? " · QUOTE " + quote.number + " REV " + quote.revision + " · " + String(quote.status).toUpperCase() : quote === "unavailable" ? " · QUOTE REGISTER UNAVAILABLE" : " · NO QUOTE YET";
            text(status, context.activeProjectTitle + quoteLabel + (context.held ? " · ON HOLD" : "") + " · NOT SENT");
          }
          if (lines && quote && typeof quote === "object") {
            lines.append(jobDraftLine("Labour", quote.labour ? quote.labour.hours + " h × " + jobDraftMoney(quote.labour.rateCents) + "/h = " + jobDraftMoney(quote.labour.amountCents) : "no labour line"));
            lines.append(jobDraftLine("Subtotal", jobDraftMoney(quote.subtotalCents) + " ex GST · " + quote.lineCount + " line" + (quote.lineCount === 1 ? "" : "s") + (quote.status === "finalized" ? "" : " · not a final quote")));
            lines.append(jobDraftLine("GST", typeof quote.taxRate === "number" ? Math.round(quote.taxRate * 100) + "% as recorded on the quote" : "not recorded"));
          }
          if (lines) (Array.isArray(context.notedChanges) ? context.notedChanges : []).forEach((note) => lines.append(jobDraftLine("Noted, not on the quote", note)));
          if (lines && context.lastQuoteChange && typeof context.lastQuoteChange.readBack === "string") lines.append(jobDraftLine(context.lastQuoteChange.undone ? "Last change, undone" : "Last saved", context.lastQuoteChange.readBack));
          if (open) text(open, view.needsDecision ? "Waiting on you: review and finalize the quote on the quote page when it's right." : "");
          if (said) text(said, typeof context.lastReply === "string" ? "NOLAN: " + context.lastReply : "");
        }
