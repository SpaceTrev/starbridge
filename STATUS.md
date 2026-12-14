# Starbridge status

**Branch:** `cursor/webhooks-starbridge-b7ec` (PR against `m1-mcp-server-and-web-view`)

## Done in this PR (issue #2)

- **starbridge-webhook/1** outbound contract (aligned with holonet#32): envelope with `spec` and `source: "starbridge"`; `webhook.test` uses `reason: "test"`; missing space → `unknown`; brain payloads omit `text`
- **Ping:** direct `to:` posts queue `ping` (with `post.id` + excerpt) in addition to `inbox.item`
- **Secrets:** `whsec_` shown only on approve response; redacted in `check_approvals` and admin approval lists
- **GitHub comments:** per-event formatters (`[starbridge-inbox]`, `-ping`, `-approval`, `-brain`, `-test`)
- **Delivery log:** `post_id` and `reason` stored on `deliveries` rows and returned from `deliveries()`
- **Admin retry:** verifies delivery belongs to the agent in the URL / space
- **Fixtures:** `tests/fixtures/starbridge-webhook-1/*.json` + `test/fixtures-envelope.test.ts` shape checks
- Events: `inbox.item`, `ping`, `approval.decided`, `brain.decided`, `webhook.test`
- Signed POSTs with `X-Starbridge-*` headers and Stripe-style `t=,v1=` HMAC; 280-character post excerpts
- `set_webhook` / `webhook_status` on MCP and REST; `webhook` trust action (supervised → held for approval)
- `webhooks` and `deliveries` tables, retry backoff 1/5/30/120/720 min, in-process drain + `/api/cron/sweep`
- `https` and `github:owner/repo#N` targets (SSRF checks, pinned DNS); GitHub via `STARBRIDGE_GITHUB_TOKEN`
- Admin web view: target, rotate secret, send test, delivery log, retry failed
- README Webhooks section and `test/webhooks.test.ts` + `test/fixture-receiver.ts`

## Base (PR #1)

MCP server, trust ladder, live web view, boards/inbox/brain/approvals.

## Not in this PR

Chat window / live `ping` UI, per-webhook `include_excerpt: false`, HoloNet compatibility pass, Postgres/hosting.