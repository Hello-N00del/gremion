<script lang="ts">
  import { enhance } from '$app/forms'
  import { t } from '$lib/i18n'
  import { errorLabel } from '$lib/handover/meta'
  import type { Question } from '$lib/server/handover/backend/events-client'

  // The questions the successor puts to the outgoing person during the handover, and the answers. The incoming person
  // asks, the outgoing person answers (the page's ask and answer actions check who is who; this component only shows
  // the forms the load says the person may use). Texts are what people wrote: they wrap anywhere and keep their lines.
  let {
    questions,
    people,
    canAsk,
    canAnswer,
    error = null,
  }: { questions: readonly Question[]; people: Record<string, string>; canAsk: boolean; canAnswer: boolean; error?: string | null } = $props()

  const nameOf = (userId: string): string => people[userId] ?? userId
</script>

<section class="qs" aria-labelledby="qs-title">
  <h2 id="qs-title" class="qs-title">{$t('handover.event.questions.heading')}</h2>

  {#if questions.length === 0}
    <p class="qs-empty">{$t('handover.event.questions.none')}</p>
  {:else}
    <ul class="qs-list">
      {#each questions as q (q.id)}
        <li class="qs-item">
          <p class="qs-who">{nameOf(q.askedBy)}</p>
          <p class="qs-text">{q.question}</p>
          {#if q.answer}
            <p class="qs-who">{$t('handover.event.questions.answeredBy', { name: q.answeredBy ? nameOf(q.answeredBy) : '' })}</p>
            <p class="qs-text">{q.answer}</p>
          {:else}
            <p class="qs-open">{$t('handover.event.questions.unanswered')}</p>
            {#if canAnswer}
              <form class="qs-form" method="POST" action="?/answer" use:enhance>
                <input type="hidden" name="questionId" value={q.id} />
                <label class="qs-label" for="answer-{q.id}">{$t('handover.event.questions.answer')}</label>
                <textarea id="answer-{q.id}" class="qs-field" name="answer" rows="3" maxlength="4000" required></textarea>
                <button type="submit" class="btn btn-primary btn-sm qs-btn">{$t('handover.event.questions.reply')}</button>
              </form>
            {/if}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if canAsk}
    <form class="qs-form" method="POST" action="?/ask" use:enhance>
      <label class="qs-label" for="qs-ask">{$t('handover.event.questions.ask')}</label>
      <textarea id="qs-ask" class="qs-field" name="question" rows="3" maxlength="2000" required></textarea>
      <button type="submit" class="btn btn-primary btn-sm qs-btn">{$t('handover.event.questions.send')}</button>
    </form>
  {/if}

  {#if error}
    <p class="qs-error" role="alert">{errorLabel(error)}</p>
  {/if}
</section>

<style>
  .qs {
    min-width: 0;
  }
  .qs-title {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 600;
  }
  .qs-list {
    margin: 0 0 8px;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .qs-item {
    min-width: 0;
  }
  .qs-who {
    margin: 0;
    font-size: 12px;
    color: var(--ink-muted);
  }
  .qs-text {
    margin: 2px 0 6px;
    font-size: 14px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .qs-open,
  .qs-empty {
    margin: 0;
    font-size: 13px;
    color: var(--ink-muted);
  }
  .qs-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 8px;
  }
  .qs-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .qs-field {
    box-sizing: border-box;
    width: 100%;
    padding: 8px 10px;
    font-size: 16px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: inherit;
  }
  .qs-btn {
    min-height: var(--touch-target-min);
    align-self: flex-start;
  }
  .qs-error {
    margin: 8px 0 0;
    font-size: 13px;
    color: var(--danger, #b3261e);
  }
</style>
