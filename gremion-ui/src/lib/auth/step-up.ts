// gremion-ui/src/lib/auth/step-up.ts
// Pure Level-of-Assurance helpers. Provider-agnostic + clock-injected so they
// are deterministically testable (matches the project's clock-injection pattern).

export const LOA = { PASSWORD: 1, STEP_UP: 2 } as const;

// Mirrors the realm acr.loa.map. Accepts both the named acr values and the
// numeric strings Keycloak may return; unknown/absent → 0.
export const ACR_TO_LOA: Readonly<Record<string, number>> = { loa1: 1, loa2: 2, '1': 1, '2': 2 };

export function acrToLoa(acr: string | null | undefined): number {
  if (!acr) return 0;
  return ACR_TO_LOA[acr] ?? 0;
}

export interface StepUpSubject { loa: number; authTime: number /* epoch seconds */ }
export type StepUpDecision = { ok: true } | { ok: false; requiredLoa: number; reason: 'loa' | 'stale' };

export function evaluateStepUp(
  subject: StepUpSubject,
  requiredLoa: number,
  opts: { nowMs: number; freshnessSeconds: number },
): StepUpDecision {
  if (requiredLoa <= LOA.PASSWORD) return { ok: true };
  if (subject.loa < requiredLoa) return { ok: false, requiredLoa, reason: 'loa' };
  const ageSeconds = opts.nowMs / 1000 - subject.authTime;
  if (ageSeconds > opts.freshnessSeconds) return { ok: false, requiredLoa, reason: 'stale' };
  return { ok: true };
}

/** How far into the future a sign-in time may lie (Keycloak's clock and ours). */
const CLOCK_SKEW_SECONDS = 60;

export type RecentSignInDecision = { ok: true } | { ok: false; reason: 'stale' | 'missing' };

/** Has the person signed in (again) just now? A sign-in inside the window counts, and so does a fresh level-2 step-up. */
export function evaluateRecentSignIn(
  subject: StepUpSubject & { signInAt?: number },
  opts: { nowMs: number; freshnessSeconds: number },
): RecentSignInDecision {
  const at = Number.isFinite(subject.signInAt) ? subject.signInAt : undefined;
  if (at !== undefined) {
    const ageSeconds = opts.nowMs / 1000 - at;
    if (ageSeconds <= opts.freshnessSeconds && ageSeconds >= -CLOCK_SKEW_SECONDS) return { ok: true };
  }
  // a level-2 step-up counts only with both its level and its time
  if (subject.loa >= LOA.STEP_UP && Number.isFinite(subject.authTime) && evaluateStepUp(subject, LOA.STEP_UP, opts).ok) return { ok: true };
  return { ok: false, reason: at === undefined ? 'missing' : 'stale' };
}
