import { describe, expect, it } from 'vitest';
import { reminderTaskId, sameOriginTarget } from './sw-push';

const ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';

describe('reminderTaskId', () => {
	it('returns the task id of a task_reminder push', () => {
		expect(reminderTaskId({ type: 'task_reminder', task_id: ID })).toBe(ID);
	});

	it('returns null for a task_reminder without a UUID task id', () => {
		expect(reminderTaskId({ type: 'task_reminder' })).toBeNull();
		expect(reminderTaskId({ type: 'task_reminder', task_id: 42 })).toBeNull();
		expect(reminderTaskId({ type: 'task_reminder', task_id: '../../settings' })).toBeNull();
		expect(reminderTaskId({ type: 'task_reminder', task_id: `${ID}/x` })).toBeNull();
	});

	it('returns null for any other payload, text and links included', () => {
		expect(reminderTaskId({ title: 'Hi', body: 'text', url: 'https://evil.example' })).toBeNull();
		expect(reminderTaskId({ type: 'other', task_id: ID })).toBeNull();
		expect(reminderTaskId('task_reminder')).toBeNull();
		expect(reminderTaskId(null)).toBeNull();
		expect(reminderTaskId(undefined)).toBeNull();
	});
});

describe('sameOriginTarget', () => {
	const ORIGIN = 'https://reapps.eu';
	const HOME = '/task/';

	it('keeps a path or URL on the app origin', () => {
		expect(sameOriginTarget(`/task/tasks/${ID}`, ORIGIN, HOME)).toBe(`${ORIGIN}/task/tasks/${ID}`);
		expect(sameOriginTarget(`${ORIGIN}/task/`, ORIGIN, HOME)).toBe(`${ORIGIN}/task/`);
	});

	it('falls back for another origin', () => {
		expect(sameOriginTarget('https://evil.example/login', ORIGIN, HOME)).toBe(HOME);
		expect(sameOriginTarget('//evil.example/login', ORIGIN, HOME)).toBe(HOME);
		expect(sameOriginTarget('http://reapps.eu/task/', ORIGIN, HOME)).toBe(HOME);
		expect(sameOriginTarget('javascript:alert(1)', ORIGIN, HOME)).toBe(HOME);
		expect(sameOriginTarget('data:text/html,x', ORIGIN, HOME)).toBe(HOME);
	});

	it('falls back for a missing or non-string URL', () => {
		expect(sameOriginTarget(undefined, ORIGIN, HOME)).toBe(HOME);
		expect(sameOriginTarget('', ORIGIN, HOME)).toBe(HOME);
		expect(sameOriginTarget({ href: ORIGIN }, ORIGIN, HOME)).toBe(HOME);
	});
});
