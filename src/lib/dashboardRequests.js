// Publish each dashboard section as it settles rather than blocking on the slowest section.
function startDashboardRequests(requests, onSection, timeoutMs = 8000) {
  const controller = new AbortController();
  const pending = new Set(Object.keys(requests));
  if (!pending.size) return () => {};
  const settle = (section, status, data) => {
    if (!pending.delete(section)) return;
    if (!pending.size) clearTimeout(timer);
    onSection(section, status, data);
  };
  const cancel = () => {
    pending.clear();
    clearTimeout(timer);
    controller.abort();
  };
  const timer = setTimeout(() => {
    for (const section of pending) settle(section, 'error');
    controller.abort();
  }, timeoutMs);

  for (const [section, request] of Object.entries(requests)) {
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) return request(controller.signal);
    }).then(
      data => settle(section, 'ready', data),
      () => settle(section, 'error'),
    );
  }
  return cancel;
}

module.exports = { startDashboardRequests };
