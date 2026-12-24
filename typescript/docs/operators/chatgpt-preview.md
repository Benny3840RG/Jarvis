# Jarvis controlled ChatGPT preview

Jarvis Preview 0.1 is a private, single-user operator console for the authorised development stack.
It exposes a stateless Streamable HTTP MCP endpoint at `/mcp` and renders the versioned
`ui://jarvis/dashboard-v1.html` widget inside ChatGPT.

The adapter does not contain a second task or reminder engine. It calls the commissioned Jarvis
HTTP API, which remains the validation, authentication and persistence boundary. The
`JARVIS_SERVICE_TOKEN` is injected by the MCP process and is never returned to ChatGPT, the model,
the widget, or tool arguments.

The dashboard is Console 02: brass bezel, one NOW zone, the Next 3, and parked
instruments over a live dusk coast. On a loopback bind open `GET /hud` in a
browser; the page is read-only and contains no token. How to add a panel and
the fail-closed data contract are in [hud.md](hud.md).

The dashboard has one Settings rail with General, Credentials, Persistence, Limits, and Danger zone. Limits is a read model and is not enforced.
Credentials shows collapsed fingerprint chips and the “Approvals unavailable.” warning when that
token is missing. It does not receive service-token digests. Generate and rotate stay on the
loopback settings page. End overlap is not offered there; Danger zone links to
`/settings/danger`. The widget does not call `npx convex env set` and does not receive token
values. See [credentials-settings.md](credentials-settings.md).

## Scope

The first preview includes:

- live Jarvis, Convex, Z-State and layer status
- task list, creation, update, completion and explicit deletion
- reminder list, creation, update and explicit deletion
- a black-and-orange Focus, Board, Reminders and Systems dashboard

Totality reasoning, memory changes, tool-action approvals, backups and broad conversation execution
remain REST-only. They are not exposed as preview MCP tools.

`get_situation_snapshot` reads the existing `GET /api/v1/situation` response.
It returns source, observation time, freshness and reasons for unavailable or
unknown fields; it does not stage or execute actions. See
[situation-snapshot.md](situation-snapshot.md). A configured
`JARVIS_MCP_CAPABILITIES` allowlist must include this tool to grant it.

### Business tools (drafting only)

These tools wrap existing HTTP routes. The HTTP API still validates every request, computes
totals and enforces lifecycle rules.

| Area       | Tools                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------ |
| Properties | `list_properties`, `get_property`, `create_property`, `update_property`, `delete_property`                         |
| Enquiries  | `list_enquiries`, `get_enquiry`, `create_enquiry`, `update_enquiry`, `close_enquiry`, `convert_enquiry_to_project` |
| Invoices   | `list_invoices`, `get_invoice`, `create_invoice_draft`, `update_invoice_draft`                                     |

- Pass `duplicateKey` to `create_enquiry` or `create_invoice_draft` so a retried call returns the
  first record instead of creating a second one.
- Invoices can only be drafted here. Issuing, voiding and recording payments stay on the REST API,
  because they create official financial records.
- Quotes are read-only here (`list_quotes`, `get_quote`). The quote lifecycle contract keeps
  quote writes off MCP.
- A deployment that sets `JARVIS_MCP_CAPABILITIES` must list these tools to grant them. Leaving it
  unset grants the whole declared surface, including these tools.

## Development configuration

Configure the existing development values in `typescript/.env.local`, including:

```text
PERSISTENCE_PROVIDER=convex
CONVEX_URL=https://outgoing-ram-798.convex.cloud
CONVEX_DEPLOYMENT=dev:outgoing-ram-798
JARVIS_DEPLOYMENT_VERSION=dev:outgoing-ram-798
JARVIS_SERVICE_TOKEN=<development service token>
# Required: the MCP adapter's own inbound token. At least 32 characters and
# different from JARVIS_SERVICE_TOKEN. Generate one with: openssl rand -hex 32
JARVIS_MCP_BEARER_TOKEN=<separate random token>
OPENAI_API_KEY=<development API key>
JARVIS_TIMEZONE=Australia/Melbourne
# Optional: exact browser origins allowed to call the loopback MCP endpoint.
# Leave unset for native/non-browser MCP clients only.
JARVIS_MCP_ALLOWED_ORIGINS=http://127.0.0.1:3000
# Optional: read-only exposes only tools that read. Unset or "full" exposes all.
# JARVIS_MCP_PROFILE=read-only
```

`JARVIS_DEPLOYMENT_VERSION` is the deployment identity reported by the HTTP status contract. The
preview derives it from `CONVEX_DEPLOYMENT` when it is omitted, while explicit mismatches fail the
paddock readiness check.

## Recommended local start

Run the guarded one-command launcher:

```bash
cd typescript
nvm use
npm ci
npm run paddock
```

The launcher validates the authorised development boundary, starts HTTP and MCP, verifies the live
Convex status, reads the dashboard resource, calls the read-only dashboard tool, and then reports:

```text
JARVIS PADDOCK READY
Convex: dev:outgoing-ram-798
HTTP:   http://127.0.0.1:3000/
MCP:    http://127.0.0.1:8787/mcp
```

It does not create, update or delete tasks or reminders. Press `Ctrl+C` to stop both local services.

## Manual local start

To start the commissioned Jarvis HTTP service and MCP adapter without the readiness wrapper:

```bash
cd typescript
nvm use
npm ci
npm run start:preview
```

`start:preview` performs the same development-paddock allowlist checks as `npm run paddock`
before opening either listener. It refuses non-Convex providers, unauthorised deployments, and
production deployment identifiers.

Default local endpoints:

```text
Jarvis HTTP: http://127.0.0.1:3000
Jarvis MCP:  http://127.0.0.1:8787/mcp
```

`npm run start:mcp` starts only the MCP adapter and expects Jarvis HTTP to already be running.
`JARVIS_API_BASE_URL` may override its backend URL.

Each MCP call to Jarvis HTTP has a 30 second deadline (`JARVIS_MCP_BACKEND_DEADLINE_MS`,
an integer from 1 to 120000). An invalid value refuses startup. If the ChatGPT
connection closes first, the adapter cancels the outbound HTTP call. That stops
the preview waiting; it does not undo a task or reminder the HTTP API has already
accepted.

## Read-only tool profile

`JARVIS_MCP_PROFILE=read-only` limits the MCP adapter to tools that only read: every Jarvis API call
the tool makes is a `GET`. That covers listing and getting tasks, reminders, clients, projects,
quotes and the rest, plus status, the situation snapshot and the dashboard. Every create, update,
delete, close, convert and persistence-settings action is left out.

- Left-out tools are not registered. They do not appear in `tools/list`, so the model never sees
  them. A call to one fails as an unknown tool and never reaches Jarvis HTTP.
- Unset or `full` keeps every tool, which is the default.
- Any other value refuses startup.
- `JARVIS_MCP_CAPABILITIES` still narrows the set. Under `read-only`, an entry that names a write
  tool refuses startup instead of being silently dropped.
- With `JARVIS_MCP_CAPABILITIES` set, tools outside the allowlist are now hidden from `tools/list`
  under either profile. Before this they were listed and refused when called.
- The set comes from the declared tool-to-operation contract (`src/mcp/operationContract.ts`), so a
  new write tool cannot become read-only by mistake.
- The HUD's own writes go to Jarvis HTTP, not through MCP, so this profile does not change them.

Use it whenever an MCP client should look but not touch, for example a ChatGPT Developer Mode tunnel.

## MCP inbound authentication

The MCP adapter checks every MCP method request for `Authorization: Bearer <JARVIS_MCP_BEARER_TOKEN>`.

- A missing or wrong token gets `401` with `WWW-Authenticate: Bearer` before the request body is read.
  No tool runs and Jarvis HTTP is not called.
- The token is compared in constant time.
- The adapter, `npm run paddock` and `npm run start:preview` refuse to start without the token. They
  also refuse a token shorter than 32 characters, one containing whitespace, or one equal to
  `JARVIS_SERVICE_TOKEN`. The error names the variable and never prints its value.
- `GET /` (liveness) and CORS preflight (`OPTIONS`) need no token. They carry no Jarvis data.
- The paddock readiness check and `npm run smoke:mcp` send the token for you.

`JARVIS_MCP_AUTH=none` is an explicit opt-out. Use it only for a short private test session through a
tunnel whose client cannot send the header. It cannot be combined with `JARVIS_MCP_BEARER_TOKEN`.
With it set, anyone who can reach the endpoint can call every granted tool, including writes and
deletes.

The token protects the MCP adapter only. Rotate it by changing the value and restarting the
adapter. Any client still using the old token gets `401`.

## Binding guard

The HTTP and MCP adapters bind to loopback by default. Any non-loopback `JARVIS_HTTP_HOST` or
`JARVIS_MCP_HOST` fails closed. There is no environment override for remote binding. OAuth 2.1,
TLS, origin policy and an approved deployment boundary are required before remote service exposure.

## Connect from ChatGPT Developer Mode

1. Keep the MCP process local and expose port `8787` through a temporary HTTPS development tunnel.
   This guide has not confirmed whether ChatGPT Developer Mode can send a fixed
   `Authorization: Bearer` header to a private app. If it cannot, the session needs
   `JARVIS_MCP_AUTH=none` (see [MCP inbound authentication](#mcp-inbound-authentication)). In
   that case the tunnel URL is the only thing keeping others out, so keep the session short.
2. In ChatGPT, open **Settings → Apps & Connectors → Advanced settings** and enable Developer Mode.
3. Create a private app using the tunnel URL ending in `/mcp`.
4. Refresh the app after MCP tool or widget metadata changes so ChatGPT reloads the descriptors.
5. Remove or stop the tunnel when the test session is finished.

The preview is not ready for directory submission or a permanent public endpoint. OAuth 2.1 or an
equivalent user-authentication boundary is required before remote or multi-user deployment.

## Safety boundary

- Convex is pinned to `dev:outgoing-ram-798`.
- Production deployment remains prohibited without Benny's explicit production-specific approval.
- Read and write tool annotations describe actual impact.
- Delete tools are destructive and require explicit current-turn intent.
- Widget controls intentionally omit deletion.
- All server and widget outputs are credential-free.
