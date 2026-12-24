# NOLAN job workbench

The workbench keeps track of **what you're working on** with NOLAN: which job,
its quote, changes you've mentioned that aren't on the quote yet, a hold, and
the last quote change you saved. It is how NOLAN answers "what did we settle on
for that deck?" and "where did we get to yesterday?", including after a
restart.

It holds **no quote figures**. Labour and totals live only in the quote
register. A labour change by voice goes through the quote path from #973
(`docs/operators/voice.md`, "Changing a draft quote's labour"): NOLAN reads it
back, you say `Nolan confirm`, and `Nolan undo` reverses it. The workbench only
supplies the quote of the job you're on when you don't name one.

Deterministic: no model call, no API spend. It writes only
`data/jarvis-workbench.json` (or `$JARVIS_DATA_DIR/jarvis-workbench.json`).
**It never finalizes or sends a quote, and it never contacts anyone.**

## What to say

Every line needs the wake word. A short greeting first is fine
(`Morning, Nolan. …`).

| You say                                                                                                         | What happens                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Nolan, what did we settle on for that deck?` (also `what's the latest on …`, `open the …`, `let's look at …`)  | Finds the job, reads the last finalized quote revision (or says a later revision is still a draft) and job notes, labelled "not a commitment". That job and its quote become what we're on.      |
| `Nolan, make the screen vertical, last bay only. Allow eight hours at a hundred an hour. Leave materials open.` | The labour goes to the quote path as `on quote BTQ-0001 allow eight hours at a hundred an hour, leave materials open`: read back, nothing saved yet. The screen change is noted against the job. |
| `Nolan confirm`                                                                                                 | The quote path saves the labour on a draft revision. The workbench records the read-back as the last saved change.                                                                               |
| `Nolan, actually make that six. What changed?`                                                                  | The quote path's own correction: `$600 ex GST, down $200 from $800`, saved on `Nolan confirm`.                                                                                                   |
| `Nolan, show me on my phone`                                                                                    | Points you to the **Job draft** card on the HUD Today view.                                                                                                                                      |
| `Nolan, hold off sending`                                                                                       | Records the hold. Nothing could have been sent anyway.                                                                                                                                           |
| `Nolan, read me the quote` / `Nolan, what changed?`                                                             | Reads the quote as the register holds it now, or the last saved change.                                                                                                                          |
| `Nolan, where did we get to yesterday?`                                                                         | Job and quote, last saved change, whether the draft revision is finalized, notes not on the quote, hold. "Earlier today" or "yesterday" in Melbourne time.                                       |
| `Morning, Nolan. What actually needs me today?`                                                                 | The rundown names the job when something waits on you: a draft revision not finalized, notes not on the quote, or a hold.                                                                        |

## Rules it keeps

- **One source of truth for figures.** The phone card and "read me the quote"
  read the quote register. The workbench file never holds an amount.
- **Never guesses a commitment.** If the quote register can't be read, NOLAN
  says so and gives no figures. Job notes are read as notes, not as an agreed
  scope.
- **Two jobs fit:** NOLAN asks one short question; your next answer picks it.
  The question lapses after 10 minutes or on any other request.
- **No job, no quote:** labour with no job in context gets "Which job is that
  for?". A job with no quote gets "There's no quote for … yet". Nothing changes.
- **Recogniser disagreement:** the same quote is added to the recogniser's
  other readings, so the quote path still refuses to guess between two figures.
- **A different job starts fresh:** notes, hold and last change belong to the
  job they were said for.
- **Unreadable record:** NOLAN says so and changes nothing. The file is left
  for you to inspect. A file from the first #974 builds (which kept draft
  figures) is read with its figures dropped and its context kept.
- **Backups:** `npm run backup` (archive v4) does not capture this file. Each
  manifest names it as a standing exclusion with how to recover it: copy the
  file, or ask "what did we settle on for …" again after a restore.

## Where to see it

- **Phone / HUD:** Today view → **Job draft** card: job, quote number, revision
  and status, the labour line and subtotal from the register, GST as recorded,
  notes not on the quote, the last saved change and NOLAN's last words. No send,
  approve or edit button. The Today header says "1 job draft to decide" while
  something waits on you.
- **API:** `GET /api/v1/workbench` (service token). See the OpenAPI contract.

## Try it

Labour by voice needs the quote register (Convex on). On the HUD Voice panel,
type or say, with a job that has a quote:

1. `Nolan, what did we settle on for the <a word from the job title>`
2. `Nolan, allow eight hours at a hundred an hour, leave materials open.` Check the read-back, then `Nolan confirm`.
3. `Nolan, actually make that six. What changed?`, then `Nolan confirm`.
4. Look at the Today view's Job draft card, then the quote on the quote page.
5. Restart the server, then `Nolan, where did we get to?`

`tests/workbenchHttp.test.ts` runs the same scenario over HTTP with an
in-memory quote register, including the restart.

## Not done yet

- Spoken checks on the Lenovo and the iPhone.
- A run against your Convex deployment.
- Change notes stay notes: putting them on the quote (as lines or notes) is a
  later step.
- An archive v4 group for this file (a backup format change, for the Jarvis
  gate).
