import { describe, it, expect } from 'vitest';
import { createSerialQueue } from './serial-queue';

function deferred() {
	let resolve!: () => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<void>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe('createSerialQueue', () => {
	it('does not start a job before the previous one has finished', async () => {
		const enqueue = createSerialQueue();
		const first = deferred();
		const events: string[] = [];

		const a = enqueue(async () => {
			events.push('a:start');
			await first.promise;
			events.push('a:end');
		});
		const b = enqueue(async () => {
			events.push('b:start');
		});

		await Promise.resolve();
		await Promise.resolve();
		expect(events).toEqual(['a:start']);

		first.resolve();
		await Promise.all([a, b]);
		expect(events).toEqual(['a:start', 'a:end', 'b:start']);
	});

	it('gives each job the state the previous one wrote', async () => {
		// The shape of the subtask case: read the highest position, wait, write
		// the next one. Overlapping runs would all read the same value.
		const enqueue = createSerialQueue();
		const positions: number[] = [];
		const add = async () => {
			const max = positions.reduce((m, p) => Math.max(m, p), 0);
			await new Promise((resolve) => setTimeout(resolve, 5));
			positions.push(max + 1000);
		};

		await Promise.all([enqueue(add), enqueue(add), enqueue(add)]);
		expect(positions).toEqual([1000, 2000, 3000]);
	});

	it('keeps running after a job that rejects', async () => {
		const enqueue = createSerialQueue();
		const events: string[] = [];

		const failing = enqueue(async () => {
			throw new Error('save failed');
		});
		const next = enqueue(async () => {
			events.push('next');
		});

		await expect(failing).rejects.toThrow('save failed');
		await next;
		expect(events).toEqual(['next']);
	});

	it('runs a job added after the queue went idle', async () => {
		const enqueue = createSerialQueue();
		const events: string[] = [];

		await enqueue(async () => {
			events.push('one');
		});
		await enqueue(async () => {
			events.push('two');
		});
		expect(events).toEqual(['one', 'two']);
	});
});
