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
  import type { OfficeOut } from '$lib/server/members-admin/offices'
  import { lang, t } from '$lib/i18n'
  import { failureText, keepDraft, send, warningTexts } from '../roles/rights-client'
  import { StepUpGate } from '../roles/step-up-gate.svelte'
  import StepUpNotice from '../roles/StepUpNotice.svelte'
  import Notices from '../roles/Notices.svelte'
  import type { OfficeWithHolders } from './holders.server'

  let { data }: { data: PageData } = $props()

  // a key is there only when the person may not
  const mayCreate = $derived(data.mayCreate !== false)
  const mayPickRights = $derived(data.mayPickRights !== false)

  interface Draft {
    unit: string
    title: string
    filled: 'appointment' | 'election'
    grace: number | null
    keys: string[]
  }

  let pageAlert = $state('')
  let pageStatus = $state<string[]>([])
  /** an office that was made and whose rights are not set yet */
  let unset = $state<{ id: string; unit: string; stepUp: boolean } | null>(null)

  let creating = $state(false)
  let title = $state('')
  let filled = $state<'appointment' | 'election'>('appointment')
  let grace = $state<number | null>(14)
  let keys = $state<string[]>([])
  let busy = $state(false)
  let formError = $state('')
  let returned = $state(false)
  const gate = new StepUpGate<Draft>(() => 'offices.create', () => `/members/offices?unit=${data.selected}`)

  const uid = $props.id()
  const options = $derived(data.units.map((u) => ({ value: u.id, label: u.name })))
  const graceValid = $derived(grace !== null && Number.isInteger(grace) && grace >= 0 && grace <= 90)
  const incomplete = $derived(title.trim() === '' || !graceValid)

  onMount(() => {
    const kept = gate.restore()
    if (kept && kept.value.unit === data.selected) {
      ;({ title, filled, grace, keys } = kept.value)
      creating = true
      returned = true
    }
  })

  function openCreate() {
    title = ''
    filled = 'appointment'
    grace = 14
    keys = []
    formError = ''
    returned = false
    gate.passed()
    creating = true
  }

  const holderLine = (o: OfficeWithHolders): string => {
    if (o.holderNames.length > 0) return $t('members.admin.offices.holder', { names: o.holderNames.join(', ') })
    return o.holders > 0 ? $t('members.admin.offices.occupied') : $t('members.admin.offices.vacant')
  }

  async function create(event: SubmitEvent) {
    event.preventDefault()
    if (busy || incomplete || data.selected === null) return
    busy = true
    formError = ''
    pageAlert = ''
    pageStatus = []
    unset = null
    returned = false
    const unit = data.selected
    const out = await send<OfficeOut>('POST', '/api/rights/offices', {
      unitId: unit,
      name: title.trim(),
      electionMethod: filled === 'election' ? 'poll' : 'manual',
      isElected: filled === 'election',
      gracePeriodDays: grace,
      ...(mayPickRights && keys.length > 0 ? { capabilityKeys: keys } : {}),
    })
    busy = false
    if (out.kind === 'step_up') {
      gate.required({ unit, title, filled, grace, keys: [...keys] })
    } else if (out.kind === 'failed') {
      formError = failureText(out, $t)
    } else {
      // it stands, or it may stand: either way the dialog closes, so that nothing is created a second time
      gate.passed()
      creating = false
      if (out.kind === 'unknown') pageAlert = $t('members.admin.roles.outcomeUnknown')
      else {
        const notSet = out.warnings.find((w) => w.code === 'bundle_not_set')
        if (notSet) {
          // the chosen rights wait on the office's own page, to be saved from there
          keepDraft(`offices.edit.${out.data.id}`, { keys: [...keys] }, false)
          unset = { id: out.data.id, unit, stepUp: notSet.detail === 'STEP_UP_REQUIRED' }
        }
        pageStatus = [...(notSet ? [] : [$t('members.admin.offices.created')]), ...warningTexts(out.warnings.filter((w) => w !== notSet), $t)]
      }
      await invalidateAll()
    }
  }
</script>

<PageTitle title={$t('members.admin.offices.title')} />

<div lang={$lang}>
  <div class="page-head">
    <div>
      <div class="eyebrow">{$t('nav.section.administration')}</div>
      <h1 class="page-title">{$t('members.admin.offices.title')}</h1>
      <div class="page-sub">{$t('members.admin.offices.intro')}</div>
    </div>
  </div>

  <Notices alert={pageAlert} status={[...pageStatus, ...warningTexts(data.warnings, $t)]} />

  {#if unset}
    <div class="mb-4 rounded-md border border-border-strong p-3" role="alert">
      <p class="text-sm font-medium">{$t('members.admin.offices.bundleNotSet')}</p>
      {#if unset.stepUp}<p class="text-sm text-ink-muted">{$t('members.admin.offices.bundleNotSetStepUp')}</p>{/if}
      <a class="inline-flex min-h-[var(--touch-target-min)] items-center text-sm text-accent hover:underline" href={`/members/offices/${unset.id}?unit=${unset.unit}`}>
        {$t('members.admin.offices.setRights')}
      </a>
    </div>
  {/if}

  {#if options.length === 0}
    <p class="empty-state">{$t('members.admin.offices.noUnits')}</p>
  {:else}
    <div class="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div class="w-full min-w-0 max-w-xs">
        <Select
          label={$t('members.admin.roles.unit')}
          placeholder={$t('members.admin.roles.unitPlaceholder')}
          {options}
          value={data.selected ?? ''}
          onValueChange={(v) => goto(`/members/offices?unit=${encodeURIComponent(v)}`)}
        />
      </div>
      {#if data.selected !== null && data.error === null && mayCreate}
        <Button onclick={openCreate}>{$t('members.admin.offices.new')}</Button>
      {/if}
    </div>

    {#if data.error}
      <p class="text-sm text-rust" role="alert">{data.error.message ?? $t('members.admin.roles.failed')}</p>
    {:else if data.offices.length === 0}
      <p class="empty-state">{$t('members.admin.offices.empty')}</p>
    {:else}
      <ul class="set-list">
        {#each data.offices as o (o.id)}
          <li class="set-item flex-wrap">
            <div class="grow">
              <div class="t break-words">{o.title}</div>
              <div class="d">{holderLine(o)}</div>
              {#if o.bundleEmpty}<div class="d">{$t('members.admin.offices.noRightsNote')}</div>{/if}
            </div>
            {#if o.bundleEmpty}<Pill tone="warn" icon="alert-triangle">{$t('members.admin.offices.noRights')}</Pill>{/if}
            <Button variant="outline" size="sm" href={`/members/offices/${o.id}?unit=${data.selected}`} aria-label={$t('members.admin.offices.editNamed', { name: o.title })}>
              {$t('members.admin.roles.edit')}
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}

  <Dialog open={creating} lang={$lang} onClose={() => !busy && (creating = false)} class="max-h-[90dvh] overflow-y-auto">
    <DialogHeader>
      <DialogTitle>{$t('members.admin.offices.newTitle')}</DialogTitle>
    </DialogHeader>
    <form onsubmit={create} class="min-w-0" novalidate>
      {#if returned}
        <p class="mb-3 text-sm text-ink-muted" role="status">{$t('members.admin.roles.stepUpReturned')}</p>
      {/if}
      <label class="set-field">
        <span>{$t('members.admin.offices.name')}</span>
        <input class="set-input min-h-[var(--touch-target-min)] !text-base" maxlength="200" required bind:value={title} />
      </label>
      <fieldset class="mb-3 min-w-0">
        <legend class="mb-1 text-sm font-medium">{$t('members.admin.offices.filledBy')}</legend>
        <div class="flex flex-wrap gap-x-4">
          {#each ['appointment', 'election'] as const as how (how)}
            <label class="flex min-h-[var(--touch-target-min)] cursor-pointer items-center gap-2 text-base" for={`${uid}-${how}`}>
              <input id={`${uid}-${how}`} type="radio" class="h-5 w-5" name={`${uid}-filled`} value={how} bind:group={filled} />
              <span>{$t(`members.admin.offices.${how}`)}</span>
            </label>
          {/each}
        </div>
      </fieldset>
      <label class="set-field">
        <span>{$t('members.admin.offices.graceDays')}</span>
        <input class="set-input min-h-[var(--touch-target-min)] !text-base" type="number" inputmode="numeric" min="0" max="90" step="1" aria-describedby={`${uid}-grace`} bind:value={grace} />
      </label>
      <p id={`${uid}-grace`} class="-mt-2 mb-3 text-xs text-ink-muted">{graceValid ? $t('members.admin.offices.graceHint') : $t('members.admin.offices.graceInvalid')}</p>
      {#if mayPickRights}
        <BundleEditor rights={data.rights} selected={keys} onchange={(next) => (keys = next)} templates />
      {/if}
      {#if gate.missing}
        <StepUpNotice onagain={() => gate.again()} />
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
</div>
