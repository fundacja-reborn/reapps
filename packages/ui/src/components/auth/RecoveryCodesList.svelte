<script lang="ts">
  /**
   * A set of recovery codes right after it was made. The server keeps only
   * their hashes, so this is the one time they exist as text: the user copies
   * them or saves them as a file here, or never.
   *
   * Shared by both apps and by both places a set appears (the last step of
   * turning 2FA on, a new set in the settings), so the codes look and save the
   * same everywhere. The page owns saving and copying: a file goes through the
   * app's own download helper (share sheet or "Save as..." in the native
   * shells) and the clipboard through the app's own bridge.
   */
  import { t } from '@reborn/i18n';
  import { Check, Copy, Download } from '@lucide/svelte';
  import { Button } from '../button';
  import { Separator } from '../separator';
  import { toastStore } from '../../stores/toast';

  let {
    codes,
    onSave,
    copy
  }: {
    codes: string[];
    /** Save the codes as a file. */
    onSave: (codes: string[]) => void;
    /** Copy text to the clipboard; resolves false when nothing was copied. */
    copy: (text: string) => Promise<boolean>;
  } = $props();

  let copiedIndex = $state<number | null>(null);

  async function copyCode(code: string, index: number) {
    if (!(await copy(code))) return;
    copiedIndex = index;
    setTimeout(() => {
      if (copiedIndex === index) copiedIndex = null;
    }, 2000);
  }

  async function copyAll() {
    if (await copy(codes.join('\n'))) {
      toastStore.success($t('auth.recovery_codes.copied'));
    }
  }
</script>

<div class="space-y-4">
  <ul class="grid grid-cols-1 sm:grid-cols-2 gap-2">
    {#each codes as code, i (code)}
      <li
        class="flex items-center justify-between font-mono text-sm bg-muted px-3 py-2 rounded border"
      >
        <!-- Latin letters and digits: the same order in a right-to-left UI. -->
        <span class="tracking-widest" dir="ltr">{code}</span>
        <button
          type="button"
          onclick={() => copyCode(code, i)}
          class="ms-2 text-muted-foreground hover:text-foreground transition-colors"
          aria-label={$t('auth.recovery_codes.copy_code')}
        >
          {#if copiedIndex === i}
            <Check class="h-4 w-4 text-green-500" />
          {:else}
            <Copy class="h-4 w-4" />
          {/if}
        </button>
      </li>
    {/each}
  </ul>

  <Separator />

  <div class="flex gap-2 flex-wrap">
    <Button type="button" variant="outline" onclick={() => onSave(codes)}>
      <Download class="h-4 w-4 me-2" />
      {$t('auth.recovery_codes.download')}
    </Button>
    <Button type="button" variant="outline" onclick={copyAll}>
      <Copy class="h-4 w-4 me-2" />
      {$t('auth.recovery_codes.copy_all')}
    </Button>
  </div>
</div>
