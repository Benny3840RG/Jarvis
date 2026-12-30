          function startRecognition() {
            var Recognition = recordVoice ? RecordedRecognition : window.SpeechRecognition || window.webkitSpeechRecognition;
            if (!Recognition || state.recognition || state.profilePending || state.profileFailed) return;
            var recognition = recordVoice ? new RecordedRecognition(window, recorderHost) : new Recognition();
            var recognitionGeneration = ++state.recognitionGeneration;
            state.recognition = recognition;
            recognition.continuous = true;
            recognition.interimResults = true;
            recognition.maxAlternatives = 5;
            recognition.lang = "en-AU";
            recognition.onresult = function (event) {
              if (state.recognition !== recognition || recognitionGeneration !== state.recognitionGeneration) return;
              var transcript = "";
              for (var i = event.resultIndex; i < event.results.length; i += 1) {
                transcript += event.results[i][0].transcript;
              }
              var heard = document.getElementById("voice-transcript");
              if (heard) heard.textContent = transcript || "—";
              var recognitionResult = finalVoiceRecognition(event);
              if (justTalk()) {
                if (recognitionResult) heardFinal(recognitionResult); else heardInterim(transcript);
                return;
              }
              if (!recognitionResult) return;
              var prepared = prepareVoiceDispatch(
                recognitionResult.transcript,
                true,
                recognitionResult.alternatives,
                WAKE_WORDS,
              );
              if (prepared) dispatch(prepared.transcript, prepared.isFinal, prepared.alternatives, prepared.heardTranscript);
            };
            // The recorder's microphone opens a moment after the tap, or once permission is given.
            recognition.onstart = function () { if (recognition.recorded && state.recognition === recognition) openAttention(); };
            var startedAt = voiceClock();
            var recognitionError = "";
            recognition.onerror = function (event) {
              if (state.recognition !== recognition || recognitionGeneration !== state.recognitionGeneration) return;
              var observed = (event && event.error) || "unknown";
              // The first terminal or unknown code is kept: a later recoverable code must not
              // downgrade it, and a later terminal code must not replace its notice.
              if (RECOGNITION_RECOVERABLE_ERRORS.indexOf(recognitionError) >= 0) recognitionError = observed;
            };
            recognition.onend = function () {
              // Stop, a profile switch and an explicit restart all advance the generation first,
              // so only an ending the browser chose on its own reaches the code below.
              if (state.recognition !== recognition || recognitionGeneration !== state.recognitionGeneration) return;
              state.recognition = null;
              var stopNotice = Object.prototype.hasOwnProperty.call(RECOGNITION_STOP_NOTICES, recognitionError)
                ? RECOGNITION_STOP_NOTICES[recognitionError]
                : "";
              state.recognitionShortEnds =
                voiceClock() - startedAt < RECOGNITION_SHORT_END_MS ? state.recognitionShortEnds + 1 : 0;
              if (recognitionError === "idle") {
                state.recognitionShortEnds = 0;
                discardHeld();
                closeAttention();
                return;
              }
              if (recognitionError === "recorder-off") canRecord = false;
              // Try the other way of hearing on the next tap, if this browser has one.
              if (recordVoice ? recognitionError === "recorder-off" && browserRecognition : canRecord && recognitionError === "service-not-allowed") {
                recordVoice = !recordVoice;
                explainListening();
                closeAttention();
                renderNotice("That way of hearing you didn't work here, so I've switched to another. Tap Talk again.");
                return;
              }
              var recoverable = RECOGNITION_RECOVERABLE_ERRORS.indexOf(recognitionError) >= 0;
              if (recoverable && state.recognitionShortEnds < RECOGNITION_SHORT_END_LIMIT) {
                // The browser ends a recognition session after a silence or a network
                // interruption. The microphone stays on until the operator presses Stop.
                startRecognition();
                // A profile switch in flight declines the restart; the control must then be usable again.
                if (!state.recognition) updateMicrophoneControls();
                return;
              }
              state.recognitionShortEnds = 0;
              updateMicrophoneControls();
              renderNotice(stopNotice
                ? "Microphone stopped: " + stopNotice + " (" + recognitionError + "). Enable the microphone again to resume."
                : !recoverable
                  ? "Microphone stopped: speech recognition ended with an unexpected error (" + recognitionError + "). Enable the microphone again to resume."
                  : "Microphone stopped: speech recognition keeps ending" + (recognitionError ? " (" + recognitionError + ")" : "") + ". Check the connection, then enable the microphone again.");
            };
            try { recognition.start(); }
            catch (error) {
              state.recognition = null;
              renderNotice("Microphone unavailable. Use typed commands or enable the microphone again.");
            }
            updateMicrophoneControls();
          }
