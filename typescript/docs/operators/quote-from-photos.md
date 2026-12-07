# Quote from photos (#949)

`POST /api/v1/quotes/photo-drafts` turns job-site photos into a draft scope.
It doesn't measure anything.

## What it does

- Takes 1–4 photos (JPEG, PNG or WebP, base64) and optional notes.
- A Claude vision call reports what the photos show: existing surface, access,
  drainage and fall, features to keep, visible services, edges and risks. Each
  finding cites the photo(s) it came from and is marked `visible` or
  `needs-site-check`.
- Returns suggested scope lines, questions for the client, what the photos
  don't show, and the fixed **on-site measurement checklist** (full area,
  option area, levels and fall, excavation depth, access width, services).

## What it never does

- **No measurements or prices.** A photo can't give reliable square metres
  (perspective, lens distortion and uneven ground all skew it). The response
  schema has no field for a length, area or price. Model output with an extra
  field, or citing a photo that wasn't sent, is rejected (503
  `photo-quote-invalid-output`). Jarvis never passes on a partial draft.
- **No storage.** Photos are analysed in memory and discarded, and no quote is
  created. Backup and restore are unchanged.

## On the HUD

Operations → **Quote from photos** (browser HUD at `/hud` only, including the
iPhone Home Screen icon; hidden inside ChatGPT). On a phone, tap **📷 Quote
from photos** on the Today screen to jump straight to it; on a phone the
controls are full width with large tap targets. Pick up to 4 photos, from the
camera or the library, add notes if you like, then tap **DRAFT SCOPE**. The
HUD shrinks each photo on the phone to a JPEG of at most 1280 px on the long
edge, smaller if needed to fit the limit, then shows:

1. **Measure on site:** the checklist, with tick boxes. Ticks aren't saved
   and clear on reload.
2. **Seen in the photos:** each finding with its photo number, tagged
   `visible` or `check on site`.
3. Suggested scope, questions for the client, and what the photos don't show.

Nothing is saved. Reloading the page clears the draft.

**Who can use it.** The HUD calls the route without a token, like its other
buttons: on a loopback bind the same-origin HUD page needs none. A page from
another website, or a non-loopback bind, still needs the service token (401).

**From a phone on site.** Open the Lenovo's HUD through Tailscale Serve
(`https://<lenovo>.<tailnet>.ts.net:9443/hud`; see `docs/deployment.md`,
"Tailscale Serve in front of a loopback bind"), with the Tailscale app signed
in on the phone. Only a signed-in tailnet login gets through; set
`JARVIS_TAILNET_OWNER_LOGINS` to limit it to your own. Anonymous (Funnel)
traffic gets 403 before any photo is analysed. The Lenovo must be on and
running Jarvis, and both devices need internet.

**iPhone HEIC photos.** The browser turns each photo into a JPEG before
sending. If it cannot open an iPhone HEIC file (usually one picked from the
Files app), the panel names the photo and says to pick it from the Photos
library instead, or to set Settings → Camera → Formats → Most Compatible.
Jarvis first opens a photo as an image and then retries with the browser's
bitmap decoder. Which iOS versions decode HEIC either way has not been
tested on a real iPhone.

## Workflow

1. Take the photos and send them, resized on the device to about 1280 px on
   the long edge. A very detailed photo (gravel, grass) is stepped down in
   size and quality, as far as 640 px, until it fits. Each photo is capped at 240,000 base64 characters so the
   request stays under the existing 1 MiB body limit.
2. Read the draft and take every checklist measurement on site with a tape or
   laser.
3. Tap **START A QUOTE FROM THIS** under the draft. The suggested scope is
   copied into the HUD's **New quote** form as lines, with quantity and price
   left blank. Enter each measured quantity and your price, pick or add the
   client, and tap **SAVE DRAFT QUOTE** (`POST /api/v1/quotes`). Then review →
   finalise as usual. See [hud.md](./hud.md#new-quote).

## Configuration

Off by default. Without it, the route answers 503 `photo-quote-unavailable`.

| Variable                                     | Meaning                                           |
| -------------------------------------------- | ------------------------------------------------- |
| `JARVIS_PHOTO_QUOTE_PROVIDER`                | `anthropic` to enable. Anything else disables it. |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | Same credential as voice conversation.            |
| `JARVIS_PHOTO_QUOTE_MODEL`                   | Optional. Default `claude-opus-5-5`.              |
| `JARVIS_PHOTO_QUOTE_TIMEOUT_MS`              | Optional. Default 120000, max 600000.             |

The call uses structured output at `high` effort, with server-side refusal
fallback. Each request is billed by the provider per photo and token.

## Not built yet

- Voice and MCP exposure. The route is `x-mcp-tool.exposed: false`.
- Keeping photos with the quote as evidence. That needs storage, backup and
  restore design first; see #734.
- No accuracy evaluation has been run against real job photos yet. The
  findings are suggestions to check on site, not facts.
