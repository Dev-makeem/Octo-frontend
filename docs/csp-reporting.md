# CSP Violation Report Triage Runbook

This runbook explains how CSP violation reports are produced, where they are delivered, how to tell expected noise from real incidents, and how to roll out CSP changes safely.

## 1. How reporting is configured

CSP reporting is wired in three places:

| Piece | Location | Purpose |
| --- | --- | --- |
| `CSP_REPORT_ENDPOINT` | `.env.example` (and your deployment secrets) | Absolute URL that browsers POST violation reports to. Leave unset to disable reporting. |
| `report-uri` / `report-to` directives | CSP header built in `src/proxy.ts` | `report-uri` is the legacy directive (broad browser support); `report-to` points at the named group declared in the `Reporting-Endpoints` header. Both are emitted when `CSP_REPORT_ENDPOINT` is set. |
| `Reporting-Endpoints` response header | Emitted by `src/proxy.ts` | Declares the endpoint group (e.g. `csp-endpoint="https://…"`) that `report-to` references. Required for the modern Reporting API. |

Notes:

- `CSP_REPORT_ENDPOINT` must be an absolute `https://` URL. Relative paths are not valid for `report-uri`/`report-to`.
- When the variable is unset, no `report-uri`, `report-to`, or `Reporting-Endpoints` header is emitted and no reports are sent. This is the safe default for local development.
- The endpoint receives **both** legacy `application/csp-report` payloads (from `report-uri`) and Reporting API batches (from `report-to`). Your collector must accept both content types.
- Reports are sent by the browser as fire-and-forget POSTs. They are **not** authenticated and can be spoofed or spammed — treat report contents as untrusted input and never act on them automatically.

## 2. Where reports are delivered

Reports are POSTed by the browser directly to the URL in `CSP_REPORT_ENDPOINT`. They do **not** pass through the application server, so:

- Application logs will not contain violation details; check the collector behind `CSP_REPORT_ENDPOINT`.
- The collector should be a dedicated ingest endpoint (log pipeline, error tracker, or a small serverless function) that stores raw payloads with timestamp, `document-uri`, `violated-directive`/`effective-directive`, `blocked-uri`, and `source-file`.
- Ensure the collector sets permissive CORS or none at all — CSP reports are sent as no-cors POSTs, so CORS is not required, but the endpoint must accept `POST` with `application/csp-report` and `application/reports+json`.

## 3. Expected noise vs. incident signals

Most report volume is noise. Use the table below to classify a report before investigating.

### Expected noise (no action)

| Source | Typical signature | Why it's noise |
| --- | --- | --- |
| Browser extensions | `blocked-uri` is `chrome-extension://…`, `moz-extension://…`, `safari-extension://…`, or `safari-web-extension://…`; `source-file` is an extension URL | Extensions inject scripts/styles into pages outside your control. |
| Injected devtools / browser features | `blocked-uri` is `about:blank`, `data:`, `blob:` from devtools, or `source-file` references `devtools://` | Devtools, translation tools, and reader modes inject content. |
| Browser-internal / inline handlers | `blocked-uri` is `inline` with `source-file` empty on non-strict pages, or `eval` from third-party browser features | Common on pages that intentionally allow inline or where browser features probe. |
| Password managers / autofill | `blocked-uri` is `inline` or `data:` triggered on form fields | Autofill injects into inputs. |
| Local development | Reports from `localhost`, `127.0.0.1`, or preview deployments | Dev tooling and HMR inject scripts. |

### Incident signals (investigate)

| Signal | What it means |
| --- | --- |
| Unknown script or style blocked on a **strict route** (`/login`, `/dashboard`, `/pay`) | A script/style is loading that is not in your allowlist — possible XSS, a compromised third-party dependency, or a misconfigured deploy. |
| `blocked-uri` is an unexpected external origin on `script-src` or `style-src` | An unauthorized third party is being loaded. |
| Unexpected `connect-src` violation (e.g. `fetch`/`XHR`/`WebSocket` to an unknown host) | Possible data exfiltration or a rogue dependency calling home. |
| `frame-src` / `frame-ancestors` violation on `/pay` or `/dashboard` | Possible clickjacking or an injected iframe. |
| `form-action` violation | A form is submitting to an unexpected origin — credential exfiltration risk. |
| Reports with `document-uri` on a strict route and a `source-file` on your own origin that you don't recognize | Injected or tampered script served from your domain. |
| Sudden spike in violations from a single origin or user agent | Possible attack or a bad deploy. |

## 4. Severity classification and escalation

Classify each report (or cluster) as follows:

| Severity | Criteria | Action |
| --- | --- | --- |
| **P3 — Noise** | Matches an expected-noise signature above, or originates from `localhost`/preview. | No action. Optionally add to a noise filter in the collector. |
| **P2 — Investigate** | Violation on a non-strict route, or a single isolated violation with an unknown `blocked-uri` on your own origin. | Triage within one business day. Confirm whether it's a new dependency, a browser feature, or a real issue. |
| **P1 — Incident** | Unknown script/style or unexpected `connect-src`/`form-action`/`frame-ancestors` on a strict route (`/login`, `/dashboard`, `/pay`), or a sustained spike. | Escalate immediately (see below). |

### Escalation steps for P1

1. **Preserve evidence**: export the raw report payloads (timestamp, `document-uri`, `blocked-uri`, `source-file`, `line-number`, user agent) from the collector.
2. **Identify the source**: check whether `blocked-uri`/`source-file` matches a known dependency, a recent deploy, or an unknown origin. Correlate with deploy timestamps.
3. **Contain**: if the source is an unknown external origin or an injected script on a strict route, consider tightening the CSP (remove the offending source from the allowlist if it was mistakenly added) and, if credentials may be exposed, rotate relevant secrets and invalidate sessions on the affected route.
4. **Notify**: alert the security owner / on-call. Follow the incident process in `SECURITY.md`.
5. **Fix and verify**: remove or allowlist the legitimate source (if benign), redeploy, and confirm the violation stops in the collector.
6. **Post-incident**: record the finding, update the noise table if it was a new benign source, and add a regression check if applicable.

## 5. Staged rollout for CSP changes

Never ship a stricter CSP directly to enforcement. Use this procedure:

1. **Draft the change** in `src/proxy.ts` (directives, allowlist entries) and set `CSP_REPORT_ENDPOINT` in the target environment.
2. **Ship Report-Only first**: emit the new policy as `Content-Security-Policy-Report-Only` alongside the existing enforced policy. Nothing is blocked yet; violations are only reported.
3. **Monitor reports** for an agreed window (at least 24–72 hours, covering peak traffic and key routes `/login`, `/dashboard`, `/pay`):
   - Filter out expected noise (Section 3).
   - Confirm every remaining violation is understood and either fixed (add the legitimate source to the allowlist) or confirmed benign.
   - Do **not** proceed while there are unexplained P1/P2 violations.
4. **Promote to enforcement**: move the validated policy from `Content-Security-Policy-Report-Only` to `Content-Security-Policy`, keeping `report-uri`/`report-to` enabled so post-enforcement violations are still captured.
5. **Watch post-enforcement**: monitor the collector for a further window. If a legitimate feature breaks, roll back the directive (or revert to Report-Only) and re-run step 3.
6. **Clean up**: once stable, remove the Report-Only header if it is no longer needed, and keep the noise table in this document up to date.

## 6. Quick reference

- Configure endpoint: set `CSP_REPORT_ENDPOINT` (see `.env.example`).
- Headers emitted: `Content-Security-Policy` (or `-Report-Only`), `Reporting-Endpoints`, and `report-uri`/`report-to` directives — all in `src/proxy.ts`.
- Noise: extensions, devtools, autofill, localhost.
- Incident: unknown script/style, unexpected `connect-src`/`form-action`/`frame-ancestors` on `/login`, `/dashboard`, `/pay`.
- Rollout: Report-Only → monitor → enforce → monitor → clean up.