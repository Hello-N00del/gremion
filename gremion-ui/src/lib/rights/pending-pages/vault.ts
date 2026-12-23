// Pages of the `vault` module that declare a minRole and do not carry a `right` yet (user management, U5).
// The vault manifest is not registered in this tree (modules/disabled.json holds it back), so its `vault` page is not
// a page of the registry and nothing is listed. The unit that registers it (U9b) gives the page its right in the same commit;
// listing it here before it exists would fail the "every pending page exists" check.
export const PENDING_PAGES: readonly string[] = []
