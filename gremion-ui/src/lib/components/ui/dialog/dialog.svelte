<script lang="ts">
  import { t } from '$lib/i18n'
  import { cn } from '$lib/utils'
  import { modal } from '$lib/actions/modal'
  import { setDialogContext } from './context'

  interface Props {
    open?: boolean
    onClose?: () => void
    class?: string
    /**
     * Accessible name fallback for title-less dialogs. Used when no DialogTitle
     * is rendered; when a title exists it labels the dialog via aria-labelledby.
     */
    'aria-label'?: string
    /**
     * The language of the dialog's content when it differs from the page's (WCAG 3.1.2): a page declared
     * German renders catalogue text in the person's language, so a dialog built from the catalogue passes
     * `lang={$lang}`. Applied to the dialog container, so everything inside is covered.
     */
    lang?: string
    children?: import('svelte').Snippet
  }

  let {
    open = false,
    onClose,
    class: className = '',
    'aria-label': ariaLabel,
    lang,
    children,
  }: Props = $props()

  // Stable per-instance id so DialogTitle can label the container via
  // aria-labelledby. $props.id() is SSR-safe and unique per component instance.
  const titleId = $props.id()
  // DialogTitle calls registerTitle() on mount; until then we fall back to aria-label.
  let hasTitle = $state(false)
  setDialogContext({ titleId, registerTitle: () => (hasTitle = true) })

  // The second click of a double click on what opened the dialog lands on the backdrop: it closes nothing.
  function closeByBackdrop(event: MouseEvent) {
    if (event.detail <= 1) onClose?.()
  }

  function handleKeydown(event: KeyboardEvent) {
    // stopPropagation: prevents keyboard events from leaking to parent handlers
    // Required due to known event leak in shadcn-svelte v4 Dialog (issue #10152)
    event.stopPropagation()
    if (event.key === 'Escape') onClose?.()
  }
</script>

{#if open}
  <button
    type="button"
    aria-label={$t('board.closeDialog')}
    class="fixed inset-0 z-40 bg-scrim backdrop-blur-xs border-0 cursor-default w-full"
    onclick={closeByBackdrop}
    tabindex="-1"
  ></button>
  <div
    role="dialog"
    aria-modal="true"
    aria-labelledby={hasTitle ? titleId : undefined}
    aria-label={hasTitle ? undefined : ariaLabel}
    {lang}
    tabindex="-1"
    use:modal
    class={cn(
      'fixed left-[50%] top-[50%] z-50 grid grid-cols-1 max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border border-border bg-surface p-6 shadow-[var(--sh-3)] duration-200 sm:rounded-lg',
      // Centred on the whole screen, so each axis gives up twice the larger of its two safe-area insets.
      // dvh, not vh: on phones vh is taller than the visible page.
      'w-[calc(100%_-_2*max(env(safe-area-inset-left,0px),env(safe-area-inset-right,0px)))]',
      'max-h-[calc(100dvh_-_2rem_-_2*max(env(safe-area-inset-top,0px),env(safe-area-inset-bottom,0px)))]',
      'overflow-y-auto overscroll-contain',
      className
    )}
    onkeydown={handleKeydown}
  >
    {@render children?.()}
  </div>
{/if}
