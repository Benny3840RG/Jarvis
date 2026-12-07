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

## Workflow

1. Take the photos and send them, resized on the device to about 1280 px on
   the long edge. Each photo is capped at 240,000 base64 characters so the
   request stays under the existing 1 MiB body limit.
2. Read the draft and take every checklist measurement on site with a tape or
   laser.
3. Create the quote with the measured values through `POST /api/v1/quotes`,
   then review → finalise as usual.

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

- HUD upload button. That's a HUD change, so it needs Benny's spoken check on
  the Lenovo before merge.
- Voice and MCP exposure. The route is `x-mcp-tool.exposed: false`.
- Keeping photos with the quote as evidence. That needs storage, backup and
  restore design first; see #734.
- No accuracy evaluation has been run against real job photos yet. The
  findings are suggestions to check on site, not facts.
