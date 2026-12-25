          // Each sentence is its own recording and they come back up to 6 dB apart, so every clip is
          // brought to one loudness before it plays. Pauses are left out of the measurement.
          var NOLAN_LOUDNESS = 0.12;
          function evenGain(samples, rate) {
            var step = Math.max(1, Math.round(rate / 50));
            var powers = [];
            var peak = 0;
            for (var start = 0; start < samples.length; start += step) {
              var end = Math.min(samples.length, start + step);
              var sum = 0;
              for (var i = start; i < end; i += 1) { sum += samples[i] * samples[i]; peak = Math.max(peak, Math.abs(samples[i])); }
              powers.push(sum / (end - start));
            }
            var loudest = powers.reduce(function (most, power) { return Math.max(most, power); }, 0);
            if (loudest < 0.00001) return 1;
            var voiced = powers.filter(function (power) { return power > loudest * 0.01; });
            var level = Math.sqrt(voiced.reduce(function (total, power) { return total + power; }, 0) / voiced.length);
            // Never so loud that the peaks distort.
            return Math.min(NOLAN_LOUDNESS / level, 0.97 / peak, 4);
          }
          // Anything that goes wrong here plays the clip as it came.
          function evenVoice(blob) {
            var Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
            if (!Offline || !blob || typeof blob.arrayBuffer !== "function") return Promise.resolve(blob);
            return blob.arrayBuffer().then(function (bytes) {
              return new Promise(function (resolve, reject) { new Offline(1, 1, 44100).decodeAudioData(bytes, resolve, reject); });
            }).then(function (sound) {
              var samples = sound.getChannelData(0);
              var gain = evenGain(samples, sound.sampleRate);
              return new window.Blob([voiceWav(samples.map(function (sample) { return sample * gain; }), sound.sampleRate)], { type: "audio/wav" });
            }).catch(function () { return blob; });
          }
          // Speaks a reply handed over in pieces: each is fetched in NOLAN's voice while the one
          // before it plays, so he starts on the first sentence instead of waiting for the last.
          function startSpokenReply() {
            var generation = ++speechGeneration;
            var parts = [];
            var fetching = Promise.resolve();
            var playing = false;
            var ended = false;
            var inBrowser = (nolanVoice === "browser" && Date.now() < nolanVoiceRetryAt) || typeof fetch !== "function" || typeof window.Audio !== "function" || !window.URL || typeof window.URL.createObjectURL !== "function";
            speechInFlight = false;
            stopNolanAudio();
            function live() { return generation === speechGeneration; }
            // The browser voice cannot queue neatly, so it reads whatever is left in one go at the end.
            function useBrowser(part) {
              inBrowser = true;
              playing = false;
              if (part) parts.unshift(part);
              next();
            }
            // Any failure keeps the browser voice for 5 minutes before ElevenLabs is tried again.
            function fallBack(part) { nolanVoice = "browser"; nolanVoiceRetryAt = Date.now() + 300000; if (live()) useBrowser(part); }
            function next() {
              if (!live() || playing) return;
              if (inBrowser) {
                if (!ended) return;
                var rest = parts.map(function (part) { return part.text; }).join(" ");
                parts = [];
                if (rest) browserSpeak(rest, generation); else speechInFlight = false;
                return;
              }
              var part = parts.shift();
              if (!part) {
                if (ended) { speechInFlight = false; noteSpeechEnded(); speechStatus("NOLAN finished speaking."); }
                return;
              }
              playing = true;
              part.audio.then(function (blob) { if (live()) play(part, blob); }, function () { fallBack(part); });
            }
            function play(part, blob) {
              if (!blob) { useBrowser(part); return; }
              nolanVoice = "elevenlabs";
              var url = window.URL.createObjectURL(blob);
              var audio = nolanAudioPlayer() || new window.Audio();
              nolanAudio = audio;
              var done = function () { try { window.URL.revokeObjectURL(url); } catch (error) { /* best-effort */ } if (nolanAudio === audio) nolanAudio = null; };
              audio.onended = function () { if (!live()) return; done(); playing = false; next(); };
              audio.onerror = function () { if (!live()) return; done(); fallBack(part); };
              audio.src = url;
              // The swarm page moves with his voice; the full HUD does not define this.
              if (typeof onNolanAudio === "function") onNolanAudio(audio, blob);
              speechStatus("NOLAN is speaking.");
              var played = audio.play();
              // A browser that blocks playback says so with NotAllowedError: use the browser voice for
              // this reply only, because NOLAN's voice works again after the next tap.
              if (played && typeof played.catch === "function") played.catch(function (error) {
                if (!live()) return;
                done();
                if (error && error.name === "NotAllowedError") { nolanPlayerUnlocked = false; useBrowser(part); }
                else fallBack(part);
              });
            }
            return {
              say: function (label) {
                var text = String(label || "");
                if (!live() || !text) return;
                noteSpeech(text);
                if (text.length > 900) inBrowser = true;
                var part = { text: text, audio: null };
                if (!inBrowser) {
                  if (!speechInFlight) speechStatus("Fetching NOLAN's voice.");
                  // One request at a time, and none for a reply that has been stopped: speech is billed by the character.
                  part.audio = fetching.then(function () {
                    if (!live() || inBrowser) return null;
                    return fetch("/api/v1/hud/speech", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", accept: "audio/mpeg" }, body: JSON.stringify({ text: text }) }).then(function (response) {
                      if (!response.ok) throw new Error("speech " + response.status);
                      return response.blob();
                    }).then(evenVoice);
                  });
                  fetching = part.audio.catch(function () { /* handled when this piece is due */ });
                  speechInFlight = true;
                }
                parts.push(part);
                next();
              },
              end: function () { ended = true; next(); },
            };
          }
          function speak(label) {
            var reply = startSpokenReply();
            reply.say(label);
            reply.end();
          }
          // An ordinary answer is one JSON body. A conversation arrives as lines: pieces to say, then the result.
          function readSpokenResponse(response, current) {
            var type = response.headers && typeof response.headers.get === "function" ? response.headers.get("content-type") : "";
            if (!response.ok || !/x-ndjson/.test(type || "") || !response.body || typeof response.body.getReader !== "function") return readResponse(response);
            var reader = response.body.getReader();
            var decoder = new TextDecoder();
            var buffered = "";
            var shown = "";
            var spoken = null;
            var result = null;
            function take(line) {
              if (!line.trim()) return;
              var data = JSON.parse(line);
              if (data.result) result = data.result;
              if (typeof data.say !== "string" || !current()) return;
              if (!spoken) spoken = startSpokenReply();
              shown = shown ? shown + " " + data.say : data.say;
              var el = document.getElementById("voice-result");
              if (el) { el.textContent = shown; el.setAttribute("data-tone", "ok"); }
              spoken.say(data.say);
            }
            function read() {
              return reader.read().then(function (chunk) {
                buffered += decoder.decode(chunk.value || new Uint8Array(0), { stream: !chunk.done });
                var lines = buffered.split("\n");
                buffered = lines.pop();
                lines.forEach(take);
                if (!chunk.done) return read();
                if (!result) throw new Error("Voice reply ended early.");
                return Object.assign({}, result, { spoken: spoken });
              });
            }
            return read();
          }
