<script lang="ts">
  import { onMount } from 'svelte'
  import { invalidateAll } from '$app/navigation'
  import type { PageData } from './$types'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import BundleEditor from '$lib/components/members/BundleEditor.svelte'
  import { Button } from '$lib/components/ui/button'
  import type { OfficeOut } from '$lib/server/members-admin/offices'
  import { lang, t } from '$lib/i18n'
  import { failureText, sameRights, send, warningTexts } from '../../roles/rights-client'
  import { StepUpGate } from '../../roles/step-up-gate.svelte'
  import StepUpNotice from '../../roles/StepUpNotice.svelte'
  import Notices from '../../roles/Notices.svelte'

  let { data }: { data: PageData } = $props()

  interface Draft {
    title?: string
    grace?: number | null
    keys: string[]
  }

  // the form starts as the loaded office and follows the next load (a writable $derived)
  let title = $derived(data.office?.title ?? '')
  let grace = $derived<number | null>(data.office?.graceDays ?? 14)
  let keys = $derived<string[]>([...(data.office?.rights ?? [])])

  let busy = $state(false)
  let formError = $state('')
  let pageAlert = $state('')
  let pageStatus = $state<string[]>([])
  let returned = $state(false)

  const uid = $props.id()
  const gate = new StepUpGate<Draft>(() => `offices.edit.${data.office?.id}`, () => `/members/offices/${data.office?.id}?unit=${data.selected}`)

  const graceValid = $derived(grace !== null && Number.isInteger(grace) && grace >= 0 && grace <= 90)
  // a key is there only when the person may not
  const mayEditBasics = $derived(data.mayEditBasics !== false)
  const mayEditRights = $derived(data.mayEditRights !== false)
  // only what changed goes out: an unchanged grace period or bundle would ask for a right, or a fresh login, for nothing
  const patch = $derived.by(() => {
    const office = data.office
    if (!office) return {}
    return {
      ...(mayEditBasics && title.trim() !== office.title ? { title: title.trim() } : {}),
      ...(mayEditBasics && grace !== office.graceDays ? { graceDays: grace } : {}),
      ...(!mayEditRights || sameRights(keys, office.rights) ? {} : { capabilityKeys: keys }),
    }
  })
  const unchanged = $derived(Object.keys(patch).length === 0)

  onMount(() => {
    const kept = gate.restore()
    if (!kept) return
    const draft = kept.value
    if (draft.title !== undefined) title = draft.title
    if (draft.grace !== undefined) grace = draft.grace
    keys = draft.keys
    returned = kept.afterStepUp
  })

  async function save(event: SubmitEvent) {
    event.preventDefault()
    const office = data.office
    if (!office || busy || unchanged || !graceValid || title.trim() === '') return
    busy = true
    formError = ''
    pageAlert = ''
    pageStatus = []
    returned = false
    const out = await send<OfficeOut>('PATCH', `/api/rights/offices/${encodeURIComponent(office.id)}`, patch)
    busy = false
    if (out.kind === 'step_up') {
      gate.required({ title, grace, keys: [...keys] })
    } else if (out.kind === 'failed') {
      formError = failureText(out, $t)
    } else {
      gate.passed()
      if (out.kind === 'unknown') pageAlert = $t('members.admin.roles.outcomeUnknown')
      else pageStatus = [$t('members.admin.roles.saved'), ...warningTexts(out.warnings, $t)]
      await invalidateAll()
    }
  }
</script>

<PageTitle title={data.office?.title ?? $t('members.admin.offices.title')} />

<div lang={$lang}>
  <p class="mb-3">
    <a class="inline-flex min-h-[var(--touch-target-min)] items-center text-sm text-accent hover:underline" href={`/members/offices?unit=${data.selected}`}>
      {$t('members.admin.offices.back')}
    </a>
  </p>
  <div class="page-head">
    <div>
      <div class="eyebrow">{$t('members.admin.offices.title')}</div>
      <h1 class="page-title break-words">{data.office?.title ?? $t('members.admin.offices.title')}</h1>
      {#if data.office}
        <div class="page-sub">
          {data.office.holderNames.length > 0
            ? $t('members.admin.offices.holder', { names: data.office.holderNames.join(', ') })
            : data.office.holders > 0
              ? $t('members.admin.offices.occupied')
              : $t('members.admin.offices.vacant')}
        </div>
      {/if}
    </div>
  </div>

  <Notices alert={pageAlert} status={[...pageStatus, ...warningTexts(data.warnings ?? [], $t)]} />

  {#if data.error || !data.office}
    <p class="text-sm text-rust" role="alert">{data.error?.message ?? $t('members.admin.roles.failed')}</p>
  {:else}
    {#if data.office.bundleEmpty}
      <p class="mb-3 text-sm text-ink-muted">{$t('members.admin.offices.noRightsNote')}</p>
    {/if}
    <form onsubmit={save} class="max-w-xl min-w-0" novalidate>
      {#if returned}
        <p class="mb-3 text-sm text-ink-muted" role="status">{$t('members.admin.roles.stepUpReturned')}</p>
      {/if}
      <label class="set-field">
        <span>{$t('members.admin.offices.name')}</span>
        <input class="set-input min-h-[var(--touch-target-min)] !text-base" maxlength="200" required disabled={!mayEditBasics} aria-describedby={mayEditBasics ? undefined : `${uid}-basics`} bind:value={title} />
      </label>
      <label class="set-field">
        <span>{$t('members.admin.offices.graceDays')}</span>
        <input class="set-input min-h-[var(--touch-target-min)] !text-base" type="number" inputmode="numeric" min="0" max="90" step="1" disabled={!mayEditBasics} aria-describedby={mayEditBasics ? `${uid}-grace` : `${uid}-grace ${uid}-basics`} bind:value={grace} />
      </label>
      <p id={`${uid}-grace`} class="-mt-2 mb-3 text-xs text-ink-muted">{graceValid ? $t('members.admin.offices.graceHint') : $t('members.admin.offices.graceInvalid')}</p>
      {#if !mayEditBasics}
        <p id={`${uid}-basics`} class="mb-3 text-sm text-ink-muted">{$t('members.admin.offices.basicsLocked')}</p>
      {/if}
      <h2 class="set-block-h">{$t('members.admin.offices.rights')}</h2>
      {#if !mayEditRights}
        <p class="mb-3 text-sm text-ink-muted">{$t('members.admin.offices.rightsLocked')}</p>
      {/if}
      <BundleEditor rights={data.rights} current={data.office.rights} selected={keys} onchange={(next) => (keys = next)} disabled={!mayEditRights} />
      {#if gate.missing}
        <StepUpNotice onagain={() => gate.again()} />
      {/if}
      {#if formError}
        <p class="mb-3 text-sm text-rust" role="alert">{formError}</p>
      {/if}
      {#if mayEditBasics || mayEditRights}
        <Button type="submit" disabled={busy || unchanged || !graceValid || title.trim() === ''}>{$t('members.admin.roles.save')}</Button>
      {/if}
    </form>
  {/if}
</div>
