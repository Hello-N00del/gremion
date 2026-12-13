<script lang="ts">
  import { t } from '$lib/i18n'
  import Icon from '$lib/components/ui/Icon.svelte'
  import { PLUGGABLE_MODULES } from '$lib/instance-status'

  // "Modul nicht aktiv" surface for a disabled-module deep link (403, message
  // 'module-disabled:<id>'). Names the module by its display label, never the raw
  // code; admins get a hint where to switch it on. Rendered standalone or inside
  // the app shell (see routes/+error.svelte).
  let { moduleId, isItAdmin = false }: { moduleId: string; isItAdmin?: boolean } = $props()

  // Display names for every module the layout gate can name (PLUGGABLE_MODULES only covers four of them): the
  // catalogue key of each, read in the person's language when the page renders.
  const LABEL_KEYS: Record<string, string> = {
    files: 'nav.item.documents',
    messages: 'nav.messages',
    calendar: 'nav.calendar',
    users: 'nav.users',
    finance: 'nav.finance',
    elections: 'nav.elections',
    votes: 'nav.item.votes',
    newsletter: 'nav.item.newsletter',
    handover: 'common.handover',
    board: 'module.off.boardName',
    content: 'nav.item.content',
    vault: 'nav.item.vault',
    vaultwarden: 'module.off.passwords',
  }
  // Modules the operator switches on for a customer: an admin cannot do it under System status, so the notice
  // neither sends them there nor says they can.
  const OPERATOR_ENABLED = ['handover']
  const operatorEnabled = $derived(OPERATOR_ENABLED.includes(moduleId))
  const mod = $derived(PLUGGABLE_MODULES.find((m) => m.id === moduleId))
  const label = $derived(Object.hasOwn(LABEL_KEYS, moduleId) ? $t(LABEL_KEYS[moduleId]!) : (mod?.label ?? $t('common.module')))
  const note = $derived(mod?.note ?? '')
  // One sentence with the name in it; the name is set in bold, so the sentence is cut where the placeholder sits.
  const NAME_MARK = '\u0001'
  const detailParts = $derived($t('module.off.detail', { label: NAME_MARK }).split(NAME_MARK))
</script>

<div class="mo-page" data-testid="module-off">
  <div class="mo-card">
    <div class="mo-status" aria-hidden="true">403</div>
    <h1 class="display mo-heading">{$t('common.moduleNotActive')}</h1>
    <p class="mo-detail">{detailParts[0]}<strong>{label}</strong>{detailParts[1] ?? ''}</p>
    {#if note}
      <div class="mo-context">{note}</div>
    {/if}
    {#if isItAdmin}
      <div class="mo-context">{operatorEnabled ? $t('handover.common.operatorEnabled') : $t('module.off.adminHint')}</div>
    {/if}
    <div class="mo-actions">
      <a href="/" class="btn btn-primary"><Icon name="home" size={14} /> {$t('auth.login.forbidden.back')}</a>
      {#if isItAdmin && !operatorEnabled}
        <a href="/systemstatus" class="btn"><Icon name="activity" size={14} /> {$t('module.off.manage')}</a>
      {/if}
    </div>
  </div>
</div>

<style>
  .mo-page { display: flex; justify-content: center; padding: 80px 20px; }
  .mo-card { width: 100%; max-width: 460px; text-align: center; }
  .mo-status {
    font-family: var(--font-display);
    font-size: 84px;
    font-weight: 600;
    line-height: 1;
    letter-spacing: -0.04em;
    color: var(--ink-faint);
  }
  .mo-heading { font-size: 22px; font-weight: 600; letter-spacing: -0.02em; margin-top: 4px; }
  .mo-detail { color: var(--ink-muted); font-size: 14px; margin-top: 8px; }
  .mo-context {
    margin: 16px auto 0;
    max-width: 380px;
    padding: 10px 14px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    font-size: 12.5px;
    color: var(--ink-2);
  }
  .mo-actions { display: flex; gap: 10px; justify-content: center; margin-top: 22px; }
</style>
