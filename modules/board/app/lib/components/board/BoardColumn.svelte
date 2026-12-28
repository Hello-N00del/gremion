<script lang="ts">
  import { t } from '$lib/i18n'
  import { dndzone, setAriaStrings } from 'svelte-dnd-action'
  import { browser } from '$app/environment'
  import { invalidateAll } from '$app/navigation'
  import Icon from '$lib/components/ui/Icon.svelte'
  import Card from './Card.svelte'
  import type { CardView } from './types'
  import { dragAnnouncements } from './dnd-announcements'

  let {
    boardId,
    stack,
    cards,
    onopen,
  }: { boardId: string; stack: { id: string; name: string }; cards: CardView[]; onopen?: (card: CardView) => void } =
    $props()

  // Screen readers hear the drag and drop in the person's language. The library keeps these texts for the whole
  // document, so they are set in the browser only; the language is fixed for a loaded document.
  if (browser) setAriaStrings(dragAnnouncements($t))

  // A card's status IS the stack it sits in; the terminal stacks get the
  // struck-through / "Erledigt" treatment (matches the v6 prototype).
  const done = $derived(stack.name === 'Erledigt' || stack.name === 'Veröffentlicht')

  // Local drag state seeded from the (filtered) prop. The parent reloads via
  // invalidateAll after a successful PATCH, which reseeds this list.
  let items = $state<CardView[]>([])
  $effect(() => {
    items = [...cards]
  })

  // The zone fills an empty stack, judged on the cards the server sent (a card dragged over it adds a shadow
  // item to `items`, and a zone that shrank under the pointer would let go of it). The hint speaks only where
  // that zone is also empty of local items: while a card is in flight the two lists can disagree (a shadow
  // item over an empty stack, the only card lifted out of a full one) and the hint then stays away.
  const fills = $derived(cards.length === 0)
  const showHint = $derived(fills && items.length === 0)

  let composing = $state(false)
  let draft = $state('')

  // On drop, persist each card's new { stackId, order } in this column.
  // Optimistic single-writer model: PATCH per card (the plan's contract).
  async function onFinalize(e: CustomEvent) {
    items = e.detail.items
    try {
      const results = await Promise.all(
        items.map((c, i) =>
          fetch(`/api/board/${boardId}/cards`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cardId: c.id, stackId: stack.id, order: i }),
          }),
        ),
      )
      if (results.some((res) => !res.ok)) {
        alert($t('board.orderCouldNotBe'))
      }
    } catch {
      alert($t('board.orderCouldNotBe'))
    }
    // Reseed from the server in all cases: on success this reconciles the
    // parent's derived counts/filters with the persisted order; on failure it
    // snaps the column back to the server's truth instead of leaving a desync.
    await invalidateAll()
  }

  async function addCard() {
    const title = draft.trim()
    if (!title) {
      composing = false
      return
    }
    let res: Response
    try {
      res = await fetch(`/api/board/${boardId}/cards`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stackId: stack.id, title }),
      })
    } catch {
      alert($t('board.cardCouldNotBe'))
      return
    }
    if (!res.ok) {
      // Keep the typed title + open composer so the input is not lost on failure.
      alert($t('board.cardCouldNotBe'))
      return
    }
    draft = ''
    composing = false
    await invalidateAll()
  }

  function onComposeKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      addCard()
    } else if (e.key === 'Escape') {
      composing = false
      draft = ''
    }
  }
</script>

<section class="deck-stack">
  <div class="deck-stack-head">
    <span class="t">{stack.name}</span>
    <span class="c">{items.length}</span>
  </div>
  <!-- An empty stack's drop zone fills the stack (`fill`). The hint sits beside the zone, not in it: the
       zone's children are its items. -->
  <div class="deck-list-wrap" class:fill={fills}>
    <div
      class="deck-list"
      use:dndzone={{ items, flipDurationMs: 120 }}
      onconsider={(e) => (items = e.detail.items)}
      onfinalize={onFinalize}
    >
      {#each items as c (c.id)}
        <Card card={c} {done} {onopen} />
      {/each}
    </div>
    {#if showHint}
      <div class="deck-empty-hint" aria-hidden="true">{$t('board.dragCardHere')}</div>
    {/if}
  </div>

  {#if composing}
    <div class="deck-compose">
      <!-- svelte-ignore a11y_autofocus -->
      <textarea
        bind:value={draft}
        placeholder={$t('board.cardTitle')}
        aria-label={$t('board.titleNewCard', { name: stack.name })}
        rows="2"
        autofocus onkeydown={onComposeKey}></textarea>
      <div class="deck-compose-actions">
        <button class="btn btn-primary btn-sm" onclick={addCard}>{$t('elections.add')}</button>
        <button class="btn btn-ghost btn-sm" onclick={() => { composing = false; draft = '' }}>{$t('members.new.cancel')}</button>
      </div>
    </div>
  {:else}
    <button class="deck-add" aria-label={$t('board.addCard', { name: stack.name })} onclick={() => (composing = true)}><Icon name="plus" size={13} /> {$t('board.card')}</button>
  {/if}
</section>
