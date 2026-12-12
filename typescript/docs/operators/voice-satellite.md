# Hands-free NOLAN (voice satellite)

`npm run voice:satellite` lets NOLAN hear its name without a tap on **Talk**.
It runs on the machine that has the microphone (the Lenovo, beside the Jarvis
server) and feeds the same guarded voice API the HUD uses. Nothing about what
NOLAN may do changes: the wake word is still required, safe writes still read
back and wait for `Nolan confirm`, and staged changes still need owner
approval.

Merging this code enables nothing. The satellite only runs when you start it.

## How it works

1. `arecord` streams the microphone as 16 kHz mono audio.
2. A level-based detector cuts the stream into phrases. It learns the room's
   background noise and ignores anything quieter than speech.
3. Each phrase goes to a **local** whisper.cpp server on the same machine. No
   audio leaves the Lenovo.
4. A phrase is only acted on when it starts with `Nolan` (or the legacy
   `Jarvis`), optionally after one filler such as `hey` or `okay`. Everything
   else is dropped without being sent anywhere or logged.
5. The command goes to `POST /api/v1/voice/sessions/:id/utterances` on a
   `client` voice session, with the full heard phrase so the server checks the
   wake word again.
6. NOLAN's reply is spoken through `/api/v1/hud/speech` (the ElevenLabs voice)
   and played with `mpg123`. When that voice is not configured or fails, the
   satellite falls back to `espeak-ng`.
7. While NOLAN is speaking, and for a short moment after, the microphone is
   ignored so NOLAN never answers itself.

The satellite logs events (phrase ignored, command sent, reply decision,
failures) but never what was said.

## Setup on the Lenovo

These are installs on the machine itself, so they are the owner's call.

1. Plug in the USB microphone or speakerphone, then list capture devices:

   ```sh
   arecord -l
   ```

   Note the card name it shows (written below as `<card>`); the device is then
   `plughw:CARD=<card>,DEV=0`. Skip this to
   use the default microphone (the laptop's own mic works for a first try).

2. Install the audio tools (Ubuntu or Debian):

   ```sh
   sudo apt install alsa-utils mpg123 espeak-ng
   ```

3. Build whisper.cpp and download an English model (`base.en` is a good start
   on the Y50-70; `small.en` is more accurate but slower), then run its server
   on a free port. whisper.cpp's own default is 8080, so pick another:

   ```sh
   ./build/bin/whisper-server -m models/ggml-base.en.bin --host 127.0.0.1 --port 8178
   ```

4. With the Jarvis server running, start the satellite:

   ```sh
   JARVIS_SATELLITE_WHISPER_URL=http://127.0.0.1:8178/inference \
   JARVIS_SATELLITE_MIC_DEVICE=plughw:CARD=<card>,DEV=0 \
   npm run voice:satellite
   ```

5. Say `Nolan, give me the rundown`. NOLAN should answer without a tap.

## Settings

| Variable                           | Default                                      | Meaning                                                                                 |
| ---------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------- |
| `JARVIS_SATELLITE_WHISPER_URL`     | required                                     | whisper.cpp server `/inference` URL.                                                    |
| `JARVIS_SATELLITE_JARVIS_URL`      | `http://127.0.0.1:${JARVIS_HTTP_PORT:-3000}` | Jarvis server. Loopback needs no token.                                                 |
| `JARVIS_SATELLITE_TOKEN`           | none                                         | Service token. Required when the Jarvis URL is not loopback.                            |
| `JARVIS_SATELLITE_MIC_DEVICE`      | default device                               | ALSA capture device passed to `arecord -D`.                                             |
| `JARVIS_SATELLITE_CAPTURE_COMMAND` | `arecord` raw 16 kHz mono                    | JSON array, for another capture tool. It must write raw S16_LE 16 kHz mono to stdout.   |
| `JARVIS_SATELLITE_PLAYER_COMMAND`  | `["mpg123","-q","-"]`                        | JSON array; plays MP3 from stdin.                                                       |
| `JARVIS_SATELLITE_TTS_COMMAND`     | `["espeak-ng"]`                              | JSON array; the reply text is added as the last argument (no shell).                    |
| `JARVIS_SATELLITE_NOLAN_VOICE`     | `true`                                       | `false` skips the ElevenLabs voice and always uses the local voice.                     |
| `JARVIS_SATELLITE_WAKE_ALIASES`    | none                                         | Comma-separated single words whisper mishears for `Nolan` (for example `nolen,noland`). |
| `JARVIS_SATELLITE_WAKE_REPLY`      | empty                                        | Spoken when the wake word is heard on its own, for example `Yeah?`. Empty stays silent. |
| `JARVIS_SATELLITE_SILENCE_MS`      | `900`                                        | Pause that ends a phrase (300 to 3000).                                                 |
| `JARVIS_SATELLITE_MARGIN_DB`       | `12`                                         | How far above the room's noise speech must be (3 to 40). Raise it in a noisy workshop.  |

## Hardware options

Any USB microphone that Linux sees works. A speakerphone with built-in echo
cancellation is best, because NOLAN's own voice comes out of the same unit.
The laptop's built-in microphone is enough to try it before buying anything.

### Jabra Speak2 40 (owner's choice, 2026-12-12)

The Speak2 40 is a USB speakerphone with acoustic echo cancellation. Its cable
has both USB-A and USB-C plugs, so it goes straight into the Lenovo's USB-A
port. Jabra lists Mac and PC support but does not mention Linux, so treat the
first plug-in as a check:

1. Plug it in, then run `arecord -l` and `aplay -l`. It should appear in both
   lists as a USB audio card. If it does not, stop here: the Lenovo is not
   seeing it.
2. Make it the default sound output (Ubuntu: Settings → Sound → Output), so
   NOLAN's replies come out of the Jabra. Its echo cancelling only works when
   the sound plays through the same unit that is listening.
3. Point the satellite at its microphone with
   `JARVIS_SATELLITE_MIC_DEVICE=plughw:CARD=<card>,DEV=0`, using the card name
   from `arecord -l`.
4. Start with the default `JARVIS_SATELLITE_MARGIN_DB=12`. If NOLAN misses
   commands from across the workshop, lower it a step at a time; if it wakes on
   background noise, raise it.
5. Leave it a metre or more from the chainsaw bench or compressor if they run
   while you talk to NOLAN.

## Checks before relying on it

Run these on the Lenovo; the owner's spoken check is required before merge.

1. Talk normally near the mic without saying `Nolan`. The log shows only
   `phrase ignored (no-wake-word)` and nothing reaches Jarvis.
2. Say `Nolan, any unpaid invoices?` NOLAN answers aloud.
3. Say `Nolan add a task: test satellite`. NOLAN reads it back and asks for
   `Nolan confirm`; nothing is staged until you say it.
4. Say `Nolan cancel`. The read-back is cleared.
5. Stop the Jarvis server and say a command. NOLAN says it can't reach Jarvis.
6. Stop the whisper server. The log shows `transcriber-failed` and the
   satellite keeps running; start it again and commands work again.
