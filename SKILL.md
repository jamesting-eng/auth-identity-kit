---
name: auth-identity-kit
slug: auth-identity-kit
displayName: Auth Identity Kit — Login/Registration Design & Reusable Source
version: "1.0.0"
summary: A complete, battle-tested login/registration gate kit — three sign-in paths (password, email OTP, phone OTP), new-user profile completion, first-password setup, contact rebinding with pre-send occupancy checks, password recovery, and workbench guide orchestration — packaged as reusable source templates plus two full design documents (PRD and architecture). IMPORTANT PORTABILITY BOUNDARY — the design and implementation depend entirely on the WorkBuddy managed cloud platform identity capabilities and were deployed on Tencent Cloud EdgeOne; other platforms were never tested and migration will likely fail without rework. That is exactly why the reusable decision patterns are extracted — reuse the patterns, not a false promise of portability. Start from read_when; each trigger names the moment before the rake.
license: PolyForm-Noncommercial-1.0
tags:
  - authentication
  - login
  - registration
  - otp
  - identity
  - rebinding
  - react
  - typescript
description: |
  A reusable login-gate blueprint distilled from two weeks of real acceptance testing against a
  managed cloud identity platform. It contains (1) complete de-identified source templates for the
  auth pages, services, hooks, database functions and guards, and (2) full design documents — a
  product PRD and a system architecture — that explain WHY the final design looks the way it does.

  The recurring theme: the platform does not expose a capability you need (password-state detection,
  identity linking, check-only code send, admin rebinding, custom scheduling). Each gap forced a
  design compromise — convert a capability problem into a rule problem, build a least-privilege RPC,
  or route through a server-side proxy. This kit records every compromise so you do not re-derive it.

  PORTABILITY BOUNDARY (read this first): this gate was designed and implemented entirely against
  the WorkBuddy managed cloud platform's identity capabilities, and deployed on Tencent Cloud
  EdgeOne. No other platform was tested. Migrating to another auth provider or host will likely
  break — the SDK calls, Origin allow-list, RPC/DDL and edge proxy are platform-specific. The
  reusable value here is the DECISION PATTERNS (D1-D8), not a drop-in portable login service.

  How to use: read the read_when triggers first; then open the matching decision entry; then copy
  the relevant source template from src/ and adapt the placeholders. The references/ folder holds
  the full PRD and architecture for deep dives.
read_when:
  - 'Building a login/registration flow with both password and verification-code paths'
  - 'You need to detect whether an account has a password — the auth SDK has no such method'
  - 'A user wants to bind a second contact method (email or phone) to an existing account, and the platform has no linkIdentity API'
  - 'A verification code is sent before you realize the contact is already taken — you need a pre-send occupancy check'
  - 'The same contact is bound to two user IDs and you need to decide which account a login enters'
  - 'New users signed up by phone OTP have no password and get stuck on a "current password" form'
  - 'A guide card must reappear on every login until the account is complete, but "skip" currently hides it forever'
  - 'A UI shows two mutually exclusive states at once (e.g. "verify your identity first" beside "reset successful")'
  - 'Two components that should be mirrors drift apart — one has a skip button or retry path the other lacks'
  - 'A custom-domain build fails cross-origin auth calls because the publishable key is bound to an Origin allow-list'
  - 'A test passes alone but the feature is actually broken in the browser — the test was written for a rejected design'
  - 'You must hand a complete, de-identified design spec alongside reusable source to another team'
  - 'A security guard reads state from a localStorage marker written at signup, and the marker silently fails to write'
  - 'Two domains must share one backend but take different network paths (same-origin proxy vs direct)'
---

# Auth Identity Kit

A complete login-gate design and source kit. Use it when you are about to build an authentication
flow and want to start from the **final** design instead of re-walking two weeks of rejected
approaches.

> License: **PolyForm Noncommercial 1.0**. Learning, research, teaching and personal projects are
> allowed. Commercial use is not. Replace every `<PLACEHOLDER>` before running.

> ⚠️ **PORTABILITY BOUNDARY — read before reusing.** This login gate was designed and implemented
> **entirely against the WorkBuddy managed cloud platform's identity capabilities**, and deployed
> on **Tencent Cloud EdgeOne**. **No other platform was tested.** Migrating the SDK calls, the
> Origin allow-list, the RPC/DDL layer or the edge proxy to a different provider will most likely
> fail. The reusable value of this kit is the **decision patterns and design reasoning (D1–D8,
> PRD and architecture)** — not a promise that the code runs anywhere. Treat the source as a
> worked example to learn from and adapt, not as a portable drop-in auth service.

## 0. What is in this kit

| Path | What it is |
|---|---|
| `src/` | Complete de-identified source templates: auth pages, services, guards, state stores |
| `db/` | De-identified SQL: schema, RLS, rebinding RPC, pre-send occupancy check, signup grants, orphan cleanup |
| `references/PRD.md` | Full product PRD — user journeys, acceptance criteria, platform compromises |
| `references/ARCHITECTURE.md` | Full system architecture — layers, data flows, interfaces, deployment |
| `scripts/` | Runnable checkers for the highest-risk guards |

## 1. The one idea behind every decision

**The managed platform does not expose the capability you want. Do not fake it — convert the
problem.** Four recurring patterns:

| Platform gap | Design compromise |
|---|---|
| No "has this account set a password?" API | Make it a rule: every new signup must pass OTP **and** set a password; therefore "no password" can only mean "not registered yet" |
| No `linkIdentity` / identity-association API | Never call `verifyOtp` inside a logged-in session (it creates or switches a UID). Bind via an OTP-verified review gate + a privileged database update |
| No check-only code-send endpoint | Build a `SECURITY DEFINER` boolean RPC that checks your own user store **before** calling the platform send endpoint, so a rejected request sends no code |
| No scheduler / webhook / admin API | Use your own `pg_cron` + an admin-gated RPC; keep the privileged surface explicit |

## 2. Decisions (start here)

### D1 · Three sign-in paths, not a blended one
Email password, email OTP, phone OTP are three explicit paths. The platform only reports whether a
contact `is_user` (registered) — never whether a password exists. Route on the explicit path, not
on a proxy attribute.

### D2 · Phone-OTP signups need a first-password path
A phone-OTP signup has no password. Their profile card must not show the "change password" form
(which asks for a current password they never set). The final flow: **bind email first → then jump
to `/forgot-password?email=<bound>`** and set the first password there. An earlier "same-page two
step wizard that collects a second code" was rejected because users found entering two codes
inhuman. Keep the rejection in the changelog, not in the live flow.

### D3 · Account-completion guides use live shape detection
Do not guard a "complete your profile" card on a localStorage marker written at signup — the SDK's
first frame often lacks the phone, so the marker silently never gets written. Re-probe account shape
from the SDK (`getUser` + `getSession` raw fallback) at mount; use the marker only as a fallback when
probing fails. `"skipped"` means **this session only**, never "done".

### D4 · Two guide cards must be true mirrors
When two cards serve mirrored roles (phone user → bind email; email user → bind phone), make a
line-by-line diff checklist: modal styling, skip button, failure hint + retry, reopen entry, and
render gate. A gap in one but not the other will be reported as a bug. See `src/features/onboarding/`.

### D5 · Contact rebinding: pre-send occupancy check
Calling the platform send endpoint first and reading `is_user` afterwards is too late — the code
has already been emailed/texted. Check your own authoritative store first via a `SECURITY DEFINER`
RPC that returns a boolean and excludes the caller. Only call the send endpoint when clear. Keep
the post-response `is_user` guard as a race-condition backstop. If the target is genuinely the
user's own but occupied by a stale account, show "contact our support team"; an operator verifies
identity and fixes the database manually.

### D6 · Same backend, two domains, two network paths
The publishable key is bound to a precise Origin allow-list. A public custom domain calling the
platform directly gets a CORS 403 ("Failed to fetch"). Route the public domain through a same-origin
edge function that forwards with the key + Bearer but **without** a browser `Origin` header; keep
the internal preview domain on direct-to-platform. Two cloud-runtime traps that local mocks never
show: reassigning a `const` cookies array throws on a real `Set-Cookie` response, and forwarding a
request body as a stream arrives as `[object Object]` upstream — use raw bytes.

### D7 · Terminal states must be mutually exclusive
A success view must not also render the "what to do first" subtitle. Guard every state-dependent
node on the terminal flag. Grep all render sites of that flag — the one you forget shows two worlds
at once.

### D8 · When a feature is rejected, delete its test
Rolling back a UI flow but leaving its integration test produces a red full gate with correct code.
A test that queries a testid the component no longer renders is a zombie test. Delete it in the same
change that removes the feature.

## 3. How to reuse

1. Replace every `<PLACEHOLDER>` and `example.com` per `REDACTION_MAP` conventions.
2. Point `@/…` imports to your alias, or copy the relative paths as-is.
3. Replace the SDK package `@example/cloud-sdk` with your real client; the calls it must provide
   are `auth.sendOtp / verifyOtp / signUp / signInWithPassword / getUser / getSession` and
   `database.rpc`.
4. Run the checkers in `scripts/` before shipping.
5. Read `references/PRD.md` for product intent and `references/ARCHITECTURE.md` for design detail.

## 4. Known boundaries

- The platform's default verification email carries a third-party logo; custom sender/template is a
  platform-console setting, not an SDK call. Full self-hosted identity is a separate migration.
- A phone-number account with no email cannot use email-based password reset until an email is bound.
- The occupancy pre-check relies on your own user store. If the platform's registration state lives
  elsewhere, keep the post-send guard as a backstop.
- This kit is a design and source reference, not a drop-in authentication service. You must still
  configure your own credentials, RLS, admin identities and legal pages.
