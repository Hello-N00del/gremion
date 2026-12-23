<script lang="ts" module>
  /** What waits out the trip to the second factor: the appointment or the role to take back. */
  export interface AdminInput {
    appoint?: { level: 'customer' } | { level: 'unit'; unitId: string }
    revoke?: string
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import { lang, t } from '$lib/i18n'
  import { Button } from '$lib/components/ui/button'
  import type { GrantLine } from '$lib/server/members-admin/terms'
  import { BUTTON, FIELD, attempt } from './member-answers'

  // The admin roles of one person. There is no period to choose: an admin role runs until it is taken back.
  let {
    handle,
    admins,
    appoint,
    initial,
    cameBack = false,
    onChanged,
    onStepUp,
  }: {
    handle: string
    admins: GrantLine[]
    appoint: { council: boolean; units: { id: string; name: string }[] }
    initial?: AdminInput
    cameBack?: boolean
    onChanged: (notices: string[]) => void | Promise<void>
    onStepUp: (input: AdminInput) => void
  } = $props()

  const headingId = $props.id()
  let asking = $state<AdminInput | null>(untrack(() => initial ?? null))
  let unitId = $state(untrack(() => (initial?.appoint?.level === 'unit' ? initial.appoint.unitId : '')))
  let back = $state(untrack(() => cameBack))
  let error = $state('')
  let busy = $state(false)

  const nameOf = (g: GrantLine): string => ($lang === 'en' ? g.labelEn : g.labelDe)
  const whereOf = (g: GrantLine): string => (g.unitId === null ? $t('members.admin.detail.customer_wide') : (g.unitName ?? $t('members.admin.committee.person_unknown')))

  // the role the question is about: a kept question for a role that is no longer listed is not asked
  const revoking = $derived(asking?.revoke === undefined ? undefined : admins.find((g) => g.id === asking?.revoke))

  function ask(input: AdminInput) {
    asking = input
    error = ''
  }

  async function confirm() {
    const input = asking
    if (!input || busy) return
    busy = true
    error = ''
    const out = input.appoint
      ? await attempt('/api/rights/admins', 'POST', input.appoint.level === 'customer' ? { handle, level: 'customer', role: 'council_admin' } : { handle, ...input.appoint }, $t, back)
      : await attempt('/api/rights/admins', 'DELETE', { grantId: input.revoke }, $t, back)
    busy = false
    if (out.kind === 'step_up') return onStepUp(input)
    back = false
    if (out.kind === 'error') {
      error = out.text
      return
    }
    asking = null
    unitId = ''
    await onChanged(out.notices)
  }
</script>

<section aria-labelledby={headingId} class="flex min-w-0 flex-col gap-2" lang={$lang}>
  <h4 id={headingId} class="text-xs font-semibold uppercase tracking-wide text-ink-muted">{$t('members.admin.detail.admins.title')}</h4>
  {#if admins.length === 0}
    <p class="text-sm text-ink-muted">{$t('members.admin.detail.admins.none')}</p>
  {/if}
  <ul class="flex flex-col gap-2">
    {#each admins as g (g.id)}
      <li class="flex flex-wrap items-center justify-between gap-2">
        <span class="min-w-0 text-sm break-words">{nameOf(g)} · {whereOf(g)}</span>
        {#if g.canRevoke}
          <Button variant="outline" class={BUTTON} disabled={busy} aria-label={$t('members.admin.detail.revoke_of', { name: nameOf(g), unit: whereOf(g) })} onclick={() => ask({ revoke: g.id })}>
            {$t('members.admin.detail.revoke')}
          </Button>
        {/if}
      </li>
    {/each}
  </ul>

  {#if appoint.council}
    <Button variant="outline" class={BUTTON} onclick={() => ask({ appoint: { level: 'customer' } })}>{$t('members.admin.detail.admins.appoint_council')}</Button>
  {/if}
  {#if appoint.units.length > 0}
    <label class="flex flex-col gap-1 text-sm font-medium" for={`${headingId}-unit`}>
      {$t('members.admin.detail.admins.unit')}
      <select id={`${headingId}-unit`} class={FIELD} bind:value={unitId}>
        <option value="">{$t('members.pleaseSelect')}</option>
        {#each appoint.units as u (u.id)}
          <option value={u.id}>{u.name}</option>
        {/each}
      </select>
    </label>
    <Button variant="outline" class={BUTTON} disabled={unitId === ''} onclick={() => ask({ appoint: { level: 'unit', unitId } })}>{$t('members.admin.detail.admins.appoint_unit')}</Button>
  {/if}

  {#if asking && (asking.appoint || revoking)}
    <div class="flex flex-wrap items-center justify-end gap-2 rounded-md border border-border p-2">
      <span class="min-w-0 text-sm break-words">
        {revoking ? $t('members.admin.detail.admins.revoke_question', { name: nameOf(revoking), unit: whereOf(revoking) }) : $t('members.admin.detail.admins.appoint_question')}
      </span>
      <Button variant="outline" class={BUTTON} disabled={busy} onclick={() => (asking = null)}>{$t('members.new.cancel')}</Button>
      <Button variant={asking.appoint ? 'default' : 'destructive'} class={BUTTON} disabled={busy} onclick={confirm}>
        {asking.appoint ? $t('members.admin.detail.admins.appoint_yes') : $t('members.admin.detail.revoke_yes')}
      </Button>
    </div>
  {/if}
  {#if error}
    <p class="text-sm text-rust" role="alert">{error}</p>
  {/if}
</section>
