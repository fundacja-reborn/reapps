<script lang="ts">
	import { toastStore } from '@reborn/ui';
	import { CalendarOff } from '@lucide/svelte';
	import { t } from '$lib/stores/i18n.store';
	import { goto } from '$lib/utils/navigation';
	import { noDateTasks } from '$lib/stores/decrypted-tasks.store';
	import { decryptedLists } from '$lib/stores/decrypted-lists.store';
	import { taskOperationsService } from '$lib/services/task-operations.service';
	import { taskIndex, type TaskListItem } from '$lib/services/task-title-index.svelte';
	import { isInitialSync, isInitialSyncFailed } from '$lib/stores/sync-status.store';
	import { TaskItem } from '$lib/components/tasks';
	import InitialSyncState from '$lib/components/sync/InitialSyncState.svelte';
	import FirstSyncFailedState from '$lib/components/sync/FirstSyncFailedState.svelte';

	let allNoDate = $derived($noDateTasks ?? []);
	let activeTasks = $derived(allNoDate.filter((t: TaskListItem) => !t.is_completed));

	function getListName(listId: string): string | null {
		const list = $decryptedLists.find((l) => l.id === listId);
		return list?.name || null;
	}

	async function handleTaskClick(taskId: string) {
		await goto(`/tasks/${taskId}`);
	}

	async function handleTaskComplete(task: TaskListItem, completed: boolean) {
		try {
			await taskOperationsService.toggleCompleted(task.id);
			toastStore.success(completed ? $t('task.success.completed') : $t('task.success.uncompleted'));
		} catch {
			toastStore.error($t('task.errors.update_failed'));
		}
	}

	async function handleToggleStar(task: TaskListItem) {
		try {
			await taskOperationsService.toggleStarred(task.id);
			toastStore.success(
				!task.is_starred ? $t('task.success.starred') : $t('task.success.unstarred')
			);
		} catch {
			toastStore.error($t('task.errors.update_failed'));
		}
	}
</script>

<div class="container mx-auto p-6 max-w-4xl">
	<div class="mt-6">
		{#if activeTasks.length === 0}
			<!-- "No tasks" only once it is known: the task index has been read,
			     and the first sync of the session is not running, nor failed with
			     no tasks on this device. This page also
			     sits in the phone layout's off-screen detail panel, where a screen
			     reader still reaches it. -->
			{#if $isInitialSync}
				<InitialSyncState compact />
			{:else if $isInitialSyncFailed && taskIndex.count === 0}
				<div class="py-12 text-center">
					<FirstSyncFailedState />
				</div>
			{:else if taskIndex.isReady}
				<div class="flex flex-col items-center justify-center py-12 text-center">
					<CalendarOff class="h-12 w-12 text-muted-foreground mb-4" />
					<p class="text-lg font-medium mb-2">
						{$t('task.empty_state', { default: 'Brak zadań' })}
					</p>
					<p class="text-sm text-muted-foreground">
						{$t('taskList.filter.date.no_date')}
					</p>
				</div>
			{/if}
		{:else}
			<div class="space-y-2">
				{#each activeTasks as task (task.id)}
					<TaskItem
						{task}
						listName={getListName(task.task_list_id)}
						showListName={true}
						onClick={() => handleTaskClick(task.id)}
						onComplete={(completed) => handleTaskComplete(task, completed)}
						onToggleStar={() => handleToggleStar(task)}
					/>
				{/each}
			</div>
		{/if}
	</div>
</div>
