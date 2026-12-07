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
  figure.
- **Notes:** the revision's notes. Line breaks are kept, so scope and exclusions
  can go on separate lines.
- **Payment:** fixed text: a 30% deposit on acceptance with the balance on
  completion, or agreed stages for larger jobs.
- **To accept this quote:** reply to the email, or call or text the issuer's
  phone. It repeats the quote number and valid-until date, and has signature and
  date lines.
- **Terms line:** "Prices are in Australian dollars…". When the revision has
  `termsIncluded`, it adds "Terms and conditions form part of this quote."
- **Footer:** page number, and the revision fingerprint in small
  print. The fingerprint is how a printed copy is traced to the exact revision.

No bank details are printed on a quote; they belong on the invoice.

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
