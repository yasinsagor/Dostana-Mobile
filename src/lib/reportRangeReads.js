const DAY_MS = 86400000;
function recentReportWindows(from, to) {
  const first = Date.parse(from + 'T00:00:00Z');
  const last = Date.parse(to + 'T00:00:00Z');
  const span = (last - first) / DAY_MS + 1;
  if (!Number.isInteger(span) || span <= 7 || span > 31) return [{ from, to }];
  const iso = time => new Date(time).toISOString().slice(0, 10);
  const windows = [];
  for (let end = last; end >= first; end -= 7 * DAY_MS) {
    windows.push({ from: iso(Math.max(first, end - 6 * DAY_MS)), to: iso(end) });
  }
  return windows;
}

async function fetchReportWindows(read, from, to, signal, onProgress) {
  const windows = recentReportWindows(from, to);
  if (windows.length === 1) return read(from, to, signal);
  const received = new Map(), failed = new Map();
  let next = 0;
  async function worker() {
    while (!signal.aborted && next < windows.length) {
      const index = next++;
      const range = windows[index];
      try {
        try {
          received.set(index, await read(range.from, range.to, signal));
        } catch (error) {
          if (signal.aborted || !/^(08|53|57|PGRST00)/.test(String(error?.code || '')) && error?.code) throw error;
          received.set(index, await read(range.from, range.to, signal));
        }
        if (!signal.aborted) {
          const rows = windows.flatMap((_, i) => received.get(i) || []);
          onProgress(rows, received.size, windows.length);
        }
      } catch (error) { failed.set(index, error); }
    }
  }
  await Promise.all([worker(), worker()]);
  if (signal.aborted) throw new Error('Report request cancelled');
  if (failed.size) throw failed.values().next().value;
  return windows.flatMap((_, i) => received.get(i) || []);
}
module.exports = { recentReportWindows, fetchReportWindows };
