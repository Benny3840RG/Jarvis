/**
 * `npm run voice:satellite`: NOLAN listens for its name without a tap.
 *
 * Runs on the machine with the microphone (the Lenovo, next to the Jarvis
 * server). Needs `arecord` (alsa-utils), a local whisper.cpp server, and
 * optionally `mpg123` and `espeak-ng` for replies. See
 * `docs/operators/voice-satellite.md`.
 */

import { JarvisVoiceClient } from "../voice/satellite/jarvisVoiceClient.js";
import { VoiceSatellite, type SatelliteEvent } from "../voice/satellite/satellite.js";
import { readSatelliteConfig } from "../voice/satellite/satelliteConfig.js";
import { SpeechSegmenter } from "../voice/satellite/speechSegmenter.js";
import { CommandAudioSource, CommandSpeaker } from "../voice/satellite/systemAudio.js";
import { WhisperServerTranscriber } from "../voice/satellite/whisperTranscriber.js";

function log(event: SatelliteEvent): void {
  const time = new Date().toISOString();
  switch (event.type) {
    case "phrase-dropped":
      // What was said is never logged; only why it was not acted on.
      console.log(`${time} phrase ignored (${event.reason})`);
      return;
    case "wake-only":
      console.log(`${time} wake word heard on its own`);
      return;
    case "command-sent":
      console.log(`${time} command sent to Jarvis`);
      return;
    case "reply":
      console.log(`${time} Jarvis replied: ${event.decision}`);
      return;
    default:
      console.error(`${time} ${event.type}: ${event.message}`);
  }
}

let config;
try {
  config = readSatelliteConfig(process.env);
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : "Invalid satellite settings.");
  process.exit(2);
}

const client = new JarvisVoiceClient({
  baseUrl: config.jarvisUrl,
  ...(config.token === undefined ? {} : { token: config.token }),
});
const satellite = new VoiceSatellite({
  segmenter: new SpeechSegmenter({
    silenceMs: config.silenceMs,
    startMarginDb: config.startMarginDb,
  }),
  transcriber: new WhisperServerTranscriber({ url: config.whisperUrl }),
  link: client,
  speaker: new CommandSpeaker({
    ...(config.useNolanVoice ? { fetchAudio: (text: string) => client.speech(text) } : {}),
    playerCommand: config.playerCommand,
    ttsCommand: config.ttsCommand,
  }),
  wake: { aliases: config.wakeAliases },
  wakeOnlyReply: config.wakeOnlyReply,
  onEvent: log,
});
const source = new CommandAudioSource({
  command: config.captureCommand,
  onError: (message) => console.error(`${new Date().toISOString()} ${message}`),
});

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  source.stop();
  await satellite.idle();
  await client.close();
  process.exit(0);
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

console.log(`NOLAN satellite listening. Jarvis: ${config.jarvisUrl}`);
source.start((chunk) => satellite.acceptAudio(chunk));
