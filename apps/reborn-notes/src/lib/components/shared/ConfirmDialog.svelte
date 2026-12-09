<script lang="ts">
  import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Button
  } from '@reborn/ui';
  import { t } from '$lib/stores/i18n.store';

  let {
    open = $bindable(false),
    title,
    description,
    confirmText,
    cancelText,
    destructive = false,
    onConfirm,
    onCancel,
    onCloseAutoFocus
  }: {
    open: boolean;
    title: string;
    description?: string;
    /** Defaults to the localized "Confirm" / "Cancel" (`common.confirm` / `common.cancel`). */
    confirmText?: string;
    cancelText?: string;
    destructive?: boolean;
    onConfirm?: () => void | Promise<void>;
    onCancel?: () => void;
    /**
     * Runs when the dialog closes, before focus returns to the element that
     * opened it. `preventDefault()` + focusing something else is for when the
     * confirmed action removed that element (e.g. a button that disappears).
     */
    onCloseAutoFocus?: (e: Event) => void;
  } = $props();

  let isProcessing = $state(false);

  async function handleConfirm() {
    if (!onConfirm) { open = false; return; }
    isProcessing = true;
    try {
      await onConfirm();
      open = false;
    } finally {
      isProcessing = false;
    }
  }

  function handleCancel() {
    onCancel?.();
    open = false;
  }
</script>

<Dialog bind:open>
  <DialogContent {onCloseAutoFocus}>
    <DialogHeader>
      <DialogTitle>{title}</DialogTitle>
      {#if description}
        <DialogDescription>{description}</DialogDescription>
      {/if}
    </DialogHeader>
    <DialogFooter>
      <Button variant="outline" onclick={handleCancel} disabled={isProcessing}>
        {cancelText ?? $t('common.cancel')}
      </Button>
      <Button
        variant={destructive ? 'destructive' : 'default'}
        onclick={handleConfirm}
        disabled={isProcessing}
      >
        {confirmText ?? $t('common.confirm')}
      </Button>
    </DialogFooter>
  </DialogContent>
</Dialog>
