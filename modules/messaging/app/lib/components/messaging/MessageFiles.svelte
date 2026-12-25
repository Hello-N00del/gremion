<script lang="ts">
  // The files of one chat message: a picture or video large, several as tiles, a player for sound, and a line
  // with a download for everything else. A file is asked from the address of its message and its place there.
  // When it cannot be loaded or played, that address is asked once more for the reason.
  import { tick } from 'svelte'
  import { t } from '$lib/i18n'
  import Icon from '$lib/components/ui/Icon.svelte'
  import type { MessageFile } from '$lib/server/messages/files/file-events'
  import { fileSize } from './file-size'
  import PhotoDialog, { type FileState, type ShownFile } from './PhotoDialog.svelte'

  interface Props {
    roomId: string
    eventId: string
    files: MessageFile[]
    /** The text that goes with the files, or "". */
    text: string
  }
  let { roomId, eventId, files, text }: Props = $props()

  // A large picture keeps to these, and so does the space held for it.
  const RATIO = 4 / 3
  const VIDEO_RATIO = 16 / 9
  const WIDTH = 480
  const MAX_TILES = 4

  const address = (index: number) =>
    `/api/messages/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(eventId)}/files/${index}`

  // The place in `files` is part of the address, so every entry keeps its own.
  let entries = $derived<ShownFile[]>(files.map((file, index) => ({ file, index, src: address(index) })))
  const isMedia = ({ file }: ShownFile) => file.view === 'image' || file.view === 'video'
  let media = $derived(entries.filter(isMedia))
  let others = $derived(entries.filter((entry) => !isMedia(entry)))

  let states = $state<Record<number, FileState | undefined>>({})
  /** The picture or video the large view shows, by its place among them; null while it is closed. */
  let viewed = $state<number | null>(null)
  /** The tile the large view was opened from, and the box of its file, which stays when the tile is replaced. */
  let opener: { tile: HTMLElement; box: HTMLElement } | undefined

  // The closing view hands the focus back to the tile; where that has been replaced, the file takes it.
  $effect(() => {
    if (viewed !== null || !opener) return
    const { tile, box } = opener
    opener = undefined
    if (!tile.isConnected) box.querySelector<HTMLElement>('[data-file]')?.focus()
  })

  // A tile, a link or a player takes the focus. The large view takes it itself where its file has no control.
  function focusIn(box: HTMLElement, target: HTMLElement | null) {
    ;(target ?? box).focus()
    if (!box.contains(document.activeElement)) box.closest<HTMLElement>('[role="dialog"]')?.focus()
  }

  // What had the focus may be replaced by what is said instead of it: the focus stays at that file.
  async function change(index: number, state: FileState | undefined) {
    const box = document.activeElement?.closest<HTMLElement>(`[data-box="${index}"]`)
    states[index] = state
    await tick()
    if (box?.isConnected && !box.contains(document.activeElement)) focusIn(box, box.querySelector('[data-file]'))
  }

  async function ask(index: number): Promise<'there' | 'gone' | 'failed'> {
    try {
      // The first byte only, and not from the browser's cache.
      const res = await fetch(address(index), { headers: { Range: 'bytes=0-0' }, cache: 'no-store' })
      // Without a known size the whole file comes: it is not read.
      res.body?.cancel().catch(() => {})
      if (res.status === 404) return 'gone'
      // 416: the file is there and has no first byte.
      if (res.ok || res.status === 416) return 'there'
      console.error('[messages] a file could not be loaded', { status: res.status })
    } catch (err) {
      console.error('[messages] a file could not be loaded', { error: err instanceof Error ? err.message : String(err) })
    }
    return 'failed'
  }

  async function failedToLoad(index: number, player: boolean) {
    if (states[index]) return
    void change(index, 'checking')
    const found = await ask(index)
    await change(index, found !== 'there' ? found : player ? 'unplayable' : 'failed')
  }

  // A download of a file that is gone would leave the page for an error text, so the address is asked first.
  const checked = new WeakSet<EventTarget>()
  const asking = new Set<number>()
  async function download(event: MouseEvent, index: number) {
    const link = event.currentTarget as HTMLAnchorElement
    // The click made below: the browser downloads.
    if (checked.delete(link)) return
    event.preventDefault()
    if (asking.has(index)) return
    asking.add(index)
    const found = await ask(index)
    asking.delete(index)
    if (found !== 'there') await change(index, found)
    // The line may be gone meanwhile, and the link of the large view may stand for another file by now.
    else if (link.isConnected && link.getAttribute('href') === address(index)) {
      checked.add(link)
      link.click()
    }
  }

  async function retry(event: MouseEvent, index: number) {
    const box = (event.currentTarget as HTMLElement).closest<HTMLElement>('[data-box]')
    states[index] = undefined
    await tick()
    const target = box?.querySelector<HTMLElement>('[data-file]') ?? null
    if (box) focusIn(box, target)
    // "Try again" of a download line starts the download.
    if (target instanceof HTMLAnchorElement) target.click()
  }

  function view(event: MouseEvent, position: number) {
    // Not every browser gives a clicked button the focus, and the view hands it back to what had it.
    const tile = event.currentTarget as HTMLElement
    tile.focus()
    opener = { tile, box: tile.closest<HTMLElement>('[data-box]')! }
    viewed = position
  }

  const ratioOf = (file: MessageFile, fallback: number) =>
    file.width && file.height ? file.width / file.height : fallback
  const moreLabel = (name: string) => $t('messaging.files.openAll', { name, total: media.length })
  const lineIcon = (type: string) => (/^(text\/|application\/(pdf|vnd\.))/.test(type) ? 'file-text' : 'file')
</script>

{#snippet line({ file, index, src }: ShownFile)}
  <a class="line" href={src} download={file.name} data-file={index} onclick={(e) => void download(e, index)}>
    <Icon name={lineIcon(file.type)} size={18} />
    <span class="file-name">{file.name}</span>
    {#if file.size !== undefined}<span class="file-size mono">{fileSize(file.size)}</span>{/if}
  </a>
{/snippet}

<!-- What stands where a file cannot be shown; empty while the reason is asked for. Without `again` it offers no
     "Try again": a tile that also carries the number of further pictures has no room for both. -->
{#snippet notice(entry: ShownFile, inView = false, again = true)}
  {@const state = states[entry.index]}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (-1 for the focus handed to it, never in the tab order) -->
  <div class="notice" role="status" tabindex={inView ? undefined : -1} data-file={entry.index}>
    {#if state === 'gone'}
      <p>{$t('messaging.files.gone')}</p>
    {:else if state === 'failed'}
      <p>{$t('messaging.files.failed')}</p>
      {#if again}
        <button type="button" class="btn btn-sm retry" onclick={(e) => void retry(e, entry.index)}>{$t('error.action.retry')}</button>
      {/if}
    {:else if state === 'unplayable'}
      <p>{$t(entry.file.view === 'video' ? 'messaging.files.notPlayable' : 'messaging.files.soundNotPlayable')}</p>
      {@render line(entry)}
    {/if}
  </div>
{/snippet}

<div class="files">
  {#if media.length > 1}
    <div class="tiles">
      {#each media.slice(0, MAX_TILES) as entry, position (entry.index)}
        {@const { file, index, src } = entry}
        {@const more = position === MAX_TILES - 1 ? media.length - MAX_TILES : 0}
        <div class="tile" data-box={index}>
          <!-- A video tile loads nothing, so only that the file is gone is said on it. -->
          {#if states[index] && (file.view === 'image' || states[index] === 'gone')}
            <!-- The large view, which the number opens, offers "Try again" for this file. -->
            {@render notice(entry, false, more === 0)}
            {#if more > 0}
              <button type="button" class="btn btn-sm retry" aria-label={moreLabel(file.name)} onclick={(e) => view(e, position)}>+{more}</button>
            {/if}
          {:else}
            <button
              type="button"
              class="open"
              data-file={index}
              aria-label={more > 0 ? moreLabel(file.name) : undefined}
              onclick={(e) => view(e, position)}
            >
              {#if file.view === 'image'}
                <img {src} alt={file.name} loading="lazy" decoding="async" onerror={() => void failedToLoad(index, false)} />
              {:else if more === 0}
                <!-- With a number on it the tile says nothing else: both would stand on each other. -->
                <span class="tile-video">
                  <Icon name="video" size={24} />
                  <span class="file-name">{file.name}</span>
                </span>
              {/if}
              {#if more > 0}<span class="more" aria-hidden="true">+{more}</span>{/if}
            </button>
          {/if}
        </div>
      {/each}
    </div>
  {:else if media[0]}
    {@const entry = media[0]}
    {@const { file, index, src } = entry}
    {#if file.view === 'image'}
      <div class="box" data-box={index}>
        {#if states[index]}
          <!-- The place of the picture stays as it was; what is said lies over it. -->
          <div class="photo" style:--ratio={ratioOf(file, RATIO)} style:--natural="{file.width ?? WIDTH}px"></div>
          <div class="over" style:--ratio={ratioOf(file, RATIO)} style:--natural="{file.width ?? WIDTH}px">
            {@render notice(entry)}
          </div>
        {:else}
          <button
            type="button"
            class="photo"
            style:--ratio={ratioOf(file, RATIO)}
            style:--natural="{file.width ?? WIDTH}px"
            data-file={index}
            onclick={(e) => view(e, 0)}
          >
            <img {src} alt={file.name} loading="lazy" decoding="async" onerror={() => void failedToLoad(index, false)} />
          </button>
        {/if}
      </div>
    {:else}
      <div class="box" data-box={index}>
        <div class="video" style:--ratio={ratioOf(file, VIDEO_RATIO)}>
          {#if states[index]}
            {@render notice(entry)}
          {:else}
            <!-- svelte-ignore a11y_media_has_caption (a file of the chat has no text track) -->
            <video {src} controls preload="none" playsinline data-file={index} onerror={() => void failedToLoad(index, true)}></video>
          {/if}
        </div>
        <!-- The download line of a video that cannot be played names it already. -->
        {#if states[index] !== 'unplayable'}
          <p class="caption">
            <span class="file-name">{file.name}</span>
            {#if file.size !== undefined}<span class="file-size mono">{fileSize(file.size)}</span>{/if}
          </p>
        {/if}
      </div>
    {/if}
  {/if}

  {#each others as entry (entry.index)}
    {@const { file, index, src } = entry}
    {#if file.view === 'audio'}
      <div class="box sound" data-box={index}>
        {#if states[index] !== 'unplayable'}
          <p class="caption">
            <span class="file-name">{file.name}</span>
            {#if file.size !== undefined}<span class="file-size mono">{fileSize(file.size)}</span>{/if}
          </p>
        {/if}
        {#if states[index]}
          {@render notice(entry)}
        {:else}
          <audio {src} controls preload="none" data-file={index} onerror={() => void failedToLoad(index, true)}></audio>
        {/if}
      </div>
    {:else if file.view === 'download'}
      <div class="box" data-box={index}>
        {#if states[index]}
          {@render notice(entry)}
        {:else}
          {@render line(entry)}
        {/if}
      </div>
    {:else}
      <p class="unavailable">{$t('messaging.files.gone')}</p>
    {/if}
  {/each}

  {#if text}<div class="files-text">{text}</div>{/if}
</div>

<PhotoDialog items={media} bind:at={viewed} {states} {notice} onfail={(index, player) => void failedToLoad(index, player)} ondownload={(e, index) => void download(e, index)} />

<style>
  /* Styles here and not utility classes: a build may not scan module files for those. */
  .files {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    justify-items: start;
    gap: 8px;
    margin-top: 4px;
  }
  .box {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    justify-items: start;
    gap: 4px;
    width: 100%;
    min-width: 0;
  }
  button {
    cursor: pointer;
  }
  button:focus-visible,
  a:focus-visible,
  .notice:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  /* The space is held by the proportions, before and whatever loads into it. */
  .photo {
    position: relative;
    width: min(100%, var(--natural), calc(360px * var(--ratio)));
    aspect-ratio: var(--ratio);
    min-width: 44px;
    min-height: 44px;
    max-height: 360px;
  }
  button.photo {
    padding: 0;
    border: 0;
  }
  button.photo,
  div.photo {
    border-radius: var(--r-sm);
    background: var(--surface-2);
  }
  /* As high as the place of the picture and at least as wide; a narrow place is widened for the sentence. */
  .over {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    width: max(min(100%, var(--natural), calc(360px * var(--ratio))), min(100%, 22rem));
  }
  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border-radius: var(--r-sm);
  }
  .photo img {
    object-fit: contain;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    width: min(100%, 360px);
  }
  .tile {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-content: center;
    justify-items: center;
    aspect-ratio: 1;
    min-width: 0;
    border-radius: var(--r-sm);
    background: var(--surface-2);
  }
  .tile .open {
    position: absolute;
    inset: 0;
    padding: 0;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--ink);
  }
  .tile img {
    object-fit: cover;
  }
  .tile-video {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 100%;
    padding: 8px;
    font-size: 12px;
  }
  .tile-video .file-name {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
  .more {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    border-radius: var(--r-sm);
    background: var(--scrim);
    color: #fff;
    font-size: 22px;
    font-weight: 700;
  }
  .video {
    position: relative;
    display: grid;
    width: min(100%, 480px, calc(360px * var(--ratio)));
    min-width: min(100%, 12rem);
    aspect-ratio: var(--ratio);
    max-height: 360px;
  }
  video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border-radius: var(--r-sm);
    background: var(--surface-2);
  }
  .sound {
    width: min(100%, 360px);
  }
  audio {
    width: 100%;
  }
  /* Native players are light unless told otherwise. */
  :global(.dark) audio,
  :global(.dark) video {
    color-scheme: dark;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: var(--touch-target-min);
    max-width: 100%;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    color: var(--ink);
    font-size: 13px;
    text-align: left;
    text-decoration: none;
  }
  .line :global(svg) {
    flex-shrink: 0;
  }
  .file-name {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .file-size {
    flex-shrink: 0;
    color: var(--ink-muted);
    font-size: 11px;
    white-space: nowrap;
  }
  .caption {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    max-width: 100%;
    margin: 0;
    color: var(--ink-2);
    font-size: 12.5px;
  }
  .notice {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
    padding: 8px;
    border-radius: var(--r-sm);
    color: var(--ink-muted);
    font-size: 12.5px;
    text-align: center;
    overflow-wrap: anywhere;
  }
  .notice p,
  .unavailable {
    margin: 0;
  }
  /* Outside a box of its own it stands at the edge, like the line it replaces. */
  .box > .notice {
    align-items: flex-start;
    padding-inline: 0;
    text-align: left;
  }
  .unavailable {
    color: var(--ink-muted);
    font-size: 12.5px;
    font-style: italic;
  }
  /* A portrait video has a narrow box: a long name keeps to three lines of its download. */
  .video .notice .file-name {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }
  /* In a box of its own proportions the sentence fills it. */
  .over .notice,
  .video .notice {
    width: 100%;
    background: var(--surface-2);
  }
  /* A picture can be very low: the sentence and the button stand side by side where there is room. */
  .over .notice {
    flex-flow: row wrap;
    align-content: center;
    column-gap: 8px;
    padding-block: 0;
  }
  .over .notice p {
    flex: 1 1 5rem;
    min-width: 0;
    max-width: max-content;
  }
  .retry {
    min-height: var(--touch-target-min);
    min-width: var(--touch-target-min);
  }
  .files-text {
    max-width: 100%;
    color: var(--ink-2);
    font-size: 13.5px;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
