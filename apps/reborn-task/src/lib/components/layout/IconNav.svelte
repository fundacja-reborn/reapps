<script lang="ts" module>
	export type Section =
		| 'all'
		| 'lists'
		| 'starred'
		| 'overdue'
		| 'today'
		| 'upcoming'
		| 'no_date'
		| 'trash';
</script>

<script lang="ts">
	import {
		SquarePlus,
		Search,
		ListTodo,
		Star,
		CircleAlert,
		Sun,
		CalendarDays,
		CalendarOff,
		Trash2,
		Settings,
		LogOut,
		Share2,
		Heart,
		UserPlus,
		Lock,
		Sparkles
	} from '@lucide/svelte';
	import {
		overdueTasks,
		todayTasks,
		starredTasks,
		upcomingTasks,
		noDateTasks
	} from '$lib/stores/decrypted-tasks.store';
	import * as Tooltip from '@reborn/ui/components/tooltip';
	import * as DropdownMenu from '@reborn/ui/components/dropdown-menu';
	import {
		Button,
		Sheet,
		SheetContent,
		SheetHeader,
		SheetTitle,
		WhatsNewUnreadDot
	} from '@reborn/ui';
	import { session } from '$lib/stores/auth.store';
	import { cryptoManager } from '@reborn/crypto';
	import { isWebLockEnabled, lockWebNow } from '$lib/services/web-lock.service';
	import { authOperationsService } from '$lib/services/auth-operations.service';
	import { goto } from '$lib/utils/navigation';
	import { t, locale as i18nLocale } from '$lib/stores/i18n.store';
	import { inlineSide, textDirection } from '@reborn/i18n';
	import { useIsMobile } from '$lib/utils/mediaQuery.svelte';
	import { activeSharesCount } from '$lib/stores/shares.store';
	import { requireActiveSession } from '$lib/utils/require-active-session';
	import ManageSharesDialog from '$lib/components/tasks/ManageSharesDialog.svelte';
	import AccountRequiredDialog from '$lib/components/shared/AccountRequiredDialog.svelte';
	import { openWhatsNew, whatsNew } from '$lib/stores/whats-new.svelte';

	let {
		activeSection = $bindable<Section>('lists'),
		onNewTask,
		onSectionClick,
		horizontal = false,
		alwaysVisible = false
	}: {
		activeSection?: Section;
		onNewTask?: () => void;
		onSectionClick?: (section: Section) => void;
		horizontal?: boolean;
		alwaysVisible?: boolean;
	} = $props();

	// Tooltips and the account menu open away from the rail, towards inline-end
	// (right in LTR, left in RTL - bits-ui sides are physical).
	const endSide = $derived(inlineSide('end', $textDirection));

	const isMobileQuery = useIsMobile();
	let loggingOut = $state(false);
	let userSheetOpen = $state(false);

	// What's new lives in the avatar menu; while release notes are unread the
	// avatar carries a dot and its accessible name says so (the dot itself is
	// aria-hidden there).
	const userMenuLabel = $derived.by(() => {
		const menu = $t('common.user_menu', { default: 'Menu użytkownika' });
		return whatsNew.unread ? $t('whats_new.menu_unread', { values: { menu } }) : menu;
	});

	function handleOpenWhatsNew() {
		userSheetOpen = false;
		openWhatsNew();
	}

	// Donations page on the foundation site (EN + PL only). Plain <a target="_blank">
	// leaves the app: new tab on web, SYSTEM browser in the native shell (the
	// webview origin is localhost, so Capacitor opens external hosts externally) -
	// Apple 3.2.2(iv) requires collecting donations outside the app.
	const SITE_URL: string =
		(import.meta.env.PUBLIC_SITE_URL as string | undefined) ?? 'https://reapps.eu';
	const supportUrl = $derived(`${SITE_URL}${$i18nLocale === 'pl' ? '/pl' : ''}/support`);
	let sharesDialogOpen = $state(false);
	let accountRequiredOpen = $state(false);

	async function handleOpenShares() {
		// Sharing is account-only: in local-only mode, invite to create an account.
		if ($session.isLocalOnly) {
			accountRequiredOpen = true;
			return;
		}
		const ok = await requireActiveSession({
			description: $t('share.session_required.view')
		});
		if (!ok) return;
		sharesDialogOpen = true;
	}

	function getUserInitial(username: string | null): string {
		if (!username) return '?';
		return username.charAt(0).toUpperCase();
	}

	async function handleLogout() {
		loggingOut = true;
		await authOperationsService.logout();
	}

	// Local passcode: lock the app now (clears the in-memory key, keeps the wrap)
	// and show the lock screen. Mirrors the settings page "Lock now" action.
	function handleLockNow() {
		cryptoManager.lockLocal();
		authOperationsService.getSessionManager().setSession({ hasE2E: false });
		goto('/auth/lock');
	}

	// Web App Lock (account session): flush, drop the key in every tab and
	// reload into the password unlock screen.
	function handleWebLockNow() {
		void lockWebNow();
	}

	const SECTIONS = $derived([
		{
			id: 'all' as Section,
			label: $t('taskList.filter.all'),
			short: $t('taskList.filter.all'),
			icon: Search
		},
		{
			id: 'lists' as Section,
			label: $t('task.sidebar.task_lists'),
			short: $t('task.sidebar.task_lists'),
			icon: ListTodo
		},
		{
			id: 'starred' as Section,
			label: $t('taskList.filter.starred_only'),
			short: $t('taskList.filter.starred_only'),
			icon: Star
		},
		{
			id: 'overdue' as Section,
			label: $t('taskList.filter.date.overdue'),
			short: $t('taskList.filter.date.overdue'),
			icon: CircleAlert
		},
		{
			id: 'today' as Section,
			label: $t('taskList.filter.date.today'),
			short: $t('taskList.filter.date.today'),
			icon: Sun
		},
		{
			id: 'upcoming' as Section,
			label: $t('taskList.filter.date.upcoming'),
			short: $t('taskList.filter.date.upcoming'),
			icon: CalendarDays
		},
		{
			id: 'no_date' as Section,
			label: $t('taskList.filter.date.no_date'),
			short: $t('taskList.filter.date.no_date'),
			icon: CalendarOff
		}
	]);

	const TRASH_SECTION = $derived({
		id: 'trash' as Section,
		label: $t('task.sidebar.trash'),
		short: $t('task.sidebar.trash'),
		icon: Trash2
	});
</script>

{#if horizontal}
	<!-- ── Horizontal mode (mobile sheet header) ─────────────────── -->
	<div class="flex items-center gap-1 pb-1 pt-0.5 overflow-x-auto">
		<!-- New task button -->
		<button
			type="button"
			onclick={onNewTask}
			class="flex flex-1 flex-col items-center gap-0.5 rounded-md py-2 px-1.5 text-xs
             text-muted-foreground hover:bg-sidebar-accent/60 transition-colors"
			aria-label={$t('task.create.title')}
		>
			<SquarePlus class="h-5 w-5" />
			<span class="text-[11px] leading-none">{$t('common.new', { default: 'Nowe' })}</span>
		</button>
		{#each SECTIONS as s (s.id)}
			<button
				type="button"
				onclick={() => {
					onSectionClick?.(s.id);
					activeSection = s.id;
				}}
				class="flex flex-1 flex-col items-center gap-0.5 rounded-md py-2 px-1.5 text-xs transition-colors
          {activeSection === s.id
					? 'bg-sidebar-accent text-sidebar-accent-foreground'
					: 'text-muted-foreground hover:bg-sidebar-accent/60'}"
				aria-label={s.label}
				aria-current={activeSection === s.id ? 'page' : undefined}
			>
				<span class="relative">
					<s.icon class="h-5 w-5" />
					{#if s.id === 'overdue' && $overdueTasks.length > 0}
						<span
							class="absolute -top-1 -inset-e-1.5 flex h-3.5 min-w-3.5 items-center justify-center
								rounded-full text-[8px] font-bold leading-none bg-rt-due-overdue text-rt-due-overdue-foreground px-0.5"
							aria-label="{$overdueTasks.length} {$t('taskList.filter.date.overdue')}"
						>
							{$overdueTasks.length > 99 ? '99+' : $overdueTasks.length}
						</span>
					{:else if s.id === 'today' && $todayTasks.length > 0}
						<span
							class="absolute -top-1 -inset-e-1.5 flex h-3.5 min-w-3.5 items-center justify-center
								rounded-full text-[8px] font-bold leading-none bg-rt-due-today text-rt-due-today-foreground px-0.5"
							aria-label="{$todayTasks.length} {$t('taskList.filter.date.today')}"
						>
							{$todayTasks.length > 99 ? '99+' : $todayTasks.length}
						</span>
					{:else if s.id === 'starred' && $starredTasks.length > 0}
						<span
							class="absolute -top-1 -inset-e-1.5 flex h-3.5 min-w-3.5 items-center justify-center
								rounded-full bg-foreground/15 text-[8px] font-medium leading-none text-muted-foreground px-0.5"
							aria-label="{$starredTasks.length} {$t('taskList.filter.starred_only')}"
						>
							{$starredTasks.length > 99 ? '99+' : $starredTasks.length}
						</span>
					{:else if s.id === 'upcoming' && $upcomingTasks.length > 0}
						<span
							class="absolute -top-1 -inset-e-1.5 flex h-3.5 min-w-3.5 items-center justify-center
								rounded-full bg-foreground/15 text-[8px] font-medium leading-none text-muted-foreground px-0.5"
							aria-label="{$upcomingTasks.length} {$t('taskList.filter.date.upcoming')}"
						>
							{$upcomingTasks.length > 99 ? '99+' : $upcomingTasks.length}
						</span>
					{:else if s.id === 'no_date' && $noDateTasks.length > 0}
						<span
							class="absolute -top-1 -inset-e-1.5 flex h-3.5 min-w-3.5 items-center justify-center
								rounded-full bg-foreground/15 text-[8px] font-medium leading-none text-muted-foreground px-0.5"
							aria-label="{$noDateTasks.length} {$t('taskList.filter.date.no_date')}"
						>
							{$noDateTasks.length > 99 ? '99+' : $noDateTasks.length}
						</span>
					{/if}
				</span>
				<span class="text-[11px] leading-none whitespace-nowrap">{s.short}</span>
			</button>
		{/each}
		<!-- Shares (always visible, count badge when > 0) -->
		<button
			type="button"
			onclick={handleOpenShares}
			class="flex flex-1 flex-col items-center gap-0.5 rounded-md py-2 px-1.5 text-xs transition-colors
				text-muted-foreground hover:bg-sidebar-accent/60"
			aria-label={$t('nav.shares')}
		>
			<span class="relative">
				<Share2 class="h-5 w-5" />
				{#if $activeSharesCount > 0}
					<span
						class="absolute -top-1 -inset-e-1.5 flex h-3.5 min-w-3.5 items-center justify-center
							rounded-full bg-foreground/15 text-[8px] font-medium leading-none text-muted-foreground px-0.5"
						aria-label="{$activeSharesCount} {$t('nav.shares')}"
					>
						{$activeSharesCount > 99 ? '99+' : $activeSharesCount}
					</span>
				{/if}
			</span>
			<span class="text-[11px] leading-none whitespace-nowrap">{$t('nav.shares')}</span>
		</button>
		<!-- Trash -->
		<button
			type="button"
			onclick={() => {
				onSectionClick?.(TRASH_SECTION.id);
				activeSection = TRASH_SECTION.id;
			}}
			class="flex flex-1 flex-col items-center gap-0.5 rounded-md py-2 px-1.5 text-xs transition-colors
				{activeSection === TRASH_SECTION.id
				? 'bg-sidebar-accent text-sidebar-accent-foreground'
				: 'text-muted-foreground hover:bg-sidebar-accent/60'}"
			aria-label={TRASH_SECTION.label}
			aria-current={activeSection === TRASH_SECTION.id ? 'page' : undefined}
		>
			<TRASH_SECTION.icon class="h-5 w-5" />
			<span class="text-[11px] leading-none whitespace-nowrap">{TRASH_SECTION.short}</span>
		</button>
	</div>
{:else}
	<!-- ── Vertical mode (desktop icon rail) ─────────────────────── -->
	<!-- The rail scrolls when it cannot fit (a phone in landscape with a banner
	     above the app, a very short window). Its buttons shrink first; what
	     still did not fit used to be cut off below the screen, and the last
	     entry is the user menu with "Logout". No scrollbar: the rail is 3rem
	     wide and the bar would cover the icons. -->
	<nav
		class="{alwaysVisible
			? 'flex'
			: 'hidden md:flex'} w-14 md:w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto overscroll-contain border-e border-sidebar-border [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
		style="background-color: var(--icon-rail); padding-top: calc(0.5rem + env(safe-area-inset-top, 0px)); padding-bottom: max(0.75rem, env(safe-area-inset-bottom, 0px));"
		aria-label={$t('common.navigation', { default: 'Nawigacja główna' })}
	>
		<!-- New task -->
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<button
						{...props}
						type="button"
						onclick={onNewTask}
						class="flex h-11 w-11 md:h-9 md:w-9 items-center justify-center rounded-lg text-sidebar-foreground
                   hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors"
						aria-label={$t('task.create.title')}
					>
						<SquarePlus class="h-6 w-6 md:h-5 md:w-5" />
					</button>
				{/snippet}
			</Tooltip.Trigger>
			<Tooltip.Content side={endSide} sideOffset={6}>{$t('task.create.title')}</Tooltip.Content>
		</Tooltip.Root>

		<!-- Section icons -->
		{#each SECTIONS as s (s.id)}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<button
							{...props}
							type="button"
							onclick={() => {
								onSectionClick?.(s.id);
								activeSection = s.id;
							}}
							class="flex h-11 w-11 md:h-9 md:w-9 items-center justify-center rounded-lg transition-colors
                {activeSection === s.id
								? 'bg-sidebar-accent text-sidebar-accent-foreground'
								: 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'}"
							aria-label={s.label}
							aria-current={activeSection === s.id ? 'page' : undefined}
						>
							<span class="relative">
								<s.icon class="h-6 w-6 md:h-5 md:w-5" />
								{#if s.id === 'overdue' && $overdueTasks.length > 0}
									<span
										class="absolute -top-1.5 -inset-e-2 flex h-4 min-w-4 items-center justify-center
											rounded-full text-[9px] font-bold leading-none bg-rt-due-overdue text-rt-due-overdue-foreground px-0.5"
										aria-label="{$overdueTasks.length} {$t('taskList.filter.date.overdue')}"
									>
										{$overdueTasks.length > 99 ? '99+' : $overdueTasks.length}
									</span>
								{:else if s.id === 'today' && $todayTasks.length > 0}
									<span
										class="absolute -top-1.5 -inset-e-2 flex h-4 min-w-4 items-center justify-center
											rounded-full text-[9px] font-bold leading-none bg-rt-due-today text-rt-due-today-foreground px-0.5"
										aria-label="{$todayTasks.length} {$t('taskList.filter.date.today')}"
									>
										{$todayTasks.length > 99 ? '99+' : $todayTasks.length}
									</span>
								{:else if s.id === 'starred' && $starredTasks.length > 0}
									<span
										class="absolute -top-1.5 -inset-e-2 flex h-4 min-w-4 items-center justify-center
											rounded-full bg-foreground/15 text-[9px] font-medium leading-none text-muted-foreground px-0.5"
										aria-label="{$starredTasks.length} {$t('taskList.filter.starred_only')}"
									>
										{$starredTasks.length > 99 ? '99+' : $starredTasks.length}
									</span>
								{:else if s.id === 'upcoming' && $upcomingTasks.length > 0}
									<span
										class="absolute -top-1.5 -inset-e-2 flex h-4 min-w-4 items-center justify-center
											rounded-full bg-foreground/15 text-[9px] font-medium leading-none text-muted-foreground px-0.5"
										aria-label="{$upcomingTasks.length} {$t('taskList.filter.date.upcoming')}"
									>
										{$upcomingTasks.length > 99 ? '99+' : $upcomingTasks.length}
									</span>
								{:else if s.id === 'no_date' && $noDateTasks.length > 0}
									<span
										class="absolute -top-1.5 -inset-e-2 flex h-4 min-w-4 items-center justify-center
											rounded-full bg-foreground/15 text-[9px] font-medium leading-none text-muted-foreground px-0.5"
										aria-label="{$noDateTasks.length} {$t('taskList.filter.date.no_date')}"
									>
										{$noDateTasks.length > 99 ? '99+' : $noDateTasks.length}
									</span>
								{/if}
							</span>
						</button>
					{/snippet}
				</Tooltip.Trigger>
				<Tooltip.Content side={endSide} sideOffset={6}>{s.label}</Tooltip.Content>
			</Tooltip.Root>
		{/each}

		<!-- Shares (always visible, count badge when > 0) -->
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<button
						{...props}
						type="button"
						onclick={handleOpenShares}
						class="flex h-11 w-11 md:h-9 md:w-9 items-center justify-center rounded-lg
							text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors"
						aria-label={$t('nav.shares')}
					>
						<span class="relative">
							<Share2 class="h-6 w-6 md:h-5 md:w-5" />
							{#if $activeSharesCount > 0}
								<span
									class="absolute -top-1.5 -inset-e-2 flex h-4 min-w-4 items-center justify-center
										rounded-full bg-foreground/15 text-[9px] font-medium leading-none text-muted-foreground px-0.5"
									aria-label="{$activeSharesCount} {$t('nav.shares')}"
								>
									{$activeSharesCount > 99 ? '99+' : $activeSharesCount}
								</span>
							{/if}
						</span>
					</button>
				{/snippet}
			</Tooltip.Trigger>
			<Tooltip.Content side={endSide} sideOffset={6}>{$t('nav.shares')}</Tooltip.Content>
		</Tooltip.Root>

		<!-- Trash -->
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<button
						{...props}
						type="button"
						onclick={() => {
							onSectionClick?.(TRASH_SECTION.id);
							activeSection = TRASH_SECTION.id;
						}}
						class="flex h-11 w-11 md:h-9 md:w-9 items-center justify-center rounded-lg transition-colors
							{activeSection === TRASH_SECTION.id
							? 'bg-sidebar-accent text-sidebar-accent-foreground'
							: 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'}"
						aria-label={TRASH_SECTION.label}
						aria-current={activeSection === TRASH_SECTION.id ? 'page' : undefined}
					>
						<TRASH_SECTION.icon class="h-6 w-6 md:h-5 md:w-5" />
					</button>
				{/snippet}
			</Tooltip.Trigger>
			<Tooltip.Content side={endSide} sideOffset={6}>{TRASH_SECTION.label}</Tooltip.Content>
		</Tooltip.Root>

		<div class="flex-1"></div>

		<!-- Support (donation page, leaves the app) -->
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<!-- eslint-disable svelte/no-navigation-without-resolve (external URL, leaves the app) -->
					<a
						{...props}
						href={supportUrl}
						target="_blank"
						rel="noopener noreferrer"
						class="flex h-11 w-11 md:h-9 md:w-9 items-center justify-center rounded-lg text-muted-foreground
                   hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors"
						aria-label={$t('nav.support')}
					>
						<Heart class="h-6 w-6 md:h-5 md:w-5" />
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{/snippet}
			</Tooltip.Trigger>
			<Tooltip.Content side={endSide} sideOffset={6}>{$t('nav.support')}</Tooltip.Content>
		</Tooltip.Root>

		<!-- Settings -->
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<button
						{...props}
						type="button"
						onclick={() => goto('/settings')}
						class="flex h-11 w-11 md:h-9 md:w-9 items-center justify-center rounded-lg text-muted-foreground
                   hover:bg-sidebar-accent hover:text-sidebar-accent-foreground transition-colors"
						aria-label={$t('settings.app_settings')}
					>
						<Settings class="h-6 w-6 md:h-5 md:w-5" />
					</button>
				{/snippet}
			</Tooltip.Trigger>
			<Tooltip.Content side={endSide} sideOffset={6}>{$t('settings.app_settings')}</Tooltip.Content>
		</Tooltip.Root>

		<!-- User avatar + menu -->
		{#if !loggingOut}
			{#if isMobileQuery.value}
				<button
					type="button"
					onclick={() => (userSheetOpen = true)}
					class="flex h-11 w-11 md:h-9 md:w-9 items-center justify-center rounded-lg hover:bg-sidebar-accent transition-colors"
					aria-label={userMenuLabel}
				>
					<span
						class="relative flex h-8 w-8 md:h-7 md:w-7 select-none items-center justify-center rounded-full bg-primary/10
							text-xs font-semibold text-primary"
					>
						{getUserInitial($session.user?.username ?? null)}
						{#if whatsNew.unread}
							<WhatsNewUnreadDot
								class="absolute -top-0.5 -inset-e-0.5 size-2.5 ring-2 ring-[var(--icon-rail)]"
							/>
						{/if}
					</span>
				</button>
			{:else}
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<button
								{...props}
								type="button"
								class="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-sidebar-accent transition-colors"
								aria-label={userMenuLabel}
							>
								<span
									class="relative flex h-7 w-7 select-none items-center justify-center rounded-full bg-primary/10
										text-xs font-semibold text-primary"
								>
									{getUserInitial($session.user?.username ?? null)}
									{#if whatsNew.unread}
										<WhatsNewUnreadDot
											class="absolute -top-0.5 -inset-e-0.5 size-2.5 ring-2 ring-[var(--icon-rail)]"
										/>
									{/if}
								</span>
							</button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content class="min-w-48 rounded-lg" side={endSide} align="end" sideOffset={6}>
						<DropdownMenu.Label class="p-0 font-normal">
							<div class="flex items-center gap-2 px-2 py-1.5 text-start text-sm">
								<span
									class="flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-full bg-primary/10
										text-xs font-semibold text-primary"
								>
									{getUserInitial($session.user?.username ?? null)}
								</span>
								<div class="grid flex-1 text-start text-sm leading-tight">
									<span class="truncate font-medium"
										>{$session.isLocalOnly
											? $t('local_mode.menu_title')
											: ($session.user?.username ?? '-')}</span
									>
									<span class="truncate text-xs text-muted-foreground"
										>{$session.isLocalOnly
											? $t('local_mode.menu_subtitle')
											: $t('common.e2ee_account', { default: 'Konto E2EE' })}</span
									>
								</div>
							</div>
						</DropdownMenu.Label>
						<DropdownMenu.Separator />
						<DropdownMenu.Group>
							<DropdownMenu.Item onclick={() => goto('/settings')}>
								<Settings class="h-4 w-4" />
								{$t('settings.app_settings')}
							</DropdownMenu.Item>
							<DropdownMenu.Item onclick={handleOpenWhatsNew}>
								<Sparkles class="h-4 w-4" />
								{$t('whats_new.title')}
								{#if whatsNew.unread}
									<WhatsNewUnreadDot class="ms-auto" label={$t('whats_new.unread')} />
								{/if}
							</DropdownMenu.Item>
							{#if $session.isLocalOnly && cryptoManager.isLocalPasscodeEnabled()}
								<DropdownMenu.Item onclick={handleLockNow}>
									<Lock class="h-4 w-4" />
									{$t('local_mode.passcode.lock_now_cta')}
								</DropdownMenu.Item>
							{/if}
							{#if $session.isAuthenticated && isWebLockEnabled()}
								<DropdownMenu.Item onclick={handleWebLockNow}>
									<Lock class="h-4 w-4" />
									{$t('web_lock.lock_now_cta')}
								</DropdownMenu.Item>
							{/if}
						</DropdownMenu.Group>
						{#if $session.isLocalOnly}
							<DropdownMenu.Separator />
							<DropdownMenu.Item onclick={() => goto('/auth/register')}>
								<UserPlus class="h-4 w-4" />
								{$t('local_mode.create_account')}
							</DropdownMenu.Item>
						{/if}
						{#if $session.isAuthenticated}
							<DropdownMenu.Separator />
							<DropdownMenu.Item
								onclick={handleLogout}
								class="text-destructive focus:text-destructive"
							>
								<LogOut class="h-4 w-4" />
								{$t('common.logout', { default: 'Wyloguj się' })}
							</DropdownMenu.Item>
						{/if}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			{/if}
		{/if}
	</nav>
{/if}

<!-- Shares manage dialog (mounted once, used by both nav modes) -->
<ManageSharesDialog bind:open={sharesDialogOpen} sourceId={null} />

<!-- Account-required prompt (shares opened in local-only mode) -->
<AccountRequiredDialog bind:open={accountRequiredOpen} reason="sharing" />

<!-- Mobile: User menu Sheet -->
<Sheet bind:open={userSheetOpen}>
	<SheetContent side="bottom" class="h-auto">
		<SheetHeader>
			<SheetTitle>
				<div class="flex items-center gap-2">
					<span
						class="flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-full bg-primary/10
							text-xs font-semibold text-primary"
					>
						{getUserInitial($session.user?.username ?? null)}
					</span>
					<div class="grid flex-1 text-start text-sm leading-tight">
						<span class="truncate font-medium"
							>{$session.isLocalOnly
								? $t('local_mode.menu_title')
								: ($session.user?.username ?? '-')}</span
						>
						<span class="truncate text-xs font-normal text-muted-foreground"
							>{$session.isLocalOnly
								? $t('local_mode.menu_subtitle')
								: $t('common.e2ee_account', { default: 'Konto E2EE' })}</span
						>
					</div>
				</div>
			</SheetTitle>
		</SheetHeader>
		<div class="mt-4 space-y-1">
			<Button
				variant="ghost"
				class="w-full justify-start"
				onclick={() => {
					userSheetOpen = false;
					goto('/settings');
				}}
			>
				<Settings class="me-2 h-4 w-4" />
				{$t('settings.app_settings')}
			</Button>
			<Button variant="ghost" class="w-full justify-start" onclick={handleOpenWhatsNew}>
				<Sparkles class="me-2 h-4 w-4" />
				{$t('whats_new.title')}
				{#if whatsNew.unread}
					<WhatsNewUnreadDot class="ms-auto" label={$t('whats_new.unread')} />
				{/if}
			</Button>
			{#if $session.isLocalOnly && cryptoManager.isLocalPasscodeEnabled()}
				<Button
					variant="ghost"
					class="w-full justify-start"
					onclick={() => {
						userSheetOpen = false;
						handleLockNow();
					}}
				>
					<Lock class="me-2 h-4 w-4" />
					{$t('local_mode.passcode.lock_now_cta')}
				</Button>
			{/if}
			{#if $session.isAuthenticated && isWebLockEnabled()}
				<Button
					variant="ghost"
					class="w-full justify-start"
					onclick={() => {
						userSheetOpen = false;
						handleWebLockNow();
					}}
				>
					<Lock class="me-2 h-4 w-4" />
					{$t('web_lock.lock_now_cta')}
				</Button>
			{/if}
			{#if $session.isLocalOnly}
				<Button
					variant="ghost"
					class="w-full justify-start"
					onclick={() => {
						userSheetOpen = false;
						goto('/auth/register');
					}}
				>
					<UserPlus class="me-2 h-4 w-4" />
					{$t('local_mode.create_account')}
				</Button>
			{/if}
			{#if $session.isAuthenticated}
				<Button
					variant="ghost"
					class="w-full justify-start text-destructive hover:text-destructive"
					onclick={() => {
						userSheetOpen = false;
						handleLogout();
					}}
				>
					<LogOut class="me-2 h-4 w-4" />
					{$t('common.logout', { default: 'Wyloguj się' })}
				</Button>
			{/if}
		</div>
	</SheetContent>
</Sheet>
