# Quote PDF

When a quote revision is finalized, Jarvis renders one PDF for it and stores it.
`GET /api/v1/quotes/{quoteId}/revisions/{revision}/pdf` returns that stored file.
Jarvis never sends it: the owner downloads it and sends it from his own email or
phone.

## Layout (owner decisions, 2026-12-07)

The layout follows the owner's invoice (#187): a black header with an orange
rule, small spaced capital labels with an orange marker, and a plain footer.
It was redesigned after the owner said the first versions were "cramped messy
and poorly written".

- **Header:** the business name in capitals; under it, when a tagline is set
  (see "Tagline" below), a short orange rule and the tagline in italics. On the
  right, "QUOTE" with the quote number, the issue date (the date finalized, in Melbourne time),
  "Valid for N days" (days from the issue date to `validUntil`; owner feedback,
  10 Dec 2026), and the revision number (shown only from revision 2). If
  `validUntil` is not after the issue date, the date itself is shown as "Valid
  until …".
- **Validity default:** a quote finalized without `validUntil` gets one 30
  days after its issue date (Melbourne time), so it reads "Valid for 30 days".
  The date is stored on the finalized revision and covered by its fingerprint,
  so follow-ups and the operations inbox see the same expiry. A `validUntil`
  set on the draft is kept as it was.
- **Prepared for / Address:** a light panel with the client's name, email and
  phone on the left, and the client's address on the right.
- **Quote notes** (owner feedback, 10 Dec 2026: before the pricing): one
  full-width bullet per line of the revision's notes. Omitted when there are no
  notes.
- **Line items:** a numbered table priced ex GST, with QTY, UNIT PRICE (EX GST)
  and AMOUNT (EX GST) columns.
- **Below the table:**
  - **Payment terms** on the left, beside the **totals** (subtotal ex GST, GST,
    and **TOTAL (INC GST)** in a light orange row with an orange border, like the payment reference). The terms are fixed text:
    - the 30% deposit amount, payable to accept the quote;
    - the balance amount, due on completion;
    - the payment reference, or "Payment details are sent when you accept";
    - work outside the quote priced separately;
    - "Our terms and conditions form part of this quote", when `termsIncluded`.

    The deposit and balance always add up to the total exactly. There is no
    staged-payment line. The "Prices are in Australian dollars…" line was
    removed (owner feedback, 10 Dec 2026).

  - **Accepting this quote** and **Bank transfer details**, side by side in
    matching boxes with aligned tops; each box is as tall as its own content, so the acceptance box has no empty gap (owner feedback, 10 Dec 2026).
    The acceptance box has a thank-you, then "Paying the deposit of $… confirms
    your acceptance of this quote" (owner idea, 10 Dec 2026). Without bank
    details it adds "For the payment details, just reply to this email (or
    text the issuer's phone) and we'll send them through." It ends with "Once
    it's received, we'll text you to confirm and give you an approximate start
    date", or "we'll be in touch" when the client has no phone number. Validity is in
    the header, not here. There are no signature lines. Nothing in Jarvis sends
    that text yet: the owner sends it. The bank box is shown only when the
    server has bank details set (see below); without them the acceptance box
    spans the page. The bank box lists account name, BSB, account number, PayID
    if set, and the quote number as the highlighted payment reference.

  Notes or terms taller than the space left continue line by line on the next
  page.

- **Footer, every page:** the business name, ABN, phone, email and address on
  one line (it wraps if long), the page number, and a short "Ref" made of the
  last 12 characters of the revision fingerprint. The full fingerprint is in
  the PDF's comments and document ID.

A typical quote with a few lines fits on one page, with or without bank
details. A test checks this. Long quotes continue on further pages, each with
a compact header and the table header repeated.

## Bank details (server settings)

The repository is public, so bank details are never in the code. They are
environment variables on the Convex deployment that renders the PDF:

```sh
npx convex env set JARVIS_QUOTE_BANK_ACCOUNT_NAME "<account name>"
npx convex env set JARVIS_QUOTE_BANK_BSB "<123-456>"
npx convex env set JARVIS_QUOTE_BANK_ACCOUNT_NUMBER "<account number>"
npx convex env set JARVIS_QUOTE_PAYID "<PayID, optional>"
```

- **None set:** the quote prints no bank details.
- **Name, BSB and account number all set:** they are printed.
- **Only some of them set:** finalize fails with
  `quote-pdf-payment-config-incomplete`. A half-configured server never prints
  partial bank details.
- **Malformed values** fail with `quote-pdf-payment-invalid`. Examples: a BSB
  that is not six digits, or an account number with letters.

The details are printed only into the stored PDF bytes. No separate record of
them is stored or backed up. Changing them affects quotes finalized afterwards,
not stored PDFs.

## Tagline (server setting)

The line under the business name is an environment variable on the Convex
deployment, like the bank details:

```sh
npx convex env set JARVIS_QUOTE_TAGLINE "<tagline>"
```

- **Unset or blank:** no tagline and no orange rule under the name.
- **More than 100 characters, or characters the PDF font cannot print:**
  finalize fails with `quote-pdf-tagline-invalid`.

Changing it affects quotes finalized afterwards, not stored PDFs.

## Not yet done

- **Logo.** There is no logo slot yet, because the owner's logo is still being
  designed. Once it is final, embed it as an image in the header, left of the
  business name.

PDFs already stored for earlier finalized quotes are kept as they were. Only
quotes finalized after this change use the new layout.
