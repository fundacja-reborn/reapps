<script lang="ts">
  import {
    Calendar,
    CalendarPlus,
    ExternalLink,
    Folder,
    FolderX,
    Link,
    PencilLine,
    Pin,
    Star,
    Tag,
    TagX
  } from '@lucide/svelte';
  import { isolateLeftToRight, textDirection } from '@reborn/i18n';
  import { t } from '$lib/stores/i18n.store';
  import type { SearchSuggestion, SuggestionIcon } from '$lib/utils/search-suggestions';

  /**
   * Rows of search suggestions with their heading: the menu under the search
   * box (`listbox`, keyboard-driven from the input) and the "Search options"
   * list in the empty search view (plain buttons).
   */
  let {
    title,
    items,
    emptyText,
    activeIndex = -1,
    listboxId,
    showGuide = false,
    onpick
  }: {
    title: string;
    items: SearchSuggestion[];
    /** Shown instead of rows when there are none. */
    emptyText?: string;
    /** Row highlighted from the keyboard; -1 = none. */
    activeIndex?: number;
    /**
     * Set by the menu under the search box: the rows become options of a
     * listbox with this id and stay out of the tab order (the input keeps the
     * focus and drives them). Without it the rows are ordinary buttons.
     */
    listboxId?: string;
    /** The one-line syntax tip and the link to the full reference. */
    showGuide?: boolean;
    onpick: (item: SearchSuggestion) => void;
  } = $props();

  const ICONS: Record<SuggestionIcon, typeof Tag> = {
    tag: Tag,
    folder: Folder,
    star: Star,
    pin: Pin,
    link: Link,
    'no-tag': TagX,
    'no-folder': FolderX,
    created: CalendarPlus,
    modified: PencilLine,
    date: Calendar
  };

  // The reference lives with the code, in English - the operators themselves
  // are not translated either.
  const REFERENCE_URL =
    'https://github.com/fundacja-reborn/reapps/blob/main/docs/search-operators.md';

  const isListbox = $derived(listboxId !== undefined);
</script>

<p class="px-2 pb-1 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
  {title}
</p>

{#if items.length === 0}
  {#if emptyText}
    <p class="px-2 py-1.5 text-sm md:text-xs text-muted-foreground">{emptyText}</p>
  {/if}
{:else}
  <ul
    id={listboxId}
    role={isListbox ? 'listbox' : 'list'}
    aria-label={isListbox ? title : undefined}
    class="select-none"
  >
    {#each items as item, i (item.id)}
      {@const Icon = ICONS[item.icon]}
      <li role={isListbox ? 'presentation' : undefined}>
        <button
          type="button"
          id={isListbox ? `${listboxId}-${i}` : undefined}
          role={isListbox ? 'option' : undefined}
          aria-selected={isListbox ? i === activeIndex : undefined}
          tabindex={isListbox ? -1 : 0}
          data-suggestion-index={i}
          onclick={() => onpick(item)}
          class="flex w-full min-h-[44px] md:min-h-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm md:text-xs transition-colors hover:bg-accent
            {i === activeIndex ? 'bg-accent' : ''}"
        >
          <Icon class="h-4 w-4 md:h-3.5 md:w-3.5 shrink-0 text-muted-foreground" />
          {#if item.name !== undefined}
            <!-- The user's own text: <bdi> keeps its characters in order, the
                 row stays aligned with the UI (guideline 74). -->
            <bdi class="min-w-0 truncate">{item.name}</bdi>
          {:else if item.icon === 'date'}
            <span class="min-w-0 flex-1 truncate">{item.description}</span>
            <span dir="ltr" class="shrink-0 font-mono text-[0.8125rem] md:text-[0.6875rem] text-muted-foreground">
              {item.code}
            </span>
          {:else}
            <span dir="ltr" class="shrink-0 font-mono font-medium">{item.code}</span>
            <span class="min-w-0 truncate text-muted-foreground">{item.description}</span>
          {/if}
        </button>
      </li>
    {/each}
  </ul>
{/if}

{#if showGuide}
  <p class="px-2 pt-2 text-[0.75rem] md:text-[0.6875rem] leading-snug text-muted-foreground">
    <!-- Query syntax inside a translated sentence: kept left-to-right, or an
         Arabic sentence would move the minus and the colon around. -->
    {$t('search_suggest.tip', {
      values: {
        exclude: isolateLeftToRight('-tag:draft', $textDirection),
        either: isolateLeftToRight('tag:work OR tag:home', $textDirection)
      }
    })}
    <!-- eslint-disable svelte/no-navigation-without-resolve (external URL, leaves the app) -->
    <a
      href={REFERENCE_URL}
      target="_blank"
      rel="noopener noreferrer"
      tabindex={isListbox ? -1 : 0}
      class="inline-flex items-center gap-1 whitespace-nowrap text-primary underline-offset-4 hover:underline"
    >
      {$t('search_suggest.reference')}
      <ExternalLink class="h-3 w-3" />
    </a>
    <!-- eslint-enable svelte/no-navigation-without-resolve -->
  </p>
{/if}
