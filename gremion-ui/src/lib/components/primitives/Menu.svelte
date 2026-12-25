<script lang="ts">
  // primitives/Menu: the WAI-ARIA APG menu button, as a thin Bits UI wrapper
  // (TRD-413, TASK-082). Bits UI supplies aria-haspopup=menu/aria-expanded on
  // the button, role=menu/menuitem, focus on the first item when opened from
  // the keyboard, roving focus with the arrow keys, Home/End, typeahead,
  // Enter/Space activation, Escape and focus return to the button. The
  // wrapper styles with component-tier tokens only (primitives.css). Every
  // string is a prop.
  import type { Snippet } from 'svelte'
  import { DropdownMenu } from 'bits-ui'
  import './primitives.css'
  import type { MenuEntry } from './types'

  interface Props {
    /** The accessible name of the menu button; without `trigger` also its visible text. */
    triggerLabel: string
    items: MenuEntry[]
    /** Open state; bindable. */
    open?: boolean
    /** Shown instead of the text and the arrow, on a square button; `triggerLabel` is then its title too. */
    trigger?: Snippet
  }

  let { triggerLabel, items, open = $bindable(false), trigger }: Props = $props()
</script>

<DropdownMenu.Root bind:open>
  <DropdownMenu.Trigger
    class={trigger ? 'gp-icon-button gp-menu-icon-button' : 'gp-field-control gp-field-button'}
    aria-label={trigger ? triggerLabel : undefined}
    title={trigger ? triggerLabel : undefined}
  >
    {#if trigger}
      {@render trigger()}
    {:else}
      <span>{triggerLabel}</span>
      <svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16">
        <path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" />
      </svg>
    {/if}
  </DropdownMenu.Trigger>
  <DropdownMenu.Portal>
    <!-- The small menu of an icon button opens upwards, as such a button stands at the foot of a view; without
         room there it turns down. It does not lock the page: the lock is released only a moment after the menu
         has gone, and a dialog opened by an entry would keep it. -->
    <DropdownMenu.Content
      class="gp-popover"
      side={trigger ? 'top' : 'bottom'}
      sideOffset={4}
      align="start"
      preventScroll={!trigger}
    >
      {#each items as item (item.id)}
        <DropdownMenu.Item
          class={item.icon ? 'gp-popover-item gp-popover-item-icon' : 'gp-popover-item'}
          textValue={item.label}
          disabled={item.disabled}
          onSelect={item.onSelect}
        >
          {#if item.icon}<span aria-hidden="true">{@render item.icon()}</span>{/if}
          {item.label}
        </DropdownMenu.Item>
      {/each}
    </DropdownMenu.Content>
  </DropdownMenu.Portal>
</DropdownMenu.Root>
