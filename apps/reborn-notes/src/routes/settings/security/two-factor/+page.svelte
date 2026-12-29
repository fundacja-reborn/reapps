<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { authFetch } from '$lib/utils/auth-fetch';
  import { copyText } from '$lib/utils/clipboard';
  import { downloadBlob } from '$lib/utils/download';
  import { API_BASE } from '$lib/utils/api-base';
  import {
    Shield,
    ShieldCheck,
    ShieldOff,
    RefreshCw,
    AlertTriangle,
    Copy,
    Check,
    Eye,
    EyeOff
  } from '@lucide/svelte';
  import {
    SettingsLayout,
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    CardDescription,
    Label,
    Input,
    Button,
    Alert,
    AlertDescription,
    Separator,
    RecoveryCodesCard,
    RecoveryCodesList,
    SecondFactorField
  } from '@reborn/ui';
  import { toast } from '@reborn/ui';
  import {
    createLogger,
    newRecoveryCodesStatus,
    readRecoveryCodesAnswer,
    readRecoveryCodesStatus,
    recoveryCodesFileContent,
    recoveryCodesFileName,
    recoveryCodesLevel,
    secondFactorFieldErrorKey,
    TWO_FACTOR_INVALID,
    TWO_FACTOR_REQUIRED,
    type RecoveryCodesAnswer,
    type RecoveryCodesStatus
  } from '@reborn/utils';
  import QRCode from 'qrcode';
  import { t, locale } from '$lib/stores/i18n.store';
  import { formatDateTime } from '@reborn/i18n';
  import { dateFormat, timeFormat } from '$lib/stores/app-settings.store';
  import { authStore } from '$lib/stores/auth.store';
  import { formatSettingsDateTime } from '$lib/utils/date-format';

  const logger = createLogger('TwoFactorPage');

  type Step = 'loading' | 'status' | 'setup' | 'recovery-codes' | 'enabled';

  let step = $state<Step>('loading');
  let isLoading = $state(false);

  // Each error is shown next to what the user acted on, so it stays in view
  // (on a phone the top of the page is often scrolled away): a field's error
  // under the field, an action's error right above its buttons. Only a failed
  // status load, where nothing was clicked, goes at the top of the page.
  let statusError = $state<string | null>(null);
  let setupError = $state<string | null>(null);

  // Setup state
  let secretBase32 = $state('');
  let qrDataUrl = $state('');

  // Verify state
  let verificationCode = $state('');
  let submitAttempted = $state(false);
  let codeRejected = $state(false);
  let verifyError = $state<string | null>(null);
  let codeInput = $state<HTMLElement | null>(null);

  // Disable state
  let disablePassword = $state('');
  let showDisablePassword = $state(false);
  let disableAttempted = $state(false);
  let passwordRejected = $state(false);
  let disableError = $state<string | null>(null);
  let showDisableConfirm = $state(false);
  let isDisabling = $state(false);
  let disablePasswordInput = $state<HTMLElement | null>(null);
  // Turning 2FA off takes the second factor too (authenticator or recovery code).
  let disableCode = $state('');
  let disableCodeRejected = $state(false);
  let disableCodeInput = $state<HTMLElement | null>(null);

  // Status
  let is2FAEnabled = $state(false);

  // Secret copied
  let secretCopied = $state(false);

  // Recovery codes. They are part of a 2FA setup: the first set comes back
  // with turning 2FA on (shown once, in its own step), and while 2FA is on
  // the page shows how many are left and makes a new set on request.
  let recoveryCodes = $state<string[]>([]);
  let recoveryStatus = $state<RecoveryCodesStatus | null>(null);

  /**
   * The text for a failed request. The server's own `error` is English and
   * not for users, so it is never shown: a rate limit (429) gets its own
   * text, anything else the action's.
   */
  function failureMessage(status: number, actionError: string): string {
    return status === 429 ? $t('security.two_factor.too_many_attempts') : actionError;
  }

  async function fetchStatus() {
    try {
      const response = await authFetch(`${API_BASE}/auth/2fa`);
      const data = await response.json();
      if (data.success) {
        is2FAEnabled = data.data.isEnabled;
        recoveryStatus = readRecoveryCodesStatus(data.data.recoveryCodes);
        step = is2FAEnabled ? 'enabled' : 'status';
      } else {
        statusError = failureMessage(response.status, $t('security.two_factor.fetch_error'));
        step = 'status';
      }
    } catch (err: unknown) {
      logger.error('Failed to fetch 2FA status:', err);
      statusError = $t('security.two_factor.connection_error');
      step = 'status';
    }
  }

  async function startSetup() {
    isLoading = true;
    setupError = null;
    try {
      const response = await authFetch(`${API_BASE}/auth/2fa`, {
        method: 'POST'
      });
      const data = await response.json();
      if (data.success) {
        secretBase32 = data.data.secret;
        qrDataUrl = await QRCode.toDataURL(data.data.otpauthUri, {
          width: 256,
          margin: 2,
          color: { dark: '#000000', light: '#ffffff' }
        });
        step = 'setup';
      } else {
        setupError = failureMessage(response.status, $t('security.two_factor.setup_error'));
      }
    } catch (err: unknown) {
      logger.error('Failed to start 2FA setup:', err);
      setupError = $t('security.two_factor.connection_error');
    } finally {
      isLoading = false;
    }
  }

  async function verifyAndEnable() {
    submitAttempted = true;
    codeRejected = false;
    verifyError = null;
    if (!verificationCode || verificationCode.length !== 6) {
      codeInput?.focus();
      return;
    }
    isLoading = true;
    try {
      const response = await authFetch(`${API_BASE}/auth/2fa`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: verificationCode,
          secretEncrypted: '',
          // The first recovery codes come back with this answer.
          withRecoveryCodes: true
        })
      });
      const data = await response.json();
      if (data.success) {
        toast.success($t('security.two_factor.enabled_toast'));
        is2FAEnabled = true;
        verificationCode = '';
        submitAttempted = false;
        secretBase32 = '';
        qrDataUrl = '';

        // 2FA is on and its recovery codes exist from the same step. They are
        // shown once, here. The status comes from this answer, not from another
        // request: one that failed would take the page away from the codes.
        // Without codes in the answer the page goes on to the status, which
        // says that the account has none and offers to make a set.
        const codes = readRecoveryCodesAnswer(response.status, {
          success: true,
          data: { codes: data.data?.recoveryCodes }
        });
        if (codes.ok) {
          recoveryCodes = codes.codes;
          recoveryStatus = newRecoveryCodesStatus(codes.codes.length);
          step = 'recovery-codes';
        } else {
          logger.warn('2FA is on, but the answer carried no recovery codes');
          recoveryStatus = newRecoveryCodesStatus(0);
          step = 'enabled';
        }
      } else if (data.error === 'Invalid verification code') {
        codeRejected = true;
      } else {
        verifyError = failureMessage(response.status, $t('security.two_factor.verify_error'));
      }
    } catch (err: unknown) {
      logger.error('Failed to verify 2FA:', err);
      verifyError = $t('security.two_factor.connection_error');
    } finally {
      isLoading = false;
    }
    // The field is disabled while the request runs; focus it once it is back.
    if (codeRejected) {
      await tick();
      codeInput?.focus();
    }
  }

  function resetDisableForm() {
    showDisableConfirm = false;
    disablePassword = '';
    showDisablePassword = false;
    disableAttempted = false;
    passwordRejected = false;
    disableCode = '';
    disableCodeRejected = false;
    disableError = null;
  }

  async function disable2FA() {
    disableAttempted = true;
    passwordRejected = false;
    disableCodeRejected = false;
    disableError = null;
    if (!disablePassword) {
      disablePasswordInput?.focus();
      return;
    }
    // A text that cannot be a code is not sent: it would only use up an attempt.
    if (secondFactorFieldErrorKey(disableCode, { attempted: true, rejected: false })) {
      disableCodeInput?.focus();
      return;
    }
    isDisabling = true;
    try {
      const response = await authFetch(`${API_BASE}/auth/2fa`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: disablePassword, code: disableCode.trim() })
      });
      const data = await response.json();
      if (data.success) {
        toast.success($t('security.two_factor.disabled_toast'));
        is2FAEnabled = false;
        step = 'status';
        resetDisableForm();
      } else if (data.error === 'Invalid password') {
        passwordRejected = true;
      } else if (data.code === TWO_FACTOR_INVALID || data.code === TWO_FACTOR_REQUIRED) {
        disableCodeRejected = true;
      } else {
        disableError = failureMessage(response.status, $t('security.two_factor.disable_error'));
      }
    } catch (err: unknown) {
      logger.error('Failed to disable 2FA:', err);
      disableError = $t('security.two_factor.connection_error');
    } finally {
      isDisabling = false;
    }
    if (passwordRejected) {
      await tick();
      disablePasswordInput?.focus();
    } else if (disableCodeRejected) {
      await tick();
      disableCodeInput?.focus();
    }
  }

  /**
   * Save a set of codes as a text file. One set serves the account in both
   * apps, so the file names the account and reads the same from either.
   */
  function saveCodes(codes: string[]) {
    if (!codes.length) return;
    const username = $authStore.username ?? '';
    const content = recoveryCodesFileContent(
      {
        header: $t('auth.recovery_codes.file_header'),
        account: $t('auth.recovery_codes.file_account', { values: { username } }),
        generated: $t('auth.recovery_codes.file_generated', {
          // date-format-ignore: text written into a file the user keeps, read outside the app
          values: { date: formatDateTime(new Date(), $locale, $timeFormat) }
        }),
        note: $t('auth.recovery_codes.file_note')
      },
      codes
    );

    // Through the app's helper: the native shells save by share sheet or
    // "Save as...", where an anchor click on a blob URL does nothing.
    void downloadBlob(new Blob([content], { type: 'text/plain' }), recoveryCodesFileName(username));
  }

  /** Copy for the shared components: resolves false when nothing was copied. */
  async function copyToClipboard(text: string): Promise<boolean> {
    return copyText(text);
  }

  /** Ask the server for a new set, with the second factor the user typed. */
  async function generateRecoveryCodes(code: string): Promise<RecoveryCodesAnswer> {
    const response = await authFetch(`${API_BASE}/auth/recovery-codes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });
    return readRecoveryCodesAnswer(response.status, await response.json().catch(() => null));
  }

  function recoveryCodeFieldError(
    code: string,
    state: { attempted: boolean; rejected: boolean }
  ): string | null {
    const key = secondFactorFieldErrorKey(code, state);
    return key ? $t(key) : null;
  }

  function formatStoredTime(iso: string): string {
    return formatSettingsDateTime(iso, $dateFormat, $timeFormat, $locale);
  }

  async function copySecret() {
    if (!(await copyText(secretBase32))) return;
    secretCopied = true;
    setTimeout(() => (secretCopied = false), 2000);
  }

  const codeError = $derived.by(() => {
    if (!submitAttempted) return null;
    if (!verificationCode) return $t('security.two_factor.code_required');
    if (verificationCode.length !== 6) return $t('security.two_factor.code_6_digits');
    if (codeRejected) return $t('security.two_factor.invalid_code');
    return null;
  });

  const disablePasswordError = $derived.by(() => {
    if (!disableAttempted) return null;
    if (!disablePassword) return $t('auth.validation.required');
    if (passwordRejected) return $t('security.two_factor.invalid_password');
    return null;
  });

  const disableCodeError = $derived.by(() => {
    const key = secondFactorFieldErrorKey(disableCode, {
      attempted: disableAttempted,
      rejected: disableCodeRejected
    });
    return key ? $t(key) : null;
  });

  onMount(() => {
    fetchStatus();
  });
</script>

<svelte:head>
  <title>{$t('security.two_factor.page_title')} - re/notes</title>
</svelte:head>

<SettingsLayout title={$t('security.two_factor.title')} backHref="/settings">
  <div class="space-y-6">
    {#if statusError}
      <Alert variant="destructive">
        <AlertDescription>{statusError}</AlertDescription>
      </Alert>
    {/if}

    {#if step === 'loading'}
      <Card>
        <CardContent class="pt-6">
          <div class="flex items-center justify-center py-8">
            <RefreshCw class="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        </CardContent>
      </Card>
    {:else if step === 'status'}
      <!-- 2FA not enabled -->
      <Alert>
        <Shield class="h-4 w-4" />
        <AlertDescription>
          {$t('security.two_factor.info')}
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle class="text-base flex items-center gap-2">
            <ShieldOff class="h-4 w-4 text-muted-foreground" />
            {$t('security.two_factor.disabled_title')}
          </CardTitle>
          <CardDescription>
            {$t('security.two_factor.disabled_desc')}
          </CardDescription>
        </CardHeader>
        <CardContent class="space-y-4">
          <p class="text-sm text-muted-foreground">{$t('auth.recovery_codes.setup_hint')}</p>
          {#if setupError}
            <Alert variant="destructive">
              <AlertDescription>{setupError}</AlertDescription>
            </Alert>
          {/if}
          <Button onclick={startSetup} disabled={isLoading} class="w-full sm:w-auto">
            {#if isLoading}
              <RefreshCw class="h-4 w-4 me-2 animate-spin" />
              {$t('security.two_factor.loading')}
            {:else}
              <Shield class="h-4 w-4 me-2" />
              {$t('security.two_factor.enable_2fa')}
            {/if}
          </Button>
        </CardContent>
      </Card>
    {:else if step === 'setup'}
      <!-- Setup: QR code + verify -->
      <Alert>
        <AlertTriangle class="h-4 w-4" />
        <AlertDescription>
          <strong>{$t('security.two_factor.dont_refresh')}</strong>
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle class="text-base">
            {$t('security.two_factor.setup_title')}
          </CardTitle>
        </CardHeader>
        <CardContent class="space-y-6">
          <!-- Step 1 -->
          <div class="space-y-2">
            <p class="text-sm font-medium">{$t('security.two_factor.step1')}</p>
          </div>

          <!-- Step 2: QR Code -->
          <div class="space-y-3">
            <p class="text-sm font-medium">{$t('security.two_factor.step2')}</p>
            <div class="flex justify-center">
              {#if qrDataUrl}
                <div class="rounded-lg border bg-white p-3">
                  <img
                    src={qrDataUrl}
                    alt={$t('security.two_factor.qr_alt')}
                    class="h-48 w-48 sm:h-56 sm:w-56"
                  />
                </div>
              {/if}
            </div>

            <!-- Manual secret -->
            <div class="space-y-2">
              <p class="text-xs text-muted-foreground text-center">
                {$t('security.two_factor.manual_entry')}
              </p>
              <div class="flex items-center justify-center gap-2">
                <code
                  class="bg-muted px-3 py-1.5 rounded text-sm font-mono tracking-wider select-all"
                >
                  {secretBase32}
                </code>
                <button
                  type="button"
                  onclick={copySecret}
                  class="text-muted-foreground hover:text-foreground transition-colors p-1"
                  aria-label={$t('security.two_factor.copy_secret')}
                >
                  {#if secretCopied}
                    <Check class="h-4 w-4 text-green-500" />
                  {:else}
                    <Copy class="h-4 w-4" />
                  {/if}
                </button>
              </div>
            </div>
          </div>

          <Separator />

          <!-- Step 3: Verification -->
          <div class="space-y-3">
            <p class="text-sm font-medium">{$t('security.two_factor.step3')}</p>
            <form
              onsubmit={(e) => {
                e.preventDefault();
                verifyAndEnable();
              }}
              class="space-y-4"
            >
              <div class="space-y-2">
                <Label for="verification-code">{$t('security.two_factor.verification_code')}</Label>
                <Input
                  id="verification-code"
                  type="text"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  oninput={(e) => {
                    const next = e.currentTarget.value.replace(/\D/g, '').slice(0, 6);
                    if (e.currentTarget.value !== next) e.currentTarget.value = next;
                    verificationCode = next;
                    codeRejected = false;
                  }}
                  pattern="[0-9]*"
                  placeholder="000000"
                  bind:value={verificationCode}
                  bind:ref={codeInput}
                  disabled={isLoading}
                  aria-invalid={codeError ? 'true' : undefined}
                  aria-describedby={codeError ? 'verification-code-error' : undefined}
                  class={codeError
                    ? 'border-destructive font-mono text-center text-lg tracking-widest'
                    : 'font-mono text-center text-lg tracking-widest'}
                />
                {#if codeError}
                  <p id="verification-code-error" class="text-sm text-destructive">{codeError}</p>
                {/if}
              </div>

              {#if verifyError}
                <Alert variant="destructive">
                  <AlertDescription>{verifyError}</AlertDescription>
                </Alert>
              {/if}

              <div class="flex gap-2 flex-wrap">
                <Button type="submit" disabled={isLoading}>
                  {#if isLoading}
                    <RefreshCw class="h-4 w-4 me-2 animate-spin" />
                    {$t('security.two_factor.verifying')}
                  {:else}
                    {$t('security.two_factor.verify_enable')}
                  {/if}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onclick={() => {
                    step = 'status';
                    verifyError = null;
                    codeRejected = false;
                    verificationCode = '';
                    submitAttempted = false;
                  }}
                  disabled={isLoading}
                >
                  {$t('security.two_factor.cancel')}
                </Button>
              </div>
            </form>
          </div>
        </CardContent>
      </Card>
    {:else if step === 'recovery-codes'}
      <!-- The first recovery codes, shown once right after 2FA was turned on -->
      <Card class="border-primary/50">
        <CardHeader>
          <CardTitle class="text-base flex items-center gap-2">
            <ShieldCheck class="h-4 w-4 text-green-600 dark:text-green-400" />
            {$t('auth.recovery_codes.new_title')}
          </CardTitle>
          <CardDescription>
            {$t('auth.recovery_codes.new_description')}
          </CardDescription>
        </CardHeader>
        <CardContent class="space-y-4">
          <p class="text-sm text-muted-foreground">{$t('auth.recovery_codes.description')}</p>

          <RecoveryCodesList codes={recoveryCodes} onSave={saveCodes} copy={copyToClipboard} />

          <Button
            onclick={() => {
              recoveryCodes = [];
              step = 'enabled';
            }}
            class="w-full"
          >
            {$t('auth.recovery_codes.saved_continue')}
          </Button>
        </CardContent>
      </Card>
    {:else if step === 'enabled'}
      <!-- 2FA is enabled: its state, then the recovery codes that belong to it,
           and turning it off last, away from the everyday actions -->
      <Card>
        <!-- pb-6: the header is the whole card here (its default leaves room for content) -->
        <CardHeader class="pb-6">
          <CardTitle class="text-base flex items-center gap-2">
            <ShieldCheck class="h-4 w-4 text-green-600 dark:text-green-400" />
            {$t('security.two_factor.enabled_title')}
          </CardTitle>
          <CardDescription>
            {$t('security.two_factor.enabled_desc')}
          </CardDescription>
        </CardHeader>
      </Card>

      {#if recoveryStatus}
        <RecoveryCodesCard
          status={recoveryStatus}
          level={recoveryCodesLevel(recoveryStatus)}
          formatDate={formatStoredTime}
          generate={generateRecoveryCodes}
          codeErrorFor={recoveryCodeFieldError}
          onSave={saveCodes}
          copy={copyToClipboard}
          onGenerated={(codes) => (recoveryStatus = newRecoveryCodesStatus(codes.length))}
        />
      {/if}

      <Card>
        <CardContent class="space-y-4 pt-6">
          {#if !showDisableConfirm}
            <Button
              variant="destructive"
              onclick={() => (showDisableConfirm = true)}
              class="w-full sm:w-auto"
            >
              <ShieldOff class="h-4 w-4 me-2" />
              {$t('security.two_factor.disable_2fa')}
            </Button>
          {:else}
            <Alert variant="destructive">
              <AlertTriangle class="h-4 w-4" />
              <AlertDescription>
                {$t('security.two_factor.disable_warning')}
              </AlertDescription>
            </Alert>

            <form
              onsubmit={(e) => {
                e.preventDefault();
                disable2FA();
              }}
              class="space-y-4"
            >
              <div class="space-y-2">
                <Label for="disable-password">{$t('security.two_factor.password')}</Label>
                <div class="relative">
                  <Input
                    id="disable-password"
                    type={showDisablePassword ? 'text' : 'password'}
                    autocomplete="current-password"
                    bind:value={disablePassword}
                    bind:ref={disablePasswordInput}
                    oninput={() => (passwordRejected = false)}
                    disabled={isDisabling}
                    aria-invalid={disablePasswordError ? 'true' : undefined}
                    aria-describedby={disablePasswordError ? 'disable-password-error' : undefined}
                    class="pe-10 {disablePasswordError ? 'border-destructive' : ''}"
                  />
                  <button
                    type="button"
                    class="absolute inset-y-0 inset-e-0 flex items-center pe-3 text-muted-foreground hover:text-foreground"
                    onclick={() => (showDisablePassword = !showDisablePassword)}
                    aria-label={showDisablePassword
                      ? $t('auth.unlock.hide_password')
                      : $t('auth.unlock.show_password')}
                    aria-pressed={showDisablePassword}
                  >
                    {#if showDisablePassword}<EyeOff class="h-4 w-4" />{:else}<Eye
                        class="h-4 w-4"
                      />{/if}
                  </button>
                </div>
                {#if disablePasswordError}
                  <p id="disable-password-error" class="text-sm text-destructive">
                    {disablePasswordError}
                  </p>
                {/if}
              </div>

              <SecondFactorField
                id="disable-code"
                bind:value={disableCode}
                bind:ref={disableCodeInput}
                error={disableCodeError}
                disabled={isDisabling}
                oninput={() => (disableCodeRejected = false)}
              />

              {#if disableError}
                <Alert variant="destructive">
                  <AlertDescription>{disableError}</AlertDescription>
                </Alert>
              {/if}

              <div class="flex gap-2 flex-wrap">
                <Button type="submit" variant="destructive" disabled={isDisabling}>
                  {#if isDisabling}
                    <RefreshCw class="h-4 w-4 me-2 animate-spin" />
                    {$t('security.two_factor.disabling')}
                  {:else}
                    {$t('security.two_factor.confirm_disable')}
                  {/if}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onclick={resetDisableForm}
                  disabled={isDisabling}
                >
                  {$t('security.two_factor.cancel')}
                </Button>
              </div>
            </form>
          {/if}
        </CardContent>
      </Card>
    {/if}
  </div>
</SettingsLayout>
