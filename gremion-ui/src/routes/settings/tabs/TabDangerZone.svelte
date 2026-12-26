<script lang="ts">
  import { goToSignInAgain, needsSignInAgain } from '$lib/auth/sign-in-again'
  import { t } from '$lib/i18n'
  import { Button } from '$lib/components/ui/button'
  import { Input } from '$lib/components/ui/input'
  import { Label } from '$lib/components/ui/label'
  import { Dialog, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'

  // The word a person types to confirm the reset, in the language of the page. The server compares it
  // literally and accepts the word of the request's language and the German one.
  const CONFIRM_WORD = $t('settings.resetConfirmWord')
  // One sentence with the word in it; the word is set in bold, so the sentence is cut where the placeholder sits.
  const WORD_MARK = '\u0001'
  const confirmParts = $t('settings.typeToConfirm', { word: WORD_MARK }).split(WORD_MARK)

  // ── Config reset ──
  let resetDialogOpen = false
  let resetConfirmText = ''
  let resetting = false
  let resetError = ''
  let resetSuccess = ''
  let heldBack: string[] = []

  // The reset answers with `heldBack`, the modules the council switched off. They stay off
  // and come back only through the module switch. Parsed defensively: anything but an array of
  // non-empty strings is ignored, and each id is capped so a bad payload cannot flood the page.
  const HELD_BACK_MAX_ITEMS = 50
  const HELD_BACK_MAX_ID_LENGTH = 64
  function parseHeldBack(value: unknown): string[] {
    if (!Array.isArray(value)) return []
    return value
      .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
      .map((v) => v.trim().slice(0, HELD_BACK_MAX_ID_LENGTH))
      .slice(0, HELD_BACK_MAX_ITEMS)
  }

  async function confirmReset() {
    if (resetConfirmText !== CONFIRM_WORD) {
      resetError = $t('settings.pleaseType', { word: CONFIRM_WORD })
      return
    }
    resetting = true
    resetError = ''
    try {
      // F1-FIX-10-K / K2#9: the reset is a server action. The server rebuilds
      // org, smtp, modules and backup retention from the real defaults (no module
      // ids here) and audits it; setup state and legal texts stay untouched.
      const res = await fetch('/api/settings/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: resetConfirmText }),
      })
      if (await needsSignInAgain(res)) {
        goToSignInAgain()
        return
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        resetError = body.error ?? $t('settings.errorWhileResetting')
        return
      }
      const payload = await res.json().catch(() => null)
      heldBack = parseHeldBack(payload && typeof payload === 'object' ? (payload as { heldBack?: unknown }).heldBack : undefined)
      resetSuccess = $t('settings.configurationReset')
      resetDialogOpen = false
      resetConfirmText = ''
    } catch {
      resetError = $t('settings.connectionError')
    } finally {
      resetting = false
    }
  }

  // Data wipe: there is deliberately no button here. /api/settings/wipe answers
  // 501 (a wipe must be started from the server CLI), so the former dialog asked
  // for an admin password and then always failed (F1-FIX-10-K, K2#9).
</script>

<div class="space-y-6 py-4">
  <h2 class="text-lg font-semibold text-rust">{$t('settings.section.gefahrenzone')}</h2>
  <p class="text-sm text-ink-muted">
    {$t('settings.actionsAreaMayBe')}
  </p>

  {#if resetSuccess}
    <div class="rounded border border-green-500/40 bg-green-50 px-4 py-3 text-sm text-green-800" role="status">
      <p>{resetSuccess}</p>
      {#if heldBack.length > 0}
        <p class="mt-1" data-testid="reset-heldback-notice">
          {heldBack.length === 1 ? $t('settings.module') : $t('settings.modules')}
          <strong>{heldBack.join(', ')}</strong>
          {heldBack.length === 1
            ? $t('settings.staysSwitchedOffCan')
            : $t('settings.staySwitchedOffCan')}
        </p>
      {/if}
    </div>
  {/if}

  <div class="space-y-4 max-w-lg">
    <!-- Config reset card -->
    <div class="rounded-lg border border-border p-4 space-y-3">
      <div>
        <h3 class="text-sm font-semibold">{$t('settings.resetConfiguration')}</h3>
        <p class="text-sm text-ink-muted mt-1">
          {$t('settings.resetsOrganisationSmtpModule')}
        </p>
      </div>
      <Button variant="outline" onclick={() => { resetDialogOpen = true; resetConfirmText = ''; resetError = '' }}>
        {$t('settings.resetConfiguration')}
      </Button>
    </div>

    <!-- Data wipe card -->
    <div class="rounded-lg border border-rust/50 bg-rust-soft p-4 space-y-3">
      <div>
        <h3 class="text-sm font-semibold text-rust-ink">{$t('settings.deleteAllData')}</h3>
        <p class="text-sm text-ink-muted mt-1">
          {$t('settings.deletesAllDataIrrevocably')}
        </p>
      </div>
    </div>
  </div>

  <!-- Reset confirmation dialog -->
  <Dialog open={resetDialogOpen} onClose={() => resetDialogOpen = false}>
    <DialogHeader>
      <DialogTitle>{$t('settings.resetConfiguration2')}</DialogTitle>
    </DialogHeader>
    <p class="mt-2 text-sm text-ink-muted">
      {confirmParts[0]}<strong>{CONFIRM_WORD}</strong>{confirmParts[1] ?? ''}
    </p>
    <div class="mt-3 space-y-1">
      <Label for="reset-confirm">{$t('settings.confirmation')}</Label>
      <Input
        id="reset-confirm"
        bind:value={resetConfirmText}
        placeholder={CONFIRM_WORD}
        aria-label={$t('settings.confirmationType', { word: CONFIRM_WORD })}
      />
    </div>
    {#if resetError}
      <p class="text-sm text-rust mt-2" role="alert">{resetError}</p>
    {/if}
    <div class="mt-4 flex justify-end gap-2">
      <Button variant="outline" onclick={() => resetDialogOpen = false}>{$t('members.new.cancel')}</Button>
      <Button variant="destructive" disabled={resetting} onclick={confirmReset}>
        {resetting ? $t('settings.resetting') : $t('settings.reset')}
      </Button>
    </div>
  </Dialog>

</div>
