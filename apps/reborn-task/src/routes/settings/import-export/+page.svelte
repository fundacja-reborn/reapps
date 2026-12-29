<script lang="ts">
	import {
		SettingsLayout,
		Card,
		CardContent,
		CardHeader,
		CardTitle,
		CardDescription,
		Button,
		Alert,
		AlertDescription,
		BackupImportPreviewDialog,
		type BackupImportPreviewRow
	} from '@reborn/ui';
	import { FileDown, FileUp, AlertTriangle, Info, Eye, EyeOff } from '@lucide/svelte';
	import { t } from '$lib/stores/i18n.store';
	import { toast } from '@reborn/ui';
	import {
		createLogger,
		countBackupAdded,
		countBackupChanges,
		type NewerLocalPolicy
	} from '@reborn/utils';
	import { dataExportService } from '$lib/services/data-export.service';
	import {
		dataImportService,
		type ImportResult,
		type TaskImportPlan
	} from '$lib/services/data-import.service';
	import { isLocalOnly } from '$lib/stores/auth.store';

	const logger = createLogger('ImportExportPage');

	// Export state
	let isExportingDecrypted = $state(false);
	let isExportingEncrypted = $state(false);
	let isExportingPortable = $state(false);
	let showDecryptedWarning = $state(false);

	// Portable (password-protected) export
	let showPortableForm = $state(false);
	let portablePassword = $state('');
	let portablePasswordVisible = $state(false);
	let portableError = $state<string | null>(null);

	// Import state: file -> (password) -> analysis without writing -> preview of
	// what the import will do -> the import itself.
	let importFile = $state<File | null>(null);
	let isAnalyzing = $state(false);
	let isImporting = $state(false);
	const importBusy = $derived(isAnalyzing || isImporting);
	let importResult = $state<ImportResult | null>(null);
	let importError = $state<string | null>(null);
	// The analysed backup, waiting for the answer in the preview. It holds the
	// decrypted file in memory only, and is dropped on cancel and after the import.
	let importPlan = $state.raw<TaskImportPlan | null>(null);
	let importPreviewOpen = $state(false);
	// What to do with items that changed in the app after the backup was made.
	let importNewerPolicy = $state<NewerLocalPolicy>('keep');

	const importPlanCounts = $derived(importPlan ? importPlan.counts[importNewerPolicy] : null);
	const importPlanChanges = $derived(importPlanCounts ? countBackupChanges(importPlanCounts) : 0);
	const importNewerCount = $derived(importPlan?.counts.keep.newerLocal ?? 0);

	// Lines of the preview. A line with zero is left out, so the window says
	// only what will happen.
	const importPreviewRows = $derived.by((): BackupImportPreviewRow[] => {
		const plan = importPlan;
		const counts = importPlanCounts;
		if (!plan || !counts) return [];
		const rows: BackupImportPreviewRow[] = [];
		const add = (label: string, value: number, tone?: BackupImportPreviewRow['tone']) => {
			if (value > 0) rows.push({ label, value, tone });
		};
		if (plan.ownership === 'same') {
			add($t('import_preview.row_added'), countBackupAdded(counts));
			add($t('import_preview.row_updated'), counts.updated);
			add($t('import_preview.row_from_trash'), counts.restoredFromTrash);
			add($t('settings.import_export.preview_relinked'), counts.relinked);
			add($t('import_preview.row_unchanged'), counts.unchanged);
			// A task that comes back next to one of the same title (written again
			// after the deletion).
			add($t('settings.import_export.preview_collisions'), plan.collisions.tasks, 'warning');
		} else {
			add($t('settings.import_export.preview_add_tasks'), counts.added.tasks);
			add($t('settings.import_export.preview_add_lists'), counts.added.lists);
			add($t('settings.import_export.preview_add_subtasks'), counts.added.subtasks);
			add($t('settings.import_export.preview_merged_lists'), plan.merged.lists);
			add($t('settings.import_export.preview_collisions'), plan.collisions.tasks, 'warning');
		}
		add($t('import_preview.row_invalid'), plan.invalid, 'warning');
		return rows;
	});

	// The confirming button is named after what it does.
	const importConfirmLabel = $derived.by(() => {
		const plan = importPlan;
		const counts = importPlanCounts;
		if (!plan || !counts) return '';
		if (plan.ownership === 'foreign') {
			return counts.added.tasks > 0
				? $t('settings.import_export.preview_confirm_add_tasks', {
						values: { count: counts.added.tasks }
					})
				: $t('settings.import_export.preview_confirm_add');
		}
		return importNewerPolicy === 'restore' && importNewerCount > 0
			? $t('import_preview.confirm_restore_replace', { values: { count: importNewerCount } })
			: $t('import_preview.confirm_restore');
	});

	// Password prompt for importing a portable (password-protected) backup
	let importNeedsPassword = $state(false);
	let importPassword = $state('');
	let importPasswordVisible = $state(false);

	let fileInput: HTMLInputElement;

	async function handleExportDecrypted() {
		if (!showDecryptedWarning) {
			showDecryptedWarning = true;
			return;
		}
		showDecryptedWarning = false;
		isExportingDecrypted = true;
		try {
			await dataExportService.exportDecrypted();
			toast.success($t('settings.import_export.export_success'));
		} catch (err: unknown) {
			logger.error('Export decrypted failed:', err);
			toast.error($t('settings.import_export.export_error'));
		} finally {
			isExportingDecrypted = false;
		}
	}

	async function handleExportEncrypted() {
		isExportingEncrypted = true;
		try {
			await dataExportService.exportEncrypted();
			toast.success($t('settings.import_export.export_success'));
		} catch (err: unknown) {
			logger.error('Export encrypted failed:', err);
			toast.error($t('settings.import_export.export_error'));
		} finally {
			isExportingEncrypted = false;
		}
	}

	async function handleExportPortable(e: Event) {
		e.preventDefault();
		if (!portablePassword) return;
		if (portablePassword.length < 8) {
			portableError = $t('settings.import_export.portable_password_too_short');
			return;
		}
		isExportingPortable = true;
		portableError = null;
		try {
			await dataExportService.exportEncryptedPortable(portablePassword);
			toast.success($t('settings.import_export.export_success'));
			showPortableForm = false;
			portablePassword = '';
		} catch (err: unknown) {
			logger.error('Export portable failed:', err);
			portableError = err instanceof Error ? err.message : $t('settings.import_export.export_error');
		} finally {
			isExportingPortable = false;
		}
	}

	function handleFileChange(e: Event) {
		const input = e.target as HTMLInputElement;
		importFile = input.files?.[0] ?? null;
		importResult = null;
		importError = null;
		// A new file selection invalidates any pending password prompt.
		importNeedsPassword = false;
		importPassword = '';
		importPlan = null;
	}

	async function handleImport() {
		if (!importFile) return;

		const MAX_SIZE = 50 * 1024 * 1024;
		if (importFile.size > MAX_SIZE) {
			importError = $t('settings.import_export.import_file_too_large', {
				values: {
					size: Math.round(importFile.size / 1024 / 1024),
					limit: Math.round(MAX_SIZE / 1024 / 1024)
				}
			});
			return;
		}

		// Detect a portable (password-protected) backup and prompt for the
		// password before reading it. Once the prompt is shown the form's submit
		// calls back into handleImport with importPassword set.
		if (!importNeedsPassword) {
			try {
				const text = await importFile.text();
				if (dataImportService.isPortableEncryptedText(text)) {
					importNeedsPassword = true;
					return;
				}
			} catch {
				// Fall through - the analysis will surface a precise parse error.
			}
		}

		// Step 1: read the file and work out what importing it would do. Nothing
		// is written here; the answer goes to the preview.
		isAnalyzing = true;
		importResult = null;
		importError = null;
		try {
			importPlan = await dataImportService.analyzeFile(importFile, importPassword || undefined);
			importNewerPolicy = 'keep';
			importNeedsPassword = false;
			importPassword = '';
			importPreviewOpen = true;
		} catch (err: unknown) {
			// A wrong password keeps the prompt open, with the reason above it.
			logger.error('Reading the backup failed:', err);
			importError = err instanceof Error ? err.message : $t('settings.import_export.import_error');
		} finally {
			isAnalyzing = false;
		}
	}

	// Step 2: the user confirmed the preview.
	async function confirmImport() {
		const plan = importPlan;
		if (!plan || isImporting) return;
		importPreviewOpen = false;
		isImporting = true;
		importError = null;
		try {
			const result = await plan.apply({ newerLocal: importNewerPolicy });
			importResult = result;
			toast.success(
				$t('settings.import_export.import_success', {
					values: {
						lists: result.listsImported,
						tasks: result.tasksImported,
						subtasks: result.subtasksImported
					},
					default: `Import complete: ${result.listsImported} lists, ${result.tasksImported} tasks, ${result.subtasksImported} subtasks`
				})
			);
			// Reset file input
			importFile = null;
			if (fileInput) fileInput.value = '';
		} catch (err: unknown) {
			logger.error('Import failed:', err);
			importError = err instanceof Error ? err.message : $t('settings.import_export.import_error');
		} finally {
			isImporting = false;
			importPlan = null;
		}
	}

	// The preview was closed without confirming: forget the decrypted file.
	function dismissImportPreview() {
		if (isImporting) return;
		importPreviewOpen = false;
		importPlan = null;
	}

	function cancelImportPassword() {
		importNeedsPassword = false;
		importPassword = '';
		importError = null;
	}
</script>

<SettingsLayout title={$t('settings.import_export.title')} backHref="/settings">
	<div class="space-y-6">
		<!-- Export section -->
		<Card>
			<CardHeader>
				<CardTitle class="text-base flex items-center gap-2">
					<FileDown class="h-4 w-4 text-muted-foreground" />
					{$t('settings.import_export.export_title')}
				</CardTitle>
				<CardDescription>{$t('settings.import_export.export_description')}</CardDescription>
			</CardHeader>
			<CardContent class="space-y-4">
				<!-- Decrypted export -->
				<div class="flex flex-col sm:flex-row sm:items-center gap-3 p-4 rounded-lg border bg-muted/30">
					<div class="flex-1 min-w-0">
						<div class="font-medium text-sm">{$t('settings.import_export.export_decrypted_title')}</div>
						<div class="text-sm text-muted-foreground mt-0.5">
							{$t('settings.import_export.export_decrypted_description')}
						</div>
					</div>
					<Button
						variant="outline"
						onclick={handleExportDecrypted}
						disabled={isExportingDecrypted || isExportingEncrypted || isExportingPortable}
						class="shrink-0"
					>
						{#if isExportingDecrypted}
							{$t('settings.import_export.exporting')}
						{:else}
							{$t('settings.import_export.export_decrypted_button')}
						{/if}
					</Button>
				</div>

				{#if showDecryptedWarning}
					<div class="flex items-start gap-2 rounded-md bg-amber-50 dark:bg-amber-950/40 px-3 py-2">
						<AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
						<div class="text-xs text-amber-700 dark:text-amber-400">
							<p class="font-medium">{$t('settings.import_export.export_decrypted_warning_title')}</p>
							<p class="mt-1">{$t('settings.import_export.export_decrypted_warning_body')}</p>
							<div class="mt-2 flex gap-2">
								<Button
									variant="destructive"
									size="sm"
									onclick={handleExportDecrypted}
									disabled={isExportingDecrypted}
								>
									{isExportingDecrypted ? $t('settings.import_export.exporting') : $t('settings.import_export.export_anyway_button')}
								</Button>
								<Button
									variant="outline"
									size="sm"
									onclick={() => showDecryptedWarning = false}
								>
									{$t('common.cancel')}
								</Button>
							</div>
						</div>
					</div>
				{/if}

				<!-- Encrypted export -->
				<div class="flex flex-col sm:flex-row sm:items-center gap-3 p-4 rounded-lg border bg-muted/30">
					<div class="flex-1 min-w-0">
						<div class="font-medium text-sm">{$t('settings.import_export.export_encrypted_title')}</div>
						<div class="text-sm text-muted-foreground mt-0.5">
							{$t('settings.import_export.export_encrypted_description')}
						</div>
					</div>
					<Button
						variant="outline"
						onclick={handleExportEncrypted}
						disabled={isExportingDecrypted || isExportingEncrypted || isExportingPortable}
						class="shrink-0"
					>
						{#if isExportingEncrypted}
							{$t('settings.import_export.exporting')}
						{:else}
							{$t('settings.import_export.export_encrypted_button')}
						{/if}
					</Button>
				</div>

				<!-- Portable encrypted export (password-protected, cross-account) -->
				<div class="flex flex-col gap-3 p-4 rounded-lg border bg-muted/30">
					<div class="flex flex-col sm:flex-row sm:items-center gap-3">
						<div class="flex-1 min-w-0">
							<div class="font-medium text-sm">
								{$t('settings.import_export.export_portable_title')}
							</div>
							<div class="text-sm text-muted-foreground mt-0.5">
								{$t('settings.import_export.export_portable_description')}
							</div>
						</div>
						{#if !showPortableForm}
							<Button
								variant="outline"
								onclick={() => {
									showPortableForm = true;
									portableError = null;
								}}
								disabled={isExportingDecrypted || isExportingEncrypted || isExportingPortable}
								class="shrink-0"
							>
								{$t('settings.import_export.export_portable_button')}
							</Button>
						{/if}
					</div>
					<div class="flex items-start gap-2 rounded-md bg-amber-50 dark:bg-amber-950/40 px-3 py-2">
						<AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
						<p class="text-xs text-amber-700 dark:text-amber-400">
							{$t('settings.import_export.export_portable_warning')}
						</p>
					</div>
					{#if showPortableForm}
						<form onsubmit={handleExportPortable} class="space-y-2">
							<div class="relative">
								<input
									type={portablePasswordVisible ? 'text' : 'password'}
									bind:value={portablePassword}
									placeholder={$t('settings.import_export.portable_password_placeholder')}
									disabled={isExportingPortable}
									class="w-full rounded-md border border-input bg-background px-3 py-2 pe-9 text-sm outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
								/>
								<button
									type="button"
									onclick={() => (portablePasswordVisible = !portablePasswordVisible)}
									class="absolute inset-e-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
									tabindex={-1}
								>
									{#if portablePasswordVisible}
										<EyeOff class="h-4 w-4" />
									{:else}
										<Eye class="h-4 w-4" />
									{/if}
								</button>
							</div>
							{#if portableError}
								<p class="text-xs text-destructive">{portableError}</p>
							{/if}
							<div class="flex gap-2">
								<Button type="submit" size="sm" disabled={isExportingPortable || !portablePassword}>
									{isExportingPortable
										? $t('settings.import_export.portable_encrypting')
										: $t('settings.import_export.portable_encrypt_button')}
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onclick={() => {
										showPortableForm = false;
										portablePassword = '';
										portableError = null;
									}}
								>
									{$t('common.cancel')}
								</Button>
							</div>
						</form>
					{/if}
				</div>
			</CardContent>
		</Card>

		<!-- Import section -->
		<Card>
			<CardHeader>
				<CardTitle class="text-base flex items-center gap-2">
					<FileUp class="h-4 w-4 text-muted-foreground" />
					{$t('settings.import_export.import_title')}
				</CardTitle>
				<CardDescription>
					{$t('settings.import_export.import_section_description')}
				</CardDescription>
			</CardHeader>
			<CardContent class="space-y-4">
				{#if importError}
					<Alert variant="destructive">
						<AlertDescription>{importError}</AlertDescription>
					</Alert>
				{/if}

				{#if importResult}
					<Alert>
						<AlertDescription>
							{$t('settings.import_export.import_success', {
								values: {
									lists: importResult.listsImported,
									tasks: importResult.tasksImported,
									subtasks: importResult.subtasksImported
								},
								default: `Import complete: ${importResult.listsImported} lists, ${importResult.tasksImported} tasks, ${importResult.subtasksImported} subtasks`
							})}
							{#if importResult.restoredFromTrash > 0}
								<p class="mt-1 text-xs text-muted-foreground">
									{$t('settings.import_export.import_restored_from_trash', {
										values: { count: importResult.restoredFromTrash }
									})}
								</p>
							{/if}
							{#if importResult.relinked > 0}
								<p class="mt-1 text-xs text-muted-foreground">
									{$t('settings.import_export.import_relinked', {
										values: { count: importResult.relinked }
									})}
								</p>
							{/if}
							{#if importResult.skipped > 0}
								<p class="mt-1 text-xs text-muted-foreground">
									{$t('settings.import_export.import_unchanged', {
										values: { count: importResult.skipped }
									})}
								</p>
							{/if}
						</AlertDescription>
					</Alert>
					{#if importResult.errors && importResult.errors.length > 0}
						<div class="flex items-start gap-2 rounded-md bg-amber-50 dark:bg-amber-950/40 px-3 py-2">
							<AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
							<div class="text-xs text-amber-700 dark:text-amber-400">
								<p class="font-medium">
									{$t('settings.import_export.import_errors_title', {
										values: { count: importResult.errors.length },
										default: `Import errors (${importResult.errors.length}):`
									})}
								</p>
								<ul class="mt-1 list-disc list-inside space-y-0.5">
									{#each importResult.errors.slice(0, 10) as error}
										<li>{error}</li>
									{/each}
									{#if importResult.errors.length > 10}
										<li>
											{$t('settings.import_export.import_errors_more', {
												values: { count: importResult.errors.length - 10 },
												default: `...and ${importResult.errors.length - 10} more`
											})}
										</li>
									{/if}
								</ul>
							</div>
						</div>
					{/if}
				{/if}

				<div class="flex flex-col sm:flex-row gap-3">
					<div class="flex flex-1 items-center gap-3 min-w-0">
						<input
							bind:this={fileInput}
							type="file"
							accept=".json"
							onchange={handleFileChange}
							class="sr-only"
						/>
						<Button variant="outline" onclick={() => fileInput?.click()} class="shrink-0">
							{$t('settings.import_export.import_select_file')}
						</Button>
						<span class="truncate text-sm text-muted-foreground">
							{importFile ? importFile.name : $t('settings.import_export.import_no_file')}
						</span>
					</div>
					<Button
						onclick={handleImport}
						disabled={!importFile || importBusy || importNeedsPassword}
						class="shrink-0"
					>
						{#if isAnalyzing}
							{$t('import_preview.checking')}
						{:else if isImporting}
							{$t('settings.import_export.importing')}
						{:else}
							{$t('settings.import_export.import_button')}
						{/if}
					</Button>
				</div>

				<!-- Password prompt for a portable (password-protected) backup -->
				{#if importNeedsPassword}
					<form
						onsubmit={(e) => {
							e.preventDefault();
							handleImport();
						}}
						class="space-y-2 rounded-md border border-primary/40 p-3"
					>
						<p class="text-xs text-muted-foreground">
							{$t('settings.import_export.import_encrypted_prompt')}
						</p>
						<div class="relative">
							<input
								type={importPasswordVisible ? 'text' : 'password'}
								bind:value={importPassword}
								placeholder={$t('settings.import_export.import_password_placeholder')}
								disabled={importBusy}
								class="w-full rounded-md border border-input bg-background px-3 py-2 pe-9 text-sm outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
							/>
							<button
								type="button"
								onclick={() => (importPasswordVisible = !importPasswordVisible)}
								class="absolute inset-e-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
								tabindex={-1}
							>
								{#if importPasswordVisible}
									<EyeOff class="h-4 w-4" />
								{:else}
									<Eye class="h-4 w-4" />
								{/if}
							</button>
						</div>
						<!-- An automatic backup has no export password: its key is the
						     recovery phrase, which the import accepts in this field. -->
						<p class="text-xs text-muted-foreground">
							{$t('settings.import_export.import_encrypted_phrase_hint')}
						</p>
						<div class="flex gap-2">
							<Button type="submit" size="sm" disabled={importBusy || !importPassword}>
								{isAnalyzing
									? $t('import_preview.checking')
									: $t('settings.import_export.import_decrypt_button')}
							</Button>
							<Button type="button" variant="outline" size="sm" onclick={cancelImportPassword}>
								{$t('common.cancel')}
							</Button>
						</div>
					</form>
				{/if}

				<!-- Info notes -->
				<div class="rounded-lg border bg-muted/30 p-4 space-y-2">
					<div class="flex items-center gap-2 text-sm font-medium">
						<Info class="h-4 w-4 text-muted-foreground" />
						{$t('settings.import_export.import_notes_title')}
					</div>
					<ul class="text-sm text-muted-foreground space-y-1 ms-6 list-disc">
						<li>{$t('settings.import_export.import_note_1')}</li>
						<li>{$t('settings.import_export.import_note_2')}</li>
						<li>{$t('settings.import_export.import_note_3')}</li>
					</ul>
				</div>
			</CardContent>
		</Card>
	</div>

	{#if importPlan}
		<BackupImportPreviewDialog
			bind:open={importPreviewOpen}
			bind:policy={importNewerPolicy}
			ownership={importPlan.ownership}
			localOnly={$isLocalOnly}
			rows={importPreviewRows}
			newerCount={importNewerCount}
			changes={importPlanChanges}
			confirmLabel={importConfirmLabel}
			onconfirm={confirmImport}
			oncancel={dismissImportPreview}
		/>
	{/if}
</SettingsLayout>
