import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskEncryptedBooleans } from '@reborn/types';

/**
 * The dated views (Today, Overdue, Upcoming) and the due date sort read a due
 * date without a time as a calendar day. West of UTC they used to read the
 * stored midnight UTC with the local clock: a task due today was missing from
 * Today, listed in Overdue, and sorted before the evening of the day before.
 */

vi.mock('@reborn/storage', () => ({
	taskStore: { getAll: vi.fn<() => Promise<TaskEncryptedBooleans[]>>(async () => []) }
}));

vi.mock('@reborn/crypto', () => ({
	cryptoManager: {
		isInitialized: vi.fn(() => true),
		decryptText: vi.fn(async (ciphertext: string) => ciphertext),
		decryptObject: vi.fn(async () => ({}))
	}
}));

import { taskIndex, type TaskIndexEntry } from './task-title-index.svelte';

const SYSTEM_TZ = process.env.TZ;

function entry(overrides: Partial<TaskIndexEntry>): TaskIndexEntry {
	return {
		title: 'Task',
		listId: 'list-1',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		isCompleted: false,
		isStarred: false,
		isDeleted: false,
		deletedAt: null,
		dueDate: null,
		hasTime: false,
		isRecurring: false,
		isTemplate: false,
		completedAt: null,
		completedOccurrencesCount: 0,
		position: 0,
		parentTaskId: null,
		...overrides
	};
}

const idsOf = (section: 'today' | 'overdue' | 'upcoming') =>
	taskIndex
		.getFiltered({ section })
		.items.map((item) => item.id)
		.sort();

describe.each(['America/Los_Angeles', 'America/New_York', 'Europe/Warsaw', 'Pacific/Kiritimati'])(
	'dated views in %s',
	(zone) => {
		beforeEach(() => {
			process.env.TZ = zone;
			vi.useFakeTimers();
			vi.setSystemTime(new Date(2026, 11, 30, 10, 0));
			taskIndex.clear();
			taskIndex.update('day-before', entry({ dueDate: '2026-12-29T00:00:00.000Z' }));
			taskIndex.update('day', entry({ dueDate: '2026-12-30T00:00:00.000Z' }));
			taskIndex.update('day-after', entry({ dueDate: '2026-12-31T00:00:00.000Z' }));
			taskIndex.update(
				'evening-before',
				entry({ dueDate: new Date(2026, 11, 29, 22, 0).toISOString(), hasTime: true })
			);
			taskIndex.update(
				'evening',
				entry({ dueDate: new Date(2026, 11, 30, 18, 0).toISOString(), hasTime: true })
			);
		});

		afterEach(() => {
			taskIndex.clear();
			vi.useRealTimers();
			if (SYSTEM_TZ === undefined) delete process.env.TZ;
			else process.env.TZ = SYSTEM_TZ;
		});

		it('put a task in the view of its own day', () => {
			expect(idsOf('today')).toEqual(['day', 'evening']);
			expect(idsOf('overdue')).toEqual(['day-before', 'evening-before']);
			expect(idsOf('upcoming')).toEqual(['day', 'day-after', 'evening']);
		});

		it('list a task in Overdue once its time has passed, and keep it in Today', () => {
			vi.setSystemTime(new Date(2026, 11, 30, 19, 0));
			expect(idsOf('overdue')).toEqual(['day-before', 'evening', 'evening-before']);
			expect(idsOf('today')).toEqual(['day', 'evening']);
		});

		it('sort a day without a time before the times of that day', () => {
			const order = taskIndex
				.getFiltered({ sortBy: 'due_date', sortDirection: 'asc' })
				.items.map((item) => item.id);
			expect(order).toEqual(['day-before', 'evening-before', 'day', 'evening', 'day-after']);
		});
	}
);
