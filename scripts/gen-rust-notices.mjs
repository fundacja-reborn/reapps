#!/usr/bin/env node
/**
 * Third-party notices for the Rust crates compiled into the desktop apps
 * (re/notes and re/task for macOS, Tauri 2 shells): writes
 * THIRD-PARTY-NOTICES-RUST.md in the repository root.
 *
 *   node scripts/gen-rust-notices.mjs           write the file
 *   node scripts/gen-rust-notices.mjs --check   compare only; exit 1 when the
 *                                               file is out of date
 *
 * Which crates: `cargo tree -e normal,no-proc-macro` of each app shell for both
 * architectures of the universal macOS binary. Build dependencies, build
 * scripts and procedural macros run on the build machine and are not part of
 * the shipped binary; dev dependencies only build tests. Crates of other
 * platforms (keyring on Windows) join the list when a build for that platform
 * ships: add its target to TARGETS.
 *
 * Per crate: the license expression from its Cargo.toml (SPDX), the license we
 * elect where it offers a choice, the copyright lines of its license files and
 * the texts themselves, each distinct text printed once with the crates that
 * ship it. The file names no versions (Cargo.lock pins them), so a version bump
 * changes it only when a crate joins or leaves the binary or its license files
 * change.
 *
 * Fails instead of writing a wrong file when:
 *  - a crate does not come from crates.io (a git or path dependency);
 *  - a crate's license expression leaves no license from PERMISSIVE or
 *    REVIEWED_COPYLEFT: a new license in the binary needs a person to look at
 *    it first;
 *  - an elected license has no text, neither in the crate nor in
 *    STANDARD_TEXTS.
 *
 * Needs cargo and the crate sources in the local cargo registry: any build of a
 * desktop app puts them there, otherwise `cargo fetch --locked`. Runs cargo
 * with --offline --locked, so it never touches the network or Cargo.lock.
 * build-desktop-mas.mjs runs --check before every App Store build.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_NAME = 'THIRD-PARTY-NOTICES-RUST.md';
const OUT = join(ROOT, OUT_NAME);

/** The Cargo packages of the app shells: each is one shipped binary. */
const APPS = ['reborn-notes-desktop', 'reborn-task-desktop'];
/** The architectures of the universal macOS binary (cargo tauri build --target universal-apple-darwin). */
const TARGETS = ['aarch64-apple-darwin', 'x86_64-apple-darwin'];
const CRATES_IO = 'registry+https://github.com/rust-lang/crates.io-index';

/**
 * Permissive licenses accepted in the binary, in order of preference: where a
 * crate offers a choice, we elect the first of them that the crate ships a text
 * for (any of them if it ships none).
 */
const PERMISSIVE = [
  'MIT',
  'Apache-2.0',
  'BSD-3-Clause',
  'BSD-2-Clause',
  'ISC',
  'Zlib',
  'Unicode-3.0',
  'BSL-1.0',
  '0BSD',
  'MIT-0',
  'CC0-1.0',
  'Unlicense',
  'Apache-2.0 WITH LLVM-exception'
];

/**
 * Crates accepted under a copyleft license after a review, with the license.
 * option-ext (MPL-2.0, through dirs -> tauri): MPL-2.0 is file-level copyleft
 * and, without the "Incompatible With Secondary Licenses" notice (the crate
 * has none), compatible with the AGPL; we ship it unmodified and point to its
 * source (audit 015 N12, 2026-12-09).
 */
const REVIEWED_COPYLEFT = { 'option-ext': 'MPL-2.0' };

/**
 * Texts for crates that publish no license file. The standard SPDX texts
 * without the copyright line, which the notices give per crate instead.
 */
const STANDARD_TEXTS = {
  MIT: `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  'BSD-3-Clause': `Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`
};

/** Code point order: the output must not depend on the locale of the machine. */
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const fail = (msg) => {
  console.error(`gen-rust-notices: ${msg}`);
  process.exit(1);
};

// ------------------------------------------------------------------- cargo

const cargoEnv = () => {
  const env = { ...process.env, CARGO_TERM_COLOR: 'never' };
  const rustupBin = join(homedir(), '.cargo', 'bin');
  if (existsSync(rustupBin)) env.PATH = `${rustupBin}${delimiter}${env.PATH ?? ''}`;
  return env;
};

const cargo = (args) => {
  const result = spawnSync('cargo', [...args, '--offline', '--locked'], {
    cwd: ROOT,
    env: cargoEnv(),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  });
  if (result.error)
    fail(`cargo could not be started (${result.error.message}); install Rust (rustup)`);
  if (result.status !== 0) {
    const hint = /--offline/.test(result.stderr)
      ? '\nThe crate sources are not in the local registry: run `cargo fetch --locked` first.'
      : '';
    fail(`cargo ${args.join(' ')} failed:\n${result.stderr.trim()}${hint}`);
  }
  return result.stdout;
};

/** Every package of the workspace graph for the targets, by `name@version`. */
const loadPackages = () => {
  const byKey = new Map();
  const members = new Set();
  for (const target of TARGETS) {
    const meta = JSON.parse(
      cargo(['metadata', '--format-version', '1', '--filter-platform', target])
    );
    for (const id of meta.workspace_members) members.add(id);
    for (const pkg of meta.packages) {
      const key = `${pkg.name}@${pkg.version}`;
      const seen = byKey.get(key);
      if (seen && seen.id !== pkg.id) fail(`two packages named ${key} (${seen.id}, ${pkg.id})`);
      byKey.set(key, pkg);
    }
  }
  return { byKey, members };
};

/** `name@version` of every crate compiled into an app binary on any target. */
const linkedCrates = () => {
  const keys = new Set();
  for (const app of APPS) {
    for (const target of TARGETS) {
      const out = cargo([
        'tree',
        '-p',
        app,
        '-e',
        'normal,no-proc-macro',
        '--target',
        target,
        '--prefix',
        'none',
        '--no-dedupe',
        '--format',
        '{p}'
      ]);
      for (const line of out.split('\n')) {
        if (!line.trim()) continue;
        const match = /^(\S+) v(\S+)/.exec(line.trim());
        if (!match) fail(`unexpected cargo tree line: ${line}`);
        keys.add(`${match[1]}@${match[2]}`);
      }
    }
  }
  return keys;
};

// --------------------------------------------------------------- licenses

/**
 * The licenses to elect from an SPDX expression, as a sorted list: AND keeps
 * both sides, OR picks the better side (see `rank`). The legacy separator "/"
 * reads as OR.
 */
const electLicense = (expression, rank) => {
  const tokens = expression.replace(/\//g, ' OR ').replace(/[()]/g, ' $& ').trim().split(/\s+/);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const parseOr = () => {
    const options = [parseAnd()];
    while (peek() === 'OR') {
      next();
      options.push(parseAnd());
    }
    return options.reduce((best, option) => (rank(option) < rank(best) ? option : best));
  };
  const parseAnd = () => {
    let ids = parseAtom();
    while (peek() === 'AND') {
      next();
      ids = [...new Set([...ids, ...parseAtom()])].sort();
    }
    return ids;
  };
  const parseAtom = () => {
    const token = next();
    if (token === '(') {
      const ids = parseOr();
      if (next() !== ')') throw new Error(`unbalanced parentheses in "${expression}"`);
      return ids;
    }
    if (!token || ['AND', 'OR', 'WITH', ')'].includes(token)) {
      throw new Error(`cannot read the license expression "${expression}"`);
    }
    if (peek() === 'WITH') {
      next();
      return [`${token} WITH ${next()}`];
    }
    return [token];
  };
  const ids = parseOr();
  if (pos !== tokens.length) throw new Error(`cannot read the license expression "${expression}"`);
  return ids;
};

/** The licenses a license file holds, recognized by phrases of their texts. */
const detectLicenses = (text) => {
  const t = text.replace(/\s+/g, ' ');
  const ids = [];
  if (/Apache License,? Version 2\.0, January 2004/i.test(t)) {
    ids.push(
      /LLVM Exceptions to the Apache 2\.0 License/i.test(t)
        ? 'Apache-2.0 WITH LLVM-exception'
        : 'Apache-2.0'
    );
  }
  const boost = /Boost Software License/i.test(t);
  const unicode = /UNICODE LICENSE V3/i.test(t);
  if (boost) ids.push('BSL-1.0');
  if (unicode) ids.push('Unicode-3.0');
  // The Boost and Unicode licenses open with the same words as MIT.
  if (!boost && !unicode && /Permission is hereby granted, free of charge/i.test(t)) {
    ids.push(
      /above copyright notice and this permission notice shall be included/i.test(t)
        ? 'MIT'
        : 'MIT-0'
    );
  }
  if (/Redistribution and use in source and binary forms/i.test(t)) {
    ids.push(/Neither the name/i.test(t) ? 'BSD-3-Clause' : 'BSD-2-Clause');
  }
  if (/The origin of this software must not be misrepresented/i.test(t)) ids.push('Zlib');
  if (/free and unencumbered software released into the public domain/i.test(t))
    ids.push('Unlicense');
  if (/Mozilla Public License,? Version 2\.0/i.test(t)) ids.push('MPL-2.0');
  if (/CC0 1\.0 Universal/i.test(t)) ids.push('CC0-1.0');
  if (
    /Permission to use, copy, modify, and\/or distribute this software for any purpose/i.test(t)
  ) {
    ids.push(/above copyright notice and this permission notice appear/i.test(t) ? 'ISC' : '0BSD');
  }
  return ids;
};

const LICENSE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense)/i;
/** Code from elsewhere inside the crate, under its own license: always included. */
const THIRD_PARTY_FILE = /third[-_]?party/i;

/** Text as printed: LF line ends, no trailing spaces, no blank lines around it. */
const normalize = (text) =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');

/** The license files of a crate source, with the licenses each holds. */
const licenseFiles = (pkg) => {
  const dir = dirname(pkg.manifest_path);
  if (!existsSync(dir))
    fail(`no source for ${pkg.name} ${pkg.version} at ${dir}: run \`cargo fetch --locked\``);
  const names = new Set(readdirSync(dir).filter((name) => LICENSE_FILE.test(name)));
  if (pkg.license_file) names.add(pkg.license_file);
  return [...names]
    .filter((name) => !/\.spdx$/i.test(name)) // SPDX metadata, not a text
    .sort()
    .map((name) => {
      const text = normalize(readFileSync(join(dir, name), 'utf8'));
      return { name, text, ids: detectLicenses(text) };
    });
};

/**
 * Lines that state a copyright: "Copyright (c) 2016 Name", "Copyright Name",
 * "(c) 2016 Name", "© ...", "ICU 57.1 © 1995-2016 Name", "X is copyright Y".
 * Not license templates ("Copyright [yyyy] [name of copyright owner]") and not
 * legal prose that merely starts with the word ("COPYRIGHT HOLDERS BE LIABLE",
 * "(c) You must retain", "Copyright and related rights").
 */
const copyrightLines = (text) =>
  text
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter(
      (line) =>
        /^(Copyright|COPYRIGHT)\s+(\([cC]\)|©|\[?\d|[A-Z][a-z]|by\s|the\s)/.test(line) ||
        /^\([cC]\)\s*\d/.test(line) ||
        line.startsWith('©') ||
        /©\s*\d/.test(line) ||
        /\bis copyright\b/i.test(line)
    )
    .filter(
      (line) =>
        !/\[yyyy\]|<year>|\{yyyy\}|\[name of copyright owner\]|<copyright holders>|<owner>/i.test(
          line
        ) && !/^copyright (notice|law|license)\b/i.test(line)
    );

// ------------------------------------------------------------------ build

const buildEntries = () => {
  const { byKey, members } = loadPackages();
  const entries = new Map();

  for (const key of [...linkedCrates()].sort()) {
    const pkg = byKey.get(key);
    if (!pkg) fail(`cargo tree lists ${key}, cargo metadata does not`);
    if (members.has(pkg.id)) {
      if (pkg.license !== 'AGPL-3.0-only') fail(`workspace crate ${pkg.name} is not AGPL-3.0-only`);
      continue;
    }
    if (pkg.source !== CRATES_IO)
      fail(`${key} does not come from crates.io (${pkg.source ?? 'path'})`);
    if (!pkg.license) fail(`${key} declares no SPDX license expression (license-file only)`);

    const files = licenseFiles(pkg);
    const shipped = new Set(files.flatMap((file) => file.ids));
    const accepted = (id) => PERMISSIVE.includes(id) || REVIEWED_COPYLEFT[pkg.name] === id;
    // Lower is better: an option outside the accepted licenses never wins, one
    // whose texts the crate ships beats one it does not, then the preference
    // order of PERMISSIVE (the reviewed copyleft license last).
    const rank = (ids) =>
      (ids.every(accepted) ? 0 : 1e6) +
      (ids.every((id) => shipped.has(id)) ? 0 : 1e4) +
      Math.max(...ids.map((id) => (PERMISSIVE.includes(id) ? PERMISSIVE.indexOf(id) : 100)));
    let elected;
    try {
      elected = electLicense(pkg.license, rank);
    } catch (error) {
      fail(`${key}: ${error.message}`);
    }
    const refused = elected.filter((id) => !accepted(id));
    if (refused.length) {
      fail(
        `${key} is licensed ${pkg.license}: ${refused.join(', ')} is not accepted yet.\n` +
          'Review the license first, then add it to PERMISSIVE or the crate to REVIEWED_COPYLEFT.'
      );
    }

    // The texts we print: the files of the elected licenses, the third-party
    // files, and the notices no license was recognized in (COPYRIGHT, COPYING).
    const texts = files.filter(
      (file) =>
        THIRD_PARTY_FILE.test(file.name) ||
        file.ids.length === 0 ||
        file.ids.some((id) => elected.includes(id))
    );
    const standard = [];
    for (const id of elected) {
      if (texts.some((file) => file.ids.includes(id))) continue;
      if (!STANDARD_TEXTS[id]) {
        fail(`${key} ships no ${id} text and STANDARD_TEXTS has none; add the standard text`);
      }
      standard.push(id);
    }

    // One entry per crate name; versions merge (their texts usually match).
    const entryKey = `${pkg.name}\u0000${pkg.license}`;
    const entry = entries.get(entryKey) ?? {
      name: pkg.name,
      offered: pkg.license,
      elected: new Set(),
      standard: new Set(),
      copyright: new Set(),
      authors: new Set(),
      texts: new Map()
    };
    elected.forEach((id) => entry.elected.add(id));
    standard.forEach((id) => entry.standard.add(id));
    // Cargo writes authors as "Name <email>": keep the name. Not a sanitizer:
    // every cell goes through `cell`, which escapes HTML.
    for (const author of pkg.authors ?? []) {
      const lt = author.indexOf('<');
      entry.authors.add((lt === -1 ? author : author.slice(0, lt)).trim());
    }
    for (const file of texts) {
      copyrightLines(file.text).forEach((line) => entry.copyright.add(line));
      entry.texts.set(file.text, file);
    }
    for (const id of standard) {
      entry.texts.set(STANDARD_TEXTS[id], {
        name: `standard ${id} text`,
        text: STANDARD_TEXTS[id],
        ids: [id]
      });
    }
    entries.set(entryKey, entry);
  }
  return [...entries.values()].sort(
    (a, b) => byText(a.name, b.name) || byText(a.offered, b.offered)
  );
};

// ----------------------------------------------------------------- render

/**
 * Text for a table cell: no HTML (`<name@host>` in a copyright line) and no
 * column breaks. Backslashes first, so that a `\` in the text cannot turn the
 * escaped `\|` back into a column break.
 */
const cell = (text) =>
  text
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|');
const code = (text) => `\`${text}\``;
const crateLink = (name) => `[${code(name)}](https://crates.io/crates/${name})`;
const fenceFor = (text) =>
  '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));

const copyrightCell = (entry) => {
  if (entry.copyright.size) return [...entry.copyright].map(cell).join('<br>');
  const authors = [...entry.authors].filter(Boolean);
  return authors.length
    ? `The ${code(entry.name)} authors: ${authors.map(cell).join(', ')}`
    : `The ${code(entry.name)} authors`;
};

const render = (entries) => {
  const thirdParty = entries.length;
  const licenseCounts = new Map();
  for (const entry of entries) {
    for (const id of entry.elected) licenseCounts.set(id, (licenseCounts.get(id) ?? 0) + 1);
  }

  // Distinct texts, each with the crates that ship it.
  const groups = new Map();
  for (const entry of entries) {
    for (const file of entry.texts.values()) {
      const group = groups.get(file.text) ?? {
        text: file.text,
        ids: file.ids,
        thirdParty: false,
        crates: new Set()
      };
      group.crates.add(entry.name);
      if (THIRD_PARTY_FILE.test(file.name)) group.thirdParty = true;
      groups.set(file.text, group);
    }
  }
  const title = (group) =>
    group.thirdParty
      ? 'Code from other projects inside the crate'
      : group.ids.length
        ? group.ids.join(' + ')
        : 'Copyright and license statement';
  const order = (group) => {
    if (group.thirdParty) return 1000;
    if (!group.ids.length) return 999;
    const id = group.ids[0];
    return PERMISSIVE.includes(id) ? PERMISSIVE.indexOf(id) : 500;
  };
  const sortedGroups = [...groups.values()].sort(
    (a, b) =>
      order(a) - order(b) ||
      byText([...a.crates].sort()[0], [...b.crates].sort()[0]) ||
      byText(a.text, b.text)
  );

  const lines = [
    '# Third-Party Notices: Rust crates',
    '',
    `<!-- Generated by scripts/gen-rust-notices.mjs from Cargo.lock. Do not edit by hand: run \`node scripts/gen-rust-notices.mjs\`. -->`,
    '',
    'The desktop apps of Reborn Apps (re/notes and re/task for macOS) are built with',
    `Tauri. Their binary contains the code of the ${thirdParty} Rust crates listed below, compiled`,
    'for Apple silicon and Intel. Build scripts, procedural macros and other',
    'build-time tools run only on the build machine and are not listed. General',
    'notes and the npm components of all apps: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).',
    '',
    'Exact versions are pinned in `Cargo.lock`. The source code of every crate is',
    'published on crates.io (linked below) and used without modification.',
    '',
    'Where a crate offers a choice of licenses, Fundacja Reborn elects the license in',
    'the "Elected" column. Copyright lines come from the license files of each crate;',
    'where a crate states none, its authors as listed in its `Cargo.toml`.',
    '',
    '## Licenses',
    '',
    '| License | Crates |',
    '|---|---|',
    ...[...licenseCounts.entries()]
      .sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))
      .map(([id, count]) => `| ${id} | ${count} |`),
    '',
    'A crate under two licenses at once (an `AND` expression) counts under both.',
    '',
    '## Crates',
    '',
    '| Crate | Offered as | Elected | Copyright |',
    '|---|---|---|---|',
    ...entries.map((entry) => {
      const elected = [...entry.elected]
        .map((id) => (entry.standard.has(id) ? `${id} *` : id))
        .join(' AND ');
      return `| ${crateLink(entry.name)} | ${cell(entry.offered)} | ${cell(elected)} | ${copyrightCell(entry)} |`;
    }),
    '',
    '\\* The crate publishes no text of this license; the standard text below applies.',
    '',
    '## License texts',
    '',
    'Each text appears once, as the crates publish it, followed by the crates that',
    'ship it. The texts marked "standard" apply to crates that publish none.',
    ''
  ];
  sortedGroups.forEach((group, index) => {
    const fence = fenceFor(group.text);
    const standard = Object.values(STANDARD_TEXTS).includes(group.text) ? ' (standard text)' : '';
    lines.push(
      `### ${index + 1}. ${title(group)}${standard}`,
      '',
      `Used by: ${[...group.crates].sort().map(code).join(', ')}.`,
      '',
      `${fence}text`,
      group.text,
      fence,
      ''
    );
  });
  return lines.join('\n');
};

// ------------------------------------------------------------------- main

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const unknown = args.filter((arg) => arg !== '--check');
if (unknown.length) fail(`unknown option ${unknown.join(' ')} (only --check)`);

const output = render(buildEntries());

if (checkOnly) {
  const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (current !== output) {
    fail(
      `${OUT_NAME} does not match Cargo.lock. Regenerate it and commit the result:\n  node scripts/gen-rust-notices.mjs`
    );
  }
  console.log(`${OUT_NAME} is up to date.`);
} else {
  writeFileSync(OUT, output);
  console.log(`Wrote ${OUT_NAME}.`);
}
