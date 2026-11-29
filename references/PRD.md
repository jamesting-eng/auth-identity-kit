> 📄 Merged against the latest development-repo version; this is the maintained source of truth.
# Login Gate — Final Design PRD

> ## Platform dependency / 平台依赖
>
> **MANDATORY BOUNDARY — Read before reusing this kit.** The design and implementation of this login gate **depend entirely on WorkBuddy's platform cloud services** (verification codes, session exchange, protected RPC writes over `auth.users`, and the absence of application-level scheduling), and the system is **deployed on Tencent Cloud EdgeOne** (same-origin edge-function proxy). **Other platforms have not been tested; migrating elsewhere may produce errors.** The reusable value of this kit is the **decision pattern — platform capability boundary → trade-off → final position — not portable code.**

> Version: **v3.0 (final design)** · Written by: PM · Stage: accepted
> Applies to: `<PRODUCT>` (a Vite + React + TypeScript single-page application)
> Source of truth: This document defines the **product behavior and acceptance criteria** of the login gate; the implementation design lives in `docs/login-gate-v2-architecture.md`. `docs/login-gate-refactor-and-test-guide.md` was frozen and archived after acceptance, and is kept for historical tracing only.
> This document contains no function signatures, SQL, or line numbers; deprecated approaches are recorded in a single line of the changelog and are not restated in the body.

This document describes **what the accepted login gate system looks like and why it is that way**: what the user sees on each path, what the system does, what WorkBuddy cannot do, and how we made trade-offs. The account model is "one UID + two contact channels (email and phone) + one set of password credentials." Sign-up, sign-in, profile completion, contact rebinding, password recovery, and workspace guidance form one continuous journey. Every design trade-off came from two weeks of on-device verification during the acceptance period: where the platform does not expose a capability, we do not fake a feature — we solve it with rule design, self-built protected capabilities, or an operational fallback.

---

## 1. Product Definition

### 1.1 Product Goals

| # | Goal | How we measure it |
|---|---|---|
| G1 | **Entry disambiguation**: users can tell at a glance apart the three entries — password sign-in, OTP sign-in/sign-up, and full registration — with email and phone OTP treated identically | The two sign-in tabs are semantically clear; password failures produce an explicit error without silently reshaping the form; new users can verify and enter without filling in a full profile |
| G2 | **One-screen account creation**: full registration collects everything on one screen, both verification actions give immediate feedback, and both contact channels land on the same UID | After the secondary bind succeeds, one UID holds both email and phone; the user only ever sees "registering" |
| G3 | **Convergent account security and unique contacts**: prompt for whatever is missing until both channels are present; one contact can be bound to only one UID | Incomplete accounts are prompted on every sign-in; an occupied target is rejected before any code is sent, with zero codes delivered; orphan accounts are cleaned up automatically every day |

### 1.2 User Stories

1. As a **new user**, I want to fill in email, phone, password, and organization name all at once on the registration page, verify both channels separately, and create one account with both contact channels in a single pass.
2. As a **user who just wants to look around first**, I want to enter my email or phone number, receive a code, verify it, and go straight into the workspace — without filling out a long form first.
3. As a **user with only one contact channel**, I want to be reminded on every sign-in to add the missing channel, until it is complete — even if I skipped the prompt last time.
4. As a **user who created an account with a phone OTP**, I want to bind an email first and then reset my password by email, instead of being stuck on a form that asks for a "current password."
5. As a **user rebinding a contact**, if the target is already taken by someone else, I want to be stopped before a code is sent — not to receive a code and only then discover I cannot bind it; if it is genuinely mine, the back office should be able to help.
6. As the **operator**, I want explicit consent records and automatic orphan-account cleanup, so that active accounts are not harmed and invalid accounts do not occupy slots indefinitely.

---

## 2. Journey 1: Registration and Sign-in

### 2.1 The Three Entries

| Entry | What the user sees | What the system does | Why it is this way |
|---|---|---|---|
| **Password sign-in tab** | One generic input (auto-detects whether it is an email or a phone number), password, forgot-password link, terms checkbox; phone form additionally shows country/region | Email + password success enters the workspace; failure reports an explicit "incorrect password"; phone-form failure additionally gives an honest downgrade notice and a "switch to OTP sign-in" button | WorkBuddy's acceptance of a phone number as a password username is unstable, so we do not promise a sign-in method we cannot deliver; a password failure never reshapes the form silently, so the user always knows what happened |
| **OTP sign-in/sign-up tab** | Choose email or phone, country/region (phone form), send code, enter code, terms checkbox | Send code → verify code → create account and session for a new user, sign in an existing user; both channels behave symmetrically | This is the conversion fallback entry and WorkBuddy's only stable general-purpose verification capability; email and phone are treated identically |
| **Full registration page** | Everything on one screen: email, phone (with country/region), password, confirm password, organization name, three checkboxes; separate send/confirm buttons for each of the two verification actions; progress advances by stage | Email verification creates the account and session; phone verification writes back to the **same UID**; the final button only creates the organization and enters the workspace | Collecting everything at once reduces back-and-forth; keeping the two actions separate surfaces errors immediately rather than at the very end |

The sign-in page also has two registration entries (the header nav and one below the sign-in button), both leading directly to the full registration page. When password failures reach the threshold, a banner appears — "Too many incorrect password attempts; reset your password now" — with a proactive switch button; only one banner is shown at a time, never stacked.

### 2.2 Email OTP Path

- Before a code is sent, show "Enter your email to get a code, then verify to sign in or create an account" and **do not claim whether that email is registered**.
- The send receipt carries "whether already registered": a new user submits the password along with the code; on success we **create the account, establish the session, and the UID comes into existence at that moment**; an existing user is signed in upon verification.
- Verification failure blocks retries on the spot. When the receipt says "already registered," the registration page guides the user to sign in, and the sign-in page goes straight down the sign-in branch.
- Without the terms checkbox, no code is sent and no code is verified; show an explicit hint and highlight the terms box, while keeping the button clickable (a disabled button gives no feedback, so the user cannot tell why nothing happened).

**Why**: Before a code is sent there is no reliable, compliant way to know who owns an email — a lookup endpoint would leak account existence. WorkBuddy only exposes that fact in the send receipt, so the copy is split into two phases — "neutral before sending / truthful routing after sending" — rather than guessing.

### 2.3 Phone OTP Path

- Country/region defaults to mainland China `+86`; other countries/regions are selectable in the list but marked "not yet available," and selecting one is blocked before the request is issued, with a prompt.
- Send code → enter code → verify code; a new user gets an account and session, an existing user signs in; this is independent of whether a password was ever set.
- Platform rate limit: only one code per number per minute; the UI shows a resend countdown and never issues invalid requests.
- The official domain and the internal address behave identically at the product level, but take different network paths: the official domain goes through a browser same-origin EdgeOne edge-function proxy, while the internal address connects directly to WorkBuddy.

**Why**: WorkBuddy only accepts `+86 + space + 11 digits`, and the client SDK incorrectly normalizes non-`+86` numbers into Chinese numbers (for example rewriting a `+1` number to start with `+86`). We therefore put a hard gate in front of the request and never hand such numbers to WorkBuddy. The official domain's public key uses an exact `Origin` allowlist, so direct browser calls are rejected — hence the same-origin proxy. That is the whole reason why the two domains take two paths.

### 2.4 Password Sign-in and Password Rules

- A password belongs to the UID, not to a channel; one UID has exactly one set of password credentials.
- While setting a password, show a live strength bar (low / medium / high); the rule copy is "at least 8 characters, including letters and digits; uppercase, lowercase, and special characters are allowed"; the strength bar is hidden for an empty password to avoid misleading an empty state.
- Both registration and password recovery have a confirmation field; mismatches block submission. All three entries (sign-in, registration, reset) share the same password fields and rules, with consistent copy across all three languages.
- Repeated password failures prompt an immediate password change — never an email change.

**Why**: WorkBuddy cannot detect whether an account has a password, so we turn a **capability problem into a rule problem** — full registration must pass both code verification and password setting; an account without a password can only be one that "did not finish registration," and the workspace guides the user to complete it. The system never needs to answer the question "does this account have a password?"

### 2.5 Full Registration: Two Independent Verification Actions

| Stage | What the user sees | What the system does | On failure |
|---|---|---|---|
| Email send/verify | "Email verified" | On success, create the account and session; UID is generated | Block on the spot, retry in place; no UID is created |
| Phone send/verify | "Phone number verified" | Verify only, create no session, write back to the **same UID**; no internal write-back wording in progress text | Block on the spot, stay on the phone step, do not enter the workspace |
| Final button | "Creating organization" → enter workspace | Only create the organization; the 7-day trial entitlement is granted idempotently by UID; a grant failure prompts but does not block | Report the organization creation failure truthfully |

- The two actions have their own buttons and immediate feedback; either failure blocks retries and grants no entitlement.
- Strict database rollback is impossible (when email verification succeeds, the session and UID already exist on WorkBuddy). The product-equivalent position is: from the user's perspective "registration is incomplete" — they cannot enter the workspace and receive no entitlement; long-incomplete accounts are finished off by the daily automatic cleanup.
- Internal terms such as "bind" and "write back" never appear in any user-visible copy.

**Why**: One verification code can verify only one channel at a time; moreover, calling verification sign-in inside an already logged-in session will **switch or create a UID** — it will never add the second contact to the current account. Field support does not imply a write path exists. Therefore email verification creates the account, and phone verification uses a verify-only path that writes the value back to the same UID based on the login state.

### 2.6 Fallback Path for Returning After Interruption

- Account created **≤3 days ago** with no organization yet: re-registering with the original email/phone shows "This account is already registered; please sign in"; after sign-in, the user is guided to the profile page to complete the profile (phone, password, organization name).
- Created **>3 days ago** and meeting cleanup conditions: the account has been deleted by the daily 03:00 automatic cleanup, and re-registering with the original contact yields a **new UID**; the UI does not mention "the account was cleaned up."

**Why**: Cleanup runs as a scheduled cloud task, independent of the user's computer or local automation; the 3-day boundary keeps the "come back and finish" rule from colliding with the "auto-delete" rule.

### 2.7 Terms and Preferences

- The Terms of Service and Privacy Policy are **mandatory** and cannot be submitted unchecked; the full text is viewable in an in-page dialog.
- The User Experience Improvement Program and marketing emails are **optional and unchecked by default**, each on its own row, with copy stating the purpose, scope, and how to withdraw.
- Using a phone number as a sign-in registration value is not subject to the marketing-consent gate; only marketing outreach is.

### Acceptance Criteria (Journey 1)

| # | Item | Testable criteria |
|---|---|---|
| AC1.1 | Two separate sign-in tabs | `tab-password` / `tab-otp` have independent forms; switching unmounts the other; different screens coexist inside the `login-card` |
| AC1.2 | Password failure does not reshape the form | Email password failure shows "incorrect password" and does not auto-expand the OTP area; at the threshold `login-password-reset-hint` and `switch-to-otp-after-fail` appear, and the user switches proactively |
| AC1.3 | Honest downgrade for phone password | Phone-form password failure shows `phone-password-unsupported` and `phone-password-switch-otp`, with copy stating the method is temporarily unavailable |
| AC1.4 | Email verification routing | Copy is neutral before sending; after sending, the receipt routes to new-account creation or existing-user sign-in; without terms consent, no code is sent and no code is verified (`login-terms`) |
| AC1.5 | Phone verification and country-code hard gate | Non-`+86` numbers are blocked with a prompt at selection/send time; `+86` sends normally (`phone-otp-panel` / `phone-submit`); successful verification enters the workspace |
| AC1.6 | Everything on one registration screen | `reg-email` / `reg-phone` / `reg-password` / `reg-org` / `reg-terms` / `reg-experience` are on the same page; optional boxes are unchecked by default; `reg-submit` is blocked until the agreement is checked |
| AC1.7 | Both verification actions give immediate feedback | Email pass shows `reg-email-ok`, phone pass shows `reg-phone-ok`; either failure shows `reg-email-error` / `reg-phone-error` and blocks retries |
| AC1.8 | Both contacts on one UID | After the phone verification write-back, the session UID matches the UID created at email verification; no internal write-back wording appears in user-visible copy |
| AC1.9 | Final button only creates the organization; entitlement is idempotent | After both verifications, `reg-submit` creates the organization and enters the workspace; the 7-day trial is granted idempotently by UID and is not re-granted on re-sign-in; a grant failure does not block |
| AC1.10 | Fallback path time boundary | A registered account ≤3 days old shows "already registered, please sign in" and is guided to complete the profile; >3 days it registers as a new user and gets a new UID |

---

## 3. Journey 2: New User Profile Completion

### 3.1 Workspace Account-Security Guidance (Mirrored Pair of Cards)

- **The trigger is the live on-the-spot fact of the account shape**: email but no phone ⇒ show the "add phone" card; phone but no email ⇒ show the "add email + set password" card; both present ⇒ show nothing.
- **Skip means "close this time only"**: after skipping, the card is dismissed for this session and shows again at the next sign-in until the missing channel is added; the workspace keeps a permanent "re-open account security guidance" entry so it can be brought back at any time.
- **The two cards are exact mirrors**: centered dialog + overlay, "Skip and go straight to the workspace" at the bottom, failure notice with a "Try again" button, permanent re-open entry, and the same trigger logic. Both the visual style and the functional gaps must be symmetric — not just the immediately visible styling.
- Guidance is isolated per UID, so switching accounts never crosses wires; account cards only appear after all foreground guidance (new project, tour, spotlight) has finished, so multiple cards do not swallow each other on the same screen.

**Why**: "Has an email + has set a password" is only a partial set of factors and cannot represent complete account security (an email-created account can still lack a phone); session snapshot fields can be empty while the client SDK has live values; a local flag written at account creation may be missed on the first frame, cleared on logout, or lost when switching accounts. Therefore live probing is the primary source of truth, with flags serving only as a directional fallback when probing fails outright — and skip flags are never used as a permanent gate.

### 3.2 Phone Users: Bind Email + Set a Password for the First Time

**Workspace card**: two visible states (bind email / set password), derived on the spot from the application record; both steps deep-link to the security settings area of the profile page, without rewriting send/verify/persist logic.

**Profile page**:
- A blue notice card states explicitly that users who created an account with a phone/OTP and have never set a password **have no "current password" to enter**; "change password" only applies to accounts that already have a password; to set one for the first time, use email reset.
- The security setup wizard **only performs the email-binding step**, embedded below "Sign-in methods," reusing the rebind chain (send → verify → submit → immediate effect). After binding succeeds, the sign-in-methods card above refreshes to the new email; the wizard provides a "Set password" link to `/forgot-password?email=<new-email>` (email pre-filled).
- When the session already has an email, the wizard is not mounted, and the blue card's set-password link carries the entry.
- Blue-card criterion: a live probe detects a phone-only account whose UID is not marked as having a password; it exits after the password is set.

**Why**: WorkBuddy has only three password-write entries (at registration, email OTP reset, and old-password change). A phone account has no email and no old password, so both of the latter are unavailable — it must bind an email first and then reset by email. WorkBuddy also has no ability to "bind an email and set a password with one verification code"; two codes are an objective limitation, but they are completed on separate pages rather than collected consecutively in one form. User feedback said entering a code twice in a row was painful, so we do not do a second code collection.

### 3.3 Email Users: Bind a Phone

- One step on the workspace card: deep-link to the phone form of the profile page's "Sign-in methods" card (deep link pre-opens the phone channel).
- Send code → verify code → submit → immediate effect; only the effective state counts as complete, with "Processing" shown while pending and retry allowed on failure.
- Once successful, the account has both channels and will not be prompted again at the next sign-in.

**Why**: This is the mirror direction of phone → bind email; it only fills the missing channel and does not repeat completed steps; the two directions are strictly mutually exclusive and never appear on the same screen.

### 3.4 Setting a Password Right After a Rebind

Once an email rebind takes effect immediately, the sign-in-methods card offers an in-place "Set a password now" link to `/forgot-password?email=<new-email>`. The phone channel does not trigger this link.

### Acceptance Criteria (Journey 2)

| # | Item | Testable criteria |
|---|---|---|
| AC2.1 | Show the matching card by account shape | Email without phone ⇒ add-phone card; phone without email ⇒ add-email card; both ⇒ nothing; first-frame probe failure still hits after retry |
| AC2.2 | Skip is not a permanent gate | After clicking "Skip and go straight to the workspace" at the bottom of either card, it is dismissed for this session and shows again at the next sign-in; permanent `phone-guide-reopen` / `email-guide-reopen` can re-open it |
| AC2.3 | Cards are mirrors | Both are centered dialogs + overlays, both have a bottom skip, both have a failure notice and "Try again"; application state is derived from records, not guessed |
| AC2.4 | Account facts come from live probing | Cards still appear correctly when an old account's refreshed snapshot has an empty email, the creation flag was missed, or the flag was cleared on logout |
| AC2.5 | Blue card and entry for phone users | `profile-password-paths` appears for "phone-only account with no password"; the copy states clearly there is no current password; `profile-set-first-password` points to email reset |
| AC2.6 | Wizard collects only one code | Inside `account-setup-wizard`, `wizard-email` / `wizard-send` / `wizard-bind-nonce` / `wizard-bind-submit` complete the email bind; no second code collection and no password field |
| AC2.7 | After binding, jump to the reset page | After binding succeeds, `wizard-bound` and `wizard-set-password` appear, linking to `/forgot-password?email=<new-email>`; the sign-in-methods card above shows the new email |
| AC2.8 | No wizard when an email already exists | When the session already has an email, `account-setup-wizard` does not appear and the blue-card link carries the set-password entry |
| AC2.9 | Email user adds a phone | `email-guide-go-bind` deep-links to the profile page phone form; after effect, `email-guide-done` and no prompt next time |
| AC2.10 | Set-password link after rebind | After an email rebind succeeds, `bind-then-set-password-next` and `bind-then-set-password` appear, pointing to `/forgot-password?email=<new-email>`; the phone channel does not trigger them |

---

## 4. Journey 3: Contact Rebinding

### 4.1 User Operation Path

Profile page "Sign-in methods" card → enter the new contact → send code → enter code → submit → **immediate effect** → the card shows the new contact, and the success copy states "The rebind is effective and can be used immediately."

- **Same value means no rebind**: when the new value equals the currently bound value, no code is sent and nothing is submitted — that is a misoperation, not a rebind. Email comparison is case-insensitive; phone comparison is character-by-character after normalization.
- Failures are reported truthfully: code-send failure, wrong code, application-write failure, and effect failure each get their own copy; a fake success state is never shown.
- Application state is read from the record; contacts shown to ordinary users are always masked.

### 4.2 Pre-Send Occupancy Pre-Check

- After the target contact is entered and **before any code is sent**, check occupancy: if the target is already bound to another UID, reject it directly with **zero codes delivered**.
- Copy: "This email/phone number is already bound to another account. Please choose another; if it genuinely belongs to you, contact the back-office staff." No internal mechanism is exposed externally.
- Keep the post-send receipt guard: when the receipt marks "already registered," compare the current account's live contact with the target — re-verifying one's own contact is allowed, while someone else's occupancy or an unreadable current identity is rejected (unreadable is treated as failure, never guessed).
- This rule only constrains **binding/rebinding**; signing in on the sign-in page with a registered email/phone to receive a code is unaffected.

**Why**: WorkBuddy has no "check-only, send-nothing" endpoint; the "already registered" flag is available only in the send receipt — deciding after sending means the code has already been delivered and the user receives a code they cannot bind. So we build our own protected boolean pre-check, and we do not send a code even when the pre-check itself errors. The post-send guard remains as defense in depth against races, covering the window between pre-check and send.

### 4.3 Back-Office Fallback

The original owner of the old contact, or a user whose legitimate contact was blocked by the guard because they registered twice, can contact the back-office staff; after verifying identity, staff manually release the old occupancy and rebind. This is an operational action, not a self-service in-product feature; external copy only says "contact the back-office staff."

### 4.4 Why Self-Service Immediate Effect

WorkBuddy has no scheduled tasks, EdgeOne functions, or webhooks, its identity-management interface is read-only, and changing a contact can only rely on a self-built protected capability; hanging execution off the founder's personal WorkBuddy automation means users cannot rebind when the founder is traveling, on a weekend, or away from their computer. We therefore let users self-apply immediately after verifying on the front end. Security comes from "you can only modify your own application, the value must match the verified one, it is time-limited and one-time idempotent," not from "nobody can touch it."

### Acceptance Criteria (Journey 3)

| # | Item | Testable criteria |
|---|---|---|
| AC3.1 | Immediate effect on rebind | After email/phone rebind completes, `login-methods-card` shows the new contact with copy "effective / usable immediately"; failures never show a success state |
| AC3.2 | Same value means no rebind | When the new value equals the current one (email ignoring case, phone after normalization), zero codes are sent and zero submissions occur |
| AC3.3 | Block occupancy before sending | When the target is already occupied by another UID, **no verification code is sent at all**, and the prompt includes "choose another / contact the back-office staff"; a pre-check error also sends no code |
| AC3.4 | Symmetric post-send guard | On both email and phone receipts marked "already registered," re-verifying one's own value is allowed, another's occupancy is rejected, and an unreadable current identity is rejected |
| AC3.5 | Sign-in unaffected | Sign-in with a registered email/phone code succeeds on the sign-in page; the occupancy rule applies only to the rebind chain |
| AC3.6 | Back-office fallback copy | Copy points to manual back-office handling with no internal-mechanism wording; after staff unbind and rebind, the user can use the contact normally |

---

## 5. Journey 4: Password Recovery

### 5.1 User Path

Sign-in page "Forgot password" → enter email → send code → enter code → new password + confirm password → success page → back to sign-in with the new password.

- The success page states the fact "password set," and the profile-page first-time set-password guidance and related workspace prompts exit accordingly.
- The success state **hides** the leading subtitle "Verify your identity with the email code first, then set a new password" — the copy is not changed at all, only its visibility; this avoids showing "to-do" and "done" in two different worlds on the same screen.
- The strength bar is hidden for an empty password; a confirmation mismatch blocks submission; password rules match the other two entries.

**Why**: Email OTP reset is the only password-write entry on WorkBuddy that does not require the current password; a phone account without an email cannot take this path and must bind an email first (see §3.2).

### Acceptance Criteria (Journey 4)

| # | Item | Testable criteria |
|---|---|---|
| AC4.1 | Complete recovery path | `forgot-email` → `forgot-send` → `forgot-nonce` → `forgot-submit` works end to end, `forgot-done` appears and can return to sign-in |
| AC4.2 | Success state is self-consistent | The leading subtitle is not rendered in the success state but is shown normally in the initial state; the copy itself is unchanged |
| AC4.3 | Password fields are consistent | No strength bar for an empty password; mismatch blocks submission; rule copy matches the sign-in/registration entries |
| AC4.4 | Guidance exits | After a successful reset, the UID is marked as having a password, and the profile-page first-time set-password guidance no longer appears |

---

## 6. Journey 5: Workspace Guidance

### 6.1 Serial Gate

Guidance has two levels — foreground and account: account-security guidance cards and set-password prompt cards appear only **after all** foreground guidance (new project, tour, spotlight) has finished. Cards pop up one by one independently; skipping one does not drag down the others; while foreground guidance is active, neither the account card nor the permanent re-open entry renders, and card state is already ready at mount, so delayed rendering neither loses nor duplicates it.

### 6.2 Skip and Re-Open

- Skip closes only this time; it shows again at the next sign-in until the account's missing items are complete.
- A permanent "Re-open account security guidance" entry sits at the lower left of the workspace, so the user can complete it whenever they want.
- All local guidance state is isolated by UID, so switching accounts never crosses wires; clearing session state on logout does not mistakenly clear account-level facts.

### 6.3 Design Note

"Skip" is an action for this session; "complete" is a state. Treating skip as the gate for "whether to show again" means a user who skips once never sees the guidance again. A multi-factor end state (whether account security is complete) must be judged by live facts that reflect all factors — not by a synchronous proxy function that sees only part of them, nor by a local flag written at the moment of account creation.

### Acceptance Criteria (Journey 5)

| # | Item | Testable criteria |
|---|---|---|
| AC5.1 | Serial gate | While foreground guidance is unfinished, neither the account card nor the re-open entry renders; the account card appears only after foreground guidance has finished one by one |
| AC5.2 | Independent skips | Skipping any foreground guidance does not affect other guidance; skipping the account card does not affect showing it again at the next sign-in |
| AC5.3 | Account switching isolation | Skip, set-password prompt, and account shape for different UIDs do not cross wires; after logout and re-sign-in, the same account's guidance criteria are still correct |

---

## 7. Supporting Rules: Entitlements and Account Lifecycle

| Rule | Final position |
|---|---|
| 7-day trial entitlement | Granted idempotently by UID on first registration and sign-in; not re-granted on repeat sign-in; a grant failure is reported truthfully but does not block entering the workspace. Consumption, expiry, and renewal rules are handled separately |
| Orphan account cleanup | Created **>3 days ago** + no organization + never signed in ⇒ automatically deleted in the cloud every day at **03:00**; associated data is deleted first in dependency order, then the account, and a cleanup log is written (masked identifier, time, trigger source). No distinction between misclick and interruption |
| Manual cleanup | A "Trigger cleanup manually" button in the admin console, visible only to admins; it calls the same protected logic as the scheduled task, with the log source distinguishing automatic from manual; the front end never calls account deletion directly |
| Legacy accounts | Currently no public beta and no legacy-account compatibility constraint; test accounts are cleaned up before the beta |

---

## 8. Requirement Backlog and Priorities

> P0 = must ship · P1 = should ship · P2 = nice to have. Detailed behavior and acceptance criteria are in the corresponding journey chapters.

| ID | Requirement | Priority | Chapter |
|---|---|---|---|
| R-01 | Two separate sign-in tabs, explicit password-failure errors, honest phone-password downgrade | P0 | §2.1 / AC1.1–1.3 |
| R-02 | Symmetric email and phone OTP channels, new-account creation, existing-user sign-in | P0 | §2.2 / §2.3 / AC1.4–1.5 |
| R-03 | Country/region hard gate and same-origin proxy on the official domain | P0 | §2.3 / AC1.5 |
| R-04 | Full registration on one screen + two independent verification actions + one UID | P0 | §2.5 / AC1.6–1.8 |
| R-05 | Mandatory terms, optional preferences unchecked by default; password strength and confirmation | P0 | §2.4 / §2.7 / AC1.9 |
| R-06 | 7-day trial on first registration and sign-in (idempotent by UID) | P0 | §7 / AC1.9 |
| R-07 | Workspace security guidance via live shape probing, skip applies to this session only, mirrored cards | P0 | §3.1 / AC2.1–2.4 |
| R-08 | Phone users bind email in one step + jump to email reset; blue-card live criterion | P0 | §3.2 / AC2.5–2.8 |
| R-09 | Mirror guidance for email users adding a phone | P0 | §3.3 / AC2.9 |
| R-10 | Pre-send occupancy pre-check on rebind + post-send guard + manual back-office fallback | P0 | §4.2 / §4.3 / AC3.3–3.6 |
| R-11 | Self-service immediate rebind, no-op on same value, truthful state | P0 | §4.1 / §4.4 / AC3.1–3.2 |
| R-12 | Complete password-recovery path + hiding the success-state subtitle | P0 | §5 / AC4.1–4.4 |
| R-13 | Serial guidance gate and UID isolation in the workspace | P0 | §6 / AC5.1–5.3 |
| R-14 | Daily automatic orphan cleanup + manual admin entry + log | P1 | §7 / AC1.10 |
| R-15 | Three-language copy sync, zero i18n errors | P1 | entire document |
| R-16 | Entitlement-grant funnel analytics, A/B experiment on registration copy | P2 | §7 |

---

## 9. Changelog

### 9.1 Version Chain

| Version | Stage | Position |
|---|---|---|
| v1 | Initial | First draft from five original requirements and a survey of the current state, listing open ambiguities for sign-off |
| v2 | First sign-off | Sign-in/registration split, two independent verifications, dual-channel alignment, D1–D6 finalized |
| v2.1 | Second revision | Verification failures treated identically, one password set shared by one UID, equivalent orphan-account approach |
| v2.2 | Cleanup redefinition | Orphan cleanup redefined: daily cloud job at 03:00, 3-day boundary, admin manual trigger sharing the same logic |
| v2.3 | Post-acceptance alignment | Implementation alignment after on-device acceptance: guidance criteria, mirrored cards, pre-send occupancy check, first-time password set, success-page subtitle; plus a new chapter summarizing platform constraints and trade-offs |
| **v3.0** | **Final / accepted** | **Structural rewrite**: all chapters rewritten around the accepted system, platform constraints and trade-offs woven into the relevant journeys, acceptance criteria rewritten against final behavior, deprecated approaches recorded only in this table |

### 9.2 Deprecated Approaches (one line each)

| Deprecated approach | Replaced by | Stage / reason |
|---|---|---|
| Expanding the OTP area in place on password failure | Two separate tabs + proactive user switch | Early; classified as a bug — a form must not reshape itself silently |
| Using a lookup endpoint to decide an email was unregistered and show a hint | Truthful routing by receipt after sending | Sign-off; a duplicate check leaks account existence |
| Associating two contacts by verifying directly in a logged-in session | Verification as an approval gate + self-built protected write-back | Early; WorkBuddy has no identity-association write path, field support ≠ writable |
| Detecting whether an account had a password before deciding guidance | Rule fallback: new registrations must verify and set a password | Early; WorkBuddy cannot detect password state |
| Forcing a password directly on phone accounts | Bind email first, then email reset | Early; no email and no old password, all three platform entries unavailable |
| Two-step in-page wizard, set password in place, no jump to `/forgot-password` | Bind email in one step + jump to `/forgot-password` for email reset | Acceptance; users reported entering a code twice was painful |
| Immediately building fully self-hosted identity with zero third-party branding in OTP emails | WorkBuddy session exchange first + back-office custom sender/templates, self-hosted identity as a separate initiative | Early; accept the branding compromise during the initial beta, migrate before commercialization |
| Binding rebinding execution to a personal WorkBuddy automation scheduled task | Self-service immediate effect + protected self-service write-back | Sign-off; users could not rebind when the computer was off while traveling or on weekends |
| Direct SDK connection from the official domain to the WorkBuddy platform cloud | Browser same-origin EdgeOne edge-function proxy; internal address stays direct | Acceptance; the public-key `Origin` allowlist caused 403 |
| Reading the receipt after sending to judge occupancy, hoping for a WorkBuddy check-only endpoint | Self-built protected boolean pre-check, blocked before sending | Acceptance; judging after sending means the user got a code they cannot bind, and the WorkBuddy endpoint ignores check-only parameters |
| Email + password set counts as account security complete | Live probing by account shape: fill whatever is missing | Acceptance; a subset of factors is not a multi-factor end state |
| `skipped` as a permanent gate, creation-shape flag as account fact | Skip applies to this session only; live probing primary, flag only as fallback | Acceptance; one skip meant never showing again, and the flag could be missed on the first frame or cleared on logout |
| Automatic deletion impossible, mark as pending cleanup + manual cleanup | Daily cloud cleanup at 03:00 + admin manual trigger sharing the same logic | Sign-off; mistaking "no delete method in the front-end SDK" for "cannot delete accounts" |
| Mirroring only the visible styling of the two cards | Line-by-line mirror of UI and function | Acceptance; the failure notice and retry button existed on only one card |

---

## 10. Boundaries and Open Items

- This PRD defines only product behavior and acceptance criteria; implementation details for interfaces, deployment, and verification are carried by the architecture document. `login-gate-refactor-and-test-guide.md` is frozen and archived and is not a source of truth.
- No competitor analysis was done (not requested).
- Open initiatives: fully self-hosted identity and own-brand email templates (before commercialization); a two-factor entry (WorkBuddy has no TOTP capability, so the entry is hidden); the WeChat sign-in rule framework is in place but exposes no entry; entitlement consumption/expiry/renewal rules are handled separately.
- Out of scope for this PRD: notification center, content analytics, billing page, sub-admin system, and other product modules.
