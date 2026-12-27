<script lang="ts">
  import { currentIntlTag } from '$lib/i18n/format'
  import { t } from '$lib/i18n'
  import { Button } from '$lib/components/ui/button'
  import { isUntalliedResolution } from '$lib/governance/resolution-vote-state'
  import type { PublicPreview, PreviewedResolution, PublishOutcome } from '$lib/governance/public-preview'

  // What publishing these minutes makes public, loaded on request; the approval is offered below it,
  // so nobody approves what they have not been shown.
  let {
    protocolId,
    canApprove,
    unanswered,
    onApprove,
    onPreview,
  }: {
    protocolId: string
    canApprove: boolean
    /** An approval got no clear answer: no second one until the page is loaded again. */
    unanswered: boolean
    /** Publishes with the hash of the preview. */
    onApprove: (previewHash: string) => Promise<PublishOutcome>
    /** A new preview is on the screen. */
    onPreview: () => void
  } = $props()

  let preview = $state<PublicPreview | null>(null)
  let loading = $state(false)
  let failure = $state<string | null>(null)
  let approving = $state(false)

  async function load() {
    loading = true
    failure = null
    preview = null
    try {
      const res = await fetch(`/api/protocols/${protocolId}/public-preview`)
      if (res.ok) {
        preview = await res.json()
        onPreview()
      } else {
        // a 500 carries no sentence for a reader, every refusal of the route does
        const refusal = res.status === 500 ? null : await res.json().catch(() => null)
        failure = typeof refusal?.message === 'string' ? refusal.message : $t('members.previewFailed')
      }
    } catch {
      failure = $t('members.previewFailed')
    } finally {
      loading = false
    }
  }

  async function approve(hash: string) {
    if (approving || unanswered) return
    approving = true
    let outcome: PublishOutcome = 'kept'
    try {
      outcome = await onApprove(hash)
      if (outcome === 'outdated') preview = null
    } finally {
      // published: the page is loading again, and the button stays as it is until then
      approving = outcome === 'published'
    }
  }

  // what of the document is not published; a kind with nothing in it gets no line
  const LEFT_OUT = [
    ['comments', 'members.previewLeftOutComments'],
    ['deletions', 'members.previewLeftOutDeletions'],
    ['struck', 'members.previewLeftOutStruck'],
    ['hidden', 'members.previewLeftOutHidden'],
    ['indexes', 'members.previewLeftOutIndexes'],
    ['references', 'members.previewLeftOutReferences'],
  ] as const
  const leftOut = $derived(
    LEFT_OUT.map(([kind, key]) => ({ kind, key, count: preview?.leftOut?.[kind] ?? 0 })).filter((line) => line.count > 0),
  )

  const resultWord = (r: PreviewedResolution) =>
    isUntalliedResolution(r)
      ? $t('protocols.resultNoVoteYet')
      : {
          passed: $t('members.adopted'),
          rejected: $t('members.rejected'),
          withdrawn: $t('protocols.withdrawn'),
        }[r.result]
</script>

<section class="space-y-3 rounded-lg border px-4 py-3">
  <h3 class="font-medium">{$t('members.previewHeading')}</h3>
  {#if !preview}
    {#if canApprove}
      <p class="text-sm text-ink-muted">{$t('members.previewFirst')}</p>
    {/if}
    {#if failure}
      <p role="alert" class="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">{failure}</p>
    {/if}
    <Button variant="outline" onclick={load} disabled={loading}>
      {loading ? $t('members.previewLoading') : $t('members.previewLoad')}
    </Button>
  {:else}
    <div class="space-y-3" data-testid="public-preview">
      <p class="text-sm font-medium">
        {preview.bodyIsPublic ? $t('members.previewPublic') : $t('members.previewMembersOnly')}
      </p>
      <dl class="text-sm space-y-1">
        <div class="flex flex-wrap gap-x-2">
          <dt class="text-ink-muted">{$t('members.previewTitle')}</dt>
          <dd>{preview.title}</dd>
        </div>
        <div class="flex flex-wrap gap-x-2">
          <dt class="text-ink-muted">{$t('members.previewBody')}</dt>
          <dd>{preview.bodyName}</dd>
        </div>
        <div class="flex flex-wrap gap-x-2">
          <dt class="text-ink-muted">{$t('members.previewDate')}</dt>
          <dd>{new Date(preview.meetingDate).toLocaleDateString(currentIntlTag())}</dd>
        </div>
      </dl>

      <div class="space-y-1">
        <h4 class="text-sm font-medium">
          {preview.bodyIsPublic ? $t('members.previewText') : $t('members.minutesContent')}
        </h4>
        <div class="rounded-md border p-4 prose prose-sm max-w-none [&_a]:underline" data-testid="preview-text">
          <!-- sanitized on the server with the app's filter and, for a public body, the portal's -->
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          {@html preview.html}
        </div>
      </div>

      {#if leftOut.length > 0}
        <div class="space-y-1 text-sm">
          <p>{$t('members.previewLeftOut')}</p>
          <ul class="list-disc pl-5">
            {#each leftOut as line (line.kind)}
              <li>{$t(line.key, { count: line.count })}</li>
            {/each}
          </ul>
        </div>
      {/if}
      {#if preview.leftOut?.insertions}
        <p class="text-sm">{$t('members.previewInsertions', { count: preview.leftOut.insertions })}</p>
      {/if}

      {#if preview.hasPdf}
        <p class="text-sm">
          <a class="underline" href={`/api/protocols/${protocolId}/public-preview/pdf`} target="_blank" rel="noopener">
            {$t('members.previewOpenPdf')}
          </a>
        </p>
        <p class="text-sm text-ink-muted">{$t('members.previewCheckDocument')}</p>
      {:else}
        <p class="text-sm text-ink-muted">{$t('members.previewNoPdf')}</p>
      {/if}

      {#if preview.resolutions.length > 0}
        <div class="space-y-1">
          <h4 class="text-sm font-medium">{$t('members.previewResolutions')}</h4>
          <p class="text-sm text-ink-muted">
            {$t('members.previewResultsFixed')}
            {#if preview.bodyIsPublic}{$t('members.previewPortalShows')}{/if}
          </p>
          <ul class="list-disc pl-5 text-sm">
            {#each preview.resolutions as r (r.id)}
              <li>{r.text} ({resultWord(r)})</li>
            {/each}
          </ul>
        </div>
      {/if}

      {#if preview.internalPart}
        <div class="space-y-1" data-testid="preview-internal">
          <h4 class="text-sm font-medium">{$t('members.previewStaysInternal')}</h4>
          <!-- text, never markup -->
          <p class="rounded-md border p-4 text-sm whitespace-pre-wrap">{preview.internalPart}</p>
        </div>
      {/if}

      <div class="flex flex-wrap gap-2 pt-2">
        {#if canApprove}
          <Button onclick={() => approve(preview!.hash)} disabled={approving || unanswered}>
            {approving ? $t('members.publishing') : $t('members.approvePublish')}
          </Button>
        {/if}
        <Button variant="outline" onclick={load} disabled={approving}>{$t('members.previewReload')}</Button>
      </div>
    </div>
  {/if}
</section>
