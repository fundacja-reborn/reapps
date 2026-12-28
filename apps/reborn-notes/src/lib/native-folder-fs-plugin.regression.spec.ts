/**
 * FolderFs is app-local native code (Java on Android, Swift on iOS), not an
 * npm package: each phone shell carries its own copy. re/notes had the plugin
 * first (folder sync, automated backup); re/task got a copy with its own
 * automated backup.
 *
 * Two copies of code that decides what the app may read and write outside its
 * sandbox must not drift apart. The twin of this spec in re/task
 * (`apps/reborn-task/src/lib/native-folder-fs-plugin.regression.spec.ts`)
 * says what may differ and checks the wiring there; this one exists so that a
 * change made to the re/notes copy alone fails here, in the tests CI runs for
 * a change in re/notes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Paths from `__dirname`: this app's tests run in a DOM environment, where
// `import.meta.url` is not a file: URL.
const repoRoot = resolve(__dirname, '../../../..');
const read = (path: string): string => readFileSync(resolve(repoRoot, path), 'utf-8');

const NOTES_ANDROID = 'apps/reborn-notes/android/app/src/main/java/eu/reapps/notes';
const TASK_ANDROID = 'apps/reborn-task/android/app/src/main/java/eu/reapps/task';
const NOTES_IOS = 'apps/reborn-notes/ios/App/App';
const TASK_IOS = 'apps/reborn-task/ios/App/App';

/** The first line of the plugin class on each platform (after its comment). */
const JAVA_CLASS_START = '@CapacitorPlugin(name = "FolderFs")';
const SWIFT_CLASS_START = '@objc(FolderFsPlugin)';

/**
 * `source` without the comment block that ends right above `classStart` (it
 * says what each app uses the plugin for). Throws when there is no such
 * block, so a moved class comment cannot turn the comparison into one of
 * nothing.
 */
function withoutClassComment(source: string, classStart: string): string {
  const classAt = source.indexOf(classStart);
  if (classAt === -1) throw new Error(`no "${classStart}" in the plugin source`);
  const commentAt = source.lastIndexOf('/**', classAt);
  const commentEnd = source.indexOf('*/', commentAt);
  if (
    commentAt === -1 ||
    commentEnd === -1 ||
    source.slice(commentEnd + 2, classAt).trim() !== ''
  ) {
    throw new Error(`no class comment right above "${classStart}"`);
  }
  return source.slice(0, commentAt) + source.slice(classAt);
}

/** The Java plugin with the two allowed differences taken out. */
function comparableJava(source: string): string {
  return withoutClassComment(source, JAVA_CLASS_START).replace(
    /^package eu\.reapps\.(?:notes|task);$/m,
    'package eu.reapps.APP;'
  );
}

describe('re/notes FolderFs plugin: the same native code as the re/task copy (regression)', () => {
  it('Android: differs only in the package line and the class comment', () => {
    const notes = read(`${NOTES_ANDROID}/FolderFsPlugin.java`);
    const task = read(`${TASK_ANDROID}/FolderFsPlugin.java`);
    expect(notes).toMatch(/^package eu\.reapps\.notes;$/m);
    expect(comparableJava(notes)).toBe(comparableJava(task));
  });

  it('iOS: differs only in the class comment', () => {
    const notes = read(`${NOTES_IOS}/FolderFsPlugin.swift`);
    const task = read(`${TASK_IOS}/FolderFsPlugin.swift`);
    expect(withoutClassComment(notes, SWIFT_CLASS_START)).toBe(
      withoutClassComment(task, SWIFT_CLASS_START)
    );
  });
});
