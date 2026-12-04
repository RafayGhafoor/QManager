// =============================================================================
// startVisibleInterval — poll only while the tab is visible
// =============================================================================
// A hidden tab reads nothing (known-issues 15): the device has two small cores,
// several polled endpoints read AT or shell out, and nobody is looking. While
// visible, `fn` runs once at once and then every `ms`; going hidden stops the
// timer; coming back runs `fn` once at once (the answer aged while away) and
// resumes the cadence.
//
// Calls never overlap: a tick that lands while the previous call is still in
// flight is skipped, so a slow CGI (uhttpd allows 3 concurrent scripts) cannot
// pile requests up behind itself.
//
// Call it inside a useEffect and return its result as the cleanup:
//   useEffect(() => startVisibleInterval(fetchData, 10_000), [fetchData]);
// =============================================================================

export function startVisibleInterval(
  fn: () => unknown,
  ms: number,
): () => void {
  let id: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;
  let stopped = false;

  const run = () => {
    if (inFlight || stopped) return;
    inFlight = true;
    let result: unknown;
    try {
      result = fn();
    } catch {
      inFlight = false;
      return;
    }
    Promise.resolve(result).then(
      () => {
        inFlight = false;
      },
      () => {
        inFlight = false;
      },
    );
  };

  const start = () => {
    if (id === null) id = setInterval(run, ms);
  };
  const stop = () => {
    if (id !== null) {
      clearInterval(id);
      id = null;
    }
  };
  const onVisibility = () => {
    if (document.visibilityState === "visible") {
      run();
      start();
    } else {
      stop();
    }
  };

  if (document.visibilityState === "visible") {
    run();
    start();
  }
  document.addEventListener("visibilitychange", onVisibility);

  return () => {
    stopped = true;
    stop();
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
