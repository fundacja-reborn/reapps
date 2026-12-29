import { describe, it, expect, beforeEach, vi } from 'vitest';
import type {
	ListEncrypted,
	SubtaskStoredLocal,
	TaskEncryptedBooleans,
	TaskSensitiveMetadata
} from '@reborn/types';

// ── Integration test: restoring a re/task backup ───────────────────────────
// Runs the REAL export (buildPortableBackup) and the REAL import (analyzeText
// + apply: prepare -> dry run -> write) against in-memory stores and an
// account-scoped fake cipher (no IndexedDB / WebCrypto in vitest). What it pins:
//  - a backup of this account restores in place and is idempotent,
//  - the preview's numbers are the import's numbers,
//  - what goes into the sync queue for each outcome,
//  - a backup of another account is added as new, every time.
// The same scenarios run without an account: the import does not depend on
// the server, only on what the queue holds afterwards (see operation-queue.spec).

const state = vi.hoisted(() => ({
	/** Which account's key is "loaded": ciphertext is tagged with it. */
	account: 'A',
	userId: '00000000-0000-4000-8000-00000000000a',
	lists: new Map<string, Record<string, unknown>>(),
	tasks: new Map<string, Record<string, unknown>>(),
	subtasks: new Map<string, Record<string, unknown>>(),
	/** Every store write, in order. */
	saves: [] as string[],
	/** Every queued sync operation, in order. */
	ops: [] as Array<{
		type: string;
		entityType: string;
		entityId: string;
		data: Record<string, unknown>;
	}>,
	pulls: 0,
	syncSoon: 0,
	/** What the title index reports (the tasks an added task can double). */
	index: new Map<
		string,
		{ title: string; listId: string; isDeleted: boolean; isTemplate: boolean }
	>()
}));

vi.mock('@reborn/storage', () => {
	const table = (rows: Map<string, Record<string, unknown>>, name: string) => ({
		get: async (id: string) => rows.get(id),
		getAll: async () => [...rows.values()],
		save: async (row: Record<string, unknown>) => {
			rows.set(row.id as string, { ...row });
			state.saves.push(`${name}:${row.id as string}`);
		}
	});
	return {
		listStore: table(state.lists, 'list'),
		taskStore: table(state.tasks, 'task'),
		subtaskStore: table(state.subtasks, 'subtask'),
		addOperation: async (op: (typeof state.ops)[number]) => {
			state.ops.push({ ...op });
			return `op-${state.ops.length}`;
		}
	};
});

vi.mock('@reborn/crypto', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@reborn/crypto')>();
	// Account-scoped fake cipher: another account's ciphertext throws on
	// decrypt, like AES-GCM under the wrong master key.
	const wrap = (plain: string) => `${state.account}::${encodeURIComponent(plain)}`;
	const unwrap = (ciphertext: string) => {
		const prefix = `${state.account}::`;
		if (typeof ciphertext !== 'string' || !ciphertext.startsWith(prefix)) {
			throw new Error('decrypt failed: wrong key');
		}
		return decodeURIComponent(ciphertext.slice(prefix.length));
	};
	return {
		...actual,
		cryptoManager: {
			isInitialized: () => true,
			encryptText: async (plain: string) => wrap(plain),
			decryptText: async (ciphertext: string) => unwrap(ciphertext),
			encryptObject: async (value: unknown) => wrap(JSON.stringify(value)),
			decryptObject: async (ciphertext: string) => JSON.parse(unwrap(ciphertext))
		},
		// Password envelope stand-in: readable with the right password only.
		encryptWithPassword: async (text: string, password: string) => ({
			salt: 'salt',
			iv: 'iv',
			data: JSON.stringify({ password, text })
		}),
		decryptWithPasswordOrPhrase: async (envelope: { data: string }, password: string) => {
			const inner = JSON.parse(envelope.data) as { password: string; text: string };
			if (inner.password !== password) throw new Error('wrong password');
			return inner.text;
		}
	};
});

vi.mock('$lib/stores/auth.store', async () => {
	const { readable } = await import('svelte/store');
	return {
		user: readable(null, (set) => {
			set({ id: state.userId } as never);
		})
	};
});

vi.mock('$lib/stores/i18n.store', async () => {
	const { readable } = await import('svelte/store');
	return { t: readable((key: string) => key) };
});

vi.mock('$lib/stores/task-counts.store', () => ({
	taskCounts: { refresh: async () => {} }
}));

vi.mock('$lib/utils/download', () => ({ downloadBlob: async () => {} }));

vi.mock('./task-title-index.svelte', () => ({
	taskIndex: {
		build: async () => {},
		rebuild: async () => {},
		getAll: () => [...state.index.entries()].map(([id, entry]) => ({ id, title: entry.title })),
		get: (id: string) => state.index.get(id)
	}
}));

vi.mock('./sync.service', () => ({
	syncService: {
		periodicSync: async () => {
			state.pulls++;
		},
		scheduleSyncSoon: () => {
			state.syncSoon++;
		}
	}
}));

import { dataExportService } from './data-export.service';
import { dataImportService } from './data-import.service';
import { countBackupChanges } from '@reborn/utils';

const PHRASE = 'correct horse battery staple';
const T0 = '2026-12-01T08:00:00.000Z';
const LATER = '2026-12-20T08:00:00.000Z';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LIST_INBOX = id(1);
const LIST_SHOP = id(2);
const TASK_MILK = id(100);
const TASK_BREAD = id(101);
const TASK_CALL = id(102);
const SUB_OAT = id(200);
const SUB_SOY = id(201);

const enc = (plain: string) => `${state.account}::${encodeURIComponent(plain)}`;
const dec = (ciphertext: unknown) => {
	const text = String(ciphertext);
	return decodeURIComponent(text.slice(text.indexOf('::') + 2));
};

function seedList(lid: string, name: string, extra: Partial<ListEncrypted> = {}): void {
	const row: ListEncrypted = {
		id: lid,
		user_id: state.userId,
		name_encrypted: enc(name),
		order_index: 0,
		is_default: false,
		created_at: T0,
		updated_at: T0,
		deleted_at: null,
		sync_status: 'synced',
		sync_version: 1,
		...extra
	};
	state.lists.set(lid, row as unknown as Record<string, unknown>);
}

function seedTask(
	tid: string,
	listId: string,
	title: string,
	meta: Partial<TaskSensitiveMetadata> = {}
): void {
	const metadata: TaskSensitiveMetadata = {
		is_completed: false,
		is_starred: false,
		is_recurring: false,
		due_date: null,
		...meta
	};
	const row = {
		id: tid,
		user_id: state.userId,
		task_list_id: listId,
		title_encrypted: enc(title),
		metadata_encrypted: enc(JSON.stringify(metadata)),
		is_template: false,
		position: 10000,
		is_completed: metadata.is_completed,
		is_starred: metadata.is_starred,
		due_date: metadata.due_date ?? null,
		created_at: T0,
		updated_at: T0,
		deleted_at: null,
		sync_status: 'synced',
		sync_version: 2
	} as unknown as TaskEncryptedBooleans;
	state.tasks.set(tid, row as unknown as Record<string, unknown>);
}

function seedSubtask(sid: string, taskId: string, title: string): void {
	const row = {
		id: sid,
		user_id: state.userId,
		task_id: taskId,
		name_encrypted: enc(title),
		metadata_encrypted: enc(JSON.stringify({ is_completed: false })),
		position: 1000,
		is_completed: 0,
		created_at: T0,
		updated_at: T0,
		deleted_at: null,
		sync_status: 'synced',
		sync_version: 1
	} as unknown as SubtaskStoredLocal;
	state.subtasks.set(sid, row as unknown as Record<string, unknown>);
}

/** Two lists, three tasks, two subtasks - then a portable backup of it all. */
async function seedAndBackUp(): Promise<string> {
	seedList(LIST_INBOX, 'My tasks', { is_default: true });
	seedList(LIST_SHOP, 'Shopping', { order_index: 1 });
	seedTask(TASK_MILK, LIST_SHOP, 'Milk');
	seedTask(TASK_BREAD, LIST_SHOP, 'Bread');
	seedTask(TASK_CALL, LIST_INBOX, 'Call the bank');
	seedSubtask(SUB_OAT, TASK_MILK, 'Oat');
	seedSubtask(SUB_SOY, TASK_MILK, 'Soy');
	const { blob } = await dataExportService.buildPortableBackup(PHRASE);
	return blob.text();
}

const task = (tid: string) => state.tasks.get(tid) as unknown as TaskEncryptedBooleans | undefined;
const edit = (rows: Map<string, Record<string, unknown>>, rid: string, change: object) =>
	rows.set(rid, { ...rows.get(rid)!, ...change });
const opsOf = (entityId: string) => state.ops.filter((op) => op.entityId === entityId);

function clearLog(): void {
	state.saves.length = 0;
	state.ops.length = 0;
}

/** Switch to a different account (or another device's profile) with nothing on it. */
function switchToAccountB(): void {
	state.account = 'B';
	state.userId = '00000000-0000-4000-8000-00000000000b';
	state.lists.clear();
	state.tasks.clear();
	state.subtasks.clear();
	state.index.clear();
}

beforeEach(() => {
	state.account = 'A';
	state.userId = '00000000-0000-4000-8000-00000000000a';
	state.lists.clear();
	state.tasks.clear();
	state.subtasks.clear();
	state.index.clear();
	state.pulls = 0;
	state.syncSoon = 0;
	clearLog();
});

describe('restoring a backup of this account', () => {
	it('importing it over the same data changes nothing', async () => {
		const raw = await seedAndBackUp();
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);

		expect(plan.ownership).toBe('same');
		expect(countBackupChanges(plan.counts.keep)).toBe(0);
		expect(plan.counts.keep.unchanged).toBe(7);
		expect(plan.counts.keep.newerLocal).toBe(0);
		expect(plan.invalid).toBe(0);
		// The preview writes nothing and queues nothing.
		expect(state.saves).toEqual([]);
		expect(state.ops).toEqual([]);

		const result = await plan.apply();

		expect(state.saves).toEqual([]);
		expect(state.ops).toEqual([]);
		expect(result).toMatchObject({
			listsImported: 0,
			tasksImported: 0,
			subtasksImported: 0,
			skipped: 7,
			errors: []
		});
	});

	it('brings back a task from the trash and one deleted for good; a second import is a no-op', async () => {
		const raw = await seedAndBackUp();
		// "Bread" went to the trash (which bumps its time)...
		edit(state.tasks, TASK_BREAD, { deleted_at: LATER, updated_at: LATER });
		// ...and "Milk" was deleted for good: the row is gone, its subtasks are
		// left behind on the device (the server removed them with the task).
		state.tasks.delete(TASK_MILK);
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);

		expect(plan.ownership).toBe('same');
		expect(plan.counts.keep.added).toEqual({ lists: 0, tasks: 1, subtasks: 0 });
		expect(plan.counts.keep.restoredFromTrash).toBe(1);
		expect(plan.counts.keep.unchanged).toBe(5);
		expect(state.saves).toEqual([]);

		const result = await plan.apply();

		expect(result.tasksImported).toBe(2);
		expect(result.restoredFromTrash).toBe(1);
		// The numbers of the preview are the numbers of the import.
		expect(result.listsImported + result.tasksImported + result.subtasksImported).toBe(
			countBackupChanges(plan.counts.keep)
		);
		// Same ids, nothing doubled.
		expect(state.tasks.size).toBe(3);
		expect(task(TASK_BREAD)!.deleted_at).toBeNull();
		expect(dec(task(TASK_MILK)!.title_encrypted)).toBe('Milk');
		expect(task(TASK_MILK)!.task_list_id).toBe(LIST_SHOP);
		expect(task(TASK_CALL)!.sync_status).toBe('synced');

		// What the server is told: the trashed task is updated out of the trash,
		// the missing one is created, and its subtasks are sent again.
		expect(opsOf(TASK_BREAD).map((op) => op.type)).toEqual(['update']);
		expect(opsOf(TASK_BREAD)[0].data.deleted_at).toBeNull();
		expect(opsOf(TASK_MILK).map((op) => op.type)).toEqual(['create']);
		expect(opsOf(SUB_OAT).map((op) => op.type)).toEqual(['create']);
		expect(opsOf(SUB_SOY).map((op) => op.type)).toEqual(['create']);
		// The task goes before its subtasks.
		expect(state.ops.findIndex((op) => op.entityId === TASK_MILK)).toBeLessThan(
			state.ops.findIndex((op) => op.entityId === SUB_OAT)
		);
		// No shadow index leaves the device with an operation.
		for (const op of state.ops) {
			expect(op.data).not.toHaveProperty('is_completed');
			expect(op.data).not.toHaveProperty('is_starred');
			expect(op.data).not.toHaveProperty('due_date');
		}
		expect(state.syncSoon).toBe(1);

		// Second import of the same file: nothing to do, nothing written or queued.
		clearLog();
		const again = await dataImportService.analyzeText(raw, PHRASE);
		expect(countBackupChanges(again.counts.keep)).toBe(0);
		expect(again.counts.keep.newerLocal).toBe(0);
		await again.apply();
		expect(state.saves).toEqual([]);
		expect(state.ops).toEqual([]);
		expect(state.tasks.size).toBe(3);
	});

	it('keeps an edit made after the backup, and says how many there are', async () => {
		const raw = await seedAndBackUp();
		edit(state.tasks, TASK_CALL, {
			title_encrypted: enc('Call the bank today'),
			updated_at: LATER
		});
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);

		expect(plan.counts.keep.newerLocal).toBe(1);
		expect(plan.counts.keep.keptNewer).toBe(1);
		expect(countBackupChanges(plan.counts.keep)).toBe(0);
		// The other answer, computed in the same pass:
		expect(plan.counts.restore.replaced).toBe(1);

		await plan.apply();

		expect(state.saves).toEqual([]);
		expect(dec(task(TASK_CALL)!.title_encrypted)).toBe('Call the bank today');
	});

	it('restores the backup version of such an edit when asked to', async () => {
		const raw = await seedAndBackUp();
		edit(state.tasks, TASK_CALL, {
			title_encrypted: enc('ruined by mistake'),
			metadata_encrypted: enc(JSON.stringify({ is_completed: true, is_starred: false })),
			is_completed: true,
			updated_at: LATER
		});
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);
		const result = await plan.apply({ newerLocal: 'restore' });

		expect(state.saves).toEqual([`task:${TASK_CALL}`]);
		expect(result.tasksImported).toBe(plan.counts.restore.replaced);
		expect(dec(task(TASK_CALL)!.title_encrypted)).toBe('Call the bank');
		// Shadow indexes are rebuilt from the restored metadata.
		expect(task(TASK_CALL)!.is_completed).toBe(false);
		expect(opsOf(TASK_CALL).map((op) => op.type)).toEqual(['update']);

		// What was just restored is not "changed since" on the next import.
		const again = await dataImportService.analyzeText(raw, PHRASE);
		expect(again.counts.keep.newerLocal).toBe(0);
		expect(countBackupChanges(again.counts.restore)).toBe(0);
	});

	it('a task edited and then trashed comes back with its newer text', async () => {
		const raw = await seedAndBackUp();
		edit(state.tasks, TASK_BREAD, {
			title_encrypted: enc('Rye bread'),
			deleted_at: LATER,
			updated_at: LATER
		});

		const plan = await dataImportService.analyzeText(raw, PHRASE);
		expect(plan.counts.keep.restoredFromTrash).toBe(1);
		expect(plan.counts.keep.newerLocal).toBe(1);
		await plan.apply();

		expect(task(TASK_BREAD)!.deleted_at).toBeNull();
		expect(dec(task(TASK_BREAD)!.title_encrypted)).toBe('Rye bread');
	});

	it('a fired reminder or a re-saved task is not an edit', async () => {
		const raw = await seedAndBackUp();
		// Same content written again (new ciphertext in real life) with a newer
		// time, and the reminder bookkeeping flipped by the app.
		edit(state.tasks, TASK_CALL, {
			metadata_encrypted: enc(
				JSON.stringify({
					is_completed: false,
					is_starred: false,
					is_recurring: false,
					due_date: null,
					notification_sent: true
				})
			),
			updated_at: LATER
		});

		const plan = await dataImportService.analyzeText(raw, PHRASE);

		expect(plan.counts.keep.newerLocal).toBe(0);
		expect(plan.counts.keep.unchanged).toBe(7);
	});

	it('a list deleted with "move tasks" returns and its tasks go back to it', async () => {
		const raw = await seedAndBackUp();
		// The list is gone; its tasks were moved to the default list.
		state.lists.delete(LIST_SHOP);
		edit(state.tasks, TASK_MILK, { task_list_id: LIST_INBOX, updated_at: LATER });
		edit(state.tasks, TASK_BREAD, { task_list_id: LIST_INBOX, updated_at: LATER });
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);
		expect(plan.counts.keep.added.lists).toBe(1);
		expect(plan.counts.keep.relinked).toBe(2);
		expect(plan.counts.keep.newerLocal).toBe(0);
		const result = await plan.apply();

		expect(result.listsImported).toBe(1);
		expect(result.relinked).toBe(2);
		expect(result.tasksImported).toBe(0);
		expect(task(TASK_MILK)!.task_list_id).toBe(LIST_SHOP);
		expect(task(TASK_BREAD)!.task_list_id).toBe(LIST_SHOP);
		// The list is created before its tasks are moved back.
		expect(state.ops.map((op) => `${op.type}:${op.entityType}`)).toEqual([
			'create:task_list',
			'update:task',
			'update:task'
		]);
		// The returning list does not become a second default list.
		expect((state.lists.get(LIST_SHOP) as unknown as ListEncrypted).is_default).toBe(false);
	});

	it('a task moved by hand to a list that was there all along stays where it is', async () => {
		const raw = await seedAndBackUp();
		edit(state.tasks, TASK_MILK, { task_list_id: LIST_INBOX, updated_at: LATER });
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);
		expect(plan.counts.keep.relinked).toBe(0);
		expect(plan.counts.keep.keptNewer).toBe(1);
		await plan.apply();

		expect(task(TASK_MILK)!.task_list_id).toBe(LIST_INBOX);
		expect(state.ops).toEqual([]);
	});

	it('a subtask deleted on its own stays deleted', async () => {
		const raw = await seedAndBackUp();
		edit(state.subtasks, SUB_OAT, { deleted_at: LATER, updated_at: LATER });
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);
		expect(countBackupChanges(plan.counts.keep)).toBe(0);
		expect(countBackupChanges(plan.counts.restore)).toBe(0);
		await plan.apply({ newerLocal: 'restore' });

		expect(state.saves).toEqual([]);
		expect(state.ops).toEqual([]);
		expect(state.subtasks.get(SUB_OAT)!.deleted_at).toBe(LATER);
	});

	it('counts a task that comes back next to one written again under the same title', async () => {
		const raw = await seedAndBackUp();
		// "Milk" deleted for good and written again; "Bread" deleted for good only.
		state.tasks.delete(TASK_MILK);
		state.tasks.delete(TASK_BREAD);
		const milkAgain = id(300);
		seedTask(milkAgain, LIST_SHOP, 'milk');
		state.index.set(milkAgain, {
			title: 'milk',
			listId: LIST_SHOP,
			isDeleted: false,
			isTemplate: false
		});
		// A namesake in the trash or on another list is not a visible duplicate.
		state.index.set(id(301), {
			title: 'Bread',
			listId: LIST_SHOP,
			isDeleted: true,
			isTemplate: false
		});
		state.index.set(id(302), {
			title: 'Bread',
			listId: LIST_INBOX,
			isDeleted: false,
			isTemplate: false
		});
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);

		expect(plan.ownership).toBe('same');
		expect(plan.counts.keep.added).toEqual({ lists: 0, tasks: 2, subtasks: 0 });
		expect(plan.collisions).toEqual({ tasks: 1 });
		// The preview writes nothing.
		expect(state.saves).toEqual([]);

		await plan.apply();

		// Both stay: the same title does not mean the same task.
		expect(dec(task(TASK_MILK)!.title_encrypted)).toBe('Milk');
		expect(dec(task(milkAgain)!.title_encrypted)).toBe('milk');
	});

	it('counts no duplicates when nothing comes back next to a namesake', async () => {
		const raw = await seedAndBackUp();
		state.tasks.delete(TASK_MILK);
		// The index knows every task that is still there.
		state.index.set(TASK_BREAD, {
			title: 'Bread',
			listId: LIST_SHOP,
			isDeleted: false,
			isTemplate: false
		});
		state.index.set(TASK_CALL, {
			title: 'Call the bank',
			listId: LIST_INBOX,
			isDeleted: false,
			isTemplate: false
		});

		const plan = await dataImportService.analyzeText(raw, PHRASE);

		expect(plan.counts.keep.added.tasks).toBe(1);
		expect(plan.collisions).toEqual({ tasks: 0 });
	});

	it('is recognised on an empty device too: ids are kept', async () => {
		const raw = await seedAndBackUp();
		state.lists.clear();
		state.tasks.clear();
		state.subtasks.clear();
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);

		expect(plan.ownership).toBe('same');
		expect(plan.counts.keep.added).toEqual({ lists: 2, tasks: 3, subtasks: 2 });
		await plan.apply();
		expect([...state.tasks.keys()].sort()).toEqual([TASK_MILK, TASK_BREAD, TASK_CALL]);
		expect([...state.lists.keys()].sort()).toEqual([LIST_INBOX, LIST_SHOP]);
		// Parents first: lists, then tasks, then subtasks.
		expect(state.ops.map((op) => op.entityType)).toEqual([
			'task_list',
			'task_list',
			'task',
			'task',
			'task',
			'sub_task',
			'sub_task'
		]);
		expect(state.ops.every((op) => op.type === 'create')).toBe(true);
	});

	it('a backup made before the probe existed is recognised by a shared id', async () => {
		const raw = await seedAndBackUp();
		const envelope = JSON.parse(raw);
		const inner = JSON.parse(envelope.data);
		const payload = JSON.parse(inner.text);
		expect(typeof payload.account_probe).toBe('string');
		delete payload.account_probe;
		envelope.data = JSON.stringify({ ...inner, text: JSON.stringify(payload) });
		state.tasks.delete(TASK_CALL);

		const plan = await dataImportService.analyzeText(JSON.stringify(envelope), PHRASE);

		expect(plan.ownership).toBe('same');
		expect(plan.counts.keep.added.tasks).toBe(1);
		await plan.apply();
		expect(state.tasks.size).toBe(3);
		expect(state.tasks.has(TASK_CALL)).toBe(true);
	});

	it('brings the device up to date with the account before comparing', async () => {
		const raw = await seedAndBackUp();
		expect(state.pulls).toBe(0);
		await dataImportService.analyzeText(raw, PHRASE);
		expect(state.pulls).toBe(1);
	});

	it('rejects a wrong password before anything else happens', async () => {
		const raw = await seedAndBackUp();
		await expect(dataImportService.analyzeText(raw, 'not the phrase')).rejects.toThrow(
			'settings.import_export.import_invalid_password'
		);
		expect(state.pulls).toBe(0);
	});

	it('asks for the password of a portable backup', async () => {
		const raw = await seedAndBackUp();
		expect(dataImportService.isPortableEncryptedText(raw)).toBe(true);
		await expect(dataImportService.analyzeText(raw)).rejects.toThrow(
			'settings.import_export.import_password_required'
		);
	});
});

describe('the other file formats keep their ids too', () => {
	const encryptedFile = () =>
		JSON.stringify({
			version: '1.1',
			app: 'reborn-task',
			exportedAt: T0,
			encrypted: true,
			data: {
				lists: [...state.lists.values()],
				tasks: [...state.tasks.values()],
				subtasks: [...state.subtasks.values()]
			}
		});

	it('an account-key backup restores a trashed task in place', async () => {
		await seedAndBackUp();
		const raw = encryptedFile();
		edit(state.tasks, TASK_BREAD, { deleted_at: LATER, updated_at: LATER });
		clearLog();

		const plan = await dataImportService.analyzeText(raw);

		expect(plan.ownership).toBe('same');
		expect(plan.counts.keep.restoredFromTrash).toBe(1);
		expect(plan.counts.keep.unchanged).toBe(6);
		await plan.apply();
		expect(state.saves).toEqual([`task:${TASK_BREAD}`]);
		expect(task(TASK_BREAD)!.deleted_at).toBeNull();
		// Legacy shadow indexes in the file never reach the queue.
		expect(opsOf(TASK_BREAD)[0].data).not.toHaveProperty('is_completed');
	});

	it('an account-key backup counts a task that comes back next to a namesake', async () => {
		await seedAndBackUp();
		const raw = encryptedFile();
		state.tasks.delete(TASK_CALL);
		const callAgain = id(310);
		seedTask(callAgain, LIST_INBOX, 'Call the bank');
		state.index.set(callAgain, {
			title: 'Call the bank',
			listId: LIST_INBOX,
			isDeleted: false,
			isTemplate: false
		});

		const plan = await dataImportService.analyzeText(raw);

		expect(plan.ownership).toBe('same');
		expect(plan.counts.keep.added.tasks).toBe(1);
		expect(plan.collisions).toEqual({ tasks: 1 });
	});

	it('an account-key backup of another account is refused', async () => {
		await seedAndBackUp();
		const raw = encryptedFile();
		switchToAccountB();

		await expect(dataImportService.analyzeText(raw)).rejects.toThrow(
			'settings.import_export.import_cross_account_error'
		);
		expect(state.tasks.size).toBe(0);
	});
});

describe('importing a backup of another account', () => {
	it('adds everything under new ids and says so; a second import adds it all again', async () => {
		const raw = await seedAndBackUp();
		switchToAccountB();
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);

		expect(plan.ownership).toBe('foreign');
		expect(plan.counts.keep.added).toEqual({ lists: 2, tasks: 3, subtasks: 2 });
		expect(plan.merged).toEqual({ lists: 0 });
		expect(plan.collisions).toEqual({ tasks: 0 });

		await plan.apply();

		expect(state.tasks.size).toBe(3);
		// None of the source account's ids is reused (the server would refuse them).
		for (const sourceId of [TASK_MILK, TASK_BREAD, TASK_CALL]) {
			expect(state.tasks.has(sourceId)).toBe(false);
		}
		for (const sourceId of [LIST_INBOX, LIST_SHOP]) expect(state.lists.has(sourceId)).toBe(false);
		// Readable with account B's key, owned by B, and the links hold.
		const milk = [...state.tasks.values()].find((row) => dec(row.title_encrypted) === 'Milk')!;
		const shopping = [...state.lists.values()].find(
			(row) => dec(row.name_encrypted) === 'Shopping'
		)!;
		expect(milk.task_list_id).toBe(shopping.id);
		expect(milk.user_id).toBe(state.userId);
		expect(String(milk.title_encrypted).startsWith('B::')).toBe(true);
		expect([...state.subtasks.values()].every((row) => row.task_id === milk.id)).toBe(true);

		// The same file again is still foreign: it is added once more.
		const again = await dataImportService.analyzeText(raw, PHRASE);
		expect(again.ownership).toBe('foreign');
		await again.apply();
		expect(state.tasks.size).toBe(6);
	});

	it('merges a list of the same name, counts the doubled tasks and adds no second default list', async () => {
		const raw = await seedAndBackUp();
		switchToAccountB();
		// Account B has its own default list and a "shopping" list with "milk" on it.
		const bInbox = id(900);
		const bShop = id(901);
		const bMilk = id(902);
		seedList(bInbox, 'Inbox', { is_default: true });
		seedList(bShop, 'shopping');
		seedTask(bMilk, bShop, 'milk');
		state.index.set(bMilk, { title: 'milk', listId: bShop, isDeleted: false, isTemplate: false });
		clearLog();

		const plan = await dataImportService.analyzeText(raw, PHRASE);

		expect(plan.ownership).toBe('foreign');
		expect(plan.merged).toEqual({ lists: 1 });
		// "My tasks" is new; "Shopping" is merged and not written.
		expect(plan.counts.keep.added).toEqual({ lists: 1, tasks: 3, subtasks: 2 });
		// "Milk" lands next to B's "milk".
		expect(plan.collisions).toEqual({ tasks: 1 });

		await plan.apply();

		// B's list is untouched (name and case stay local).
		expect(state.saves).not.toContain(`list:${bShop}`);
		expect(dec(state.lists.get(bShop)!.name_encrypted)).toBe('shopping');
		const imported = [...state.tasks.values()].filter((row) => row.id !== bMilk);
		const milk = imported.find((row) => dec(row.title_encrypted) === 'Milk')!;
		const bread = imported.find((row) => dec(row.title_encrypted) === 'Bread')!;
		expect(milk.task_list_id).toBe(bShop);
		expect(bread.task_list_id).toBe(bShop);
		expect(dec(task(bMilk)!.title_encrypted)).toBe('milk');
		// Still exactly one default list: B's own.
		const defaults = [...state.lists.values()].filter((row) => row.is_default);
		expect(defaults.map((row) => row.id)).toEqual([bInbox]);
	});
});

describe('a file that holds deleted entries', () => {
	it('restores nothing with them and never moves anything to the trash', async () => {
		const raw = await seedAndBackUp();
		// An old or hand-made file: "Bread" is marked deleted in it.
		const envelope = JSON.parse(raw);
		const inner = JSON.parse(envelope.data);
		const payload = JSON.parse(inner.text);
		const bread = payload.data.tasks.find((entry: { id: string }) => entry.id === TASK_BREAD);
		bread.deleted_at = LATER;
		bread.updated_at = LATER;
		envelope.data = JSON.stringify({ ...inner, text: JSON.stringify(payload) });
		clearLog();

		const plan = await dataImportService.analyzeText(JSON.stringify(envelope), PHRASE);

		expect(countBackupChanges(plan.counts.keep)).toBe(0);
		expect(plan.counts.keep.unchanged).toBe(6);
		expect(plan.invalid).toBe(0);
		await plan.apply();
		expect(state.saves).toEqual([]);
		expect(task(TASK_BREAD)!.deleted_at).toBeNull();
	});
});
