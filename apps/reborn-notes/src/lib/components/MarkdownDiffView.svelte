<script lang="ts">
  import { computeLineDiff, computeDiffStats, type DiffLine } from '$lib/utils/markdown-diff';
  import { t } from '$lib/stores/i18n.store';

  let {
    oldText,
    newText,
    oldTitle = '',
    newTitle = ''
  }: {
    oldText: string;
    newText: string;
    /** Compared too: a version that only renamed the note is a change. */
    oldTitle?: string;
    newTitle?: string;
  } = $props();

  const diffLines = $derived(computeLineDiff(oldText, newText));
  const stats = $derived(computeDiffStats(diffLines));
  const textChanged = $derived(stats.additions > 0 || stats.deletions > 0);
  const titleChanged = $derived(oldTitle !== newTitle);
  const titleLines = $derived(titleChanged ? computeLineDiff(oldTitle, newTitle) : []);
  const hasChanges = $derived(textChanged || titleChanged);
</script>

<!-- w-full + flex-1: the parent is a flex row, so without them this view
     shrank to its content and sat at the start edge. -->
{#if !hasChanges}
  <div
    class="flex h-full w-full min-w-0 flex-1 items-center justify-center text-sm text-muted-foreground"
  >
    {$t('history.no_changes')}
  </div>
{:else}
  <div class="flex h-full w-full min-w-0 flex-1 flex-col">
    {#if titleChanged}
      <div class="shrink-0 border-b py-1.5">
        <div class="px-4 pb-1 text-xs text-muted-foreground">{$t('notes.note_title_label')}</div>
        <pre class="diff-text min-w-0 font-mono">{#each titleLines as line, i (i)}{@render diffLine(line, i)}{/each}</pre>
      </div>
    {/if}
    {#if textChanged}
      <!-- Stats bar -->
      <div class="flex shrink-0 items-center gap-3 border-b px-4 py-1.5 text-xs text-muted-foreground">
        <span class="text-green-600 dark:text-green-400">
          +{$t('history.additions', { values: { count: stats.additions } })}
        </span>
        <span class="text-red-600 dark:text-red-400">
          -{$t('history.deletions', { values: { count: stats.deletions } })}
        </span>
      </div>

      <!-- Diff content -->
      <div class="flex-1 overflow-auto">
        <pre class="diff-text min-w-0 font-mono">{#each diffLines as line, i (i)}{@render diffLine(line, i)}{/each}</pre>
      </div>
    {/if}
  </div>
{/if}

{#snippet diffLine(line: DiffLine, _i: number)}
  {#if line.status === 'added'}
    <div class="bg-green-100 text-green-900 dark:bg-green-950/40 dark:text-green-200 px-4">
      <span class="inline-block w-6 select-none text-end text-green-600/60 dark:text-green-400/60 me-2">+</span>{#if line.words}{#each line.words as word, wi (wi)}{#if word.added}<span class="bg-green-200 dark:bg-green-800/60 rounded-sm">{word.value}</span>{:else}{word.value}{/if}{/each}{:else}{line.value}{/if}
    </div>
  {:else if line.status === 'removed'}
    <div class="bg-red-100 text-red-900 dark:bg-red-950/40 dark:text-red-200 px-4">
      <span class="inline-block w-6 select-none text-end text-red-600/60 dark:text-red-400/60 me-2">-</span>{#if line.words}{#each line.words as word, wi (wi)}{#if word.removed}<span class="bg-red-200 dark:bg-red-800/60 rounded-sm">{word.value}</span>{:else}{word.value}{/if}{/each}{:else}{line.value}{/if}
    </div>
  {:else}
    <div class="px-4 text-foreground/80">
      <span class="inline-block w-6 select-none text-end text-muted-foreground/40 me-2">&nbsp;</span>{line.value}
    </div>
  {/if}
{/snippet}

<style>
  /* Was text-xs + leading-5 (12px / 20px). Note content, so it follows the
     note text size of this device (--rn-note-scale on <html>); the line height
     is a ratio so lines never overlap at a larger size, times the line spacing
     of this device (--rn-note-leading, issue #546). */
  .diff-text {
    font-size: calc(0.75rem * var(--rn-note-scale, 1));
    line-height: calc(1.6667 * var(--rn-note-leading, 1));
  }
</style>
