> 📄 Merged against the latest development-repo version; this is the maintained source of truth.
# Login Gate — Final Architecture Design (One UID · Verification Gate · Trade-offs Under Platform Constraints)

> ## Platform dependency / 平台依赖
>
> **MANDATORY BOUNDARY — Read before reusing this kit.** The design and implementation of this login gate **depend entirely on WorkBuddy's platform cloud services** (verification codes, session exchange, protected RPC writes over `auth.users`, and the absence of application-level scheduling), and the system is **deployed on Tencent Cloud EdgeOne** (same-origin edge-function proxy). **Other platforms have not been tested; migrating elsewhere may produce errors.** The reusable value of this kit is the **decision pattern — platform capability boundary → trade-off → final position — not portable code.**

> Version: **v2.0 (final)** · Architecture: architect · First draft: v1
> This document describes **the architecture of the system that passed acceptance and shipped**: the final shape of the login gate suite (sign-in / registration / rebinding / profile completion / first-time password set / password recovery / entitlements / orphan cleanup) — **what it looks like and why it was designed that way**. The whole document is organized by architectural layer, with the two weeks of design trade-offs and implementation-level detail woven into the relevant chapters rather than isolated in a patch chapter.
> Source of truth (code wins): real source `src/` (auth / profile / onboarding / services / lib); `db/*.sql` (v6–v12, especially v12 pre-send check, v10 self-service rebind, v11 entitlements and orphans); `src/lib/cloud.ts` + `cloud-functions/api/cloud/[[default]].js` (same-origin proxy); `scripts/_gate.cjs` / `scripts/_gate_fast.cjs` + `package.json` (dual verification tracks); `docs/login-gate-v2-prd.md` (requirement source of truth); `docs/login-gate-refactor-and-test-guide.md` (frozen and archived after acceptance, historical tracing only); acceptance logs (v1→v3).
> This document covers architecture only: no implementation code, and no changes to any source / database / cron / deployment. Two companion diagrams, `docs/sequence-diagram.mermaid` and `docs/class-diagram.mermaid`, are extracted from the diagrams in chapters 2, 3, and 4 and are byte-identical after removing annotations.

---

## 1. System Overview

### 1.1 Architecture in One Sentence

The login gate is not an "identity-system rewrite"; it is **an identity machine assembled, under the constraints that WorkBuddy cannot associate identities, cannot detect password state, and cannot check without sending, from "WorkBuddy verification as an approval gate + self-built protected RPC to mutate the database + a rule-based registration chain."** There is only one source for a UID — the session. Contact and password writes do not rely on WorkBuddy identity association; they rely on a `SECURITY DEFINER` RPC that proves the caller's identity before mutating `auth.users`. Every "should this card show / should this code be sent" decision relies on facts that can be re-read live from the SDK, or on a self-built pre-check performed before the action — never on a session-snapshot proxy or an after-the-fact guard.

### 1.2 Layering and Deployment Shape

```
┌────────────────────── Page layer (features/) ──────────────────────────────┐
│ RegisterPage (one-screen main path)   LoginPage (3 sign-in paths + fallback)│
│ InlineOtpPanel / PhoneOtpPanel (OTP)   ForgotPasswordPage (recovery/first) │
│ FeedPage / ProfilePage (live shape probe → guidance cards)                │
│ AccountSetupWizard (profile one-step email bind → reset page)             │
└──────────────────────────────┬─────────────────────────────────────────────┘
                               │ Pages only orchestrate; never hand-assemble sensitive steps
┌────────────────────── Service layer (services/) ───────────────────────────┐
│ signupService (registration orchestration)  signupRewardService (benefits) │
│ otpService (send/create-account verify)  rebindService (pre-check + guard) │
│ passwordAuthService (3 password paths) registrationService (org/context)   │
│ phoneAccount (live probe / password flag)  admin/orphanCleanupService      │
└──────────────────────────────┬─────────────────────────────────────────────┘
                               │ All through the cloud.ts client (SDK/fetch/rpc)
┌────────────────────── Transport layer (src/lib/cloud.ts) ──────────────────┐
│ isOfficialDomain(): official → same-origin /api/cloud/* (EdgeOne fwd)     │
│ Internal address → WorkBuddy cloud direct (browser Origin); demo → no net │
└──────────────────────────────┬─────────────────────────────────────────────┘
┌────────────────────── Cloud (Auth + Postgres) ─────────────────────────────┐
│ Platform Auth: v1/verification (send) / verification/verify (verify only) /│
│                verifyOtp (session) / signInWithPassword / resetPasswordForEmail│
│ RPC: register_org_with_owner / rebind_self_apply / rebind_apply_result     │
│      rebind_contact_taken (pre-send boolean check) / grant_signup_trial    │
│      cleanup_orphan_accounts / admin_cleanup_orphan_accounts               │
│ Tables: orgs / signup_grants / orphan_cleanup_log / rebind_* / consent_*   │
│         auth.users (only source of truth for pre-check RPC; no front-end read)│
│ pg_cron: daily 03:00 calls cleanup_orphan_accounts('cron')                  │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 1.3 Three Runtime Shapes (Domain Routing and Dual Modes)

| Shape | Trigger | Cloud landing point | Architectural implication |
|---|---|---|---|
| **Official external domain** | `isOfficialDomain()`:`hostname === 'app.example.com'` or a subdomain (`src/lib/cloud.ts:86`) | Browser only hits **same-origin** `/api/cloud/*`; an EdgeOne function forwards server-side to the WorkBuddy platform cloud | The WorkBuddy public key uses **exact** `Origin` **matching**, so browser cross-origin preflights are rejected by the allowlist (403 without allow-origin). We therefore choose same-origin proxying: server-side forwarding carries no browser `Origin` and carries the public key, bypassing the allowlist |
| **Internal address** | `preview.example.com` | Client connects directly to WorkBuddy platform cloud `PUBLIC_CONFIG.endpoint` (browser carries an allowed Origin) | The WorkBuddy public key allows the internal domain's Origin, so a direct connection works; no proxy needed |
| **demo** | `isCloud()` is false (local / CI) | Zero network, zero side effects; `getCloudClient()` throws `CloudUnavailableError` | Local and CI must not make implicit cloud requests; silent failure is harder to debug than an error |

- The official domain and the internal address **ship the same CLOUD bundle**, verified by three-way hash (index / entry JS / local staged); after acceptance, the official domain is no longer the old demo bundle (see chapter 5).
- Routing is centralized in a single lazy construction at `getCloudClient()` (`cloud.ts:118-141`); all four cloud capability modules (auth / database / storage / llm) share one custom `fetch` that rewrites `/.cloud/**` to `/api/cloud/**` (`rewriteCloudProxyUrl`, `cloud.ts:69-78`).

### 1.4 Module Map (File Responsibilities)

| Layer | Module | Responsibility |
|---|---|---|
| Page | `RegisterPage.tsx` | Main registration path: everything on one screen + two independent email/phone verifications + organization creation + entitlement |
| Page | `LoginPage.tsx` / `InlineOtpPanel.tsx` / `PhoneOtpPanel.tsx` | Three sign-in paths + OTP fallback registration; terms gate; repeated-password-failure guidance |
| Page | `ForgotPasswordPage.tsx` | Password recovery / first-time password set (email reset code) |
| Page | `FeedPage.tsx` / `ProfilePage.tsx` | Live shape probing drives guidance cards; blue card; sign-in-methods card |
| Page | `AccountSetupWizard.tsx` | Profile one-step email bind → jump to `/forgot-password` |
| Service | `signupService.ts` | Three orchestration primitives: email account creation / phone verify-only supplementary bind / organization creation |
| Service | `otpService.ts` / `rebindService.ts` | Send code, account-creation verification; rebind pre-send check, occupancy guard, verify-only supplementary bind |
| Service | `passwordAuthService.ts` / `passwordRules.ts` / `PasswordFields.tsx` / `PasswordStrength.tsx` | Three password paths, strength and confirmation (single source of truth) |
| Service | `registrationService.ts` / `signupRewardService.ts` | Organization creation and context; idempotent 7-day entitlement grant |
| Service | `phoneAccount.ts` | Live shape probing, password-set flag, uid-isolated account facts |
| Service | `admin/orphanCleanupService.ts` | Admin manual cleanup RPC wrapper |
| Transport | `src/lib/cloud.ts` / `cloud-functions/api/cloud/[[default]].js` | Client singleton + domain routing; same-origin proxy forwarding |
| Data | `db/v6-v12*.sql` | Tables / RLS / protected RPC / pg_cron templates |

### 1.5 Technology Choices

The front end keeps Vite + React 18 + TypeScript + Tailwind + lucide-react + react-router-dom v6 + zustand. Server-side capabilities (pg_cron, `SECURITY DEFINER` functions, RPC) are built-in features of the cloud database. **New third-party dependencies: zero** — server logic lives at the DB layer, static guard scripts use Node built-ins and the Python standard library, with no new packages.

---

## 2. Identity and Session Model

### 2.1 UID Singularity: The Session Is the Only Identity Source

The system recognizes exactly one UID, and it **comes into existence only at the moment WorkBuddy creates a session upon verification** (`verifyOtp({isExistingUser:false, ...})` → `setCloudAuthState`). The front end never passes `user_id` / `owner_id` / `id` / `status` by hand; organization creation goes through `register_org_with_owner` without an `owner_id` (the column default is `auth.uid()`); cross-session organization creation must validate `SESSION_MISMATCH`. The phone supplementary bind always uses the verify-only endpoint `/.cloud/auth/v1/verification/verify` (returns only a token fingerprint, creates no session and no UID), so **both verifications bind the same UID** — this is the technical pivot that makes the "main registration path" work, not a WorkBuddy identity-association capability.

### 2.2 Why `linkIdentity` Is Impossible: Platform Capability Boundary

The WorkBuddy SDK has no `linkIdentity` / `bind` / `associate` endpoint at all; the only PATCH in the entire document changes the password; the `signUp` body contains only `verification_token` / `phone_number` / `email` / `password`, **with no current-session uid and no token** (`anonymousTokenProvider` never supplies Authorization), so the server does not know who is calling. Calling `verifyOtp` inside an already logged-in session only creates a new uid (`isExistingUser=false`) or switches to another account (`true`); it never adds an identifier to the current user.

> **Because WorkBuddy has no key for writing identity, the architecture chooses "verification = approval gate + field mutation inside the database"**: the verify-only endpoint produces a one-time credential, while the real `auth.users` field mutation happens in a database-layer `SECURITY DEFINER` RPC that proves the caller's identity. Iron rule: **never call `verifyOtp/signIn/signUp` in a logged-in session to pretend an association succeeded** (nailed down by a source guard in `rebindService`). The `CloudUser.email?/phone?` fields are necessary conditions, not a write capability.

### 2.3 Rebind / Supplementary Bind = Verification Gate + Protected RPC Write

- Four steps end to end: `sendRebindCode → verifyRebindCode (verify only, fingerprint only) → submitRebindRequest (persist S5 application row) → selfApplyRebind` (calls `rebind_self_apply(p_request_id, p_verified_value)`, `db/v10-rebind-self-apply.sql`).
- `rebind_self_apply` protections: logged-in state + **only one's own S5 row** + the submitted value must exactly match the verified row's `new_value` (tamper resistance) + a 24h window + non-empty fingerprint + S5 idempotency + value allowlist (email regex / phone `^\+86 \d{11}$`) + atomic `auth.users` mutation / audit / S6 + `anon` revoked. The v9 admin version `rebind_apply_result` remains as a fallback.
- **Because WorkBuddy has no web WeChat OAuth and no admin rebind API (`authAdmin.ts` actions are all `NOT_PROVISIONED` stubs), rebind execution moved from "bound to the founder's personal automation" to self-service immediate effect** (option B); account deletion and entitlement grants likewise moved down to protected DB-layer functions.

### 2.4 Undetectable Password State → Turn a Capability Problem into a Rule Problem

WorkBuddy has **no endpoint for "check whether an account has a password"**; most existing users registered by OTP with no password (`signUp` omits an empty password from the body).

> **Because the SDK cannot detect password state, the founder made the call to turn a capability problem into a rule problem**: the registration chain enforces "verify + set a password," and a new phone user entering the workspace for the first time is forced through guidance to add a password and bind an email. Thus "an account without a password can only be one that did not finish the registration chain," sidestepping the detection deadlock. This is the architectural basis for the sign-in/registration split, password strength + confirmation, the `passwordPrompt` flag system, and set-password guidance; the criterion cannot rely on "detecting password state," only on "whether the rule-based chain was completed."

### 2.5 Three Password-Write Entries / One Credential Shared by Both Channels

There are only three places that can write a password: ① with the password at `signUp`; ② email OTP `resetPasswordForEmail` + `challenge.updateUser`; ③ old-password sudo `resetPasswordForOld`. For a phone account with `email=null`, `resetPasswordForEmail` returns badRequest directly, and none of the 12 SDK endpoints offers "bind email / set password without an old password."

> **Because all three entries are unavailable to a phone account with no old password, the only viable path for a phone user to add a password is: bind an email first (reusing the rebind chain) → then set the password with an email reset code**; the landing shape is "one-step wizard binds email → jump to `/forgot-password`" (chapter 3). The password credential belongs to the UID, not the channel: email verification `verifyOtp(password)` sets it, and both email and phone password sign-in go through `passwordSignIn` (backed by `signInWithPassword`) — one credential.

### 2.6 Email Delivery Capability and Branding

WorkBuddy's default OTP email carries a third-party logo. Early on we misjudged that "a send response containing no code value ⇒ our own SES cannot inject the WorkBuddy-generated code" (the L246 deadlock); later official documentation proved that WorkBuddy **natively supports a custom sender service and email templates in the back office** (SMTP + a template that must contain `{{VerificationCode}}`), directly overturning that judgment — the mistake was treating "the SDK has no template-configuration API" as "WorkBuddy does not support it" (the SDK is a runtime client; configuration lives in the WorkBuddy back office).

> **Because WorkBuddy session exchange is proven fully working and the back office supports custom-branded sending, the architecture chooses "WorkBuddy session exchange + back-office custom sender/templates" to get both branded email and fully working verification**, without overthrowing the architecture or fully self-hosting identity. Email templates are an operational back-office action, not application code.

### 2.7 No Application-Level Scheduling → pg_cron + Self-Built RPC

WorkBuddy platform cloud has no application-level scheduling, EdgeOne function scheduling, or webhooks; auth administration offers only a read-only user list; the only entry for mutating `auth.users` is an RPC gated by `platform_admins` admin uid.

> **Because WorkBuddy has no application-level scheduling or account deletion, deletion and entitlement grants move down to DB-layer `SECURITY DEFINER` functions, with scheduling via the cloud database's `pg_cron` 1.6** (verified during the acceptance period that jobs can be created and run). The operations job `orphan-cleanup-0300` (jobid=2, `0 3 * * *`) was created and exercised with real orphan accounts (deleted 1, re-ran idempotently and deleted 0); `cron.job` retains only this one production job. Core functions are not granted to the front end; they are called only by cron (owner identity) and through an admin wrapper.

### 2.8 WeChat: Framework Ready, Switch Off

WeChat binding is implemented at the framework layer by UID (`channels/wechat.ts` / `wechatBindingFrameworkService.ts`), but `channelAvailability('wechat')` is permanently `NOT_PROVISIONED`, with no stub and no exposed entry; the mini-program side has `wx.login` integration code in place but the switch is off. WorkBuddy has no web-facing WeChat OAuth (`signInWithWechat` is a mini-program `wx.login` session exchange, not web authorization). WeChat is therefore **not a current sign-in route**, just a reserved slot that can swap in an implementation once qualifications are in place; it does not change the "UID singularity / verification gate" conclusions above.

### 2.9 Known Boundaries (Final-State Constraints, Not To-Dos)

| Boundary | Architectural response |
|---|---|
| 3-day fallback boundary | Server-side cleanup guarantees the time boundary; the front end neither guesses time nor enumerates account existence; ≤3 days shows "already registered, please sign in," >3 days the account is deleted and re-registration yields a new UID with no notice |
| Contact mis-occupancy | Self-built pre-send check is the root fix (§3.4); the extreme race that still lands on an occupied value relies on the `is_user` post-send guard plus manual DB correction after back-office verification (externally: "contact the back-office staff" only) |
| Multi-factor end state | Do not use a single synchronous proxy function to judge "account security complete"; use live probing that reflects the full set of factors (§3.3) |
| Fully self-hosted identity + migration compensation | Deferred as a dedicated initiative, not started this round; deferral is not abandonment — back-office custom sending already removes the necessity of self-hosting immediately |

### 2.10 Figure 1 · Identity Write: Verification Gate + In-Database Field Mutation

```mermaid
%% ===== Figure 1: Identity write model (why no linkIdentity; rebind/supplementary bind both write to DB) =====
sequenceDiagram
    autonumber
    actor U as User
    participant UI as Page (rebind / supplementary bind / first password set)
    participant RB as rebindService
    participant PV as Platform verification/verify (verify only)
    participant RPC as Protected RPC (SECURITY DEFINER)
    participant DB as auth.users / rebind_* (our DB)
    participant PLAT as Platform Auth

    Note over UI,PLAT: WorkBuddy has no linkIdentity; signUp passes no session uid ⇒ calling verifyOtp while logged in only creates/switches uid
    U->>UI: Enter new contact + verify code
    UI->>RB: sendRebindCode → verifyRebindCode
    RB->>PV: POST verification/verify{verification_id, code}
    PV-->>RB: verification_token (one-time fingerprint, no session/UID created)
    RB->>DB: submitRebindRequest → persist S5 application row (value / fingerprint / 24h)
    RB->>RPC: rebind_self_apply(p_request_id, p_verified_value)
    RPC->>RPC: Prove login + own S5 row only + value matches verified row<br/>+ 24h + idempotency + value allowlist
    RPC->>DB: Atomically update auth.users contact + write audit + S6
    Note over RPC,PLAT: Identity write completes in the database, not through platform identity-association capability
    alt Needs password (phone account first set)
        UI->>PLAT: resetPasswordForEmail → challenge.updateUser (email reset code)
    end
    RPC-->>UI: S6 effective
```

---

## 3. Key Data Flows

### 3.1 Three Registration Paths

All three entries converge on the same UID-birth mechanism (`verifyOtp(isExistingUser:false)` → session creation); only the orchestration differs:

1. **Main path from the registration page** (`RegisterPage` → `signupService`): email verification sets the password while `verifyOtp(password)` creates the UID; phone uses verify-only supplementary binding to the same UID; the final button creates the organization and calls `grantSignupTrial()` for the entitlement. Any step failure blocks on the spot and retries in place; the UI never shows the word "supplementary bind."
2. **OTP fallback registration from the sign-in page** (`LoginPage`'s `InlineOtpPanel` / `PhoneOtpPanel`, with OTP as a first-class entry): a new user is created and signed in upon verification (`isExistingUser=false` → signUp), with terms consent written, organization context created, and entitlements granted idempotently — a consumer-app-style conversion fallback that requires no full profile.
3. **Email-link callback registration** (`emailCallback`): the user clicks the link in the verification email → the landing page converts the parameters to `#/login?email&vc&code&isUser` → `parseEmailCallback` parses → `verifyOtp`; a new user with `isUser=false` is created and enters `/app/onboarding`. Missing parameters always return null and go to "resend the email"; we never call verification with partial credentials.

> One UID, one password: email verification `verifyOtp(password)` sets it and both channels' password sign-in share it; the phone supplementary bind **does not create a second UID**.

### 3.2 Three Sign-In Paths

1. **Password sign-in**: `passwordSignIn(value, password)` → `signInWithPassword`; the same password works with either email or phone, followed by organization-context wrap-up and an idempotent entitlement grant. Under cloud, any failure reports "incorrect password" explicitly and offers an "OTP sign-in / forgot password" entry; after 5 consecutive failures, guidance changes to "reset your password now" instead of falsely claiming "no password has been set."
2. **OTP sign-in**: email/phone `verifyOtp(isExistingUser=true)` → signIn creates a session; an existing user goes straight to `/app`, a new user to onboarding. Both channels are treated identically.
3. **Email-link callback sign-in**: in `emailCallback`, an existing user with `isUser=true` goes straight to `/app` after `verifyOtp` (skip organization creation if one exists; otherwise use `ensureOrgOrCreateForVerifiedUser`).

> WeChat is not a fourth path: the framework is ready but the switch is off and no entry is exposed (§2.8).

### 3.3 Profile Completion / First Password Set: Criteria from Live Re-Reading, Not Flags

- **Evolution of the criterion**: "which guidance card / blue card should show" is an account-level multi-factor fact. We were burned three times by proxy properties — ① `accountSecurityDone` (has email + password set) looked at only part of the factors, so an email-created account missing a phone was judged "complete" and showed nothing; ② on an old-account refresh, the session snapshot had `email=''` (the real value is in `getSession.raw.email`); ③ the "shape flag" written to localStorage at account creation was silently missed because the SDK's first frame had an empty `phone`, and tests were all green only because the test cases constructed the flag manually.
- **Because the SDK often cannot read on the first frame, snapshot fields can be empty, and a creation-time flag is more fragile than the live fact, the architecture chooses live probing as the backbone of the criterion**: the results of `detectPhoneOnlyAccount` / `detectEmailOnlyAccount` (compatible with both `getUser` top level and `getSession.raw.email`, each with an 800ms retry) are themselves the criterion; the creation shape flag is demoted to "a directional fallback when probing fails outright" with **early return removed**; `skipped` means only "closed this time" and never enters the show gate.
- UID-isolated account facts (shape / password-set flag) **are not session state**: when logout clears `orbit:`-prefixed keys, `PERSIST_KEEP` must preserve both prefixes, or the guidance card will be misjudged as gone after the same account signs back in.
- **First password set**: a phone account has no current password and must not be stuck on a "change password" form. The blue card (`detectPhoneOnlyAccount() && !hasPasswordSet(uid)`) leads to the profile's one-step wizard `AccountSetupWizard`, which **only binds an email** (reusing the four rebind steps and automatically inheriting the pre-send check). On success it emits `oo-contacts-changed` to refresh the sign-in-methods card, refreshes the session snapshot, and provides a link to `/forgot-password?email=…`; it **does not collect a second code in place, does not hold password state, and does not create a new component**.

### 3.4 Rebinding: Why the Pre-Check Precedes Sending

- **Problem**: the old implementation first `fetch`ed WorkBuddy to send a code, then used the receipt's `is_user` to judge occupancy; the user was rejected but still received a code (reproduced on a real device). A guard placed after the side effect is not a guard.
- **Capability boundary (disproved on a real device)**: WorkBuddy has **no "check-only, send-nothing" endpoint** (`dry_run` / `check_only` are silently ignored by the engine and still send and bill); none of the SDK's 12 auth endpoints has an `exists` method; direct front-end reads of `auth.users` are blocked by RLS (no SELECT / REST 404); `is_user` is only available in the post-send receipt, and real-device tests showed that **both email and phone receipts can carry `is_user:true`**.
- **Because WorkBuddy has no check-only capability, the architecture builds its own `SECURITY DEFINER` boolean RPC for a pre-send check**: `rebind_contact_taken(p_kind, p_value)` (`db/v12-contact-taken-precheck.sql`) checks occupancy via SDK `database.rpc` **before** the `sendRebindCode` `fetch` — a hit yields `EMAIL_TAKEN` / `PHONE_TAKEN` with **zero `fetch` calls** (no send, no charge, no more junk codes for the user); an RPC error fails closed and sends nothing; `phone` must pass the normalized `phoneValue` (`+86 11 digits`, the same convention as WorkBuddy and storage), not the raw `newValue`. The post-send `is_user` guard remains as race defense in depth, symmetric across both channels; a field that exists but is not a boolean is treated as a malformed receipt.
- **Deployment order iron rule**: the RPC must ship before the front end, or fail-closed makes every rebind code send return `SEND_FAILED` (see chapter 5).

### 3.5 Password Recovery

`ForgotPasswordPage`: check terms → enter email → `beginPasswordReset(email)` sends the email → receive the email code → `completePasswordReset({updateUser, nonce, newPassword})`. No strength bar for an empty password; password strength and confirmation reuse the shared `PasswordFields`; the success state hides the subtitle and every other indication of an unmet state, avoiding "reset successful" and "verify first" on the same screen; on success `markPasswordSet(uid)` makes the blue card exit. This path also carries the second hop of "first password set for a phone account" (§3.3).

### 3.6 Orphan Cleanup (Both Channels Share One Core Function)

`cleanup_orphan_accounts(p_source)` centrally filters (`created_at < now()-3d AND last_login IS NULL AND NOT EXISTS(orgs.owner_id=uid)`) → deletes dependent tables in dependency order → deletes `auth.users` → writes `orphan_cleanup_log`, in a single transaction with full rollback on failure. pg_cron calls the core function directly as owner (`source='cron'`); the admin console goes through `admin_cleanup_orphan_accounts()`, which validates `auth.uid() ∈ platform_admins` before delegating (`source='manual'`). The core function is not granted to the front end, preventing a forged `p_source='cron'` from bypassing the admin check.

### 3.7 Figures 2–6 · Key Data-Flow Sequence Diagrams

```mermaid
%% ===== Figure 2: Main registration path (two verifications bind one UID + org creation + entitlement) =====
sequenceDiagram
    autonumber
    actor U as User
    participant RP as RegisterPage
    participant SS as signupService
    participant OTP as otpService/Auth
    participant PA as passwordAuthService
    participant RB as rebindService
    participant DB as Cloud DB/RPC
    participant RW as signupRewardService

    U->>RP: Fill everything on one screen (email / phone / password / confirm / org name / 3 checkboxes)
    U->>RP: Action 1 — Verify email
    RP->>OTP: sendOtp({kind:'email', value})
    OTP-->>RP: challenge{verificationId,isExistingUser}
    alt is_user=true (registered)
        RP-->>U: Show "already registered" → guide to sign-in/fallback (≤3 days)
    else is_user=false (new email)
        U->>RP: Enter email verification code
        RP->>SS: verifyEmailForSignup(email,code,password,...)
        SS->>PA: signUpWithOtp → verifyOtp(false, password)
        PA->>OTP: verifyOtp(isExistingUser:false, password)
        OTP->>DB: signUp → create session (UID U1 is born here)
        OTP-->>SS: {ok:true, uid:U1}
        SS-->>RP: Email passed ✓ session established
    end
    U->>RP: Action 2 — Verify phone
    RP->>RB: sendRebindCode({channel:'phone',newValue})
    RB->>DB: rpc rebind_contact_taken pre-send check
    alt Occupied / RPC failed
        DB-->>RB: true / error
        RB-->>RP: PHONE_TAKEN / SEND_FAILED (fetch zero calls)
    else Available
        RB->>DB: POST verification + post-send is_user guard
        U->>RP: Enter phone verification code
        RP->>SS: bindPhoneToCurrentUid → verifyRebindCode (verify only)
        SS->>RB: submitRebindRequest(S5) → selfApplyRebind
        RB->>DB: rpc rebind_self_apply(p_request_id,p_verified_value)
        DB-->>RB: S6 updates U1's phone_number (no second UID)
    end
    U->>RP: Click "Create organization"
    RP->>SS: createOrganizationForSignup(orgName,consent)
    SS->>DB: register_org_with_owner + appendConsent
    RP->>RW: grantSignupTrial()
    RW->>DB: rpc grant_signup_trial() (idempotent by UID)
    RP-->>U: Enter workspace + 7-day entitlement notice
```

```mermaid
%% ===== Figure 3: Three sign-in paths + OTP fallback registration =====
sequenceDiagram
    autonumber
    actor U as User
    participant LP as LoginPage
    participant PA as passwordAuthService
    participant OTP as otpService
    participant EC as emailCallback
    participant RW as signupRewardService
    participant DB as Auth/DB

    U->>LP: Select channel (email/phone), enter credentials
    alt Path 1 — Password sign-in
        LP->>PA: passwordSignIn(value, password)
        PA->>DB: signInWithPassword (same credential works for both channels)
        alt Success
            DB-->>PA: session(uid)
            LP->>LP: ensureOrgOrCreateForVerifiedUser wrap-up
            LP->>RW: grantSignupTrial() (idempotent)
            LP-->>U: Enter workspace
        else Failure / 5 consecutive failures
            PA-->>LP: SIGNIN_FAILED
            LP-->>U: Explicit error + OTP entry / reset-password-now guidance
        end
    else Path 2 — OTP sign-in / fallback registration
        LP->>OTP: sendOtp(channel,value) → challenge{isExistingUser}
        U->>LP: Enter verification code
        LP->>OTP: verifyOtp(channel, code, password?)
        OTP->>DB: existing user signIn / new user signUp
        LP->>RW: grantSignupTrial() (idempotent by UID)
        LP-->>U: new user → onboarding / existing user → /app
    else Path 3 — Email-link callback
        U->>EC: Click email code link → landing page converts parameters
        EC->>EC: parseEmailCallback(email,vc,code,isUser)
        EC->>OTP: verifyOtp(isExistingUser=isUser)
        OTP->>DB: existing user session / new user account
        EC-->>U: isUser=true → /app / false → onboarding
    end
```

```mermaid
%% ===== Figure 4: Pre-send occupancy check (root fix for "blocked but still received a code") =====
sequenceDiagram
    autonumber
    actor U as User
    participant UI as Page (rebind / register-bind phone / wizard-bind email)
    participant RB as rebindService.sendRebindCode
    participant RPC as rebind_contact_taken (SECURITY DEFINER)
    participant DB as auth.users (our DB)
    participant PLAT as Platform v1/verification

    U->>UI: Enter new contact + click Send code
    UI->>RB: sendRebindCode({channel,newValue})
    RB->>RB: phone normalized to phoneValue ('+86 11 digits')
    RB->>RPC: database.rpc(p_kind=channel, p_value=normalized value)
    RPC->>DB: exists(contact=target AND id<>auth.uid())
    DB-->>RPC: boolean (true/false only, no contact/uid)
    alt Occupied by someone else (true)
        RPC-->>RB: true
        RB-->>UI: EMAIL_TAKEN/PHONE_TAKEN (plain copy + manual fallback)
        Note over RB,PLAT: fetch zero calls → no send / no charge / no junk codes
    else RPC error (DDL not deployed / no permission)
        RPC-->>RB: error
        RB-->>UI: SEND_FAILED (fail-closed)
        Note over RB: Order rule: RPC must ship before the front end
    else Available (false)
        RPC-->>RB: false
        RB->>PLAT: POST v1/verification (body routed by channel)
        PLAT-->>RB: {verification_id, is_user}
        opt Receipt is_user:true (race defense in depth)
            RB->>DB: SDK live-reads own contact and compares after normalization
            RB->>RB: Allow self / reject others or unreadable (fail-closed)
        end
        RB-->>UI: ok + challenge
    end
```

```mermaid
%% ===== Figure 5: Profile completion / first password set + recovery (live shape probing) =====
sequenceDiagram
    autonumber
    participant FG as FeedPage (workspace)
    participant PF as ProfilePage (profile)
    participant PA as phoneAccount (live probing)
    participant SDK as SDK (getUser/getSession.raw)
    participant WZ as AccountSetupWizard
    participant FP as ForgotPasswordPage
    participant RB as rebindService
    actor U as User

    Note over FG,PA: Guidance criteria: live shape probing; skipped not in gate; flags no early return
    FG->>PA: detectPhoneOnlyAccount()/detectEmailOnlyAccount()
    PA->>SDK: getUser top level + getSession raw.email fallback
    SDK-->>PA: Live identity (unreadable on first frame → 800ms retry)
    PA-->>FG: phoneOnly / emailOnly / complete
    alt phoneOnly (no email, has phone)
        FG-->>U: Show add-email guidance card (jump to profile account-setup anchor)
    else emailOnly (has email, no phone)
        FG-->>U: Show add-phone guidance card
    else Complete
        FG-->>U: Show nothing
    end

    U->>PF: Open profile (phone account with no password)
    PF->>PA: detectPhoneOnlyAccount() async re-read on mount
    PA-->>PF: isPhoneSignup=true
    PF->>PF: Criterion: cloudUid && isPhoneSignup && !hasPasswordSet(uid)
    PF-->>U: Show blue card + one-step wizard (moved below sign-in methods)
    U->>WZ: Enter new email → send code → verify and bind
    WZ->>RB: sendRebindCode (with pre-send check)→verify→submit→selfApply
    RB-->>WZ: S6 bind succeeded
    WZ->>PF: Emit oo-contacts-changed + refresh session snapshot
    WZ-->>U: Show "Set password" → /forgot-password?email=…
    U->>FP: Check terms → enter email → receive email reset code → enter new password + confirm
    FP->>FP: completePasswordReset → markPasswordSet(uid)
    FP-->>U: Success state (hide incomplete-state cues), blue card exits
```

```mermaid
%% ===== Figure 6: Orphan cleanup (pg_cron automatic + admin manual, dual channel) =====
sequenceDiagram
    autonumber
    participant CRON as pg_cron (03:00)
    participant UI as OrphanCleanupSection
    participant SV as orphanCleanupService
    participant ADM as admin_cleanup_orphan_accounts()
    participant FN as cleanup_orphan_accounts(p_source)
    participant DB as Cloud DB (Auth + business tables)

    rect rgb(235,245,255)
    Note over CRON,FN: Path A — Daily automatic (no user session, owner identity)
    CRON->>FN: select cleanup_orphan_accounts('cron')
    end
    rect rgb(245,240,230)
    Note over UI,FN: Path B — Admin manual (admin session)
    U_ASYNC->>UI: Admin clicks "Trigger cleanup manually" + confirmation
    UI->>SV: triggerOrphanCleanup()
    SV->>ADM: rpc admin_cleanup_orphan_accounts()
    ADM->>ADM: Verify auth.uid() ∈ platform_admins
    alt Not an admin
        ADM-->>SV: raise not_admin(42501) → {ok:false, NOT_ADMIN}
    else Admin
        ADM->>FN: select cleanup_orphan_accounts('manual')
    end
    end
    FN->>DB: Filter created_at<now()-3d AND last_login IS NULL<br/>AND NOT EXISTS(orgs.owner_id=uid)
    alt Orphan matched
        FN->>DB: Transaction: delete dependent tables in order → delete auth.users<br/>→ write orphan_cleanup_log(source=p_source)
    else No match
        FN->>FN: Return empty result, write no log
    end
    alt Path B return
        FN-->>UI: {ok:true, deletedCount, logIds} shown in place
    else Path A return
        FN-->>CRON: Result written to cron.job_run_details (for audit)
    end
```

---

## 4. Interfaces and Data Contracts

### 4.1 Class Diagram

```mermaid
%% ===== Class diagram: Layered contracts (transport / page / service / data contracts / DB entities) =====
classDiagram
    direction TB

    %% Transport layer
    class CloudClient {
        <<module: src/lib/cloud.ts>>
        +getCloudClient() WorkBuddyCloudClient
        +isOfficialDomain() boolean
        +rewriteCloudProxyUrl(input) CloudFetchInput
        +PUBLIC_CONFIG: {endpoint, publishableKey, resourceId}
    }
    class cloudProxy {
        <<EdgeOne: /api/cloud/*>>
        +onRequest(context) Response
        +buildTargetUrl(url) string
        +buildForwardHeaders(headers) Headers
        +buildResponseHeaders(headers) Headers
    }

    %% Page layer
    class RegisterPage {
        +verifyPhase: VerifyPhase
        +emailAttempt: VerifyAttempt
        +phoneAttempt: VerifyAttempt
        +consent: SignupConsent
        +sendEmailCode() Promise
        +verifyEmail() Promise
        +sendPhoneCode() Promise
        +verifyPhone() Promise
        +submitCreateOrg() Promise
    }
    class LoginPage {
        +loginMode: "password"|"otp"
        +channel: "email"|"phone"
        +pwdFailCount: number
        +submitPassword() Promise
        +onVerified() Promise
    }
    class OrphanCleanupSection {
        +result: CleanupResult
        +canTrigger() boolean
        +trigger() Promise
    }
    class FeedPage {
        <<page>>
        +probePhone() Promise
        +probeEmail() Promise
        +guideGate: boolean
    }
    class ProfilePage {
        <<page>>
        +isPhoneSignup: boolean
        +hasPasswordSet: boolean
    }
    class ForgotPasswordPage {
        <<page>>
        +beginPasswordReset(email) Promise
        +completePasswordReset(input) Promise
        +resetDone: boolean
    }
    class AccountSetupWizard {
        +bindEmail: string
        +boundEmail: string
        +sendBindCode() Promise
        +verifyAndBind() Promise
    }

    %% Service layer
    class signupService {
        <<module>>
        +verifyEmailForSignup(input) Promise~SignupOrchestrationResult~
        +bindPhoneToCurrentUid(input) Promise~SignupOrchestrationResult~
        +createOrganizationForSignup(input) Promise~RegisterResult~
    }
    class otpService {
        <<module>>
        +sendOtp(OtpTarget) Promise~OtpSendResult~
        +verifyOtp(OtpVerifyInput) Promise~OtpVerifyResult~
    }
    class rebindService {
        <<module>>
        +sendRebindCode(RebindTarget) Promise~OtpSendResult~
        +verifyRebindCode(input) Promise~TokenFingerprint~
        +submitRebindRequest(input) Promise~RebindSubmitResult~
        +selfApplyRebind(id, value) Promise~SelfApplyResult~
    }
    class registrationService {
        <<module>>
        +register(RegisterInput) Promise~RegisterResult~
        +createTenantForVerifiedEmail(input) Promise
        +ensureOrgOrCreateForVerifiedUser() Promise
    }
    class signupRewardService {
        <<module>>
        +grantSignupTrial() Promise~GrantTrialResult~
    }
    class orphanCleanupService {
        <<module>>
        +triggerOrphanCleanup() Promise~CleanupResult~
    }
    class passwordAuthService {
        <<module>>
        +passwordSignIn(email, password) Promise
        +signUpWithOtp(input) Promise
        +beginPasswordReset(email) Promise
        +completePasswordReset(input) Promise
    }
    class phoneAccount {
        <<module>>
        +detectPhoneOnlyAccount() Promise~boolean~
        +detectEmailOnlyAccount() Promise~boolean~
        +emailOfUser() string
        +hasPasswordSet(uid) boolean
        +markPasswordSet(uid) void
    }

    %% Data contracts
    class VerifyAttempt {
        +phase: "idle"|"sent"|"verifying"|"passed"|"failed"
        +verificationId: string
        +isExistingUser: boolean
        +error: string
    }
    class SignupConsent {
        +acceptTerms: boolean
        +acceptMarketing: boolean
        +acceptExperience: boolean
    }
    class SignupOrchestrationResult {
        +ok: boolean
        +code: SignupErrorCode
        +uid: string
    }
    class OtpVerifyInput {
        <<discriminated union>>
        +kind: "email"|"phone"
        +isExistingUser: boolean
        +password: string
    }
    class RebindSubmitInput {
        +channel: "email"|"phone"
        +newValue: string
        +verificationId: string
        +tokenFingerprint: string
        +verifiedAt: string
    }

    %% DB entities / RPC
    class SignupGrant {
        <<table: signup_grants>>
        +uid: text PK
        +grant_kind: text
        +granted_at: timestamptz
    }
    class OrphanCleanupLog {
        <<table: orphan_cleanup_log>>
        +id: text PK
        +uid: text
        +identifier_masked: text
        +source: "cron"|"manual"
        +deleted_tables: jsonb
    }
    class Orgs {
        <<table: orgs>>
        +id: text PK
        +owner_id: text
        +plan: text
        +trial_ends_at: timestamptz
    }
    class AuthUsers {
        <<table: auth.users>>
        +id: text PK
        +email: text
        +phone_number: text
        +created_at: timestamptz
    }
    class rebind_contact_taken {
        <<rpc: SECURITY DEFINER>>
        +p_kind: text
        +p_value: text
        +returns boolean
    }
    class rebind_self_apply {
        <<rpc: SECURITY DEFINER>>
        +p_request_id: text
        +p_verified_value: text
        +returns table(status text)
    }

    %% Relationships
    CloudClient ..> cloudProxy : official domain rewrites /.cloud→/api/cloud
    cloudProxy ..> WorkBuddy cloud : server-side forward (no Origin / with public key)
    CloudClient ..> WorkBuddy cloud : internal address direct (with browser Origin)
    RegisterPage --> signupService : orchestrate main registration path
    LoginPage --> passwordAuthService : password sign-in
    LoginPage --> otpService : OTP sign-in / fallback
    OrphanCleanupSection --> orphanCleanupService : manual trigger
    FeedPage ..> phoneAccount : guidance criteria (live probing)
    ProfilePage ..> phoneAccount : blue-card criteria (live re-read)
    AccountSetupWizard --> rebindService : one-step email bind (reuses four rebind steps)
    AccountSetupWizard ..> ForgotPasswordPage : jump to reset page on success
    rebindService --> rebind_contact_taken : pre-send occupancy check (zero fetch)
    rebindService --> rebind_self_apply : verify-only supplementary bind write
    rebind_contact_taken ..> AuthUsers : read occupancy facts (excluding self)
    signupService --> otpService : email send / account-creation verification
    signupService --> rebindService : phone verify-only supplementary bind
    signupService --> registrationService : create organization
    signupService --> signupRewardService : first-time entitlement
    signupRewardService --> SignupGrant : grant_signup_trial()
    signupRewardService --> Orgs : update trial_ends_at
    registrationService --> Orgs : register_org_with_owner
    orphanCleanupService --> OrphanCleanupLog : audit
    VerifyAttempt --> OtpVerifyInput : produce verification inputs
    RegisterPage *-- VerifyAttempt : composition
    RegisterPage *-- SignupConsent : composition
```

### 4.2 RPC / Function Inventory and Permission Lockdown

All new functions use `SECURITY DEFINER` + a fixed `search_path = pg_catalog, public` (to prevent search_path hijacking) + explicit permission lockdown (`revoke ... from public` + `grant execute to authenticated` + `revoke ... from anon`; WorkBuddy grants `anon` automatically when a function is created, so it must be explicitly revoked). **Successful execution ≠ correct grant shape** — the real database must be checked for `prosecdef` / `search_path` / ACL.

| Function | Parameters | Returns | Permissions | Security points |
|---|---|---|---|---|
| `grant_signup_trial()` | none (proves `auth.uid()`) | `table(granted boolean, trial_ends_at timestamptz)` | grant authenticated / revoke anon | `insert ... on conflict (uid) do nothing` yields `FOUND`; only a fresh insert sets `orgs.trial_ends_at` to `now()+7d`; idempotent, throws on failure |
| `rebind_self_apply` | `p_request_id`, `p_verified_value` | status table | grant authenticated / revoke anon | own S5 row only + value matches verified row + 24h + idempotency + value allowlist + atomic DB mutation/audit |
| `rebind_apply_result` (v9 admin fallback) | `request_id`, `verified_value`, `actor` | status table | `platform_admins` gate | Admin DB-mutation fallback, kept not deleted |
| `rebind_contact_taken` | `p_kind in ('email','phone')`, `p_value` normalized value | `boolean` (true = occupied by **someone else**) | grant authenticated / revoke public / revoke anon | Source of truth `auth.users`; `auth.uid() is null` throws 42501; `u.id::text <> auth.uid()::text` excludes self; email compares `lower(btrim())`, phone compares `btrim()`; **returns only boolean, never contact/uid** |
| `cleanup_orphan_accounts(p_source)` | `p_source in ('cron','manual')` | deletion result table | **not granted** to public/anon/authenticated, only owner/cron | Central filter / table deletion / audit, single transaction; only one copy of the core logic |
| `admin_cleanup_orphan_accounts()` | none | same as above | grant authenticated / revoke anon | First validates `auth.uid() ∈ platform_admins`, otherwise raises 42501, then delegates to the core function |

> **Why split into two cleanup functions**: a pg_cron job has no user session (`auth.uid()` is NULL), while the admin button must be "admins only." Putting the admin check inside the core function would reject cron; granting the core function to authenticated would let any user pass `p_source='cron'` to bypass the check. Hence "core not granted + a thin admin wrapper that validates then delegates."

### 4.3 Table Responsibilities

| Table | Responsibility | Permission posture |
|---|---|---|
| `orgs` | Organizations and trial (`trial_ends_at` reused as the 7-day entitlement, no new points number invented) | By `owner_id = auth.uid()` |
| `signup_grants` | First registration-and-sign-in entitlement ledger, `uid` primary key guarantees idempotency by UID | Self select only; writes only through RPC |
| `orphan_cleanup_log` | Orphan cleanup audit (append-only, with masked identifier, `source`, `deleted_tables`) | No authenticated/anon select; read by admin function / back office |
| `rebind_requests` / `rebind_audit_log` | Rebind applications (S5) and audit | Read/written by protected RPC |
| `consent_records` / `terms_acceptances` | Terms and marketing consent (the experience-improvement program has its own `source`, not mixed into marketing) | By self / protected writes |
| `auth.users` | Platform-managed identity table; **only source of truth for the pre-check RPC, no front-end read** | Written only by protected DB-layer functions |

### 4.4 Key Front-End Service Signatures

```ts
// Registration orchestration primitives
verifyEmailForSignup(input:{email,code,password,verificationId,isExistingUser}): Promise<SignupOrchestrationResult>
bindPhoneToCurrentUid(input:{phone,code,verificationId}): Promise<SignupOrchestrationResult>   // verify-only bind, no second UID
createOrganizationForSignup(input:{orgName,displayName,email,consent}): Promise<RegisterResult>

// Send / account-creation verification / rebind
sendOtp(OtpTarget): Promise<OtpSendResult>
verifyOtp(input:OtpVerifyInput): Promise<OtpVerifyResult>   // isExistingUser comes from the receipt, never guessed
sendRebindCode(RebindTarget): Promise<OtpSendResult>        // internally passes rebind_contact_taken pre-check first
verifyRebindCode(input): Promise<TokenFingerprint>           // verify-only endpoint, fingerprint only
submitRebindRequest(input): Promise<RebindSubmitResult>
selfApplyRebind(id, value): Promise<SelfApplyResult>        // calls rebind_self_apply(p_request_id, p_verified_value)

// Password / entitlement / cleanup / shape probing
passwordSignIn(email, password); signUpWithOtp(input); beginPasswordReset(email); completePasswordReset(input)
grantSignupTrial(): Promise<GrantTrialResult>               // granted=false = idempotent hit
triggerOrphanCleanup(): Promise<CleanupResult>               // demo zero side effects
detectPhoneOnlyAccount(): Promise<boolean>; detectEmailOnlyAccount(): Promise<boolean>
hasPasswordSet(uid): boolean; markPasswordSet(uid): void
```

### 4.5 Cross-File Contract Discipline

1. **Copy**: the Simplified Chinese original is the dictionary key; all user-visible copy uses single-argument `t('...')`, registered in both `dict-en.ts` and `dict-tw.ts`; `audit:i18n` must report 0 errors.
2. **Hide supplementary binding**: registration UI and guards must not contain the words "supplementary bind"; use only "registering / email verified / phone verified / registration incomplete, please retry."
3. **Duplicate-check safety**: no account-existence enumeration on the sign-in side; a write-side occupancy pre-check is allowed and required (boolean only, excluding self, no contact/uid returned). `is_user` can appear in both channels' receipts and serves only as a post-send race guard.
4. **Pre-action guards**: every guard that "blocks the user" runs before the side effect; where WorkBuddy has no check-only capability, build a boolean RPC.
5. **UID / session**: the front end never passes uid/owner_id/id/status by hand; organization creation passes no owner_id; cross-session validation uses `SESSION_MISMATCH`.
6. **Shape criteria**: use live re-read results, not `accountSecurityDone` or partial-factor proxies; `skipped` means only "closed this time"; UID-isolated account facts are not session state, so logout cleanup preserves both `PERSIST_KEEP` prefixes.
7. **Guard style**: source guards use `import.meta.glob(..., {query:'?raw'})` to read raw source + `stripComments` before asserting; every guard has at least one "counterexample self-proof" (force the gate to constant false and the nail test must turn red).
8. **RLS / permissions**: new functions uniformly definer + fixed search_path + anon revoked; `platform_admins` is the single source of truth for admin identity.

---

## 5. Deployment and Verification

### 5.1 Two Pitfalls of the Same-Origin Proxy: Cloud Runtime ≠ Local Mock

The same-origin proxy on the official domain (`src/lib/cloud.ts` + `cloud-functions/api/cloud/[[default]].js`) exposed two problems on real devices that local mocks could not prove; both have been fixed in the EdgeOne function:

- **Set-Cookie swallowed (500)**: `buildResponseHeaders` once used `const` to hold a cookie array and then reassigned it, triggering a TypeError → 500 in real multi-value `Set-Cookie` scenarios. Changed to `let cookies = []` + `push`, and to using `getSetCookie()` to obtain the unsplit raw cookie strings and `append` them one by one (commit `d489726`).
- **stream body read as `[object Object]` (400)**: passing `request.body` (a ReadableStream) straight through to upstream was not forwarded correctly by the EdgeOne runtime, and WorkBuddy received `[object Object]` → 400 `invalid_argument`. Changed to `await request.arrayBuffer()` to read raw bytes, safe for both JSON and binary (commit `63ade38`).
- **Bypass-scan discipline**: after any architectural change (such as unifying SDK fetch proxying), scan once more for hand-written `fetch` calls still hitting old endpoints directly — `rebindService`'s hand-written `fetch` once bypassed the SDK proxy and was also moved to `authApiBase()` to decide same-origin vs. direct by `isOfficialDomain()`. Happy-path mocks cannot prove the proxy / transport layer.

### 5.2 Dual-Track Verification

- **Sole authority before release: `npm run gate` (9 steps)**. `test` goes through esbuild without typechecking, so a green vitest alone does not count; typecheck / lint / i18n / secret / T9 / ADR all pass as part of gate.
- **Daily incremental: `npm run gate:fast`** (`scripts/_gate_fast.cjs`, landed during the acceptance period): diff baseline + 6 classes of red-line guards + size guards + import-closure selection + coverage guards + 8 static steps + deterministic-order `test:gate`. **Prefer failing and demanding the full run over a fake green**; the 8 cross-cutting tests read whole-repo raw source via `import.meta.glob` (a genuine anti-missed-test design), and the fact that coverage guards almost never go truly red is a fact, not a fake green; the core set is nearly identical to the selected set, measured at roughly 2.2x speedup rather than tens of seconds. `_gate.cjs` is byte-identical and business code is unchanged.

### 5.3 Dual-Channel Release

The official `app.example.com` ships the CLOUD bundle (EdgeOne functions + same-origin proxy), and the internal `preview.example.com` ships the same. Three-way verification of the two versions: index sha256 / entry JS sha256 / local staged all match; EdgeOne `/api/cloud/health` returns 200; the neighboring site `hardware.example.com` returns 200 and is unaffected; lazy-chunk content must be verified in the corresponding chunk (do not conclude from where grep matched). New components must ship in both versions and pass three-way verification.

### 5.4 Deployment Order Discipline

New DB functions must ship **before** the front end that depends on them: if `rebind_contact_taken` is missing while the front end ships first, fail-closed makes all rebind sends return `SEND_FAILED`. Real-database DDL is executed with founder authorization and verified against `prosecdef` / `search_path` / ACL; `revoke from anon` cannot be skipped (WorkBuddy grants anon automatically on function creation, and execution succeeding ≠ the grant shape being correct).

---

## 6. Changelog

| Version | Stage | Changes |
|---|---|---|
| v1.0 | Initial | First draft: two verifications bound to one UID, product-equivalent rollback position, idempotent 7-day entitlement, orphan pg_cron automatic cleanup + the same admin function. |
| v1.1 | Post-acceptance alignment | Implementation alignment after acceptance: added the platform-capability-boundary chapter, revised the pre-check, probing, wizard, and dual tracks against real-device evidence. |
| **v2.0** | **Final / structural rewrite** | **Structural rewrite**: rewritten from a "task breakdown" document into a final-state architecture narrative; platform constraints and trade-offs woven into the corresponding chapters, deprecated approaches recorded only here; the two companion Mermaid diagrams redrawn to the new structure. |

**Deprecated approaches (recorded for traceability, not current design)**: in-page two-step wizard (bind email + in-place email reset code, no page jump) → one-step email bind + jump to `/forgot-password` (painful backtracking); `accountSecurityDone(uid)` as the show gate → live shape probing; creation-time localStorage shape flag as primary criterion / early return → live re-read primary, flag only as fallback; immediately starting fully self-hosted identity + migration compensation → WorkBuddy session exchange + back-office custom sender/templates (deferred initiative); the L246 "our own SES cannot inject the WorkBuddy code" deadlock judgment → overturned by official custom-sender/template evidence.
