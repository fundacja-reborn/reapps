<p align="center">
  <img src="docs/assets/logo.svg" alt="re/apps logo" width="280">
</p>

<h3 align="center">Private. Encrypted. Yours.</h3>

<p align="center">
  Open-source, end-to-end encrypted productivity apps.<br>
  Your data never leaves your device unencrypted.
</p>

<p align="center">
  <a href="https://reapps.eu/notes">Try re/notes</a> · <a href="https://reapps.eu/task">Try re/task</a> · <a href="https://reapps.eu/changelog/">Changelog</a> · <a href="https://reapps.eu">Website</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/encryption-E2E%20Zero%20Knowledge-green.svg" alt="E2E Encryption">
  <img src="https://img.shields.io/badge/hosting-100%25%20EU-blue.svg" alt="EU Hosting">
  <a href="https://stats.uptimerobot.com/JDB9dZbrRv"><img src="https://img.shields.io/uptimerobot/status/m802908750-73cd6617a77cb5c5c4895145.svg?label=re%2Ftask" alt="re/task status"></a>
  <a href="https://stats.uptimerobot.com/JDB9dZbrRv"><img src="https://img.shields.io/uptimerobot/status/m802908780-a72ba338421275c9fc937b76.svg?label=re%2Fnotes" alt="re/notes status"></a>
</p>

---

<p align="center">
  <strong>re/task</strong><br>
  <a href="https://play.google.com/store/apps/details?id=eu.reapps.task"><img src="docs/assets/badges/google-play.png" alt="Get re/task on Google Play" height="40"></a>&nbsp;
  <a href="https://apps.apple.com/app/id6840377160"><img src="docs/assets/badges/app-store.svg" alt="Download re/task on the App Store" height="40"></a>&nbsp;
  <a href="https://apps.apple.com/app/id6840377160?platform=mac"><img src="docs/assets/badges/mac-app-store.svg" alt="Download re/task on the Mac App Store" height="40"></a><br>
  <sub>Android without Google Play: <a href="https://github.com/fundacja-reborn/reapps/releases/tag/task-android-1.1.4">APK on GitHub</a></sub>
</p>

<p align="center">
  <strong>re/notes</strong><br>
  <a href="https://play.google.com/store/apps/details?id=eu.reapps.notes"><img src="docs/assets/badges/google-play.png" alt="Get re/notes on Google Play" height="40"></a>&nbsp;
  <a href="https://apps.apple.com/app/id6781237599"><img src="docs/assets/badges/app-store.svg" alt="Download re/notes on the App Store" height="40"></a>&nbsp;
  <a href="https://apps.apple.com/app/id6781237599?platform=mac"><img src="docs/assets/badges/mac-app-store.svg" alt="Download re/notes on the Mac App Store" height="40"></a><br>
  <sub>Android without Google Play: <a href="https://github.com/fundacja-reborn/reapps/releases/tag/notes-android-1.3.5">APK on GitHub</a></sub>
</p>

> 📱 **re/task and re/notes are in the app stores** - for Android, iPhone, iPad and Mac, built from this same open-source code. On phones and tablets we recommend the store apps: their code ships inside the app, so it cannot be changed from our server ([threat model, CORE-12](docs/security/threat-model.md)). On Android without Google Play, install the APK attached to each Android release on GitHub, signed with our own key. Both apps also keep working in the browser at [reapps.eu](https://reapps.eu). Track what's next on the [changelog and roadmap](https://reapps.eu/changelog/).

**Reborn Apps** is a suite of two apps built with a **Zero Knowledge architecture** - all user data is encrypted on your device before it ever reaches the server. The server stores only ciphertext and cannot read your tasks, notes, or metadata. Both run in the browser as Progressive Web Apps and ship as native apps for Android, iOS and macOS.

Built by [Reborn Foundation](https://reborn.org.pl) (Poland), a European non-profit. Hosted on Hetzner Cloud (Germany). No tracking, no ads, no email required.

## Apps

### re/notes - Encrypted notes & documents

<p align="center">
  <img src="docs/assets/renotes-screenshot.webp" alt="re/notes - note list and an open note" width="700">
</p>

- **Markdown editor** - headings, lists, task checkboxes, tables, code blocks, images, and more
- **Live preview** - formatting renders inline as you type (Obsidian-style), with editable tables and syntax-highlighted code blocks; a side-by-side split view is also available
- **Folders & tags** - nested folders and tags; folders sort alphabetically or in your own order (drag and drop, also on touch screens)
- **Colors & icons** - a color and an icon for each folder and a color mark for notes, encrypted and synced like the names
- **Outline & table of contents** - a document outline panel of the open note's headings, plus an in-note table of contents you can insert; headings carry anchors, so links jump straight to a section (preserved in shared notes and PDF/Markdown exports)
- **Collapsible sections** - fold the text under any heading, or collapse a long note into a list of its headings with one button; works in the editor, Preview, and split view, and adds nothing to the note itself
- **Internal links & backlinks** - link between notes with `[[` autocomplete to build a knowledge base; a linked-notes panel gathers backlinks and outgoing links, flags mutual links, and marks broken ones
- **Periodic notes** - one-click Daily, Weekly, and Monthly notes (Obsidian-style); date-based titles with configurable formats, lazy-created folders, Daily on by default ([blog post](https://reapps.eu/blog/periodic-notes-daily-weekly-monthly))
- **Multi-select & bulk actions** - pin, star, color, move to folder, archive, or delete many notes at once (long-press on touch, header toggle on desktop); Select all takes the whole list, not only the notes on screen
- **Version history** - up to 10 saved versions per note; delete a single version, clear one note's history, or clear all history at once to free storage
- **Full-text search** with operators - `tag:work`, `folder:projects/active`, `created:<7d`, `has:link`, `-tag:archived`, … ([reference](docs/search-operators.md)); find-in-note with Ctrl/Cmd+F in the editor, split view, and Preview
- **Saved searches & smart folders** - save any query as a live, named view and pin it into the folder tree as a smart folder
- **Encryption X-Ray** - see exactly what the server sees (encrypted blobs)
- **Trash & recovery** - safely delete and restore notes
- **Archive** - put notes and whole folders away without deleting them; they leave the folder tree, lists, and search, stay editable, and Restore brings them back where they were. The archive marker lives in the encrypted metadata, so the server cannot tell which notes are archived
- **Text size, line spacing & note fonts** - separate sizes for the interface and for note text, five steps of line spacing, and an optional serif font for notes (with Arabic typefaces for Arabic script); fonts are served from our own server and work offline once selected
- **Workspace settings** - list or grid view of notes on desktop, a start page of your choice, a default folder for new notes, and a collapsible note list for focused writing
- **Import & export** - Markdown, JSON, PDF, or a portable password-encrypted backup that restores on any account (decrypted and re-encrypted entirely in your browser); import single `.md` files or entire folders with subfolders (e.g., an Obsidian vault) preserving directory structure, optionally rewriting links between imported notes (relative Markdown links and `[[wikilinks]]`) so they navigate in-app
- **Local folder sync** - link a folder of Markdown files on your disk and changed files are re-imported (and encrypted) automatically; one-way disk → app, never deletes notes (Chromium-based browsers)
- **Read-only share links** - publish a frozen snapshot of a note via an encrypted public URL; the snapshot key lives in the URL fragment so the server never sees it. Optional password, expiry, and view-count limit; revoke anytime ([blog post](https://reapps.eu/blog/sharing-notes-tasks-zero-knowledge-snapshots/)).

### re/task - Encrypted task management

<p align="center">
  <img src="docs/assets/retask-screenshot.webp" alt="re/task - task list and task detail view" width="700">
</p>

- **Task lists**
- **Subtasks** with progress tracking
- **Recurring tasks** - daily, weekly, or custom schedule
- **Starred & favorites** - focus on what matters
- **Due dates & reminders** with optional push notifications - delivered even when the app is closed via an opt-in server-assisted pipeline that learns *when* a reminder fires (bucketed to 5 minutes), never *what* it is for ([design doc](docs/security/push-notifications.md))
- **Smart views** - Today, Upcoming, Overdue, Starred, Completed
- **Full-text search** with operators - `list:Inbox`, `due:<7d`, `is:overdue`, `has:link`, … ([reference](docs/search-operators.md))
- **Trash & recovery** - restore deleted tasks within 30 days
- **Import & export** - JSON backup and restore, plus a portable password-encrypted backup that restores on any account (decrypted and re-encrypted entirely in your browser)
- **Read-only share links** - send a frozen snapshot of a task (with its subtasks) via an encrypted public URL; the snapshot key lives in the URL fragment so the server never sees it. Optional password, expiry, and view-count limit; revoke anytime ([blog post](https://reapps.eu/blog/sharing-notes-tasks-zero-knowledge-snapshots/)).

### Shared features

- 🔐 **End-to-end encryption** - data is encrypted on your device before reaching any server
- 📱 **Offline-first PWA** - works without internet, syncs when back online
- 💾 **Local-only mode** - try either app with no account at all; data stays on your device and can be upgraded to a synced, encrypted account anytime without losing anything (optional local passcode)
- 🔄 **Cross-device sync** - access from any device; your notes, tasks, and app settings sync automatically
- 🛡️ **Two-factor authentication** - TOTP (2FA) with one-time recovery codes
- 🔒 **App Lock** - optionally ask for the account password when the app opens, after a reload, and after a chosen idle time; the encryption key is then kept in memory only and never stored in the browser
- 👤 **One account, no email** - just a username and password, shared across both apps (SSO)
- 🌍 **Installable** - add to home screen as a native-like app
- 🌙 **Dark mode** - full dark theme support
- 🌐 **Multilingual** - English 🇬🇧, French 🇫🇷, German 🇩🇪, Polish 🇵🇱, Spanish 🇪🇸, and Arabic with a full right-to-left layout; text in right-to-left languages follows its own direction whatever the interface language
- 📅 **Date & time your way** - date format, 12- or 24-hour clock, first day of the week, and in re/notes an optional Hijri date

## Security & privacy

Reborn Apps uses a **Zero Knowledge E2E architecture**:

| What | Where | Who can read it |
|---|---|---|
| Tasks, notes, subtasks, metadata | Server (encrypted) | **Only you** |
| Username | Server (plaintext) | Server operator |
| Password | Server (Argon2id hash) | **Nobody** |
| Encryption keys | Your device only | **Only you** |
| Email, phone, real name | **Not collected** | - |

**How it works:**

1. You set a password → a master encryption key is derived on your device (PBKDF2 600K iterations)
2. All data is encrypted with AES-256-GCM before leaving the browser
3. The server stores only ciphertext - it cannot decrypt anything
4. Even sensitive metadata (due dates, completion status, starred flags) is bundled into an encrypted blob
5. If the server is compromised, attackers get only encrypted noise

> ⚠️ **If you forget your password, your data is irrecoverable.** Recovery codes cannot help with password recovery - they only bypass 2FA if you lose access to your authenticator app. This is by design - the server cannot help you because it cannot read your data.

For a deep dive, see the [Zero Knowledge Architecture](docs/architecture/zero-knowledge-architecture.md) document and the [Security Overview](docs/security/security-overview.md).

## Try it

A free public instance is available at **[reapps.eu](https://reapps.eu)**, maintained by [Reborn Foundation](https://reborn.org.pl):

| App | URL |
|---|---|
| re/notes | [reapps.eu/notes](https://reapps.eu/notes) |
| re/notes apps | [Google Play](https://play.google.com/store/apps/details?id=eu.reapps.notes) (Android) · [App Store](https://apps.apple.com/app/id6781237599) (iPhone, iPad) · [Mac App Store](https://apps.apple.com/app/id6781237599?platform=mac) (Mac) · [APK](https://github.com/fundacja-reborn/reapps/releases/tag/notes-android-1.3.5) (Android, without Google Play) |
| re/task | [reapps.eu/task](https://reapps.eu/task) |
| re/task apps | [Google Play](https://play.google.com/store/apps/details?id=eu.reapps.task) (Android) · [App Store](https://apps.apple.com/app/id6840377160) (iPhone, iPad) · [Mac App Store](https://apps.apple.com/app/id6840377160?platform=mac) (Mac) · [APK](https://github.com/fundacja-reborn/reapps/releases/tag/task-android-1.1.4) (Android, without Google Play) |

No email required. Create an account with just a username and password. The same account works in the browser and in the apps.

**Live status:** [stats.uptimerobot.com/JDB9dZbrRv](https://stats.uptimerobot.com/JDB9dZbrRv)

**What's new & what's next:** see the [changelog and roadmap](https://reapps.eu/changelog/) - shipped releases plus a Coming soon preview of what we're building.

## Self-hosting

You own your data - you can also run your own instance.

There are two flows depending on what you want to do:

| Flow | Source on host? | Image | Speed | Use case |
|---|---|---|---|---|
| [Development](#development-flow) | Required (cloned repo) | `node:alpine` + bind mount + `pnpm install` at boot | Slow first start, HMR after | Hacking on the code |
| [Production](#production-flow) | Not required at runtime | Pre-built from multi-stage `Dockerfile` | <15 s boot, no install | Running your own instance |

> **Why this matters:** the default `docker-compose.yml` is the **development** flow. If you paste it into a stack editor (Portainer, Coolify, …) without a cloned repo on the host, `pnpm install` fails with `ERR_PNPM_NO_PKG_MANIFEST` because the bind mount points at an empty directory. For self-hosting, use the production flow below.

### Requirements

- [Docker](https://docs.docker.com/get-docker/) v25+ with Docker Compose
- A `.env` file (copy from `.env.example`, generate strong secrets - see below)

### Development flow

```bash
# Clone the repository
git clone https://github.com/fundacja-reborn/reapps.git
cd reapps

# Copy environment config
cp .env.example .env

# Start both apps with SSO support (recommended)
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile with-notes up
```

After startup:

| App | URL |
|---|---|
| re/task | http://localhost/task |
| re/notes | http://localhost/notes |

Both apps share a single PostgreSQL database and a single user account (SSO via shared origin).

> First startup takes a few minutes (downloading images + `pnpm install`). Subsequent starts are fast thanks to Docker volume caching.

#### Other dev configurations

```bash
# Only re/task (port 4200)
docker compose up

# Both apps on separate ports (no SSO)
docker compose --profile with-notes up
```

### Production flow

The production flow builds a multi-stage `Dockerfile` and runs the pre-compiled SvelteKit server - no `pnpm install` at boot, no bind mount, no source on the host required at runtime.

```bash
git clone https://github.com/fundacja-reborn/reapps.git
cd reapps

# Copy and edit the environment + production override.
cp .env.example .env
cp docker-compose.prod.yml.example docker-compose.prod.yml
```

Edit `.env` and set at least:

```bash
PUBLIC_SITE_URL=https://your-domain.example.com   # or http://your-server-ip
DB_USER=postgres
DB_PASSWORD=<strong-random-password>
DB_NAME=reborn
DB_APP_USER=reapps_app
DB_APP_PASSWORD=<another-strong-random-password>
JWT_SECRET=<32+ random bytes, base64>
REFRESH_TOKEN_SECRET=<32+ random bytes, base64>
SESSION_SECRET=<32+ random bytes, base64>
RECOVERY_KEY_SECRET=<32+ random bytes, base64>
```

Generate a secret with `openssl rand -base64 48`.

#### Database roles

The apps and the migrations use two database roles:

- `DB_USER` owns the schema. It runs the migrations when the `reborn-task` container starts, and it is the role for backups (`pg_dump`) and `psql`.
- `DB_APP_USER` is what both apps connect as. It is not a superuser and owns nothing, so PostgreSQL Row Level Security applies to it: the database itself refuses rows of another account, on top of the checks in the application code. The container creates this role at start (after the migrations) and sets its password from `DB_APP_PASSWORD`; changing the password means changing `.env` and restarting. The role gets access only to tables that have a row security policy; the policies come with the migrations.

Use a password that needs no URL-encoding (letters, digits, `-`, `_`), or encode it. Leaving `DB_APP_USER` and `DB_APP_PASSWORD` out keeps the previous behaviour: the apps connect as the owner, everything works, Row Level Security does not apply to them, and the server log says so once at start. An existing installation can add the two variables at any time; the role is created on the next start.

**Upgrading an installation set up before v0.67.0.** `docker-compose.prod.yml` is your own copy and `git pull` does not change it, so it still builds one database URL from `DB_USER`. That keeps working: the apps connect as the owner, as before. To turn Row Level Security on, first copy the two `DATABASE_URL` lines and the `DATABASE_MIGRATION_URL` line from `docker-compose.prod.yml.example` into your file, then add `DB_APP_USER` and `DB_APP_PASSWORD` to `.env` and start the stack again. Version 0.67.0 itself does not start with the older file (the `reborn-task` container stops with `P1000: Authentication failed`): move to 0.67.1 or later, or update the file first.

Restoring a backup on a server that does not have the `DB_APP_USER` role yet: the `GRANT` lines of the dump report an error, everything else is restored, and the next start of the `reborn-task` container creates the role and its grants again.

Row Level Security guards against a bug in a query, not against someone who controls the server or the database. What it covers and what it does not: [Security Overview](docs/security/security-overview.md), section 4.

Build and start:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml \
  --profile with-notes up -d --build --wait
```

The apps listen on `127.0.0.1:4200` (task) and `127.0.0.1:4201` (notes) on the Docker host, loopback only: a port Docker publishes on all interfaces stays reachable even when a host firewall such as ufw blocks it. For SSO (shared origin → shared localStorage) put a TLS-terminating reverse proxy in front (nginx, Caddy, Traefik, Cloudflare Tunnel, …) that maps:

- `<PUBLIC_SITE_URL>/task/`  → `http://127.0.0.1:4200/task/`
- `<PUBLIC_SITE_URL>/notes/` → `http://127.0.0.1:4201/notes/`

`nginx/dev.conf` is a reference proxy config - adapt it (add `listen 443 ssl;`, certificate paths, HSTS) for your environment.

> **Portainer / Coolify / stack editors:** paste the contents of `docker-compose.yml` **and** `docker-compose.prod.yml.example` (combined or as a compose project that fetches both from git). The build context needs the repo source - point the stack at this Git URL, not at a raw paste.

#### Smoke-testing the production image locally

If you want to verify the production build works **before** pointing your real domain at it:

```bash
cp docker-compose.localprod.yml.example docker-compose.localprod.yml

docker compose -f docker-compose.yml -f docker-compose.localprod.yml \
  -f docker-compose.proxy.yml --profile with-notes -p reborn-localprod \
  up -d --build --wait
# → http://localhost/task and http://localhost/notes
```

This uses `http://localhost` as the origin and the dev DB credentials, so it composes cleanly without further configuration.

### Without Docker

```bash
# Prerequisites: Node.js 20+, PNPM 10+, PostgreSQL

pnpm install
pnpm db:generate
pnpm db:migrate

# Start re/task
pnpm nx dev reborn-task

# Start re/notes (separate terminal)
pnpm nx dev reborn-notes
```

### Stopping & cleanup

```bash
# Stop containers (dev)
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile with-notes down

# Stop containers (production)
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile with-notes down

# Full reset (removes database and cached node_modules)
docker compose -f docker-compose.yml -f docker-compose.proxy.yml --profile with-notes down -v
```

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | SvelteKit 2, Svelte 5 (runes), TypeScript |
| Styling | TailwindCSS 4 |
| Offline storage | IndexedDB (Dexie.js) |
| Encryption | AES-256-GCM, PBKDF2, Argon2id (Web Crypto API + hash-wasm) |
| Backend | SvelteKit API routes |
| Database | PostgreSQL 17, Prisma 6 |
| Auth | JWT + refresh tokens, TOTP 2FA, recovery codes |
| Monorepo | pnpm workspaces, Nx 21 |
| Notes editor | CodeMirror 6 (Markdown) |

## Project structure

```
apps/
├── reborn-task/         # Task management app (SvelteKit)
└── reborn-notes/        # Notes app (SvelteKit)
packages/
├── @reborn/auth         # Authentication (JWT, 2FA, recovery codes)
├── @reborn/crypto       # E2E encryption & key management
├── @reborn/database     # Prisma schema & client
├── @reborn/storage      # Encrypted IndexedDB stores
├── @reborn/types        # Shared TypeScript types
├── @reborn/ui           # UI components (shadcn-svelte)
├── @reborn/i18n         # Internationalization (EN/PL/DE/FR/ES/AR)
├── @reborn/utils        # Shared utilities
└── @reborn/api-client   # HTTP client for API
docs/
├── architecture/        # Zero Knowledge architecture docs
└── security/            # Security audits
```

## Contributing

We welcome community involvement! Due to the security-sensitive nature of this project (E2E encryption, Zero Knowledge architecture), we maintain all code changes internally.

**How you can help:**

- **Report bugs** - [open an Issue](https://github.com/fundacja-reborn/reapps/issues) with clear reproduction steps
- **Suggest features & discuss ideas** - join [GitHub Discussions](https://github.com/fundacja-reborn/reapps/discussions)
- **Report security vulnerabilities** - see our [Security Policy](SECURITY.md) (please report privately)
- **Improve translations** - suggest corrections or new languages via Issues

> **Note:** We do not accept external pull requests. Every code change undergoes internal security review to protect the integrity of the encryption layer. If you've found a bug and know the fix, please describe it in an Issue - we'll gladly credit you. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full policy and the reasoning behind it.

## Acknowledgments

Reborn Apps is shaped by feedback from people who try it, share ideas, and tell us what's missing. Special thanks to:

- **[Travis Solin (@computrav)](https://github.com/computrav)** - for early feedback on the public release and detailed thinking on power-user search semantics that directly informed the operator-based search syntax.
- **[Mohamed Zeroug (@mohamedzerougdz)](https://github.com/mohamedzerougdz)** - for reviewing the Arabic translation, from the glossary and writing conventions to the texts of the apps.

If you've contributed something that shaped this project - an idea, a substantive bug report, a translation - and you're not listed here, please [open an Issue](https://github.com/fundacja-reborn/reapps/issues). Smaller individual reports are credited per-release in commit messages and release notes.

## License

[AGPL-3.0](LICENSE) - Copyright © 2025-2026 Fundacja Reborn (Poland)

You are free to use, modify, and self-host. If you modify the server-side code and offer it as a service, you must open-source your changes under the same license.

Bundled third-party components and our dual-license elections are documented in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), the Rust crates of the desktop apps in [THIRD-PARTY-NOTICES-RUST.md](THIRD-PARTY-NOTICES-RUST.md). App-store builds additionally carry an [app store distribution exception](LICENSE-EXCEPTIONS.md) (an AGPL-3.0 §7 additional permission), so that forks can also be published through the stores.

## Further reading

- [Zero Knowledge Architecture](docs/architecture/zero-knowledge-architecture.md) - how encryption works under the hood
- [Security Overview](docs/security/security-overview.md) - security posture, cryptographic primitives, and known limitations
- [Push Notifications - Zero Knowledge Design](docs/security/push-notifications.md) - threat model and opt-in trade-off for server-assisted reminders
- [Read-only Snapshot Sharing - Zero Knowledge Design](docs/security/read-only-snapshot-sharing.md) - how public share links keep the server blind
- [Security Policy](SECURITY.md) - how to report vulnerabilities

## Support

Reborn Apps is built by a non-profit foundation - no investors, no ads, no tracking. If you find our apps useful and want to support their continued development, every donation helps us build software free from commercial pressure.

→ [**Donate via Wise**](https://wise.com/pay/business/fundacjareborn?description=Donation+-+statutory+purposes)

→ [**More ways to support**](https://reapps.eu/#support)

---

Built with privacy in mind by [Reborn Foundation](https://reborn.org.pl) (Poland).

<sub>Google Play and the Google Play logo are trademarks of Google LLC. Apple, the Apple logo, iPhone, iPad and Mac are trademarks of Apple Inc., registered in the U.S. and other countries and regions. App Store and Mac App Store are service marks of Apple Inc.</sub>
