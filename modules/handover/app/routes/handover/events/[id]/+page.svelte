<script lang="ts">
  import { enhance } from '$app/forms'
  import { lang, t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import ContributionSection from '$lib/components/handover/ContributionSection.svelte'
  import GatePanel from '$lib/components/handover/GatePanel.svelte'
  import QuestionThread from '$lib/components/handover/QuestionThread.svelte'
  import SignatoryList from '$lib/components/handover/SignatoryList.svelte'
  import StepList from '$lib/components/handover/StepList.svelte'
  import { formatDay } from '$lib/handover/format'
  import { errorLabel, isHandoverState, stateLabel } from '$lib/handover/meta'
  import { parseContribution } from '$lib/handover/snapshot-document'
  import type { ActionData, PageData } from './$types'

  // One handover: the state, the gate (what is missing and how to record a gap), the steps and contributions of the
  // modules, the successor's questions and the signatures. What a person may do is the load's answer (`canEdit`, `canAsk`,
  // `canAnswer`, `mySignatoryId`), never decided here: a person without the right gets no form, and the actions refuse them
  // on their own. A signed handover has no form at all; it links to the sealed snapshot.
  let { data, form }: { data: PageData; form?: ActionData } = $props()

  const event = $derived(data.event)
  const signed = $derived(event.state === 'SIGNED')
  const failed = $derived((form as { action?: string; error?: string } | null) ?? null)
  const errorFor = (...actions: string[]): string | null => (failed?.error && failed.action && actions.includes(failed.action) ? failed.error : null)
  // a refusal of an action no component shows (the transition, the finish) is shown at the top
  const topError = $derived(failed?.error && (failed.action === 'transition' || failed.action === 'finish') ? failed.error : null)
  const hasIncoming = $derived(event.signatories.some((s) => s.partyKind === 'incoming'))
  const outgoingName = $derived(data.people[event.outgoingUserId] ?? event.outgoingUserId)
  const incomingName = $derived(event.incomingUserId ? (data.people[event.incomingUserId] ?? event.incomingUserId) : null)
  const contributions = $derived(event.contributions.map(parseContribution))
  const title = $derived($t('handover.event.title', { track: data.track?.name ?? '' }))
  let finishing = $state(false)
</script>

<PageTitle {title} />

<div class="page-head">
  <div>
    <p class="event-back">
      <a class="btn btn-sm event-link" href={data.track ? `/handover/tracks/${data.track.id}` : '/handover'}>{data.track ? $t('handover.event.back') : $t('handover.event.backList')}</a>
    </p>
    <h1 class="page-title event-title">{title}</h1>
    <div class="page-sub">{isHandoverState(event.state) ? stateLabel(event.state) : event.state}</div>
  </div>
</div>

<p class="event-facts">
  <span class="event-fact">{$t('handover.party.outgoing')}: {outgoingName}</span>
  <span class="event-fact">{$t('handover.party.incoming')}: {incomingName ?? $t('handover.event.noIncoming')}</span>
  <span class="event-fact">{$t('handover.common.termEnd')}: {event.termEnd ? formatDay(event.termEnd, $lang) : $t('handover.common.noDate')}</span>
</p>

{#if signed}
  <p class="event-notice" role="status">{$t('handover.event.signedNotice')}</p>
  {#if event.snapshotId}
    <p><a class="btn btn-primary event-link" href="/handover/snapshots/{event.snapshotId}">{$t('handover.event.openSnapshot')}</a></p>
  {/if}
{:else if !data.canEdit && !event.frozen}
  <p class="event-notice" role="status">{$t('handover.event.readOnly')}</p>
{:else if event.frozen}
  <p class="event-notice" role="status">{$t('handover.event.frozenNotice')}</p>
{/if}

{#if topError}
  <p class="event-error" role="alert">{errorLabel(topError)}</p>
{/if}

{#if event.snapshotPending}
  <section class="event-section" aria-labelledby="finish-title">
    <h2 id="finish-title" class="event-heading">{$t('handover.event.finish.action')}</h2>
    <p class="event-text">{$t('handover.event.finish.hint')}</p>
    <form
      method="POST"
      action="?/finish"
      use:enhance={() => {
        finishing = true
        return async ({ update }) => {
          await update()
          finishing = false
        }
      }}
    >
      <button type="submit" class="btn btn-primary event-btn" disabled={finishing}>{$t('handover.event.finish.action')}</button>
    </form>
  </section>
{/if}

{#if data.canEdit && data.nextState}
  <section class="event-section">
    <p class="event-text">{$t(`handover.event.transitionHint.${event.state}`)}</p>
    <form method="POST" action="?/transition" use:enhance>
      <input type="hidden" name="to" value={data.nextState} />
      <button type="submit" class="btn btn-primary event-btn">{$t(`handover.event.transition.${data.nextState}`)}</button>
    </form>
  </section>
{/if}

{#if !signed}
  <section class="event-section">
    <GatePanel gate={event.gate} floor={event.floor} labels={data.labels} canEdit={data.canEdit} {hasIncoming} error={errorFor('addGap')} />
  </section>
{/if}

<section class="event-section" aria-labelledby="steps-title">
  <h2 id="steps-title" class="event-heading">{$t('handover.event.steps.heading')}</h2>
  <StepList steps={event.steps} labels={data.labels} canEdit={data.canEdit} error={errorFor('completeStep')} />
</section>

<section class="event-section">
  <ContributionSection {contributions} people={data.people} canRefresh={data.canEdit} />
  {#if errorFor('refresh')}<p class="event-error" role="alert">{errorLabel(errorFor('refresh') ?? undefined)}</p>{/if}
</section>

<section class="event-section">
  <QuestionThread questions={event.questions} people={data.people} canAsk={data.canAsk} canAnswer={data.canAnswer} error={errorFor('ask', 'answer')} />
</section>

<section class="event-section">
  <SignatoryList
    eventId={event.id}
    signatories={event.signatories}
    state={event.state}
    frozen={event.frozen}
    mySignatoryId={data.mySignatoryId}
    vacant={data.vacant}
    admin={data.admin}
    error={errorFor('sign')}
  />
</section>

<style>
  .event-back {
    margin: 0 0 8px;
  }
  .event-link,
  .event-btn {
    min-height: var(--touch-target-min);
  }
  .event-title {
    overflow-wrap: anywhere;
  }
  .event-facts {
    margin: 12px 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    font-size: 13px;
    color: var(--ink-2);
  }
  .event-fact {
    overflow-wrap: anywhere;
  }
  .event-notice {
    margin: 0 0 12px;
    padding: 8px 12px;
    font-size: 13px;
    color: var(--ink-2);
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .event-error {
    margin: 0 0 12px;
    font-size: 13px;
    color: var(--danger, #b3261e);
  }
  .event-section {
    padding: 14px 0;
    border-top: 1px solid var(--border);
    min-width: 0;
  }
  .event-heading {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 600;
  }
  .event-text {
    margin: 0 0 8px;
    font-size: 14px;
    color: var(--ink-2);
  }
</style>
