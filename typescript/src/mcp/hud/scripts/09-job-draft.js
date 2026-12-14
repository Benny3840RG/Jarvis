        // Job draft on the phone (NOLAN job workbench): the same working draft NOLAN
        // speaks, read from the snapshot. Display only: no send, approve or edit control.
        function jobDraftMoney(cents) { return typeof cents === "number" && Number.isFinite(cents) ? aud.format(cents / 100) : "UNKNOWN"; }
        function jobDraftLine(label, value) { const row = document.createElement("li"); const name = document.createElement("strong"); const detail = document.createElement("span"); text(name, label); text(detail, value); row.append(name, " ", detail); return row; }
        function renderJobDraft(current) {
          const mount = byId("today-job-draft");
          if (!mount) return;
          const view = current && current.workbench;
          if (!view || typeof view !== "object" || !view.context) { mount.hidden = true; return; }
          const draft = view.draft && typeof view.draft === "object" ? view.draft : null;
          const context = view.context;
          if (!draft && !context.activeProjectTitle && !Array.isArray(context.pendingChoice)) { mount.hidden = true; return; }
          mount.hidden = false;
          const status = byId("today-job-draft-status");
          const lines = byId("today-job-draft-lines");
          const open = byId("today-job-draft-open");
          const said = byId("today-job-draft-said");
          if (lines) lines.replaceChildren();
          if (Array.isArray(context.pendingChoice)) {
            text(status, "NOLAN asked which job: " + context.pendingChoice.join(" or "));
          } else if (!draft) {
            text(status, (context.activeProjectTitle || "Job") + " · no draft changes yet");
          } else {
            const when = typeof draft.updatedAt === "number" ? new Date(draft.updatedAt).toLocaleString("en-AU", { weekday: "short", hour: "numeric", minute: "2-digit" }) : "";
            text(status, draft.projectTitle + " · WORKING DRAFT v" + draft.version + (draft.held ? " · ON HOLD" : "") + " · NOT A QUOTE · NOT SENT" + (when ? " · " + when : ""));
            if (lines) {
              (Array.isArray(draft.scopeChanges) ? draft.scopeChanges : []).forEach((change) => lines.append(jobDraftLine("Change", change)));
              if (draft.labour) lines.append(jobDraftLine("Labour", draft.labour.hours + " h × " + jobDraftMoney(draft.labour.rateCents) + "/h = " + jobDraftMoney(draft.labour.amountCents) + (draft.labour.rateSource === "business-default" ? " (default rate)" : "")));
              else lines.append(jobDraftLine("Labour", "not set"));
              lines.append(jobDraftLine("Materials", draft.materials && draft.materials.status === "set" ? jobDraftMoney(draft.materials.amountCents) : "pending"));
              lines.append(jobDraftLine("GST", draft.gst === "exclusive" ? "ex GST, GST on top" : draft.gst === "inclusive" ? "included" : "unconfirmed"));
              lines.append(jobDraftLine("Subtotal", typeof draft.knownSubtotalCents === "number" ? jobDraftMoney(draft.knownSubtotalCents) + " ex GST (not a final quote)" : "no total while items are open"));
              if (draft.base) lines.append(jobDraftLine("Approved", "Quote " + draft.base.number + " rev " + draft.base.revision + " · " + jobDraftMoney(draft.base.subtotalCents) + " ex GST · unchanged"));
            }
          }
          text(open, draft && Array.isArray(draft.outstanding) && draft.outstanding.length ? "Still to decide: " + draft.outstanding.join(", ") : "");
          text(said, typeof context.lastReply === "string" ? "NOLAN: " + context.lastReply : "");
        }
