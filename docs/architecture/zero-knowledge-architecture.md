# Zero Knowledge Architecture - Reborn Apps

## Core Principles

Reborn Apps is built on a **True Zero Knowledge** architecture, meaning:

1. **The server holds no personal data about users**
   - No email field in the database
   - No phone number or other contact information
   - The only plaintext identifier is `username` (required for uniqueness)

2. **All user data is end-to-end encrypted**
   - Task and note titles
   - Descriptions and content
   - List, folder, and tag names
   - User preferences
   - Even metadata (colors, icons)
   - **Sensitive behavioral metadata** - `is_completed`, `is_starred`, `due_date`, `reminder_date`, `is_pinned`, tag↔note associations - hidden inside an encrypted `metadata_encrypted` field (JSON → AES-GCM). The server sees only an opaque cipher string
   - **Session device information** - `device_info_encrypted` in `UserSession` and `UserWebPushSubscription` - parsed User-Agent (e.g., "Chrome · Windows") encrypted with AES-GCM on the client. The server does not know the device type or browser

3. **Encryption keys never leave the device**
   - The master key is generated locally
   - The server stores only an encrypted version of the master key
   - The user's password is never sent to the server

## User Data Structure

```typescript
interface User {
  id: string;                    // UUID
  username: string;              // Only plaintext identifier
  password_hash: string;         // Argon2id hash (legacy PBKDF2 supported)
  master_key_encrypted: string;  // Encrypted master key (AES-GCM, wrapped via PBKDF2 600K)
  master_key_salt: string;       // Salt for key derivation
  settings_encrypted?: string;   // Encrypted user settings
  created_at: Date;
  updated_at: Date;
}
```

## Server Visibility Model

In a Zero Knowledge model, there is a boundary between **relational structure** (needed by the server for indexing, authorization, and sync) and **content** (always encrypted). The table below documents deliberate decisions about what remains in plaintext as relational keys.

| Field | Server visibility | Rationale |
|---|---|---|
| `id` (UUID) | Plaintext | Primary key of every entity. Required for sync addressing. |
| `user_id` | Plaintext | FK to `User`. Required for ownership-based authorization, in the application code and in the database (see "Account isolation in the database" below). |
| `task_list_id` / `folder_id` / `parent_task_id` / `parent_id` | Plaintext (FK) | **The server sees the tree structure** (which task belongs to which list, which note to which folder). This is deliberate - the server must handle cascade deletions, per-list/folder authorization, and per-parent sync sorting. **The server does not know the names** of lists or folders (`name_encrypted`). |
| `tag_ids` (note↔tag relation) | **Hidden inside `metadata_encrypted`** | Deliberately different from `folder_id`: a many-to-many tag relation would be a strong correlation analysis channel (which notes share tags → topical graph → behavioral fingerprint). There is no `NoteTag` table on the server - the full list of tag IDs is part of `NoteSensitiveMetadata`, encrypted alongside the note. |
| `created_at` / `updated_at` | Plaintext | Required for sync (delta pull, conflict resolution). Reveals activity patterns over time, but not content. |
| `position` | Plaintext | List ordering. A number without context. |
| `metadata_encrypted` | Ciphertext | Bundle of sensitive behavioral metadata (`is_completed`, `is_starred`, `due_date`, `is_pinned`, `tags`, etc.) encrypted as a single JSON object. The server sees an opaque cipher. |
| `SavedSearch.query_encrypted` / `name_encrypted` / `metadata_encrypted` | Ciphertext | Saved searches (smart folders) store the user's query string, display name and behavioral metadata (e.g. the search-in-content toggle) encrypted. The server never sees which operators, tags, or phrases a saved view filters by - nor which views scan note bodies; evaluation happens exclusively client-side through the same parser as live search. The metadata bundle is written for **every** row (also for default values), so its mere presence cannot leak the toggle state. The server sees only **how many** saved searches exist and the optional `folder_id` they are pinned to (a FK already visible per the tree-structure row above). |
| `Note.metadata_encrypted` (re/notes) | Ciphertext (padded) | A note's pinned/starred flags, tag IDs, periodic-note stamp, color mark (a key from the closed palette, never a hex value) and archive marker (`archived_at`, see "The archive" below). The JSON is padded to whole 128-byte blocks before encryption, sized from a "twin" with every short closed-set value at its longest (color set, both flags `false`, the archive marker always counted): the ciphertext length depends only on the number of tags (in steps of about three tag IDs) and on whether the note is a periodic one - never on its color, star or pin, and never on whether it is archived. Bundles written before padding stay unpadded until their next metadata change; a bundle so close to the server size limit that padding would cross it (around 180 tags on one note) is stored unpadded rather than rejected. The color and the archive marker are decrypted into the in-memory note index only - they are never stored in plaintext on the device. |
| `Folder.metadata_encrypted` | Ciphertext (fixed-length) | A folder's appearance in re/notes (color and icon, as keys from closed sets) and its archive marker (`archived_at`) bundled into one encrypted JSON object. AES-GCM does not hide plaintext length, and with short keys from closed sets the length alone would narrow down the choice, so the JSON is padded to a fixed 128-byte block before encryption, sized as if the archive marker were always present: every bundle has the same ciphertext length. The server sees only **whether** a folder has ever had a bundle written (a color, an icon or an archive change), not which. |
| `*_encrypted` (e.g., `title_encrypted`, `name_encrypted`, `content_encrypted`) | Ciphertext | All user-visible text data. |

### Account isolation in the database

The plaintext `user_id` also lets the database keep accounts apart on its own. The applications connect as a role bound by PostgreSQL Row Level Security and declare for every query which account it acts for; policies on every table refuse rows of another account even when a query forgets its filter. The policies use only identifiers from the table above and never content, so they add nothing to what the server can see. They guard against a bug in a query. Against a compromised server the protection is the encryption described in this document. Details: [Security Overview](../security/security-overview.md), section 4.

### Why `folder_id` is plaintext but `tag_ids` are encrypted

- **`folder_id`** is a **1-to-N** relation (a note has exactly one folder, a folder has N notes). Similar to `task_list_id`, the server needs this for cascade operations (folder deletion, note relocation) and per-parent sync. The leaked information is: "this user has N folders, folder X contains M notes." It reveals neither content nor inter-note relationships.
- **`tag_ids`** is an **N-to-M** relation. If it existed in plaintext as a `NoteTag(note_id, tag_id)` table, the server could build a graph of "which notes share tags" - a short step from a topical fingerprint of the user, even without knowing tag names. For this reason, the full `tag_ids` list lives inside `metadata_encrypted` and does **not** exist on the server as a separate relational table. Tag names (`tags.name_encrypted`) are encrypted independently.

**Practical consequences:**

- Filtering/sorting by folder can be performed server-side (standard WHERE/INDEX).
- Filtering by tags **must** happen client-side after decrypting `metadata_encrypted` (or from the in-memory `NoteIndex`).
- Any new relation with similar correlation risk (e.g., "related notes") should go into `metadata_encrypted`, **not** as a separate table.

### The archive (re/notes)

Archiving a note or a folder hides it from the everyday lists and from search without deleting it. The server does not know the archive exists:

- Archiving sets an `archived_at` timestamp **inside the item's `metadata_encrypted` bundle**; restoring removes it. There is no plaintext flag, no extra table and no endpoint for it. The plaintext `is_archived` column on notes is unrelated: it is the historical wire name of the trash flag. The same column on folders is unused.
- **Nothing is moved.** An archived item keeps its `folder_id` / `parent_id`, so the plaintext folder structure, the only organizational data the server can see, does not change when something is archived or restored. A design that moved items into a separate "Archive" tree would have told the server which items are archived and when.
- A folder's marker covers its whole subtree. The notes inside carry no marker of their own, so archiving a folder with hundreds of notes is one folder update.
- Both bundles are padded as if the marker were always present, so archiving or restoring does not change the ciphertext length. To the server it is one more metadata update, indistinguishable from starring a note or changing a folder's color.
- The client's Encryption Guard treats `archived_at` as a sensitive field name: a payload or a local row carrying it in plaintext next to ciphertext is rejected.

## Account Recovery

No email is stored and the server cannot decrypt anything, so the account has no reset path that goes through the server:

1. **A forgotten password cannot be recovered or reset**
   - The master key is wrapped with a key derived from the password, and the server sees neither, so nothing on the server can unwrap it or accept a new password in place of the old one
   - Recovery codes do not change this: they are not a way back into an account whose password is lost
   - The safeguard is a copy of the data kept by the user, such as an export made in Settings

2. **Recovery codes stand in for the authenticator app, not for the password**
   - They exist only for accounts with two-factor authentication: a code replaces the TOTP code once, for example when the phone with the authenticator app is lost. The password is still needed
   - 8 codes (`XXXXX-XXXXX` format), created in the same step that turns two-factor authentication on and shown once. They are part of the 2FA settings, where a new set can be generated; without 2FA a code is never checked
   - **Hashed with SHA-256 before server-side storage** - the server generates the codes, returns them once and keeps only the hashes
   - Single-use only - each code is marked as used after a successful use
   - With 2FA on, replacing the set needs a code from the authenticator app or one of the current recovery codes, and turning 2FA off deletes the set
   - The user is solely responsible for storing them securely

## Authentication Flow

1. **Registration**

   ```
   1. User provides username and password
   2. Client solves a Proof-of-Work challenge (HMAC-SHA256)
   3. A master key is generated locally
   4. The master key is encrypted with the user's password
   5. Sent to the server:
      - username
      - password hash (Argon2id)
      - encrypted master key
      - PoW solution
   ```

   > **Why PoW instead of CAPTCHA?** Traditional CAPTCHAs (reCAPTCHA, hCaptcha) send data to third-party servers, which contradicts the Zero Knowledge principle. PoW is self-contained - no external tracking, no cookies, no fingerprinting.

2. **Login**
   ```
   1. User provides username and password
   2. Server returns the encrypted master key
   3. The master key is decrypted locally using the password
   4. All data is decrypted locally
   ```

## The Key on the Device

The master key never leaves the device, but it has to be kept somewhere between visits. What is stored depends on the platform and on one optional setting:

| Mode | At rest on the device | When the password is asked |
|---|---|---|
| Web / PWA (default) | The master key as a `CryptoKey` in IndexedDB - browser storage, no hardware protection | At sign-in only |
| Web / PWA with **App Lock** on | Only the password-wrapped key, the same envelope the server stores | When the app is opened with no other tab of it unlocked, and after the chosen idle time |
| Native apps | The key wrapped by the platform key store (Android Keystore / iOS Keychain) | At sign-in only |
| No-account mode with a passcode | Only the passcode-wrapped key | On every start |

**App Lock on the web** is opt-in and off by default. While it is on, the unwrapped key exists only in the memory of open tabs: it is never written to IndexedDB or session storage. Locking - manually, after the idle time, or simply by closing the app - drops the key in every tab. Unlocking re-derives it locally from the account password (PBKDF2 600K + AES-GCM), so it also works offline, and its strength is the strength of that password. Nothing new is sent to the server and the server visibility model above is unchanged.

An unlocked tab hands the key to other tabs of the same origin (a new tab, a reloaded one, the other app) over a `BroadcastChannel`, so only the first tab asks for the password. The handoff is in memory and same-origin only; nothing reaches disk, so a closed browser is still a locked one. A tab that is itself due to lock does not answer, and an offer older than the last lock is ignored.

What App Lock does not do:

- It does not sign the user out. The session stays valid, so someone with access to the browser profile could still call the API - and would get ciphertext.
- It does not protect a tab that is currently unlocked, and it does not isolate tabs from each other: script running in another tab of the same origin can ask an unlocked tab for the key, as it could read it from IndexedDB with App Lock off. On `reapps.eu` that origin also serves the website, which is why the website's code is treated as part of the web client (threat model, CORE-13).
- It protects titles and content. A few local index fields that contain no text (completed / starred / pinned flags, due dates, tag IDs) stay unencrypted in IndexedDB while locked. They exist only on the device and are never sent to the server.

Wrong passwords on the unlock screen neither sign the user out nor delete local data: they add a growing delay that is kept on the device.

## Encryption Guard

To enforce the Zero Knowledge contract at the code level, all data leaving the client passes through a **3-layer encryption validation** pipeline:

1. **Post-encrypt** - validates ciphertext format (`iv:ciphertext`, Base64) immediately after encryption
2. **Pre-save** - validates before writing to IndexedDB
3. **Pre-sync** - validates before sending to the server

This defense-in-depth approach ensures that plaintext data cannot accidentally be persisted or transmitted due to an encryption failure or a programming error.

## Cross-Device Sync

- Each device has its own refresh token
- Data is encrypted before transmission
- The server is merely a "dumb" storage of encrypted data
- Conflicts are resolved client-side

## Architectural Consequences

### Benefits

- Absolute user privacy
- No data to leak in case of a server breach
- GDPR compliance "by design"
- User trust

### Design Trade-offs

These are deliberate architectural decisions that follow directly from the Zero Knowledge model - they are the cost of true end-to-end privacy:

- **No password recovery** - because the server cannot decrypt user data, there is no "forgot password" flow, and recovery codes do not provide one: they only replace the authenticator app of an account with 2FA. A lost password means the data on the server stays unreadable; a copy kept by the user is the only fallback
- **No email-based notifications** - because no email is stored. Push notifications are supported instead
- **Support cannot access or recover user data** - by design, the server holds only ciphertext
- **The user is the sole custodian of their data** - full ownership also means full responsibility

## Note: AES-GCM Birthday Bound

AES-GCM with a 96-bit IV (12 bytes, randomly generated) has a limitation known as the **birthday bound**: after ~2^32 (~4.3 billion) encryptions with the same key, the probability of IV collision becomes dangerously high, which could result in plaintext disclosure.

**In the context of Reborn Apps:**

- Each user has their own master key → the limit applies per-user
- A typical user performs ~100 encryptions/day (creating/editing tasks and notes)
- At 100 ops/day: ~43 million years to reach the limit
- **Conclusion**: at the current usage scale, the risk is effectively zero. Key rotation is not required - this aligns with the industry standard for E2E apps (Signal, Proton, 1Password, Bitwarden). Changing the password re-wraps the master key with a new PBKDF2 derivation

---

*This architecture is the security foundation of Reborn Apps. For the full security posture, see the [Security Overview](../security/security-overview.md).*
