<script lang="ts">
  import { untrack } from 'svelte'
  import { lang, t } from '$lib/i18n'
  import { currentIntlTag } from '$lib/i18n/format'
  import { Button } from '$lib/components/ui/button'
  import type { GrantLine } from '$lib/server/members-admin/terms'
  import { BUTTON, attempt, type CameBack } from './member-answers'

  // The individual rights of one person: what was given to them beside what their memberships and offices give. A right is taken back, never switched.
  let {
    grants,
    truncated,
    initial,
    cameBack = false,
    onChanged,
    onStepUp,
  }: {
    grants: GrantLine[]
    truncated: boolean
    initial?: { id: string }
    cameBack?: CameBack
    onChanged: (notices: string[]) => void | Promise<void>
    onStepUp: (input: { id: string }, via?: 'confirm') => void
  } = $props()

  const headingId = $props.id()
  let asking = $state<string | null>(untrack(() => initial?.id ?? null))
  let back = $state(untrack(() => cameBack))
  let error = $state('')
  let busy = $state(false)

  const nameOf = (g: GrantLine): string => ($lang === 'en' ? g.labelEn : g.labelDe)
  const whereOf = (g: GrantLine): string => (g.unitId === null ? $t('members.admin.detail.customer_wide') : (g.unitName ?? $t('members.admin.committee.person_unknown')))
  const day = (iso: string): string => new Date(iso).toLocaleDateString(currentIntlTag(), { day: '2-digit', month: '2-digit', year: 'numeric' })

  async function revoke(id: string) {
    if (busy) return
    busy = true
    error = ''
    const out = await attempt(`/api/rights/grants/${encodeURIComponent(id)}/revoke`, 'POST', undefined, $t, back)
    busy = false
    if (out.kind === 'step_up') return out.via ? onStepUp({ id }, out.via) : onStepUp({ id })
    back = false
    if (out.kind === 'error') {
      error = out.text
      return
    }
    asking = null
    await onChanged(out.notices)
  }
</script>

<section aria-labelledby={headingId} class="flex min-w-0 flex-col gap-2" lang={$lang}>
  <h4 id={headingId} class="text-xs font-semibold uppercase tracking-wide text-ink-muted">{$t('members.admin.detail.grants.title')}</h4>
  {#if truncated}
    <p class="text-sm text-ink-muted" role="status">{$t('members.admin.detail.warning.list_truncated')}</p>
  {/if}
  {#if grants.length === 0}
    <p class="text-sm text-ink-muted">{$t('members.admin.detail.grants.none')}</p>
  {/if}
  <ul class="flex flex-col gap-3">
    {#each grants as g (g.id)}
      <li class="flex flex-col gap-1 border-b border-border pb-2">
        <span class="text-sm font-medium break-words">{nameOf(g)}</span>
        <span class="text-sm text-ink-muted">
          {whereOf(g)} · {g.grantedBySystem ? $t('members.admin.detail.granted_by_system') : $t('members.admin.detail.granted_by', { name: g.grantedBy ?? '' })} ·
          {$t('members.admin.detail.since', { date: day(g.validFrom) })}{#if g.validUntil} · {$t('members.admin.detail.until', { date: day(g.validUntil) })}{/if}
        </span>
        {#if g.canRevoke}
          {#if asking === g.id}
            <div class="flex flex-wrap items-center justify-end gap-2">
              <span class="text-sm">{$t('members.admin.detail.revoke_question')}</span>
              <Button variant="outline" class={BUTTON} disabled={busy} onclick={() => (asking = null)}>{$t('members.new.cancel')}</Button>
              <Button variant="destructive" class={BUTTON} disabled={busy} onclick={() => revoke(g.id)}>{$t('members.admin.detail.revoke_yes')}</Button>
            </div>
          {:else}
            <div class="flex justify-end">
              <Button variant="outline" class={BUTTON} aria-label={$t('members.admin.detail.revoke_of', { name: nameOf(g), unit: whereOf(g) })} onclick={() => ((asking = g.id), (error = ''))}>
                {$t('members.admin.detail.revoke')}
              </Button>
            </div>
          {/if}
        {/if}
      </li>
    {/each}
  </ul>
  {#if error}
    <p class="text-sm text-rust" role="alert">{error}</p>
  {/if}
</section>
