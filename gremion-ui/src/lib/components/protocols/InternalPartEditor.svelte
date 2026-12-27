<script lang="ts">
  import { t } from '$lib/i18n'
  import { currentIntlTag } from '$lib/i18n/format'
  import { INTERNAL_PART_MAX } from '$lib/governance/internal-part'
  import { Button } from '$lib/components/ui/button'

  // The internal part of minutes that are a draft: plain text, saved through its own route.
  let { protocolId, internalPart }: { protocolId: string; internalPart: string | null } = $props()

  // the stored text once; the page keys this box to the record
  // svelte-ignore state_referenced_locally
  const loaded = internalPart ?? ''
  let text = $state(loaded)
  let stored = $state(loaded)
  // said at the box after a try to submit over text that is not saved
  let stopped = $state(false)
  let box = $state<HTMLTextAreaElement>()

  export const hasUnsavedText = () => text !== stored
  export const sayUnsaved = () => (stopped = true)
  export const focusBox = () => box?.focus()
  let saving = $state(false)
  let saved = $state(false)
  let failure = $state<string | null>(null)
  // said while typing: the server refuses a longer text
  const tooLong = $derived(text.length > INTERNAL_PART_MAX)

  async function save() {
    saving = true
    saved = false
    failure = null
    // the answer speaks for this text only: the box may hold more by the time it comes
    const sent = text
    try {
      const res = await fetch(`/api/protocols/${protocolId}/internal-part`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sent }),
      })
      if (res.ok) {
        stored = sent
        stopped = false
        saved = text === sent
      } else {
        // a 500 carries no sentence for a reader, every refusal of the route does
        const refusal = res.status === 500 ? null : await res.json().catch(() => null)
        failure = typeof refusal?.message === 'string' ? refusal.message : $t('protocols.savingFailed')
      }
    } catch {
      failure = $t('protocols.savingFailed')
    } finally {
      saving = false
    }
  }
</script>

<div class="space-y-2">
  <p id="internal-part-hint" class="text-xs text-ink-muted">
    {$t('protocols.internalPartHint')} {$t('protocols.internalPartReaders')}
  </p>
  <textarea
    class="w-full min-h-32 rounded-md border bg-surface p-3 text-sm"
    aria-label={$t('protocols.internalPart')}
    aria-describedby={[stopped && hasUnsavedText() && 'internal-part-unsaved', tooLong && 'internal-part-status', 'internal-part-hint'].filter(Boolean).join(' ')}
    aria-invalid={tooLong}
    bind:this={box}
    bind:value={text}
    oninput={() => {
      saved = false
      failure = null
    }}
  ></textarea>
  {#if stopped && hasUnsavedText()}
    <p id="internal-part-unsaved" role="alert" class="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
      {$t('protocols.submitInternalPartUnsaved')}
    </p>
  {/if}
  <div class="flex items-center gap-3">
    <Button size="sm" onclick={save} disabled={saving || tooLong}>{saving ? $t('protocols.saving') : $t('protocols.saveInternalPart')}</Button>
    <span id="internal-part-status" role="status" class="text-sm">
      {#if tooLong}
        {$t('api.internalPartTooLong', { max: INTERNAL_PART_MAX.toLocaleString(currentIntlTag()) })}
      {:else if saved}{$t('protocols.saved')}{:else if failure}{failure}{/if}
    </span>
  </div>
</div>
