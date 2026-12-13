// A planted tidier for the pool's tests: a tidyJob that never ends and reports nothing, so only the pool's limits
// stop it (its CPU timer, or its wall timeout).

export function tidyJob(): never {
  for (;;) { /* busy */ }
}
