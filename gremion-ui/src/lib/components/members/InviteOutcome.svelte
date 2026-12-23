<script lang="ts">
  // What one run of an invitation did, step by step, and what to do next. Every state has an icon and words.
  import Icon from '$lib/components/ui/Icon.svelte'
  import { lang, t } from '$lib/i18n'
  import { formatDate } from '$lib/i18n/format'
  import type { Warning } from '../../../routes/members/roles/rights-client'
  import { headline, nextStep, stepLines, type Chosen, type InviteData, type StepTone } from './invite-client'

  interface Props {
    data: InviteData
    chosen: Chosen
    warnings: Warning[]
    /** the day the link of a sent mail runs out */
    expiresAt: number
    /** the name of a role key, for a choice that was left out */
    roleName: (key: string) => string
    /** shown in the list of open invitations: the way on is there, not behind a link */
    listed?: boolean
  }

  let { data, chosen, warnings, expiresAt, roleName, listed = false }: Props = $props()

  let box = $state<HTMLDivElement | null>(null)

  const ICONS: Record<StepTone, string> = { done: 'check', neutral: 'info', open: 'clock', failed: 'alert-triangle' }
  const next = $derived(nextStep(data, listed))
  const sent = $derived(data.steps.mail === 'ok')
  const skipped = $derived(data.skipped.map((s) => (s.key === 'office' ? $t('members.admin.invite.skippedOffice') : roleName(s.key))).join(', '))

  // the answer is read out and reached by keyboard where it appears
  export function focus() {
    box?.focus()
  }
</script>

<div bind:this={box} class="card mb-4 min-w-0 p-4 text-sm" data-testid="invite-result" role="group" aria-label={$t('members.admin.invite.resultLabel')} tabindex="-1" lang={$lang}>
  <p class="font-semibold" role={data.result === 'partial' ? 'alert' : 'status'}>{$t(`members.admin.invite.result.${headline(data, chosen)}`)}</p>
  {#if data.message}
    <p class="mt-1 text-rust">{data.message}</p>
  {/if}
  <ul class="mt-2">
    {#each stepLines(data, chosen) as line (line.key)}
      <li class="flex items-start gap-2 py-0.5">
        <span class="mt-0.5 shrink-0"><Icon name={ICONS[line.tone]} size={14} aria-hidden="true" /></span>
        <span class="min-w-0">{$t(`members.admin.invite.step.${line.key}`)}</span>
      </li>
    {/each}
  </ul>
  {#if data.skipped.length > 0}
    <p class="mt-2">{$t('members.admin.invite.skipped', { names: skipped })}</p>
  {/if}
  {#if sent}
    <p class="mt-2 text-ink-muted">{$t('members.admin.invite.linkUntil', { date: formatDate(expiresAt, $lang) })}</p>
  {/if}
  {#each warnings as w, i (i)}
    <p class="mt-2 text-rust">{w.error ?? $t('members.admin.invite.failed')}</p>
  {/each}
  {#if next}
    <p class="mt-2">{$t(`members.admin.invite.next.${next}`)}</p>
  {/if}
  {#if !listed && (data.result === 'partial' || headline(data, chosen) === 'stillOpen') && data.inviteId !== null}
    <a class="mt-1 inline-flex min-h-[var(--touch-target-min)] items-center underline" href="/members/pending">{$t('members.admin.invite.openInvitations')}</a>
  {/if}
</div>
