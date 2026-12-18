<script lang="ts">
  import { base } from '$app/paths';
  import { onDestroy, onMount } from 'svelte';
  import { goto } from '$lib/utils/navigation';
  import { page } from '$app/stores';
  import { AuthLayout, Button, Alert, AlertDescription } from '@reborn/ui';
  import { Fingerprint, ScanFace, Lock } from '@lucide/svelte';
  import { t } from '$lib/stores/i18n.store';
  import { cryptoManager } from '@reborn/crypto';
  import { authStore } from '$lib/stores/auth.store';
  import { unlock as appLockUnlock, getAppLockAvailability } from '$lib/services/app-lock.service';
  import { shareLinkIdle } from '$lib/services/share-link';
  import type { BiometryKind } from '$lib/utils/native-biometric-auth';
  import { createLogger } from '@reborn/utils';

  const logger = createLogger('AppLockRoute');

  let loading = $state(false);
  let error = $state<string | null>(null);
  let biometryKind = $state<BiometryKind>('none');
  // Until the device answers, `none` only means "not known yet" - the
  // device-password wording must not flash before "Face ID" replaces it.
  let biometryKnown = $state(false);
  let isRedirecting = false;
  // False once this screen is gone. A share link can replace it while the
  // system prompt is still up (see runUnlock).
  let onScreen = true;
  onDestroy(() => {
    onScreen = false;
  });

  const returnTo = $derived.by(() => $page.url.searchParams.get('returnTo') || '/');

  // A human label for the device's biometry, used in the prompt + description.
  const biometryLabel = $derived(
    biometryKind === 'none'
      ? $t('app_lock.biometry.generic')
      : $t(`app_lock.biometry.${biometryKind}`)
  );

  // Account users always have the password escape hatch (decrypts the key from
  // the server-stored wrap). Local-only sessions are out of App Lock's scope.
  const canUsePassword = $derived($authStore.isAuthenticated);

  onMount(() => {
    // Nothing to unlock (not locked / already unlocked) → leave.
    if (!cryptoManager.isAppLockLocked()) {
      isRedirecting = true;
      void goto(returnTo);
      return;
    }
    void getAppLockAvailability().then((status) => {
      biometryKind = status.kind;
      biometryKnown = true;
    });
    // Auto-prompt on first paint - this runs after boot (the raw-bridge plugin
    // has no nested dynamic import, so it is safe from the cold-start wedge).
    void promptOnArrival();
  });

  // A share link on its way replaces this screen with the share view, and a
  // system prompt called now would stay up over it. At a cold start that also
  // covers the moment before the app knows whether a link started it
  // (share-link.ts). So the prompt waits, and comes only when this screen is
  // still the one on screen. The Unlock button below does not wait.
  async function promptOnArrival() {
    await shareLinkIdle();
    if (!onScreen) return;
    void runUnlock();
  }

  function messageForCode(code: string): string | null {
    switch (code) {
      case 'userCancel':
      case 'systemCancel':
      case 'appCancel':
        // User-initiated cancel - no error noise, just let them retry.
        return null;
      case 'biometryLockout':
        return $t('app_lock.error.lockout');
      case 'biometryNotAvailable':
      case 'biometryNotEnrolled':
      case 'passcodeNotSet':
      case 'noDeviceCredential':
        return $t('app_lock.error.unavailable');
      case 'vaultEmpty':
        return $t('app_lock.error.vault');
      default:
        return $t('app_lock.error.failed');
    }
  }

  async function runUnlock() {
    if (loading || isRedirecting) return;
    loading = true;
    error = null;
    try {
      const result = await appLockUnlock({
        reason: $t('app_lock.prompt.reason'),
        cancelTitle: $t('app_lock.prompt.cancel'),
        androidTitle: $t('app_lock.prompt.android_title'),
        androidSubtitle: $t('app_lock.prompt.android_subtitle'),
        iosFallbackTitle: '',
        macosReason: $t('app_lock.prompt.macos_reason')
      });
      if (result.ok) {
        // The app is unlocked either way. When a share link arrived while
        // the system prompt was up, its view has replaced this screen and
        // the user is reading the share: going to returnTo now would take
        // them away from it.
        if (!onScreen) return;
        isRedirecting = true;
        await goto(returnTo);
        return;
      }
      error = messageForCode(result.code);
    } catch (err: unknown) {
      logger.error('App Lock unlock failed:', err);
      error = $t('app_lock.error.failed');
    } finally {
      loading = false;
    }
  }

  function usePassword() {
    isRedirecting = true;
    void goto('/auth/unlock');
  }
</script>

{#snippet logoHeader()}
  <img src="{base}/logo-black.svg" alt="re/notes" class="h-6 w-auto block dark:hidden" />
  <img
    src="{base}/logo-white.svg"
    alt="re/notes"
    class="h-6 w-auto hidden dark:block dark:opacity-80"
  />
{/snippet}

<AuthLayout header={logoHeader}>
  <div class="space-y-6">
    <div class="text-center">
      <div
        class="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10"
      >
        {#if biometryKind === 'faceId' || biometryKind === 'face'}
          <ScanFace class="h-6 w-6 text-primary" />
        {:else if biometryKind === 'touchId' || biometryKind === 'fingerprint'}
          <Fingerprint class="h-6 w-6 text-primary" />
        {:else}
          <Lock class="h-6 w-6 text-primary" />
        {/if}
      </div>
      <h2 class="text-lg font-semibold text-foreground">{$t('app_lock.locked_title')}</h2>
      <p class="mt-1 text-sm text-muted-foreground">
        {#if biometryKnown && biometryKind === 'none'}
          <!-- No biometry (a Mac without Touch ID, a phone with only a PIN):
               the system prompt asks for the device password. -->
          {$t('app_lock.locked_desc_device_credential')}
        {:else}
          {$t('app_lock.locked_desc', { values: { biometry: biometryLabel } })}
        {/if}
      </p>
    </div>

    {#if error}
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    {/if}

    <div class="space-y-3">
      <Button onclick={runUnlock} disabled={loading} class="w-full">
        {loading ? $t('app_lock.unlocking') : $t('app_lock.unlock_cta')}
      </Button>

      {#if canUsePassword}
        <Button variant="ghost" onclick={usePassword} disabled={loading} class="w-full">
          {$t('app_lock.use_password')}
        </Button>
      {/if}
    </div>
  </div>
</AuthLayout>
