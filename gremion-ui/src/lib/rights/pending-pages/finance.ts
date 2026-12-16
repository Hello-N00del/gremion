// Pages of the `finance` module that declare a minRole and do not carry a `right` yet (user management, U5).
// The page-rights coverage test aggregates these arrays: a page with a minRole either carries its right or is listed here,
// and a listed page that carries its right (or no longer exists) fails the test, so the list only shrinks.
// The unit that converts them: U16 / F3 (the finance manifest is not part of this tree). It removes the page from this array in the same commit that adds the right.
export const PENDING_PAGES: readonly string[] = []
