import { afterEach, describe, it, expect } from 'vitest';
import {
  isBackupDue,
  planRotation,
  backupFilename,
  isBackupFilename,
  parseBackupTimestamp,
  DEFAULT_AUTO_BACKUP_CONFIG,
  type BackupFile,
  type RetentionPolicy
} from './auto-backup';

const HOUR = 3_600_000;
const DAY = 86_400_000;

describe('isBackupDue', () => {
  const base = {
    enabled: true,
    intervalHours: 24,
    lastBackupAt: '2026-06-26T00:00:00.000Z',
    now: Date.parse('2026-06-27T00:00:00.000Z'),
    lastDataChangeAt: '2026-06-26T12:00:00.000Z'
  };

  it('is false when disabled', () => {
    expect(isBackupDue({ ...base, enabled: false })).toBe(false);
  });

  it('is false when there is no data to back up', () => {
    expect(isBackupDue({ ...base, lastDataChangeAt: null })).toBe(false);
  });

  it('is true on first run when data exists and nothing was backed up yet', () => {
    expect(isBackupDue({ ...base, lastBackupAt: null })).toBe(true);
  });

  it('is false when nothing changed since the last backup (skip-if-unchanged)', () => {
    expect(
      isBackupDue({
        ...base,
        lastBackupAt: '2026-06-26T12:00:00.000Z',
        lastDataChangeAt: '2026-06-26T12:00:00.000Z'
      })
    ).toBe(false);
  });

  it('is false when data changed but the interval has not elapsed', () => {
    expect(
      isBackupDue({
        ...base,
        lastBackupAt: '2026-06-26T23:00:00.000Z',
        lastDataChangeAt: '2026-06-26T23:30:00.000Z',
        now: Date.parse('2026-06-27T00:00:00.000Z') // only 1h later
      })
    ).toBe(false);
  });

  it('is true when data changed and the interval has elapsed', () => {
    expect(
      isBackupDue({
        ...base,
        lastBackupAt: '2026-06-26T00:00:00.000Z',
        lastDataChangeAt: '2026-06-26T18:00:00.000Z',
        now: Date.parse('2026-06-26T00:00:00.000Z') + 24 * HOUR + 1
      })
    ).toBe(true);
  });

  it('backs up defensively when the last-backup timestamp is corrupt', () => {
    expect(isBackupDue({ ...base, lastBackupAt: 'not-a-date' })).toBe(true);
  });

  it('default config is opt-in (disabled) with a 24h cadence', () => {
    expect(DEFAULT_AUTO_BACKUP_CONFIG.enabled).toBe(false);
    expect(DEFAULT_AUTO_BACKUP_CONFIG.intervalHours).toBe(24);
  });
});

describe('planRotation', () => {
  const f = (name: string, at: string): BackupFile => ({ name, at });

  it('returns nothing for an empty list', () => {
    expect(planRotation([], { daily: 7, weekly: 4, monthly: 3 })).toEqual({ keep: [], remove: [] });
  });

  it('keeps everything when there are fewer files than the policy allows', () => {
    const files = [f('a', '2026-06-27T10:00:00.000Z'), f('b', '2026-06-20T10:00:00.000Z')];
    const { keep, remove } = planRotation(files, { daily: 7, weekly: 4, monthly: 3 });
    expect(keep).toHaveLength(2);
    expect(remove).toHaveLength(0);
  });

  it('daily: keeps the newest file of each of the most-recent N days', () => {
    const files = [
      f('d27-late', '2026-06-27T10:00:00.000Z'),
      f('d27-early', '2026-06-27T08:00:00.000Z'),
      f('d26-late', '2026-06-26T10:00:00.000Z'),
      f('d26-early', '2026-06-26T08:00:00.000Z'),
      f('d25', '2026-06-25T10:00:00.000Z')
    ];
    const { keep, remove } = planRotation(files, { daily: 2, weekly: 0, monthly: 0 });
    expect(keep.map((k) => k.name).sort()).toEqual(['d26-late', 'd27-late']);
    expect(remove.map((r) => r.name).sort()).toEqual(['d25', 'd26-early', 'd27-early']);
  });

  it('monthly: keeps the newest file of each of the most-recent N months', () => {
    const files = [
      f('jun-late', '2026-06-27T10:00:00.000Z'),
      f('jun-early', '2026-06-01T10:00:00.000Z'),
      f('may', '2026-05-15T10:00:00.000Z'),
      f('apr', '2026-04-10T10:00:00.000Z')
    ];
    const { keep, remove } = planRotation(files, { daily: 0, weekly: 0, monthly: 2 });
    expect(keep.map((k) => k.name).sort()).toEqual(['jun-late', 'may']);
    expect(remove.map((r) => r.name).sort()).toEqual(['apr', 'jun-early']);
  });

  it('always keeps the single newest backup (daily >= 1)', () => {
    const files = [
      f('old', '2026-01-01T00:00:00.000Z'),
      f('newest', '2026-06-27T10:00:00.000Z'),
      f('mid', '2026-03-15T00:00:00.000Z')
    ];
    const { keep } = planRotation(files, { daily: 1, weekly: 0, monthly: 0 });
    expect(keep.map((k) => k.name)).toEqual(['newest']);
  });

  it('keep and remove partition the input with no overlap', () => {
    const files = Array.from({ length: 20 }, (_, i) =>
      f(`b${i}`, new Date(Date.parse('2026-06-27T00:00:00.000Z') - i * 9 * DAY).toISOString())
    );
    const policy: RetentionPolicy = { daily: 3, weekly: 3, monthly: 3 };
    const { keep, remove } = planRotation(files, policy);
    const names = new Set([...keep, ...remove].map((x) => x.name));
    expect(names.size).toBe(files.length); // every file accounted for exactly once
    expect(keep.length + remove.length).toBe(files.length);
    expect(keep.length).toBeLessThanOrEqual(policy.daily + policy.weekly + policy.monthly);
    expect(keep.length).toBeGreaterThan(0);
  });

  it('leaves files with unparseable timestamps untouched (never removed)', () => {
    const files = [f('good', '2026-06-27T10:00:00.000Z'), f('weird', 'not-a-date')];
    const { keep, remove } = planRotation(files, { daily: 1, weekly: 0, monthly: 0 });
    expect(keep.map((k) => k.name)).toEqual(['good']);
    expect(remove).toHaveLength(0);
  });
});

describe('backup filenames', () => {
  // The name carries the device's own time, so each case names its zone.
  const SYSTEM_TZ = process.env.TZ;
  const inZone = (zone: string) => {
    process.env.TZ = zone;
  };

  afterEach(() => {
    if (SYSTEM_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = SYSTEM_TZ;
  });

  const ZONED: Array<[zone: string, iso: string, stamp: string]> = [
    ['UTC', '2026-06-27T05:45:12.000Z', '20260627-054512+0000'],
    ['Europe/Warsaw', '2026-06-27T05:45:12.000Z', '20260627-074512+0200'],
    ['Europe/Warsaw', '2026-12-28T14:45:10.000Z', '20261228-154510+0100'],
    ['America/New_York', '2026-12-28T14:45:10.000Z', '20261228-094510-0500'],
    ['Asia/Kathmandu', '2026-12-28T14:45:10.000Z', '20261228-203010+0545'],
    ['America/St_Johns', '2026-12-28T14:45:10.000Z', '20261228-111510-0330'],
    ['Pacific/Kiritimati', '2026-12-28T14:45:10.000Z', '20261229-044510+1400'],
    ['Pacific/Pago_Pago', '2026-12-28T05:45:10.000Z', '20261227-184510-1100']
  ];

  it.each(ZONED)('names a backup by the clock of the device (%s, %s)', (zone, iso, stamp) => {
    inZone(zone);
    expect(backupFilename('reborn-notes', iso)).toBe(`reborn-notes-backup-${stamp}.json`);
    expect(backupFilename('reborn-task', new Date(iso))).toBe(`reborn-task-backup-${stamp}.json`);
  });

  it.each(ZONED)('reads the instant back from the name (%s, %s)', (zone, iso) => {
    inZone(zone);
    const name = backupFilename('reborn-notes', iso);
    expect(parseBackupTimestamp('reborn-notes', name)).toBe(iso);
    // The name alone says when: a device in another zone reads the same instant.
    inZone('Asia/Tokyo');
    expect(parseBackupTimestamp('reborn-notes', name)).toBe(iso);
  });

  it('gives a backup made after midnight the day it was made on', () => {
    inZone('Europe/Warsaw');
    // 00:30 on 29 December in Warsaw is still 28 December in UTC.
    expect(backupFilename('reborn-task', '2026-12-28T23:30:00.000Z')).toBe(
      'reborn-task-backup-20261229-003000+0100.json'
    );
  });

  it('reads a name without an offset as UTC, wherever the device is', () => {
    for (const zone of ['UTC', 'Europe/Warsaw', 'America/New_York', 'Pacific/Kiritimati']) {
      inZone(zone);
      expect(parseBackupTimestamp('reborn-notes', 'reborn-notes-backup-20260627-054512.json')).toBe(
        '2026-06-27T05:45:12.000Z'
      );
    }
  });

  it('tells apart the two 02:30s of the night the clocks go back', () => {
    inZone('Europe/Warsaw');
    const before = '2026-10-25T00:30:00.000Z'; // 02:30 summer time
    const after = '2026-10-25T01:30:00.000Z'; // 02:30 again, an hour later
    const names = [backupFilename('reborn-notes', before), backupFilename('reborn-notes', after)];
    expect(names).toEqual([
      'reborn-notes-backup-20261025-023000+0200.json',
      'reborn-notes-backup-20261025-023000+0100.json'
    ]);
    expect(names.map((n) => parseBackupTimestamp('reborn-notes', n))).toEqual([before, after]);
  });

  it('keeps the newer of two backups of a day written in different zones', () => {
    // A morning backup in Warsaw, then one after a flight to New York: the
    // later file has the earlier hour in its name.
    inZone('Europe/Warsaw');
    const warsaw = backupFilename('reborn-notes', '2026-12-28T10:00:00.000Z');
    inZone('America/New_York');
    const newYork = backupFilename('reborn-notes', '2026-12-28T15:00:00.000Z');
    expect([warsaw, newYork]).toEqual([
      'reborn-notes-backup-20261228-110000+0100.json',
      'reborn-notes-backup-20261228-100000-0500.json'
    ]);
    const files = [warsaw, newYork].map((name) => ({
      name,
      at: parseBackupTimestamp('reborn-notes', name) ?? ''
    }));
    const { keep, remove } = planRotation(files, { daily: 1, weekly: 0, monthly: 0 });
    expect(keep.map((k) => k.name)).toEqual([newYork]);
    expect(remove.map((r) => r.name)).toEqual([warsaw]);
  });

  it('orders a file from before the offset against one written now', () => {
    inZone('America/New_York');
    const older = 'reborn-notes-backup-20261228-200000.json'; // 20:00 UTC
    const newer = backupFilename('reborn-notes', '2026-12-28T21:00:00.000Z');
    expect(newer).toBe('reborn-notes-backup-20261228-160000-0500.json');
    const files = [older, newer].map((name) => ({
      name,
      at: parseBackupTimestamp('reborn-notes', name) ?? ''
    }));
    const { keep, remove } = planRotation(files, { daily: 1, weekly: 0, monthly: 0 });
    expect(keep.map((k) => k.name)).toEqual([newer]);
    expect(remove.map((r) => r.name)).toEqual([older]);
  });

  it('recognizes only its own app’s files', () => {
    const name = backupFilename('reborn-notes', '2026-06-27T05:45:12.000Z');
    expect(isBackupFilename('reborn-notes', name)).toBe(true);
    expect(isBackupFilename('reborn-task', name)).toBe(false);
    expect(isBackupFilename('reborn-notes', 'reborn-notes-backup-20260627-054512.json')).toBe(true);
    expect(isBackupFilename('reborn-notes', 'random.json')).toBe(false);
    expect(isBackupFilename('reborn-notes', 'reborn-notes-backup-portable-2026-06-27.json')).toBe(
      false
    );
    expect(isBackupFilename('reborn-notes', 'reborn-notes-backup-20260627-054512+02.json')).toBe(
      false
    );
    expect(isBackupFilename('reborn-notes', 'reborn-notes-backup-20260627-054512Z.json')).toBe(
      false
    );
    expect(parseBackupTimestamp('reborn-notes', 'random.json')).toBeNull();
  });

  it('leaves a file whose name is no real date out of rotation', () => {
    const impossible = [
      'reborn-notes-backup-20261345-256199.json',
      'reborn-notes-backup-20261345-256199+0100.json'
    ];
    const files = impossible.map((name) => ({
      name,
      at: parseBackupTimestamp('reborn-notes', name) ?? ''
    }));
    for (const f of files) expect(Number.isNaN(Date.parse(f.at))).toBe(true);
    const { keep, remove } = planRotation(files, { daily: 1, weekly: 0, monthly: 0 });
    expect(keep).toHaveLength(0);
    expect(remove).toHaveLength(0);
  });
});
