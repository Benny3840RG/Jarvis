        // Create quote (#949): the measured quantities and your prices become a draft quote through
        // POST /api/v1/quotes. Browser HUD only. Nothing is priced or measured for you, and a draft is
        // not sent to anyone; review and finalise it as usual.
        const QUOTE_FORM_GST_RATE = 0.1;
        /** Rounds exactly as quoteLifecycle.ts does, so the total shown is the total Jarvis saves. */
        function quoteFormRound(value) {
          return Math.round((value + Number.EPSILON) * 100) / 100;
        }
        /** "52.9", "$1,450.50" → number; anything else (blank, negative, words) → null. */
        function quoteFormNumber(textValue) {
          const cleaned = String(textValue == null ? "" : textValue).trim().replace(/^\$/, "").replace(/[,\s]/g, "");
          if (!/^(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) return null;
          const value = Number(cleaned);
          return Number.isFinite(value) ? value : null;
        }
        function quoteFormTotals(lines, taxRate) {
          const subtotal = quoteFormRound(lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0));
          const tax = quoteFormRound(subtotal * taxRate);
          return { subtotal, tax, total: quoteFormRound(subtotal + tax) };
        }
        const quoteFormAud = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
        function quoteFormMoney(value) {
          return quoteFormAud.format(value);
        }
        /** The POST body, or the first problem in plain words. Fully blank lines are skipped; a half-filled line is a problem. */
        function quoteFormRequest(input) {
          if (!String(input.clientId || "").trim()) return { ok: false, problem: "Pick the client, or add a new one." };
          const number = String(input.number || "").trim();
          if (!number) return { ok: false, problem: "Enter the quote number." };
          const lineItems = [];
          for (const [index, line] of input.lines.entries()) {
            const description = String(line.description || "").trim();
            const quantityText = String(line.quantity || "").trim();
            const priceText = String(line.unitPrice || "").trim();
            if (!description && !quantityText && !priceText) continue;
            const label = "Line " + (index + 1);
            if (!description) return { ok: false, problem: label + " needs a description." };
            const quantity = quoteFormNumber(quantityText);
            if (quantity === null) return { ok: false, problem: label + " needs a quantity, as measured (a number, 0 or more)." };
            const unitPrice = quoteFormNumber(priceText);
            if (unitPrice === null) return { ok: false, problem: label + " needs a unit price (a number, 0 or more)." };
            lineItems.push({ description, quantity, unitPrice });
          }
          if (!lineItems.length) return { ok: false, problem: "Add at least one line with a description, quantity and price." };
          const body = { clientId: String(input.clientId).trim(), number, lineItems, termsIncluded: Boolean(input.termsIncluded) };
          if (input.gst) body.taxRate = QUOTE_FORM_GST_RATE;
          const validUntil = String(input.validUntil || "").trim();
          if (validUntil) body.validUntil = validUntil;
          const notes = String(input.notes || "").trim();
          if (notes) body.notes = notes;
          return { ok: true, body };
        }
        /** A photo draft's suggested scope as starting lines; quantities and prices stay for you to fill in. */
        function quoteFormLinesFromScope(draft) {
          return ((draft && draft.suggestedScope) || []).map((line) => ({ description: String(line), quantity: "", unitPrice: "" }));
        }
        function quoteFormProblem(status, type, detail) {
          const kind = String(type || "").replace(/^urn:jarvis:problem:/, "");
          if (kind === "quote-lifecycle-unavailable") return "Saving quotes needs Jarvis's Convex storage, which this Jarvis isn't using. Nothing was saved.";
          if (status === 422 && detail) return "Not saved: " + detail;
          if (status === 404 || kind === "client-not-found") return "That client no longer exists. Pick another. Nothing was saved.";
          return "The quote was not saved. Check the connection and try again.";
        }
        let quoteFormClientsLoaded = false;
        function quoteFormLineRow(line) {
          const row = document.createElement("li");
          row.className = "quote-create-line";
          const field = (name, label, value, attrs) => {
            const wrap = document.createElement("label");
            const caption = document.createElement("span");
            text(caption, label);
            const input = document.createElement(name === "description" ? "textarea" : "input");
            input.name = name; input.value = value || ""; input.autocomplete = "off";
            Object.assign(input, attrs);
            input.addEventListener("input", renderQuoteFormTotals);
            wrap.append(caption, input);
            return wrap;
          };
          const amount = document.createElement("output");
          amount.className = "quote-create-line-total";
          const remove = document.createElement("button");
          remove.type = "button"; remove.className = "ghost quote-create-remove";
          text(remove, "Remove");
          remove.addEventListener("click", () => { row.remove(); if (!quoteFormRows().length) addQuoteFormLine(); renderQuoteFormTotals(); });
          row.append(
            field("description", "Description", line.description, { maxLength: 500, rows: 2 }),
            field("quantity", "Quantity (measured)", line.quantity, { inputMode: "decimal", placeholder: "e.g. 52.9" }),
            field("unitPrice", "Unit price ex GST", line.unitPrice, { inputMode: "decimal", placeholder: "e.g. 120" }),
            amount, remove);
          return row;
        }
        function quoteFormRows() {
          const list = byId("quote-create-lines");
          return list ? Array.from(list.children) : [];
        }
        function addQuoteFormLine(line) {
          const list = byId("quote-create-lines");
          if (list) list.append(quoteFormLineRow(line || { description: "", quantity: "", unitPrice: "" }));
        }
        function readQuoteForm() {
          const value = (id) => { const el = byId(id); return el ? el.value : ""; };
          const checked = (id) => { const el = byId(id); return Boolean(el && el.checked); };
          return {
            clientId: value("quote-create-client"),
            number: value("quote-create-number"),
            lines: quoteFormRows().map((row) => ({ description: row.querySelector('[name="description"]').value, quantity: row.querySelector('[name="quantity"]').value, unitPrice: row.querySelector('[name="unitPrice"]').value })),
            gst: checked("quote-create-gst"),
            validUntil: value("quote-create-valid-until"),
            notes: value("quote-create-notes"),
            termsIncluded: checked("quote-create-terms"),
          };
        }
        function renderQuoteFormTotals() {
          const form = readQuoteForm();
          const priced = [];
          quoteFormRows().forEach((row, index) => {
            const quantity = quoteFormNumber(form.lines[index].quantity);
            const unitPrice = quoteFormNumber(form.lines[index].unitPrice);
            const amount = row.querySelector(".quote-create-line-total");
            if (quantity === null || unitPrice === null) { text(amount, ""); return; }
            priced.push({ quantity, unitPrice });
            text(amount, quoteFormMoney(quoteFormRound(quantity * unitPrice)));
          });
          const totals = quoteFormTotals(priced, form.gst ? QUOTE_FORM_GST_RATE : 0);
          text(byId("quote-create-total"), "Subtotal " + quoteFormMoney(totals.subtotal) + " · GST " + quoteFormMoney(totals.tax) + " · Total " + quoteFormMoney(totals.total));
        }
        function renderQuoteFormClients(clients, selectId) {
          const select = byId("quote-create-client");
          if (!select) return;
          select.replaceChildren();
          const placeholder = document.createElement("option");
          placeholder.value = ""; text(placeholder, clients.length ? "Pick a client" : "No clients yet: add one");
          select.append(placeholder);
          [...clients].sort((a, b) => String(a.name).localeCompare(String(b.name))).forEach((client) => {
            const option = document.createElement("option");
            option.value = client.id; text(option, client.name);
            select.append(option);
          });
          const fresh = document.createElement("option");
          fresh.value = "__new"; text(fresh, "+ New client…");
          select.append(fresh);
          select.value = selectId || (clients.length ? "" : "__new");
          quoteFormClientChanged();
        }
        function quoteFormClientChanged() {
          const select = byId("quote-create-client");
          const wrap = byId("quote-create-new-client-wrap");
          if (wrap) wrap.hidden = !select || select.value !== "__new";
        }
        async function loadQuoteFormClients(selectId) {
          const status = byId("quote-create-status");
          try {
            const response = await fetch("/api/v1/clients", { credentials: "same-origin", headers: { accept: "application/json" } });
            if (!response.ok) throw new Error("clients " + response.status);
            const body = await response.json();
            quoteFormClientsLoaded = true;
            renderQuoteFormClients(Array.isArray(body.data) ? body.data : [], selectId);
          } catch {
            if (status) text(status, "Jarvis could not load your clients. Reload to try again.");
          }
        }
        async function quoteFormProblemFrom(response) {
          let type = "", detail = "";
          try { const body = await response.json(); type = body.type || ""; detail = body.detail || ""; } catch { /* no problem body */ }
          return quoteFormProblem(response.status, type, detail);
        }
        async function submitQuoteForm() {
          const status = byId("quote-create-status");
          const submit = byId("quote-create-submit");
          const form = readQuoteForm();
          const newName = (byId("quote-create-new-client") || {}).value || "";
          const addingClient = form.clientId === "__new";
          if (addingClient && !newName.trim()) { text(status, "Enter the new client's name."); return; }
          const check = quoteFormRequest({ ...form, clientId: addingClient ? "pending" : form.clientId });
          if (!check.ok) { text(status, check.problem); return; }
          submit.disabled = true;
          try {
            let clientId = form.clientId;
            if (addingClient) {
              text(status, "Adding the client…");
              const added = await fetch("/api/v1/clients", { method: "POST", credentials: "same-origin", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ name: newName.trim() }) });
              if (!added.ok) { text(status, "The client was not added. " + (await quoteFormProblemFrom(added))); return; }
              clientId = (await added.json()).data.id;
              byId("quote-create-new-client").value = "";
              await loadQuoteFormClients(clientId);
            }
            text(status, "Saving the draft quote…");
            const request = quoteFormRequest({ ...form, clientId });
            const response = await fetch("/api/v1/quotes", { method: "POST", credentials: "same-origin", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(request.body) });
            if (!response.ok) { text(status, await quoteFormProblemFrom(response)); return; }
            const saved = (await response.json()).data;
            const revision = saved && saved.revision ? saved.revision : {};
            text(status, "Draft quote " + request.body.number + " saved. Jarvis's total: " + quoteFormMoney(Number(revision.total || 0)) + ". It has not been sent; review and finalise it before sending.");
            byId("quote-create-number").value = "";
            byId("quote-create-notes").value = "";
            byId("quote-create-valid-until").value = "";
            quoteFormRows().forEach((row) => row.remove());
            addQuoteFormLine();
            renderQuoteFormTotals();
          } catch {
            text(status, quoteFormProblem(0, "", ""));
          } finally {
            submit.disabled = false;
          }
        }
        /** Fills the form from a photo draft: scope lines in, quantities and prices left blank. */
        function startQuoteFromPhotoDraft(draft) {
          const lines = quoteFormLinesFromScope(draft);
          if (!lines.length) return;
          quoteFormRows().forEach((row) => row.remove());
          lines.forEach((line) => addQuoteFormLine(line));
          renderQuoteFormTotals();
          text(byId("quote-create-status"), "Scope copied in. Enter each measured quantity and your price before saving.");
          const panel = byId("quote-create");
          if (panel) panel.scrollIntoView({ block: "start" });
        }
        /** Shown on the browser HUD only; wired once with the HUD's other buttons, never at load. */
        function bindQuoteCreate() {
          const panel = byId("quote-create");
          if (!panel || typeof location === "undefined" || location.pathname !== "/hud") return;
          panel.hidden = false;
          addQuoteFormLine();
          renderQuoteFormTotals();
          const select = byId("quote-create-client");
          if (select) select.addEventListener("change", quoteFormClientChanged);
          const add = byId("quote-create-add-line");
          if (add) add.addEventListener("click", () => { addQuoteFormLine(); renderQuoteFormTotals(); });
          const gst = byId("quote-create-gst");
          if (gst) gst.addEventListener("change", renderQuoteFormTotals);
          const form = byId("quote-create-form");
          if (form) form.addEventListener("submit", (event) => { event.preventDefault(); void submitQuoteForm(); });
          if (!quoteFormClientsLoaded) void loadQuoteFormClients();
        }
