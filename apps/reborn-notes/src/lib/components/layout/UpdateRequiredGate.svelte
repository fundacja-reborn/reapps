<script lang="ts">
  import { appUpdateStore, dismissUpdateGate } from '$lib/stores/app-update.store';
  import { t } from '$lib/stores/i18n.store';
  import { Button } from '@reborn/ui';
  import { Download } from '@lucide/svelte';
  import { nativeChannel } from '$lib/utils/native-channel';

  // The FOSS APK has no store button (defaultStoreUrl): the text says where to
  // update instead.
  const descriptionKey =
    nativeChannel() === 'foss'
      ? 'app.update_gate.required_description_foss'
      : 'app.update_gate.required_description';

  function openStore(url: string) {
    // External origin - Capacitor routes it to the system browser, the
    // desktop shell to the default app (src-tauri/src/external_links.rs).
    window.open(url, '_blank', 'noopener');
  }
</script>

<!--
  Native min-version gate (Faza 5, plan D5). Full-screen, once per launch, when
  the server says this build is below the supported minimum (i.e. a critical
  patch shipped). It no longer locks the app (decision of 2026-12-06): the
  server traffic is paused anyway (`update-pause.ts` in @reborn/platform), so
  "Continue without sync" closes it for this launch and UpdatePausedBanner
  keeps the reminder. A full-screen lock let a server taken over switch the
  app off and locked out for good anyone whose device cannot install the new
  build. Local data stays untouched and the user stays logged in - after
  updating from the store the app syncs what was queued. Rendered
  native-gated from +layout.svelte, so the web bundle dead-code-eliminates it.
-->
{#if $appUpdateStore.severity === 'required' && !$appUpdateStore.gateDismissed}
  <div
    class="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-background px-8 text-center"
    role="alertdialog"
    aria-modal="true"
    aria-labelledby="update-gate-title"
    aria-describedby="update-gate-description update-gate-continue-hint"
  >
    <Download class="h-12 w-12 text-muted-foreground" aria-hidden="true" />
    <h1 id="update-gate-title" class="text-xl font-semibold">
      {$t('app.update_gate.required_title')}
    </h1>
    <p id="update-gate-description" class="max-w-sm text-sm text-muted-foreground">
      {$t(descriptionKey)}
    </p>
    <p id="update-gate-continue-hint" class="max-w-sm text-sm text-muted-foreground">
      {$t('app.update_gate.continue_hint')}
    </p>
    {#if $appUpdateStore.storeUrl}
      {@const storeUrl = $appUpdateStore.storeUrl}
      <Button onclick={() => openStore(storeUrl)}>
        {$t('app.update_gate.open_store')}
      </Button>
    {/if}
    <Button variant="ghost" onclick={dismissUpdateGate}>
      {$t('app.update_gate.continue_without_sync')}
    </Button>
  </div>
{/if}
