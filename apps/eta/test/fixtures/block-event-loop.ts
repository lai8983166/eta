/** Preloaded: the process does nothing else for four seconds, a little after it started. */
setTimeout(() => {
  const until = performance.now() + 4000;
  while (performance.now() < until);
}, 4000);
