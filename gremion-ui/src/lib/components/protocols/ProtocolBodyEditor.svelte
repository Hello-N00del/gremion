<script lang="ts">
  import { t } from '$lib/i18n'
  import { Button } from '$lib/components/ui/button'
  import { textToBodyHtml, bodyHtmlToText, isPlainBody } from '$lib/governance/protocol-body-text'

  // R33b: the in-app protocol body (protocols.body_html) for installs without
  // the files module / without a Collabora ODT. Plain text: blank line =
  // new paragraph. Saved through the existing PATCH while the protocol is a
  // draft; the server sanitizes on write.
  let { protocolId, bodyHtml }: { protocolId: string; bodyHtml: string | null } = $props()

  // the stored text once; the page keys this box to the record
  // svelte-ignore state_referenced_locally
  const loaded = bodyHtmlToText(bodyHtml ?? '')
  let text = $state(loaded)
  let stored = $state(loaded)
  // said at the box after a try to submit over text that is not saved
  let stopped = $state(false)
  let box = $state<HTMLTextAreaElement>()

  export const hasUnsavedText = () => text !== stored
  export const sayUnsaved = () => (stopped = true)
  export const focusBox = () => box?.focus()
  const flattens = !isPlainBody(bodyHtml)
  let saving = $state(false)
  let status = $state<'idle' | 'saved' | 'error'>('idle')

  async function save() {
    saving = true
    status = 'idle'
    // the answer speaks for this text only: the box may hold more by the time it comes
    const sent = text
    try {
      const res = await fetch(`/api/protocols/${protocolId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bodyHtml: textToBodyHtml(sent) }),
      })
      if (res.ok) {
        stored = sent
        stopped = false
        status = text === sent ? 'saved' : 'idle'
      } else {
        status = 'error'
      }
    } catch {
      status = 'error'
    } finally {
      saving = false
    }
  }
</script>

<div class="space-y-2">
  <label for="protokolltext" class="block text-sm font-medium">{$t('protocols.minutesText')}</label>
  <p id="protokolltext-hint" class="text-xs text-ink-muted">
    {$t('protocols.blankLineStartsNew')}{#if flattens} {$t('protocols.existingTextContainsFormatting')}{/if}
  </p>
  <textarea
    id="protokolltext"
    class="w-full min-h-64 rounded-md border bg-surface p-3 text-sm"
    aria-describedby={stopped && hasUnsavedText() ? 'protokolltext-unsaved protokolltext-hint' : 'protokolltext-hint'}
    bind:this={box}
    bind:value={text}
    oninput={() => (status = 'idle')}
  ></textarea>
  {#if stopped && hasUnsavedText()}
    <p id="protokolltext-unsaved" role="alert" class="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
      {$t('protocols.submitMinutesTextUnsaved')}
    </p>
  {/if}
  <div class="flex items-center gap-3">
    <Button size="sm" onclick={save} disabled={saving}>{saving ? $t('protocols.saving') : $t('protocols.saveMinutesText')}</Button>
    <span role="status" class="text-sm">
      {#if status === 'saved'}{$t('protocols.saved')}{:else if status === 'error'}{$t('protocols.savingFailed')}{/if}
    </span>
  </div>
</div>
