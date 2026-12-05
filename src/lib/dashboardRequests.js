// Temporary failures and timeouts get one background retry per section.
function isTransientDashboardError(error) {
  const code = String(error?.code || '');
  const status = Number(error?.status || 0);
  return status === 408 || status === 429 || status >= 500
    || /^(08|53|57)/.test(code) || ['PGRST000', 'PGRST001', 'PGRST002', 'PGRST003'].includes(code)
    || (!code && !status);
}

function startDashboardRequests(requests, onSection, { timeoutMs = 30000, retryDelayMs = 900, retries = 1 } = {}) {
  let cancelled = false;
  const cancelSections = new Set();

  for (const [section, request] of Object.entries(requests)) {
    let secondAttemptTimer, cancelAttempt;
    const run = attempt => {
      if (cancelled) return;
      const controller = new AbortController();
      let settled = false;
      cancelAttempt = () => {
        settled = true;
        clearTimeout(deadline);
        controller.abort();
      };
      const settle = (status, data, canRetry) => {
        if (settled || cancelled) return;
        settled = true;
        clearTimeout(deadline);
        if (status === 'error' && canRetry && attempt < retries) {
          secondAttemptTimer = setTimeout(() => run(attempt + 1), retryDelayMs);
        } else {
          onSection(section, status, data);
        }
      };
      const deadline = setTimeout(() => {
        settle('error', undefined, true);
        controller.abort();
      }, timeoutMs);

      Promise.resolve().then(() => {
        if (!controller.signal.aborted) return request(controller.signal);
      }).then(
        data => settle('ready', data),
        error => settle('error', undefined, isTransientDashboardError(error)),
      );
    };
    cancelSections.add(() => {
      clearTimeout(secondAttemptTimer);
      cancelAttempt?.();
    });
    run(0);
  }
  return () => {
    cancelled = true;
    for (const cancel of cancelSections) cancel();
  };
}

module.exports = { startDashboardRequests };
