<!--
  @component
  Header of a due group in a task list sorted by due date (due-horizon.ts):
  the name of the group and how many tasks it holds.

  With `onToggle` it is the button that opens and closes the group, drawn like
  the "Completed" accordion below it. Only the "later" group folds.
-->
<script lang="ts">
	import { ChevronRightIcon } from '@lucide/svelte';
	import { cn } from '@reborn/ui';
	import { t } from '$lib/stores/i18n.store';
	import type { DueHorizon } from '$lib/utils/due-horizon';

	let {
		horizon,
		count,
		size = 'sm',
		open = false,
		onToggle = undefined,
		class: className = ''
	}: {
		horizon: DueHorizon;
		count: number;
		/** `sm` in the sidebar list, `md` in an open list. */
		size?: 'sm' | 'md';
		open?: boolean;
		onToggle?: () => void;
		class?: string;
	} = $props();

	const label = $derived($t(`taskList.due_groups.${horizon}`, { values: { count } }));
</script>

<!-- A level above the task titles, which are h3 (TaskItem). -->
<h2
	class={cn('font-medium text-muted-foreground', size === 'sm' ? 'text-xs' : 'text-sm', className)}
	data-due-group={horizon}
>
	{#if onToggle}
		<button
			type="button"
			class={cn(
				'flex w-full items-center gap-2 rounded-md text-start transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
				size === 'sm' ? 'px-1 py-2' : 'py-3 focus-visible:ring-offset-2'
			)}
			aria-expanded={open}
			onclick={onToggle}
		>
			<ChevronRightIcon
				class={cn(
					'shrink-0 transition-transform duration-200',
					size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4',
					open && 'rotate-90 rtl:-rotate-90'
				)}
			/>
			{label}
		</button>
	{:else}
		<span class={cn('block', size === 'sm' ? 'px-1 pt-2' : 'pt-3')}>{label}</span>
	{/if}
</h2>
