# Quote PDF

When a quote revision is finalized, Jarvis renders one PDF for it and stores it.
`GET /api/v1/quotes/{quoteId}/revisions/{revision}/pdf` returns that stored file.
Jarvis never sends it: the owner downloads it and sends it from his own email or
phone.

## Layout (owner decision, 2026-12-07)

The layout follows the owner's existing invoice style: a black header with an
orange rule, orange accents and a black footer.

- **Header:** business name, ABN, phone, email and address, all from the
  finalize request's `issuer`. Also "QUOTE" with the quote number, the date
  finalized, the valid-until date, and the revision number (shown only from
  revision 2). If the contact details are too long to fit in the header,
  they move into a FROM block above "Prepared for", which continues onto the
  next page if needed.
- **Prepared for:** the client's name, address, email and phone, from `client`.
- **Lines:** priced ex GST, with QTY, UNIT PRICE (EX GST) and AMOUNT (EX GST)
  columns.
- **Totals:** subtotal ex GST, GST, and **TOTAL (INC GST)** as the headline
  figure. Then two more rows: the deposit due on acceptance (30% of the total
  inc GST, to the cent) and the balance due on completion. The two always add
  up to the total exactly.
- **Notes:** the revision's notes. Line breaks are kept, so scope and exclusions
  can go on separate lines.
- **To accept this quote:** three numbered steps:
  1. Reply "I accept Quote …" by email, or text it to the issuer's phone, or
     sign and send a photo.
  2. Pay the deposit. The step names the amount and the payment reference.
  3. We will contact you to book a start date.

  Then the valid-until date, and name, signature and date lines.

- **Bank transfer details:** shown beside "To accept" when the server has bank
  details set (see below). It lists account name, BSB, account number, PayID if
  set, and the quote number as the payment reference. With no bank details set,
  step 2 says payment details are sent when the client accepts.
- There is no staged-payment line (owner decision, 2026-12-07).
- **Terms line:** "Prices are in Australian dollars…". When the revision has
  `termsIncluded`, it adds "Terms and conditions form part of this quote."
- **Footer:** page number, and the revision fingerprint in small
  print. The fingerprint is how a printed copy is traced to the exact revision.

A typical quote with a few lines fits on one page, with or without bank
details. A test checks this.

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

## Not yet done

- **Logo.** There is no logo slot yet, because the owner's logo is still being
  designed. Once it is final, embed it as an image in the header, left of the
  business name.
- **Validity.** "Valid 30 days" is not filled in automatically. Set
  `validUntil` on the revision before finalizing, or the quote shows no
  valid-until date.
- **Date.** The date is taken from the finalize time in UTC. A quote finalized
  before 10 or 11 am in Victoria shows the previous day.

PDFs already stored for earlier finalized quotes are kept as they were. Only
quotes finalized after this change use the new layout.
