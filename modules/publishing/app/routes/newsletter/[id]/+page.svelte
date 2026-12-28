<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import { lang, t } from '$lib/i18n'
  import { editorAddress } from '$lib/i18n/editor-address'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import { invalidateAll } from '$app/navigation'
  import type { PageData } from './$types'

  let { data }: { data: PageData } = $props()

  // The newsletter service's text for a send that left recipients waiting (RECIPIENTS_PENDING in its dispatch.ts).
  const RECIPIENTS_PENDING = 'Not every recipient has been reached yet: send again in 15 minutes'

  let scheduledAt = $state('')
  $effect(() => { scheduledAt = fieldTime(data.newsletter.scheduled_at) })

  // A datetime-local field takes and gives the browser's own clock time, without a zone; the stored time has one.
  function fieldTime(stored: string | null): string {
    if (!stored) return ''
    const at = new Date(stored)
    const two = (n: number) => String(n).padStart(2, '0')
    const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
    return `${day}T${two(at.getHours())}:${two(at.getMinutes())}`
  }
  let error = $state('')
  let success = $state('')

  async function scheduleNewsletter() {
    error = ''
    success = ''
    if (!scheduledAt) { error = $t('content.pleaseSelectSendTime'); return }
    try {
      const res = await fetch(`/api/newsletter/${data.newsletter.id}/schedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduled_at: new Date(scheduledAt).toISOString() }),
      })
      const json = await res.json()
      if (json.success) { success = $t('news.scheduled'); await invalidateAll() }
      else await showRefusal(json, $t('content.errorWhileScheduling'))
    } catch {
      error = $t('content.networkErrorPleaseTry')
    }
  }

  async function backToDraft() {
    error = ''
    success = ''
    try {
      const res = await fetch(`/api/newsletter/${data.newsletter.id}/schedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduled_at: null }),
      })
      const json = await res.json()
      if (json.success) { success = $t('news.backToDraftDone'); await invalidateAll() }
      else await showRefusal(json, $t('content.errorWhileScheduling'))
    } catch {
      error = $t('content.networkErrorPleaseTry')
    }
  }

  // A send, move or take-back refused because of the newsletter's state names the status it has now. One the
  // service did not answer in time says so: it may still happen.
  async function showRefusal(json: { error?: string; newsletter_status?: string; outcome_unknown?: boolean }, otherwise: string) {
    const now = json.newsletter_status
    if (json.outcome_unknown) error = $t('news.outcomeUnknown')
    else if (now === 'sent') error = $t('news.tooLateSent')
    else if (now === 'sending' || now === 'failed') error = $t('news.tooLateSending')
    else if (now) error = $t('news.changedMeanwhile')
    else error = json.error ?? otherwise
    if (now) await invalidateAll()
  }

  async function sendNow() {
    error = ''
    success = ''
    try {
      const res = await fetch(`/api/newsletter/${data.newsletter.id}/send-now`, { method: 'POST' })
      const json = await res.json()
      if (json.success) { success = $t('content.sendingStartedStatusBeing'); await invalidateAll() }
      else await showRefusal(json, $t('settings.errorWhileSending'))
    } catch {
      error = $t('content.networkErrorPleaseTry')
    }
  }
</script>

<PageTitle title={data.newsletter.title} />

<div class="nl-page p-6 max-w-3xl mx-auto">
  <div class="flex items-center gap-3 mb-1">
    <a href="/newsletter" class="text-sm text-ink-muted hover:underline">{$t('content.newsletter')}</a>
  </div>
  <h1 class="text-2xl font-semibold mb-1">{data.newsletter.title}</h1>
  <p class="text-sm text-ink-muted mb-6">{$t('content.status')} <strong>{data.newsletter.status}</strong></p>

  {#if error}
    <div class="rounded-md border border-rust bg-rust-soft p-3 mb-4 text-sm text-rust-ink">{error}</div>
  {/if}
  {#if success}
    <div class="rounded-md border border-green-600 bg-green-50 p-3 mb-4 text-sm text-green-800">{success}</div>
  {/if}
  <!-- What an attempt left behind holds only while the newsletter is 'failed'. -->
  {#if data.newsletter.status === 'failed' && data.newsletter.error}
    <div class="rounded-md border border-rust bg-rust-soft p-3 mb-4 text-sm text-rust-ink">
      {#if data.newsletter.error === RECIPIENTS_PENDING}
        {$t('news.sendRecipientsPending')}
      {:else}
        {$t('content.errorLastAttempt', { error: data.newsletter.error })}
      {/if}
    </div>
  {/if}

  <div class="space-y-6">
    <div class="flex gap-3">
      <a href="/newsletter/{data.newsletter.id}/preview" target="_blank" class="rounded-md border px-4 py-2 text-sm font-medium hover:bg-surface-2">
        {$t('settings.appearance.preview')}
      </a>
    </div>

    {#if data.wopiToken}
      <iframe
        src="{editorAddress(data.wopiToken.editorUrl, $lang)}&closebutton=1"
        title={$t('content.editNewsletter')}
        class="w-full h-[500px] rounded-md border"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-top-navigation"
      ></iframe>
    {/if}

    {#if !['sent', 'sending'].includes(data.newsletter.status)}
      <div class="nl-schedule rounded-md border p-4 space-y-3">
        <h2 class="font-medium">{$t('content.scheduleSending')}</h2>
        <input type="datetime-local" bind:value={scheduledAt} class="rounded-md border px-3 py-2 text-sm" />
        <div class="flex flex-wrap gap-3">
          <button onclick={scheduleNewsletter} class="rounded-md bg-accent text-paper px-4 py-2 text-sm font-medium hover:bg-accent/90">
            {$t('content.schedule')}
          </button>
          <button onclick={sendNow} class="rounded-md border px-4 py-2 text-sm font-medium hover:bg-surface-2">
            {$t('content.sendNow')}
          </button>
          {#if data.newsletter.status === 'scheduled'}
            <button onclick={backToDraft} class="rounded-md border px-4 py-2 text-sm font-medium hover:bg-surface-2">
              {$t('news.backToDraft')}
            </button>
          {/if}
        </div>
      </div>
    {:else if data.newsletter.status === 'sent'}
      <p class="text-sm text-ink-muted">{$t('content.sent2', { v: new Date(data.newsletter.sent_at!).toLocaleString(currentIntlTag()) })}</p>
    {/if}
  </div>
</div>

<style>
  /* The page takes its width from its content in the app shell: never more than the column gives. */
  .nl-page { max-width: min(48rem, 100%); }
  /* The send time is as wide as the browser's language draws it, and wider with the larger touch text (app.css,
     #219). On a phone, or in a window zoomed as narrow, the page leaves the side space to the app shell, and card and
     field give up most of theirs. */
  @media (max-width: 439.98px) {
    .nl-page { padding-inline: 0; }
    .nl-schedule { padding-inline: 8px; }
    .nl-schedule input { padding-inline: 4px; }
  }
</style>
