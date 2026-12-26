import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: the "add subtask" field lost focus after every subtask.
 *
 * AddSubtask keeps the cursor in its field after Enter so several subtasks can
 * be typed in a row. SubtaskList passed `disabled={disabled || isLoading}` to
 * it, so the field was disabled for the time of the save: a disabled field
 * loses focus, and AddSubtask's blur handler then folds the empty field back
 * into the "add" button. Every further subtask needed a click first, and
 * anything typed during the save was lost.
 *
 * The field now stays enabled and the adds are queued (serial-queue.spec.ts
 * covers the queue). Mounting the components needs IndexedDB, cryptoManager
 * and $app, so this pins the wiring in the source.
 */
const dir = resolve(__dirname, 'components/subtasks');
const list = readFileSync(resolve(dir, 'SubtaskList.svelte'), 'utf-8');
const field = readFileSync(resolve(dir, 'AddSubtask.svelte'), 'utf-8');

describe('re/task subtasks - the add field keeps focus (regression)', () => {
	it('SubtaskList does not disable the field while a subtask is being saved', () => {
		const start = list.indexOf('<AddSubtask');
		expect(start).toBeGreaterThan(-1);
		const tag = list.slice(start, list.indexOf('/>', start));

		expect(tag).not.toMatch(/isLoading/);
		// The task-level switch (a completed or deleted task) still applies.
		expect(tag).toMatch(/\{disabled\}/);
	});

	it('adds go through the serial queue, not straight into createSubtask', () => {
		expect(list).toMatch(/const enqueueAdd = createSerialQueue\(\);/);

		const start = list.indexOf('function handleAddSubtask');
		expect(start).toBeGreaterThan(-1);
		const handler = list.slice(start, list.indexOf('}', start));
		expect(handler).toMatch(/return enqueueAdd\(\(\) => addSubtask\(title\)\);/);
		expect(handler).not.toMatch(/createSubtask/);

		const tag = list.slice(list.indexOf('<AddSubtask'));
		expect(tag).toMatch(/onAdd=\{handleAddSubtask\}/);
	});

	it('a failed add is handled where it happens, so it never rejects into the field', () => {
		const start = list.indexOf('async function addSubtask');
		expect(start).toBeGreaterThan(-1);
		const body = list.slice(start, list.indexOf('async function handleToggleComplete'));

		expect(body).toMatch(/try\s*\{/);
		expect(body).toMatch(/\}\s*catch\s*\(/);
		expect(body).toMatch(/toastStore\.error\(/);
	});

	it('AddSubtask clears the field and puts the cursor back after an add', () => {
		const start = field.indexOf('function handleAdd()');
		expect(start).toBeGreaterThan(-1);
		const body = field.slice(start, field.indexOf('function handleKeydown'));

		expect(body).toMatch(/newSubtaskTitle = '';/);
		expect(body).toMatch(/textareaEl\.focus\(\)/);
	});
});
