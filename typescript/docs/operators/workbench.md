# NOLAN job workbench

The workbench lets you talk through a job with NOLAN, change it by voice,
correct it, see it on your phone, and pick up where you left off the next day.

It is deterministic: no model call, no API spend. It reads your jobs
(Projects) and the quote register. It writes only its own record,
`data/jarvis-workbench.json` (or `$JARVIS_DATA_DIR/jarvis-workbench.json`).
**It never edits, finalizes or sends a quote, and it never contacts anyone.**
A working draft is not a quote.

## What to say

Every line needs the wake word (`Nolan, …`). The workbench only hears speech
the rest of NOLAN did not understand. Tasks, reminders, errands and the rundown
work exactly as before.

| You say                                                                                                                                     | NOLAN does                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `Nolan, what did we settle on for that deck?` (also `what's the latest on …`, `open the …`, `let's look at …`)                              | Finds the job. Reads the last finalized quote revision, any later working draft, and job notes (labelled "not a commitment").    |
| `Nolan, make the screen vertical, last bay only. Allow eight hours at a hundred an hour. Leave materials open.`                             | Makes a new draft version: one scope change, labour 8 h × $100 = $800, materials pending. Says what is still open.               |
| `Nolan, actually make that six. What changed?`                                                                                              | "Six" goes to the last figure you gave (hours here). Labour $600, down $200. The scope change is kept.                           |
| `Nolan, materials four hundred and fifty` / `Nolan, plus GST` / `Nolan, GST included` / `Nolan, make the rate a hundred and twenty an hour` | Sets that figure on the draft.                                                                                                   |
| `Nolan, what changed?` / `Nolan, read me the draft`                                                                                         | Reads the last change, or the whole draft.                                                                                       |
| `Nolan, show me on my phone`                                                                                                                | Points you to the **Job draft** card on the HUD Today view (the same record).                                                    |
| `Nolan, turn that into a quote revision`                                                                                                    | Reads the preview and points you to the **Make quote revision** button. Changes nothing.                                         |
| `Nolan, hold off sending`                                                                                                                   | Marks the draft on hold. Nothing could have been sent anyway.                                                                    |
| `Nolan, where did we get to yesterday?`                                                                                                     | Reads the job, draft version, figures and open decisions from the record, with "earlier today" or "yesterday" in Melbourne time. |

## Rules it keeps

- **Never guesses a commitment.** If the quote register can't be read (for
  example, no Convex), NOLAN says so and gives no figures. Job notes are read
  as notes, not as an agreed scope.
- **Two jobs fit:** NOLAN asks one short question ("2 jobs fit: Testerson deck
  or Sampleton deck. Which one?"). Your next answer (`Sampleton`, `the second
one`) picks it. The question lapses after 10 minutes or on any other request.
- **All or nothing.** If any part of a sentence isn't understood, nothing
  changes and NOLAN quotes the part it didn't follow.
- **Unsure what you said?** If the speech recogniser offers another reading with a different figure ("six" or "sixty"), NOLAN repeats both readings, asks you to say the figure again and changes nothing. Readings that differ only in wording go through.
- **No invented rates.** Hours without a rate use your default labour rate from
  business settings only if it is set (not $0). Otherwise NOLAN asks for one.
- **GST** is "not confirmed" unless the approved quote carries GST or you say
  `plus GST` / `GST included`.
- **No final figure while anything is open.** The subtotal is only given when
  labour and materials are both known, and it is never called a final quote.
- **Every change is a version.** The last 30 versions are kept for "what
  changed?".
- **Unreadable record:** NOLAN says the workbench can't be read and changes
  nothing. The file is left as it is for you to inspect. It is not overwritten
  or set aside.
- **Approved quote untouched.** The draft only references the approved
  revision. Turning a draft into a quote revision is a separate step that still
  needs your approval (not built yet).

## Turn a draft into a quote revision

Owner decision, 15 Dec 2026 ("Draft to quote = yes").

When the job's approved quote can be read (Convex on), the Job draft card shows
exactly what a new revision would hold, then a **Make quote revision** button:

> Make quote BTQ-0001 revision 3 as a draft: revision 2's lines plus Labour:
> Make the screen vertical, last bay only (6 × $100), adding $600 ex GST.
> Materials to be confirmed. Nothing is finalized or sent.

- **Your tap is the approval.** The phone asks you to confirm, then sends the
  exact draft id and version you saw. If the draft changed in between, the tap
  is refused and nothing changes.
- **What it makes:** the approved revision's lines are copied, then the draft's
  labour line is added (and a materials line, when materials have a figure).
  The changes and anything still open go in the notes. The old revision's valid-until date is cleared, so finalizing gives the new revision 30 days from its issue date. The result is a **draft**
  revision: review, finalize (AM-012) and send are the same separate steps as
  before.
- **Voice can't do it.** `Nolan, turn that into a quote revision` reads you the
  same preview and points you to the button. A wake word doesn't prove it's you.
- **Accepted quotes:** if the client accepted the approved revision, the preview
  says so. A new revision sets the quote back to open.
- **Refused, with the reason, when:** the quote has moved on since the draft
  started, the draft has no labour, you said GST is included (quote lines are
  ex GST), there's no approved quote (use New quote), or the quote register
  isn't connected.
- **Safe to tap twice or after a dropped connection.** Jarvis reads the quote
  back first. It finishes a half-done attempt on the same revision and never
  makes a second one. A repeat tap reports the existing revision.

## Where to see it

- **Phone / HUD:** Today view → **Job draft** card. It shows the job, version,
  "NOT A QUOTE · NOT SENT", each change, labour, materials, GST, subtotal (or
  "no total while items are open"), the approved quote it started from, what is
  still to decide, and NOLAN's last words. It refreshes after each workbench
  reply. There is no send, approve or edit button.
- **API:** `GET /api/v1/workbench` (service token). See the OpenAPI contract.

## Try it without a microphone

One command runs the whole scenario against the real HTTP server, with a fresh temporary data folder and a synthetic job, including a server restart. Your live records are not touched:

```bash
cd typescript && node --import tsx src/tools/runWorkbenchDemo.ts
```

Or by hand:
On the HUD Voice panel, type with the wake word:

1. `Nolan what did we settle on for the <a word from one of your job titles>`
2. `Nolan allow eight hours at a hundred an hour. Leave materials open.`
3. `Nolan actually make that six. What changed?`
4. Look at the Today view's Job draft card.
5. Restart the server, then type `Nolan where did we get to?`

## Not done yet

- Making a quote revision has been tested with a stand-in quote register only. It has not been run against your Convex deployment.
- The workbench file is not captured by `npm run backup`. Archive v4 manifests name it as an exclusion, with how to recover it. Copy the file by hand if you want the drafts kept.
- Spoken checks on the Lenovo and the iPhone have not been done.
