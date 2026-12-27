          // Just talk (owner request, 25 Dec 2026). Tapping Talk, saying his name or hearing his reply
          // opens NOLAN's attention: what is said next is for him, without his name in front. It closes
          // after a quiet spell, so a TV or a yarn with a mate is not sent to him all day. Client profile
          // only: the profiles that move equipment still need "Nolan" at the start of every command.
          var ATTENTION_MS = 30000;
          // A pause for breath ends a recogniser result, so wait this long for the rest of the sentence.
          var UTTERANCE_HOLD_MS = 600;
          // The recogniser finishes a little after the sound does.
          var ECHO_TAIL_MS = 1200;
          var attentionUntil = 0;
          var attentionTimer = null;
          var held = null;
          var heldTimer = null;
          var segmentOverlapped = null;
          var segmentAttended = false;
          var recentSpeech = [];
          var speechEndedAt = -Infinity;
          function justTalk() { return state.profile === "client"; }
          function attentive() { return justTalk() && (speechInFlight || voiceClock() < attentionUntil); }
          function laterOnce(run, ms) {
            var timer = setTimeout(run, ms);
            if (timer && typeof timer.unref === "function") timer.unref();
            return timer;
          }
          function renderListening(message) {
            var el = document.getElementById("voice-attention");
            if (state.micMuted) message = "Microphone muted. Tap the mic to resume.";
            if (el) el.textContent = message || (!state.recognition ? closedBecause || (recordVoice ? "Microphone off. Tap Talk when you want me." : "Microphone off.") : state.recognition.starting ? "Turning the microphone on. Tap Allow if you’re asked." : attentive() ? "Listening. Just talk." : justTalk() ? "Waiting. Say “Nolan” or tap Talk." : "Say “Nolan” before every command.");
            updateMicrophoneControls();
          }
          function howToWake() { return recordVoice ? "Tap Talk if you did." : "Say “Nolan” or tap Talk."; }
          // The recorder closes the microphone right after a message, so the message has to outlast it.
          var closedBecause = "";
          var recorderHost = {
            clock: voiceClock,
            speaking: function () { return speechInFlight; },
            quiet: function () { return !speechInFlight && !held && voiceClock() >= attentionUntil; },
            // Something made a noise but there were no words in it.
            nothing: function () {
              segmentOverlapped = null;
              segmentAttended = false;
              if (held) hold(0);
            },
            notice: function (message) { renderNotice(message); },
          };
          function explainListening() {
            var el = document.getElementById("voice-how");
            if (el && recordVoice) el.textContent = "Tap Talk and just talk. Ask me anything, or say “add milk to the shopping list”. The microphone turns off after a quiet spell; tap Talk to get me back. What you say is sent to ElevenLabs to be turned into text. If I get it wrong, say “Nolan undo”.";
          }
          function openAttention() {
            closedBecause = "";
            attentionUntil = voiceClock() + ATTENTION_MS;
            clearTimeout(attentionTimer);
            attentionTimer = laterOnce(function () { renderListening(); }, ATTENTION_MS + 50);
            renderListening();
          }
          function closeAttention(message) {
            attentionUntil = 0;
            clearTimeout(attentionTimer);
            if (message) closedBecause = message;
            renderListening(message);
          }
          // Called whenever he starts and stops talking.
          function noteSpeech(text) {
            var at = voiceClock();
            recentSpeech = recentSpeech.filter(function (item) { return at - item.at < 90000; });
            recentSpeech.push({ at: at, text: text });
          }
          function noteSpeechEnded() {
            speechEndedAt = voiceClock();
            if (state.recognition) openAttention();
          }
          function voiceWords(text) { return String(text).toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter(Boolean); }
          // His own voice coming back through the microphone is mostly made of words he just said.
          function soundsLikeNolan(text) {
            var words = voiceWords(text);
            var said = voiceWords(recentSpeech.map(function (item) { return item.text; }).join(" "));
            if (!words.length || !said.length) return false;
            return words.filter(function (word) { return said.indexOf(word) >= 0; }).length / words.length >= 0.6;
          }
          // His name as people say it and as the recogniser spells it. Undefined when it is not there.
          function afterLooseName(raw) {
            var text = voicePhrasePreservingCase(raw) || normalizeVoicePhrase(raw);
            var start = /^(?:(?:hey|hi|hello|ok|okay|so|and|um|uh|well|right|alright|yeah|g['’]?day)[\s,]+)*(?:nolan|nolen|nolin|nollan|nowlan|knowlan|jarvis)(?![\w'’])[\s.,!?;:]*(.*)$/i.exec(text);
            if (start) return start[1];
            // "What's on today, Nolan?" Questions only: "remind me to call Nolan" is about someone else.
            return /^(?:who|what|when|where|why|how|which|is|are|do|does|did|can|could|will|would|should)\b.*[\s,](?:nolan|nolen|jarvis)$/i.test(text) ? text : undefined;
          }
          // How long to wait for the rest of a sentence that stops part way, such as "remind me to
          // ring Dan about". Only the recorder's text has question marks to go by.
          function unfinishedMs(text, punctuated) {
            if (/(?:[,\u2026\u2013\u2014-]|\.\.\.|\b(?:and|or|but|because|about|for|to|the|a|an|of|with|from|at|by|into|my|your|our|his|her|their|whether|if|than|which|is|are|was|were|um|uh))\s*$/i.test(text)) return 2500;
            if (punctuated && /^(?:(?:hey|hi|ok|okay|so|and|nolan)[\s,]+)*(?:who|what|when|where|why|how|which|is|are|do|does|did|can|could|will|would|should)\b[^.?!]*$/i.test(text)) return 1500;
            return 0;
          }
          // The second half arrives with a capital, and often repeats the word he paused on.
          function joinHalves(first, second) {
            var last = voiceWords(first).pop();
            var words = second.split(/\s+/);
            if (words.length > 1 && last && last === voiceWords(words[0])[0]) words.shift();
            if (/^(?:The|A|An|And|Or|But|Because|About|For|To|Of|With|From|At|On|In|By|My|Whether|If)$/.test(words[0])) words[0] = words[0].toLowerCase();
            return first + " " + words.join(" ");
          }
          function discardHeld() {
            clearTimeout(heldTimer);
            held = null;
            segmentOverlapped = null;
            segmentAttended = false;
          }
          function sendHeld() {
            clearTimeout(heldTimer);
            var item = held;
            held = null;
            if (!item) return;
            openAttention();
            // The exact wake word goes the way it always has, so the server can check it for itself.
            var prepared = prepareVoiceDispatch(item.text, true, item.alternatives, VOICE_WAKE_WORDS);
            if (prepared) { dispatch(prepared.transcript, true, prepared.alternatives, prepared.heardTranscript); return; }
            var rest = afterLooseName(item.text);
            var text = rest === undefined ? voicePhrasePreservingCase(item.text) || normalizeVoicePhrase(item.text) : rest;
            if (text) dispatch(text, true, item.alternatives, undefined, item.named ? "named" : "open-mic");
          }
          function hold(ms) {
            clearTimeout(heldTimer);
            if (ms <= 0) sendHeld(); else heldTimer = laterOnce(sendHeld, ms);
          }
          // Both voices land in one long result while he talks, so listen inside it for a word that
          // means "stop" or his name, unless it is a word he is saying himself.
          function interruptedBy(text) {
            var said = voiceWords(recentSpeech.map(function (item) { return item.text; }).join(" "));
            return voiceWords(text).some(function (word) {
              return ["nolan", "nolen", "jarvis", "stop", "quiet", "shush"].indexOf(word) >= 0 && said.indexOf(word) < 0;
            });
          }
          function interrupt() {
            cancelSpeech();
            openAttention();
          }
          function heardInterim(text) {
            if (speechInFlight && interruptedBy(text)) interrupt();
            // A sentence begun while his attention was open counts, even if the time runs out before it ends.
            segmentAttended = segmentAttended || attentive();
            if (segmentOverlapped === null) segmentOverlapped = speechInFlight || voiceClock() - speechEndedAt < ECHO_TAIL_MS;
            // Still talking: keep waiting, but never for ever if the recogniser goes quiet.
            if (held) hold(4000);
          }
          function heardFinal(result) {
            var overlapped = segmentOverlapped === null ? speechInFlight : segmentOverlapped;
            var attended = segmentAttended || attentive();
            segmentOverlapped = null;
            segmentAttended = false;
            var text = result.transcript;
            if (!text) return;
            if (overlapped && soundsLikeNolan(text)) {
              if (speechInFlight && interruptedBy(text)) interrupt();
              return;
            }
            var rest = afterLooseName(text);
            var named = rest !== undefined;
            if (!named && !held && !attended) {
              renderListening("I heard you, but wasn't sure you meant me. " + howToWake());
              return;
            }
            if (speechInFlight && /^(?:please )?(?:stop|quiet|be quiet|shut up|enough|that['’]?s enough|hang on|wait)(?: (?:it|talking|please|mate))?$/i.test(normalizeVoicePhrase(named ? rest : text))) {
              discardHeld();
              interrupt();
              return;
            }
            // Talking over him stops him, the way it would with anyone.
            if (speechInFlight) cancelSpeech();
            if (named && !rest) { openAttention(); return; }
            held = held
              ? { text: joinHalves(held.text, text.trim()), alternatives: [], named: held.named }
              : { text: text, alternatives: result.alternatives, named: named };
            var recorder = state.recognition && state.recognition.recorded ? state.recognition : null;
            // The recorder has already waited for the pause, so only wait if there is more on its way
            // or he plainly has not finished.
            var rests = unfinishedMs(held.text, !!recorder);
            hold(!recorder ? Math.max(UTTERANCE_HOLD_MS, rests) : recorder.busy() ? 4000 : rests);
          }
