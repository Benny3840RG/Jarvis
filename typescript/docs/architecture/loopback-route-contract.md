# Loopback HUD routes in the OpenAPI contract

Owner decision, 7 Dec 2026 (option A, PR #951).

## Purpose

Some routes need no Bearer token when the request comes from the same-origin
HUD page on a loopback bind. That includes a signed-in tailnet owner's phone
through Tailscale Serve. Examples: the HUD's task and reminder buttons, quote
outcomes, photo drafts, and the New quote form. Everywhere else they need the
service token. This note says how the contract describes that, so standard
OpenAPI tools never read these routes as public.

## Rule

- `security` lists the service token only: `[{ "serviceToken": [] }]`. Never add
  `{}` (anonymous) as an alternative. To any generic client, gateway or scanner,
  `{}` means "anonymous is valid on every deployment", which is not true here.
- The loopback exception is described only in the `x-jarvis-auth` extension:

  ```json
  "x-jarvis-auth": {
    "mode": "service-token-or-local-loopback",
    "anonymousScope": "local-serve-loopback-only"
  }
  ```

  The description repeats it in words ("Authentication is
  deployment-conditional: …").

- The code enforces the exception, not the contract. `@LocalLoopbackRoute()`
  plus `ServiceTokenGuard` allow the token-free call only on a loopback bind and
  only for a same-origin or local request. `tailnetAccess.ts` refuses proxied
  requests without a Tailscale login (and logins outside
  `JARVIS_TAILNET_OWNER_LOGINS` when that is set).

## Guarded by

- `tests/httpRouteContract.test.ts`:
  - every listed loopback route declares token-only `security` plus
    `x-jarvis-auth`;
  - no operation lists `{}` alongside the token;
  - every served route without the marker answers 401.
- `npm run openapi:lint` runs `recommended-strict`: any lint warning fails CI.

## Adding a route

1. Get the owner's decision and record it in a code comment.
2. Add `x-jarvis-auth`, the description sentence and token-only `security` to
   the operation, then add it to the lists in `tests/httpRouteContract.test.ts`.
3. Add `@LocalLoopbackRoute()` to the handler, plus tests for same-origin
   (allowed), another website (401) and a non-loopback bind (401).
