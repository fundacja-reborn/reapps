# Third-Party Notices

Reborn Apps is © 2025-2026 Fundacja Reborn and licensed under
[AGPL-3.0-only](LICENSE). The applications - including the binary packages
distributed through app stores - bundle open-source components from the npm
ecosystem; the desktop apps also contain Rust crates from crates.io. This
file records how those components are licensed and the license elections we
make for dual-licensed packages. The Rust crates have their own, generated
file: [THIRD-PARTY-NOTICES-RUST.md](THIRD-PARTY-NOTICES-RUST.md).

## Dual-license elections

Where a bundled package is offered under a choice of licenses, Fundacja
Reborn elects the following license for redistribution:

| Package | Offered as | Elected |
|---|---|---|
| `jszip` | `MIT OR GPL-3.0-or-later` | **MIT** |
| `dompurify` | `MPL-2.0 OR Apache-2.0` | **Apache-2.0** |

## npm dependencies

The full npm dependency tree (audited 2026-06-08, re-checked 2026-06-11;
~1.1k unique packages) is overwhelmingly permissive: roughly 92% MIT/ISC/
Apache-2.0/BSD, with the remainder being other permissive licenses
(BlueOak, Unlicense, CC0, Zlib and similar).

No copyleft-only npm package is bundled into the client application
packages (web, mobile and desktop): the bundled packages that offer a
copyleft license also offer a permissive one, elected above. The only
copyleft-licensed npm dependencies in the tree sit outside the shipped
bundle:

- `web-push` (MPL-2.0) - server-only (`$lib/server`), never shipped to
  clients;
- `lightningcss` (MPL-2.0) - build-time tool (Tailwind toolchain), not
  distributed;
- `sharp`/libvips (Apache-2.0/LGPL-3.0) - development tool (asset
  generation), not distributed.

## Rust crates (desktop apps)

The desktop apps (re/notes and re/task for macOS) are Tauri shells, and
their binary contains Rust crates from crates.io besides our own code.
[THIRD-PARTY-NOTICES-RUST.md](THIRD-PARTY-NOTICES-RUST.md) lists every one
of them with its license, the license we elect where it offers a choice
(MIT in most cases), its copyright notices and the full license texts. The
file is generated from `Cargo.lock` by `scripts/gen-rust-notices.mjs`, and
every App Store build checks first that it is up to date.

Nearly all of these crates are under permissive licenses (MIT, Apache-2.0,
BSD-3-Clause, Unicode-3.0 and similar). One is under a file-level copyleft
license: `option-ext` (MPL-2.0), which Tauri uses through the `dirs` crate.
The MPL-2.0 covers the crate's own files, not the program built with them,
and it is compatible with the AGPL-3.0: the crate carries no "Incompatible
With Secondary Licenses" notice (MPL-2.0 section 3.3). We ship it
unmodified, and, as section 3.2 asks for the executable form, its source
code is available at https://crates.io/crates/option-ext.

The Rust standard library (`std`, `core`, `alloc`), compiled into every
Rust program, is licensed MIT OR Apache-2.0 (we elect MIT), with copyrights
retained by its contributors. The Rust project publishes its complete
copyright notices, including the code from other projects it contains, with
every toolchain (`share/doc/rust/COPYRIGHT-library.html`) and summarizes
them in its [COPYRIGHT](https://github.com/rust-lang/rust/blob/master/COPYRIGHT)
file.

## Bundled fonts

re/notes ships the following fonts as self-hosted files (no requests to a
font CDN). All are licensed under the SIL Open Font License 1.1, which
permits bundling with software under another license; the fonts themselves
remain under the OFL. The full license text is distributed next to each
font, as `OFL.txt` in its directory under `apps/reborn-notes/static/fonts/`.

| Font | Copyright | Used for |
|---|---|---|
| Roboto | 2011 The Roboto Project Authors | interface and default note font |
| Source Serif 4 | 2014 The Source Serif 4 Project Authors | optional note font (Latin script) |
| Amiri | 2010-2022 The Amiri Project Authors | optional note font (Arabic script) |
| Noto Naskh Arabic | 2022 The Noto Project Authors | optional note font (Arabic script) |
| Tajawal | 2018 Boutros International | optional note font (Arabic script) |

The files are the script subsets published by Google Fonts (Latin, Latin
Extended, Arabic), which the OFL treats as Modified Versions. None of these
fonts declares a Reserved Font Name, so the subsets keep the original names.

## Attribution and license texts

Exact bundled versions are pinned in `pnpm-lock.yaml`; each package carries
its copyright notice and license text in its published npm artifact
(`node_modules/<name>/LICENSE*`), which is the authoritative attribution
source for a given release. The license audit behind the npm overview above
reads the declared license of every installed package offline, groups the
packages by it and flags anything non-permissive.

For the Rust crates of the desktop apps, exact versions are pinned in
`Cargo.lock`, and the copyright notices and license texts are collected in
[THIRD-PARTY-NOTICES-RUST.md](THIRD-PARTY-NOTICES-RUST.md).
