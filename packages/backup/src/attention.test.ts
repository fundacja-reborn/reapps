import { describe, expect, it } from 'vitest';
import type { AutoBackupState } from './auto-backup-runner';
import {
  attentionAfterRun,
  attentionFromState,
  backupProblem,
  describeBackupProblem
} from './attention';

const OK: AutoBackupState = { lastBackupAt: '2026-11-22T10:00:00.000Z', lastError: null };
const DENIED: AutoBackupState = {
  lastBackupAt: '2026-11-20T10:00:00.000Z',
  lastError: 'No access to this folder',
  lastErrorCode: 'ACCESS_DENIED'
};
const TEXTS = { noAccess: 'no access text', folderMissing: 'folder missing text' };

describe('backupProblem', () => {
  it('recognises the folder bridge codes and nothing else', () => {
    expect(backupProblem('ACCESS_DENIED')).toBe('no-access');
    expect(backupProblem('FOLDER_NOT_FOUND')).toBe('folder-missing');
    expect(backupProblem('WRITE_FAILED')).toBe('failed');
    expect(backupProblem(null)).toBe('failed');
    expect(backupProblem(undefined)).toBe('failed');
  });
});

describe('attentionFromState', () => {
  it('shows a saved failure only while backup is on', () => {
    expect(attentionFromState(true, DENIED)).toEqual({
      kind: 'failed',
      problem: 'no-access',
      detail: 'No access to this folder'
    });
    expect(attentionFromState(false, DENIED)).toBeNull();
    expect(attentionFromState(true, OK)).toBeNull();
  });
});

describe('attentionAfterRun', () => {
  it('is quiet after a good backup and when backup is off', () => {
    expect(
      attentionAfterRun({ status: 'backed-up', filename: 'f', removed: [] }, true, OK)
    ).toBeNull();
    expect(
      attentionAfterRun({ status: 'error', error: 'x', code: null }, false, DENIED)
    ).toBeNull();
  });

  it('reports a failed run with its problem and raw reason', () => {
    expect(
      attentionAfterRun({ status: 'error', error: 'gone', code: 'FOLDER_NOT_FOUND' }, true, OK)
    ).toEqual({ kind: 'failed', problem: 'folder-missing', detail: 'gone' });
  });

  it('reports a missing recovery phrase', () => {
    expect(attentionAfterRun({ status: 'skipped', reason: 'no-phrase' }, true, OK)).toEqual({
      kind: 'no-phrase'
    });
  });

  it('keeps what is shown while the app is locked', () => {
    expect(
      attentionAfterRun({ status: 'skipped', reason: 'locked' }, true, DENIED)
    ).toBeUndefined();
  });

  it('keeps a saved failure when the run was not due', () => {
    expect(attentionAfterRun({ status: 'skipped', reason: 'not-due' }, true, DENIED)).toEqual({
      kind: 'failed',
      problem: 'no-access',
      detail: 'No access to this folder'
    });
    expect(attentionAfterRun({ status: 'skipped', reason: 'not-due' }, true, OK)).toBeNull();
  });

  it('is quiet when there is nothing to back up', () => {
    for (const reason of ['disabled', 'no-destination', 'no-data'] as const) {
      expect(attentionAfterRun({ status: 'skipped', reason }, true, DENIED)).toBeNull();
    }
  });
});

describe('describeBackupProblem', () => {
  it("explains a lost or missing folder in the app's words, anything else as it is", () => {
    expect(describeBackupProblem('no-access', 'raw', TEXTS)).toBe('no access text');
    expect(describeBackupProblem('folder-missing', 'raw', TEXTS)).toBe('folder missing text');
    expect(describeBackupProblem('failed', 'disk full', TEXTS)).toBe('disk full');
  });
});
