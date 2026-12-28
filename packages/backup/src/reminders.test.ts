/**
 * Tests for the overdue reminder: the pure planner, the two schedulers and
 * the re-plan around them.
 *
 * Invariant of the planner: a reminder exists ONLY while something is
 * actually unbacked. `lastBackupAt` freezes when the data is unchanged (the
 * runner's skip-if-unchanged gate), so planning from it alone would nag a
 * read-only user one hour after every single open.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  BACKUP_REMINDER_IDS,
  capacitorReminderScheduler,
  createBackupReminders,
  desktopReminderScheduler,
  isBackupReminderId,
  planBackupReminders,
  type ReminderScheduler
} from './reminders';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

const base = { enabled: true, configured: true, intervalHours: 24, now: NOW };

describe('planBackupReminders', () => {
  it('plans a nudge 2h past the cadence point and a follow-up ~a week later', () => {
    const lastBackupAt = NOW - 3 * HOUR;
    const plan = planBackupReminders({
      ...base,
      lastBackupAt,
      lastDataChangeAt: NOW - HOUR
    });
    expect(plan).toEqual([
      { id: BACKUP_REMINDER_IDS[0], at: lastBackupAt + 26 * HOUR },
      { id: BACKUP_REMINDER_IDS[1], at: lastBackupAt + 26 * HOUR + 6 * DAY }
    ]);
  });

  it('clamps to a 1h minimum lead when the backup is already overdue', () => {
    const plan = planBackupReminders({
      ...base,
      lastBackupAt: NOW - 10 * DAY,
      lastDataChangeAt: NOW - 5 * DAY
    });
    expect(plan[0].at).toBe(NOW + HOUR);
    expect(plan[1].at).toBe(NOW + HOUR + 6 * DAY);
  });

  it('measures from now when no backup has run yet', () => {
    const plan = planBackupReminders({
      ...base,
      lastBackupAt: null,
      lastDataChangeAt: NOW - HOUR
    });
    expect(plan[0].at).toBe(NOW + 26 * HOUR);
  });

  it('plans nothing while the data is fully backed up (read-only usage must not nag)', () => {
    // lastBackupAt frozen for days because nothing changed - the exact state
    // a read-only user is in on every open.
    expect(
      planBackupReminders({
        ...base,
        lastBackupAt: NOW - 10 * DAY,
        lastDataChangeAt: NOW - 12 * DAY
      })
    ).toEqual([]);
    // Equal timestamps count as covered too.
    expect(
      planBackupReminders({ ...base, lastBackupAt: NOW - DAY, lastDataChangeAt: NOW - DAY })
    ).toEqual([]);
  });

  it('plans nothing when there is no data at all', () => {
    expect(planBackupReminders({ ...base, lastBackupAt: null, lastDataChangeAt: null })).toEqual(
      []
    );
  });

  it('plans nothing when disabled or not configured', () => {
    const args = {
      lastBackupAt: NOW - 2 * DAY,
      lastDataChangeAt: NOW,
      intervalHours: 24,
      now: NOW
    };
    expect(planBackupReminders({ enabled: false, configured: true, ...args })).toEqual([]);
    expect(planBackupReminders({ enabled: true, configured: false, ...args })).toEqual([]);
  });
});

describe('isBackupReminderId', () => {
  it('knows the two fixed ids and nothing else', () => {
    expect(isBackupReminderId(BACKUP_REMINDER_IDS[0])).toBe(true);
    expect(isBackupReminderId(BACKUP_REMINDER_IDS[1])).toBe(true);
    expect(isBackupReminderId(1)).toBe(false);
    expect(isBackupReminderId(841_003)).toBe(false);
  });
});

describe('capacitorReminderScheduler', () => {
  function makePlugin(display = 'granted') {
    return {
      checkPermissions: vi.fn(async () => ({ display })),
      requestPermissions: vi.fn(async () => ({ display })),
      cancel: vi.fn(async () => undefined),
      schedule: vi.fn(async () => ({}))
    };
  }

  it("cancels only its own two ids, never the app's other notifications", async () => {
    const LocalNotifications = makePlugin();
    await capacitorReminderScheduler({ LocalNotifications }).cancel();
    expect(LocalNotifications.cancel).toHaveBeenCalledWith({
      notifications: [{ id: BACKUP_REMINDER_IDS[0] }, { id: BACKUP_REMINDER_IDS[1] }]
    });
  });

  it('schedules the plan with the static copy only', async () => {
    const LocalNotifications = makePlugin();
    await capacitorReminderScheduler({ LocalNotifications }).schedule(
      [{ id: BACKUP_REMINDER_IDS[0], at: NOW + HOUR }],
      'Title',
      'Body'
    );
    expect(LocalNotifications.schedule).toHaveBeenCalledWith({
      notifications: [
        {
          id: BACKUP_REMINDER_IDS[0],
          title: 'Title',
          body: 'Body',
          schedule: { at: new Date(NOW + HOUR), allowWhileIdle: true }
        }
      ]
    });
  });

  it('reads "prompt-with-rationale" as not decided yet', async () => {
    const LocalNotifications = makePlugin('prompt-with-rationale');
    const scheduler = capacitorReminderScheduler({ LocalNotifications });
    await expect(scheduler.permission()).resolves.toBe('prompt');
    await expect(scheduler.requestPermission()).resolves.toBe('prompt');
  });
});

describe('desktopReminderScheduler', () => {
  it('hands the shell the times in plan order and the copy', async () => {
    const shell = {
      getDesktopNotificationPermission: vi.fn(async () => 'granted' as const),
      requestDesktopNotificationPermission: vi.fn(async () => 'granted' as const),
      cancelDesktopBackupReminders: vi.fn(async () => undefined),
      scheduleDesktopBackupReminders: vi.fn(async () => undefined)
    };
    await desktopReminderScheduler(shell).schedule(
      [
        { id: BACKUP_REMINDER_IDS[0], at: 10 },
        { id: BACKUP_REMINDER_IDS[1], at: 20 }
      ],
      'Title',
      'Body'
    );
    expect(shell.scheduleDesktopBackupReminders).toHaveBeenCalledWith([10, 20], 'Title', 'Body');
  });
});

describe('createBackupReminders', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  function makeScheduler(permission: 'granted' | 'denied' | 'prompt' = 'granted') {
    return {
      permission: vi.fn(async () => permission),
      requestPermission: vi.fn(async () => 'granted' as const),
      cancel: vi.fn(async () => undefined),
      schedule: vi.fn(async () => undefined)
    } satisfies ReminderScheduler;
  }

  function makeReminders(
    scheduler: ReminderScheduler,
    overrides: { enabled?: boolean; folderBookmark?: string; lastDataChangeAt?: string | null } = {}
  ) {
    return createBackupReminders({
      loadScheduler: async () => scheduler,
      loadConfig: () => ({
        enabled: overrides.enabled ?? true,
        intervalHours: 24,
        retention: { daily: 7, weekly: 4, monthly: 3 },
        folderBookmark: 'folderBookmark' in overrides ? overrides.folderBookmark : 'bookmark'
      }),
      loadState: () => ({ lastBackupAt: null, lastError: null }),
      getLastDataChangeAt: async () =>
        'lastDataChangeAt' in overrides
          ? (overrides.lastDataChangeAt ?? null)
          : new Date().toISOString(),
      texts: async () => ({ title: 'Automatic backup is due', body: 'Open the app' }),
      logger
    });
  }

  it('replaces the pending reminders with the static copy while something is unbacked', async () => {
    const scheduler = makeScheduler();
    await makeReminders(scheduler).sync();
    expect(scheduler.cancel).toHaveBeenCalledOnce();
    expect(scheduler.schedule).toHaveBeenCalledOnce();
    const [plan, title, body] = scheduler.schedule.mock.calls[0] as unknown as [
      Array<{ id: number }>,
      string,
      string
    ];
    expect(plan.map((p) => p.id)).toEqual([...BACKUP_REMINDER_IDS]);
    expect(title).toBe('Automatic backup is due');
    expect(body).toBe('Open the app');
  });

  it('only cancels when backup is off, no folder is picked or there is no data', async () => {
    for (const overrides of [
      { enabled: false },
      { folderBookmark: undefined },
      { lastDataChangeAt: null }
    ]) {
      const scheduler = makeScheduler();
      await makeReminders(scheduler, overrides).sync();
      expect(scheduler.cancel).toHaveBeenCalledOnce();
      expect(scheduler.schedule).not.toHaveBeenCalled();
    }
  });

  it('plans nothing without the notification permission', async () => {
    const scheduler = makeScheduler('denied');
    await makeReminders(scheduler).sync();
    expect(scheduler.schedule).not.toHaveBeenCalled();
  });

  it('never throws out of sync or cancel', async () => {
    const scheduler = makeScheduler();
    scheduler.cancel.mockRejectedValue(new Error('bridge down'));
    const reminders = makeReminders(scheduler);
    await expect(reminders.sync()).resolves.toBeUndefined();
    await expect(reminders.cancel()).resolves.toBeUndefined();
  });

  it('asks for the permission only while it is undecided', async () => {
    const undecided = makeScheduler('prompt');
    await expect(makeReminders(undecided).ensurePermission()).resolves.toBe(true);
    expect(undecided.requestPermission).toHaveBeenCalledOnce();

    const denied = makeScheduler('denied');
    await expect(makeReminders(denied).ensurePermission()).resolves.toBe(false);
    expect(denied.requestPermission).not.toHaveBeenCalled();
  });

  it('reports "unsupported" when the scheduler cannot be reached', async () => {
    const reminders = createBackupReminders({
      loadScheduler: async () => {
        throw new Error('no bridge');
      },
      loadConfig: () => ({
        enabled: true,
        intervalHours: 24,
        retention: { daily: 7, weekly: 4, monthly: 3 }
      }),
      loadState: () => ({ lastBackupAt: null, lastError: null }),
      getLastDataChangeAt: async () => null,
      texts: async () => ({ title: 't', body: 'b' }),
      logger
    });
    await expect(reminders.getPermission()).resolves.toBe('unsupported');
    await expect(reminders.ensurePermission()).resolves.toBe(false);
  });
});
