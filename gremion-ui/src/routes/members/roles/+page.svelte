<script lang="ts">
  import { onMount } from 'svelte'
  import { goto, invalidateAll } from '$app/navigation'
  import type { PageData } from './$types'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import Pill from '$lib/components/pills/Pill.svelte'
  import Select from '$lib/components/primitives/Select.svelte'
  import { Button } from '$lib/components/ui/button'
  import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '$lib/components/ui/dialog'
  import BundleEditor from '$lib/components/members/BundleEditor.svelte'
  import RetireDialog from '$lib/components/members/RetireDialog.svelte'
  import type { RoleOut } from '$lib/server/members-admin/roles'
  import { lang, t } from '$lib/i18n'
  import { failureText, keepDraft, send, warningTexts } from './rights-client'
  import { goToSignInAgain, signInAgainDone } from '$lib/auth/sign-in-again'
  import { StepUpGate } from './step-up-gate.svelte'
  import StepUpNotice from './StepUpNotice.svelte'
  import Notices from './Notices.svelte'

  let { data }: { data: PageData } = $props()

  let pageAlert = $state('')
  let pageStatus = $state<string[]>([])
  let busy = $state(false)

  // ── Create ────────────────────────────────────────────────────────────────
  interface Draft {
    unit: string
    labelDe: string
    labelEn: string
    keys: string[]
  }
  let creating = $state(false)
  let labelDe = $state('')
  let labelEn = $state('')
  let keys = $state<string[]>([])
  let formError = $state('')
  let returned = $state(false)
  const createGate = new StepUpGate<Draft>(() => 'roles.create', () => `/members/roles?unit=${data.selected}`)

  // ── Retire ────────────────────────────────────────────────────────────────
  let retiring = $state<RoleOut | null>(null)
  let retireError = $state('')
  const retireGate = new StepUpGate<{ key: string }>(() => 'roles.retire', () => `/members/roles?unit=${data.selected}`)

  const nameOf = (r: RoleOut) => ($lang === 'en' ? r.labelEn : r.labelDe)
  const options = $derived([
    ...data.units.map((u) => ({ value: u.id, label: u.name })),
    ...(data.customerWide ? [{ value: 'customer', label: $t('members.admin.roles.wholeOrg') }] : []),
  ])
  const canCreate = $derived(data.selected !== null && data.error === null)
  const incomplete = $derived(labelDe.trim() === '' || labelEn.trim() === '')

  onMount(() => {
    const kept = createGate.restore()
    if (kept && kept.value.unit === data.selected) {
      ;({ labelDe, labelEn, keys } = kept.value)
      creating = true
      returned = true
    }
    const retire = retireGate.restore()
    if (retire) retiring = data.roles.find((r) => r.key === retire.value.key) ?? null
  })

  function openRetire(role: RoleOut) {
    retireError = ''
    retireGate.passed()
    retiring = role
  }

  function openCreate() {
    labelDe = ''
    labelEn = ''
    keys = []
    formError = ''
    returned = false
    createGate.passed()
    creating = true
  }

  async function create(event: SubmitEvent) {
    event.preventDefault()
    if (busy || incomplete || data.selected === null) return
    busy = true
    formError = ''
    pageAlert = ''
    pageStatus = []
    returned = false
    const unit = data.selected
    const out = await send<RoleOut>('POST', '/api/rights/roles', {
      ...(unit === 'customer' ? {} : { unitId: unit }),
      labelDe: labelDe.trim(),
      labelEn: labelEn.trim(),
      capabilityKeys: keys,
    })
    busy = false
    if (out.kind === 'step_up') {
      createGate.required({ unit, labelDe, labelEn, keys: [...keys] })
    } else if (out.kind === 'failed') {
      formError = failureText(out, $t)
    } else {
      // it stands, or it may stand: either way the dialog closes, so that nothing is created a second time
      createGate.passed()
      creating = false
      if (out.kind === 'unknown') pageAlert = $t('members.admin.roles.outcomeUnknown')
      else pageStatus = [$t('members.admin.roles.saved'), ...warningTexts(out.warnings, $t)]
      await invalidateAll()
    }
  }

  async function retire() {
    const role = retiring
    if (!role || busy) return
    busy = true
    retireError = ''
    pageAlert = ''
    pageStatus = []
    const out = await send<RoleOut>('POST', `/api/rights/roles/${encodeURIComponent(role.key)}/retire`)
    busy = false
    if (out.kind === 'failed' && out.code === 'SIGN_IN_AGAIN') {
      // the question opens again on the way back; the person confirms once more
      goToSignInAgain(() => keepDraft('roles.retire', { key: role.key }, false))
      return
    }
    if (out.kind === 'step_up') {
      retireGate.required({ key: role.key })
    } else if (out.kind === 'failed') {
      retireError = failureText(out, $t)
    } else {
      retireGate.passed()
      retiring = null
      if (out.kind === 'ok') signInAgainDone()
      if (out.kind === 'unknown') pageAlert = $t('members.admin.roles.outcomeUnknown')
      else pageStatus = [$t('members.admin.roles.saved'), ...warningTexts(out.warnings, $t)]
      await invalidateAll()
    }
  }
</script>

<PageTitle title={$t('members.admin.roles.title')} />

<div lang={$lang}>
  <div class="page-head">
    <div>
      <div class="eyebrow">{$t('nav.section.administration')}</div>
      <h1 class="page-title">{$t('members.admin.roles.title')}</h1>
      <div class="page-sub">{$t('members.admin.roles.intro')}</div>
    </div>
  </div>

  <Notices alert={pageAlert} status={[...pageStatus, ...warningTexts(data.warnings, $t)]} />

  {#if options.length === 0}
    <p class="empty-state">{$t('members.admin.roles.noUnits')}</p>
  {:else}
    <div class="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div class="w-full min-w-0 max-w-xs">
        <Select
          label={$t('members.admin.roles.unit')}
          placeholder={$t('members.admin.roles.unitPlaceholder')}
          {options}
          value={data.selected ?? ''}
          onValueChange={(v) => goto(`/members/roles?unit=${encodeURIComponent(v)}`)}
        />
      </div>
      {#if canCreate}
        <Button onclick={openCreate}>{$t('members.admin.roles.new')}</Button>
      {/if}
    </div>

    {#if data.error}
      <p class="text-sm text-rust" role="alert">{data.error.message ?? $t('members.admin.roles.failed')}</p>
    {:else if data.roles.length === 0}
      <p class="empty-state">{$t('members.admin.roles.empty')}</p>
    {:else}
      <ul class="set-list">
        {#each data.roles as r (r.key)}
          {@const own = r.origin === 'customer_defined'}
          <li class="set-item flex-wrap">
            <div class="grow">
              <div class="t">{nameOf(r)}</div>
              <div class="d">
                {r.rights.length === 1 ? $t('members.admin.roles.rightCountOne') : $t('members.admin.roles.rightCount', { count: r.rights.length })}
              </div>
            </div>
            {#if !own}<Pill>{$t('members.admin.roles.builtIn')}</Pill>{/if}
            {#if r.privileged}<Pill tone="warn" icon="shield">{$t('members.admin.roles.privileged')}</Pill>{/if}
            {#if r.state === 'retired'}<Pill tone="warn" icon="x">{$t('members.admin.roles.retired')}</Pill>{/if}
            <Button
              variant="outline"
              size="sm"
              href={`/members/roles/${r.key}?unit=${data.selected}`}
              aria-label={own && r.state === 'active' ? $t('members.admin.roles.editNamed', { name: nameOf(r) }) : $t('members.admin.roles.viewNamed', { name: nameOf(r) })}
            >
              {own && r.state === 'active' ? $t('members.admin.roles.edit') : $t('members.admin.roles.view')}
            </Button>
            {#if own && r.state === 'active'}
              <Button
                variant="ghost"
                size="sm"
                aria-label={$t('members.admin.roles.retireNamed', { name: nameOf(r) })}
                onclick={() => openRetire(r)}
              >
                {$t('members.admin.roles.retire')}
              </Button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}

  <Dialog open={creating} lang={$lang} onClose={() => !busy && (creating = false)} class="max-h-[90dvh] overflow-y-auto">
    <DialogHeader>
      <DialogTitle>{$t('members.admin.roles.newTitle')}</DialogTitle>
    </DialogHeader>
    <form onsubmit={create} class="min-w-0">
      {#if returned}
        <p class="mb-3 text-sm text-ink-muted" role="status">{$t('members.admin.roles.stepUpReturned')}</p>
      {/if}
      <label class="set-field">
        <span>{$t('members.admin.roles.labelDe')}</span>
        <input class="set-input min-h-[var(--touch-target-min)] !text-base" maxlength="100" required bind:value={labelDe} />
      </label>
      <label class="set-field">
        <span>{$t('members.admin.roles.labelEn')}</span>
        <input class="set-input min-h-[var(--touch-target-min)] !text-base" maxlength="100" required bind:value={labelEn} />
      </label>
      <BundleEditor rights={data.rights} selected={keys} onchange={(next) => (keys = next)} templates />
      {#if createGate.missing}
        <StepUpNotice onagain={() => createGate.again()} />
      {/if}
      {#if formError}
        <p class="mb-3 text-sm text-rust" role="alert">{formError}</p>
      {/if}
      <DialogFooter class="gap-2">
        <Button type="button" variant="outline" disabled={busy} onclick={() => (creating = false)}>{$t('members.admin.roles.cancel')}</Button>
        <Button type="submit" disabled={busy || incomplete}>{$t('members.admin.roles.create')}</Button>
      </DialogFooter>
    </form>
  </Dialog>

  <RetireDialog open={retiring !== null} name={retiring ? nameOf(retiring) : ''} {busy} error={retireError || null} onconfirm={retire} onclose={() => (retiring = null)}>
    {#if retireGate.missing}
      <StepUpNotice onagain={() => retireGate.again()} />
    {/if}
  </RetireDialog>
</div>
