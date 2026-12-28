/**
 * @reborn/backup - automated Zero-Knowledge backup logic.
 *
 * Platform-agnostic, dependency-free core of the auto-backup feature of both
 * apps (see reapps-docs `guidelines/71-auto-backup-zk.md`):
 * - scheduling cadence, GFS retention, content-free filenames
 *   (`auto-backup`) and the dependency-injected orchestrator of one run
 *   (`auto-backup-runner`);
 * - the app side shared by re/notes and re/task (`controller`): when to run,
 *   "back up now", wiping the setup with the account, the local -> account
 *   upgrade;
 * - its parts: device-local config / state per user (`prefs`), the recovery
 *   phrase in the OS vault (`recovery-phrase-vault`) and its account-scoped
 *   wrapped copy (`phrase-sync`), the folder destination
 *   (`folder-destination`), the post-write self-test (`verify`), the
 *   overdue reminder (`reminders`) and the notice of the main view
 *   (`attention`).
 *
 * Kept as its own package - rather than buried in @reborn/utils - so this
 * security-relevant subsystem has a clear, auditable boundary. Crypto lives
 * in @reborn/crypto; this package stays crypto / store / platform free and
 * the apps inject those adapters (`$lib/services/auto-backup/` in each app).
 */
export * from './auto-backup';
export * from './auto-backup-runner';
export * from './attention';
export * from './controller';
export * from './folder-destination';
export * from './phrase-sync';
export * from './prefs';
export * from './recovery-phrase-vault';
export * from './reminders';
export * from './verify';
