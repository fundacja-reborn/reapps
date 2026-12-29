# Security Overview - Reborn Apps

Reborn Apps is a suite of PWA productivity applications (task management and notes) built on a **True Zero Knowledge end-to-end encryption** architecture. This document describes the security model, cryptographic design, and protective measures currently in place.

---

## 1. Zero Knowledge Architecture

Reborn Apps follows a strict Zero Knowledge (ZK) principle: **the server never has access to user data in plaintext**. All encryption and decryption happens exclusively on the client device.

### What the server knows

| Data | Visibility | Rationale |
|---|---|---|
| `username` | Plaintext | Required for authentication and uniqueness |
| `password_hash` | Argon2id hash | Server verifies credentials; never sees the raw password |
| `master_key_encrypted` | Opaque ciphertext | Encrypted master key stored for cross-device access |
| `master_key_salt` | Plaintext | Required for key derivation on the client |
| Record IDs and foreign keys | Plaintext UUIDs | Required for relational integrity, sync, and authorization |
| `created_at` / `updated_at` | Plaintext timestamps | Required for delta sync and conflict resolution |

### What the server never sees

- **All user content**: task titles, descriptions, note bodies, list/folder/tag names - stored as `*_encrypted` fields (AES-GCM ciphertext)
- **Behavioral metadata**: completion status, starred/pinned flags, due dates, tag associations - bundled into a single `metadata_encrypted` field per record
- **Device information**: session device details are encrypted client-side (`device_info_encrypted`)
- **No email, phone, or any personally identifiable information** beyond the username
- **Reminder timing metadata is the single exception**, scoped to users who opt in to server-assisted background push delivery. See section 7 "Known Limitations" for the documented trade-off; users who keep that option off remain fully invisible to the server in this dimension. The native apps (Android, iOS, macOS) plan reminders on the device and send no reminder timing at all.

### Deliberate privacy trade-offs

The server sees the **structural graph** (which tasks belong to which list, which notes belong to which folder) because it needs this for cascade operations, per-parent sync, and authorization. However:

- **Tag associations are fully hidden.** Unlike folder membership (1-to-N), tag relationships (N-to-M) would expose a correlation graph that could fingerprint user behavior. Tag IDs are therefore encrypted inside `metadata_encrypted` - no `NoteTag` join table exists on the server.
- **Filtering by tags is client-side only**, performed against an in-memory decrypted index after unlock.

---

## 2. Cryptographic Primitives

| Purpose | Algorithm | Details |
|---|---|---|
| Password hashing | **Argon2id** (hash-wasm) | m=19456, t=3, p=1 |
| Key derivation | **PBKDF2** (Web Crypto API) | 600,000 iterations, SHA-256 |
| Data encryption | **AES-GCM** | 256-bit keys, unique IV per encryption operation |
| Master key wrapping | **AES-GCM** via PBKDF2-derived key | Master key generated locally, never transmitted in plaintext |
| Recovery codes | **SHA-256** | 8 single-use codes (`XXXXX-XXXXX` format), hashed before storage |
| Token signing | **HMAC-SHA256** (JWT) | With support for secret rotation via dual-key verification |

### Key lifecycle

1. **Registration**: A random master key is generated on the client, wrapped with a key derived from the user's password (PBKDF2 600K), and the ciphertext is sent to the server alongside the Argon2id password hash.
2. **Login**: The server returns the encrypted master key. The client derives the wrapping key from the password and decrypts the master key locally.
3. **Session**: The decrypted master key is persisted in IndexedDB (survives browser/PWA restarts) and restored automatically on app load. By default the key is cleared only on explicit logout. An optional **App Lock** for the web/PWA (off by default) keeps the key in memory only: nothing unwrapped is stored in the browser, and the account password is asked when the app is opened and after a chosen idle time (see [The Key on the Device](../architecture/zero-knowledge-architecture.md#the-key-on-the-device)). This matches industry practice (Standard Notes, Bitwarden, Proton Mail) - in a Zero Knowledge architecture, client-side storage protection against local device access is out of scope; ZK protects against server-side attacks. Native builds (Capacitor) go one step further: the key is persisted through the platform key store (Android Keystore / iOS Keychain) instead of IndexedDB, so only a hardware-wrapped ciphertext ever touches disk and the wrapping key is non-extractable.
4. **Data operations**: All encrypt/decrypt operations use the master key via AES-GCM. The key never leaves the device.

---

## 3. Authentication & Session Security

### Authentication flow

- Username + password authentication with Argon2id server-side verification
- Optional **two-factor authentication** (TOTP-based)
- **Recovery codes** for accounts with two-factor authentication: a single-use code replaces the code from the authenticator app. There is no password recovery and no email/phone recovery, by design
- With 2FA on, **the second factor also guards itself and the account**: turning 2FA off and deleting the account need the password and a code (from the authenticator app or an unused recovery code), and replacing the recovery codes needs a code. A session, with or without the password, is not enough to remove the second factor or to swap the recovery codes for new ones. The first set of codes is created in the same step that turns 2FA on, so an account never has 2FA without them. An account without 2FA stays on the password alone

### Token management

- **Short-lived access tokens** (JWT) with JTI-based blacklisting on logout
- **Refresh tokens delivered exclusively via `httpOnly` cookies** - never exposed in response bodies or accessible from JavaScript, eliminating XSS-based token theft
- **Refresh token rotation** with **family tracking** - if a refresh token is reused (indicating theft), the entire token family is revoked. The rotation is conditional, so two requests with the same token cannot fork the family; a token presented again within 60 seconds of its rotation, while its successor is still unused (a lost response or a race), receives the family's current token instead of ending the session
- **Device sessions** - every signed-in device has a session in Settings -> Sessions that slides with its refresh token, so each device can be signed out on its own; changing the password signs out every other device
- **Dual JWT secret support** for zero-downtime secret rotation (`JWT_SECRET` + `JWT_SECRET_PREVIOUS`)

### Brute-force protection

- **Per-username login lockout**: 5 failed attempts trigger a 15-minute lockout window, applied to both login and 2FA endpoints
- **Per-user lockout** on sensitive operations: change-password, 2FA disable, and account deletion all enforce attempt limits with automatic lockout
- **One budget of second-factor guesses per account**: a wrong code counts against the same lockout wherever it is entered (login, 2FA disable, account deletion, new recovery codes), so asking for a code in more places does not multiply the attempts. The code is checked only after the password, and a recovery code is marked used by a single conditional update, so it cannot pass twice
- **4-layer anti-bot protection** on registration:
  1. **Honeypot** - hidden field rejected if filled
  2. **Timing check** - submissions faster than a human minimum are rejected
  3. **Proof-of-Work (PoW)** - client must solve a server-issued HMAC-SHA256 challenge before the server accepts the request (no third-party CAPTCHA, consistent with Zero Knowledge - no external tracking)
  4. **Server-side signature verification** - the PoW challenge is signed server-side and verified before solution is checked
- **Constant-time responses** on login and registration to prevent username enumeration via timing side-channels
- **IP resolution hardening**: right-to-left `X-Forwarded-For` parsing with configurable trusted proxies (RFC 1918 awareness) to prevent IP spoofing

---

## 4. Transport & Content Security

### HTTP security headers

- **HSTS**: `Strict-Transport-Security: max-age=31536000; includeSubDomains` (production only)
- **Content Security Policy**: Nonce-based CSP (`mode: 'nonce'`) - eliminates `unsafe-inline` from `script-src`. Script sources restricted to `'self'`, `'nonce-…'`, and `'wasm-unsafe-eval'` (required for Argon2id WASM). Additional directives: `base-uri: 'self'`, `form-action: 'self'`, `object-src: 'none'`
- **Website CSP**: the static website served from the same origin (`https://reapps.eu/`) has its own policy, set by nginx only on the website's paths: `script-src 'self'` plus SHA-256 hashes of its inline scripts generated at build time, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`. The website shares the apps' origin, so it is part of the web client's trust boundary (threat model, CORE-13)
- **X-Frame-Options**: `DENY` - prevents clickjacking (consistent between nginx and application layer)
- **X-Content-Type-Options**: `nosniff` - prevents MIME-type sniffing
- **Server identity hiding**: `server_tokens off` in nginx - prevents version disclosure
- **Request size limit**: 1 MB maximum request body (enforced at both nginx and application level)

### Authorization & input validation

- **Ownership verification on every data endpoint** - all CRUD operations filter by `user_id` from the authenticated JWT; no endpoint relies on client-supplied user IDs (IDOR-safe by design, verified across all 47 API endpoints)
- **Auth middleware** in both applications' server hooks validates JWT on every protected request
- **Row Level Security in PostgreSQL as a second layer** - the applications connect to the database as a role that is neither a superuser nor the owner of the tables, and every query first declares, inside its transaction, which account it acts for. A policy on every application table then shows and accepts only the rows of that account, so a query that forgot its `user_id` filter gets nothing that belongs to someone else. A query that declares no account fails; it is never answered with an empty result. The few paths without a signed-in account get a narrow policy each instead of a way around the rules: sign-in sees the one account with the given name, token refresh the one row of the presented token, a public share link the one share with that slug, the push delivery job the push subscriptions and reminder schedule, and the cleanup job only expired idempotency keys and shares that expired or were revoked more than a day ago. The policies compare identifiers the server already sees (account id, account name, token, slug, timestamps) and never read user content
- Centralized request validation using **Zod** schemas (`validateBody()`) applied to all data endpoints (tasks, notes, folders, tags, subtasks, push subscriptions)
- HTML output from Markdown rendering sanitized via **DOMPurify** with restricted URI schemes; `<style>` elements never render, and external images, media and CSS `url()` written as HTML wait behind the same "ask before loading" setting as Markdown images

### Sync integrity

- **Idempotency middleware** on write endpoints prevents duplicate operations during offline sync retry

---

## 5. Client-Side Security

### Offline-first storage model

- **IndexedDB is the source of truth** - the app works fully offline, syncing in the background when connectivity is available
- **Separate IndexedDB databases per application** (`Reborn_task_DB`, `Reborn_notes_DB`) - prevents cross-app data corruption during schema upgrades
- **No optimistic UI updates** - the interface reflects data only after confirmed writes
- **Shadow indexes** (decrypted copies of sort/filter fields like `is_completed`, `due_date`) exist only in local IndexedDB for query performance - they are **stripped before any server sync**

### Encryption Guard

All data leaving the client passes through a **3-layer encryption validation** pipeline:

1. **Post-encrypt**: validates ciphertext format (`iv:ciphertext`) immediately after encryption
2. **Pre-save**: validates before writing to IndexedDB
3. **Pre-sync**: validates before sending to the server

This defense-in-depth approach ensures that plaintext data cannot accidentally be persisted or transmitted due to an encryption failure.

### Import content sanitization

Markdown content imported from external sources (`.md` files, Obsidian vault folders) is sanitized **before** encryption and storage:

- **Base64 images** (`![alt](data:...)`) - stripped (alt text preserved, data URI removed)
- **Dangerous HTML tags** (`<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<input>`, `<style>`, `<link>`) - removed entirely
- **Unsafe URI schemes** in links (`javascript:`, `vbscript:`, `data:text/html:`) - stripped (link text preserved)
- **Tags from frontmatter** - validated against safe character whitelist, length-limited

The same sanitization runs when a recipient saves a shared note to their own notes ("Save to my notes"), and a shared note or task over the app's size limits is refused rather than saved.

Additionally, base64 data URIs are blocked at all editor entry points (image dialog, paste, drop) and render as a warning placeholder in the preview. This is a defense-in-depth measure - DOMPurify protects at the rendering stage, but sanitizing at input prevents dangerous content from being persisted.

### Cross-app SSO

- Single sign-on between applications uses **shared `localStorage`** on the same origin (behind a reverse proxy), not IndexedDB - preserving database isolation

---

## 6. Supply Chain & Repository Security

### Build & dependencies

- **Automated dependency auditing** via `pnpm audit` in the CI pipeline
- **Automated dependency updates** via Renovate (covers both version updates and security patches; Dependabot version-updates is intentionally disabled to avoid duplicate PRs from two bots)
- **Monorepo module boundaries** enforced by Nx and ESLint (`@nx/enforce-module-boundaries`)
- **TypeScript strict mode** across the entire codebase
- **Docker production hardening**: non-root containers (`su-exec node`), no exposed database ports (DB accessible only via internal Docker network)

### GitHub repository controls

*Last verified: 2026-05-12*

Every push and pull request is automatically inspected by GitHub-native tooling. These controls run at repository level, independent of contributor permissions or branch protections:

- **CodeQL analysis** (default setup) - static analysis on every push and PR plus a scheduled rescan. Findings of severity **High or higher fail the merge check** (configurable failure threshold). **Copilot Autofix** is enabled and proposes remediations on detected issues.
- **Dependabot alerts** - vulnerability notifications across all manifest-tracked dependencies, with a custom rule preset configured to triage alert noise
- **Dependabot malware alerts** - separate channel for known-malicious packages, independent of CVE-driven alerts
- **Secret scanning with push protection** - commits containing recognized secret patterns are **rejected at push time**, not merely flagged after the fact
- **Code quality findings** - GitHub's standard quality analysis runs alongside CodeQL
- **Private vulnerability reporting** - external researchers can disclose findings through a private channel; see [SECURITY.md](../../SECURITY.md)
- **Security advisories** - published vulnerability advisories for downstream consumers when applicable
- **Prevent direct alert dismissals** (code scanning) - actors must submit a dismissal request rather than silently closing a finding, preserving an audit trail

---

## 7. Known Limitations & Transparency

In the spirit of transparency, these are conscious trade-offs in the current architecture:

| Area | Status | Notes |
|---|---|---|
| `style-src: 'unsafe-inline'` | Accepted | Required by SvelteKit's inline style generation. CSS-based exfiltration is significantly harder to exploit than script injection. |
| `img-src: 'https:'` in Notes | Accepted | Required for external images embedded in Markdown notes. Task app restricts to `'self' data:` only. |
| JWT algorithm | HMAC-SHA256 | Asymmetric signing (ES256) is planned but not yet implemented. Acceptable for a single-server deployment. |
| Token blacklist | In-memory | Access token blacklist is not persisted across server restarts. Risk is low given the short token lifetime (15 minutes). Redis-backed persistence is planned for multi-instance deployments. |
| Row Level Security scope | Defense in depth | Protects against a mistake in a query, not against a takeover of the server: whoever controls the application can declare any account, and the owner role of the database is not bound by the policies. Against that, the protection is that the content is ciphertext. A self-hosted installation that leaves `DB_APP_USER` unset connects as the owner and has only the application-level checks; the server log says so at start. |
| No password or email-based recovery | By design | The server holds no PII beyond the username and cannot unwrap the master key, so a forgotten password cannot be reset and the data on the server stays unreadable. Recovery codes only replace the authenticator app of an account with 2FA. Users are responsible for their password, for a copy of their data and, with 2FA, for their recovery codes. |
| Reminder timing metadata | Server-visible (opt-in) | Required for server-side push delivery so reminders fire when the app is closed. When the per-account toggle "Background notifications (server-assisted)" is on, the server stores `(task_id, fire_at)` rows with `fire_at` bucketed to 5-minute marks client-side - it learns *when* a reminder fires, never *what* it is for. The toggle can be turned off to fall back to local-only delivery; the server then receives no reminder timing data at all. The native apps (Android, iOS, macOS) never send it: they plan reminders as local notifications on the device (on the Mac without the task title, because Time Machine backs up the system's notification database). Full design and threat model: [Push Notifications - Zero Knowledge Design](push-notifications.md). |

---

## 8. Reporting Security Issues

If you discover a security vulnerability, please report it responsibly. See the repository's [SECURITY.md](../../SECURITY.md) for details, or open a private security advisory via GitHub.

---

*Last updated: 2026-05-26*
