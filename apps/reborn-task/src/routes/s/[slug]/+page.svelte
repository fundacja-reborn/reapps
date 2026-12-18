<script lang="ts">
  import { copyText } from '$lib/utils/clipboard';
  import { downloadBlob } from '$lib/utils/download';
  import { API_BASE } from '$lib/utils/api-base';
  import { onMount } from 'svelte';
  import { base } from '$app/paths';
  import { afterNavigate } from '$app/navigation';
  import { goto } from '$lib/utils/navigation';
  import { page } from '$app/stores';
  import { Button, Input, Card, toastStore } from '@reborn/ui';
  import {
    AlertCircle,
    AlertOctagon,
    ArrowLeft,
    Ban,
    Check,
    Clock,
    Copy,
    Download,
    Eye,
    EyeOff,
    KeyRound,
    Link2Off,
    ListPlus,
    Lock,
    ShieldAlert,
    ShieldCheck
  } from '@lucide/svelte';
  import { get } from 'svelte/store';
  import { t, locale } from '$lib/stores/i18n.store';
  import { user } from '$lib/stores/auth.store';
  import {
    sharedTaskFitsLimits,
    stashSharedTaskSave,
    taskFromSnapshot
  } from '$lib/services/share-save';
  import { intlLocale } from '@reborn/i18n';
  import TaskSnapshotView from '$lib/components/tasks/TaskSnapshotView.svelte';
  import { formatSnapshotDueDate } from '$lib/services/task-formatting.service';
  import ShareGate from '$lib/components/share/ShareGate.svelte';
  import { shareViewExit, type ShareViewExit } from '@reborn/platform';
  import {
    importKeyFromBase64url,
    decryptSnapshotPayload,
    parseShareFragment
  } from '@reborn/crypto';
  import {
    SharedSnapshotPayloadSchema,
    type SharedSnapshotPayload,
    type SharePublicResponse
  } from '@reborn/types';

  // See notes-side share viewer for rationale: terminal "the link is gone"
  // states get the soft CTA, recoverable / transient states don't.
  const LEARN_MORE_URL = 'https://reapps.eu';

  type Stage =
    | 'loading'
    | 'missing-key'
    | 'not-found'
    | 'expired'
    | 'revoked'
    | 'exhausted'
    | 'decrypt-failed'
    | 'password-prompt'
    | 'ready'
    | 'error';

  let stage = $state<Stage>('loading');
  let errorDetail = $state('');
  let password = $state('');
  let showPassword = $state(false);
  let passwordWrong = $state(false);
  let passwordSubmitting = $state(false);
  let payload = $state<SharedSnapshotPayload | null>(null);
  let expiresAt = $state<string | null>(null);
  let accessCount = $state<number | null>(null);
  let maxAccessCount = $state<number | null>(null);

  let slug = '';
  let fragmentKey = '';
  // Bumped on every load. A response for a share the view has already left (a
  // second link opened over the first) must not overwrite the newer one.
  let loadSeq = 0;

  let copyStatus = $state<'idle' | 'copied' | 'failed'>('idle');
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  function sanitizeFilename(name: string): string {
    return (name.replace(/[\\/:*?"<>|\n\r\t]/g, '_').trim() || 'task').slice(0, 100);
  }

  // Tasks aren't authored in markdown - the snapshot is structured data
  // (title + metadata + subtasks + description). We synthesize a light
  // markdown representation that mirrors what the viewer sees: title as
  // H1, an optional meta line for due date / completed flag, then sections
  // for subtasks (as GFM task-list items) and free-form description. Same
  // labels as the rendered view so the .md file reads in the recipient's
  // locale.
  function buildTaskMarkdown(p: NonNullable<typeof taskPayload>): string {
    const headline =
      p.display_name?.trim() || p.title?.trim() || $t('share.view.untitled');
    const lines: string[] = [`# ${headline}`, ''];

    const meta: string[] = [];
    if (p.metadata.due_date) {
      meta.push(
        `${$t('share.view.task.due_date_label')}: ${formatDueDate(p.metadata.due_date, p.metadata.has_time)}`
      );
    }
    if (p.metadata.is_completed) {
      meta.push(`✓ ${$t('share.view.task.completed_badge')}`);
    }
    if (meta.length > 0) {
      lines.push(...meta, '');
    }

    if (p.subtasks.length > 0) {
      lines.push(`## ${$t('share.view.task.subtasks_label')}`, '');
      for (const subtask of p.subtasks) {
        const done = (subtask.metadata as { is_completed?: boolean } | undefined)?.is_completed;
        lines.push(`- [${done ? 'x' : ' '}] ${subtask.name}`);
      }
      lines.push('');
    }

    if (p.description) {
      lines.push(`## ${$t('share.view.task.description_label')}`, '', p.description, '');
    }

    return lines.join('\n').replace(/\n+$/, '\n');
  }

  async function handleCopyMarkdown() {
    if (!taskPayload) return;
    try {
      await copyText(buildTaskMarkdown(taskPayload));
      copyStatus = 'copied';
    } catch {
      copyStatus = 'failed';
    }
    if (copyResetTimer) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      copyStatus = 'idle';
      copyResetTimer = null;
    }, 2000);
  }

  function handleDownloadMarkdown() {
    if (!taskPayload) return;
    const label =
      taskPayload.display_name?.trim() ||
      taskPayload.title?.trim() ||
      $t('share.view.untitled');
    const blob = new Blob([buildTaskMarkdown(taskPayload)], {
      type: 'text/markdown; charset=utf-8'
    });
    // Native shells save through the share sheet (`<a download>` does nothing in WKWebView).
    void downloadBlob(blob, `${sanitizeFilename(label)}.md`);
  }

  // Native shells only: the way out of the snapshot (see the notes share view
  // and guideline 59, "Wyjście z podglądu"). The previous route decides between
  // walking back to the screen the app showed before the link and replacing
  // this entry with the start route, whose redirect lands on All tasks or the
  // login / lock screen (a full load when the document itself started here,
  // see shareViewExit). The Android hardware BACK keeps its own meaning: after
  // a cold start it returns to the app that sent the link.
  let exitTarget: ShareViewExit = 'home';
  // The component outlives a second share link (same route, reused), so its
  // first navigation tells whether the document itself started here.
  let bootedOnShareView: boolean | null = null;
  // "Save to my tasks" needs the app booted (it hands over to the app layout),
  // so it stays hidden when the document started here.
  let saveAvailable = $state(false);
  let saving = $state(false);

  // The first load is `type: 'enter'`. Not `from === null`: in a client-rendered
  // app (ssr = false) SvelteKit gives the first navigation a `from` whose `url`
  // is null, and reading its pathname threw before the share was fetched - a
  // link opened in a browser stayed on "Loading..." (2026-12-05).
  afterNavigate(({ from, type }) => {
    bootedOnShareView ??= type === 'enter';
    exitTarget = shareViewExit(from?.url?.pathname, bootedOnShareView);
    saveAvailable = __REBORN_NATIVE__ && !bootedOnShareView;
    loadShare();
  });

  function exitShareView() {
    if (exitTarget === 'back') history.back();
    else if (exitTarget === 'reload') window.location.replace(`${base}/`);
    else void goto('/', { replaceState: true });
  }

  // "Save to my tasks" (native shells; guideline 59, same hand-over as "Save to
  // my notes"): leaves the snapshot as a task draft in memory and opens the
  // start route; the app layout creates the task in the default list once the
  // lists are loaded - right away, or after the lock / login screen the auth
  // guard puts up - and opens it. No second fetch, so a share limited to one
  // open still saves. The account the app is on rides along, so the draft is
  // dropped if a different account unlocks. A task whose title or description
  // is over the limit is refused here, while the recipient still has it open
  // (the app layout checks again before creating it).
  function handleSaveToTasks() {
    if (!taskPayload || saving) return;
    const draft = taskFromSnapshot(taskPayload, $t('share.view.untitled'));
    if (!sharedTaskFitsLimits(draft)) {
      toastStore.error($t('share.view.save_too_large'));
      return;
    }
    saving = true;
    stashSharedTaskSave(draft, get(user)?.id ?? null);
    void goto('/', { replaceState: true });
  }

  function classifyGoneCode(code: string | undefined): Stage {
    if (code === 'EXHAUSTED') return 'exhausted';
    if (code === 'REVOKED') return 'revoked';
    return 'expired';
  }

  async function fetchSnapshot(passwordValue?: string) {
    const headers: Record<string, string> = {};
    if (passwordValue) headers['X-Share-Password'] = passwordValue;
    // API_BASE: the remote API in the native shell, where a deep link opens
    // this page (same-origin `${base}/api` on web).
    return fetch(`${API_BASE}/shares/${encodeURIComponent(slug)}`, {
      method: 'GET',
      credentials: 'omit',
      headers
    });
  }

  async function decryptAndShow(ciphertext: string, seq: number) {
    try {
      const key = await importKeyFromBase64url(fragmentKey);
      const decrypted = await decryptSnapshotPayload(ciphertext, key);
      if (seq !== loadSeq) return;
      const parsed = SharedSnapshotPayloadSchema.safeParse(decrypted);
      if (!parsed.success) {
        stage = 'decrypt-failed';
        return;
      }
      payload = parsed.data;
      stage = 'ready';
    } catch {
      if (seq !== loadSeq) return;
      stage = 'decrypt-failed';
    }
  }

  async function attempt(initial: boolean, passwordValue?: string) {
    const seq = loadSeq;
    try {
      const res = await fetchSnapshot(passwordValue);
      if (seq !== loadSeq) return;
      if (res.status === 401 && !initial) {
        passwordWrong = true;
        passwordSubmitting = false;
        return;
      }
      if (!res.ok) {
        if (res.status === 404) {
          stage = 'not-found';
          return;
        }
        if (res.status === 410) {
          const body = await res.json().catch(() => ({}));
          if (seq !== loadSeq) return;
          stage = classifyGoneCode(body?.code);
          return;
        }
        stage = 'error';
        return;
      }
      const json = (await res.json()) as { success: boolean; data: SharePublicResponse };
      if (seq !== loadSeq) return;
      const data = json.data;
      if (data.password_required) {
        stage = 'password-prompt';
        return;
      }
      expiresAt = data.expires_at;
      accessCount = data.access_count;
      maxAccessCount = data.max_access_count;
      await decryptAndShow(data.payload_encrypted, seq);
    } catch (err: unknown) {
      if (seq !== loadSeq) return;
      stage = 'error';
      errorDetail = err instanceof Error ? err.message : String(err);
    }
  }

  // Loads the share the URL names. The page component is reused when a second
  // link opens over the first (same route, new slug or key: an App Link while
  // the view is up, or a share link inside a shared note), so this runs on
  // every navigation (afterNavigate above), not only on mount. It also runs on
  // mount (below): afterNavigate fires only for a component that is mounted by
  // the time the navigation ends, so a layout that holds the page back would
  // leave the view on "Loading..." for good. The same slug and key load once.
  // Each load counts as one open of the share, like a page load on the web.
  function loadShare() {
    const nextSlug = $page.params.slug ?? '';
    const fragment = parseShareFragment(window.location.hash);
    const nextKey = fragment?.key ?? '';
    if (loadSeq > 0 && nextSlug === slug && nextKey === fragmentKey) return;
    loadSeq += 1;
    slug = nextSlug;
    fragmentKey = nextKey;
    stage = 'loading';
    errorDetail = '';
    password = '';
    showPassword = false;
    passwordWrong = false;
    passwordSubmitting = false;
    payload = null;
    expiresAt = null;
    accessCount = null;
    maxAccessCount = null;
    copyStatus = 'idle';
    saving = false;
    if (fragment) void attempt(true);
    else stage = 'missing-key';
  }

  async function handlePasswordSubmit() {
    if (passwordSubmitting) return;
    passwordSubmitting = true;
    passwordWrong = false;
    await attempt(false, password);
    if (stage === 'password-prompt' || passwordWrong) {
      passwordSubmitting = false;
    }
  }

  onMount(() => {
    // The first load must not depend on afterNavigate (see loadShare).
    loadShare();

    // Mirror notes share view: tag <html>/<body> so any current/future global
    // body scroll-lock (e.g. mobile keyboard workaround) can opt this public
    // read-only page out. Harmless if no such rule exists yet.
    document.documentElement.classList.add('share-view');
    document.body.classList.add('share-view');

    return () => {
      document.documentElement.classList.remove('share-view');
      document.body.classList.remove('share-view');
    };
  });

  function formatDate(iso: string | null | undefined): string {
    if (!iso) return '';
    try {
      // time-format-ignore: public share page - the visitor has no account settings, so the clock follows the language
      return new Date(iso).toLocaleString(intlLocale(get(locale)));
    } catch {
      return iso;
    }
  }

  // A date-only due date shows no time of day (formatSnapshotDueDate).
  function formatDueDate(iso: string | null | undefined, hasTime: boolean | undefined): string {
    return formatSnapshotDueDate(iso, hasTime, get(locale), null);
  }

  const taskPayload = $derived(payload && payload.type === 'task' ? payload : null);
  // Only `due_date` and `is_completed` are surfaced in the public snapshot.
  // `is_starred` is intentionally NOT read here: starring is the owner's
  // personal organisational metadata ("this matters to me"), with no shared
  // semantic for the recipient, and surfacing it would subtly leak personal
  // state. The full payload field stays in the encrypted blob for owner-side
  // previews (TaskSnapshotView with showHeader=true), just not here.
  const taskMeta = $derived(taskPayload?.metadata as
    | { due_date?: string | null; has_time?: boolean; is_completed?: boolean }
    | undefined);
</script>

<svelte:head>
  <title>{$t('share.view.read_only_badge')} - reborn/task</title>
  <meta name="robots" content="noindex, nofollow" />
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<!-- pt: the native shells open share links in-app, edge-to-edge (0 on the web). -->
<div class="flex min-h-screen flex-col bg-background pt-[env(safe-area-inset-top,0px)]">
  {#if __REBORN_NATIVE__}
    <!-- Native shells: the way back into the app, above every stage, sticky
         below the safe-area inset. Same bar as the notes share view. -->
    <nav class="sticky top-[env(safe-area-inset-top,0px)] z-10 border-b bg-background">
      <div class="mx-auto flex h-12 w-full max-w-3xl items-center px-4">
        <Button
          variant="ghost"
          size="sm"
          onclick={exitShareView}
          aria-label={$t('share.view.back_to_app', { values: { app: 're/task' } })}
          class="-ms-2 h-10 gap-1 px-2"
        >
          <ArrowLeft class="size-5" aria-hidden="true" />
          <span>re/task</span>
        </Button>
      </div>
    </nav>
  {/if}
  <div class="mx-auto w-full max-w-3xl flex-1 px-4">
    <!-- Metadata-only header. Brand attribution lives in the footer instead -
         shared content is the user's, not re/task's, so we avoid letterhead
         framing. Mirrors the notes share viewer pattern.

         Differs from notes: the task title is NOT in this header - it lives
         below the border (see <main> below) as the document's h1. Rationale:
         tasks have no "content-supplied" title (no markdown H1), so the task
         title IS the document title and deserves the visual prominence the
         markdown H1 plays in notes. Mirrors the in-app task detail layout.
         Here we keep only share-level metadata: who shared, when, plus the
         read-only chrome on the right.

         Header only renders once the snapshot is unlocked: pre-unlock there
         is no metadata to surface, and a lone READ-ONLY badge over an empty
         page looked unloved. The password gate (and other blocking states)
         carry their own self-contained centered layout below. See notes
         share viewer for the matching pattern.

         Mobile layout: `flex-col-reverse` so chrome (READ-ONLY · EXPIRES)
         appears as a status row on top, then the share-meta row below. See
         notes share viewer for the squeeze bug this avoids. -->
    {#if stage === 'ready' && taskPayload}
    <header class="flex flex-col-reverse gap-y-1 border-b py-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between sm:gap-x-4 sm:gap-y-2">
      <div class="min-w-0 sm:flex-1">
        {#if stage === 'ready' && taskPayload}
          <div class="flex flex-wrap gap-x-2 gap-y-1 text-xs leading-snug text-muted-foreground">
            {#if taskPayload.shared_by_label}
              <span>{$t('share.view.shared_by', { values: { label: taskPayload.shared_by_label } })}</span>
              <span aria-hidden="true">·</span>
            {/if}
            <span>{$t('share.view.shared_at', { values: { relative: formatDate(taskPayload.shared_at) } })}</span>
          </div>
        {/if}
      </div>
      <!-- `leading-snug` here so wrapped chrome rows have predictable height
           that matches the meta leading - was the source of the uneven mobile
           rhythm (chrome wrap-gap 4px vs block-gap 8px). Now uniformly 4px. -->
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] uppercase leading-snug tracking-wider text-muted-foreground">
        <span class="inline-flex items-center gap-1">
          <ShieldCheck class="h-3.5 w-3.5" />
          {$t('share.view.read_only_badge')}
        </span>
        {#if stage === 'ready' && taskPayload}
          {#if maxAccessCount !== null && accessCount !== null}
            <span aria-hidden="true">·</span>
            <span>
              {$t('share.view.opens_progress', {
                values: { used: accessCount, max: maxAccessCount }
              })}
            </span>
          {/if}
          {#if expiresAt}
            <span aria-hidden="true">·</span>
            <span>{$t('share.view.expires_in', { values: { relative: formatDate(expiresAt) } })}</span>
          {/if}
        {/if}
      </div>
    </header>
    <!-- Recipient actions row. Mirrors the notes share viewer: ghost buttons
         dimmed to match the chrome row above. For a task there is no native
         markdown source, so the handlers synthesize a light .md (title +
         meta + subtasks as GFM task-list + description) before copy/save -
         see buildTaskMarkdown above. -->
    <div class="mt-2 flex justify-end gap-1">
      {#if __REBORN_NATIVE__ && saveAvailable}
        <!-- The recipient's main action in the app, so its label stays
             visible on a phone (Copy / Download shrink to icons). -->
        <Button
          variant="outline"
          size="sm"
          onclick={handleSaveToTasks}
          disabled={saving}
          class="text-xs font-normal"
        >
          <ListPlus class="h-3.5 w-3.5" />
          <span>{$t('share.view.actions.save_to_tasks')}</span>
        </Button>
      {/if}
      <Button
        variant="ghost"
        size="sm"
        onclick={handleCopyMarkdown}
        title={$t('share.view.actions.copy_markdown')}
        aria-label={$t('share.view.actions.copy_markdown')}
        class="text-xs font-normal text-muted-foreground hover:text-foreground"
      >
        {#if copyStatus === 'copied'}
          <Check class="h-3.5 w-3.5 text-green-600 dark:text-green-500" />
          <span class="hidden sm:inline">{$t('share.view.actions.copy_done')}</span>
        {:else if copyStatus === 'failed'}
          <AlertCircle class="h-3.5 w-3.5 text-destructive" />
          <span class="hidden sm:inline">{$t('share.view.actions.copy_failed')}</span>
        {:else}
          <Copy class="h-3.5 w-3.5" />
          <span class="hidden sm:inline">{$t('share.view.actions.copy_markdown')}</span>
        {/if}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onclick={handleDownloadMarkdown}
        title={$t('share.view.actions.download_markdown')}
        aria-label={$t('share.view.actions.download_markdown')}
        class="text-xs font-normal text-muted-foreground hover:text-foreground"
      >
        <Download class="h-3.5 w-3.5" />
        <span class="hidden sm:inline">{$t('share.view.actions.download_markdown')}</span>
      </Button>
    </div>
    {/if}

    <main class="flex flex-col gap-6 pb-10 pt-10">
      {#if stage === 'loading'}
      <p class="text-sm text-muted-foreground">{$t('share.view.loading')}</p>
    {:else if stage === 'missing-key'}
      <ShareGate
        icon={KeyRound}
        title={$t('share.view.gate.title.missing_key')}
        hint={$t('share.view.gate.hint.missing_key')}
      />
    {:else if stage === 'not-found'}
      <ShareGate
        icon={Link2Off}
        title={$t('share.view.gate.title.not_found')}
        hint={$t('share.view.gate.hint.not_found')}
        cta={{
          label: $t('share.view.gate.cta_learn_more', { values: { app: 're/task' } }),
          href: LEARN_MORE_URL
        }}
      />
    {:else if stage === 'expired'}
      <ShareGate
        icon={Clock}
        title={$t('share.view.gate.title.expired')}
        hint={$t('share.view.gate.hint.expired')}
        cta={{
          label: $t('share.view.gate.cta_learn_more', { values: { app: 're/task' } }),
          href: LEARN_MORE_URL
        }}
      />
    {:else if stage === 'revoked'}
      <ShareGate
        icon={Ban}
        title={$t('share.view.gate.title.revoked')}
        hint={$t('share.view.gate.hint.revoked')}
        cta={{
          label: $t('share.view.gate.cta_learn_more', { values: { app: 're/task' } }),
          href: LEARN_MORE_URL
        }}
      />
    {:else if stage === 'exhausted'}
      <ShareGate
        icon={AlertOctagon}
        title={$t('share.view.gate.title.exhausted')}
        hint={$t('share.view.gate.hint.exhausted')}
        cta={{
          label: $t('share.view.gate.cta_learn_more', { values: { app: 're/task' } }),
          href: LEARN_MORE_URL
        }}
      />
    {:else if stage === 'decrypt-failed'}
      <ShareGate
        icon={ShieldAlert}
        title={$t('share.view.gate.title.decrypt_failed')}
        hint={$t('share.view.gate.hint.decrypt_failed')}
      />
    {:else if stage === 'error'}
      <ShareGate
        icon={AlertCircle}
        title={$t('share.view.gate.title.error')}
        hint={errorDetail || $t('share.view.gate.hint.error')}
      />
    {:else if stage === 'password-prompt'}
      <!-- Pre-unlock gate. Mirrors the notes share viewer pattern: centered
           narrow column with a small re/task logo + intro + card so the
           recipient sees this is a re/task share rather than a phishing
           page. Logo at h-5 (one notch smaller than the in-app login). -->
      <div class="mx-auto flex w-full max-w-md flex-col items-center gap-6 pt-4 sm:pt-12">
        <div class="flex flex-col items-center gap-3 text-center">
          <img src="{base}/logo-black.svg" alt="re/task" class="block h-5 w-auto dark:hidden" />
          <img
            src="{base}/logo-white.svg"
            alt="re/task"
            class="hidden h-5 w-auto dark:block dark:opacity-80"
          />
          <p class="text-sm text-muted-foreground">
            {$t('share.view.password_intro')}
          </p>
        </div>
        <Card class="flex w-full flex-col gap-4 p-6">
          <div class="flex items-center gap-2">
            <Lock class="h-5 w-5 text-muted-foreground" />
            <h1 class="text-base font-semibold">{$t('share.view.password_prompt')}</h1>
          </div>
          <form
            class="flex flex-col gap-3"
            onsubmit={(e) => {
              e.preventDefault();
              void handlePasswordSubmit();
            }}
          >
            <div class="relative">
              <Input
                type={showPassword ? 'text' : 'password'}
                bind:value={password}
                placeholder={$t('share.create.password_placeholder')}
                autocomplete="off"
                disabled={passwordSubmitting}
                class="pe-10"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                class="absolute inset-e-0 top-0 h-full px-3 py-2 hover:bg-transparent"
                onclick={() => (showPassword = !showPassword)}
                tabindex={-1}
              >
                {#if showPassword}
                  <EyeOff class="h-4 w-4 text-muted-foreground" />
                {:else}
                  <Eye class="h-4 w-4 text-muted-foreground" />
                {/if}
              </Button>
            </div>
            {#if passwordWrong}
              <p class="text-sm text-destructive">{$t('share.view.password_wrong')}</p>
            {/if}
            <Button type="submit" disabled={passwordSubmitting || password.length === 0}>
              {$t('share.view.password_submit')}
            </Button>
          </form>
        </Card>
      </div>
    {:else if stage === 'ready' && taskPayload}
      <!-- Task title lives in the content area (not the header) because the
           task title IS the document title - tasks have no markdown body to
           supply one. Semantic h1 (one per page, a11y/SEO), visual text-xl
           (lighter than the default 2rem h1; the snapshot is meant to read
           like a document, not a heading-only landing page). -->
      {@const headline = taskPayload.display_name?.trim() || taskPayload.title || $t('share.view.untitled')}
      <header class="flex flex-col gap-1">
        <h1
          class="break-words text-xl font-semibold leading-tight text-foreground"
          class:line-through={taskMeta?.is_completed}
        >
          {headline}
        </h1>
        {#if taskMeta?.due_date || taskMeta?.is_completed}
          <div class="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {#if taskMeta?.due_date}
              <span>{$t('share.view.task.due_date_label')}: {formatDueDate(taskMeta.due_date, taskMeta.has_time)}</span>
            {/if}
            {#if taskMeta?.due_date && taskMeta?.is_completed}
              <span aria-hidden="true">·</span>
            {/if}
            {#if taskMeta?.is_completed}
              <span>{$t('share.view.task.completed_badge')}</span>
            {/if}
          </div>
        {/if}
      </header>
      <TaskSnapshotView payload={taskPayload} showHeader={false} />
    {/if}
    </main>
  </div>

  <!-- Footer attribution. See notes share viewer for design rationale. -->
  <footer class="border-t border-border/60">
    <div class="mx-auto w-full max-w-3xl px-4 py-4 text-center text-xs text-muted-foreground">
      <span>{$t('share.view.footer_shared_from', { values: { app: 're/task' } })}</span>
      <span aria-hidden="true"> · </span>
      <span>{$t('share.view.footer_e2e_encrypted')}</span>
      <span aria-hidden="true"> · </span>
      <a
        href="https://reapps.eu"
        target="_blank"
        rel="noopener noreferrer"
        class="underline-offset-2 hover:underline"
      >
        reapps.eu
      </a>
    </div>
  </footer>
</div>
