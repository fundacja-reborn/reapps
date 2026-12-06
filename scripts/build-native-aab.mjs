#!/usr/bin/env node
/**
 * One command from a checkout to an uploadable, verified Android App Bundle.
 *
 * Mirrors the manual runbook (guideline 62 §2 + "Weryfikacja artefaktu po
 * buildzie") and adds the two steps that are easiest to get wrong by hand:
 *
 *   1. the monotonic versionCode bump Play requires on every upload, and
 *   2. reading the finished AAB back instead of trusting the sources it was
 *      built from - the shipped `_app/env.js`, the manifest inside the bundle,
 *      the R8 output (mapping file, plugin classes the bridge loads by name,
 *      Play's DEX metrics) and the signing certificate, not the files on disk.
 *
 * versionCode policy (idempotent): bump only when the working tree value equals
 * the value committed in HEAD. A pending, uncommitted bump is reused as-is, so
 * re-running after a failed build does not skip numbers. Committing it is left
 * to a PR - `main` is protected and build.gradle is tracked.
 *
 * Never reads android/keystore.properties: signing is proven from the artifact
 * (keytool), so the secret file is only ever touched by gradle itself.
 *
 * --with-apk also builds the APK of the FOSS channel (GitHub Releases,
 * IzzyOnDroid, later F-Droid; guideline 62 §12) from the same tagged commit,
 * before the AAB, so the Android project is left with the Play variant:
 *
 *   build-native-foss -> cap sync -> assembleRelease -Preapps.unsignedApk=true
 *   -> apksigner sign (asks for the FOSS key password in the terminal)
 *
 * The unsigned APK is what IzzyOnDroid rebuilds from the tag; it copies our
 * signature onto its own build (apksigcopier) and compares. So the signed APK
 * is checked to be exactly the unsigned one plus a v2/v3 signing block, signed
 * by the pinned FOSS certificate. The keystore and its password stay with
 * apksigner; this script only passes the path.
 *
 * Usage: node scripts/build-native-aab.mjs [options]   (run from anywhere)
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** @capacitor/cli 8 refuses to run on anything older. */
const MIN_NODE_MAJOR = 22;

/** The upload certificate the AAB must carry (Play App Signing re-signs later). */
const EXPECTED_SIGNER_CN = 'CN=Fundacja Reborn';

/**
 * R8 output that AGP packs into the bundle. The mapping file is what Play uses
 * to deobfuscate crash and ANR reports (no separate upload for an AAB), and
 * r8.json carries the statistics behind Play's DEX code optimization metrics.
 */
const R8_MAPPING = 'BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map';
const R8_METADATA = 'BUNDLE-METADATA/com.android.tools/r8.json';

/** Play's floor for each DEX metric (obfuscation, optimization, shrinking). */
const PLAY_DEX_MIN_PERCENT = 25;

/**
 * FOSS channel per app (guideline 62 §3, §12). The certificate digests are
 * public; a signed APK must carry exactly this certificate, or every install
 * outside Play would refuse it as an update. Keys generated 2026-12-06.
 */
const FOSS_APPS = {
	'reborn-notes': {
		tagPrefix: 'notes-android-',
		packageName: 'eu.reapps.notes',
		label: 're/notes',
		noun: 'notes',
		keystore: join(homedir(), 'reborn-keys', 'reapps-notes-foss.jks'),
		keyAlias: 'notes-foss',
		certSha256: 'B8:5E:A7:36:4B:36:28:7D:AD:6D:B4:0B:A5:DD:EA:5C:73:15:FB:76:90:C9:3E:62:B1:A8:5A:F8:33:2A:88:D4'
	},
	'reborn-task': {
		tagPrefix: 'task-android-',
		packageName: 'eu.reapps.task',
		label: 're/task',
		noun: 'tasks',
		keystore: join(homedir(), 'reborn-keys', 'reapps-task-foss.jks'),
		keyAlias: 'task-foss',
		certSha256: '8A:01:8F:7E:D7:2A:6D:5C:76:29:DB:69:74:BC:9B:70:54:4E:CC:3B:D2:34:7D:FE:0A:60:37:AC:A9:A5:48:7A'
	}
};

/** The nx target that builds the web bundle of the FOSS channel. */
const FOSS_TARGET = 'build-native-foss';

/** Signing block ids (APK Signature Scheme v2/v3 and AGP's dependency report). */
const SIG_BLOCK_V2 = 0x7109871a;
const SIG_BLOCK_V3 = 0xf05368c0;
const SIG_BLOCK_DEPENDENCY_INFO = 0x504b4453;

/** IzzyOnDroid takes apps up to about 30 MB; warn well before that. */
const APK_WARN_BYTES = 25 * 1024 * 1024;

const HELP = `
Build a signed, verified Android App Bundle for a Capacitor shell in this repo.

  node scripts/build-native-aab.mjs [options]

Options
  --app=<name>          Nx project holding the native shell (default: reborn-notes)
  --target=<name>       Nx target for the web bundle (default: build-native-prod)
  --keep-version        Leave versionCode alone (the bump is already committed or pending)
  --version-code=<n>    Use an explicit versionCode instead of the automatic bump
  --ios                 Also run \`cap sync ios\` and print the Xcode archive step
  --skip-build          Verify the AAB that is already on disk, build nothing
  --allow-unsigned      Continue when android/keystore.properties is missing
  --with-apk            Also build and sign the FOSS APK (needs a clean tree, the tag
                        <notes|task>-android-<versionName> on HEAD; implies --keep-version)
  --apk-keystore=<path> FOSS keystore (default: ~/reborn-keys/reapps-<notes|task>-foss.jks)
  --dry-run             Print the resolved plan and change nothing
  -h, --help            This text

Examples
  node scripts/build-native-aab.mjs                    # bump, build, verify
  node scripts/build-native-aab.mjs --keep-version     # build the version already in git
  node scripts/build-native-aab.mjs --skip-build       # re-verify the last AAB
  node scripts/build-native-aab.mjs --with-apk         # release: APK + AAB from the tag
`;

// ---------------------------------------------------------------- arguments

const parseArgs = (argv) => {
	const opts = {
		app: 'reborn-notes',
		target: 'build-native-prod',
		keepVersion: false,
		versionCode: null,
		ios: false,
		skipBuild: false,
		allowUnsigned: false,
		withApk: false,
		apkKeystore: null,
		dryRun: false
	};
	for (const arg of argv) {
		const [flag, value] = arg.split('=');
		switch (flag) {
			case '-h':
			case '--help':
				console.log(HELP);
				process.exit(0);
				break;
			case '--app':
				opts.app = value;
				break;
			case '--target':
				opts.target = value;
				break;
			case '--keep-version':
				opts.keepVersion = true;
				break;
			case '--version-code':
				opts.versionCode = Number.parseInt(value, 10);
				break;
			case '--ios':
				opts.ios = true;
				break;
			case '--skip-build':
				opts.skipBuild = true;
				break;
			case '--allow-unsigned':
				opts.allowUnsigned = true;
				break;
			case '--with-apk':
				opts.withApk = true;
				break;
			case '--apk-keystore':
				opts.apkKeystore = value ? resolve(value.replace(/^~(?=\/)/, homedir())) : value;
				break;
			case '--dry-run':
				opts.dryRun = true;
				break;
			default:
				die(`unknown option: ${arg}\n${HELP}`);
		}
		if (['--app', '--target', '--version-code', '--apk-keystore'].includes(flag) && !value) {
			die(`${flag} needs a value, e.g. ${flag}=...`);
		}
	}
	if (opts.versionCode !== null && !Number.isInteger(opts.versionCode)) {
		die('--version-code needs an integer');
	}
	if (opts.withApk) {
		// D6: the version is committed and tagged before the release build, and
		// IzzyOnDroid rebuilds that tag - so a release never bumps on the fly.
		if (opts.versionCode !== null) die('--with-apk builds the committed version; drop --version-code');
		if (opts.target !== 'build-native-prod') die('--with-apk pairs the APK with the Play target build-native-prod');
		opts.keepVersion = true;
	}
	if (opts.apkKeystore && !opts.withApk) die('--apk-keystore only makes sense with --with-apk');
	return opts;
};

// ------------------------------------------------------------------ output

let checksPassed = 0;
const failures = [];
const warnings = [];

const step = (title) => console.log(`\n==> ${title}`);
const info = (msg) => console.log(`    ${msg}`);
const pass = (msg) => {
	checksPassed += 1;
	console.log(`    ok    ${msg}`);
};
const check = (condition, msg, detail) => {
	if (condition) {
		pass(msg);
		return true;
	}
	failures.push(msg);
	console.log(`    FAIL  ${msg}${detail ? `\n          ${detail}` : ''}`);
	return false;
};
const warn = (msg) => {
	warnings.push(msg);
	console.log(`    warn  ${msg}`);
};
const die = (msg) => {
	console.error(`\nbuild-native-aab: ${msg}`);
	process.exit(1);
};

// ------------------------------------------------------------- process glue

const run = (cmd, args, cwd, extraEnv = {}) => {
	info(`$ ${cmd} ${args.join(' ')}${cwd === REPO_ROOT ? '' : `   (in ${relative(REPO_ROOT, cwd)})`}`);
	// A release build must never inherit the emulator cleartext switch.
	const env = { ...process.env, ...extraEnv };
	delete env.CAP_DEV_CLEARTEXT;
	const result = spawnSync(cmd, args, { cwd, env, stdio: 'inherit' });
	if (result.error) die(`${cmd} could not be started: ${result.error.message}`);
	if (result.status !== 0) die(`${cmd} ${args.join(' ')} exited with ${result.status}`);
};

const capture = (cmd, args, cwd = REPO_ROOT) => {
	const result = spawnSync(cmd, args, { cwd, maxBuffer: 512 * 1024 * 1024 });
	return { status: result.status, stdout: result.stdout ?? Buffer.alloc(0) };
};

/** stdout + stderr as text (java and apksigner report on stderr). */
const captureText = (cmd, args, cwd = REPO_ROOT) => {
	const result = spawnSync(cmd, args, { cwd, maxBuffer: 64 * 1024 * 1024 });
	return { status: result.status, text: `${result.stdout?.toString('utf8') ?? ''}${result.stderr?.toString('utf8') ?? ''}` };
};

// ------------------------------------------------------- android sdk tools

/** sdk.dir the way Android Studio and gradle find it, newest build-tools first. */
const findBuildTools = (androidDir) => {
	const localProps = join(androidDir, 'local.properties');
	const fromProps = existsSync(localProps) ? readFileSync(localProps, 'utf8').match(/^sdk\.dir=(.+)$/m)?.[1]?.trim() : null;
	const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || fromProps || join(homedir(), 'Library', 'Android', 'sdk');
	const root = join(sdk, 'build-tools');
	if (!existsSync(root)) return null;
	const versionKey = (v) => v.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
	const newestFirst = readdirSync(root).sort((a, b) => {
		const [x, y] = [versionKey(a), versionKey(b)];
		for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
			if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
		}
		return 0;
	});
	const dir = newestFirst.map((v) => join(root, v)).find((d) => existsSync(join(d, 'apksigner')));
	return dir ? { dir, version: relative(root, dir) } : null;
};

// ------------------------------------------------------------- apk layout

/**
 * ZIP end of central directory: where the central directory starts and how
 * long it is. The APK signing block, when present, sits right before it.
 */
const readZipLayout = (apk) => {
	const lowest = Math.max(0, apk.length - 22 - 0xffff);
	for (let at = apk.length - 22; at >= lowest; at -= 1) {
		if (apk.readUInt32LE(at) === 0x06054b50) {
			return { eocdOffset: at, cdSize: apk.readUInt32LE(at + 12), cdOffset: apk.readUInt32LE(at + 16) };
		}
	}
	return null;
};

/**
 * The APK signing block (v2+): `size, (len, id, value)*, size, magic`. Returns
 * its start offset and the ids of its pairs, or null when there is no block.
 */
const readSigningBlock = (apk, layout) => {
	const { cdOffset } = layout;
	if (cdOffset < 32 || apk.subarray(cdOffset - 16, cdOffset).toString('latin1') !== 'APK Sig Block 42') return null;
	const size = Number(apk.readBigUInt64LE(cdOffset - 24));
	const start = cdOffset - size - 8;
	if (start < 0 || Number(apk.readBigUInt64LE(start)) !== size) return { start, ids: null };
	const ids = [];
	for (let at = start + 8; at < cdOffset - 24; ) {
		const len = Number(apk.readBigUInt64LE(at));
		if (len < 4) return { start, ids: null };
		ids.push(apk.readUInt32LE(at + 8));
		at += 8 + len;
	}
	return { start, ids };
};

/**
 * True when `signed` is `unsigned` with only a signing block inserted before
 * the central directory (and the EOCD's central directory offset moved). That
 * is the shape apksigcopier relies on: copy the block onto a rebuilt unsigned
 * APK and get our signed file back, byte for byte. apksigner zero-pads the
 * entries so the block starts on a 4096-byte boundary; that padding is part of
 * the shape (apksigcopier writes it the same way).
 */
const isUnsignedPlusBlock = (unsigned, signed) => {
	const u = readZipLayout(unsigned);
	const s = readZipLayout(signed);
	if (!u || !s) return false;
	const block = readSigningBlock(signed, s);
	if (!block || block.start < u.cdOffset || block.start - u.cdOffset >= 4096) return false;
	if (!signed.subarray(0, u.cdOffset).equals(unsigned.subarray(0, u.cdOffset))) return false;
	if (signed.subarray(u.cdOffset, block.start).some((byte) => byte !== 0)) return false;
	if (!signed.subarray(s.cdOffset, s.eocdOffset).equals(unsigned.subarray(u.cdOffset, u.eocdOffset))) return false;
	const uEocd = Buffer.from(unsigned.subarray(u.eocdOffset));
	const sEocd = Buffer.from(signed.subarray(s.eocdOffset));
	uEocd.writeUInt32LE(0, 16);
	sEocd.writeUInt32LE(0, 16);
	return uEocd.equals(sEocd);
};

const sha256Hex = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** "B8:5E:..." and "b85e..." compare equal. */
const sameDigest = (a, b) =>
	typeof a === 'string' && typeof b === 'string' && a.replaceAll(':', '').toLowerCase() === b.replaceAll(':', '').toLowerCase();

// ------------------------------------------------------------ versionCode io

const VERSION_CODE_RE = /^(\s*versionCode\s+)(\d+)\s*$/m;
const VERSION_NAME_RE = /^\s*versionName\s+"([^"]+)"\s*$/m;

const readVersionCode = (text, source) => {
	const match = text.match(VERSION_CODE_RE);
	if (!match) die(`could not find a versionCode line in ${source}`);
	return Number.parseInt(match[2], 10);
};

const readVersionName = (text) => text.match(VERSION_NAME_RE)?.[1] ?? '?';

/**
 * Idempotent against HEAD: bump once per pending PR, never twice for the same
 * unreleased number.
 */
const resolveVersionCode = (gradlePath, opts) => {
	const worktreeText = readFileSync(gradlePath, 'utf8');
	const worktree = readVersionCode(worktreeText, 'build.gradle');
	const gitPath = relative(REPO_ROOT, gradlePath);
	const head = capture('git', ['show', `HEAD:${gitPath}`]);
	const committed =
		head.status === 0 ? readVersionCode(head.stdout.toString('utf8'), `HEAD:${gitPath}`) : null;

	if (committed === null) warn('could not read build.gradle from HEAD - treating the tree as truth');
	info(`versionCode in tree: ${worktree}${committed === null ? '' : `, in HEAD: ${committed}`}`);

	if (opts.versionCode !== null) {
		// Floor is the highest code we know about, not just the committed one: a
		// pending bump in the tree may already have been uploaded, and Play only
		// ever accepts a higher code than it has seen.
		const floor = Math.max(committed ?? 0, worktree);
		if (opts.versionCode < floor) {
			die(
				`--version-code=${opts.versionCode} is below ${floor} (HEAD has ${committed ?? '?'}, the working tree has ${worktree}).\n` +
					'Play needs a monotonic code, so this would produce a bundle it refuses. Use --keep-version to\n' +
					'rebuild the current one, or edit build.gradle by hand if you really mean to go backwards.'
			);
		}
		return { from: worktree, to: opts.versionCode, reason: 'explicit --version-code' };
	}
	if (opts.keepVersion) {
		return { from: worktree, to: worktree, reason: '--keep-version' };
	}
	if (committed !== null && worktree < committed) {
		die(
			`the tree (${worktree}) is behind HEAD (${committed}) - the working copy of build.gradle looks stale`
		);
	}
	if (committed !== null && worktree > committed) {
		return {
			from: worktree,
			to: worktree,
			reason: `pending bump, uncommitted (HEAD has ${committed})`
		};
	}
	return { from: worktree, to: worktree + 1, reason: 'tree matches HEAD, so this build needs a new code' };
};

const writeVersionCode = (gradlePath, code) => {
	const text = readFileSync(gradlePath, 'utf8');
	writeFileSync(gradlePath, text.replace(VERSION_CODE_RE, `$1${code}`), 'utf8');
};

// -------------------------------------------------------- artifact readers

/**
 * Reads one attribute out of the protobuf-encoded manifest inside an AAB.
 * XmlAttribute keeps the source string in field 3 right after the name in
 * field 2, so `12 <len> name` is followed by `1a <len> value`. Returns null
 * when the layout does not match, so a check reports "unverified" instead of
 * silently passing.
 */
const manifestAttr = (manifest, name) => {
	const needle = Buffer.concat([Buffer.from([0x12, name.length]), Buffer.from(name, 'utf8')]);
	let at = 0;
	while ((at = manifest.indexOf(needle, at)) !== -1) {
		const after = at + needle.length;
		if (manifest[after] === 0x1a) {
			const len = manifest[after + 1];
			if (len > 0 && len < 0x80) return manifest.subarray(after + 2, after + 2 + len).toString('utf8');
		}
		at = after;
	}
	return null;
};

const entry = (aab, path) => {
	const out = capture('unzip', ['-p', aab, path]);
	return out.status === 0 && out.stdout.length > 0 ? out.stdout : null;
};

const jsEnvValue = (text, key) => text.match(new RegExp(`${key}\\s*:\\s*"([^"]*)"`))?.[1] ?? null;

/**
 * R8 reports the share of code the keep rules exempt from each step ("no
 * obfuscation", "no optimization", "no shrinking"); the Play metrics are read
 * as the complement (to be confirmed against App bundle explorer on the first
 * R8 upload). Returns null when the file does not have that shape, so the
 * caller warns instead of guessing.
 */
const readDexMetrics = (r8Json) => {
	let stats;
	try {
		stats = JSON.parse(r8Json.toString('utf8'))?.stats;
	} catch {
		return null;
	}
	const metrics = {
		obfuscation: stats?.noObfuscationPercentage,
		optimization: stats?.noOptimizationPercentage,
		shrinking: stats?.noShrinkingPercentage
	};
	if (!Object.values(metrics).every((v) => typeof v === 'number' && v >= 0 && v <= 100)) return null;
	return Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, 100 - v]));
};

/** DEX type descriptor of a Java class name: a.b.C -> La/b/C; */
const dexDescriptor = (className) => Buffer.from(`L${className.replaceAll('.', '/')};`, 'utf8');

const humanSize = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

// ------------------------------------------------------------------- main

const opts = parseArgs(process.argv.slice(2));

const appDir = join(REPO_ROOT, 'apps', opts.app);
const androidDir = join(appDir, 'android');
const gradlePath = join(androidDir, 'app', 'build.gradle');
const projectJsonPath = join(appDir, 'project.json');
const aabPath = join(androidDir, 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab');

step('Preflight');

if (!existsSync(gradlePath)) die(`no Android shell at ${relative(REPO_ROOT, androidDir)}`);
if (!existsSync(projectJsonPath)) die(`no ${relative(REPO_ROOT, projectJsonPath)}`);

const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
if (nodeMajor < MIN_NODE_MAJOR) {
	die(
		`Node ${process.versions.node} is too old for @capacitor/cli (needs >= ${MIN_NODE_MAJOR}).\n` +
			'Run `nvm use` in this shell first (.nvmrc pins the version) and try again.'
	);
}
info(`node ${process.versions.node}`);

const project = JSON.parse(readFileSync(projectJsonPath, 'utf8'));
const targetCommand = project.targets?.[opts.target]?.options?.command;
if (!targetCommand) die(`project ${opts.app} has no target "${opts.target}"`);

/** Expected public env, read from the very nx target we are about to run. */
const expectedEnv = Object.fromEntries(
	[...targetCommand.matchAll(/\b(PUBLIC_[A-Z0-9_]+)=(\S*)/g)].map((m) => [m[1], m[2]])
);
/** A dev-shaped host is only a leak when the chosen target did not ask for it. */
const pinnedValues = Object.values(expectedEnv).join(' ');
const isExpectedHost = (needle) => pinnedValues.includes(needle);
info(`target ${opts.target} -> ${Object.entries(expectedEnv).map(([k, v]) => `${k}=${v}`).join(' ') || '(no PUBLIC_* pinned)'}`);

if (process.env.CAP_DEV_CLEARTEXT) {
	warn('CAP_DEV_CLEARTEXT is set in this shell - it will be stripped for the sync (release is HTTPS-only)');
}

if (!existsSync(join(androidDir, 'keystore.properties'))) {
	const msg = 'android/keystore.properties is missing - the AAB would be unsigned and Play would reject it (guideline 62 §3)';
	if (opts.allowUnsigned) warn(msg);
	else die(`${msg}\nPass --allow-unsigned to build anyway.`);
}

const lockPath = join(REPO_ROOT, 'pnpm-lock.yaml');
const modulesPath = join(REPO_ROOT, 'node_modules', '.modules.yaml');
if (existsSync(lockPath) && existsSync(modulesPath)) {
	if (statSync(lockPath).mtimeMs > statSync(modulesPath).mtimeMs) {
		warn('pnpm-lock.yaml is newer than node_modules - run `pnpm install` before building');
	}
}

const dirty = capture('git', ['status', '--porcelain']).stdout.toString('utf8').trimEnd();
if (dirty) {
	info('working tree is not clean:');
	for (const line of dirty.split('\n')) info(` ${line}`);
}

// ------------------------------------------------------- FOSS APK preflight

const foss = opts.withApk ? FOSS_APPS[opts.app] : null;
if (opts.withApk && !foss) die(`--with-apk: no FOSS channel configured for ${opts.app}`);

const headSha = capture('git', ['rev-parse', 'HEAD']).stdout.toString('utf8').trim();
const apkTag = foss ? `${foss.tagPrefix}${readVersionName(readFileSync(gradlePath, 'utf8'))}` : null;
const releaseDir = join(REPO_ROOT, 'tmp', 'release');
const apkPaths = apkTag
	? {
			unsignedOut: join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release-unsigned.apk'),
			unsigned: join(releaseDir, `${apkTag}-unsigned.apk`),
			signed: join(releaseDir, `${apkTag}.apk`),
			sha256: join(releaseDir, `${apkTag}.apk.sha256`),
			notes: join(releaseDir, `${apkTag}.md`)
		}
	: null;
let fossExpectedEnv = {};
let buildTools = null;
const apkKeystore = opts.apkKeystore ?? foss?.keystore ?? null;

if (foss) {
	step('FOSS APK preflight');
	const fossCommand = project.targets?.[FOSS_TARGET]?.options?.command;
	if (!fossCommand) die(`project ${opts.app} has no target "${FOSS_TARGET}"`);
	fossExpectedEnv = Object.fromEntries([...fossCommand.matchAll(/\b(PUBLIC_[A-Z0-9_]+)=(\S*)/g)].map((m) => [m[1], m[2]]));
	if (fossExpectedEnv.PUBLIC_NATIVE_CHANNEL !== 'foss') {
		die(`${FOSS_TARGET} does not pin PUBLIC_NATIVE_CHANNEL=foss - the APK would show the Play button`);
	}
	info(`target ${FOSS_TARGET} -> ${Object.entries(fossExpectedEnv).map(([k, v]) => `${k}=${v}`).join(' ')}`);

	// Both conditions are what makes the APK reproducible from the tag: a dirty
	// tree or another commit builds something IzzyOnDroid cannot rebuild.
	const tagged = capture('git', ['tag', '--points-at', 'HEAD']).stdout.toString('utf8').split('\n').includes(apkTag);
	const tagMsg = `tag ${apkTag} points at HEAD (${headSha.slice(0, 12)})`;
	const tagHint =
		`tag the merged version commit: git tag ${apkTag} ${headSha.slice(0, 12)} && git push origin ${apkTag}\n` +
		'          (versionName in build.gradle names the tag; the version PR is merged first - guideline 62 §2)';
	if (opts.skipBuild || opts.dryRun) {
		if (!tagged) warn(`no ${tagMsg} - ${tagHint}`);
		if (dirty) warn(`working tree is not clean (${opts.dryRun ? 'a real run stops here' : 'only re-verifying, so carrying on'})`);
	} else {
		if (!tagged) die(`--with-apk: no ${tagMsg}.\n${tagHint}`);
		if (dirty) die('--with-apk: the working tree is not clean (listed above). Commit, stash or remove these first:\nIzzyOnDroid rebuilds the tag, not your working tree.');
		pass(tagMsg);
		pass('working tree is clean');
	}
	const remoteTag = capture('git', ['ls-remote', '--tags', 'origin', `refs/tags/${apkTag}`]);
	if (remoteTag.status !== 0) warn(`could not ask origin about ${apkTag} - push it before the release step`);
	else if (!remoteTag.stdout.toString('utf8').trim()) warn(`${apkTag} is not on origin yet - git push origin ${apkTag}`);
	else pass(`${apkTag} is on origin`);

	buildTools = findBuildTools(androidDir);
	if (!buildTools) die('no Android build-tools with apksigner found (ANDROID_HOME, android/local.properties sdk.dir)');
	for (const tool of ['apksigner', 'zipalign', 'aapt2']) {
		if (!existsSync(join(buildTools.dir, tool))) die(`build-tools ${buildTools.version} has no ${tool}`);
	}
	info(`build-tools ${buildTools.version}`);

	if (!opts.skipBuild) {
		// Only the path: apksigner opens the keystore and asks for its password.
		const msg = `no FOSS keystore at ${apkKeystore} (guideline 62 §3); pass --apk-keystore=<path> if it lives elsewhere`;
		if (existsSync(apkKeystore)) info(`keystore ${apkKeystore} (alias ${foss.keyAlias})`);
		else if (opts.dryRun) warn(msg);
		else die(msg);
	}
}

// --------------------------------------------------------------- version

step('Version');

const version = resolveVersionCode(gradlePath, opts);
info(`${version.from} -> ${version.to}   (${version.reason})`);
const versionName = readVersionName(readFileSync(gradlePath, 'utf8'));

if (opts.dryRun) {
	step('Dry run, stopping here');
	info(`would build ${opts.app} with versionName ${versionName}, versionCode ${version.to}`);
	if (foss) {
		info(`would run: pnpm nx ${FOSS_TARGET} ${opts.app}`);
		info('would run: npx cap sync android');
		info('would run: ./gradlew assembleRelease -Preapps.unsignedApk=true');
		info(`would run: apksigner sign --ks ${apkKeystore} --ks-key-alias ${foss.keyAlias} (asks for the password)`);
		info(`would write: ${relative(REPO_ROOT, apkPaths.signed)} (+ .sha256, release notes .md)`);
	}
	info(`would run: pnpm nx ${opts.target} ${opts.app}`);
	info(`would run: npx cap sync android${opts.ios ? ' && npx cap sync ios' : ''}`);
	info('would run: ./gradlew bundleRelease, then verify the AAB');
	process.exit(0);
}

if (version.to !== version.from) {
	writeVersionCode(gradlePath, version.to);
	info(`build.gradle updated (uncommitted)`);
}

// ----------------------------------------------------------------- build

const startedAt = Date.now();

if (opts.skipBuild) {
	step('Build skipped (--skip-build)');
} else {
	if (foss) {
		// FOSS first: the Play build below syncs over it, so the Android project
		// ends up holding the Play variant, as after a plain AAB build.
		step(`FOSS web bundle (${FOSS_TARGET})`);
		run('pnpm', ['nx', FOSS_TARGET, opts.app], REPO_ROOT);

		step('Capacitor sync (FOSS)');
		run('npx', ['cap', 'sync', 'android'], appDir);

		step('Gradle assembleRelease, unsigned');
		rmSync(apkPaths.unsignedOut, { force: true });
		run('./gradlew', ['assembleRelease', '-Preapps.unsignedApk=true'], androidDir);
		if (!existsSync(apkPaths.unsignedOut)) die(`no unsigned APK at ${relative(REPO_ROOT, apkPaths.unsignedOut)}`);
		mkdirSync(releaseDir, { recursive: true });
		copyFileSync(apkPaths.unsignedOut, apkPaths.unsigned);

		step('Sign the APK (apksigner asks for the FOSS key password)');
		rmSync(apkPaths.signed, { force: true });
		// minSdk 24: v2 + v3 only. No v1 (JAR signing would rewrite the ZIP
		// entries) and no v4 side file, so the signature is a block apksigcopier
		// can lift and the APK content stays what the tag builds.
		// --alignment-preserved: by default apksigner re-aligns stored entries with
		// its own 0xd935 extra field, replacing AGP's padding, so the signed APK
		// would no longer be the unsigned one plus a block (found 2026-12-06).
		// AGP's output is aligned already (checked with zipalign -c below).
		const signFlags = [
			'--alignment-preserved',
			'--v1-signing-enabled',
			'false',
			'--v2-signing-enabled',
			'true',
			'--v3-signing-enabled',
			'true',
			'--v4-signing-enabled',
			'false'
		];
		run(
			join(buildTools.dir, 'apksigner'),
			['sign', '--ks', apkKeystore, '--ks-key-alias', foss.keyAlias, ...signFlags, '--out', apkPaths.signed, apkPaths.unsigned],
			REPO_ROOT
		);
	}

	step('Web bundle');
	run('pnpm', ['nx', opts.target, opts.app], REPO_ROOT);

	step('Capacitor sync');
	run('npx', ['cap', 'sync', 'android'], appDir);
	if (opts.ios) run('npx', ['cap', 'sync', 'ios'], appDir);

	step('Gradle bundleRelease');
	run('./gradlew', ['bundleRelease'], androidDir);
}

// ---------------------------------------------------------------- verify

step('Verify the artifact');

if (!existsSync(aabPath)) die(`no AAB at ${relative(REPO_ROOT, aabPath)}`);
const aabStat = statSync(aabPath);
info(`${relative(REPO_ROOT, aabPath)} (${humanSize(aabStat.size)})`);
if (!opts.skipBuild) {
	check(
		aabStat.mtimeMs >= startedAt,
		'AAB was written by this run',
		`mtime ${new Date(aabStat.mtimeMs).toISOString()} predates the build`
	);
}

const manifest = entry(aabPath, 'base/manifest/AndroidManifest.xml');
if (!manifest) {
	check(false, 'manifest readable from the AAB');
} else {
	const builtCode = manifestAttr(manifest, 'versionCode');
	const builtName = manifestAttr(manifest, 'versionName');
	const cleartext = manifestAttr(manifest, 'usesCleartextTraffic');
	check(builtCode === String(version.to), `manifest versionCode is ${version.to}`, `found ${builtCode}`);
	check(builtName === versionName, `manifest versionName is ${versionName}`, `found ${builtName}`);
	check(cleartext === 'false', 'usesCleartextTraffic is false', `found ${cleartext}`);
}

const shippedEnv = entry(aabPath, 'base/assets/public/_app/env.js')?.toString('utf8') ?? null;
if (!shippedEnv) {
	check(false, '_app/env.js readable from the AAB');
} else {
	for (const [key, expected] of Object.entries(expectedEnv)) {
		const actual = jsEnvValue(shippedEnv, key);
		const shown = expected === '' ? '(empty)' : expected;
		check(actual === expected, `${key} is ${shown}`, `found ${actual === null ? 'nothing' : actual}`);
	}
	// Anything dev-shaped in the shipped public env means a local .env leaked
	// into the store build (this is how PUBLIC_SITE_URL=localhost:4300 got out).
	// Hosts the target pins on purpose - the emulator and staging targets - are
	// not leaks, so they are skipped rather than reported.
	for (const smell of ['localhost', '127.0.0.1', '10.0.2.2', 'staging.']) {
		if (isExpectedHost(smell)) continue;
		check(!shippedEnv.includes(smell), `no "${smell}" in the shipped public env`, shippedEnv.trim());
	}
}

const assets = capture('unzip', ['-p', aabPath, 'base/assets/public/*']);
if (assets.status !== 0) warn('could not stream base/assets/public/* for the leak scan');
else {
	for (const smell of ['staging.reapps.eu', '10.0.2.2']) {
		if (isExpectedHost(smell)) continue;
		check(!assets.stdout.includes(smell), `no "${smell}" anywhere in the shipped web assets`);
	}
}

// R8 (guideline 62, "R8"). A missing mapping means the release build type lost
// minifyEnabled; a plugin class missing from the DEX means a keep rule stopped
// covering it, which no build or store review notices - only the user, when
// the plugin is gone at runtime.
check(
	entry(aabPath, R8_MAPPING) !== null,
	'R8 ran: the mapping file is inside the AAB (Play deobfuscates crashes with it)',
	`no ${R8_MAPPING} - is minifyEnabled still true in the release build type?`
);

const dex = capture('unzip', ['-p', aabPath, 'base/dex/*']);
if (dex.status !== 0 || dex.stdout.length === 0) {
	check(false, 'DEX readable from the AAB');
} else {
	// Capacitor loads these classes by name (Class.forName on the classpath
	// strings in capacitor.plugins.json), so each must survive R8 unrenamed.
	let plugins;
	try {
		plugins = JSON.parse(entry(aabPath, 'base/assets/capacitor.plugins.json')?.toString('utf8') ?? 'null');
	} catch {
		plugins = null;
	}
	if (!Array.isArray(plugins) || plugins.length === 0) {
		check(false, 'capacitor.plugins.json readable from the AAB');
	} else {
		const missing = plugins
			.map((p) => p.classpath)
			.filter((cls) => typeof cls !== 'string' || !dex.stdout.includes(dexDescriptor(cls)));
		check(
			missing.length === 0,
			`all ${plugins.length} plugins in capacitor.plugins.json kept under their class names`,
			`renamed or removed by R8: ${missing.join(', ')}`
		);
	}
	// The bridge reads @CapacitorPlugin at runtime; R8 full mode drops an
	// annotation type nothing keeps, and the app then dies on start.
	check(
		dex.stdout.includes(dexDescriptor('com.getcapacitor.annotation.CapacitorPlugin')),
		'@CapacitorPlugin annotation type kept'
	);
}

const r8Json = entry(aabPath, R8_METADATA);
const dexMetrics = r8Json ? readDexMetrics(r8Json) : null;
if (!dexMetrics) {
	warn(`could not read the DEX metrics from ${R8_METADATA} - check them in Play Console (App bundle explorer) after the upload`);
} else {
	for (const [metric, percent] of Object.entries(dexMetrics)) {
		const msg = `${metric} ${percent.toFixed(1)}% (Play expects >= ${PLAY_DEX_MIN_PERCENT}%)`;
		// Policy, not correctness: the bundle works, Play only flags it. A drop
		// usually means a new dependency brought a package-wide keep rule.
		if (percent >= PLAY_DEX_MIN_PERCENT) pass(msg);
		else warn(`${msg} - look for a broad "-keep ... { *; }" in the newest dependency's consumer rules`);
	}
}

let signer = null;
let fingerprint = null;
const cert = capture('keytool', ['-J-Duser.language=en', '-printcert', '-jarfile', aabPath]);
const certText = cert.stdout.toString('utf8');
if (cert.status !== 0 || !certText.includes('CN=')) {
	if (opts.allowUnsigned) warn('AAB is unsigned (--allow-unsigned) - fine for a test build, Play rejects it');
	else check(false, 'AAB is signed', 'keytool found no certificate - the bundle is unsigned');
} else {
	signer = certText.match(/^\s*(?:Owner|Właściciel|Propriétaire|Eigentümer|Propietario):\s*(.+)$/m)?.[1]?.trim() ?? null;
	fingerprint = certText.match(/SHA-?256:\s*((?:[0-9A-F]{2}:){31}[0-9A-F]{2})/)?.[1] ?? null;
	check(certText.includes(EXPECTED_SIGNER_CN), `signed with ${EXPECTED_SIGNER_CN}`, signer ?? 'owner line not parsed');
}

// ------------------------------------------------------------ verify apk

let apkInfo = null;

if (foss) {
	step('Verify the FOSS APK');
	const tool = (name) => join(buildTools.dir, name);

	if (!existsSync(apkPaths.signed) || !existsSync(apkPaths.unsigned)) {
		die(`no ${relative(REPO_ROOT, apkPaths.signed)} / -unsigned.apk to verify - run without --skip-build`);
	}
	const signed = readFileSync(apkPaths.signed);
	const unsigned = readFileSync(apkPaths.unsigned);
	info(`${relative(REPO_ROOT, apkPaths.signed)} (${humanSize(signed.length)})`);
	if (!opts.skipBuild) check(statSync(apkPaths.signed).mtimeMs >= startedAt, 'APK was written by this run');

	// What IzzyOnDroid rebuilds: an aligned APK with no signing block at all
	// (AGP's encrypted dependency report would live in one and differs per build).
	const unsignedLayout = readZipLayout(unsigned);
	check(
		unsignedLayout !== null && readSigningBlock(unsigned, unsignedLayout) === null,
		'unsigned APK has no signing block (no dependency metadata, nothing to differ between rebuilds)'
	);
	check(capture(tool('zipalign'), ['-c', '4', apkPaths.unsigned]).status === 0, 'unsigned APK is zip-aligned (apksigner signs it as is)');

	const signedLayout = readZipLayout(signed);
	const block = signedLayout ? readSigningBlock(signed, signedLayout) : null;
	check(
		block?.ids?.includes(SIG_BLOCK_V2) && block.ids.includes(SIG_BLOCK_V3),
		'signing block carries v2 and v3 signatures',
		`block ids: ${block?.ids?.map((id) => `0x${id.toString(16)}`).join(', ') ?? 'unreadable'}`
	);
	check(block?.ids && !block.ids.includes(SIG_BLOCK_DEPENDENCY_INFO), 'no "Dependency metadata" block (F-Droid and IzzyOnDroid reject it)');
	check(isUnsignedPlusBlock(unsigned, signed), 'signed APK = unsigned APK + signing block (apksigcopier reproduces it from a rebuild)');

	const verify = captureText(tool('apksigner'), ['verify', '--verbose', '--print-certs', apkPaths.signed]);
	// The label varies by build-tools ("Signer #1 certificate ..." up to 34,
	// "V3.0 Signer: certificate ..." in 37), so take every certificate digest.
	const certDigests = [...verify.text.matchAll(/certificate SHA-256 digest:\s*([0-9a-f]{64})/gi)].map((m) => m[1]);
	const signers = verify.text.match(/Number of signers:\s*(\d+)/)?.[1] ?? null;
	check(verify.status === 0, 'apksigner verify passes', verify.text.trim().split('\n').slice(0, 5).join(' | '));
	check(signers === '1', 'exactly one signer', `found ${signers ?? 'nothing'}`);
	check(
		certDigests.length > 0 && certDigests.every((digest) => sameDigest(digest, foss.certSha256)),
		`signed with the ${foss.label} FOSS key (${foss.certSha256.slice(0, 23)}...)`,
		`found ${certDigests.join(', ') || 'no digest'} - wrong keystore or alias? Installs outside Play would refuse this as an update`
	);
	check(/v1 scheme \(JAR signing\): false/.test(verify.text), 'no v1 (JAR) signature', 'v1 rewrites ZIP entries, so a rebuild no longer matches');

	const badging = captureText(tool('aapt2'), ['dump', 'badging', apkPaths.signed]).text;
	const pkg = badging.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m);
	check(pkg?.[1] === foss.packageName, `package is ${foss.packageName}`, `found ${pkg?.[1] ?? 'nothing'}`);
	check(pkg?.[2] === String(version.to), `versionCode is ${version.to}`, `found ${pkg?.[2] ?? 'nothing'}`);
	check(pkg?.[3] === versionName, `versionName is ${versionName}`, `found ${pkg?.[3] ?? 'nothing'}`);
	check(apkTag === `${foss.tagPrefix}${pkg?.[3]}`, `tag ${apkTag} matches the versionName inside the APK`);

	const xmlTree = captureText(tool('aapt2'), ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apkPaths.signed]).text;
	const cleartext = xmlTree.match(/usesCleartextTraffic\(0x[0-9a-f]+\)=(\w+)/)?.[1] ?? null;
	check(cleartext === 'false', 'usesCleartextTraffic is false', `found ${cleartext}`);

	const apkEnv = entry(apkPaths.signed, 'assets/public/_app/env.js')?.toString('utf8') ?? null;
	if (!apkEnv) {
		check(false, '_app/env.js readable from the APK');
	} else {
		for (const [key, expected] of Object.entries(fossExpectedEnv)) {
			const actual = jsEnvValue(apkEnv, key);
			const shown = expected === '' ? '(empty)' : expected;
			check(actual === expected, `${key} is ${shown}`, `found ${actual === null ? 'nothing' : actual}`);
		}
		for (const smell of ['localhost', '127.0.0.1', '10.0.2.2', 'staging.']) {
			check(!apkEnv.includes(smell), `no "${smell}" in the shipped public env`, apkEnv.trim());
		}
	}
	const apkAssets = capture('unzip', ['-p', apkPaths.signed, 'assets/public/*']);
	if (apkAssets.status !== 0) warn('could not stream assets/public/* of the APK for the leak scan');
	else {
		for (const smell of ['staging.reapps.eu', '10.0.2.2']) {
			check(!apkAssets.stdout.includes(smell), `no "${smell}" anywhere in the APK's web assets`);
		}
	}

	const apkDex = capture('unzip', ['-p', apkPaths.signed, 'classes*.dex']);
	if (apkDex.status !== 0 || apkDex.stdout.length === 0) {
		check(false, 'DEX readable from the APK');
	} else {
		// Nothing proprietary from Google: IzzyOnDroid and F-Droid flag both.
		for (const prefix of ['com/google/android/gms/', 'com/google/firebase/']) {
			check(!apkDex.stdout.includes(Buffer.from(`L${prefix}`)), `no ${prefix} classes in the DEX`);
		}
		let plugins;
		try {
			plugins = JSON.parse(entry(apkPaths.signed, 'assets/capacitor.plugins.json')?.toString('utf8') ?? 'null');
		} catch {
			plugins = null;
		}
		const missing = Array.isArray(plugins)
			? plugins.map((p) => p.classpath).filter((cls) => typeof cls !== 'string' || !apkDex.stdout.includes(dexDescriptor(cls)))
			: null;
		check(
			missing !== null && missing.length === 0,
			`all ${plugins?.length ?? '?'} plugins kept under their class names`,
			missing ? `renamed or removed by R8: ${missing.join(', ')}` : 'capacitor.plugins.json unreadable'
		);
	}

	const nativeBits = capture('unzip', ['-Z1', apkPaths.signed])
		.stdout.toString('utf8')
		.split('\n')
		.filter((name) => /\.(so|wasm)$/.test(name));
	check(nativeBits.length === 0, 'no native libraries or .wasm in the APK', nativeBits.join(', '));

	if (signed.length > APK_WARN_BYTES) warn(`APK is ${humanSize(signed.length)} - IzzyOnDroid takes apps up to about 30 MB`);
	else pass(`size ${humanSize(signed.length)} (IzzyOnDroid limit about 30 MB)`);

	const changelogPath = join(androidDir, 'app', 'fastlane', 'metadata', 'android', 'en-US', 'changelogs', `${version.to}.txt`);
	const changelog = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8').trim() : null;
	if (!changelog) {
		warn(`no ${relative(REPO_ROOT, changelogPath)} - IzzyOnDroid and F-Droid show it as the release notes`);
	} else {
		check(changelog.length <= 500, `fastlane changelog for build ${version.to} (${changelog.length}/500 characters)`);
	}

	apkInfo = { sha256: sha256Hex(signed), size: signed.length, changelog };
}

// --------------------------------------------------------------- summary

step('Summary');
info(`app           ${opts.app} (${opts.target})`);
info(`version       ${versionName} (build ${version.to})`);
info(`artifact      ${relative(REPO_ROOT, aabPath)} (${humanSize(aabStat.size)})`);
if (dexMetrics) {
	info(
		`dex (R8)      ${Object.entries(dexMetrics)
			.map(([metric, percent]) => `${metric} ${percent.toFixed(1)}%`)
			.join(', ')}`
	);
}
if (signer) info(`signer        ${signer}`);
if (fingerprint) info(`upload SHA-256 ${fingerprint}`);
if (apkInfo) {
	info(`apk           ${relative(REPO_ROOT, apkPaths.signed)} (${humanSize(apkInfo.size)})`);
	info(`apk SHA-256   ${apkInfo.sha256}`);
	info(`apk signer    ${foss.label} FOSS key ${foss.certSha256}`);
}
info(`checks        ${checksPassed} passed, ${failures.length} failed, ${warnings.length} warning(s)`);

if (failures.length > 0) {
	console.log('\nFailed checks:');
	for (const f of failures) console.log(`  - ${f}`);
	console.log(`\nDo NOT upload this bundle${apkInfo ? ' or publish this APK' : ''}.`);
	process.exit(1);
}

if (apkInfo) {
	writeFileSync(apkPaths.sha256, `${apkInfo.sha256}  ${apkTag}.apk\n`, 'utf8');
	const javaBin = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
	// `java -version` may print "Picked up JAVA_TOOL_OPTIONS" first; take the version line.
	const javaText = captureText(javaBin, ['-version']).text;
	const javaNumber = javaText.match(/version "([^"]+)"/)?.[1];
	const javaVersion = javaNumber ? `JDK ${javaNumber}${/JBR|JetBrains/.test(javaText) ? ' (JetBrains Runtime)' : ''}` : 'an unknown JDK';
	const pnpmVersion = captureText('pnpm', ['--version']).text.trim() || 'unknown';
	const notes = [
		`${foss.label} ${versionName} (build ${version.to}) for Android: the APK distributed outside Google Play.`,
		'',
		"## What's new",
		'',
		apkInfo.changelog ?? 'See https://reapps.eu/changelog',
		'',
		'## Install',
		'',
		`Download \`${apkTag}.apk\` below and open it on your phone, or let Obtainium install it from this page and keep it up to date.`,
		'',
		`**Switching from Google Play?** This APK is signed with a different key than the Play version, so Android will not install it over that version. Uninstall the Play version first. With an account, your ${foss.noun} come back when you sign in. In local mode (no account), export your data first and import it after installing.`,
		'',
		'## Verify',
		'',
		`- SHA-256 of the APK: \`${apkInfo.sha256}\``,
		`- SHA-256 of the signing certificate: \`${foss.certSha256}\``,
		`- \`apksigner verify --print-certs ${apkTag}.apk\` prints the certificate digest above (without the colons).`,
		'',
		'## Build',
		'',
		`Built from the tag \`${apkTag}\` (commit \`${headSha.slice(0, 12)}\`) with ${javaVersion}, Node ${process.versions.node}, pnpm ${pnpmVersion} and Android build-tools ${buildTools.version}. The unsigned APK is reproducible from that tag: \`pnpm nx ${FOSS_TARGET} ${opts.app}\`, then \`npx cap sync android\` in \`apps/${opts.app}\` and \`./gradlew assembleRelease -Preapps.unsignedApk=true\` in \`apps/${opts.app}/android\`.`,
		''
	];
	writeFileSync(apkPaths.notes, notes.join('\n'), 'utf8');
}

console.log('\nNext steps');
console.log('  1. Play Console -> Internal testing -> upload the AAB above.');
if (dexMetrics) {
	console.log('     App bundle explorer then shows Play\'s DEX metrics - expect the "dex (R8)" line above.');
}
if (version.to !== version.from || version.reason.startsWith('pending')) {
	const branch = `chore/${opts.app.replace(/^reborn-/, '')}-versioncode-${version.to}`;
	console.log('  2. Land the versionCode bump (main is protected, so it goes through a PR):');
	console.log(`       git checkout -b ${branch}`);
	console.log(`       git add ${relative(REPO_ROOT, gradlePath)}`);
	console.log(
		`       git commit -m "chore(android): bump ${opts.app.replace(/^reborn-/, '')} versionCode to ${version.to} for internal testing"`
	);
}
if (opts.ios) {
	console.log('  3. iOS: Xcode -> Product -> Archive -> Distribute App (App Store Connect).');
}
if (apkInfo) {
	console.log('  APK (FOSS channel): read the release notes, then publish the GitHub release:');
	console.log(`       ${apkPaths.notes}`);
	console.log('     node ~/.config/git/gh-helper.mjs release \\');
	console.log(`       --tag ${apkTag} \\`);
	console.log(`       --name "${foss.label} ${versionName} for Android" \\`);
	console.log(`       --body-file ${apkPaths.notes} \\`);
	console.log(`       --asset ${apkPaths.signed}`);
	console.log(`     (${apkTag} must be on origin first; the .sha256 next to the APK is for your records.)`);
}
console.log('  Smoke checklist: guideline 62 §9.');
