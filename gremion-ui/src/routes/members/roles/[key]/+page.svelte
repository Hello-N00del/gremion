<script lang="ts">
  import { onMount } from 'svelte'
  import { invalidateAll } from '$app/navigation'
  import { rightDef } from '@gremion/rights'
  import type { PageData } from './$types'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import Pill from '$lib/components/pills/Pill.svelte'
  import { Button } from '$lib/components/ui/button'
  import BundleEditor from '$lib/components/members/BundleEditor.svelte'
  import RetireDialog from '$lib/components/members/RetireDialog.svelte'
  import type { RoleOut } from '$lib/server/members-admin/roles'
  import { lang, t } from '$lib/i18n'
  import { failureText, keepDraft, sameRights, send, warningTexts } from '../rights-client'
  import { goToSignInAgain, signInAgainDone } from '$lib/auth/sign-in-again'
  import { StepUpGate } from '../step-up-gate.svelte'
  import StepUpNotice from '../StepUpNotice.svelte'
  import Notices from '../Notices.svelte'

  let { data }: { data: PageData } = $props()

  interface Draft {
    labelDe: string
    labelEn: string
    keys: string[]
  }

  // the form starts as the loaded role and follows the next load (a writable $derived)
  let labelDe = $derived(data.role?.labelDe ?? '')
  let labelEn = $derived(data.role?.labelEn ?? '')
  let keys = $derived<string[]>([...(data.role?.rights ?? [])])

  let busy = $state(false)
  let formError = $state('')
  let pageAlert = $state('')
  let pageStatus = $state<string[]>([])
  let returned = $state(false)
  let confirmRetire = $state(false)
  let retireError = $state('')

  const here = () => `/members/roles/${data.role?.key}?unit=${data.selected}`
  const gate = new StepUpGate<Draft>(() => `roles.edit.${data.role?.key}`, here)
  const retireGate = new StepUpGate<{ key: string }>(() => `roles.retire.${data.role?.key}`, here)

  const editable = $derived(data.role?.origin === 'customer_defined' && data.role.state === 'active')
  const name = $derived(data.role ? ($lang === 'en' ? data.role.labelEn : data.role.labelDe) : $t('members.admin.roles.title'))
  const patch = $derived.by(() => {
    const role = data.role
    if (!role) return {}
    return {
      ...(labelDe.trim() !== role.labelDe ? { labelDe: labelDe.trim() } : {}),
      ...(labelEn.trim() !== role.labelEn ? { labelEn: labelEn.trim() } : {}),
      ...(sameRights(keys, role.rights) ? {} : { capabilityKeys: keys }),
    }
  })
  const unchanged = $derived(Object.keys(patch).length === 0)

  onMount(() => {
    const kept = gate.restore()
    if (kept) {
      ;({ labelDe, labelEn, keys } = kept.value)
      returned = true
    }
    if (retireGate.restore()) confirmRetire = true
  })

  function openRetire() {
    retireError = ''
    retireGate.passed()
    confirmRetire = true
  }

  const rightLabel = (key: string): string => {
    const def = rightDef(key)
    if (!def) return $t('members.admin.roles.unknownRight')
    return $lang === 'en' ? def.labelEn : def.labelDe
  }

  async function save(event: SubmitEvent) {
    event.preventDefault()
    const role = data.role
    if (!role || busy || unchanged) return
    busy = true
    formError = ''
    pageAlert = ''
    pageStatus = []
    returned = false
    const out = await send<RoleOut>('PATCH', `/api/rights/roles/${encodeURIComponent(role.key)}`, patch)
    busy = false
    if (out.kind === 'step_up') {
      gate.required({ labelDe, labelEn, keys: [...keys] })
    } else if (out.kind === 'failed') {
      formError = failureText(out, $t)
    } else {
      gate.passed()
      if (out.kind === 'unknown') pageAlert = $t('members.admin.roles.outcomeUnknown')
      else pageStatus = [$t('members.admin.roles.saved'), ...warningTexts(out.warnings, $t)]
      await invalidateAll()
    }
  }

  async function retire() {
    const role = data.role
    if (!role || busy) return
    busy = true
    retireError = ''
    const out = await send<RoleOut>('POST', `/api/rights/roles/${encodeURIComponent(role.key)}/retire`)
    busy = false
    if (out.kind === 'failed' && out.code === 'SIGN_IN_AGAIN') {
      // the question opens again on the way back; the person confirms once more
      goToSignInAgain(() => keepDraft(`roles.retire.${data.role?.key}`, { key: role.key }, false))
      return
    }
    if (out.kind === 'step_up') {
      retireGate.required({ key: role.key })
    } else if (out.kind === 'failed') {
      retireError = failureText(out, $t)
    } else {
      confirmRetire = false
      if (out.kind === 'ok') signInAgainDone()
      if (out.kind === 'unknown') pageAlert = $t('members.admin.roles.outcomeUnknown')
      else pageStatus = [$t('members.admin.roles.saved'), ...warningTexts(out.warnings, $t)]
      await invalidateAll()
    }
  }
</script>

<PageTitle title={name} />

<div lang={$lang}>
  <p class="mb-3">
    <a class="inline-flex min-h-[var(--touch-target-min)] items-center text-sm text-accent hover:underline" href={`/members/roles?unit=${data.selected}`}>
      {$t('members.admin.roles.back')}
    </a>
  </p>
  <div class="page-head">
    <div>
      <div class="eyebrow">{$t('members.admin.roles.title')}</div>
      <h1 class="page-title break-words">{name}</h1>
    </div>
  </div>

  <Notices alert={pageAlert} status={pageStatus} />

  {#if data.error || !data.role}
    <p class="text-sm text-rust" role="alert">{data.error?.message ?? $t('members.admin.roles.failed')}</p>
  {:else if editable}
    <form onsubmit={save} class="max-w-xl min-w-0">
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
      <BundleEditor rights={data.rights} current={data.role.rights} selected={keys} onchange={(next) => (keys = next)} />
      {#if gate.missing}
        <StepUpNotice onagain={() => gate.again()} />
      {/if}
      {#if formError}
        <p class="mb-3 text-sm text-rust" role="alert">{formError}</p>
      {/if}
      <div class="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || unchanged || labelDe.trim() === '' || labelEn.trim() === ''}>{$t('members.admin.roles.save')}</Button>
        <Button type="button" variant="ghost" onclick={openRetire}>{$t('members.admin.roles.retire')}</Button>
      </div>
    </form>
  {:else}
    <div class="mb-3 flex flex-wrap items-center gap-2">
      {#if data.role.origin === 'vendor_default'}<Pill>{$t('members.admin.roles.builtIn')}</Pill>{/if}
      {#if data.role.state === 'retired'}<Pill tone="warn" icon="x">{$t('members.admin.roles.retired')}</Pill>{/if}
    </div>
    <p class="mb-3 text-sm text-ink-muted">
      {data.role.state === 'retired' ? $t('members.admin.roles.retiredNote') : $t('members.admin.roles.builtInNote')}
    </p>
    <h2 class="set-block-h">{$t('members.admin.roles.rights')}</h2>
    {#if data.role.rights.length === 0}
      <p class="text-sm text-ink-muted">{$t('members.admin.roles.noRights')}</p>
    {:else}
      <ul class="list-disc pl-5 text-base">
        {#each data.role.rights as key (key)}
          <li>{rightLabel(key)}</li>
        {/each}
      </ul>
    {/if}
  {/if}

  <RetireDialog open={confirmRetire} {name} {busy} error={retireError || null} onconfirm={retire} onclose={() => (confirmRetire = false)}>
    {#if retireGate.missing}
      <StepUpNotice onagain={() => retireGate.again()} />
    {/if}
  </RetireDialog>
</div>
