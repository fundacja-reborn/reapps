import { describe, expect, it, vi } from 'vitest';
import { createPendingTaskOpener, MAX_OPEN_TRIES } from './reminder-open';

/** A fake app: readiness and the open task page are set by the test. */
function app() {
	const state = { ready: false, current: null as string | null };
	const open = vi.fn();
	const opener = createPendingTaskOpener({
		canOpen: () => state.ready,
		currentTaskId: () => state.current,
		open
	});
	return { state, open, opener };
}

describe('createPendingTaskOpener', () => {
	it('opens right away when the app is ready', () => {
		const { state, open, opener } = app();
		state.ready = true;
		opener.request('t1');
		expect(open).toHaveBeenCalledWith('t1');
		state.current = 't1';
		opener.poke();
		expect(opener.pending).toBeNull();
	});

	it('waits for start-up when the click started the app', () => {
		const { state, open, opener } = app();
		opener.request('t1');
		opener.poke();
		expect(open).not.toHaveBeenCalled();
		expect(opener.pending).toBe('t1');
		state.ready = true;
		opener.poke();
		expect(open).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledWith('t1');
	});

	it('tries again after a lock screen interrupted the navigation', () => {
		const { state, open, opener } = app();
		state.ready = true;
		state.current = 'other';
		opener.request('t1');
		expect(open).toHaveBeenCalledTimes(1);
		// App Lock took over: the lock screen, then back where the user was.
		state.ready = false;
		state.current = null;
		opener.poke();
		state.ready = true;
		state.current = 'other';
		opener.poke();
		expect(open).toHaveBeenCalledTimes(2);
		state.current = 't1';
		opener.poke();
		expect(opener.pending).toBeNull();
	});

	it('gives up after a few navigations that never arrive', () => {
		const { state, open, opener } = app();
		state.ready = true;
		opener.request('t1');
		for (let i = 0; i < 10; i++) opener.poke();
		expect(open).toHaveBeenCalledTimes(MAX_OPEN_TRIES);
		expect(opener.pending).toBeNull();
	});

	it('does nothing when the task is open already', () => {
		const { state, open, opener } = app();
		state.ready = true;
		state.current = 't1';
		opener.request('t1');
		expect(open).not.toHaveBeenCalled();
		expect(opener.pending).toBeNull();
	});

	it('follows the latest click', () => {
		const { state, open, opener } = app();
		opener.request('t1');
		opener.request('t2');
		state.ready = true;
		opener.poke();
		expect(open).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledWith('t2');
	});
});
