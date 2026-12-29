import { taskStore, listStore, subtaskStore, addOperation } from '@reborn/storage';
import {
	cryptoManager,
	decryptWithPasswordOrPhrase,
	isEncryptedDataReadable
} from '@reborn/crypto';
import {
	createLogger,
	decideBackupEntity,
	emptyBackupImportCounts,
	needsContentComparison,
	resolveBackupOwnership,
	tallyBackupDecision,
	type BackupDecision,
	type BackupEntityState,
	type BackupImportCounts,
	type BackupOwnership,
	type NewerLocalPolicy
} from '@reborn/utils';
import { schemas } from '@reborn/types';
import { get } from 'svelte/store';
import { user } from '$lib/stores/auth.store';
import { t } from '$lib/stores/i18n.store';
import { taskCounts } from '$lib/stores/task-counts.store';
import { taskIndex } from './task-title-index.svelte';
import { syncService } from './sync.service';
import {
	countTaskTitleCollisions,
	isAccountProbeReadable,
	remapPortableIds,
	type MergeTargetList
} from './portable-import-utils';
import {
	sameListContent,
	sameSubtaskContent,
	sameTaskContent,
	type ComparableList,
	type ComparableSubtask,
	type ComparableTask
} from './backup-content-compare';
import type {
	ExportData,
	ExportDataDecrypted,
	ExportDataEncrypted,
	PortableEncryptedExport
} from './data-export.service';
import type {
	ListEncrypted,
	TaskEncrypted,
	TaskEncryptedBooleans,
	TaskSensitiveMetadata,
	SubtaskEncrypted,
	SubtaskStoredLocal,
	SubtaskSensitiveMetadata
} from '@reborn/types';

const logger = createLogger('DataImportService');

/** Max import file size: 100 MB (aligned with per-user storage quota). */
const MAX_IMPORT_FILE_SIZE = 100 * 1024 * 1024;

/**
 * Normalize `null` → `undefined` for fields that are optional-but-not-nullable
 * downstream. Server (Prisma) and legacy local IDB records may carry `null` for
 * "no parent / no metadata"; the rest of the client code uses `undefined` as
 * the canonical absence marker. Without this, Zod's optional() rejects null
 * and otherwise-valid backups fail validation. Mirrors the helper of the same
 * name in reborn-notes export-import.service.ts.
 */
function normalizeNullToUndefined(
	raw: Record<string, unknown>,
	fields: readonly string[]
): Record<string, unknown> {
	const out = { ...raw };
	for (const field of fields) {
		if (out[field] === null) {
			out[field] = undefined;
		}
	}
	return out;
}

/** Optional-but-not-nullable fields per entity type. */
const LIST_OPTIONAL_FIELDS = ['metadata_encrypted', 'device_id'] as const;
const TASK_OPTIONAL_FIELDS = [
	'parent_task_id',
	'description_encrypted',
	'recurrence_rule_encrypted',
	'device_id'
] as const;
const SUBTASK_OPTIONAL_FIELDS = ['metadata_encrypted', 'device_id'] as const;

/**
 * The current account is authoritative for `user_id`; the value carried in the
 * file is irrelevant (we overwrite it on save anyway). Setting it before
 * `safeParse` lets legacy backups with null/missing/invalid user_id - produced
 * by older client builds or by a sync pull racing auth restoration - pass
 * Zod's `z.string().uuid()` check. Same behavior on cross-account imports:
 * ownership transfers to the importing user. See guideline 44.
 *
 * Returns the input unchanged for non-record inputs; the subsequent
 * `safeParse` will reject those with its own type error.
 */
function withUserId(raw: unknown, userId: string): unknown {
	if (typeof raw !== 'object' || raw === null) return raw;
	return { ...(raw as Record<string, unknown>), user_id: userId };
}

/**
 * Format a Zod safeParse failure into a single human-readable message.
 * `issues[0]?.message` on its own returns "Invalid input" with no field
 * context - useless for triage. Concatenating path + message per issue
 * makes the UI report actionable. Mirrors `formatZodIssues` in reborn-notes.
 */
function formatZodIssues(error: {
	issues: Array<{ path: PropertyKey[]; message: string }>;
}): string {
	return error.issues
		.map((i) => {
			const path = i.path.join('.');
			return path ? `${path}: ${i.message}` : i.message;
		})
		.join('; ');
}

/**
 * Whether an entry of the file is itself deleted. Exports leave such entries
 * out; a file that holds one anyway (an old or hand-made one) restores
 * nothing with it: an import brings data back, it never deletes.
 */
function isDeletedInFile(raw: unknown): boolean {
	return typeof raw === 'object' && raw !== null && !!(raw as { deleted_at?: unknown }).deleted_at;
}

/** An import error in the user's language (`settings.import_export.*`). */
function importError(key: string, values?: Record<string, string | number>): Error {
	return new Error(get(t)(`settings.import_export.${key}`, values ? { values } : undefined));
}

export interface ImportResult {
	/** Lists, tasks and subtasks written from the backup (added, updated, taken out of the trash). */
	listsImported: number;
	tasksImported: number;
	subtasksImported: number;
	/** Left as they are: the same as in the backup, or changed here since and kept. */
	skipped: number;
	/** Tasks taken out of the trash. A subset of `tasksImported`. */
	restoredFromTrash: number;
	/** Tasks put back on a list that returned with the import. Not part of `tasksImported`. */
	relinked: number;
	errors: string[];
}

/** The kinds of entity a re/task backup holds. */
export type TaskBackupKind = 'lists' | 'tasks' | 'subtasks';
const TASK_BACKUP_KINDS: readonly TaskBackupKind[] = ['lists', 'tasks', 'subtasks'];
/** Totals of a re/task backup import, per outcome. */
export type TaskBackupCounts = BackupImportCounts<TaskBackupKind>;

/** Totals of a backup import and the facts the preview needs, before anything is written. */
export interface TaskImportPlan {
	/** Made by this account or profile ('same': restored in place) or not ('foreign': added as new). */
	ownership: BackupOwnership;
	/**
	 * What the import does, for either answer to "what about items changed in
	 * the app after the backup was made": `keep` leaves them, `restore` takes
	 * the backup versions. `counts.keep.newerLocal` is how many such items there are.
	 */
	counts: Record<NewerLocalPolicy, TaskBackupCounts>;
	/** Foreign backup: lists that go into an existing list of the same name. */
	merged: { lists: number };
	/**
	 * Tasks the import adds next to a task with the same title on the same list
	 * (visible duplicates). A foreign backup adds every task; a backup of this
	 * account adds back what is missing, and a namesake is there when the task
	 * was written again after it was deleted.
	 */
	collisions: { tasks: number };
	/** Entries of the file that are damaged and will be left out. */
	invalid: number;
	/**
	 * Run the import. Every decision is taken again at this moment, by the same
	 * routine the preview used, so a change made between the preview and the
	 * confirmation is respected and the returned totals are what was written.
	 */
	apply(options?: { newerLocal?: NewerLocalPolicy }): Promise<ImportResult>;
}

/** The fields of a stored task that tell whether it reads like its backup version. */
type TaskCiphertext = {
	title_encrypted: string;
	description_encrypted?: string | null;
	metadata_encrypted: string;
	recurrence_rule_encrypted?: string | null;
	parent_task_id?: string | null;
	position: number;
	is_template: boolean | number;
};

type ListCiphertext = Pick<ListEncrypted, 'name_encrypted' | 'order_index'> & {
	metadata_encrypted?: string | null;
};

type SubtaskCiphertext = Pick<SubtaskEncrypted, 'name_encrypted' | 'position'> & {
	metadata_encrypted?: string | null;
};

/**
 * One entity of the backup, ready for the import loops whatever the file
 * format was: what the rules need to know about it, how to tell whether the
 * device copy differs, and how to turn it into the row that is stored.
 */
interface Candidate<Stored, Existing> {
	id: string;
	state: BackupEntityState;
	/** Whether the device copy reads differently. Asked only when the versions differ in time. */
	differs(existing: Existing): Promise<boolean>;
	/** The row to store: ciphertext under the account key, the shape the server gets. */
	toWire(): Promise<Stored>;
}

interface PreparedImport {
	userId: string;
	ownership: BackupOwnership;
	merged: { lists: number };
	collisions: { tasks: number };
	/** Entries that failed validation. Reported by the preview and by the import. */
	invalid: string[];
	lists: Candidate<ListEncrypted, ListEncrypted>[];
	tasks: (Candidate<TaskEncrypted, TaskEncryptedBooleans> & {
		isTemplate: boolean;
		/** The title, for the namesake check; null when it cannot be read. */
		title(): Promise<string | null>;
	})[];
	subtasks: (Candidate<SubtaskEncrypted, SubtaskStoredLocal> & { task_id: string })[];
}

type RunMode = { dryRun: true } | { dryRun: false; newerLocal: NewerLocalPolicy };

export class DataImportService {
	/**
	 * Read a backup file and work out what importing it would do, without
	 * writing anything. Handles the three export formats: decrypted (plain
	 * JSON), account-key encrypted, and portable (password-encrypted; the format
	 * of the automatic backup, whose password is the recovery phrase). For a
	 * portable backup the caller must supply the `password`.
	 *
	 * A backup of this account - or, without an account, of this device's
	 * profile - is restored in place: ids are kept, what is missing comes back,
	 * what is in the trash and active in the backup leaves the trash, what is
	 * older is updated, the rest stays, and importing the same file again
	 * changes nothing. A portable backup of another account is added under new
	 * ids. The returned plan carries the totals for the preview and `apply()`.
	 *
	 * Zero Knowledge: decryption, comparison and re-encryption all happen on
	 * this device. Between the preview and the confirmation the backup is held
	 * in memory only; nothing is written to disk or sent anywhere.
	 */
	async analyzeFile(file: File, password?: string): Promise<TaskImportPlan> {
		if (file.size > MAX_IMPORT_FILE_SIZE) {
			throw importError('import_file_too_large', {
				size: Math.round(file.size / 1024 / 1024),
				limit: Math.round(MAX_IMPORT_FILE_SIZE / 1024 / 1024)
			});
		}
		return this.analyzeText(await file.text(), password);
	}

	/** {@link analyzeFile} for already-read file text. */
	async analyzeText(text: string, password?: string): Promise<TaskImportPlan> {
		const prepared = await this.prepare(text, password);
		const { counts, addedNextToNamesake } = await this.run(prepared, { dryRun: true });
		return {
			ownership: prepared.ownership,
			counts,
			merged: prepared.merged,
			collisions:
				prepared.ownership === 'same' ? { tasks: addedNextToNamesake } : prepared.collisions,
			invalid: prepared.invalid.length,
			apply: async (options) =>
				(await this.run(prepared, { dryRun: false, newerLocal: options?.newerLocal ?? 'keep' }))
					.result
		};
	}

	/**
	 * True if `text` is a portable, password-encrypted reborn-task backup. The
	 * UI calls this before importing to know whether to prompt for a password.
	 */
	isPortableEncryptedText(text: string): boolean {
		try {
			return this.isPortableEncryptedExport(JSON.parse(text));
		} catch {
			return false;
		}
	}

	private isPortableEncryptedExport(parsed: unknown): parsed is PortableEncryptedExport {
		if (typeof parsed !== 'object' || parsed === null) return false;
		const p = parsed as Record<string, unknown>;
		return (
			p.app === 'reborn-task' &&
			p.portable === true &&
			typeof p.encryption === 'string' &&
			typeof p.salt === 'string' &&
			typeof p.iv === 'string' &&
			typeof p.data === 'string'
		);
	}

	private async decryptPortableEnvelope(
		envelope: PortableEncryptedExport,
		password: string
	): Promise<unknown> {
		// Phrase-tolerant decrypt: when the typed secret parses as a recovery
		// phrase, the helper retries with its normalized form after the raw input
		// fails - a phrase re-typed from paper with numbering/capitals must not
		// read as "wrong password" (audit 012 N4; mirrors the notes importer).
		let decrypted: string;
		try {
			decrypted = await decryptWithPasswordOrPhrase(
				{ salt: envelope.salt, iv: envelope.iv, data: envelope.data },
				password
			);
		} catch {
			throw importError('import_invalid_password');
		}
		try {
			return JSON.parse(decrypted);
		} catch {
			throw importError('import_invalid_password');
		}
	}

	/**
	 * Parse and decrypt a backup file, decide whose it is, and turn its entities
	 * into candidates for the import loops.
	 */
	private async prepare(text: string, password?: string): Promise<PreparedImport> {
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			throw importError('import_unknown_format');
		}

		// A portable backup is the only format that may come from another
		// account; a plain decrypted or account-key-encrypted file is a
		// same-account restore that keeps IDs. (The guard stays in the `if` so it
		// narrows `parsed` to the envelope type.)
		let portable = false;
		if (this.isPortableEncryptedExport(parsed)) {
			portable = true;
			if (!password) throw importError('import_password_required');
			parsed = await this.decryptPortableEnvelope(parsed, password);
		}

		if (!this.isValidExportData(parsed)) throw importError('import_unknown_format');
		const exportData = parsed as ExportData;

		if (!cryptoManager.isInitialized()) throw importError('import_key_not_loaded');
		const userId = get(user)?.id;
		if (!userId) throw importError('import_not_signed_in');

		logger.info('Reading a backup', {
			encrypted: exportData.encrypted,
			portable,
			lists: exportData.data.lists.length,
			tasks: exportData.data.tasks.length,
			subtasks: exportData.data.subtasks.length
		});

		await this.pullBeforeImport();

		return exportData.encrypted
			? this.prepareEncrypted(exportData, userId)
			: this.prepareDecrypted(exportData, userId, portable);
	}

	/**
	 * Bring this device up to date with the account before a backup is compared
	 * with it. A backup of this account keeps its ids, so a task the device has
	 * not pulled yet would look "missing" and be restored from the backup over
	 * the newer version on the server. Best effort: offline or without an
	 * account the sync does nothing and the comparison uses what the device holds.
	 */
	private async pullBeforeImport(): Promise<void> {
		try {
			await syncService.periodicSync();
		} catch (e: unknown) {
			logger.warn(
				'Sync before the backup import failed - comparing with the data on this device',
				e
			);
		}
	}

	private async prepareEncrypted(
		exportData: ExportDataEncrypted,
		userId: string
	): Promise<PreparedImport> {
		// An account-key encrypted backup is readable only on the account that
		// created it. Imported elsewhere every field fails the AES-GCM auth check,
		// so the old code saved untouched ciphertext that showed as blank rows and
		// then sync-rejected on push (PK collision / 403). Probe one ciphertext per
		// entity kind; if NONE decrypt, stop with a clear message pointing at the
		// portable (password) backup - the supported cross-account path. A
		// same-account restore decrypts on the first probe and proceeds. (Portable
		// and decrypted imports never reach here: they carry plaintext re-encrypted
		// with the current key.)
		const readable = await isEncryptedDataReadable(
			[
				exportData.data.lists[0]?.name_encrypted,
				exportData.data.tasks[0]?.title_encrypted,
				exportData.data.subtasks[0]?.name_encrypted
			],
			(ciphertext) => cryptoManager.decryptText(ciphertext)
		);
		if (!readable) {
			throw new Error(get(t)('settings.import_export.import_cross_account_error'));
		}

		const prepared: PreparedImport = {
			userId,
			ownership: 'same',
			merged: { lists: 0 },
			collisions: { tasks: 0 },
			invalid: [],
			lists: [],
			tasks: [],
			subtasks: []
		};

		for (const list of exportData.data.lists) {
			if (isDeletedInFile(list)) continue;
			const normalized = withUserId(
				normalizeNullToUndefined(list as unknown as Record<string, unknown>, LIST_OPTIONAL_FIELDS),
				userId
			);
			const parsed = schemas.ListEncryptedSchema.safeParse(normalized);
			if (!parsed.success) {
				prepared.invalid.push(
					`List ${list.id}: validation failed - ${formatZodIssues(parsed.error)}`
				);
				continue;
			}
			const valid = parsed.data;
			prepared.lists.push({
				id: valid.id,
				state: { updated_at: valid.updated_at },
				differs: (existing) => this.listDiffers(existing, valid),
				toWire: async () => ({ ...valid, user_id: userId })
			});
		}

		for (const rawTask of exportData.data.tasks) {
			if (isDeletedInFile(rawTask)) continue;
			// Normalize legacy v1.0 fields (boolean is_template, shadow indexes)
			// to wire-format before validation. Both stripped shadow indexes
			// and is_template normalized to 0|1 for TaskEncryptedSchema.
			const wireCandidate = withUserId(this.normalizeTaskToWire(rawTask), userId);
			const parsed = schemas.TaskEncryptedSchema.safeParse(wireCandidate);
			if (!parsed.success) {
				prepared.invalid.push(
					`Task ${(rawTask as { id?: string }).id ?? '?'}: validation failed - ${formatZodIssues(parsed.error)}`
				);
				continue;
			}
			const valid = parsed.data;
			prepared.tasks.push({
				id: valid.id,
				isTemplate: valid.is_template === 1,
				state: { updated_at: valid.updated_at, trashed: false, container_id: valid.task_list_id },
				differs: (existing) => this.taskDiffers(existing, valid),
				title: async () => {
					try {
						return await cryptoManager.decryptText(valid.title_encrypted);
					} catch {
						return null;
					}
				},
				toWire: async () => ({
					...valid,
					parent_task_id: valid.parent_task_id ?? undefined,
					user_id: userId
				})
			});
		}

		for (const rawSubtask of exportData.data.subtasks) {
			if (isDeletedInFile(rawSubtask)) continue;
			// Strip legacy shadow index before validating against wire schema.
			const wireCandidate = withUserId(this.normalizeSubtaskToWire(rawSubtask), userId);
			const parsed = schemas.SubtaskEncryptedSchema.safeParse(wireCandidate);
			if (!parsed.success) {
				prepared.invalid.push(
					`Subtask ${(rawSubtask as { id?: string }).id ?? '?'}: validation failed - ${formatZodIssues(parsed.error)}`
				);
				continue;
			}
			const valid = parsed.data;
			prepared.subtasks.push({
				id: valid.id,
				task_id: valid.task_id,
				state: { updated_at: valid.updated_at },
				differs: (existing) => this.subtaskDiffers(existing, valid),
				toWire: async () => ({ ...valid, user_id: userId })
			});
		}

		return prepared;
	}

	private async prepareDecrypted(
		exportData: ExportDataDecrypted,
		userId: string,
		portable: boolean
	): Promise<PreparedImport> {
		const prepared: PreparedImport = {
			userId,
			ownership: 'same',
			merged: { lists: 0 },
			collisions: { tasks: 0 },
			invalid: [],
			lists: [],
			tasks: [],
			subtasks: []
		};

		// Entries deleted in the file are left out before anything is counted.
		let data: ExportDataDecrypted['data'] = {
			lists: exportData.data.lists.filter((entry) => !isDeletedInFile(entry)),
			tasks: exportData.data.tasks.filter((entry) => !isDeletedInFile(entry)),
			subtasks: exportData.data.subtasks.filter((entry) => !isDeletedInFile(entry))
		};
		if (portable) {
			prepared.ownership = await this.resolvePortableOwnership(exportData);
			if (prepared.ownership === 'foreign') {
				// Another account's backup: new ids (a reused id collides with the
				// source account's rows on the server and never syncs), lists merged
				// into existing ones of the same name. A backup of this account
				// keeps its ids, so the loops below restore it in place.
				const targets = await this.loadMergeTargets();
				const remapped = remapPortableIds(data, {
					mergeInto: targets.lists,
					hasDefaultList: targets.hasDefaultList
				});
				data = remapped;
				prepared.merged = remapped.merged;
				prepared.collisions = {
					tasks: await this.countCollisions(remapped.tasks, remapped.targetExistingListIds)
				};
			}
		}

		for (const list of data.lists) {
			const parsed = schemas.ListDecryptedSchema.safeParse(list);
			if (!parsed.success) {
				prepared.invalid.push(
					`List ${list.id}: validation failed - ${formatZodIssues(parsed.error)}`
				);
				continue;
			}
			const valid = parsed.data;
			prepared.lists.push({
				id: valid.id,
				state: { updated_at: valid.updated_at },
				differs: async (existing) => {
					const here = await this.readList(existing);
					return !(here && sameListContent(here, valid));
				},
				toWire: async () => ({
					id: valid.id,
					user_id: userId,
					name_encrypted: await cryptoManager.encryptText(valid.name),
					metadata_encrypted:
						valid.color || valid.icon
							? await cryptoManager.encryptObject({ color: valid.color, icon: valid.icon })
							: undefined,
					order_index: valid.order_index,
					is_default: valid.is_default,
					created_at: valid.created_at,
					updated_at: valid.updated_at,
					deleted_at: null,
					sync_status: 'pending',
					sync_version: 0
				})
			});
		}

		for (const task of data.tasks) {
			const parsed = schemas.TaskDecryptedSchema.safeParse(task);
			if (!parsed.success) {
				prepared.invalid.push(
					`Task ${task.id}: validation failed - ${formatZodIssues(parsed.error)}`
				);
				continue;
			}
			const valid = parsed.data;
			prepared.tasks.push({
				id: valid.id,
				isTemplate: valid.is_template,
				state: { updated_at: valid.updated_at, trashed: false, container_id: valid.task_list_id },
				differs: async (existing) => {
					const here = await this.readTask(existing);
					return !(here && sameTaskContent(here, valid));
				},
				title: async () => valid.title,
				toWire: async () => {
					const sensitiveMetadata: TaskSensitiveMetadata = {
						is_completed: valid.is_completed,
						is_starred: valid.is_starred,
						is_recurring: valid.is_recurring ?? false,
						due_date: valid.due_date ?? null,
						has_time: valid.has_time,
						completed_at: valid.completed_at ?? null,
						reminder_date: valid.reminder_date ?? null,
						next_occurrence_date: valid.next_occurrence_date ?? null,
						recurrence_base_date: valid.recurrence_base_date ?? null,
						completed_occurrences_count: valid.completed_occurrences_count,
						notification_sent: valid.notification_sent
					};
					return {
						id: valid.id,
						user_id: userId,
						task_list_id: valid.task_list_id,
						title_encrypted: await cryptoManager.encryptText(valid.title),
						description_encrypted: valid.description
							? await cryptoManager.encryptText(valid.description)
							: undefined,
						metadata_encrypted: await cryptoManager.encryptObject(sensitiveMetadata),
						recurrence_rule_encrypted: valid.recurrence_rule
							? await cryptoManager.encryptText(valid.recurrence_rule)
							: undefined,
						parent_task_id: valid.parent_task_id ?? undefined,
						is_template: (valid.is_template ? 1 : 0) as 0 | 1,
						position: valid.position,
						created_at: valid.created_at,
						updated_at: valid.updated_at,
						deleted_at: null,
						sync_status: 'pending',
						sync_version: 0
					};
				}
			});
		}

		for (const subtask of data.subtasks) {
			const parsed = schemas.SubtaskSchema.safeParse(subtask);
			if (!parsed.success) {
				prepared.invalid.push(
					`Subtask ${subtask.id}: validation failed - ${formatZodIssues(parsed.error)}`
				);
				continue;
			}
			const valid = parsed.data;
			prepared.subtasks.push({
				id: valid.id,
				task_id: valid.task_id,
				state: { updated_at: valid.updated_at },
				differs: async (existing) => {
					const here = await this.readSubtask(existing);
					return !(here && sameSubtaskContent(here, valid));
				},
				toWire: async () => ({
					id: valid.id,
					user_id: userId,
					task_id: valid.task_id,
					name_encrypted: await cryptoManager.encryptText(valid.title),
					metadata_encrypted: await cryptoManager.encryptObject<SubtaskSensitiveMetadata>({
						is_completed: valid.is_completed
					}),
					position: valid.position,
					created_at: valid.created_at,
					updated_at: valid.updated_at,
					deleted_at: null,
					sync_status: 'pending',
					sync_version: 0
				})
			});
		}

		return prepared;
	}

	/** Whose backup this is: the probe decides, an id shared with the device is the fallback. */
	private async resolvePortableOwnership(
		exportData: ExportDataDecrypted
	): Promise<BackupOwnership> {
		const probeReadable = await isAccountProbeReadable(
			(ciphertext) => cryptoManager.decryptText(ciphertext),
			exportData.account_probe
		);
		if (probeReadable) return 'same';
		const [lists, tasks, subtasks] = await Promise.all([
			listStore.getAll(),
			taskStore.getAll(),
			subtaskStore.getAll()
		]);
		const localIds = new Set<string>();
		for (const row of lists) localIds.add(row.id);
		for (const row of tasks) localIds.add(row.id);
		for (const row of subtasks) localIds.add(row.id);
		const { data } = exportData;
		const backupIds = [...data.lists, ...data.tasks, ...data.subtasks].map((entity) => entity.id);
		return resolveBackupOwnership({ probeReadable, backupIds, localIds });
	}

	/** The account's lists a foreign backup may be merged into by name (trashed ones left out). */
	private async loadMergeTargets(): Promise<{ lists: MergeTargetList[]; hasDefaultList: boolean }> {
		const lists: MergeTargetList[] = [];
		let hasDefaultList = false;
		for (const list of await listStore.getAll()) {
			if (list.deleted_at) continue;
			if (list.is_default) hasDefaultList = true;
			try {
				lists.push({ id: list.id, name: await cryptoManager.decryptText(list.name_encrypted) });
			} catch {
				// A list that cannot be read is not a merge target.
			}
		}
		return { lists, hasDefaultList };
	}

	/**
	 * Tasks of a foreign backup that land next to a task with the same title:
	 * the duplicates the user will see after the import. Uses the in-memory
	 * title index (decrypted titles, no server).
	 */
	private async countCollisions(
		tasks: ReadonlyArray<{ title: string; is_template: boolean }>,
		targetExistingListIds: ReadonlyArray<string | null>
	): Promise<number> {
		if (!targetExistingListIds.some((id) => id !== null)) return 0;
		const titlesByList = await this.visibleTitlesByList();
		return countTaskTitleCollisions(
			tasks,
			targetExistingListIds,
			(listId, title) => titlesByList.get(listId)?.has(title.trim().toLocaleLowerCase()) === true
		);
	}

	/**
	 * Tasks that a backup of this account adds back next to a task with the
	 * same title on the same list. The original is gone from the device, but a
	 * task of that title may be there again, written anew after the deletion.
	 * Both stay (the same title does not mean the same task), so the preview
	 * says how many such pairs there will be.
	 */
	private async countAddedBackNamesakes(
		added: ReadonlyArray<{ listId: string; title(): Promise<string | null> }>
	): Promise<number> {
		if (added.length === 0) return 0;
		const titlesByList = await this.visibleTitlesByList();
		if (titlesByList.size === 0) return 0;
		const tasks: { title: string; is_template: boolean }[] = [];
		const listIds: (string | null)[] = [];
		for (const task of added) {
			const title = await task.title();
			tasks.push({ title: title ?? '', is_template: false });
			// A title that cannot be read cannot be compared.
			listIds.push(title === null ? null : task.listId);
		}
		return countTaskTitleCollisions(
			tasks,
			listIds,
			(listId, title) => titlesByList.get(listId)?.has(title.trim().toLocaleLowerCase()) === true
		);
	}

	/**
	 * Titles of the tasks the user sees (not in the trash, not templates), per
	 * list, from the in-memory title index (decrypted titles, no server).
	 */
	private async visibleTitlesByList(): Promise<Map<string, Set<string>>> {
		await taskIndex.build();
		const titlesByList = new Map<string, Set<string>>();
		for (const { id } of taskIndex.getAll()) {
			const entry = taskIndex.get(id);
			if (!entry || !entry.listId || entry.isDeleted || entry.isTemplate) continue;
			let titles = titlesByList.get(entry.listId);
			if (!titles) titlesByList.set(entry.listId, (titles = new Set()));
			titles.add(entry.title.trim().toLocaleLowerCase());
		}
		return titlesByList;
	}

	/**
	 * Walk the backup and decide, entity by entity, what the import does. With
	 * `dryRun` nothing is written and the totals are computed for both answers
	 * to the "changed in the app since" question; otherwise the chosen answer is
	 * applied. One routine for both, so the preview cannot drift from the import.
	 */
	private async run(
		prepared: PreparedImport,
		mode: RunMode
	): Promise<{
		counts: Record<NewerLocalPolicy, TaskBackupCounts>;
		result: ImportResult;
		/**
		 * Dry run of a backup of this account: tasks it adds back next to a task
		 * with the same title. Zero otherwise (a foreign backup is counted while
		 * its ids are mapped, see `countCollisions`).
		 */
		addedNextToNamesake: number;
	}> {
		const { userId } = prepared;
		const dryRun = mode.dryRun;
		const policies: NewerLocalPolicy[] = mode.dryRun ? ['keep', 'restore'] : [mode.newerLocal];
		const applied: NewerLocalPolicy = mode.dryRun ? 'keep' : mode.newerLocal;
		const now = new Date().toISOString();

		const result: ImportResult = {
			listsImported: 0,
			tasksImported: 0,
			subtasksImported: 0,
			skipped: 0,
			restoredFromTrash: 0,
			relinked: 0,
			errors: [...prepared.invalid]
		};
		const counts: Record<NewerLocalPolicy, TaskBackupCounts> = {
			keep: emptyBackupImportCounts(TASK_BACKUP_KINDS),
			restore: emptyBackupImportCounts(TASK_BACKUP_KINDS)
		};

		// Lists this import adds, updates or takes out of the trash - per answer.
		// A task that is on another list only because its own list was deleted
		// (with "move tasks") goes back when that list returns; a task moved to a
		// list that was there all along stays where the user put it.
		const restoredListIds: Record<NewerLocalPolicy, Set<string>> = {
			keep: new Set<string>(),
			restore: new Set<string>()
		};
		// Tasks this import adds. Their subtasks have to reach the server again
		// (see the subtask loop).
		const addedTaskIds = new Set<string>();
		// Preview of a backup of this account: the tasks it adds back, to count
		// those that will sit next to a task with the same title.
		const addedBack: { listId: string; title(): Promise<string | null> }[] = [];

		/** Decide for every answer in play, tally, and return the decision that is applied. */
		const decide = (
			kind: TaskBackupKind,
			id: string,
			existing: BackupEntityState | null,
			incoming: BackupEntityState,
			contentDiffers: boolean | undefined
		): BackupDecision => {
			let chosen: BackupDecision | undefined;
			for (const policy of policies) {
				const decision = decideBackupEntity(existing, incoming, {
					contentDiffers,
					// Only a task has a container (its list) that can return on its own.
					restoredContainerIds: kind === 'tasks' ? restoredListIds[policy] : undefined,
					newerLocal: policy
				});
				tallyBackupDecision(counts[policy], kind, decision);
				if (kind === 'lists' && decision.action !== 'unchanged' && decision.action !== 'keep') {
					restoredListIds[policy].add(id);
				}
				if (policy === applied) chosen = decision;
			}
			return chosen!;
		};

		// The import never changes which list is the default one: the app needs
		// exactly one, and a restored version of a list must not bring a second.
		let hasDefaultList = (await listStore.getAll()).some((l) => l.is_default && !l.deleted_at);

		// Lists first (tasks reference them)
		for (const candidate of prepared.lists) {
			try {
				const existing = (await listStore.get(candidate.id)) ?? null;
				const contentDiffers =
					existing && needsContentComparison(existing, candidate.state)
						? await candidate.differs(existing)
						: undefined;
				const decision = decide(
					'lists',
					candidate.id,
					existing ? { updated_at: existing.updated_at, trashed: !!existing.deleted_at } : null,
					candidate.state,
					contentDiffers
				);
				if (dryRun) continue;

				if (decision.action === 'keep' || decision.action === 'unchanged') {
					result.skipped++;
					continue;
				}
				const base =
					decision.action === 'untrash' && existing ? existing : await candidate.toWire();
				const toSave: ListEncrypted = {
					...base,
					is_default: existing ? existing.is_default : hasDefaultList ? false : base.is_default,
					user_id: userId,
					deleted_at: null,
					sync_status: 'pending',
					sync_version: 0,
					updated_at: now
				};
				if (toSave.is_default) hasDefaultList = true;
				await listStore.save(toSave);
				await addOperation({
					type: existing ? 'update' : 'create',
					entityType: 'task_list',
					entityId: toSave.id,
					data: toSave
				});
				result.listsImported++;
			} catch (e: unknown) {
				result.errors.push(`List ${candidate.id}: ${e instanceof Error ? e.message : 'error'}`);
			}
		}

		// Tasks. Templates of recurring tasks go first: their instances point at
		// them, and the server has to know the template before the instance.
		const tasks = [...prepared.tasks].sort((a, b) => Number(b.isTemplate) - Number(a.isTemplate));
		for (const candidate of tasks) {
			try {
				const existing = (await taskStore.get(candidate.id)) ?? null;
				const contentDiffers =
					existing && needsContentComparison(existing, candidate.state)
						? await candidate.differs(existing)
						: undefined;
				const decision = decide(
					'tasks',
					candidate.id,
					existing
						? {
								updated_at: existing.updated_at,
								trashed: !!existing.deleted_at,
								container_id: existing.task_list_id
							}
						: null,
					candidate.state,
					contentDiffers
				);
				if (decision.action === 'add') addedTaskIds.add(candidate.id);
				if (dryRun) {
					const listId = candidate.state.container_id;
					if (
						prepared.ownership === 'same' &&
						decision.action === 'add' &&
						!candidate.isTemplate &&
						listId
					) {
						addedBack.push({ listId, title: candidate.title });
					}
					continue;
				}

				if (decision.action === 'keep' || decision.action === 'unchanged') {
					result.skipped++;
					continue;
				}

				let wire: TaskEncrypted;
				if ((decision.action === 'relink' || decision.action === 'untrash') && existing) {
					// The task keeps what it holds on this device; only its place
					// changes: back on the list it had in the backup (when that list
					// returns with this import) and, for a trashed task, out of the trash.
					const backupListId = candidate.state.container_id;
					const backToBackupList =
						!!backupListId &&
						restoredListIds[applied].has(backupListId) &&
						existing.task_list_id !== backupListId;
					wire = {
						...this.localTaskToWire(existing),
						task_list_id: backToBackupList ? backupListId : existing.task_list_id
					};
				} else {
					// Rebuild shadow indexes from metadata_encrypted (Zero Knowledge:
					// shadow indexes are local-only and never trusted from a file).
					wire = await candidate.toWire();
				}
				wire = {
					...wire,
					user_id: userId,
					// The import never moves a task into the trash.
					deleted_at: null,
					sync_status: 'pending',
					sync_version: 0,
					updated_at: now
				};
				await taskStore.save(await this.rebuildTaskShadowIndexes(wire));
				await addOperation({
					type: existing ? 'update' : 'create',
					entityType: 'task',
					entityId: wire.id,
					data: wire
				});
				if (decision.action === 'relink') {
					result.relinked++;
				} else {
					result.tasksImported++;
					if (decision.action === 'restore' || decision.action === 'untrash') {
						result.restoredFromTrash++;
					}
				}
			} catch (e: unknown) {
				result.errors.push(`Task ${candidate.id}: ${e instanceof Error ? e.message : 'error'}`);
			}
		}

		for (const candidate of prepared.subtasks) {
			try {
				const existing = ((await subtaskStore.get(candidate.id)) ??
					null) as SubtaskStoredLocal | null;

				// A subtask deleted on its own stays deleted. Subtasks have no trash,
				// and the server keeps a deleted subtask out of reach of an update,
				// so bringing one back under its id could not be synced. A subtask
				// comes back together with its task.
				if (existing?.deleted_at) {
					for (const policy of policies) {
						tallyBackupDecision(counts[policy], 'subtasks', {
							action: 'unchanged',
							newerLocal: false
						});
					}
					if (!dryRun) result.skipped++;
					continue;
				}

				const contentDiffers =
					existing && needsContentComparison(existing, candidate.state)
						? await candidate.differs(existing)
						: undefined;
				const decision = decide(
					'subtasks',
					candidate.id,
					existing ? { updated_at: existing.updated_at } : null,
					candidate.state,
					contentDiffers
				);
				if (dryRun) continue;

				if (decision.action === 'keep' || decision.action === 'unchanged') {
					result.skipped++;
					// Its task was deleted for good and is added back by this import.
					// The server removed the subtasks together with the task, while
					// this device kept them: send them again, as they are here.
					if (existing && addedTaskIds.has(candidate.task_id)) {
						const wire = this.localSubtaskToWire(existing);
						await subtaskStore.save({ ...existing, sync_status: 'pending' });
						await addOperation({
							type: 'create',
							entityType: 'sub_task',
							entityId: wire.id,
							data: { ...wire, sync_status: 'pending' }
						});
					}
					continue;
				}

				const wire: SubtaskEncrypted = {
					...(await candidate.toWire()),
					user_id: userId,
					deleted_at: null,
					sync_status: 'pending',
					sync_version: 0,
					updated_at: now
				};
				await subtaskStore.save(await this.rebuildSubtaskShadowIndexes(wire));
				await addOperation({
					// With its task added back, the server has no row of this subtask
					// any more, whatever this device holds.
					type: existing && !addedTaskIds.has(candidate.task_id) ? 'update' : 'create',
					entityType: 'sub_task',
					entityId: wire.id,
					data: wire
				});
				result.subtasksImported++;
			} catch (e: unknown) {
				result.errors.push(`Subtask ${candidate.id}: ${e instanceof Error ? e.message : 'error'}`);
			}
		}

		if (dryRun) {
			return {
				counts,
				result,
				addedNextToNamesake: await this.countAddedBackNamesakes(addedBack)
			};
		}

		logger.info('Import complete', {
			ownership: prepared.ownership,
			lists: result.listsImported,
			tasks: result.tasksImported,
			subtasks: result.subtasksImported,
			skipped: result.skipped,
			restoredFromTrash: result.restoredFromTrash,
			relinked: result.relinked,
			errors: result.errors.length
		});
		// Rebuild in-memory title index so imported tasks are immediately
		// visible in the UI without requiring a reload.
		try {
			await taskIndex.rebuild();
		} catch (e: unknown) {
			logger.warn('Failed to rebuild task index after import', e);
		}
		await taskCounts.refresh();
		// Everything written is queued as pending operations, parents first.
		syncService.scheduleSyncSoon();
		return { counts, result, addedNextToNamesake: 0 };
	}

	// ── Does the device copy differ from the backup version? ──────────────────
	//
	// Asked only for entities whose two versions differ in time. Same ciphertext
	// is the same text (an account-key backup carries the account's own
	// ciphertext); the rest is decrypted and compared. A copy that cannot be
	// read counts as different, which leaves the decision to the timestamps.

	private async readList(list: ListCiphertext): Promise<ComparableList | null> {
		try {
			const name = await cryptoManager.decryptText(list.name_encrypted);
			const meta = list.metadata_encrypted
				? await cryptoManager.decryptObject<{ color?: string; icon?: string }>(
						list.metadata_encrypted
					)
				: {};
			return { name, color: meta.color, icon: meta.icon, order_index: list.order_index };
		} catch {
			return null;
		}
	}

	private async listDiffers(existing: ListCiphertext, incoming: ListCiphertext): Promise<boolean> {
		if (
			existing.name_encrypted === incoming.name_encrypted &&
			(existing.metadata_encrypted ?? null) === (incoming.metadata_encrypted ?? null)
		) {
			return existing.order_index !== incoming.order_index;
		}
		const [here, backup] = await Promise.all([this.readList(existing), this.readList(incoming)]);
		return !(here && backup && sameListContent(here, backup));
	}

	private async readTask(task: TaskCiphertext): Promise<ComparableTask | null> {
		try {
			const [title, description, recurrence_rule, meta] = await Promise.all([
				cryptoManager.decryptText(task.title_encrypted),
				task.description_encrypted ? cryptoManager.decryptText(task.description_encrypted) : '',
				task.recurrence_rule_encrypted
					? cryptoManager.decryptText(task.recurrence_rule_encrypted)
					: '',
				cryptoManager.decryptObject<TaskSensitiveMetadata>(task.metadata_encrypted)
			]);
			return {
				title,
				description,
				recurrence_rule,
				parent_task_id: task.parent_task_id,
				is_template: task.is_template,
				position: task.position,
				is_completed: meta.is_completed,
				is_starred: meta.is_starred,
				is_recurring: meta.is_recurring,
				due_date: meta.due_date,
				has_time: meta.has_time,
				completed_at: meta.completed_at,
				reminder_date: meta.reminder_date,
				next_occurrence_date: meta.next_occurrence_date,
				recurrence_base_date: meta.recurrence_base_date,
				completed_occurrences_count: meta.completed_occurrences_count
			};
		} catch {
			return null;
		}
	}

	private async taskDiffers(existing: TaskCiphertext, incoming: TaskCiphertext): Promise<boolean> {
		if (
			existing.title_encrypted === incoming.title_encrypted &&
			(existing.description_encrypted ?? null) === (incoming.description_encrypted ?? null) &&
			existing.metadata_encrypted === incoming.metadata_encrypted &&
			(existing.recurrence_rule_encrypted ?? null) === (incoming.recurrence_rule_encrypted ?? null)
		) {
			return (
				(existing.parent_task_id ?? null) !== (incoming.parent_task_id ?? null) ||
				Boolean(existing.is_template) !== Boolean(incoming.is_template) ||
				existing.position !== incoming.position
			);
		}
		const [here, backup] = await Promise.all([this.readTask(existing), this.readTask(incoming)]);
		return !(here && backup && sameTaskContent(here, backup));
	}

	private async readSubtask(subtask: SubtaskCiphertext): Promise<ComparableSubtask | null> {
		try {
			const title = await cryptoManager.decryptText(subtask.name_encrypted);
			const meta = subtask.metadata_encrypted
				? await cryptoManager.decryptObject<SubtaskSensitiveMetadata>(subtask.metadata_encrypted)
				: { is_completed: false };
			return { title, is_completed: meta.is_completed, position: subtask.position };
		} catch {
			return null;
		}
	}

	private async subtaskDiffers(
		existing: SubtaskCiphertext,
		incoming: SubtaskCiphertext
	): Promise<boolean> {
		if (
			existing.name_encrypted === incoming.name_encrypted &&
			(existing.metadata_encrypted ?? null) === (incoming.metadata_encrypted ?? null)
		) {
			return existing.position !== incoming.position;
		}
		const [here, backup] = await Promise.all([
			this.readSubtask(existing),
			this.readSubtask(incoming)
		]);
		return !(here && backup && sameSubtaskContent(here, backup));
	}

	/** A task as this device holds it, in the shape the server gets (no shadow indexes). */
	private localTaskToWire(task: TaskEncryptedBooleans): TaskEncrypted {
		return this.normalizeTaskToWire(task) as TaskEncrypted;
	}

	/** A subtask as this device holds it, in the shape the server gets (no shadow index). */
	private localSubtaskToWire(subtask: SubtaskStoredLocal): SubtaskEncrypted {
		return this.normalizeSubtaskToWire(subtask) as SubtaskEncrypted;
	}

	/**
	 * Normalize a raw task object from an export file to the wire-format
	 * `TaskEncrypted` shape. Strips legacy v1.0 shadow indexes and converts
	 * `is_template` boolean → 0|1. Unknown extra keys are tolerated; Zod
	 * `safeParse` strips them on validation.
	 */
	private normalizeTaskToWire(raw: unknown): unknown {
		if (typeof raw !== 'object' || raw === null) return raw;
		const r = raw as Record<string, unknown>;
		// eslint-disable-next-line @typescript-eslint/no-unused-vars
		const { is_completed, is_starred, is_recurring, due_date, ...rest } = r;
		const out: Record<string, unknown> = { ...rest };
		if (typeof out.is_template === 'boolean') {
			out.is_template = out.is_template ? 1 : 0;
		}
		return normalizeNullToUndefined(out, TASK_OPTIONAL_FIELDS);
	}

	/**
	 * Normalize a raw subtask object to the wire-format `SubtaskEncrypted`
	 * shape. Strips legacy v1.0 `is_completed` shadow index.
	 */
	private normalizeSubtaskToWire(raw: unknown): unknown {
		if (typeof raw !== 'object' || raw === null) return raw;
		const r = raw as Record<string, unknown>;
		// eslint-disable-next-line @typescript-eslint/no-unused-vars
		const { is_completed, ...rest } = r;
		return normalizeNullToUndefined(rest, SUBTASK_OPTIONAL_FIELDS);
	}

	/**
	 * Rebuild local shadow indexes from a task's encrypted metadata.
	 * Mirrors `SyncTasksService.rebuildShadowIndexes` so the local store
	 * has the same shape regardless of whether tasks come from server pull
	 * or import. Shadow indexes are NEVER trusted from a file - they are
	 * always rebuilt from `metadata_encrypted` (Zero Knowledge).
	 */
	private async rebuildTaskShadowIndexes(task: TaskEncrypted): Promise<TaskEncryptedBooleans> {
		try {
			if (task.metadata_encrypted && cryptoManager.isInitialized()) {
				const meta = await cryptoManager.decryptObject<TaskSensitiveMetadata>(
					task.metadata_encrypted
				);
				return {
					...task,
					is_completed: meta.is_completed ?? false,
					is_starred: meta.is_starred ?? false,
					is_recurring: meta.is_recurring,
					is_template: task.is_template === 1,
					due_date: meta.due_date ?? null
				} as TaskEncryptedBooleans;
			}
		} catch (error: unknown) {
			logger.error(
				`METADATA_DECRYPT_FAILED for imported task ${task.id} - shadow indexes will use defaults`,
				error
			);
		}
		return {
			...task,
			is_completed: false,
			is_starred: false,
			is_template: task.is_template === 1,
			due_date: null
		} as TaskEncryptedBooleans;
	}

	/**
	 * Rebuild local shadow index from a subtask's encrypted metadata.
	 * Mirrors `SyncSubtasksService.rebuildShadowIndexes`.
	 */
	private async rebuildSubtaskShadowIndexes(
		subtask: SubtaskEncrypted
	): Promise<SubtaskStoredLocal> {
		try {
			if (subtask.metadata_encrypted && cryptoManager.isInitialized()) {
				const meta = await cryptoManager.decryptObject<SubtaskSensitiveMetadata>(
					subtask.metadata_encrypted
				);
				return {
					...subtask,
					is_completed: meta.is_completed ? 1 : 0
				} as SubtaskStoredLocal;
			}
		} catch (error: unknown) {
			logger.warn(
				`Failed to decrypt metadata for imported subtask ${subtask.id}, using defaults`,
				error
			);
		}
		return {
			...subtask,
			is_completed: 0
		} as SubtaskStoredLocal;
	}

	private isValidExportData(data: unknown): boolean {
		if (typeof data !== 'object' || data === null) return false;
		const d = data as Record<string, unknown>;
		if (d.app !== 'reborn-task') return false;
		if (!d.version || !d.exportedAt) return false;
		if (typeof d.encrypted !== 'boolean') return false;
		if (!d.data || typeof d.data !== 'object') return false;
		const inner = d.data as Record<string, unknown>;
		if (
			!Array.isArray(inner.lists) ||
			!Array.isArray(inner.tasks) ||
			!Array.isArray(inner.subtasks)
		)
			return false;
		return true;
	}
}

export const dataImportService = new DataImportService();
