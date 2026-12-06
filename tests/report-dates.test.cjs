const assert = require('node:assert/strict');
const test = require('node:test');
const {
  businessDay, reportMonthRange, rowsInReportRange, createReportRequestGuard,
} = require('../src/lib/reportDates');

test('Last Month is November and only includes Nov 1 through Nov 30', () => {
  for (const day of [1, 6, 30, 31]) {
    const now = new Date(Date.UTC(2026, 11, day, 12));
    assert.deepEqual(reportMonthRange(1, now), { from: '2026-11-01', to: '2026-11-30' });
    assert.deepEqual(reportMonthRange(0, now), { from: '2026-12-01', to: '2026-12-31' });
  }
  const rows = ['2026-10-31', '2026-11-01', '2026-11-30', '2026-12-01'].map(date => ({ date }));
  const lastMonth = reportMonthRange(1, new Date('2026-12-06T00:25:54Z'));
  assert.deepEqual(rowsInReportRange(rows, lastMonth).map(row => row.date), ['2026-11-01','2026-11-30']);
});

test('month boundaries follow Warsaw time, including the New Year and summer time', () => {
  assert.deepEqual(reportMonthRange(1, new Date('2026-12-31T23:10:00Z')), { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(businessDay(0, new Date('2026-06-30T22:03:00Z')), '2026-07-01');
  assert.equal(businessDay(1, new Date('2026-06-30T22:03:00Z')), '2026-06-30');
});

test('Last Month handles short and leap February even on March 31', () => {
  assert.deepEqual(reportMonthRange(1, new Date('2027-03-31T11:00:00Z')), { from: '2027-02-01', to: '2027-02-28' });
  assert.deepEqual(reportMonthRange(1, new Date('2028-03-31T11:00:00Z')), { from: '2028-02-01', to: '2028-02-29' });
});

test('a late December response cannot overwrite November after switching', async () => {
  const request = createReportRequestGuard();
  let resolveDecember;
  const december = new Promise(resolve => { resolveDecember = resolve; });
  let rendered;
  const run = async result => {
    const current = request.start();
    const rows = await result;
    if (current()) rendered = rows;
  };
  const initialLoad = run(december);
  await run([{ date: '2026-11-30' }]);
  resolveDecember([{ date: '2026-12-05' }]);
  await initialLoad;
  assert.deepEqual(rendered, [{ date: '2026-11-30' }]);
  const check = request.start();
  request.cancel();
  assert.equal(check(), false);
});
