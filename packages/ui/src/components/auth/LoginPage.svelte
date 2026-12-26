<!-- LoginPage.svelte -->
<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { t } from 'svelte-i18n';
  import AuthLayout from './AuthLayout.svelte';
  import LoginForm from './LoginForm.svelte';
  import { clearSignInNotice, readSignInNotice, type SignInNotice } from './sign-in-notice';
  let {
    loading = false,
    error = null,
    appName = 'Reborn Apps',
    showRegisterLink = true,
    registerUrl = '/register',
    showLocalModeLink = false,
    themeStorageKey = 'reborn-theme',
    header,
    onlogin,
    onnavigate,
    onlocalmode
  }: {
    loading?: boolean;
    error?: string | null;
    appName?: string;
    showRegisterLink?: boolean;
    registerUrl?: string;
    /** Opt-in "use without an account" entry (local-only / offline mode). */
    showLocalModeLink?: boolean;
    themeStorageKey?: string;
    header?: Snippet;
    onlogin?: (detail: { username: string; password: string; rememberMe: boolean }) => void;
    onnavigate?: (detail: { url: string }) => void;
    /** Fired when the user chooses to use the app without an account. */
    onlocalmode?: () => void;
  } = $props();

  // Left by the page that signed the user out (password changed, account
  // deleted): shown above the form until the user acts on this page. Reading
  // does not remove it, see sign-in-notice.ts.
  let signInNotice = $state<SignInNotice | null>(null);
  onMount(() => {
    signInNotice = readSignInNotice();
  });
  const noticeText = $derived(
    signInNotice === 'password_changed'
      ? $t('auth.login.notice_password_changed')
      : signInNotice === 'account_deleted'
        ? $t('auth.login.notice_account_deleted')
        : null
  );

  function handleLogin(detail: { username: string; password: string; rememberMe: boolean }) {
    clearSignInNotice();
    onlogin?.(detail);
  }

  function navigateToRegister(event: Event) {
    event.preventDefault();
    clearSignInNotice();
    onnavigate?.({ url: registerUrl });
  }

  function useWithoutAccount() {
    clearSignInNotice();
    onlocalmode?.();
  }
</script>

{#snippet footerSnippet()}
  {#if showRegisterLink}
    <p class="text-sm text-muted-foreground">
      {$t('auth.login.no_account')}
      <a
        href={registerUrl}
        class="font-medium text-primary hover:text-primary/90 underline underline-offset-4"
        onclick={navigateToRegister}
      >
        {$t('auth.login.sign_up')}
      </a>
    </p>
  {/if}
  {#if showLocalModeLink}
    <p class="text-sm text-muted-foreground mt-4 border-t border-border pt-4">
      <button
        type="button"
        class="font-medium text-primary underline underline-offset-4 hover:text-primary/90"
        onclick={useWithoutAccount}
      >
        {$t('auth.use_without_account')}
      </button>
    </p>
  {/if}
{/snippet}

<AuthLayout
  title={appName}
  subtitle={$t('auth.login.subtitle')}
  {header}
  footer={footerSnippet}
  {themeStorageKey}
>
  {#snippet children()}
    <LoginForm {loading} {error} notice={noticeText} onsubmit={handleLogin} />
  {/snippet}
</AuthLayout>
