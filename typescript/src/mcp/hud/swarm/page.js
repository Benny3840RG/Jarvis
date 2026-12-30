(() => {
  "use strict";
  // Set by the shared voice console below, which is the same code the full HUD runs.
  let hudVoice = null;
  const byId = (id) => document.getElementById(id);

  // His voice: each clip is measured on the side, so nothing is put between him and the speaker.
  let clip = null;
  function onNolanAudio(audio, blob) {
    const playing = { audio, levels: null };
    clip = playing;
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Offline) return;
    blob
      .arrayBuffer()
      .then(
        (bytes) =>
          new Promise((resolve, reject) =>
            new Offline(1, 1, 44100).decodeAudioData(bytes, resolve, reject),
          ),
      )
      .then((sound) => {
        playing.levels = swarmLoudness(sound.getChannelData(0), sound.sampleRate);
      })
      .catch(() => {
        /* the swarm falls back to a steady pulse */
      });
  }
  // Your voice: the phone recorder says how loud it is; a browser recogniser only says a word arrived.
  let heard = 0;
  function onNolanHears(level) {
    heard = Math.max(heard, Math.min(1, level * 9));
  }

  /*hud:voice-console*/
  /*hud:include swarm/shore.js*/
  /*hud:include swarm/sky.js*/
  /*hud:include swarm/scene.js*/

  function pulse(rate) {
    return 0.45 + 0.35 * Math.abs(Math.sin((performance.now() / 1000) * rate));
  }
  function read() {
    heard *= 0.94;
    const mic = document.body.dataset.nolanMic;
    if (hudVoice && hudVoice.busy()) {
      // Fetching the first sentence counts as busy too, and nothing is playing yet.
      const sounding = clip && !clip.audio.paused && !clip.audio.ended;
      if (sounding && clip.levels)
        return {
          mode: "speaking",
          level: clip.levels[Math.floor(clip.audio.currentTime * 50)] || 0,
        };
      if (sounding || hudVoice.browserVoice()) return { mode: "speaking", level: pulse(5) };
      // Between two sentences he is still talking.
      if (document.body.dataset.swarm === "speaking") return { mode: "speaking", level: 0 };
      return { mode: "thinking", level: 0.25 };
    }
    if (hudVoice && hudVoice.thinking()) return { mode: "thinking", level: 0.25 };
    if (mic === "on") return { mode: "listening", level: Math.max(heard, 0.12) };
    return { mode: "idle", level: 0.1 };
  }

  const sun = byId("sun");
  function showMode(mode) {
    if (document.body.dataset.swarm === mode) return;
    document.body.dataset.swarm = mode;
    if (mode === "thinking") byId("voice-result").setAttribute("data-old", "");
    const stops = mode === "listening" || mode === "thinking" || mode === "speaking";
    byId("sun-label").textContent = stops ? "Stop" : "Talk";
    byId("sun-mic").toggleAttribute("hidden", stops);
    byId("sun-stop").toggleAttribute("hidden", !stops);
    sun.setAttribute("aria-label", stops ? "Stop" : "Talk to Nolan");
  }
  // One button. It stops whatever he is doing; otherwise it gets his attention.
  sun.addEventListener("click", () => {
    const mode = read().mode;
    if (mode === "thinking") byId("voice-stop").click();
    else if (mode === "speaking" || mode === "listening") hudVoice.hush();
    else if (document.body.dataset.nolanMic === "waiting") hudVoice.listen();
    else byId("voice-enable").click();
    showMode(read().mode);
  });
  // Typed words show as what you said, the same as spoken ones.
  byId("voice-typed").addEventListener("submit", () => {
    const words = byId("voice-text").value.trim();
    if (words) byId("voice-transcript").textContent = words;
  });

  setupVoiceConsole();

  const transcript = byId("voice-transcript");
  const answer = byId("voice-result");
  new MutationObserver(() => {
    const words = transcript.textContent.trim();
    transcript.hidden = !words || words === "—";
    heard = 1;
  }).observe(transcript, { childList: true, characterData: true, subtree: true });
  new MutationObserver(() => {
    answer.removeAttribute("data-old");
    byId("voice-how").hidden = true;
    answer.classList.toggle("long", answer.textContent.length > 150);
  }).observe(answer, { childList: true, characterData: true, subtree: true });

  if (byId("voice-enable").disabled) {
    byId("voice-attention").textContent = "This browser can't hear you, so type instead.";
    sun.disabled = true;
  }
  startSwarm(byId("swarm"), byId("sky"), sun, byId("water"), () => {
    const now = read();
    showMode(now.mode);
    return now;
  });
})();
