/**
 * Pins the submit throttler bucket low for THIS spec file only. It must be
 * the FIRST import of the spec that needs it: the `@Throttle` decorators
 * evaluate `throttlingConfig()` at import time, reading `process.env`
 * directly. Vitest gives every spec file a fresh module registry, so the
 * other e2e files keep the `.env` default untouched.
 *
 * The limit must exceed the total POST count of any single customer in the
 * errors spec (the terminal-conflict tests repeat POSTs on purpose), while
 * staying low enough that a short sequential burst actually trips it.
 */
process.env.THROTTLE_SUBMIT_PER_MIN = '10'
