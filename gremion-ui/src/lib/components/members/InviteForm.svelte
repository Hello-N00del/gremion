<script lang="ts">
  // Invite a person: name and address, and optionally a committee with a standing, an office, roles and the committee admin.
  // The offices and roles of the chosen committee are read from the rights API; a list the person may not read is not shown.
  // What was typed stays on the page after every refusal and survives the round trip to the second sign-in.
  import { onMount, tick } from 'svelte'
  import { invalidateAll } from '$app/navigation'
  import Select from '$lib/components/primitives/Select.svelte'
  import { Button } from '$lib/components/ui/button'
  import { lang, t } from '$lib/i18n'
  import { StepUpGate } from '../../../routes/members/roles/step-up-gate.svelte'
  import type { Warning } from '../../../routes/members/roles/rights-client'
  import BasisFields from './BasisFields.svelte'
  import InviteOutcome from './InviteOutcome.svelte'
  import { basisBody, basisProblem, emptyBasis, type BasisInput } from './basis'
  import { postInvite, type Chosen, type InviteData } from './invite-client'

  interface Named {
    key: string
    labelDe: string
    labelEn: string
  }
  interface Office {
    id: string
    title: string
    state: string
    holders: number
  }
  interface Props {
    /** the committees the person may invite into; `canGrant: false`: none of its roles can be given by this person */
    units: { id: string; name: string; canGrant?: boolean }[]
    customerWide: boolean
    /** the roles of the whole organisation; empty for a committee admin */
    customerRoles: Named[]
    /** the read of those roles failed: the empty list does not mean there are none */
    customerRolesFailed?: boolean
    /** how long the link of one mail is good */
    lifespanSeconds: number
  }

  let { units, customerWide, customerRoles, customerRolesFailed = false, lifespanSeconds }: Props = $props()

  const NONE = 'none'
  /** the committee admin, chosen by its own box */
  const ADMIN_ROLE = 'body_admin'

  type Standing = '' | 'elected' | 'voting' | 'non_voting'
  interface Draft {
    firstName: string
    lastName: string
    email: string
    language: 'de' | 'en'
    unit: string
    standing: Standing
    basis: BasisInput
    office: string
    roleKeys: string[]
    admin: boolean
  }

  let firstName = $state('')
  let lastName = $state('')
  let email = $state('')
  let language = $state<'de' | 'en'>($lang === 'en' ? 'en' : 'de')
  let unit = $state('')
  let standing = $state<Standing>('')
  let basis = $state<BasisInput>(emptyBasis())
  let office = $state(NONE)
  let roleKeys = $state<string[]>([])
  let admin = $state(false)

  let offices = $state<Office[] | null>(null)
  let unitRoles = $state<(Named & { scope: string; grantable: boolean })[] | null>(null)
  let choicesFailed = $state(false)
  let asked = 0

  let busy = $state(false)
  let returned = $state(false)
  let alert = $state('')
  let alertToPending = $state(false)
  let outcome = $state<{ data: InviteData; chosen: Chosen; warnings: Warning[]; expiresAt: number; names: Record<string, string> } | null>(null)
  let outcomeBox = $state<ReturnType<typeof InviteOutcome> | null>(null)

  const gate = new StepUpGate<Draft>(() => 'invite.send', () => '/members/invite')

  const nameOf = (r: Named) => ($lang === 'en' ? r.labelEn : r.labelDe)
  const unitChosen = $derived(unit !== '' && unit !== NONE)
  const mayGiveRoles = $derived(units.find((u) => u.id === unit)?.canGrant !== false)
  const offered = $derived(mayGiveRoles ? (unitRoles ?? []).filter((r) => r.grantable && r.scope === 'unit' && r.key !== ADMIN_ROLE) : [])
  const roleChoices = $derived([...(unitChosen ? offered : []), ...customerRoles])
  const unitOptions = $derived([
    ...units.map((u) => ({ value: u.id, label: u.name })),
    ...(customerWide ? [{ value: NONE, label: $t('members.admin.invite.unit.none') }] : []),
  ])
  const officeOptions = $derived([
    { value: NONE, label: $t('members.admin.invite.office.none') },
    ...(offices ?? [])
      .filter((o) => o.state === 'active')
      .map((o) => ({ value: o.id, label: o.holders > 0 ? $t('members.admin.invite.office.held', { title: o.title }) : o.title })),
  ])
  const standingOptions = $derived((['elected', 'voting', 'non_voting'] as const).map((v) => ({ value: v, label: $t(`members.admin.invite.standing.${v}`) })))
  const languageOptions = $derived((['de', 'en'] as const).map((v) => ({ value: v, label: $t(`members.admin.invite.language.${v}`) })))

  async function readList<T>(url: string): Promise<T[] | null | 'failed'> {
    try {
      const res = await fetch(url)
      // not allowed to read this list: it is not offered, and the invitation works without it
      if (res.status === 403) return null
      const body = (await res.json()) as { success?: boolean; data?: T[] }
      return res.ok && body.success === true && Array.isArray(body.data) ? body.data : 'failed'
    } catch {
      return 'failed'
    }
  }

  async function loadChoices() {
    const mine = ++asked
    offices = null
    unitRoles = null
    choicesFailed = false
    if (!unitChosen) return
    const query = `?unitId=${encodeURIComponent(unit)}`
    const [o, r] = await Promise.all([readList<Office>(`/api/rights/offices${query}`), readList<Named & { scope: string; grantable: boolean }>(`/api/rights/roles${query}`)])
    // the committee was changed while these were on their way
    if (mine !== asked) return
    choicesFailed = o === 'failed' || r === 'failed'
    offices = o === 'failed' ? null : o
    unitRoles = r === 'failed' ? null : r
  }

  /** Another committee: what belongs to the old one goes, the person and the organisation's roles stay. */
  function changeUnit() {
    office = NONE
    admin = false
    roleKeys = roleKeys.filter((k) => customerRoles.some((r) => r.key === k))
    if (!unitChosen) {
      standing = ''
      basis = emptyBasis()
    }
    void loadChoices()
  }

  onMount(() => {
    const kept = gate.restore()
    if (kept) {
      ;({ firstName, lastName, email, language, unit, standing, office, roleKeys, admin } = kept.value)
      basis = kept.value.basis ?? emptyBasis()
      returned = kept.afterStepUp
    } else if (!customerWide && units.length === 1) {
      unit = units[0]!.id
    }
    void loadChoices()
  })

  const draft = (): Draft => ({ firstName, lastName, email, language, unit, standing, basis: { ...basis }, office, roleKeys: [...roleKeys], admin })

  /** The body of POST /api/members/invite: what was not chosen is left out. */
  function payload() {
    return {
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.trim(),
      language,
      ...(unitChosen ? { unitId: unit, standing } : {}),
      ...(unitChosen && standing === 'elected' ? { basis: basisBody(basis) } : {}),
      ...(unitChosen && office !== NONE ? { seatId: office } : {}),
      ...(roleKeys.length > 0 ? { roleKeys: [...roleKeys] } : {}),
      ...(unitChosen && mayGiveRoles && admin ? { admin: true } : {}),
    }
  }

  function missing(): string[] {
    return [
      firstName.trim() === '' ? $t('members.admin.invite.firstName') : null,
      lastName.trim() === '' ? $t('members.admin.invite.lastName') : null,
      email.trim() === '' ? $t('members.admin.invite.email') : null,
      unit === '' ? $t('members.admin.invite.unit') : null,
      unitChosen && standing === '' ? $t('members.admin.invite.standing') : null,
      unitChosen && standing === 'elected' && basis.kind === '' ? $t('members.admin.detail.basis.kind') : null,
    ].filter((x): x is string => x !== null)
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (busy) return
    alert = ''
    alertToPending = false
    returned = false
    const open = missing()
    if (open.length > 0) {
      alert = $t('members.admin.invite.missing', { fields: open.join(', ') })
      return
    }
    const problem = unitChosen && standing === 'elected' ? basisProblem(basis, { kind: true }) : null
    if (problem !== null) {
      // the fields say under themselves what is wrong; the form says why it did not send
      alert = problem === 'ref' ? $t('members.admin.detail.basis.bad_ref') : $t('members.admin.invite.basisNoteAddress')
      return
    }
    outcome = null
    busy = true
    const body = payload()
    const reply = await postInvite<InviteData>('/api/members/invite', body)
    busy = false
    if (reply.kind === 'step_up') {
      gate.required(draft())
      return
    }
    if (reply.kind === 'unknown') {
      alert = $t('members.admin.invite.unknown')
      alertToPending = true
      return
    }
    if (reply.kind === 'refused') {
      alert = reply.message ?? $t('members.admin.invite.failed')
      alertToPending = reply.code === 'resend_available'
      return
    }
    gate.passed()
    // the names as they were on the form: the lists are read again for the next person
    const names = Object.fromEntries([...roleChoices.map((r) => [r.key, nameOf(r)]), [ADMIN_ROLE, $t('members.admin.invite.admin')]])
    const chosen = { unit: unitChosen, roles: roleKeys.length + (unitChosen && admin ? 1 : 0) }
    outcome = { data: reply.data, chosen, warnings: reply.warnings, expiresAt: Date.now() + lifespanSeconds * 1000, names }
    if (reply.data.result !== 'partial') {
      // done: the committee and the language stay for the next person, everything about this one goes
      firstName = ''
      lastName = ''
      email = ''
      standing = ''
      basis = emptyBasis()
      office = NONE
      roleKeys = []
      admin = false
      void loadChoices()
    }
    await tick()
    outcomeBox?.focus()
  }

  const field = 'set-input min-h-[var(--touch-target-min)] !text-base'
</script>

<div class="min-w-0 max-w-xl" lang={$lang}>
  {#if outcome}
    <InviteOutcome bind:this={outcomeBox} data={outcome.data} chosen={outcome.chosen} warnings={outcome.warnings} expiresAt={outcome.expiresAt} roleName={(key) => outcome?.names[key] ?? $t('members.admin.invite.skippedRole')} />
  {/if}

  {#if units.length === 0 && !customerWide}
    <p class="empty-state">{$t('members.admin.invite.noUnits')}</p>
  {:else}
    {#if returned}
      <p class="mb-3 text-sm text-ink-muted" role="status">{$t('members.admin.invite.stepUpReturned')}</p>
    {/if}
    <!-- method="post": nothing typed here can ever end up in the address, also before the page is interactive -->
    <form method="post" novalidate onsubmit={submit} class="min-w-0">
      <label class="set-field">
        <span>{$t('members.admin.invite.firstName')}</span>
        <input class={field} maxlength="255" required autocomplete="off" bind:value={firstName} />
      </label>
      <label class="set-field">
        <span>{$t('members.admin.invite.lastName')}</span>
        <input class={field} maxlength="255" required autocomplete="off" bind:value={lastName} />
      </label>
      <label class="set-field">
        <span>{$t('members.admin.invite.email')}</span>
        <input class={field} type="email" maxlength="320" required autocomplete="off" bind:value={email} />
      </label>
      <div class="mb-3">
        <Select label={$t('members.admin.invite.language')} placeholder={$t('members.admin.invite.language')} options={languageOptions} bind:value={() => language, (v) => (language = v === 'en' ? 'en' : 'de')} />
      </div>
      <div class="mb-3">
        <Select
          label={$t('members.admin.invite.unit')}
          placeholder={$t('members.admin.invite.unit.placeholder')}
          options={unitOptions}
          required={!customerWide}
          bind:value={unit}
          onValueChange={(v) => {
            unit = v
            changeUnit()
          }}
        />
      </div>

      {#if unitChosen}
        <div class="mb-3">
          <Select
            label={$t('members.admin.invite.standing')}
            placeholder={$t('members.admin.invite.standing.placeholder')}
            options={standingOptions}
            required
            bind:value={() => standing, (v) => (standing = v as Standing)}
          />
        </div>
        {#if standing === 'elected'}
          <div class="mb-3">
            <BasisFields id="invite-basis" bind:value={basis} rules={{ kind: true }} />
          </div>
        {/if}
        {#if choicesFailed}
          <div class="mb-3 flex flex-wrap items-center gap-2">
            <p class="text-sm text-rust">{$t('members.admin.invite.choicesFailed')}</p>
            <Button type="button" variant="outline" size="sm" onclick={loadChoices}>{$t('members.admin.invite.choicesRetry')}</Button>
          </div>
        {/if}
        {#if offices !== null}
          <div class="mb-3">
            <Select label={$t('members.admin.invite.office')} placeholder={$t('members.admin.invite.office.none')} options={officeOptions} bind:value={office} />
          </div>
        {/if}
      {/if}

      {#if customerRolesFailed}
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <p class="text-sm text-rust">{$t('members.admin.invite.customerRolesFailed')}</p>
          <Button type="button" variant="outline" class="min-h-[var(--touch-target-min)]" onclick={() => invalidateAll()}>{$t('members.admin.invite.choicesRetry')}</Button>
        </div>
      {/if}

      {#if roleChoices.length > 0}
        <fieldset class="mb-3 min-w-0">
          <legend class="mb-1 text-xs font-medium text-ink-muted">{$t('members.admin.invite.roles')}</legend>
          {#each roleChoices as r (r.key)}
            <label class="flex min-h-[var(--touch-target-min)] cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" class="size-5 shrink-0" value={r.key} bind:group={roleKeys} aria-label={nameOf(r)} />
              <span class="min-w-0 break-words">{nameOf(r)}</span>
            </label>
          {/each}
        </fieldset>
      {/if}

      {#if unitChosen && mayGiveRoles}
        <label class="flex min-h-[var(--touch-target-min)] cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" class="size-5 shrink-0" bind:checked={admin} aria-label={$t('members.admin.invite.admin')} aria-describedby="invite-admin-hint" />
          <span class="min-w-0">{$t('members.admin.invite.admin')}</span>
        </label>
        <p class="mb-3 text-xs text-ink-muted" id="invite-admin-hint">{$t('members.admin.invite.adminHint')}</p>
      {/if}

      {#if gate.missing}
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <p class="text-sm text-rust" role="alert">{$t('members.admin.invite.stepUpMissing')}</p>
          <Button type="button" variant="outline" size="sm" onclick={() => gate.again()}>{$t('members.admin.invite.stepUpAgain')}</Button>
        </div>
      {/if}
      {#if alert}
        <p class="mb-2 text-sm text-rust" role="alert">{alert}</p>
        {#if alertToPending}
          <a class="mb-2 inline-flex min-h-[var(--touch-target-min)] items-center text-sm underline" href="/members/pending">{$t('members.admin.invite.openInvitations')}</a>
        {/if}
      {/if}
      <div>
        <Button type="submit" disabled={busy}>{busy ? $t('members.admin.invite.sending') : $t('members.admin.invite.send')}</Button>
      </div>
    </form>
  {/if}
</div>
