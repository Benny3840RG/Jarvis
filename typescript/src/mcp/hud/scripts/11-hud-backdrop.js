        // BEGIN hud-backdrop
        function startHudBackdrop() {
          const canvas = byId("hud-backdrop");
          if (!canvas || !canvas.getContext) return;
          const ctx = canvas.getContext("2d");
          let raf = 0;
          let severity = document.body.dataset.backdropSeverity || "UNKNOWN";
          function reduced() {
            const motion = document.documentElement.dataset.consoleMotion;
            if (motion === "reduce") return true;
            if (motion && motion !== "system") return false;
            return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          }
          function resize() {
            const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
            const cssW = window.innerWidth;
            const cssH = window.innerHeight;
            const cap = 1920 * 1080;
            const scale = Math.min(1, Math.sqrt(cap / Math.max(1, cssW * cssH * dpr * dpr)));
            canvas.width = Math.max(1, Math.floor(cssW * dpr * scale));
            canvas.height = Math.max(1, Math.floor(cssH * dpr * scale));
            canvas.style.width = cssW + "px";
            canvas.style.height = cssH + "px";
          }
          function palette() {
            if (severity === "STOPPED") return { trace: [255, 122, 110], pulse: [255, 92, 117], speed: 1.45 };
            if (severity === "WARN") return { trace: [217, 137, 56], pulse: [255, 176, 90], speed: 0.95 };
            if (severity === "OK") return { trace: [168, 197, 139], pulse: [196, 214, 160], speed: 0.42 };
            return { trace: [154, 146, 134], pulse: [184, 176, 162], speed: 0.2 };
          }
          function ink(rgb, alpha) {
            return "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + "," + alpha + ")";
          }
          function calmAt(x, y, w, h) {
            const dx = (x / w - 0.5) / 0.22;
            const dy = (y / h - 0.4) / 0.18;
            return dx * dx + dy * dy < 1 ? 0.62 : 1;
          }
          function draw(time) {
            const w = canvas.width;
            const h = canvas.height;
            const pal = palette();
            const still = reduced();
            const t = still ? 0 : time * 0.001 * pal.speed;
            ctx.clearRect(0, 0, w, h);
            const veil = severity === "STOPPED" ? 0.18 : severity === "WARN" ? 0.08 : severity === "OK" ? 0.03 : 0.06;
            ctx.fillStyle = ink(pal.trace, veil);
            ctx.fillRect(0, 0, w, h);
            for (let i = 0; i < 4; i += 1) {
              const drift = still ? w * (0.15 + i * 0.2) : ((t * 22 + i * 240) % (w + 280)) - 140;
              const y = h * (0.08 + i * 0.05);
              ctx.fillStyle = "rgba(255, 220, 186, " + (0.06 * calmAt(w * 0.4, y, w, h)).toFixed(3) + ")";
              ctx.beginPath();
              ctx.ellipse(drift, y, w * 0.11, h * 0.028, 0, 0, Math.PI * 2);
              ctx.fill();
            }
            const horizon = h * 0.46;
            for (let i = 0; i < 36; i += 1) {
              const x = ((i * 97) % 1000) / 1000 * w;
              const y = horizon + ((i * 13) % 11) * (h * 0.006);
              const glow = still ? 0.28 : 0.12 + 0.7 * Math.abs(Math.sin(t * 1.6 + i));
              ctx.fillStyle = "rgba(255, 214, 140, " + (glow * 0.5 * calmAt(x, y, w, h)).toFixed(3) + ")";
              ctx.fillRect(x, y, Math.max(2, w / 520), Math.max(2, h / 300));
            }
            const waterTop = h * 0.62;
            for (let row = 0; row < 6; row += 1) {
              const y = waterTop + row * (h * 0.038);
              ctx.strokeStyle = "rgba(186, 230, 236, " + (0.26 * calmAt(w * 0.5, y, w, h)).toFixed(3) + ")";
              ctx.lineWidth = Math.max(1, w / 1100);
              ctx.beginPath();
              for (let x = 0; x <= w; x += Math.max(8, w / 90)) {
                const wave = still ? 0 : Math.sin(x * 0.018 + t * 1.4 + row) * (2 + row * 0.5);
                if (x === 0) ctx.moveTo(x, y + wave);
                else ctx.lineTo(x, y + wave);
              }
              ctx.stroke();
            }
            const links = [
              [0.62, 0.7, 0.74, 0.62],
              [0.74, 0.62, 0.84, 0.72],
              [0.7, 0.78, 0.84, 0.72],
            ];
            links.forEach((link, index) => {
              const alpha = still ? 0.35 : 0.25 + 0.45 * Math.abs(Math.sin(t * 1.8 + index));
              ctx.strokeStyle = ink(pal.pulse, alpha);
              ctx.lineWidth = Math.max(1.5, w / 700);
              ctx.beginPath();
              ctx.moveTo(w * link[0], h * link[1]);
              ctx.lineTo(w * link[2], h * link[3]);
              ctx.stroke();
            });
            ctx.fillStyle = ink(pal.trace, 0.75);
            ctx.font = Math.max(12, Math.floor(w / 120)) + "px sans-serif";
            ctx.fillText(still ? "INSTRUMENT STILL" : "INSTRUMENT LIVE", 36, h - 14);
          }
          function loop(time) {
            if (document.hidden) { raf = 0; return; }
            draw(time || 0);
            if (reduced()) { raf = 0; return; }
            raf = window.requestAnimationFrame(loop);
          }
          function kick() {
            if (raf) window.cancelAnimationFrame(raf);
            raf = 0;
            resize();
            if (document.hidden) return;
            raf = window.requestAnimationFrame(loop);
          }
          window.addEventListener("resize", kick);
          document.addEventListener("visibilitychange", () => {
            if (document.hidden) {
              if (raf) window.cancelAnimationFrame(raf);
              raf = 0;
              return;
            }
            kick();
          });
          const watch = new MutationObserver(() => {
            severity = document.body.dataset.backdropSeverity || "UNKNOWN";
            if (!raf && !document.hidden) kick();
          });
          watch.observe(document.body, { attributes: true, attributeFilter: ["data-backdrop-severity"] });
          watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-console-motion"] });
          const media = window.matchMedia("(prefers-reduced-motion: reduce)");
          if (media.addEventListener) media.addEventListener("change", kick);
          kick();
        }
        // END hud-backdrop
