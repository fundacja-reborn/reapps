<script lang="ts">
  import { get } from 'svelte/store';
  import { t, locale } from '$lib/stores/i18n.store';
  import { formatDateTime } from '@reborn/i18n';
  import { timeFormat } from '$lib/stores/app-settings.store';
  import type { SharedSnapshotTaskPayload } from '@reborn/types';
  import { formatSnapshotDueDate } from '$lib/services/task-formatting.service';

  let { payload, showHeader = true }: { payload: SharedSnapshotTaskPayload; showHeader?: boolean } = $props();

  // No type cast needed now that payload.metadata is typed as the minimal
  // SharedSnapshotTaskMetadata - reads its fields directly. (Older code
  // here referenced `is_starred`; that field is no longer in the payload
  // by defense-in-depth design, see SharedSnapshotTaskMetadata.)
  const meta = $derived(payload.metadata);

  function formatDate(iso: string | null | undefined): string {
    if (!iso) return '';
    try {
      // date-format-ignore: also rendered on the public share page, where a visitor has no settings
      return formatDateTime(iso, get(locale), get(timeFormat));
    } catch {
      return iso;
    }
  }
</script>

{#if showHeader}
  {@const headline = payload.display_name?.trim() || payload.title || $t('share.view.untitled')}
  <!-- Layout mirrors the real /s/[slug] viewer: share-level chrome (who
       shared, when) sits in its own row above the title, and task-level
       metadata (due date, completed badge) sits in its own row below the
       title. Mixing them on one line read as "Due" being the share expiry
       rather than the task's due date. -->
  <header class="flex flex-col gap-1">
    <div class="flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {#if payload.shared_by_label}
        <span>{$t('share.view.shared_by', { values: { label: payload.shared_by_label } })}</span>
        <span aria-hidden="true">·</span>
      {/if}
      <span>{$t('share.view.shared_at', { values: { relative: formatDate(payload.shared_at) } })}</span>
    </div>
    <h1
      class="break-words text-xl font-semibold leading-tight text-foreground"
      class:line-through={meta?.is_completed}
    >
      {headline}
    </h1>
    {#if meta?.due_date || meta?.is_completed}
      <div class="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        {#if meta?.due_date}
          <span
            >{$t('share.view.task.due_date_label')}: {formatSnapshotDueDate(
              meta.due_date,
              meta.has_time,
              $locale,
              $timeFormat
            )}</span
          >
        {/if}
        {#if meta?.due_date && meta?.is_completed}
          <span aria-hidden="true">·</span>
        {/if}
        {#if meta?.is_completed}
          <span>{$t('share.view.task.completed_badge')}</span>
        {/if}
      </div>
    {/if}
  </header>
{/if}

<!-- Section order: subtasks first, description second - mirrors the in-app
     task detail layout, where the actionable items (subtasks) are surfaced
     above the supplementary description text. Empty sections are omitted
     entirely: the read-only viewer has no "add..." prompts to render, so an
     empty heading would be visual noise. -->
{#if payload.subtasks.length > 0}
  <section class="flex flex-col gap-2">
    <h2 class="text-base font-semibold leading-snug text-foreground">
      {$t('share.view.task.subtasks_label')}
    </h2>
    <ul class="flex flex-col gap-1.5">
      {#each payload.subtasks as subtask, i (i)}
        {@const completed = (subtask.metadata as { is_completed?: boolean } | undefined)?.is_completed}
        <li class="flex items-start gap-2 text-sm">
          <!-- As tall as the first line of the name, so the checkbox sits on
               its centre line at whatever size the platform draws it. -->
          <span class="flex h-5 shrink-0 items-center">
            <input type="checkbox" disabled checked={completed} />
          </span>
          <span
            class="min-w-0 break-words"
            class:line-through={completed}
            class:text-muted-foreground={completed}
          >
            <bdi>{subtask.name}</bdi>
          </span>
        </li>
      {/each}
    </ul>
  </section>
{/if}

{#if payload.description}
  <section class="flex flex-col gap-2">
    <h2 class="text-base font-semibold leading-snug text-foreground">
      {$t('share.view.task.description_label')}
    </h2>
    <p class="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
      {payload.description}
    </p>
  </section>
{/if}
