// The second sign-in of one form. The first time the server asks for it, the form is kept and the browser leaves; back again,
// a second demand is only shown (with a button to go once more), so an unconfirmed return never turns into a loop.
import { keepDraft, leaveForStepUp, takeDraft } from './rights-client'

export class StepUpGate<T extends object> {
  /** the server asked again after the person came back */
  missing = $state(false)
  private returned = false
  private last: T | null = null

  constructor(
    private readonly name: () => string,
    private readonly returnTo: () => string,
  ) {}

  /** The draft that waits for this form, if any (call once, when the page is in the browser). */
  restore(): { value: T; afterStepUp: boolean } | null {
    const kept = takeDraft<T>(this.name())
    if (kept) this.returned = kept.afterStepUp
    return kept
  }

  required(draft: T): void {
    this.last = draft
    if (this.returned) {
      this.missing = true
      return
    }
    this.again()
  }

  again(): void {
    if (this.last) keepDraft(this.name(), this.last)
    leaveForStepUp(this.returnTo())
  }

  passed(): void {
    this.returned = false
    this.missing = false
  }
}
