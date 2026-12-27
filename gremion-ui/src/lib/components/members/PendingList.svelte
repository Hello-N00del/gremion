<script lang="ts">
  // The open invitations: who was invited, into which committee, by whom, until when, and where it stands. Sending again is
  // one press; taking one back is asked first. The list is read again after every answer that may have changed it.
  import { onMount, tick } from 'svelte'
  import { invalidateAll } from '$app/navigation'
  import Pill from '$lib/components/pills/Pill.svelte'
  import { Button } from '$lib/components/ui/button'
  import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '$lib/components/ui/dialog'
  import { lang, t } from '$lib/i18n'
  import { formatDate, formatDateTime } from '$lib/i18n/format'
  import { StepUpGate } from '../../../routes/members/roles/step-up-gate.svelte'
  import { keepDraft, type Warning } from '../../../routes/members/roles/rights-client'
  import { goToSignInAgain, signInAgainDone } from '$lib/auth/sign-in-again'
  import InviteOutcome from './InviteOutcome.svelte'
  import { postInvite, type Chosen, type InviteData } from './invite-client'

  interface Row {
    inviteId: string
    name: string | null
    unitId: string | null
    unitName: string | null
    standing: 'elected' | 'voting' | 'non_voting' | null
    roleKeys: string[]
    admin: boolean
    /** what of the choices the person has; null in a field: nothing to give, or not read */
    access: {
      standing: boolean | null
      office: { title: string | null; given: boolean | null } | null
      roles: { key: string; labelDe: string | null; labelEn: string | null; given: boolean | null }[]
      admin: boolean | null
    }
    accountOff: boolean
    state: string
    invitedAt: string
    /** when the link of the last confirmed mail stops working */
    expiresAt: string | null
    /** a mail that may have gone: when its link would stop working */
    mayEndAt: string | null
    expired: boolean
    resendCount: number
    errorText: string | null
    invitedBy: { name: string | null }
    /** there only where the server would refuse the action */
    canResend?: false
    canRevoke?: false
  }
  interface Props {
    invites: Row[]
    directoryUnavailable: boolean
    truncated: boolean
    error: { message: string | null } | null
    maxResends: number
  }

  let { invites, directoryUnavailable, truncated, error, maxResends }: Props = $props()

  let busy = $state(false)
  let alert = $state('')
  let status = $state<string[]>([])
  let outcome = $state<{ data: InviteData; chosen: Chosen; warnings: Warning[] } | null>(null)
  let outcomeBox = $state<ReturnType<typeof InviteOutcome> | null>(null)
  /** the invitation a confirmed second sign-in was about */
  let confirmed = $state<string | null>(null)

  let revoking = $state<Row | null>(null)
  let revokeError = $state('')
  let revokeReturned = $state(false)

  const resendGate = new StepUpGate<{ inviteId: string }>(() => 'invite.resend', () => '/members/pending')
  const revokeGate = new StepUpGate<{ inviteId: string }>(() => 'invite.revoke', () => '/members/pending')

  /** the invitation the person came back from the second sign-in for: only for it is another demand shown, not followed */
  let returnedFor: string | null = null

  const nameOf = (r: Row) => r.name ?? $t('members.admin.invite.pending.noName')

  // What the invitation gives, each with whether it is entered. Only a definite "no" is marked; what could not be read is said once for the row.
  const marked = (what: string, given: boolean | null) => (given === false ? $t('members.admin.invite.pending.notEntered', { what }) : what)
  const standingText = (r: Row) => (r.standing === null ? null : marked($t(`members.admin.invite.standing.${r.standing}`), r.access.standing))
  const officeText = (office: NonNullable<Row['access']['office']>) =>
    marked(office.title === null ? $t('members.admin.invite.pending.officeUnnamed') : $t('members.admin.invite.pending.office', { name: office.title }), office.given)
  const roleText = (role: Row['access']['roles'][number]) => marked(($lang === 'en' ? role.labelEn : role.labelDe) ?? $t('members.admin.invite.skippedRole'), role.given)
  const unread = (r: Row) =>
    (r.unitId !== null && r.access.standing === null) ||
    r.access.office?.given === null ||
    r.access.roles.some((role) => role.given === null) ||
    (r.admin && r.access.admin === null)

  onMount(() => {
    const resend = resendGate.restore()
    if (resend) confirmed = returnedFor = resend.value.inviteId
    const revoke = revokeGate.restore()
    if (revoke) {
      revoking = invites.find((r) => r.inviteId === revoke.value.inviteId) ?? null
      revokeReturned = revoking !== null
    }
  })

  function clear() {
    alert = ''
    status = []
    outcome = null
    confirmed = null
  }

  async function resend(row: Row) {
    if (busy) return
    busy = true
    clear()
    if (row.inviteId !== returnedFor) resendGate.passed()
    const reply = await postInvite<InviteData>(`/api/members/invite/${encodeURIComponent(row.inviteId)}/resend`)
    busy = false
    if (reply.kind === 'step_up') {
      resendGate.required({ inviteId: row.inviteId })
      // back from the sign-in and asked again: said, and going there once more is the person's choice
      if (resendGate.missing) alert = $t('members.admin.invite.pending.stepUpMissing')
      return
    }
    if (reply.kind === 'unknown') {
      alert = $t('members.admin.invite.pending.unknown')
    } else if (reply.kind === 'refused') {
      alert = reply.message ?? $t('members.admin.invite.failed')
    } else {
      resendGate.passed()
      returnedFor = null
      const chosen = { unit: row.unitId !== null, roles: row.roleKeys.length + (row.admin ? 1 : 0) }
      outcome = { data: reply.data, chosen, warnings: reply.warnings }
    }
    await invalidateAll()
    await tick()
    outcomeBox?.focus()
  }

  function askRevoke(row: Row) {
    clear()
    revokeError = ''
    revokeReturned = false
    revokeGate.passed()
    revoking = row
  }

  async function revoke() {
    const row = revoking
    if (!row || busy) return
    busy = true
    revokeError = ''
    revokeReturned = false
    const reply = await postInvite<{ accountDisabled: boolean }>(`/api/members/invite/${encodeURIComponent(row.inviteId)}/revoke`)
    busy = false
    if (reply.kind === 'step_up') {
      revokeGate.required({ inviteId: row.inviteId })
      if (revokeGate.missing) revokeError = $t('members.admin.invite.pending.stepUpMissing')
      return
    }
    if (reply.kind === 'refused' && reply.code === 'SIGN_IN_AGAIN') {
      // the question opens again on the way back (the gate's draft); the person presses once more
      goToSignInAgain(() => keepDraft('invite.revoke', { inviteId: row.inviteId }, false))
      return
    }
    if (reply.kind === 'refused') {
      revokeError = reply.message ?? $t('members.admin.invite.failed')
      return
    }
    revokeGate.passed()
    revoking = null
    if (reply.kind === 'unknown') {
      alert = $t('members.admin.invite.pending.unknown')
    } else {
      signInAgainDone()
      const off = reply.warnings.some((w) => w.detail === 'account_not_disabled')
      status = [
        $t('members.admin.invite.pending.revoked'),
        ...(reply.data.accountDisabled ? [$t('members.admin.invite.pending.accountOff')] : []),
        ...(off ? [$t('members.admin.invite.pending.accountStillOn')] : []),
        ...reply.warnings.filter((w) => w.detail !== 'account_not_disabled').map((w) => w.error ?? $t('members.admin.invite.failed')),
      ]
    }
    await invalidateAll()
  }
</script>

<div class="min-w-0" lang={$lang}>
  {#if outcome}
    <InviteOutcome bind:this={outcomeBox} data={outcome.data} chosen={outcome.chosen} warnings={outcome.warnings} roleName={() => $t('members.admin.invite.skippedRole')} listed />
  {/if}
  {#if alert}
    <p class="mb-3 text-sm text-rust" role="alert">{alert}</p>
  {/if}
  {#if resendGate.missing}
    <div class="mb-3">
      <Button type="button" variant="outline" size="sm" onclick={() => resendGate.again()}>{$t('members.admin.invite.stepUpAgain')}</Button>
    </div>
  {/if}
  {#if status.length > 0}
    <div class="mb-3 text-sm text-ink-muted" role="status">
      {#each status as line, i (i)}
        <p>{line}</p>
      {/each}
    </div>
  {/if}
  {#if directoryUnavailable}
    <p class="mb-3 text-sm text-ink-muted">{$t('members.admin.invite.pending.directoryUnavailable')}</p>
  {/if}
  {#if truncated}
    <p class="mb-3 text-sm text-ink-muted">{$t('members.admin.invite.pending.truncated')}</p>
  {/if}

  {#if error}
    <p class="text-sm text-rust" role="alert">{error.message ?? $t('members.admin.invite.pending.loadFailed')}</p>
  {:else if invites.length === 0}
    <p class="empty-state">{$t('members.admin.invite.pending.empty')}</p>
  {:else}
    <ul class="set-list">
      {#each invites as r (r.inviteId)}
        <li class="set-item flex-wrap">
          <div class="grow basis-56 break-words">
            <div class="t">{nameOf(r)}</div>
            <div class="d">
              {r.unitName ?? $t('members.admin.invite.pending.noUnit')}{#if r.standing}
                · {standingText(r)}{/if}{#if r.admin}
                · {marked($t('members.admin.invite.pending.admin'), r.access.admin)}{/if}
            </div>
            {#if r.access.office}
              <div class="d">{officeText(r.access.office)}</div>
            {/if}
            {#if r.access.roles.length > 0}
              <div class="d">{$t('members.admin.invite.pending.roles', { names: r.access.roles.map(roleText).join(', ') })}</div>
            {/if}
            {#if unread(r)}
              <div class="d">{$t('members.admin.invite.pending.accessUnknown')}</div>
            {/if}
            <div class="d">
              {$t('members.admin.invite.pending.invitedOn', { date: formatDate(r.invitedAt, $lang), name: r.invitedBy.name ?? $t('members.admin.invite.pending.unknownPerson') })}
            </div>
            {#if r.expiresAt}
              <div class="d">{$t('members.admin.invite.pending.expires', { date: formatDateTime(r.expiresAt, $lang) })}</div>
            {:else if !r.mayEndAt}
              <div class="d">{$t('members.admin.invite.pending.noLink')}</div>
            {/if}
            {#if r.mayEndAt}
              <div class="d">{$t('members.admin.invite.pending.mayHaveGone', { date: formatDateTime(r.mayEndAt, $lang) })}</div>
            {/if}
            {#if r.accountOff}
              <div class="d">{$t('members.admin.invite.pending.accountDisabled')}</div>
            {/if}
            {#if r.errorText}
              <div class="d">{r.errorText}</div>
            {/if}
            {#if r.resendCount >= maxResends}
              <div class="d">{$t('members.admin.invite.pending.resendLimit')}</div>
            {/if}
            {#if confirmed === r.inviteId}
              <div class="d" role="status">{$t('members.admin.invite.pending.stepUpResend')}</div>
            {/if}
          </div>
          {#if r.state === 'failed'}
            <Pill tone="danger">{$t('members.admin.invite.pending.incomplete')}</Pill>
          {:else if r.state === 'pending'}
            <Pill tone="warn">{$t('members.admin.invite.pending.unfinished')}</Pill>
          {:else}
            <Pill icon="mail">{$t('members.admin.invite.pending.waiting')}</Pill>
          {/if}
          {#if r.expired}
            <Pill tone="warn">{$t('members.admin.invite.pending.expired')}</Pill>
          {/if}
          {#if r.resendCount < maxResends && r.canResend !== false}
            <Button variant="outline" size="sm" disabled={busy} aria-label={$t('members.admin.invite.pending.resendNamed', { name: nameOf(r) })} onclick={() => resend(r)}>
              {$t('members.admin.invite.pending.resend')}
            </Button>
          {/if}
          {#if r.canRevoke !== false}
            <Button variant="ghost" size="sm" disabled={busy} aria-label={$t('members.admin.invite.pending.revokeNamed', { name: nameOf(r) })} onclick={() => askRevoke(r)}>
              {$t('members.admin.invite.pending.revoke')}
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  <Dialog open={revoking !== null} lang={$lang} onClose={() => !busy && (revoking = null)} class="max-h-[90dvh] overflow-y-auto">
    <DialogHeader>
      <DialogTitle class="text-rust">{$t('members.admin.invite.pending.revokeTitle')}</DialogTitle>
    </DialogHeader>
    <p class="text-sm text-ink-muted">{$t('members.admin.invite.pending.revokeBody', { name: revoking ? nameOf(revoking) : '' })}</p>
    {#if revokeReturned}
      <p class="text-sm text-ink-muted" role="status">{$t('members.admin.invite.pending.stepUpRevoke')}</p>
    {/if}
    {#if revokeError}
      <p class="text-sm text-rust" role="alert">{revokeError}</p>
    {/if}
    {#if revokeGate.missing}
      <div>
        <Button type="button" variant="outline" size="sm" onclick={() => revokeGate.again()}>{$t('members.admin.invite.stepUpAgain')}</Button>
      </div>
    {/if}
    <DialogFooter class="gap-2">
      <Button variant="outline" disabled={busy} onclick={() => (revoking = null)}>{$t('members.admin.invite.pending.cancel')}</Button>
      <Button variant="destructive" disabled={busy} onclick={revoke}>{$t('members.admin.invite.pending.revokeConfirm')}</Button>
    </DialogFooter>
  </Dialog>
</div>
