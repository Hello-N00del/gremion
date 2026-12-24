<script lang="ts">
  // A password field with a button that shows and hides the text (issue 222). The text is hidden again when
  // the surrounding form is submitted.
  import { flushSync } from 'svelte'
  import type { HTMLInputAttributes } from 'svelte/elements'
  import { t } from '$lib/i18n'
  import { cn } from '$lib/utils'
  import Icon from '../Icon.svelte'
  import Input from './input.svelte'

  interface Props extends Omit<HTMLInputAttributes, 'type' | 'value'> {
    value?: string
    class?: string
  }

  const uid = $props.id()
  let { id = uid, value = $bindable(), class: className = '', disabled, ...restProps }: Props = $props()

  let wrapper = $state<HTMLDivElement>()
  let revealed = $state(false)
  const field = () => wrapper!.querySelector('input')!

  $effect(() => {
    const input = field()
    const form = input.form
    const hide = () => {
      // At once: a native submit leaves the page before Svelte applies the state.
      input.type = 'password'
      revealed = false
    }
    form?.addEventListener('submit', hide)
    return () => form?.removeEventListener('submit', hide)
  })

  function toggle() {
    const input = field()
    const { selectionStart, selectionEnd, selectionDirection } = input
    flushSync(() => (revealed = !revealed))
    // Lay the field out in its new type first: up to Chromium 149 a selection set before that is dropped at the
    // next frame, and the cursor lands at the start.
    void input.offsetWidth
    input.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined)
  }
</script>

<div bind:this={wrapper} class="relative">
  <!-- Shown as text, a password must not be spell-checked, capitalised or corrected. Edge's own eye is
       hidden so that there is one button. -->
  <Input
    spellcheck={false}
    autocapitalize="off"
    autocorrect="off"
    {...restProps}
    {id}
    {disabled}
    bind:value
    type={revealed ? 'text' : 'password'}
    class={cn(className, 'pr-12 [&::-ms-reveal]:hidden')}
  />
  <!-- mousedown is cancelled so that a click or tap leaves focus and cursor in the field. -->
  <button
    type="button"
    class="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-md text-ink-muted hover:text-ink focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-50"
    aria-controls={id}
    aria-label={revealed ? $t('common.hidePassword') : $t('common.showPassword')}
    {disabled}
    onmousedown={(event) => event.preventDefault()}
    onclick={toggle}
  >
    {#if revealed}
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
        <line x1="1" y1="1" x2="23" y2="23" />
      </svg>
    {:else}
      <Icon name="eye" />
    {/if}
  </button>
</div>
