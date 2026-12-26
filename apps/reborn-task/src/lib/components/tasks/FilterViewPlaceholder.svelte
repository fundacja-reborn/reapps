<!--
  @component
  Desktop main panel placeholder for filter views (all, today, starred, upcoming, no_date, overdue, trash).
  Shows quick-add input (with contextual metadata) for sections that support it.
  For overdue/trash - shows only "select a task" message without quick-add.

  A task added here opens in this panel right away. The sidebar list sorts it
  by the view's order, often far below or out of sight, so the panel where the
  user typed shows the result, ready for a date and the rest (guideline 51).
  Cmd+N / "+" brings the user back to this field.
-->
<script lang="ts">
	import { Lock } from '@lucide/svelte';
	import { goto } from '$lib/utils/navigation';
	import { t } from '$lib/stores/i18n.store';
	import { tasks as allDecryptedTasks } from '$lib/stores/decrypted-tasks.store';
	import { taskIndex } from '$lib/services/task-title-index.svelte';
	import { isInitialSync, isInitialSyncFailed } from '$lib/stores/sync-status.store';
	import QuickAddTask from './QuickAddTask.svelte';
	import InitialSyncState from '$lib/components/sync/InitialSyncState.svelte';
	import type { Section } from '$lib/components/layout/IconNav.svelte';

	let {
		section = 'all'
	}: {
		section: Section;
	} = $props();

	const filterSection = $derived(section === 'lists' ? 'all' : section);
	// Until the task index has been read, "no tasks" is not known yet: keep the
	// usual hint instead of showing the first-task hint for a moment on every
	// cold start. The same after a first sync that failed: the account's tasks
	// are still on the server (the list beside this panel says so).
	const hasTasks = $derived(
		!taskIndex.isReady || $isInitialSyncFailed || ($allDecryptedTasks ?? []).length > 0
	);
	const showQuickAdd = $derived(filterSection !== 'overdue' && filterSection !== 'trash');

	let quickAddRef = $state<QuickAddTask | undefined>(undefined);

	export function focusQuickAdd() {
		quickAddRef?.focus();
	}
</script>

{#if !hasTasks && $isInitialSync}
	<InitialSyncState />
{:else}
	<div class="flex flex-1 flex-col items-center justify-center h-full text-center px-6 gap-8">
		{#if showQuickAdd}
			<div class="w-full max-w-md">
				<QuickAddTask
					bind:this={quickAddRef}
					showListSelect
					section={filterSection}
					onCreated={(taskId) => void goto(`/tasks/${taskId}`)}
					createdToast={false}
				/>
			</div>
		{/if}

		<div class="flex flex-col items-center gap-1">
			{#if showQuickAdd && hasTasks}
				<p class="text-xs text-muted-foreground/60">
					{$t('task.select_from_list_or')}
				</p>
			{:else if hasTasks}
				<p class="text-sm text-muted-foreground">
					{$t('task.select_from_list')}
				</p>
			{:else}
				<p class="text-sm text-muted-foreground">
					{$t('task.no_tasks_yet_hint')}
				</p>
			{/if}
			<p class="inline-flex items-center gap-1.5 text-xs text-muted-foreground/60">
				<Lock class="h-3 w-3" />
				{$t('e2e.badge_tooltip')}
			</p>
		</div>
	</div>
{/if}
