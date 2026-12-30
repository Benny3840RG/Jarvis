          // Phone voice (owner request, 25 Dec 2026). iPhone browsers often cannot turn speech into
          // text, so there the page records one sentence at a time and the Lenovo gets it transcribed.
          // It has the same shape as the browser's own recogniser, so everything else works unchanged.
          // The microphone turns itself off after a quiet spell: nothing is recorded all day.
          function voiceSegmenter(rate, on) {
            var floor = 0.004;
            var lead = [];
            var leadSize = 0;
            var chunks = [];
            var size = 0;
            var loudRun = 0;
            var quietRun = 0;
            var voiced = 0;
            var quietest = 1;
            var speaking = false;
            function ms(samples) { return samples * 1000 / rate; }
            function finish(cut) {
              var enough = ms(voiced) >= 200;
              var said = chunks;
              var length = size;
              // Steady noise, such as a generator, has no quiet moments: learn it instead of recording it for ever.
              if (cut) floor = Math.min(0.08, Math.max(floor, quietest));
              speaking = false;
              chunks = []; size = 0; lead = []; leadSize = 0; quietRun = 0; voiced = 0; loudRun = 0;
              if (!enough) { on.drop(); return; }
              var joined = new Float32Array(length);
              var at = 0;
              said.forEach(function (part) { joined.set(part, at); at += part.length; });
              on.segment(joined);
            }
            return {
              speaking: function () { return speaking; },
              push: function (samples, overNolan) {
                if (!samples.length) return;
                var sum = 0;
                for (var i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
                var level = Math.sqrt(sum / samples.length);
                if (typeof onNolanHears === "function") onNolanHears(level);
                var threshold = Math.max(0.006, floor * 3) * (overNolan ? 2 : 1);
                if (!speaking) {
                  lead.push(samples);
                  leadSize += samples.length;
                  // Keep the moment before it was sure, so the first word is not clipped.
                  while (lead.length > 1 && ms(leadSize - lead[0].length) >= 400) leadSize -= lead.shift().length;
                  if (level <= threshold) {
                    loudRun = 0;
                    floor = Math.min(0.08, Math.max(0.0005, floor * 0.95 + level * 0.05));
                    return;
                  }
                  loudRun += samples.length;
                  if (ms(loudRun) < 120) return;
                  speaking = true;
                  chunks = lead; size = leadSize; voiced = loudRun; quietRun = 0; quietest = level;
                  lead = []; leadSize = 0;
                  on.start();
                  return;
                }
                chunks.push(samples);
                size += samples.length;
                quietest = Math.min(quietest, level);
                if (level < threshold * 0.6) quietRun += samples.length; else { quietRun = 0; voiced += samples.length; }
                if (ms(quietRun) >= 800) finish(false);
                // Short pieces while he talks, so "stop" is not stuck behind his own voice.
                else if (ms(size) >= (overNolan ? 5000 : 24000)) finish(true);
              },
            };
          }
          function voiceWav(samples, rate) {
            var view = new DataView(new ArrayBuffer(44 + samples.length * 2));
            function tag(at, letters) { for (var i = 0; i < 4; i += 1) view.setUint8(at + i, letters.charCodeAt(i)); }
            tag(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); tag(8, "WAVE"); tag(12, "fmt ");
            view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
            view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
            tag(36, "data"); view.setUint32(40, samples.length * 2, true);
            for (var i = 0; i < samples.length; i += 1) view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
            return view.buffer;
          }
          function voiceDownsampler(from, to) {
            var step = from / to;
            var phase = 0;
            var sum = 0;
            var count = 0;
            return function (input) {
              var out = [];
              for (var i = 0; i < input.length; i += 1) {
                sum += input[i]; count += 1; phase += 1;
                if (phase >= step) { out.push(sum / count); sum = 0; count = 0; phase -= step; }
              }
              return new Float32Array(out);
            };
          }
          function canRecordVoice(view) {
            var nav = view.navigator;
            return !!(nav && nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === "function" && (view.AudioContext || view.webkitAudioContext));
          }
          // An iPad calls itself a Mac, but no Mac has a touch screen.
          function onAppleTouch(view) {
            var nav = view.navigator || {};
            return /iPhone|iPad|iPod/.test(nav.userAgent || "") || (/Macintosh/.test(nav.userAgent || "") && nav.maxTouchPoints > 1);
          }
          // host: what the recorder needs from the console around it.
          function RecordedRecognition(view, host) {
            var self = this;
            var ended = false;
            var stream = null;
            var context = null;
            var node = null;
            var queue = Promise.resolve();
            var pending = 0;
            var failures = 0;
            var toldAt = 0;
            var segmenter = null;
            self.recorded = true;
            self.starting = true;
            self.busy = function () { return pending > 0 || !!(segmenter && segmenter.speaking()); };
            function heard(text, isFinal) {
              toldAt = host.clock();
              if (self.onresult) self.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: isFinal })] });
            }
            function end(error) {
              if (ended) return;
              ended = true;
              if (view.document && view.document.removeEventListener) view.document.removeEventListener("visibilitychange", hidden);
              if (node) { node.onaudioprocess = null; try { node.disconnect(); } catch (e) { /* best-effort */ } }
              if (stream) stream.getTracks().forEach(function (track) { track.onended = null; track.stop(); });
              if (context) try { context.onstatechange = null; var closing = context.close(); if (closing && closing.catch) closing.catch(function () { /* already closed */ }); } catch (e) { /* best-effort */ }
              if (error && self.onerror) self.onerror({ error: error });
              if (self.onend) self.onend();
            }
            function hidden() { if (view.document.hidden) end("idle"); }
            function transcribe(samples, rate) {
              pending += 1;
              queue = queue.then(function () {
                if (ended) return null;
                var stop = typeof AbortController === "function" ? new AbortController() : null;
                var timer = setTimeout(function () { if (stop) stop.abort(); }, 20000);
                return view.fetch("/api/v1/hud/transcribe", Object.assign({
                  method: "POST", credentials: "same-origin",
                  headers: { "content-type": "audio/wav", accept: "application/json" }, body: voiceWav(samples, rate),
                }, stop ? { signal: stop.signal } : {})).then(function (response) {
                  if (response.ok) return response.json();
                  var error = new Error("transcribe " + response.status);
                  error.status = response.status;
                  throw error;
                }).finally(function () { clearTimeout(timer); });
              }).then(function (data) {
                pending -= 1;
                if (ended || !data) return;
                failures = 0;
                var text = String(data.text || "").trim();
                if (text) heard(text, true); else host.nothing();
                // The next sentence has already started: say so again, now the last one is dealt with.
                if (!ended && self.busy()) heard("…", false);
              }, function (error) {
                pending -= 1;
                if (ended) return;
                host.nothing();
                failures += 1;
                if (error.status === 503 || error.status === 404) end("recorder-off");
                else if (error.status === 429) end("recorder-limit");
                else if (failures >= 2) end("recorder-failed");
                else host.notice("I couldn't make that out. Say it again.");
              });
            }
            self.start = function () {
              // Made inside the tap: an iPhone keeps audio started any later silent.
              context = new (view.AudioContext || view.webkitAudioContext)();
              if (context.resume) { var resumed = context.resume(); if (resumed && resumed.catch) resumed.catch(function () { /* retried below */ }); }
              view.navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (opened) {
                stream = opened;
                if (ended) { stream.getTracks().forEach(function (track) { track.stop(); }); return; }
                var rate = Math.min(16000, context.sampleRate);
                var shrink = voiceDownsampler(context.sampleRate, rate);
                segmenter = voiceSegmenter(rate, {
                  start: function () { heard("…", false); },
                  drop: function () { if (!pending) host.nothing(); },
                  segment: function (samples) { transcribe(samples, rate); },
                });
                node = context.createScriptProcessor(2048, 1, 1);
                node.onaudioprocess = function (event) {
                  if (ended) return;
                  segmenter.push(shrink(event.inputBuffer.getChannelData(0)), host.speaking());
                  if (segmenter.speaking()) { if (host.clock() - toldAt >= 1000) heard("…", false); }
                  else if (!pending && host.quiet()) end("idle");
                };
                context.createMediaStreamSource(stream).connect(node);
                node.connect(context.destination);
                // A phone call or a locked screen takes the microphone away without an error.
                stream.getTracks().forEach(function (track) { track.onended = function () { end("idle"); }; });
                context.onstatechange = function () { if (context.state === "interrupted" || context.state === "closed") end("idle"); };
                if (context.state === "suspended" && context.resume) { var again = context.resume(); if (again && again.catch) again.catch(function () { end("audio-capture"); }); }
                if (view.document && view.document.addEventListener) view.document.addEventListener("visibilitychange", hidden);
                self.starting = false;
                if (self.onstart) self.onstart();
              }).catch(function (error) {
                end(error && (error.name === "NotAllowedError" || error.name === "SecurityError") ? "not-allowed" : "audio-capture");
              });
            };
            self.abort = function () { end(""); };
          }
