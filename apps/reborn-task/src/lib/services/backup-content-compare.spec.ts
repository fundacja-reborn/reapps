import { describe, it, expect } from 'vitest';
import {
	sameListContent,
	sameSubtaskContent,
	sameTaskContent,
	type ComparableTask
} from './backup-content-compare';

const task = (over: Partial<ComparableTask> = {}): ComparableTask => ({
	title: 'Buy milk',
	is_completed: false,
	is_starred: false,
	is_template: false,
	position: 10000,
	...over
});

describe('sameTaskContent', () => {
	it('two spellings of "nothing" are the same', () => {
		// The backup file drops empty fields; the device copy holds null / false / 0.
		const fromFile = task();
		const onDevice = task({
			description: null,
			recurrence_rule: undefined,
			parent_task_id: null,
			is_template: 0,
			is_recurring: false,
			due_date: null,
			has_time: false,
			completed_at: null,
			reminder_date: null,
			next_occurrence_date: null,
			recurrence_base_date: null,
			completed_occurrences_count: 0
		});
		expect(sameTaskContent(fromFile, onDevice)).toBe(true);
	});

	it.each([
		['title', { title: 'Buy oat milk' }],
		['description', { description: 'two cartons' }],
		['done', { is_completed: true }],
		['star', { is_starred: true }],
		['due date', { due_date: '2026-12-31' }],
		['time of day', { due_date: '2026-12-31T10:00:00.000Z', has_time: true }],
		['reminder', { reminder_date: '2026-12-30T09:00:00.000Z' }],
		['recurrence', { is_recurring: true, recurrence_rule: 'FREQ=DAILY' }],
		['place in the order', { position: 20000 }],
		['parent', { parent_task_id: 'p1' }],
		['completed occurrences', { completed_occurrences_count: 3 }]
	] as const)('a different %s is a different task', (_name, change) => {
		expect(sameTaskContent(task(), task(change))).toBe(false);
	});

	it('a fired reminder alone is not a change', () => {
		// `notification_sent` is not part of the comparison at all.
		const a = { ...task(), notification_sent: false };
		const b = { ...task(), notification_sent: true };
		expect(sameTaskContent(a, b)).toBe(true);
	});
});

describe('sameListContent', () => {
	it('compares name, looks and order', () => {
		const list = { name: 'Shopping', color: '#FF0000', icon: 'cart', order_index: 1 };
		expect(sameListContent(list, { ...list })).toBe(true);
		expect(sameListContent(list, { ...list, name: 'Groceries' })).toBe(false);
		expect(sameListContent(list, { ...list, color: '#00FF00' })).toBe(false);
		expect(sameListContent(list, { ...list, icon: 'bag' })).toBe(false);
		expect(sameListContent(list, { ...list, order_index: 2 })).toBe(false);
	});

	it('no colour and no icon read the same however they are spelled', () => {
		expect(
			sameListContent(
				{ name: 'Shopping', order_index: 0 },
				{ name: 'Shopping', color: null, icon: undefined, order_index: 0 }
			)
		).toBe(true);
	});

	it('which list is the default one is not part of it', () => {
		const a = { name: 'Shopping', order_index: 0, is_default: true };
		const b = { name: 'Shopping', order_index: 0, is_default: false };
		expect(sameListContent(a, b)).toBe(true);
	});
});

describe('sameSubtaskContent', () => {
	it('compares the text, the tick and the order', () => {
		const sub = { title: 'Oat', is_completed: false, position: 1000 };
		expect(sameSubtaskContent(sub, { ...sub })).toBe(true);
		expect(sameSubtaskContent(sub, { ...sub, title: 'Soy' })).toBe(false);
		expect(sameSubtaskContent(sub, { ...sub, is_completed: true })).toBe(false);
		expect(sameSubtaskContent(sub, { ...sub, position: 2000 })).toBe(false);
	});
});
