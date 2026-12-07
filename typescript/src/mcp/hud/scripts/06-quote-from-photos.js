        // Quote from photos (#949): photos give the scope, the tape gives the measurements. Browser HUD
        // only. Photos are shrunk on the device and sent to POST /api/v1/quotes/photo-drafts, which stores
        // nothing; the draft lives in this panel until the page reloads.
        const PHOTO_QUOTE_MAX_PHOTOS = 4;
        const PHOTO_QUOTE_MAX_BASE64 = 240000;
        /** Long edge and JPEG quality, tried in order until a photo fits. Detailed ground (gravel, grass) needs the later steps. */
        const PHOTO_QUOTE_SHRINK_STEPS = [[1280, 0.82], [1280, 0.7], [1280, 0.6], [1024, 0.6], [1024, 0.5], [800, 0.5], [640, 0.5], [640, 0.4]];
        /** Bumped by every draft request and every new selection; an answer for an older one is dropped. */
        let photoQuoteGeneration = 0;
        /** Long edge down to maxEdge, keeping the aspect ratio; never enlarges. */
        function photoQuoteFit(width, height, maxEdge) {
          const scale = Math.min(1, maxEdge / Math.max(width, height));
          return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
        }
        function photoQuoteBase64(dataUrl) {
          const match = /^data:(image\/jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(dataUrl));
          return match ? { mediaType: match[1], data: match[2] } : null;
        }
        function photoQuoteCited(photos) {
          return " (photo" + (photos.length > 1 ? "s " : " ") + photos.join(", ") + ")";
        }
        /** Draft as display sections; the on-site checklist always comes first. */
        function photoQuoteSections(draft) {
          const sections = [{ title: "Measure on site", items: (draft.measurementsRequired || []).map((item) => ({ text: item.label + ": " + item.how })) }];
          const add = (title, items) => { if (items.length) sections.push({ title, items }); };
          add("Seen in the photos", (draft.observations || []).map((item) => ({ text: item.finding + photoQuoteCited(item.photos), tag: item.certainty === "visible" ? "visible" : "check on site" })));
          add("Suggested scope", (draft.suggestedScope || []).map((line) => ({ text: line })));
          add("Ask the client", (draft.questionsForClient || []).map((line) => ({ text: line })));
          add("Not shown in the photos", (draft.photoLimitations || []).map((line) => ({ text: line })));
          return sections;
        }
        /** Says which photo could not be opened, with its size and type so a failure can be told apart. */
        function photoQuoteOpenProblem(name, type, size, reason) {
          const label = String(name || "one of those photos");
          if (reason === "too-large") {
            return `"${label}" is too detailed to shrink small enough to send, even at 640 px. Send a closer photo of less ground, or a different photo.`;
          }
          if (size === 0) {
            return `The phone gave Jarvis an empty file for "${label}". If the photo is stored in iCloud, open it full size in Photos so it downloads, then pick it again.`;
          }
          const bytes = Number(size);
          const amount = !Number.isFinite(bytes) ? "" : bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB, ` : `${Math.max(1, Math.round(bytes / 1024))} KB, `;
          const detail = ` (${amount}${String(type || "") || "unknown type"})`;
          if (/\.hei[cf]$/i.test(label) || /^image\/hei[cf]/i.test(String(type || ""))) {
            return `This phone could not convert "${label}"${detail}, an iPhone HEIC photo. Pick it from the Photos library instead of Files, or set iPhone Settings → Camera → Formats → Most Compatible and take it again.`;
          }
          return `Jarvis could not open "${label}"${detail}. Try a different photo (JPEG, PNG or WebP).`;
        }
        function photoQuoteProblem(status, type) {
          const kind = String(type || "").replace(/^urn:jarvis:problem:/, "");
          if (status === 413) return "Those photos are too large together. Send fewer photos.";
          if (status === 422) return "Jarvis could not read those photos. Use JPEG, PNG or WebP photos.";
          if (kind === "photo-quote-unavailable") return "Quote from photos is not switched on for this Jarvis.";
          if (kind === "photo-quote-refused") return "The photo check declined these photos. Quote from site notes instead.";
          if (kind === "photo-quote-invalid-output") return "The photo check gave an unusable answer. Nothing was drafted; try again.";
          return "The photo check is unavailable right now. Nothing was drafted; try again.";
        }
        function photoQuoteReadFile(file) {
          return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error("read failed"));
            reader.readAsDataURL(file);
          });
        }
        function photoQuoteLoadImage(src) {
          return new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error("decode failed"));
            image.src = src;
          });
        }
        /** Shrinks one photo to JPEG until it fits the API's per-photo limit. The browser applies EXIF rotation. */
        /** Opens a photo as an <img> (EXIF rotation applied); if that fails, tries the browser's bitmap decoder. */
        async function photoQuoteOpen(file) {
          try {
            const image = await photoQuoteLoadImage(await photoQuoteReadFile(file));
            return { source: image, width: image.naturalWidth, height: image.naturalHeight };
          } catch (error) {
            if (typeof createImageBitmap !== "function") throw error;
            const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
            return { source: bitmap, width: bitmap.width, height: bitmap.height };
          }
        }
        async function photoQuoteShrink(file) {
          const image = await photoQuoteOpen(file);
          for (const [edge, quality] of PHOTO_QUOTE_SHRINK_STEPS) {
            const size = photoQuoteFit(image.width, image.height, edge);
            const canvas = document.createElement("canvas");
            canvas.width = size.width; canvas.height = size.height;
            canvas.getContext("2d").drawImage(image.source, 0, 0, size.width, size.height);
            const photo = photoQuoteBase64(canvas.toDataURL("image/jpeg", quality));
            if (photo && photo.data.length <= PHOTO_QUOTE_MAX_BASE64) return photo;
          }
          throw Object.assign(new Error("too large"), { code: "too-large" });
        }
        function renderPhotoQuoteDraft(draft) {
          const result = byId("photo-quote-result");
          if (!result) return;
          result.replaceChildren();
          const notice = document.createElement("p");
          notice.className = "photo-quote-notice";
          text(notice, draft.notice);
          result.append(notice);
          photoQuoteSections(draft).forEach((section, index) => {
            const heading = document.createElement("h3");
            text(heading, section.title);
            const list = document.createElement("ul");
            list.className = "compact-list";
            section.items.forEach((item) => {
              const row = document.createElement("li");
              if (index === 0) {
                const label = document.createElement("label");
                const box = document.createElement("input");
                box.type = "checkbox";
                const words = document.createElement("span");
                text(words, item.text);
                label.append(box, words);
                row.append(label);
              } else {
                text(row, item.text);
                if (item.tag) { const tag = document.createElement("small"); tag.className = "photo-quote-tag"; tag.dataset.certainty = item.tag === "visible" ? "visible" : "check"; text(tag, item.tag); row.append(" ", tag); }
              }
              list.append(row);
            });
            result.append(heading, list);
          });
          if ((draft.suggestedScope || []).length) {
            const start = document.createElement("button");
            start.type = "button"; start.className = "ghost photo-quote-start";
            text(start, "START A QUOTE FROM THIS");
            start.addEventListener("click", () => startQuoteFromPhotoDraft(draft));
            result.append(start);
          }
          result.hidden = false;
        }
        function photoQuotePickedCount() {
          const input = byId("photo-quote-files");
          return input && input.files ? input.files.length : 0;
        }
        function enablePhotoQuoteSubmit() {
          const count = photoQuotePickedCount();
          const submit = byId("photo-quote-submit");
          if (submit) submit.disabled = count === 0 || count > PHOTO_QUOTE_MAX_PHOTOS;
        }
        function renderPhotoQuotePicked() {
          const count = photoQuotePickedCount();
          text(byId("photo-quote-status"), count === 0 ? "Pick up to " + PHOTO_QUOTE_MAX_PHOTOS + " photos of the job." : count > PHOTO_QUOTE_MAX_PHOTOS ? "Pick " + PHOTO_QUOTE_MAX_PHOTOS + " photos or fewer." : count + " photo" + (count === 1 ? "" : "s") + " ready.");
          enablePhotoQuoteSubmit();
        }
        /** A new selection invalidates any draft shown or on its way. */
        function photoQuoteSelectionChanged() {
          photoQuoteGeneration += 1;
          const result = byId("photo-quote-result");
          if (result) { result.hidden = true; result.replaceChildren(); }
          renderPhotoQuotePicked();
        }
        async function draftPhotoQuote() {
          const input = byId("photo-quote-files");
          const files = Array.from((input && input.files) || []);
          if (!files.length || files.length > PHOTO_QUOTE_MAX_PHOTOS) { renderPhotoQuotePicked(); return; }
          const generation = ++photoQuoteGeneration;
          const current = () => generation === photoQuoteGeneration;
          const submit = byId("photo-quote-submit");
          submit.disabled = true;
          text(byId("photo-quote-status"), "Shrinking photos…");
          try {
            let photos;
            let failed = null;
            let reason = "";
            try { photos = await Promise.all(files.map((file) => photoQuoteShrink(file).catch((error) => { if (!failed) { failed = file; reason = (error && error.code) || ""; } throw error; }))); } catch { if (current()) text(byId("photo-quote-status"), photoQuoteOpenProblem(failed && failed.name, failed && failed.type, failed ? failed.size : undefined, reason)); return; }
            if (!current()) return;
            const notes = byId("photo-quote-notes").value.trim();
            text(byId("photo-quote-status"), "Looking at the photos. This can take a minute…");
            const response = await fetch("/api/v1/quotes/photo-drafts", { method: "POST", credentials: "same-origin", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(notes ? { photos, notes } : { photos }) });
            if (!response.ok) {
              let type = "";
              try { type = (await response.json()).type || ""; } catch { /* no problem body */ }
              if (current()) text(byId("photo-quote-status"), photoQuoteProblem(response.status, type));
              return;
            }
            const body = await response.json();
            if (!current()) return;
            renderPhotoQuoteDraft(body.data);
            text(byId("photo-quote-status"), "Draft ready. Measure everything on the list before you price it.");
          } catch {
            if (current()) text(byId("photo-quote-status"), photoQuoteProblem(0, ""));
          } finally {
            enablePhotoQuoteSubmit();
          }
        }
        /** Shown on the browser HUD only; wired once with the HUD's other buttons, never at load. */
        function bindPhotoQuote() {
          const panel = byId("photo-quote");
          if (!panel || typeof location === "undefined" || location.pathname !== "/hud") return;
          panel.hidden = false;
          const input = byId("photo-quote-files");
          if (input) input.addEventListener("change", photoQuoteSelectionChanged);
          const form = byId("photo-quote-form");
          if (form) form.addEventListener("submit", (event) => { event.preventDefault(); void draftPhotoQuote(); });
          // The phone opens on Today with the side menu hidden: one tap from there to the panel.
          const shortcut = byId("today-photo-quote");
          if (shortcut) {
            shortcut.hidden = false;
            shortcut.addEventListener("click", () => { activateNamedView("operations"); panel.scrollIntoView({ block: "start" }); });
          }
          renderPhotoQuotePicked();
        }
