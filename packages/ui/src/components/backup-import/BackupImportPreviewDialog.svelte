<script lang="ts">
  import { t } from '@reborn/i18n';
  import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
  } from '../dialog';
  import { Button } from '../button';
  import type { BackupImportNewerPolicy, BackupImportPreviewRow } from './types';

  /**
   * What importing a backup will do, shown before anything is written.
   *
   * The app analyses the file (a dry run) and passes the numbers; this dialog
   * only presents them. A general "Are you sure?" gets clicked through, so the
   * text is always concrete - counts per outcome and a button named after what
   * it does - and when there is nothing to do, there is nothing to confirm.
   *
   * Shared by re/notes and re/task: the wording that is the same in both lives
   * in the common translations (`import_preview.*`), the lines that name notes
   * or tasks come in through `rows`.
   */
  let {
    open = $bindable(false),
    ownership,
    localOnly = false,
    rows,
    newerCount = 0,
    policy = $bindable<BackupImportNewerPolicy>('keep'),
    changes,
    confirmLabel,
    onconfirm,
    oncancel
  }: {
    open?: boolean;
    /** Made by this account / profile (`same`: restored in place) or not (`foreign`: added as new). */
    ownership: 'same' | 'foreign';
    /** The app runs without an account: the wording says "this device" instead of "this account". */
    localOnly?: boolean;
    /** Lines for the current `policy`; zero lines are the app's to leave out. */
    rows: BackupImportPreviewRow[];
    /** Items that changed in the app after the backup was made (same account only). */
    newerCount?: number;
    /** The answer for those items. Bound, so the app can show the numbers for it. */
    policy?: BackupImportNewerPolicy;
    /** How many items the import writes with the current `policy`. Zero: nothing to confirm. */
    changes: number;
    /** Text of the confirming button, named after the effect. */
    confirmLabel: string;
    /** The app closes the dialog and runs the import; progress is the app's to show. */
    onconfirm: () => void;
    oncancel: () => void;
  } = $props();

  const title = $derived(
    ownership === 'same'
      ? $t('import_preview.title_same')
      : $t(localOnly ? 'import_preview.title_foreign_local' : 'import_preview.title_foreign')
  );

  const lead = $derived.by(() => {
    if (ownership === 'same') {
      if (changes === 0 && newerCount === 0) return $t('import_preview.lead_same_nothing');
      return $t(localOnly ? 'import_preview.lead_same_local' : 'import_preview.lead_same');
    }
    if (changes === 0) return $t('import_preview.lead_foreign_nothing');
    return $t(localOnly ? 'import_preview.lead_foreign_local' : 'import_preview.lead_foreign');
  });

  const showNewerChoice = $derived(ownership === 'same' && newerCount > 0);

  let cancelButton = $state<HTMLElement | null>(null);
  let confirmButton = $state<HTMLElement | null>(null);

  function cancel() {
    open = false;
    oncancel();
  }

  /**
   * Where the keyboard lands when the dialog opens. A foreign backup adds
   * copies, so "Cancel" is the safe default there; a restore of the account's
   * own backup starts on the button that does it. With nothing to confirm the
   * only button gets the focus.
   */
  function focusDefaultButton(event: Event) {
    const target =
      ownership === 'foreign' || changes === 0 ? cancelButton : (confirmButton ?? cancelButton);
    if (!target) return;
    event.preventDefault();
    target.focus();
  }
</script>

<Dialog
  bind:open
  onOpenChange={(next) => {
    // Closed with Escape, the X or a click outside: same as "Cancel".
    if (!next) oncancel();
  }}
>
  <DialogContent onOpenAutoFocus={focusDefaultButton}>
    <DialogHeader>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>{lead}</DialogDescription>
    </DialogHeader>

    {#if rows.length > 0}
      <dl class="space-y-1.5 text-sm">
        {#each rows as row (row.label)}
          <div
            class="flex items-baseline justify-between gap-4 {row.tone === 'warning'
              ? 'text-amber-700 dark:text-amber-400'
              : ''}"
          >
            <dt class="min-w-0">{row.label}</dt>
            <dd class="shrink-0 font-medium tabular-nums">{row.value}</dd>
          </div>
        {/each}
      </dl>
    {/if}

    {#if showNewerChoice}
      <fieldset class="space-y-2 rounded-md border p-3 text-sm">
        <legend class="sr-only">{$t('import_preview.newer_label')}</legend>
        <div class="flex items-baseline justify-between gap-4" aria-hidden="true">
          <span class="min-w-0">{$t('import_preview.newer_label')}</span>
          <span class="shrink-0 font-medium tabular-nums">{newerCount}</span>
        </div>
        <label class="flex cursor-pointer items-start gap-2">
          <input
            type="radio"
            name="backup-import-newer"
            value="keep"
            bind:group={policy}
            class="mt-1"
          />
          <span>{$t('import_preview.newer_keep')}</span>
        </label>
        <label class="flex cursor-pointer items-start gap-2">
          <input
            type="radio"
            name="backup-import-newer"
            value="restore"
            bind:group={policy}
            class="mt-1"
          />
          <span>
            {$t('import_preview.newer_restore')}
            {#if policy === 'restore'}
              <span class="mt-0.5 block text-xs text-muted-foreground">
                {$t('import_preview.newer_restore_hint')}
                {#if !localOnly}{$t('import_preview.newer_restore_hint_sync')}{/if}
              </span>
            {/if}
          </span>
        </label>
      </fieldset>
    {/if}

    {#if ownership === 'foreign' && changes > 0}
      <p class="text-xs text-muted-foreground">{$t('import_preview.foreign_again_note')}</p>
    {/if}

    <DialogFooter>
      {#if changes === 0}
        <Button bind:ref={cancelButton} onclick={cancel}>{$t('common.close')}</Button>
      {:else}
        <Button bind:ref={cancelButton} variant="outline" onclick={cancel}>
          {$t('common.cancel')}
        </Button>
        <Button bind:ref={confirmButton} onclick={onconfirm}>{confirmLabel}</Button>
      {/if}
    </DialogFooter>
  </DialogContent>
</Dialog>
