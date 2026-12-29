<script lang="ts">
  import {
    SettingsLayout,
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    CardDescription,
    LoadingSpinner,
    Progress,
    BackupImportPreviewDialog,
    type BackupImportPreviewRow
  } from '@reborn/ui';
  import {
    Download,
    Upload,
    FolderArchive,
    FolderInput,
    FileJson,
    FileText,
    KeyRound,
    Eye,
    EyeOff,
    AlertTriangle
  } from '@lucide/svelte';
  import { t } from '$lib/stores/i18n.store';
  import { foldersStore } from '$lib/stores/folders.store';
  import { tagsStore } from '$lib/stores/tags.store';
  import { getAllNotes } from '$lib/services/note.service';
  import {
    exportNotesAsZip,
    exportJsonBackup,
    exportEncryptedBackup,
    importMarkdownFiles,
    importFolder,
    analyzeJsonBackup,
    isEncryptedBackup,
    isPortableBackup,
    type BackupImportPlan,
    type ImportBackupResult,
    type ImportFolderResult,
    type ImportMarkdownResult,
    type ImportProgress
  } from '$lib/services/export-import.service';
  import type { DuplicateStrategy } from '$lib/services/import-dedup-utils';
  import {
    countImportableFlatMarkdownFiles,
    countImportableMarkdownFiles,
    getRootFolderName,
    MARKDOWN_FILE_ACCEPT
  } from '$lib/services/markdown-import-utils';
  import { notesStore } from '$lib/stores/notes.store';
  import { authStore } from '$lib/stores/auth.store';
  import MarkdownImportStrategyPicker from '$lib/components/import/MarkdownImportStrategyPicker.svelte';
  import ImportResultSummary from '$lib/components/import/ImportResultSummary.svelte';
  import { createLogger, countBackupChanges, type NewerLocalPolicy } from '@reborn/utils';

  const logger = createLogger('notes:import-export');

  // ── Export state ─────────────────────────────────────────────────
  // Tracks which export is currently running so we can show a spinner under
  // the matching section (instead of a single boolean that would either show
  // three spinners or none of them).
  type ExportKind = 'zip' | 'backup' | 'encrypted';
  let exportingKind = $state<ExportKind | null>(null);
  const exporting = $derived(exportingKind !== null);

  // Export encrypted backup
  let showExportPasswordForm = $state(false);
  let exportPassword = $state('');
  let exportPasswordVisible = $state(false);
  let exportError = $state<string | null>(null);

  // ── Import state ─────────────────────────────────────────────────
  let importing = $state(false);
  let importResult = $state<ImportMarkdownResult | null>(null);
  let importInputEl = $state<HTMLInputElement | null>(null);
  let backupImportInputEl = $state<HTMLInputElement | null>(null);

  // Pending file selection awaiting a duplicate-strategy choice.
  // Same shape for both single-file and folder imports — UI shows a strategy
  // picker with file count, then runs the import with the chosen strategy.
  let pendingMdFiles = $state<File[] | null>(null);
  let pendingMdStrategy = $state<DuplicateStrategy>('rename');
  // Files the importer will actually read (Markdown/text extension); the
  // picker's `accept` is only a hint, so a .zip can still end up here.
  const pendingMdCount = $derived(
    pendingMdFiles ? countImportableFlatMarkdownFiles(pendingMdFiles) : 0
  );
  // Live progress reported by the importer service. Mirrors `pendingMdFiles`
  // lifecycle: set when the import starts, cleared when it finishes.
  let mdProgress = $state<ImportProgress | null>(null);

  // Import folder (Obsidian-style vault)
  let importingFolder = $state(false);
  let folderImportResult = $state<ImportFolderResult | null>(null);
  let folderImportInputEl = $state<HTMLInputElement | null>(null);
  let pendingFolderFiles = $state<File[] | null>(null);
  let pendingFolderStrategy = $state<DuplicateStrategy>('rename');
  // Overwrite-only option: merge frontmatter tags into the note's existing
  // tags instead of replacing them, so tags added in the app survive
  // re-imports. Default ON - silent tag loss is the worse failure mode.
  let pendingFolderPreserveTags = $state(true);
  // Convert relative .md links between the imported files into internal note
  // links. Opt-in, default OFF (it diverges the app copy from the source files).
  let pendingFolderRewriteLinks = $state(false);
  let pendingFolderMdCount = $state(0);
  // Name of the directory the user picked (first webkitRelativePath segment)
  // + whether to recreate it as the top-level folder. Default ON: "I picked
  // folder X, I get folder X" - and re-imports of the same directory then
  // refresh that folder in place instead of scattering content at the root.
  let pendingFolderRootName = $state<string | null>(null);
  let pendingFolderKeepRoot = $state(true);
  let folderProgress = $state<ImportProgress | null>(null);
  const folderImportDestination = $derived(
    pendingFolderKeepRoot && pendingFolderRootName !== null
      ? pendingFolderRootName
      : $t('nav.all_notes')
  );

  // Import JSON backup: file -> (password) -> analysis without writing ->
  // preview of what the import will do -> the import itself.
  let analyzingBackup = $state(false);
  let importingBackup = $state(false);
  const backupBusy = $derived(analyzingBackup || importingBackup);
  let backupImportResult = $state<ImportBackupResult | null>(null);
  let backupFileContent = $state<string | null>(null);
  let backupFileName = $state('');
  let backupNeedsPassword = $state(false);
  // True only for portable (v3) backups. Only such a backup can be an automatic
  // one, whose key is the recovery phrase: drives the hint under the field.
  let backupIsPortable = $state(false);
  let backupPassword = $state('');
  let backupPasswordVisible = $state(false);
  let backupError = $state<string | null>(null);
  let backupProgress = $state<ImportProgress | null>(null);
  // The analysed backup, waiting for the answer in the preview. It holds the
  // decrypted file in memory only, and is dropped on cancel and after the import.
  let backupPlan = $state.raw<BackupImportPlan | null>(null);
  let backupPreviewOpen = $state(false);
  // What to do with items that changed in the app after the backup was made.
  let backupNewerPolicy = $state<NewerLocalPolicy>('keep');

  const backupPlanCounts = $derived(backupPlan ? backupPlan.counts[backupNewerPolicy] : null);
  const backupPlanChanges = $derived(backupPlanCounts ? countBackupChanges(backupPlanCounts) : 0);
  const backupNewerCount = $derived(backupPlan?.counts.keep.newerLocal ?? 0);

  // Lines of the preview. A line with zero is left out, so the window says
  // only what will happen; the exceptions are the lines that carry the answer
  // on their own ("no change" for a restore).
  const backupPreviewRows = $derived.by((): BackupImportPreviewRow[] => {
    const plan = backupPlan;
    const counts = backupPlanCounts;
    if (!plan || !counts) return [];
    const rows: BackupImportPreviewRow[] = [];
    const add = (label: string, value: number, tone?: BackupImportPreviewRow['tone']) => {
      if (value > 0) rows.push({ label, value, tone });
    };
    if (plan.ownership === 'same') {
      add(
        $t('import_preview.row_added'),
        counts.added.notes + counts.added.folders + counts.added.tags
      );
      add($t('import_preview.row_updated'), counts.updated);
      add($t('import_preview.row_from_trash'), counts.restoredFromTrash);
      add($t('settings_page.export_import.preview_relinked'), counts.relinked);
      add($t('import_preview.row_unchanged'), counts.unchanged);
      // A note that comes back next to one of the same title (written again
      // after the deletion, or re-created by folder sync).
      add($t('settings_page.export_import.preview_collisions'), plan.collisions.notes, 'warning');
    } else {
      add($t('settings_page.export_import.preview_add_notes'), counts.added.notes);
      add($t('settings_page.export_import.preview_add_folders'), counts.added.folders);
      add($t('settings_page.export_import.preview_add_tags'), counts.added.tags);
      add($t('settings_page.export_import.preview_merged_folders'), plan.merged.folders);
      add($t('settings_page.export_import.preview_merged_tags'), plan.merged.tags);
      add($t('settings_page.export_import.preview_collisions'), plan.collisions.notes, 'warning');
    }
    add($t('import_preview.row_invalid'), plan.invalid, 'warning');
    return rows;
  });

  // The confirming button is named after what it does.
  const backupConfirmLabel = $derived.by(() => {
    const plan = backupPlan;
    const counts = backupPlanCounts;
    if (!plan || !counts) return '';
    if (plan.ownership === 'foreign') {
      return counts.added.notes > 0
        ? $t('settings_page.export_import.preview_confirm_add_notes', {
            values: { count: counts.added.notes }
          })
        : $t('settings_page.export_import.preview_confirm_add');
    }
    return backupNewerPolicy === 'restore' && backupNewerCount > 0
      ? $t('import_preview.confirm_restore_replace', { values: { count: backupNewerCount } })
      : $t('import_preview.confirm_restore');
  });

  // ── Export handlers ──────────────────────────────────────────────

  // Which export failed last: said in that export's row, not only in the
  // console (guideline 02; a sandboxed desktop build once failed every export
  // without a word, smoke test 2026-11-24).
  let exportFailedKind = $state<'zip' | 'backup' | null>(null);

  async function handleExportAllZip() {
    exportingKind = 'zip';
    exportFailedKind = null;
    try {
      const allNotes = await getAllNotes();
      await exportNotesAsZip(allNotes, $foldersStore, 'reborn-notes-export');
    } catch (e: unknown) {
      logger.error('Export failed:', e);
      exportFailedKind = 'zip';
    } finally {
      exportingKind = null;
    }
  }

  async function handleExportBackup() {
    exportingKind = 'backup';
    exportFailedKind = null;
    try {
      await exportJsonBackup();
    } catch (e: unknown) {
      logger.error('Backup export failed:', e);
      exportFailedKind = 'backup';
    } finally {
      exportingKind = null;
    }
  }

  async function handleExportEncrypted(e: Event) {
    e.preventDefault();
    if (!exportPassword) return;
    if (exportPassword.length < 8) {
      exportError = $t('settings_page.export_import.password_too_short');
      return;
    }
    exportingKind = 'encrypted';
    exportError = null;
    try {
      await exportEncryptedBackup(exportPassword);
      showExportPasswordForm = false;
      exportPassword = '';
    } catch (err: unknown) {
      // The raw message is for the log; the user gets the plain sentence.
      logger.error('Encrypted export failed:', err);
      exportError = $t('settings_page.export_import.export_failed');
    } finally {
      exportingKind = null;
    }
  }

  // ── Import handlers ──────────────────────────────────────────────

  function triggerImport() {
    importResult = null;
    pendingMdFiles = null;
    pendingMdStrategy = 'rename';
    importInputEl?.click();
  }

  function handleImportFilesSelected(e: Event) {
    const files = Array.from((e.target as HTMLInputElement).files ?? []);
    if (importInputEl) importInputEl.value = '';
    if (files.length === 0) return;
    // Show strategy picker before kicking off the import.
    pendingMdFiles = files;
  }

  function cancelMdImport() {
    pendingMdFiles = null;
  }

  async function runMdImport() {
    if (!pendingMdFiles) return;
    const files = pendingMdFiles;
    const strategy = pendingMdStrategy;
    pendingMdFiles = null;

    importing = true;
    importResult = null;
    mdProgress = { phase: 'reading', current: 0, total: files.length };
    try {
      const result = await importMarkdownFiles(files, undefined, strategy, (p) => {
        mdProgress = p;
      });
      importResult = result;
      await Promise.all([notesStore.refresh(), foldersStore.refresh()]);
    } catch (err: unknown) {
      importResult = {
        imported: 0,
        skippedNonMarkdown: 0,
        skippedTooLarge: 0,
        duplicatesSkipped: 0,
        duplicatesOverwritten: 0,
        duplicatesRenamed: 0,
        duplicatesUnchanged: 0,
        strippedCount: 0,
        errors: [err instanceof Error ? err.message : 'Import failed']
      };
    } finally {
      importing = false;
      mdProgress = null;
    }
  }

  // ── Folder import handlers ────────────────────────────────────────

  function triggerFolderImport() {
    folderImportResult = null;
    pendingFolderFiles = null;
    pendingFolderStrategy = 'rename';
    pendingFolderPreserveTags = true;
    pendingFolderRewriteLinks = false;
    pendingFolderMdCount = 0;
    pendingFolderRootName = null;
    pendingFolderKeepRoot = true;
    folderImportInputEl?.click();
  }

  function handleFolderFilesSelected(e: Event) {
    const files = Array.from((e.target as HTMLInputElement).files ?? []);
    if (folderImportInputEl) folderImportInputEl.value = '';
    if (files.length === 0) return;
    pendingFolderFiles = files;
    pendingFolderMdCount = countImportableMarkdownFiles(files);
    pendingFolderRootName = getRootFolderName(files);
  }

  function cancelFolderImport() {
    pendingFolderFiles = null;
    pendingFolderMdCount = 0;
    pendingFolderRootName = null;
  }

  async function runFolderImport() {
    if (!pendingFolderFiles) return;
    const files = pendingFolderFiles;
    const strategy = pendingFolderStrategy;
    const keepRootFolder = pendingFolderKeepRoot && pendingFolderRootName !== null;
    const tagsOnOverwrite = pendingFolderPreserveTags ? ('merge' as const) : ('replace' as const);
    const rewriteInterNoteLinks = pendingFolderRewriteLinks;
    const initialMdCount = pendingFolderMdCount;
    pendingFolderFiles = null;
    pendingFolderMdCount = 0;
    pendingFolderRootName = null;

    importingFolder = true;
    folderImportResult = null;
    // Seed with the pre-filter count so the progress bar appears immediately;
    // the importer re-applies its own filters and reports `total` precisely.
    folderProgress = { phase: 'reading', current: 0, total: initialMdCount };
    try {
      const result = await importFolder(
        files,
        strategy,
        (p) => {
          folderProgress = p;
        },
        { keepRootFolder, tagsOnOverwrite, rewriteInterNoteLinks }
      );
      folderImportResult = result;
      await Promise.all([
        notesStore.refresh(),
        foldersStore.refresh(),
        tagsStore.refresh()
      ]);
    } catch (err: unknown) {
      folderImportResult = {
        imported: 0,
        foldersCreated: 0,
        tagsCreated: 0,
        skippedNonMarkdown: 0,
        skippedTooLarge: 0,
        skippedHidden: 0,
        duplicatesSkipped: 0,
        duplicatesOverwritten: 0,
        duplicatesRenamed: 0,
        duplicatesUnchanged: 0,
        strippedCount: 0,
        errors: [err instanceof Error ? err.message : 'Import failed'],
        pathToNoteId: {},
        linksRewritten: 0
      };
    } finally {
      importingFolder = false;
      folderProgress = null;
    }
  }

  // ── Backup import handlers ────────────────────────────────────────

  function triggerBackupImport() {
    backupImportResult = null;
    backupError = null;
    backupFileContent = null;
    backupNeedsPassword = false;
    backupIsPortable = false;
    backupPassword = '';
    backupPlan = null;
    backupImportInputEl?.click();
  }

  async function handleBackupFileSelected(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;

    const MAX_SIZE = 50 * 1024 * 1024;
    if (file.size > MAX_SIZE) {
      backupError = $t('settings_page.export_import.import_file_too_large', {
        values: {
          size: Math.round(file.size / 1024 / 1024),
          limit: Math.round(MAX_SIZE / 1024 / 1024)
        }
      });
      if (backupImportInputEl) backupImportInputEl.value = '';
      return;
    }

    backupFileName = file.name;
    const raw = await file.text();
    backupFileContent = raw;
    if (backupImportInputEl) backupImportInputEl.value = '';

    if (isEncryptedBackup(raw)) {
      backupNeedsPassword = true;
      backupIsPortable = isPortableBackup(raw);
    } else {
      await analyzeBackup(raw);
    }
  }

  async function handleBackupPasswordSubmit(e: Event) {
    e.preventDefault();
    if (!backupFileContent || !backupPassword) return;
    await analyzeBackup(backupFileContent, backupPassword);
  }

  // Step 1: read the file and work out what importing it would do. Nothing is
  // written here; the answer goes to the preview.
  async function analyzeBackup(raw: string, password?: string) {
    analyzingBackup = true;
    backupError = null;
    backupImportResult = null;
    try {
      backupPlan = await analyzeJsonBackup(raw, password);
      backupNewerPolicy = 'keep';
      backupNeedsPassword = false;
      backupFileContent = null;
      backupPassword = '';
      backupPreviewOpen = true;
    } catch (err: unknown) {
      // A wrong password keeps the prompt open, with the reason under the field.
      backupError = err instanceof Error ? err.message : 'Import failed';
    } finally {
      analyzingBackup = false;
    }
  }

  // Step 2: the user confirmed the preview.
  async function confirmBackupImport() {
    const plan = backupPlan;
    if (!plan || importingBackup) return;
    backupPreviewOpen = false;
    importingBackup = true;
    backupError = null;
    backupProgress = null;
    try {
      backupImportResult = await plan.apply({ newerLocal: backupNewerPolicy }, (p) => {
        backupProgress = p;
      });
      await Promise.all([
        notesStore.refresh(),
        foldersStore.refresh(),
        tagsStore.refresh()
      ]);
    } catch (err: unknown) {
      backupError = err instanceof Error ? err.message : 'Import failed';
    } finally {
      importingBackup = false;
      backupProgress = null;
      backupPlan = null;
    }
  }

  // The preview was closed without confirming: forget the decrypted file.
  function dismissBackupPreview() {
    if (importingBackup) return;
    backupPreviewOpen = false;
    backupPlan = null;
  }

  function cancelBackupImport() {
    backupNeedsPassword = false;
    backupIsPortable = false;
    backupFileContent = null;
    backupPassword = '';
    backupError = null;
  }
</script>

<svelte:head>
  <title>{$t('settings_page.export_import.title')} - re/notes</title>
</svelte:head>

<SettingsLayout title={$t('settings_page.export_import.title')} backHref="/settings">
  <div class="space-y-6 px-4 sm:px-0">
    <!-- Export section -->
    <Card>
      <CardHeader>
        <CardTitle class="text-base flex items-center gap-2">
          <Download class="h-4 w-4 text-muted-foreground" />
          {$t('settings_page.export_import.hub_export_desc')}
        </CardTitle>
      </CardHeader>
      <CardContent class="space-y-4">
        <!-- Export all notes as ZIP -->
        <div class="p-4 rounded-lg border bg-muted/30">
          <div class="flex flex-col sm:flex-row sm:items-center gap-3">
            <div class="flex items-center gap-3 flex-1 min-w-0">
              <FolderArchive class="h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p class="text-sm font-medium">{$t('settings_page.export_import.export_all')}</p>
                <p class="text-xs text-muted-foreground">
                  {$t('settings_page.export_import.export_all_desc')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onclick={handleExportAllZip}
              disabled={exporting}
              class="flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-50"
            >
              <Download class="h-3.5 w-3.5" />
              {exportingKind === 'zip'
                ? $t('settings_page.export_import.exporting')
                : $t('settings_page.export_import.export_zip')}
            </button>
          </div>
          {#if exportingKind === 'zip'}
            <div
              class="mt-3 flex items-center gap-2 rounded-md border bg-background px-3 py-2.5 text-xs text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              <LoadingSpinner size="sm" />
              <span>{$t('settings_page.export_import.export_status_zip')}</span>
            </div>
          {/if}
          {#if exportFailedKind === 'zip'}
            <p role="alert" class="mt-3 flex items-start gap-2 text-xs text-destructive">
              <AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{$t('settings_page.export_import.export_failed')}</span>
            </p>
          {/if}
        </div>

        <!-- Export backup (account-encrypted JSON) -->
        <div class="p-4 rounded-lg border bg-muted/30 space-y-3">
          <div class="flex flex-col sm:flex-row sm:items-center gap-3">
            <div class="flex items-center gap-3 flex-1 min-w-0">
              <FileJson class="h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p class="text-sm font-medium">{$t('settings_page.export_import.export_backup')}</p>
                <p class="text-xs text-muted-foreground">
                  {$t('settings_page.export_import.export_backup_desc')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onclick={handleExportBackup}
              disabled={exporting}
              class="flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-50"
            >
              <Download class="h-3.5 w-3.5" />
              {exportingKind === 'backup'
                ? $t('settings_page.export_import.exporting')
                : $t('settings_page.export_import.export_json')}
            </button>
          </div>
          <div class="flex items-start gap-2 rounded-md bg-amber-50 dark:bg-amber-950/40 px-3 py-2">
            <AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <p class="text-xs text-amber-700 dark:text-amber-400">
              {$t('settings_page.export_import.export_backup_warning')}
            </p>
          </div>
          {#if exportingKind === 'backup'}
            <div
              class="flex items-center gap-2 rounded-md border bg-background px-3 py-2.5 text-xs text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              <LoadingSpinner size="sm" />
              <span>{$t('settings_page.export_import.export_status_backup')}</span>
            </div>
          {/if}
          {#if exportFailedKind === 'backup'}
            <p role="alert" class="flex items-start gap-2 text-xs text-destructive">
              <AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{$t('settings_page.export_import.export_failed')}</span>
            </p>
          {/if}
        </div>

        <!-- Export encrypted backup (password-protected, portable) -->
        <div class="p-4 rounded-lg border bg-muted/30 space-y-3">
          <div class="flex flex-col sm:flex-row sm:items-center gap-3">
            <div class="flex items-center gap-3 flex-1 min-w-0">
              <KeyRound class="h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p class="text-sm font-medium">
                  {$t('settings_page.export_import.export_encrypted')}
                </p>
                <p class="text-xs text-muted-foreground">
                  {$t('settings_page.export_import.export_encrypted_desc')}
                </p>
              </div>
            </div>
            {#if !showExportPasswordForm}
              <button
                type="button"
                onclick={() => {
                  showExportPasswordForm = true;
                  exportError = null;
                }}
                disabled={exporting}
                class="flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-50"
              >
                <Download class="h-3.5 w-3.5" />
                {$t('settings_page.export_import.export_btn')}
              </button>
            {/if}
          </div>
          <div class="flex items-start gap-2 rounded-md bg-amber-50 dark:bg-amber-950/40 px-3 py-2">
            <AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <p class="text-xs text-amber-700 dark:text-amber-400">
              {$t('settings_page.export_import.export_encrypted_warning')}
            </p>
          </div>
          {#if showExportPasswordForm}
            <form onsubmit={handleExportEncrypted} class="mt-3 space-y-2">
              <div class="relative">
                <input
                  type={exportPasswordVisible ? 'text' : 'password'}
                  bind:value={exportPassword}
                  placeholder={$t('settings_page.export_import.password_placeholder')}
                  disabled={exporting}
                  class="w-full rounded-md border border-input bg-background px-3 py-2 pe-9 text-sm outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
                />
                <button
                  type="button"
                  onclick={() => (exportPasswordVisible = !exportPasswordVisible)}
                  class="absolute inset-e-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  tabindex={-1}
                >
                  {#if exportPasswordVisible}
                    <EyeOff class="h-4 w-4" />
                  {:else}
                    <Eye class="h-4 w-4" />
                  {/if}
                </button>
              </div>
              {#if exportError}
                <p class="text-xs text-destructive">{exportError}</p>
              {/if}
              <div class="flex gap-2">
                <button
                  type="submit"
                  disabled={exporting || !exportPassword}
                  class="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  <Download class="h-3.5 w-3.5" />
                  {exportingKind === 'encrypted'
                    ? $t('settings_page.export_import.encrypting')
                    : $t('settings_page.export_import.export_encrypted_btn')}
                </button>
                <button
                  type="button"
                  onclick={() => {
                    showExportPasswordForm = false;
                    exportPassword = '';
                    exportError = null;
                  }}
                  class="rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent"
                >
                  {$t('settings_page.export_import.cancel')}
                </button>
              </div>
            </form>
            {#if exportingKind === 'encrypted'}
              <div
                class="flex items-center gap-2 rounded-md border bg-background px-3 py-2.5 text-xs text-muted-foreground"
                role="status"
                aria-live="polite"
              >
                <LoadingSpinner size="sm" />
                <span>{$t('settings_page.export_import.export_status_encrypted')}</span>
              </div>
            {/if}
          {/if}
        </div>
      </CardContent>
    </Card>

    <!-- Import section -->
    <Card>
      <CardHeader>
        <CardTitle class="text-base flex items-center gap-2">
          <Upload class="h-4 w-4 text-muted-foreground" />
          {$t('settings_page.export_import.hub_import_desc')}
        </CardTitle>
      </CardHeader>
      <CardContent class="space-y-4">
        <!-- Import from Markdown -->
        <div class="p-4 rounded-lg border bg-muted/30">
          <div class="flex flex-col sm:flex-row sm:items-center gap-3">
            <div class="flex items-center gap-3 flex-1 min-w-0">
              <FileText class="h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p class="text-sm font-medium">
                  {$t('settings_page.export_import.import_markdown')}
                </p>
                <p class="text-xs text-muted-foreground">
                  {$t('settings_page.export_import.import_markdown_desc')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onclick={triggerImport}
              disabled={importing || pendingMdFiles !== null}
              class="flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-50"
            >
              <Upload class="h-3.5 w-3.5" />
              {importing
                ? $t('settings_page.export_import.importing')
                : $t('settings_page.export_import.import_md')}
            </button>
          </div>

          {#if pendingMdFiles}
            <div class="mt-3 space-y-3 rounded-md border border-primary/40 bg-background p-3">
              <MarkdownImportStrategyPicker
                count={pendingMdCount}
                bind:strategy={pendingMdStrategy}
                promptVariant="root"
                radioGroupName="md-strategy"
              />
              <div class="flex gap-2">
                <button
                  type="button"
                  onclick={runMdImport}
                  disabled={importing || pendingMdCount === 0}
                  class="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  <Upload class="h-3.5 w-3.5" />
                  {$t('settings_page.export_import.dedup_start')}
                </button>
                <button
                  type="button"
                  onclick={cancelMdImport}
                  disabled={importing}
                  class="rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-50"
                >
                  {$t('settings_page.export_import.cancel')}
                </button>
              </div>
            </div>
          {/if}

          {#if importing}
            <div
              class="mt-3 rounded-md border bg-muted/40 px-3 py-2.5 text-xs space-y-2"
              role="status"
              aria-live="polite"
            >
              <div class="flex items-center gap-2 text-muted-foreground">
                <LoadingSpinner size="sm" />
                <span>
                  {#if mdProgress?.phase === 'indexing'}
                    {$t('settings_page.export_import.import_status_indexing')}
                  {:else if mdProgress && mdProgress.total > 0}
                    {$t('settings_page.export_import.import_status_reading', {
                      values: { current: mdProgress.current, total: mdProgress.total }
                    })}
                  {:else}
                    {$t('settings_page.export_import.import_status_starting')}
                  {/if}
                </span>
              </div>
              {#if mdProgress?.phase === 'reading' && mdProgress.total > 1}
                <Progress value={mdProgress.current} max={mdProgress.total} class="h-1.5" />
              {/if}
            </div>
          {/if}

          {#if importResult}
            <ImportResultSummary result={importResult} class="mt-3" />
          {/if}
        </div>

        <!-- Import folder (Obsidian-style vault) -->
        <div class="p-4 rounded-lg border bg-muted/30">
          <div class="flex flex-col sm:flex-row sm:items-center gap-3">
            <div class="flex items-center gap-3 flex-1 min-w-0">
              <FolderInput class="h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p class="text-sm font-medium">
                  {$t('settings_page.export_import.import_folder')}
                </p>
                <p class="text-xs text-muted-foreground">
                  {$t('settings_page.export_import.import_folder_desc')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onclick={triggerFolderImport}
              disabled={importingFolder || pendingFolderFiles !== null}
              class="flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-50"
            >
              <FolderInput class="h-3.5 w-3.5" />
              {importingFolder
                ? $t('settings_page.export_import.importing_folder')
                : $t('settings_page.export_import.import_folder_btn')}
            </button>
          </div>

          {#if pendingFolderFiles}
            <div class="mt-3 space-y-3 rounded-md border border-primary/40 bg-background p-3">
              <MarkdownImportStrategyPicker
                count={pendingFolderMdCount}
                bind:strategy={pendingFolderStrategy}
                promptVariant="folder"
                radioGroupName="folder-strategy"
                showPreserveTags={true}
                bind:preserveTags={pendingFolderPreserveTags}
                showRewriteLinks={true}
                bind:rewriteLinks={pendingFolderRewriteLinks}
              />
              {#if pendingFolderRootName !== null}
                <label class="flex items-start gap-2 text-xs cursor-pointer">
                  <input type="checkbox" bind:checked={pendingFolderKeepRoot} class="mt-0.5" />
                  <span>
                    <span class="font-medium">
                      {$t('settings_page.export_import.keep_root_label', {
                        values: { name: pendingFolderRootName }
                      })}
                    </span>
                    <span class="block text-muted-foreground">
                      {$t('settings_page.export_import.keep_root_destination', {
                        values: { path: folderImportDestination }
                      })}
                    </span>
                  </span>
                </label>
              {/if}
              <div class="flex gap-2">
                <button
                  type="button"
                  onclick={runFolderImport}
                  disabled={importingFolder || pendingFolderMdCount === 0}
                  class="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  <FolderInput class="h-3.5 w-3.5" />
                  {$t('settings_page.export_import.dedup_start')}
                </button>
                <button
                  type="button"
                  onclick={cancelFolderImport}
                  disabled={importingFolder}
                  class="rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-50"
                >
                  {$t('settings_page.export_import.cancel')}
                </button>
              </div>
            </div>
          {/if}

          {#if importingFolder}
            <div
              class="mt-3 rounded-md border bg-muted/40 px-3 py-2.5 text-xs space-y-2"
              role="status"
              aria-live="polite"
            >
              <div class="flex items-center gap-2 text-muted-foreground">
                <LoadingSpinner size="sm" />
                <span>
                  {#if folderProgress?.phase === 'indexing'}
                    {$t('settings_page.export_import.import_status_indexing')}
                  {:else if folderProgress && folderProgress.total > 0}
                    {$t('settings_page.export_import.import_status_reading', {
                      values: { current: folderProgress.current, total: folderProgress.total }
                    })}
                  {:else}
                    {$t('settings_page.export_import.import_status_starting')}
                  {/if}
                </span>
              </div>
              {#if folderProgress?.phase === 'reading' && folderProgress.total > 1}
                <Progress value={folderProgress.current} max={folderProgress.total} class="h-1.5" />
              {/if}
            </div>
          {/if}

          {#if folderImportResult}
            <ImportResultSummary result={folderImportResult} class="mt-3" />
          {/if}
        </div>

        <!-- Import JSON backup -->
        <div class="p-4 rounded-lg border bg-muted/30">
          <div class="flex flex-col sm:flex-row sm:items-center gap-3">
            <div class="flex items-center gap-3 flex-1 min-w-0">
              <FileJson class="h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p class="text-sm font-medium">{$t('settings_page.export_import.import_backup')}</p>
                <p class="text-xs text-muted-foreground">
                  {$t('settings_page.export_import.import_backup_desc')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onclick={triggerBackupImport}
              disabled={backupBusy}
              class="flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent disabled:opacity-50"
            >
              <Upload class="h-3.5 w-3.5" />
              {importingBackup
                ? $t('settings_page.export_import.importing')
                : $t('settings_page.export_import.import_json')}
            </button>
          </div>

          <!-- Password prompt for encrypted backup -->
          {#if backupNeedsPassword && !backupBusy}
            <form onsubmit={handleBackupPasswordSubmit} class="mt-3 space-y-2">
              <p class="text-xs text-muted-foreground">
                {$t('settings_page.export_import.encrypted_prompt', {
                  values: { name: backupFileName }
                })}
              </p>
              <div class="relative">
                <input
                  type={backupPasswordVisible ? 'text' : 'password'}
                  bind:value={backupPassword}
                  placeholder={$t('settings_page.export_import.backup_password')}
                  disabled={backupBusy}
                  class="w-full rounded-md border border-input bg-background px-3 py-2 pe-9 text-sm outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
                />
                <button
                  type="button"
                  onclick={() => (backupPasswordVisible = !backupPasswordVisible)}
                  class="absolute inset-e-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  tabindex={-1}
                >
                  {#if backupPasswordVisible}
                    <EyeOff class="h-4 w-4" />
                  {:else}
                    <Eye class="h-4 w-4" />
                  {/if}
                </button>
              </div>
              <!-- An automatic backup has no export password: its key is the
                   recovery phrase, which the import accepts in this field. Only
                   a portable backup can be an automatic one. -->
              {#if backupIsPortable}
                <p class="text-xs text-muted-foreground">
                  {$t('settings_page.export_import.encrypted_prompt_phrase_hint')}
                </p>
              {/if}
              {#if backupError}
                <p class="text-xs text-destructive">{backupError}</p>
              {/if}
              <div class="flex gap-2">
                <button
                  type="submit"
                  disabled={backupBusy || !backupPassword}
                  class="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  <Upload class="h-3.5 w-3.5" />
                  {$t('settings_page.export_import.decrypt_import')}
                </button>
                <button
                  type="button"
                  onclick={cancelBackupImport}
                  class="rounded-md border px-3 py-1.5 text-xs transition-colors hover:bg-accent"
                >
                  {$t('settings_page.export_import.cancel')}
                </button>
              </div>
            </form>
          {/if}

          {#if backupError && !backupNeedsPassword}
            <div
              class="mt-3 rounded-md px-3 py-2 text-xs bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400"
            >
              <p>{backupError}</p>
            </div>
          {/if}

          {#if backupBusy}
            <div
              class="mt-3 rounded-md border bg-muted/40 px-3 py-2.5 text-xs space-y-2"
              role="status"
              aria-live="polite"
            >
              <div class="flex items-center gap-2 text-muted-foreground">
                <LoadingSpinner size="sm" />
                <span>
                  {#if analyzingBackup}
                    {$t('import_preview.checking')}
                  {:else if backupProgress?.phase === 'indexing'}
                    {$t('settings_page.export_import.import_status_indexing')}
                  {:else if backupProgress && backupProgress.total > 0}
                    {$t('settings_page.export_import.import_status_reading', {
                      values: { current: backupProgress.current, total: backupProgress.total }
                    })}
                  {:else}
                    {$t('settings_page.export_import.import_backup_status')}
                  {/if}
                </span>
              </div>
              {#if backupProgress?.phase === 'reading' && backupProgress.total > 1}
                <Progress value={backupProgress.current} max={backupProgress.total} class="h-1.5" />
              {/if}
            </div>
          {/if}

          {#if backupImportResult}
            <div
              class="mt-3 rounded-md px-3 py-2 text-xs
              {backupImportResult.errors.length === 0
                ? 'bg-green-50 text-green-700 dark:bg-green-950/40 dark:text-green-400'
                : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400'}"
            >
              {#if backupImportResult.notes > 0 || backupImportResult.folders > 0 || backupImportResult.tags > 0}
                <p>
                  {$t('settings_page.export_import.imported_summary', {
                    values: {
                      notes: backupImportResult.notes,
                      folders: backupImportResult.folders,
                      tags: backupImportResult.tags
                    }
                  })}
                </p>
              {/if}
              {#if backupImportResult.restoredFromTrash > 0}
                <p>
                  {$t('settings_page.export_import.restored_from_trash', {
                    values: { count: backupImportResult.restoredFromTrash }
                  })}
                </p>
              {/if}
              {#if backupImportResult.relinkedToFolder > 0}
                <p>
                  {$t('settings_page.export_import.relinked_to_folder', {
                    values: { count: backupImportResult.relinkedToFolder }
                  })}
                </p>
              {/if}
              {#if backupImportResult.skipped > 0}
                <p class="text-muted-foreground">
                  {$t('settings_page.export_import.import_unchanged', {
                    values: { count: backupImportResult.skipped }
                  })}
                </p>
              {/if}
              {#if backupImportResult.strippedCount > 0}
                <p>
                  {$t('settings_page.export_import.unsafe_content_stripped', {
                    values: { count: backupImportResult.strippedCount }
                  })}
                </p>
              {/if}
              {#each backupImportResult.errors as err}
                <p>{err}</p>
              {/each}
            </div>
          {/if}
        </div>
      </CardContent>
    </Card>

    <!-- Hidden file inputs -->
    <input
      bind:this={importInputEl}
      type="file"
      accept={MARKDOWN_FILE_ACCEPT}
      multiple
      class="hidden"
      onchange={handleImportFilesSelected}
      aria-hidden="true"
    />
    <input
      bind:this={folderImportInputEl}
      type="file"
      webkitdirectory
      multiple
      class="hidden"
      onchange={handleFolderFilesSelected}
      aria-hidden="true"
    />
    <input
      bind:this={backupImportInputEl}
      type="file"
      accept=".json,application/json"
      class="hidden"
      onchange={handleBackupFileSelected}
      aria-hidden="true"
    />

    {#if backupPlan}
      <BackupImportPreviewDialog
        bind:open={backupPreviewOpen}
        bind:policy={backupNewerPolicy}
        ownership={backupPlan.ownership}
        localOnly={$authStore.isLocalOnly}
        rows={backupPreviewRows}
        newerCount={backupNewerCount}
        changes={backupPlanChanges}
        confirmLabel={backupConfirmLabel}
        onconfirm={confirmBackupImport}
        oncancel={dismissBackupPreview}
      />
    {/if}
  </div>
</SettingsLayout>
