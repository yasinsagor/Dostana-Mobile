const BUSINESS_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit',
});

function businessDay(daysAgo = 0, now = new Date()) {
  const parts = Object.fromEntries(BUSINESS_DATE.formatToParts(now).map(({ type, value }) => [type, value]));
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day - daysAgo)).toISOString().slice(0, 10);
}

function reportMonthRange(monthsAgo = 0, now = new Date()) {
  const [year, month] = businessDay(0, now).split('-').map(Number);
  const target = month - 1 - monthsAgo;
  return {
    from: new Date(Date.UTC(year, target, 1)).toISOString().slice(0, 10),
    to: new Date(Date.UTC(year, target + 1, 0)).toISOString().slice(0, 10),
  };
}

function rowsInReportRange(rows, { from, to }) {
  return (rows || []).filter(({ date }) => date >= from && date <= to);
}

function describeReportRange({ from, to }) {
  if (from && to) return from === to ? from : `${from} to ${to}`;
  return '';
}

// A slow response from an earlier selection must not replace the current one.
function createReportRequestGuard() {
  let generation = 0;
  return {
    start() {
      const current = ++generation;
      return () => current === generation;
    },
    cancel() { generation += 1; },
  };
}

module.exports = {
  businessDay, reportMonthRange, rowsInReportRange, describeReportRange, createReportRequestGuard,
};
