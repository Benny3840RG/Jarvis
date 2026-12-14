import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { defaultQuoteValidUntil, quoteLocalDate } from "../src/quotes/quoteDates.js";

describe("quote dates", () => {
  it("counts 30 days from the Melbourne issue date", () => {
    // 8 pm UTC on 28 July is 29 July in Melbourne.
    assert.equal(defaultQuoteValidUntil(Date.parse("2026-07-28T20:00:00.000Z")), "2026-08-28");
    assert.equal(defaultQuoteValidUntil(Date.parse("2026-12-15T01:00:00.000Z")), "2027-01-14");
  });

  it("keeps years below 100 as written", () => {
    const instant = new Date(0);
    instant.setUTCFullYear(50, 0, 1);
    instant.setUTCHours(0);
    assert.equal(quoteLocalDate(instant.getTime()), "0050-01-01");
    assert.equal(defaultQuoteValidUntil(instant.getTime()), "0050-01-31");
  });
});
