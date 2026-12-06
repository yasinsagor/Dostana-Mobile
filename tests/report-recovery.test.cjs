const assert = require('node:assert/strict');
const test = require('node:test');
const { recentReportWindows, fetchReportWindows } = require('../src/lib/reportRangeReads');
const { startDashboardRequests } = require('../src/lib/dashboardRequests');

test('November is split into contiguous ranges with no November data lost or December included', () => {
  assert.deepEqual(recentReportWindows('2026-11-01','2026-11-30'), [
    {from:'2026-11-24',to:'2026-11-30'},
    {from:'2026-11-17',to:'2026-11-23'},
    {from:'2026-11-10',to:'2026-11-16'},
    {from:'2026-11-03',to:'2026-11-09'},
    {from:'2026-11-01',to:'2026-11-02'},
  ]);
});

test('a responsive week displays while another is delayed and retried', async () => {
  const controller = new AbortController();
  const updates = [];
  let release, failures = 0, progress;
  const first = new Promise(resolve => { progress = resolve; });
  const slow = new Promise(resolve => { release = resolve; });
  const result = fetchReportWindows(async (from, to) => {
    if (from === '2026-11-10') {
      if (failures++ === 0) throw {code:'57014'};
      return slow;
    }
    return [{date:to}];
  }, '2026-11-10','2026-11-23', controller.signal, (...event) => {
    updates.push(event); progress();
  });
  await first;
  assert.deepEqual(updates[0], [[{date:'2026-11-23'}],1,2]);
  release([{date:'2026-11-16'}]);
  assert.deepEqual(await result,[{date:'2026-11-23'},{date:'2026-11-16'}]);
  assert.deepEqual(updates.at(-1), [[{date:'2026-11-23'},{date:'2026-11-16'}],2,2]);
});

test('a SPEC timeout never blocks completed daily rows', async () => {
  let delivered;
  const dailyDelivered = new Promise(resolve => { delivered = resolve; });
  const cancel = startDashboardRequests({
    daily: async () => [{date:'2026-11-30'}],
    spec: () => new Promise(() => {}),
  }, (section, status, rows) => {
    if (section === 'daily') delivered([status,rows]);
  });
  assert.deepEqual(await dailyDelivered, ['ready',[{date:'2026-11-30'}]]);
  cancel();
});
