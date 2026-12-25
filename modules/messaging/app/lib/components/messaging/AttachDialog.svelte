<script lang="ts">
  // The files chosen with the paperclip, for the room that was open: the person checks them, adds a text and
  // sends. What is uploaded, how the send can end and when uploads are removed is the queue's to decide
  // (upload-queue.svelte.ts). The page mounts this for one choice; the message arrives through its stream.
  import { onDestroy, onMount, tick, untrack } from 'svelte'
  import { t } from '$lib/i18n'
  import Icon from '$lib/components/ui/Icon.svelte'
  import { Button } from '$lib/components/ui/button'
  import { Dialog, DialogFooter, DialogHeader, DialogTitle } from '$lib/components/ui/dialog'
  import { MAX_FILE_BYTES, MAX_FILES, MAX_TEXT, MEDIA_ACCEPT } from './attachment-rules'
  import { fileSize } from './file-size'
  import { FINAL_CODES, UploadQueue } from './upload-queue.svelte'

  interface Props {
    roomId: string
    /** "media" for photos and videos, "file" for one file that is sent as it is. */
    kind: 'media' | 'file'
    files: File[]
    /** What stands in the message row. */
    text: string
    /** The dialog is done. `row` is what the message row holds from here on; without it the row stays. */
    onClose: (row?: string) => void
  }
  let { roomId, kind, files, text, onClose }: Props = $props()

  // One choice, one queue: what the dialog was opened with is read once.
  const queue = untrack(() => new UploadQueue(roomId, kind, files, text))
  const uid = $props.id()

  let asking = $state(false)
  let broken = $state<Record<number, boolean>>({})
  let content = $state<HTMLElement>()
  let textField = $state<HTMLTextAreaElement>()
  let picker = $state<HTMLInputElement>()

  let locked = $derived(queue.phase !== 'choosing')
  let tooLong = $derived(queue.text.trim().length > MAX_TEXT)
  let sendOff = $derived(locked || queue.items.length === 0 || queue.failed || tooLong)
  let isVideo = (source: File) => source.type.startsWith('video/')
  // Videos, GIFs and files are not drawn again, so what a camera or a program wrote into them goes with them.
  let unchanged = $derived(kind === 'file' || queue.items.some((item) => isVideo(item.source) || item.gif))

  /** Moves the focus where it belongs after a control has gone, or to the text. */
  async function focus(selector?: string) {
    await tick()
    ;((selector && content?.querySelector<HTMLElement>(selector)) || textField)?.focus()
  }
  /** The same, only when the focus has left the dialog with what was removed. */
  async function keepFocus(selector: () => string | undefined) {
    await tick()
    if (!content?.closest('[role="dialog"]')?.contains(document.activeElement)) await focus(selector())
  }

  // After the dialog has put the focus on its first control.
  onMount(() => {
    const timer = setTimeout(() => textField?.focus())
    return () => clearTimeout(timer)
  })
  // Left inside the app, or closed: what is still to come ends, and what may be removed is.
  onDestroy(() => queue.close(true))

  function finish(row?: string) {
    queue.close()
    if (row === undefined) onClose()
    else onClose(row)
  }

  $effect(() => {
    if (queue.phase === 'sent') untrack(() => finish(''))
  })
  $effect(() => {
    if (queue.uncertain && queue.phase === 'unknown') {
      const tryAgain = !queue.expired
      untrack(() => void focus(tryAgain ? '[data-attach="again"]' : '[data-attach="close"]'))
    }
  })

  // Cancel, Escape and a click beside the dialog.
  function requestClose() {
    if (queue.phase === 'sending') return
    if (asking) return stay()
    // The message may exist: nothing is asked and nothing is removed, and the text stays in the row.
    if (queue.uncertain) return finish(queue.text)
    if (queue.items.length === 0) return finish()
    asking = true
    queue.hold()
    void focus('[data-attach="stay"]')
  }

  // The answers take the place of the two buttons, so the second click of a double click comes before the
  // question was read: it discards nothing.
  function discard(event: MouseEvent) {
    if (event.detail <= 1) finish()
  }

  function stay() {
    asking = false
    queue.release()
    void focus()
  }

  async function remove(id: number) {
    const at = queue.items.findIndex((item) => item.id === id)
    queue.remove(id)
    await keepFocus(() => {
      const next = queue.items[Math.min(at, queue.items.length - 1)]
      return next && `[data-remove="${next.id}"]`
    })
  }

  // The button goes with its press, so the focus moves on to the text.
  function retry(id: number) {
    void queue.retry(id)
    void keepFocus(() => undefined)
  }

  function addMore(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const chosen = Array.from(input.files ?? [])
    // Emptied, so that the same file can be chosen again.
    input.value = ''
    queue.add(chosen)
    // With the twentieth the button that opened the picker goes.
    void keepFocus(() => undefined)
  }

  /** The picture of a chosen photo, from an address that is given back when it goes. */
  function picture(source: File) {
    return (image: HTMLImageElement) => {
      const url = URL.createObjectURL?.(source)
      if (!url) return
      image.src = url
      return () => URL.revokeObjectURL(url)
    }
  }

  // A line about a failure can stand below what a low screen shows of the dialog.
  const reveal = (line: Element) => line.scrollIntoView?.({ block: 'nearest' })

  function why(code: string): string {
    switch (code) {
      case 'file_too_large': return $t('messaging.files.tooLarge', { limit: fileSize(MAX_FILE_BYTES) })
      case 'type_not_allowed': return $t('messaging.files.typeNotAllowed')
      case 'file_empty': return $t('messaging.files.empty')
      case 'unreadable': return $t('messaging.files.unreadable')
      case 'upload_limit': return $t('messaging.files.dailyLimit')
      case 'connection': return $t('messaging.files.noConnection')
      case 'upload_timeout': return $t('messaging.files.timedOut')
      case 'chat_unavailable':
      case 'busy': return $t('messaging.files.unavailable')
      case 'forbidden': return $t('messaging.files.notAllowed')
      case 'rate_limited': return $t('messaging.files.rateLimited')
      default: return $t('messaging.files.uploadFailed')
    }
  }

  function refusalText(code: string): string {
    switch (code) {
      case 'forbidden': return $t('messaging.files.notAllowed')
      case 'rate_limited': return $t('messaging.files.rateLimited')
      case 'upload_expired': return $t('messaging.files.uploadExpired')
      default: return $t('messaging.files.sendFailed')
    }
  }
</script>

<!-- While uploads or the send run, leaving or reloading the page asks first. A device that wakes looks at the
     clock again, so that Try again goes when it is too late for it. -->
<svelte:window onbeforeunload={(event) => { if (queue.running) event.preventDefault() }} onpageshow={() => queue.checkAge()} />
<svelte:document onvisibilitychange={() => queue.checkAge()} />

<Dialog open onClose={requestClose}>
  <DialogHeader>
    <DialogTitle>{$t(kind === 'media' ? 'messaging.files.mediaTitle' : 'messaging.files.fileTitle')}</DialogTitle>
  </DialogHeader>
  <div class="attach" bind:this={content}>
    {#if queue.truncated}
      <p class="attach-hint" role="status">{$t('messaging.files.tooMany', { max: MAX_FILES })}</p>
    {/if}

    <ul class="attach-items">
      {#each queue.items as item (item.id)}
        <li class="attach-item">
          <span class="attach-thumb">
            {#if kind === 'media' && !isVideo(item.source) && !broken[item.id]}
              <img alt="" loading="lazy" decoding="async" {@attach picture(item.source)} onerror={() => (broken[item.id] = true)} />
            {:else}
              <Icon name={isVideo(item.source) ? 'video' : kind === 'media' ? 'image' : 'file'} size={22} />
            {/if}
          </span>
          <div class="attach-about">
            <span class="name">{item.name}</span>
            <span class="attach-size mono">{fileSize(item.size)}</span>
            {#if item.state === 'shrinking'}
              <progress aria-label={$t('messaging.files.uploadingName', { name: item.name })}></progress>
            {:else if item.state === 'uploading' || (item.state === 'waiting' && queue.phase === 'uploading')}
              <progress max="100" value={item.percent} aria-label={$t('messaging.files.uploadingName', { name: item.name })}></progress>
            {/if}
            {#if item.code}
              <p class="attach-error" role="alert" {@attach reveal}>{why(item.code)}</p>
              {#if !locked}
                <div class="attach-actions">
                  {#if !FINAL_CODES.has(item.code)}
                    <Button type="button" variant="outline" size="sm" onclick={() => retry(item.id)}>{$t('error.action.retry')}</Button>
                  {/if}
                  <Button type="button" variant="outline" size="sm" onclick={() => void remove(item.id)}>{$t('messaging.files.leaveOut')}</Button>
                </div>
              {/if}
            {/if}
          </div>
          {#if item.state === 'done' && locked}
            <span class="attach-done" title={$t('messaging.files.uploadedOne')}>
              <Icon name="check" size={18} /><span class="sr-only">{$t('messaging.files.uploadedOne')}</span>
            </span>
          {:else if !locked && !item.code}
            <button type="button" class="btn btn-sm btn-ghost attach-remove" data-remove={item.id} aria-label={$t('messaging.files.remove', { name: item.name })} title={$t('messaging.files.remove', { name: item.name })} onclick={() => void remove(item.id)}>
              <Icon name="x" size={16} />
            </button>
          {/if}
        </li>
      {/each}
    </ul>

    {#if kind === 'media' && !locked && queue.items.length < MAX_FILES}
      <input type="file" hidden multiple accept={MEDIA_ACCEPT} bind:this={picker} onchange={addMore} />
      <Button type="button" variant="outline" onclick={() => picker?.click()}>
        <Icon name="plus" size={16} /> {$t('messaging.files.addMore')}
      </Button>
    {/if}

    <label class="attach-text" for="{uid}-text">
      <span>{$t('messaging.files.caption')}</span>
      <textarea
        id="{uid}-text"
        class="border-input bg-paper focus-visible:ring-accent rounded-md border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:outline-hidden"
        rows="2"
        maxlength={MAX_TEXT}
        readonly={locked}
        bind:this={textField}
        bind:value={queue.text}
      ></textarea>
    </label>
    {#if tooLong}<p class="attach-error">{$t('messaging.files.textTooLong', { max: MAX_TEXT })}</p>{/if}
    {#if unchanged}<p class="attach-hint">{$t('messaging.files.unchanged')}</p>{/if}

    <!-- One line that changes with each file, not with each percent. -->
    <p class="attach-hint" aria-live="polite">
      {#if queue.running || queue.done > 0}{$t('messaging.files.progress', { n: queue.done, total: queue.items.length })}{/if}
    </p>
    {#if queue.uncertain && queue.phase !== 'sent'}
      <p class="attach-error" role="alert" {@attach reveal}>{$t('messaging.files.sendUnknown')}</p>
    {:else if queue.refusal}
      <p class="attach-error" role="alert" {@attach reveal}>{refusalText(queue.refusal)}</p>
    {/if}

    <!-- aria-disabled, not disabled: the focus stays on a button while its request runs. -->
    {#if asking}
      <!-- Shown as a whole, the question with both answers: it takes the place of buttons at the lower edge. -->
      <div class="attach-ask" {@attach reveal}>
        <p class="attach-question" id="{uid}-discard">{$t('messaging.files.discardQuestion')}</p>
        <!-- Stacked from the top on a narrow screen, so that the button that keeps everything lies where Cancel was:
             a second tap that comes later counts as a click of its own. -->
        <DialogFooter class="flex-col gap-2">
          <Button type="button" variant="destructive" aria-describedby="{uid}-discard" onclick={discard}>{$t('messaging.files.discard')}</Button>
          <Button type="button" variant="outline" data-attach="stay" aria-describedby="{uid}-discard" onclick={stay}>{$t('messaging.files.keepEditing')}</Button>
        </DialogFooter>
      </div>
    {:else if queue.uncertain}
      <DialogFooter class="gap-2">
        <Button type="button" variant="outline" data-attach="close" aria-disabled={queue.phase === 'sending'} onclick={requestClose}>{$t('palette.hint.close')}</Button>
        {#if !queue.expired}
          <Button type="button" data-attach="again" aria-disabled={queue.phase !== 'unknown'} onclick={() => void queue.repeat()}>{$t('error.action.retry')}</Button>
        {/if}
      </DialogFooter>
    {:else}
      <DialogFooter class="gap-2">
        <Button type="button" variant="outline" aria-disabled={queue.phase === 'sending'} onclick={requestClose}>{$t('members.new.cancel')}</Button>
        <Button type="button" aria-disabled={sendOff} onclick={() => { if (!sendOff) void queue.send() }}>{$t('messages.send')}</Button>
      </DialogFooter>
    {/if}
  </div>
</Dialog>

<style>
  /* Styles here and not utility classes: a build may not scan module files for those. */
  .attach {
    display: grid;
    /* The column may get narrower than its longest word. */
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    overflow-wrap: anywhere;
  }
  .attach :global(button) {
    min-height: var(--touch-target-min);
  }
  .attach :global(button[aria-disabled='true']) {
    opacity: 0.5;
    cursor: default;
  }
  .attach-items {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .attach-item {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
  }
  .attach-thumb {
    display: grid;
    flex-shrink: 0;
    place-items: center;
    width: 56px;
    height: 56px;
    overflow: hidden;
    border-radius: var(--r-md);
    background: var(--surface-2);
    color: var(--ink-muted);
  }
  .attach-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .attach-about {
    display: grid;
    flex: 1;
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
    min-width: 0;
  }
  .name {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    font-size: 13.5px;
    line-height: 1.4;
  }
  .attach-size {
    color: var(--ink-muted);
    font-size: 11.5px;
  }
  progress {
    width: 100%;
    height: 6px;
    accent-color: var(--accent);
  }
  .attach-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 4px;
  }
  .attach-remove {
    flex-shrink: 0;
    justify-content: center;
    min-width: var(--touch-target-min);
  }
  .attach-remove:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .attach-done {
    display: grid;
    flex-shrink: 0;
    place-items: center;
    width: var(--touch-target-min);
    height: 56px;
    color: var(--ink-muted);
  }
  .attach-text {
    display: grid;
    gap: 6px;
    font-size: 13.5px;
  }
  textarea {
    width: 100%;
    color: var(--ink);
    resize: vertical;
  }
  textarea:read-only {
    color: var(--ink-muted);
  }
  .attach-hint,
  .attach-question,
  .attach-error {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.5;
  }
  .attach-hint {
    color: var(--ink-muted);
    font-size: 12px;
  }
  /* The line that counts takes no room while it has nothing to say. */
  .attach-hint:empty {
    margin-top: -12px;
  }
  .attach-ask {
    display: grid;
    gap: 12px;
  }
  .attach-question {
    font-size: 13.5px;
  }
  .attach-error {
    color: var(--rust-ink, var(--rust));
  }
  /* Native controls are light unless told otherwise. */
  :global(.dark) .attach :global(progress) {
    color-scheme: dark;
  }
</style>
