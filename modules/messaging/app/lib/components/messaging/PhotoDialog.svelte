<script module lang="ts">
  import type { MessageFile } from '$lib/server/messages/files/file-events'

  /** What stands in place of a file that could not be loaded or played; "checking" while the reason is asked. */
  export type FileState = 'checking' | 'gone' | 'failed' | 'unplayable'

  /** A file of a message: what is known of it, its place in the message and its address. */
  export interface ShownFile {
    file: MessageFile
    index: number
    src: string
  }
</script>

<script lang="ts">
  // The pictures and videos of one message, large: one at a time, previous and next with the buttons and the
  // arrow keys, download and close. Only the shown file is loaded.
  import { tick, type Snippet } from 'svelte'
  import { t } from '$lib/i18n'
  import { Dialog, DialogTitle } from '$lib/components/ui/dialog'
  import Icon from '$lib/components/ui/Icon.svelte'

  interface Props {
    items: ShownFile[]
    /** The place of the shown file among the items; null while closed. */
    at: number | null
    states: Record<number, FileState | undefined>
    /** What is said where a file cannot be shown; in this view the sentence takes no focus. */
    notice: Snippet<[ShownFile, boolean]>
    onfail: (index: number, player: boolean) => void
    ondownload: (event: MouseEvent, index: number) => void
  }
  let { items, at = $bindable(), states, notice, onfail, ondownload }: Props = $props()

  let item = $derived(at === null ? undefined : items[at])
  let shownState = $derived(item ? states[item.index] : undefined)

  let viewer = $state<HTMLElement>()

  async function move(step: -1 | 1) {
    if (at === null || !items[at + step]) return
    at += step
    await tick()
    // What had the focus may have gone with the file before: outside the dialog its keys do nothing.
    if (viewer && !viewer.contains(document.activeElement)) viewer.closest<HTMLElement>('[role="dialog"]')?.focus()
  }

  function arrows(event: KeyboardEvent) {
    if (at === null || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    // A player with the focus uses them to move in its recording.
    if (event.target instanceof HTMLMediaElement) return
    if (event.key === 'ArrowLeft') void move(-1)
    else if (event.key === 'ArrowRight') void move(1)
    else return
    event.preventDefault()
  }
</script>

<!-- On the window and first: the dialog keeps its key events to itself. -->
<svelte:window onkeydowncapture={arrows} />

<!-- Only the dialog and its controls take the focus here: from anything else the Tab key could leave it. -->
<Dialog open={item !== undefined} onClose={() => (at = null)} class="photo-dialog">
  {#if item && at !== null}
    <div class="viewer" data-box={item.index} bind:this={viewer}>
      <div class="head">
        <DialogTitle class="photo-title">{item.file.name}</DialogTitle>
        {#if items.length > 1}
          <span class="position mono" aria-live="polite">{$t('messaging.files.position', { n: at + 1, total: items.length })}</span>
        {/if}
      </div>
      <!-- Above the picture, so that the buttons stay where they are from one file to the next. -->
      <div class="controls">
        {#if items.length > 1}
          <!-- aria-disabled, not disabled: the focus stays on the button at an end of the list. -->
          <button type="button" class="btn btn-sm" aria-label={$t('messaging.files.previous')} title={$t('messaging.files.previous')} aria-disabled={at === 0} onclick={() => void move(-1)}>
            <Icon name="chevron-left" size={18} />
          </button>
          <button type="button" class="btn btn-sm" aria-label={$t('messaging.files.next')} title={$t('messaging.files.next')} aria-disabled={at === items.length - 1} onclick={() => void move(1)}>
            <Icon name="chevron-right" size={18} />
          </button>
        {/if}
        <span class="gap"></span>
        {#if shownState !== 'gone'}
          <a class="btn btn-sm" href={item.src} download={item.file.name} aria-label={$t('messaging.files.download')} title={$t('messaging.files.download')} onclick={(e) => ondownload(e, item.index)}>
            <Icon name="download" size={18} />
          </a>
        {/if}
        <button type="button" class="btn btn-sm" aria-label={$t('palette.hint.close')} title={$t('palette.hint.close')} onclick={() => (at = null)}>
          <Icon name="x" size={18} />
        </button>
      </div>
      <div class="stage">
        {#key item.index}
          {#if shownState}
            {@render notice(item, true)}
          {:else if item.file.view === 'image'}
            <img src={item.src} alt={item.file.name} decoding="async" onerror={() => onfail(item.index, false)} />
          {:else}
            <!-- svelte-ignore a11y_media_has_caption (a file of the chat has no text track) -->
            <video src={item.src} controls playsinline preload="metadata" data-file={item.index} onerror={() => onfail(item.index, true)}></video>
          {/if}
        {/key}
      </div>
    </div>
  {/if}
</Dialog>

<style>
  /* Styles here and not utility classes: a build may not scan module files for those. */
  :global(.photo-dialog) {
    grid-template-columns: minmax(0, 1fr);
    max-width: min(1100px, calc(100% - 16px));
    padding: 8px;
  }
  /* The dialog takes the focus where a file has no control: no ring around the whole view then. */
  :global(.photo-dialog:focus) {
    outline: none;
  }
  .viewer {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    min-width: 0;
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  :global(.photo-title) {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    min-width: 0;
    font-size: 14px;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }
  .position {
    flex-shrink: 0;
    color: var(--ink-muted);
    font-size: 12px;
  }
  .controls {
    display: flex;
    gap: 8px;
  }
  .controls button,
  .controls a {
    justify-content: center;
    min-width: var(--touch-target-min);
    min-height: var(--touch-target-min);
  }
  .controls [aria-disabled='true'] {
    opacity: 0.4;
    cursor: default;
  }
  .controls button:focus-visible,
  .controls a:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .gap {
    flex: 1;
  }
  /* What the window leaves beside the name and the buttons; the same for every file. */
  .stage {
    position: relative;
    display: grid;
    place-items: center;
    height: calc(100dvh - 2rem - 2 * max(env(safe-area-inset-top, 0px), env(safe-area-inset-bottom, 0px)) - 120px);
    min-height: 80px;
  }
  img,
  video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  img {
    object-fit: scale-down;
  }
  video {
    object-fit: contain;
  }
  :global(.dark) video {
    color-scheme: dark;
  }
</style>
