import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  ActivityIndicator, RefreshControl, Modal, TextInput,
  Alert, KeyboardAvoidingView, Platform, Share,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system';
import { useAuth } from '../../hooks/useAuth';
import { supabase, fetchDailyReports, fetchCashflowReports, fetchSpecOrders, fetchAllDailyReports, updateDailyReport, updateCashflowReport, deleteCashflowReport } from '../../lib/supabase';
import { COLORS } from '../../constants';
import { FALLBACK_PRODUCTS } from '../../lib/products';
import { businessDay, reportMonthRange, rowsInReportRange, describeReportRange, createReportRequestGuard } from '../../lib/reportDates';

/* ─── helpers ───────────────────────────────────────────────── */
const NAME_KEYS = ['name','Name','kategoria','category','description','title','label','purpose','cel','kat','typ'];
const AMOUNT_KEYS = ['amount','Amount','kwota','value','sum','total','val'];
const SKIP_AS_NAME = new Set(['id','date','branch','created_at','custom','isCustom','type','flag','checked','selected','enabled']);

function parseExp(raw) {
  if (!raw) return [];
  let arr = raw;
  if (typeof arr === 'string') { try { arr = JSON.parse(arr); } catch { return []; } }
  if (!Array.isArray(arr)) {
    if (arr && typeof arr === 'object') {
      // stored as {Warzywa: 218, Gaz: 546} key-value map
      return Object.entries(arr)
        .filter(([k]) => !SKIP_AS_NAME.has(k))
        .map(([k, v]) => ({ name: k, amount: Number(v) || 0 }))
        .filter(e => e.amount > 0);
    }
    return [];
  }
  return arr.map((e, idx) => {
    if (typeof e !== 'object' || e === null) return null;
    // try recognised name fields
    let name = '';
    for (const k of NAME_KEYS) {
      if (e[k] && typeof e[k] === 'string' && e[k].trim() && !SKIP_AS_NAME.has(e[k])) {
        name = e[k].trim();
        break;
      }
    }
    // try recognised amount fields
    let amount = 0;
    for (const k of AMOUNT_KEYS) {
      if (e[k] !== undefined && e[k] !== null) { amount = Number(e[k]) || 0; if (amount) break; }
    }
    // last resort: look for a numeric value among other keys
    if (!amount) {
      for (const k of Object.keys(e)) {
        if (!SKIP_AS_NAME.has(k) && !NAME_KEYS.includes(k)) {
          const v = Number(e[k]);
          if (v > 0) { amount = v; break; }
        }
      }
    }
    return { name: name || `Expense ${idx + 1}`, amount };
  }).filter(Boolean).filter(e => e.amount > 0);
}
function pad(n) { return String(n).padStart(2, '0'); }
function fmtK(n) { if (!n && n !== 0) return '0'; return Math.abs(n) >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n)); }
function dayName(iso) { return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(iso).getDay()]; }
function extractItems(items) {
  if (!items) return [];
  if (typeof items === 'string') { try { items = JSON.parse(items); } catch { return []; } }
  return Array.isArray(items) ? items : [];
}
function parseUnitKg(unit) {
  if (!unit) return 1;
  const m = String(unit).match(/(\d+)\s*kg/i);
  return m ? parseInt(m[1]) : (String(unit).toLowerCase() === 'kg' ? 1 : 0);
}
function priceForItem(it) {
  if (it.price && parseFloat(it.price) > 0) return parseFloat(it.price);
  const fp = FALLBACK_PRODUCTS.find(p => p.name === it.name);
  if (fp) return fp.price;
  const nm = (it.name || '').toLowerCase();
  if (nm.includes('kurczak')) return 8;
  if (nm.includes('baran')) return 22;
  return 10;
}
function pct(a, b) { if (!b) return null; return Math.round((a - b) / b * 100); }
function trendArrow(p) {
  if (p === null) return { arrow: '—', color: '#aaa' };
  if (p > 0) return { arrow: `↑${p}%`, color: COLORS.primary };
  if (p < 0) return { arrow: `↓${Math.abs(p)}%`, color: COLORS.danger };
  return { arrow: '=', color: '#aaa' };
}
const DELIVERY_KEYS = ['wolt', 'glovo', 'uber_eats', 'bolt', 'pyszne'];
const DELIVERY_LABELS = { wolt: 'Wolt', glovo: 'Glovo', uber_eats: 'Uber', bolt: 'Bolt', pyszne: 'Pyszne' };
function canonicalWorkerName(worker) {
  const cleaned = String(worker?.name || 'Unassigned').trim().replace(/\s+/g, ' ');
  return cleaned.split(' ').map(part => part ? part[0].toLocaleUpperCase() + part.slice(1).toLocaleLowerCase() : '').join(' ');
}

function SafeMyDataFallback({ branch, error, onRetry, compactOnly = false }) {
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(true);
  const [tab, setTab] = useState('Summary');
  const [specRows, setSpecRows] = useState([]);
  const [viewPeriod, setViewPeriod] = useState('this');
  const [viewFrom, setViewFrom] = useState('');
  const [viewTo, setViewTo] = useState('');
  useEffect(() => {
    let active = true;
    const to = businessDay();
    fetchDailyReports(branch, '2020-01-01', to)
      .then(data => { if (active) setRows(data || []); })
      .catch(() => {})
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [branch]);

  useEffect(() => {
    if (!compactOnly || tab !== 'SPEC' || specRows.length > 0) return;
    let active = true;
    fetchSpecOrders(branch).then(data => { if (active) setSpecRows(data || []); }).catch(() => {});
    return () => { active = false; };
  }, [compactOnly, tab, branch, specRows.length]);

  const currentRange = reportMonthRange();
  const previousRange = reportMonthRange(1);
  const activeRange = viewPeriod === 'last' ? previousRange : viewPeriod === 'custom'
    ? { from: viewFrom || '2020-01-01', to: viewTo || new Date().toISOString().slice(0, 10) }
    : currentRange;
  const visibleRows = rowsInReportRange(rows, activeRange);
  const visibleSpec = rowsInReportRange(specRows, activeRange).slice(0, 20);
  const revenue = visibleRows.reduce((sum, row) => sum + Number(row.total_revenue || row.utarg || 0), 0);
  const expensesTotal = visibleRows.reduce((sum, row) => sum + Number(row.total_expenses || 0), 0);
  const hoursTotal = visibleRows.reduce((sum, row) => sum + Number(row.working_hours || 0), 0);
  const staff = {};
  visibleRows.forEach(row => {
    const workers = Array.isArray(row.worker_hours) ? row.worker_hours : [];
    workers.forEach(worker => {
      const name = canonicalWorkerName(worker);
      staff[name] = (staff[name] || 0) + Number(worker?.hours || 0);
    });
  });

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#F4F6F8' }}>
      <View style={{ backgroundColor: '#fff', padding: 18, borderBottomWidth: 1, borderBottomColor: '#EEE' }}>
        <Text style={{ fontSize: 20, fontWeight: '900', color: '#222' }}>📊 {branch}</Text>
        <Text style={{ marginTop: 4, color: '#777' }}>{describeReportRange(activeRange)}</Text>
      </View>
      {compactOnly ? <InnerTabBar active={tab} onPress={setTab} /> : null}
      {compactOnly ? <View style={{ backgroundColor: '#fff', paddingHorizontal: 12, paddingVertical: 9 }}><View style={{ flexDirection: 'row', gap: 7 }}>{[['this','This Month'],['last','Last Month'],['custom','Custom']].map(([key,label]) => <TouchableOpacity key={key} onPress={() => setViewPeriod(key)} style={{ flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: 'center', backgroundColor: viewPeriod === key ? COLORS.primary : '#F1F3F4' }}><Text style={{ fontSize: 11, fontWeight: '800', color: viewPeriod === key ? '#fff' : '#555' }}>{label}</Text></TouchableOpacity>)}</View>{viewPeriod === 'custom' ? <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}><TextInput style={{ flex: 1, borderWidth: 1, borderColor: '#DDD', borderRadius: 8, padding: 8 }} value={viewFrom} onChangeText={setViewFrom} placeholder="YYYY-MM-DD" /><TextInput style={{ flex: 1, borderWidth: 1, borderColor: '#DDD', borderRadius: 8, padding: 8 }} value={viewTo} onChangeText={setViewTo} placeholder="YYYY-MM-DD" /></View> : null}</View> : null}
      {busy ? <ActivityIndicator size="large" color={COLORS.primary} style={{ marginTop: 40 }} /> : (
        <ScrollView contentContainerStyle={{ padding: 14 }}>
          {!compactOnly ? (
            <View style={{ backgroundColor: '#FFF3E0', borderRadius: 12, padding: 12, marginBottom: 12 }}>
              <Text style={{ color: '#8A4B08', fontWeight: '700' }}>The detailed dashboard hit an unsupported record. Your data is safe and shown below.</Text>
              <TouchableOpacity onPress={onRetry} style={{ marginTop: 10, alignSelf: 'flex-start', backgroundColor: COLORS.primary, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8 }}>
                <Text style={{ color: '#fff', fontWeight: '800' }}>Retry dashboard</Text>
              </TouchableOpacity>
              {error ? <Text style={{ color: '#A33', fontSize: 10, marginTop: 8 }}>{String(error).slice(0, 180)}</Text> : null}
            </View>
          ) : tab === 'Summary' ? (
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
              <StatCard label="Revenue" value={`${fmtK(revenue)} PLN`} />
              <StatCard label="Expenses" value={`${fmtK(expensesTotal)} PLN`} color="#D32F2F" bg="#FFEBEE" />
              <StatCard label="Hours" value={`${fmtK(hoursTotal)}h`} color="#1565C0" bg="#E3F2FD" />
            </View>
          ) : null}
          {compactOnly && tab === 'Summary' ? (
            <SectionCard title="Performance overview"><Text style={{ color: '#555', lineHeight: 24 }}>Average per day: {fmtK(visibleRows.length ? revenue / visibleRows.length : 0)} PLN</Text><Text style={{ color: '#555', lineHeight: 24 }}>Revenue per hour: {fmtK(hoursTotal ? revenue / hoursTotal : 0)} PLN</Text><Text style={{ color: '#555', lineHeight: 24 }}>Balance: {fmtK(revenue - expensesTotal)} PLN</Text></SectionCard>
          ) : null}
          {compactOnly && tab === 'Daily' ? <Text style={{ fontWeight: '800', color: '#555', marginBottom: 8 }}>📋 {visibleRows.length} reports</Text> : null}
          {compactOnly && tab === 'Cash' ? <View style={{ flexDirection: 'row', marginBottom: 8 }}><StatCard label="Expenses" value={`${fmtK(expensesTotal)} PLN`} color="#D32F2F" bg="#FFEBEE" /><StatCard label="Balance" value={`${fmtK(revenue - expensesTotal)} PLN`} /></View> : null}
          {compactOnly && (tab === 'Daily' || tab === 'Cash') ? visibleRows.map(row => {
            const expenses = parseExp(row.cashflow_expenses || row.wydatki);
            if (tab === 'Cash' && expenses.length === 0 && !Number(row.total_expenses || 0)) return null;
            return (
              <View key={row.id || `${row.branch}_${row.date}`} style={{ backgroundColor: '#fff', borderRadius: 12, padding: 13, marginBottom: 8, borderLeftWidth: 4, borderLeftColor: tab === 'Cash' ? '#D32F2F' : COLORS.primary }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontWeight: '800', color: '#333' }}>{row.date}</Text>
                  <Text style={{ fontWeight: '900', color: tab === 'Cash' ? '#D32F2F' : COLORS.primary }}>{fmtK(Number(tab === 'Cash' ? row.total_expenses : (row.total_revenue || row.utarg || 0)))} PLN</Text>
                </View>
                <Text style={{ color: '#666', marginTop: 5 }}>{Number(row.working_hours || 0)}h · expenses {fmtK(Number(row.total_expenses || 0))} PLN</Text>
                {expenses.length > 0 ? <Text style={{ color: '#888', fontSize: 11, marginTop: 3 }}>{expenses.map(item => `${item.name}: ${fmtK(item.amount)}`).join(' · ')}</Text> : null}
              </View>
            );
          }) : null}
          {compactOnly && tab === 'Staff' ? <SectionCard title="Staff hours" color="#1565C0">{Object.entries(staff).sort((a,b) => b[1] - a[1]).map(([name, hours]) => <View key={name} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#EEE' }}><Text style={{ fontWeight: '700', color: '#444' }}>{name}</Text><Text style={{ fontWeight: '900', color: '#1565C0' }}>{fmtK(hours)}h</Text></View>)}</SectionCard> : null}
          {compactOnly && tab === 'SPEC' ? <><Text style={{ fontWeight: '800', color: '#555', marginBottom: 8 }}>📦 {visibleSpec.length} orders</Text>{visibleSpec.map(order => <View key={order.id} style={{ backgroundColor: '#fff', borderRadius: 12, padding: 13, marginBottom: 8, borderLeftWidth: 4, borderLeftColor: '#6A1B9A' }}><Text style={{ fontWeight: '800' }}>{order.date}</Text><Text style={{ color: '#777', marginTop: 4 }}>{extractItems(order.items).length} items</Text></View>)}</> : null}
          {compactOnly && tab === 'Rank' ? <SectionCard title="Branch performance"><Text style={{ fontSize: 28, color: COLORS.primary, fontWeight: '900', textAlign: 'center' }}>{fmtK(revenue)} PLN</Text><Text style={{ color: '#777', textAlign: 'center', marginTop: 5 }}>{branch} · {describeReportRange(activeRange)}</Text></SectionCard> : null}
          {compactOnly && tab === 'Report' ? <SectionCard title="Report summary"><Text style={{ color: '#555', lineHeight: 24 }}>Reports: {visibleRows.length}</Text><Text style={{ color: '#555', lineHeight: 24 }}>Revenue: {fmtK(revenue)} PLN</Text><Text style={{ color: '#555', lineHeight: 24 }}>Expenses: {fmtK(expensesTotal)} PLN</Text><Text style={{ color: '#555', lineHeight: 24 }}>Hours: {fmtK(hoursTotal)}h</Text></SectionCard> : null}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

class MyDataErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, retryKey: 0 };
  }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error('My Data render error', error, info); }
  retry = () => this.setState(state => ({ error: null, retryKey: state.retryKey + 1 }));
  render() {
    if (this.state.error) return <SafeMyDataFallback branch={this.props.branch} error={this.state.error.message} onRetry={this.retry} />;
    return <ManagerMyDataContent key={this.state.retryKey} deferHeavy={this.props.deferHeavy} />;
  }
}

/* ─── mini components ───────────────────────────────────────── */
function StatCard({ label, value, sub, color = COLORS.primary, bg = '#E8F5E9' }) {
  return (
    <View style={[sc.card, { backgroundColor: bg }]}>
      <Text style={[sc.val, { color }]}>{value}</Text>
      <Text style={sc.label}>{label}</Text>
      {sub ? <Text style={[sc.sub, { color }]}>{sub}</Text> : null}
    </View>
  );
}
const sc = StyleSheet.create({
  card: { flex: 1, borderRadius: 12, padding: 12, alignItems: 'center', margin: 3 },
  val: { fontSize: 17, fontWeight: '900', marginBottom: 2, textAlign: 'center' },
  label: { fontSize: 10, color: '#888', textAlign: 'center', fontWeight: '600' },
  sub: { fontSize: 10, fontWeight: '800', marginTop: 2, textAlign: 'center' },
});

function SectionCard({ title, children, color = COLORS.primary }) {
  return (
    <View style={[card.wrap, { borderTopColor: color }]}>
      <Text style={[card.title, { color }]}>{title}</Text>
      {children}
    </View>
  );
}
const card = StyleSheet.create({
  wrap: { backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 10, borderTopWidth: 3, shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2 },
  title: { fontSize: 11, fontWeight: '800', letterSpacing: 1, textTransform: 'uppercase', marginBottom: 12 },
});

/* ─── horizontal scrollable inner tab bar ───────────────────── */
const INNER_TABS = ['Summary', 'Daily', 'Cash', 'SPEC', 'Rank', 'Staff', 'Report'];
function InnerTabBar({ active, onPress }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={itb.scroll} contentContainerStyle={itb.container}>
      {INNER_TABS.map(t => (
        <TouchableOpacity key={t} style={[itb.tab, active === t && itb.active]} onPress={() => onPress(t)} activeOpacity={0.7}>
          <Text style={[itb.txt, active === t && itb.activeTxt]}>{t}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
}
const itb = StyleSheet.create({
  scroll: { backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: '#EEE', flexGrow: 0 },
  container: { flexDirection: 'row', paddingHorizontal: 8 },
  tab: { paddingHorizontal: 16, paddingVertical: 11, borderBottomWidth: 2, borderBottomColor: 'transparent', marginRight: 2 },
  active: { borderBottomColor: COLORS.primary },
  txt: { fontSize: 13, fontWeight: '600', color: '#666' },
  activeTxt: { color: COLORS.primary, fontWeight: '800' },
});

/* ════════════════════════════════════════════════════════════ */
function ManagerMyDataContent({ deferHeavy = false }) {
  const { user } = useAuth();
  const branch = user?.branch || '';
  const [tab, setTab] = useState('Summary');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [expanded, setExpanded] = useState({});
  const [viewPeriod, setViewPeriod] = useState('this');
  const [viewFrom, setViewFrom] = useState('');
  const [viewTo, setViewTo] = useState('');

  /* data */
  const [dailyRows, setDr] = useState([]);
  const [cashRows, setCf] = useState([]);
  const [specRows, setSpec] = useState([]);
  const [drLast, setDrLast] = useState([]);
  const [allDr, setAllDr] = useState([]);
  const [loadedRange, setLoadedRange] = useState('');
  const [failedRange, setFailedRange] = useState('');
  const request = useRef(createReportRequestGuard()).current;
  const [reportDr, setReportDr] = useState([]);
  const [reportCf, setReportCf] = useState([]);

  /* edit modal */
  const [editModal, setEditModal] = useState(null);
  const [saving, setSaving] = useState(false);

  /* report filters */
  const [rPeriod, setRPeriod]   = useState('month');
  const [rFrom,   setRFrom]     = useState('');
  const [rTo,     setRTo]       = useState('');
  const [rSecs,   setRSecs]     = useState({ daily:true, cashflow:true, hours:true, platforms:true, payments:true });
  const [rPlat,   setRPlat]     = useState({ wolt:true, glovo:true, uber_eats:true, bolt:true, pyszne:true });
  const [rPay,    setRPay]      = useState({ cash:true, card:true });
  const [reportText, setReportText] = useState('');
  const [reportReady, setReportReady] = useState(false);

  const { from, to } = reportMonthRange();
  const { from: lfrom, to: lto } = reportMonthRange(1);
  const today = businessDay();
  const activeRange = viewPeriod === 'last' ? { from: lfrom, to: lto } : viewPeriod === 'custom'
    ? { from: viewFrom || '2020-01-01', to: viewTo || today }
    : { from, to };

  const rangeLabel = describeReportRange(activeRange);
  const rangeKey = `${branch}:${rangeLabel}`;
  const periodError = failedRange === rangeKey && loadedRange !== rangeKey;
  const periodLoading = loading || (!periodError && loadedRange !== rangeKey);
  const dr = loadedRange === rangeKey ? rowsInReportRange(dailyRows, activeRange) : [];
  const cf = loadedRange === rangeKey ? rowsInReportRange(cashRows, activeRange) : [];
  const drAll = dr;
  const cfAll = cf;
  const spec = rowsInReportRange(specRows, activeRange).slice(0, 60);

  const load = useCallback(async () => {
    const isCurrent = request.start();
    setFailedRange('');
    try {
      const [daily, cash, specs, previous, all] = await Promise.all([
        fetchDailyReports(branch, activeRange.from, activeRange.to),
        fetchCashflowReports(branch, activeRange.from, activeRange.to),
        deferHeavy ? Promise.resolve([]) : fetchSpecOrders(branch),
        viewPeriod === 'this' ? fetchDailyReports(branch, lfrom, lto).catch(() => []) : Promise.resolve([]),
        deferHeavy ? Promise.resolve([]) : fetchAllDailyReports(activeRange.from, activeRange.to).catch(() => []),
      ]);
      if (!isCurrent()) return;
      setDr(daily || []);
      setCf(cash || []);
      if (!deferHeavy) setSpec(specs || []);
      setDrLast(previous || []);
      setAllDr(all || []);
      setLoadedRange(rangeKey);
    } catch (e) {
      if (isCurrent()) { console.error(e); setFailedRange(rangeKey); }
    } finally {
      if (isCurrent()) { setLoading(false); setRefreshing(false); }
    }
  }, [branch, activeRange.from, activeRange.to, rangeKey, viewPeriod, lfrom, lto, deferHeavy, request]);

  useFocusEffect(useCallback(() => {
    load();
    return () => request.cancel();
  }, [load, request]));

  useEffect(() => {
    if (tab !== 'Report' || reportDr.length > 0) return;
    let active=true;
    Promise.all([fetchDailyReports(branch,'2020-01-01',today),fetchCashflowReports(branch,'2020-01-01',today)])
      .then(([daily,cash])=>{if(active){setReportDr(daily||[]);setReportCf(cash||[]);}}).catch(()=>{});
    return()=>{active=false;};
  },[tab,branch,today,reportDr.length]);

  // Turystyczna has heavier historical records. Load those only when their
  // tab is opened so the normal dashboard can paint first without Android
  // terminating the screen.
  useEffect(() => {
    if (!deferHeavy) return;
    let active = true;
    if ((tab === 'SPEC' || tab === 'Report') && specRows.length === 0) {
      fetchSpecOrders(branch).then(data => { if (active) setSpec(data || []); }).catch(() => {});
    }
    if (tab === 'Rank' && allDr.length === 0) {
      fetchAllDailyReports(from, to).then(data => { if (active) setAllDr(data || []); }).catch(() => {});
    }
    return () => { active = false; };
  }, [tab, deferHeavy, branch, from, to, specRows.length, allDr.length]);

  function toggle(key) { setExpanded(e => ({ ...e, [key]: !e[key] })); }

  /* ── edit / delete ── */
  function openEditDR(record) {
    setEditModal({
      type: 'dr', record,
      fields: {
        total_revenue: String(record.total_revenue || record.revenue || 0),
        working_hours: String(record.working_hours || 0),
        wolt: String(record.wolt || 0),
        glovo: String(record.glovo || 0),
        uber_eats: String(record.uber_eats || 0),
        bolt: String(record.bolt || 0),
        pyszne: String(record.pyszne || 0),
        repos: String(record.repos || 0),
      },
    });
  }

  function openEditCF(record) {
    const exps = parseExp(record.expenses);
    const fields = { total_expenses: String(record.total_expenses || 0) };
    exps.forEach(e => { fields[`exp_${e.name}`] = String(e.amount || 0); });
    setEditModal({ type: 'cf', record, fields, expenses: exps });
  }

  async function saveEdit() {
    if (!editModal) return;
    setSaving(true);
    try {
      const { type, record, fields, expenses } = editModal;
      if (type === 'dr') {
        const updates = {};
        Object.entries(fields).forEach(([k, v]) => { updates[k] = parseFloat(v) || 0; });
        updates.utarg = updates.total_revenue;
        updates.restaumatic = updates.repos;
        delete updates.repos;
        await updateDailyReport(record.id, updates);
      } else {
        const updatedExps = (expenses || []).map(e => ({ ...e, amount: parseFloat(fields[`exp_${e.name}`]) || 0 }));
        await updateCashflowReport(record.id, {
          total_expenses: parseFloat(fields.total_expenses) || 0,
          expenses: updatedExps,
        });
      }
    } catch (e) { Alert.alert('Error', e.message); }
    setSaving(false);
    setEditModal(null);
    load();
  }

  function confirmDelete(type, id) {
    const label = type === 'dr' ? 'daily report' : 'cash flow record';
    Alert.alert(`Delete ${label}?`, 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive', onPress: async () => {
          try {
            if (type === 'dr') await supabase.from('daily_reports').delete().eq('id', id);
            else await deleteCashflowReport(id);
          }
          catch (e) { Alert.alert('Error', e.message); return; }
          load();
        }
      },
    ]);
  }

  /* ── report generation ── */
  function resolveRange() {
    if (rPeriod === 'today')     return { f: today, t: today };
    if (rPeriod === 'week')      return { f: businessDay(6), t: today };
    if (rPeriod === 'month')     return { f: from, t: to };
    if (rPeriod === 'lastMonth') return { f: lfrom, t: lto };
    return { f: rFrom || from, t: rTo || today };
  }

  function col(str, w) { return String(str).padEnd(w).slice(0, w); }
  function rgt(str, w) { return String(str).padStart(w).slice(-w); }
  function line(char='─', n=42) { return char.repeat(n); }
  function fmtDate(iso) { if(!iso) return ''; const [y,m,d]=iso.split('-'); return `${d}.${m}.${y.slice(2)}`; }

  function buildReport() {
    const { f, t } = resolveRange();
    const filtDr = (reportDr.length?reportDr:drAll).filter(r => r.date >= f && r.date <= t);
    const filtCf = (reportCf.length?reportCf:cfAll).filter(r => r.date >= f && r.date <= t);
    const filtSpec = rowsInReportRange(specRows, { from: f, to: t });

    const lines = [];
    lines.push(`DOSTANA KEBAB — ${branch}`);
    lines.push(`📊 Report: ${fmtDate(f)} → ${fmtDate(t)}`);
    lines.push(`Generated: ${fmtDate(today)}`);
    lines.push(line('═'));

    /* ── DAILY SALES ── */
    if (rSecs.daily && filtDr.length > 0) {
      const totalRev = filtDr.reduce((s,r)=>s+(r.total_revenue||r.revenue||0),0);
      const totalDeliv = filtDr.reduce((s,r)=>s+DELIVERY_KEYS.reduce((d,k)=>d+(r[k]||0),0),0);
      const totalCard = filtDr.reduce((s,r)=>s+(r.card||r.karta||0),0);
      const totalCash = filtDr.reduce((s,r)=>s+(r.cash||r.gotowka||0),0);
      lines.push('');
      lines.push('📋 DAILY SALES');
      lines.push(line());
      lines.push(`Total Revenue : ${fmtK(totalRev)} PLN`);
      lines.push(`Days Reported : ${filtDr.length}`);
      lines.push(`Daily Average : ${fmtK(filtDr.length>0?Math.round(totalRev/filtDr.length):0)} PLN`);
      lines.push('');
      lines.push(`${col('DATE',9)}${rgt('REVENUE',9)}${rgt('CASH',7)}${rgt('CARD',7)}${rgt('DELIV',7)}${rgt('HRS',5)}`);
      lines.push(line('─', 44));
      [...filtDr].sort((a,b)=>a.date.localeCompare(b.date)).forEach(r => {
        const rv = r.total_revenue||r.revenue||0;
        const cash = r.cash||r.gotowka||0;
        const card = r.card||r.karta||0;
        const deliv = DELIVERY_KEYS.reduce((d,k)=>d+(r[k]||0),0);
        const hrs = r.working_hours||0;
        lines.push(`${col(fmtDate(r.date),9)}${rgt(fmtK(rv),9)}${rgt(fmtK(cash),7)}${rgt(fmtK(card),7)}${rgt(fmtK(deliv),7)}${rgt(hrs+'h',5)}`);
      });
      lines.push(line('─', 44));
      lines.push(`${col('TOTAL',9)}${rgt(fmtK(totalRev),9)}${rgt(fmtK(totalCash),7)}${rgt(fmtK(totalCard),7)}${rgt(fmtK(totalDeliv),7)}`);
    }

    /* ── PAYMENT METHODS ── */
    if (rSecs.payments && filtDr.length > 0) {
      const totalRev = filtDr.reduce((s,r)=>s+(r.total_revenue||r.revenue||0),0);
      lines.push('');
      lines.push('💳 PAYMENT METHODS');
      lines.push(line());
      const methods = [
        { k:'cash',  lbl:'Cash',  val: filtDr.reduce((s,r)=>s+(r.cash||r.gotowka||0),0) },
        { k:'card',  lbl:'Card',  val: filtDr.reduce((s,r)=>s+(r.card||r.karta||0),0) },
      ];
      methods.filter(m=>rPay[m.k]).forEach(m => {
        const pct = totalRev>0?Math.round(m.val/totalRev*100):0;
        lines.push(`${col(m.lbl,10)} ${rgt(fmtK(m.val),9)} PLN  (${pct}%)`);
      });
      lines.push('');
      lines.push(`${col('DATE',9)}${rgt('CASH',9)}${rgt('CARD',9)}${rgt('ONLINE',9)}`);
      lines.push(line('─', 36));
      [...filtDr].sort((a,b)=>a.date.localeCompare(b.date)).forEach(r => {
        const online = DELIVERY_KEYS.reduce((sum,key)=>sum+Number(r[key]||0),0);
        lines.push(`${col(fmtDate(r.date),9)}${rgt(fmtK(r.cash||0),9)}${rgt(fmtK(r.card||0),9)}${rgt(fmtK(online),9)}`);
      });
    }

    /* ── PLATFORMS ── */
    if (rSecs.platforms && filtDr.length > 0) {
      const totalRev = filtDr.reduce((s,r)=>s+(r.total_revenue||r.revenue||0),0);
      lines.push('');
      lines.push('🛵 ONLINE PLATFORMS');
      lines.push(line());
      DELIVERY_KEYS.filter(k=>rPlat[k]).forEach(k => {
        const val = filtDr.reduce((s,r)=>s+(r[k]||0),0);
        if (val === 0) return;
        const pct = totalRev>0?Math.round(val/totalRev*100):0;
        lines.push(`${col(DELIVERY_LABELS[k],10)} ${rgt(fmtK(val),9)} PLN  (${pct}%)`);
      });
      const totalDeliv = DELIVERY_KEYS.filter(k=>rPlat[k]).reduce((s,k)=>s+filtDr.reduce((d,r)=>d+(r[k]||0),0),0);
      const pctD = totalRev>0?Math.round(totalDeliv/totalRev*100):0;
      lines.push(line('─', 44));
      lines.push(`${col('TOTAL',10)} ${rgt(fmtK(totalDeliv),9)} PLN  (${pctD}%)`);
    }

    /* ── CASH FLOW ── */
    if (rSecs.cashflow && filtCf.length > 0) {
      const totalExp = filtCf.reduce((s,r)=>s+(r.total_expenses||0),0);
      lines.push('');
      lines.push('💰 CASH FLOW');
      lines.push(line());
      lines.push(`Total Expenses: ${fmtK(totalExp)} PLN  (${filtCf.length} days)`);
      lines.push('');
      // category totals across period
      const catMap = {};
      filtCf.forEach(r => {
        (parseExp(r.expenses)).forEach(e => {
          catMap[e.name] = (catMap[e.name]||0) + parseFloat(e.amount||0);
        });
      });
      Object.entries(catMap).sort((a,b)=>b[1]-a[1]).forEach(([cat,val]) => {
        const pct = totalExp>0?Math.round(val/totalExp*100):0;
        lines.push(`${col(cat,14)} ${rgt(fmtK(val),8)} PLN  (${pct}%)`);
      });
      lines.push('');
      lines.push(`${col('DATE',9)}${rgt('TOTAL',9)}  CATEGORIES`);
      lines.push(line('─', 44));
      [...filtCf].sort((a,b)=>a.date.localeCompare(b.date)).forEach(r => {
        const exps = parseExp(r.expenses);
        const cats = exps.slice(0,3).map(e=>`${e.name}:${fmtK(e.amount)}`).join(' ');
        lines.push(`${col(fmtDate(r.date),9)}${rgt(fmtK(r.total_expenses||0),9)}  ${cats}`);
      });
    }

    /* ── HOURS ── */
    if (rSecs.hours && filtDr.length > 0) {
      const totalHrs = filtDr.reduce((s,r)=>s+(r.working_hours||0),0);
      const totalRev = filtDr.reduce((s,r)=>s+(r.total_revenue||r.revenue||0),0);
      const revPerHr = totalHrs>0?Math.round(totalRev/totalHrs):0;
      lines.push('');
      lines.push('⏱ WORKING HOURS');
      lines.push(line());
      lines.push(`Total Hours   : ${totalHrs}h`);
      lines.push(`Revenue/Hour  : ${fmtK(revPerHr)} PLN`);
      lines.push(`Est. Labor    : ${fmtK(totalHrs*22)} PLN  (22 PLN/hr)`);
      const people = {};
      filtDr.forEach(r => (Array.isArray(r.worker_hours)?r.worker_hours:[]).forEach(w => { const name=canonicalWorkerName(w); people[name]=(people[name]||0)+Number(w.hours||0); }));
      lines.push('');
      lines.push('EMPLOYEE TOTALS');
      Object.entries(people).sort((a,b)=>b[1]-a[1]).forEach(([name,hours]) => lines.push(`${col(name,22)} ${rgt(hours+'h',8)}`));
      lines.push('');
      lines.push(`${col('DATE',9)}${col('EMPLOYEE',18)}${rgt('HOURS',7)}`);
      lines.push(line('─', 34));
      [...filtDr].sort((a,b)=>a.date.localeCompare(b.date)).forEach(r => {
        const workers=Array.isArray(r.worker_hours)?r.worker_hours:[];
        if (workers.length===0) lines.push(`${col(fmtDate(r.date),9)}${col('Unassigned',18)}${rgt((r.working_hours||0)+'h',7)}`);
        workers.forEach((worker,index)=>lines.push(`${col(index===0?fmtDate(r.date):'',9)}${col(worker.name||'Unassigned',18)}${rgt(Number(worker.hours||0)+'h',7)}`));
      });
    }

    lines.push('');
    lines.push(line('═'));
    lines.push('Dostana Management App');
    return lines.join('\n');
  }

  function generateReport() {
    const { f, t } = resolveRange();
    if (!f || !t) { Alert.alert('Date Error', 'Please enter valid from/to dates.'); return; }
    const text = buildReport();
    setReportText(text);
    setReportReady(true);
  }

  async function shareText() {
    try {
      await Share.share({ message: reportText, title: `Dostana Report — ${branch}` });
    } catch (e) { Alert.alert('Share failed', e.message); }
  }

  function buildCSV() {
    const { f, t } = resolveRange();
    const filtDr = [...(reportDr.length?reportDr:drAll).filter(r => r.date >= f && r.date <= t)].sort((a,b)=>a.date.localeCompare(b.date));
    const filtCf = [...(reportCf.length?reportCf:cfAll).filter(r => r.date >= f && r.date <= t)].sort((a,b)=>a.date.localeCompare(b.date));
    const drMap  = Object.fromEntries(filtDr.map(r => [r.date, r]));
    const q = v => `"${String(v??'').replace(/"/g,'""')}"`;
    const line = arr => arr.map(q).join(',');
    const rows = [];

    /* ── Daily Report ── */
    if (rSecs.daily && filtDr.length > 0) {
      let tSale=0, tGot=0, tKar=0, tOnl=0, tWyd=0;
      rows.push(line(['DAILY REPORT','','','','','']));
      rows.push(line(['Date','Total Sale','Gotówka','Karta','Online','Wydatki']));
      filtDr.forEach(r => {
        const sale = r.total_revenue||r.revenue||0;
        const got  = r.cash||r.gotowka||0;
        const kar  = r.card||r.karta||0;
        const onl  = DELIVERY_KEYS.reduce((s,k)=>s+(r[k]||0),0);
        const cf   = filtCf.find(c=>c.date===r.date);
        const wyd  = cf ? (cf.total_expenses||cf.total||0) : 0;
        tSale+=sale; tGot+=got; tKar+=kar; tOnl+=onl; tWyd+=wyd;
        rows.push(line([fmtDate(r.date), sale, got, kar, onl, wyd]));
      });
      rows.push(line(['TOTAL', tSale, tGot, tKar, tOnl, tWyd]));
      rows.push('');
    }

    /* ── Cash Flow Report ── */
    if (rSecs.cashflow && filtCf.length > 0) {
      let tInc=0, tExp=0;
      rows.push(line(['CASH FLOW REPORT','','','']));
      rows.push(line(['Date','Income','Purpose of Expenses','Amount']));
      filtCf.forEach(r => {
        const inc  = drMap[r.date] ? (drMap[r.date].cash_revenue||drMap[r.date].cash||drMap[r.date].gotowka||0) : 0;
        const exps = parseExp(r.expenses);
        tInc += inc;
        if (exps.length === 0) {
          const tot = r.total_expenses||r.total||0;
          tExp += tot;
          rows.push(line([fmtDate(r.date), inc, '—', tot]));
        } else {
          exps.forEach((e, i) => {
            const amt = e.amount||0;
            tExp += amt;
            rows.push(line([i===0 ? fmtDate(r.date) : '', i===0 ? inc : '', e.name||'', amt]));
          });
        }
      });
      const balance = tInc - tExp;
      rows.push('');
      rows.push(line(['Total Income', tInc, '', '']));
      rows.push(line(['Total Expenses', tExp, '', '']));
      rows.push(line(['Balance', balance, '', '']));
      rows.push('');
    }

    /* ── Hours Report ── */
    if (rSecs.hours && filtDr.length > 0) {
      let tHrs = 0;
      rows.push(line(['HOURS REPORT','']));
      rows.push(line(['Date','Daily Hours']));
      filtDr.forEach(r => {
        const h = r.working_hours||0;
        tHrs += h;
        rows.push(line([fmtDate(r.date), h]));
      });
      rows.push(line(['TOTAL', tHrs]));
      rows.push('');
    }

    return rows.join('\n');
  }

  function buildPDFHtml() {
    const { f, t } = resolveRange();
    const filtDr = [...(reportDr.length?reportDr:drAll).filter(r => r.date >= f && r.date <= t)].sort((a,b)=>a.date.localeCompare(b.date));
    const filtCf = [...(reportCf.length?reportCf:cfAll).filter(r => r.date >= f && r.date <= t)].sort((a,b)=>a.date.localeCompare(b.date));
    const drMap  = Object.fromEntries(filtDr.map(r => [r.date, r]));
    const totalRev = filtDr.reduce((s,r)=>s+(r.total_revenue||r.revenue||0),0);
    const totalExp = filtCf.reduce((s,r)=>s+(r.total_expenses||r.total||0),0);
    const totalHrs = filtDr.reduce((s,r)=>s+(r.working_hours||0),0);
    const balance  = totalRev - totalExp;

    const css = `
      body{font-family:Arial,sans-serif;margin:30px;color:#222;font-size:12px}
      h1{color:#2E7D32;font-size:18px;margin-bottom:2px}
      .meta{color:#888;font-size:11px;margin-bottom:18px}
      h2{font-size:13px;margin:28px 0 8px;padding-bottom:4px;border-bottom:2px solid #2E7D32;color:#2E7D32}
      table{width:100%;border-collapse:collapse;margin-bottom:10px}
      th{background:#2E7D32;color:#fff;padding:7px 9px;text-align:left;font-size:11px}
      td{padding:6px 9px;border-bottom:1px solid #EEEEEE;font-size:11px}
      tr:nth-child(even) td{background:#F9F9F9}
      .total-row td{background:#E8F5E9;font-weight:bold;font-size:12px}
      .total-row.red td{background:#FFEBEE;color:#C62828}
      .total-row.bal td{background:#E3F2FD;color:#1565C0;font-size:13px}
      .summary{display:flex;gap:10px;margin-bottom:20px}
      .sc{flex:1;background:#F4F6F8;border-radius:8px;padding:10px;text-align:center}
      .sc .v{font-size:16px;font-weight:bold;color:#2E7D32}
      .sc .v.red{color:#C62828}
      .sc .v.blue{color:#1565C0}
      .sc .l{font-size:10px;color:#888;margin-top:3px}
    `;

    let html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css}</style></head><body>`;
    html += `<h1>Dostana Kebab — ${branch}</h1>`;
    html += `<div class="meta">Okres: ${fmtDate(f)} → ${fmtDate(t)} &nbsp;|&nbsp; Wygenerowano: ${fmtDate(today)}</div>`;
    html += `<div class="summary">
      <div class="sc"><div class="v">${fmtK(totalRev)} PLN</div><div class="l">Total Revenue</div></div>
      <div class="sc"><div class="v red">${fmtK(totalExp)} PLN</div><div class="l">Total Expenses</div></div>
      <div class="sc"><div class="v ${balance>=0?'':'red'}">${fmtK(balance)} PLN</div><div class="l">Balance</div></div>
      <div class="sc"><div class="v">${totalHrs}h</div><div class="l">Total Hours</div></div>
    </div>`;

    /* ── Daily Report table ── */
    if (rSecs.daily && filtDr.length > 0) {
      let tSale=0,tGot=0,tKar=0,tOnl=0,tWyd=0;
      const dataRows = filtDr.map(r => {
        const sale = r.total_revenue||r.revenue||0;
        const got  = r.cash||r.gotowka||0;
        const kar  = r.card||r.karta||0;
        const onl  = DELIVERY_KEYS.reduce((s,k)=>s+(r[k]||0),0);
        const cf   = filtCf.find(c=>c.date===r.date);
        const wyd  = cf ? (cf.total_expenses||cf.total||0) : 0;
        tSale+=sale; tGot+=got; tKar+=kar; tOnl+=onl; tWyd+=wyd;
        return `<tr><td>${fmtDate(r.date)}</td><td>${fmtK(sale)} PLN</td><td>${fmtK(got)} PLN</td><td>${fmtK(kar)} PLN</td><td>${fmtK(onl)} PLN</td><td>${fmtK(wyd)} PLN</td></tr>`;
      }).join('');
      html += `<h2>📅 Daily Report</h2>
        <table>
          <thead><tr><th>Date</th><th>Total Sale</th><th>Gotówka</th><th>Karta</th><th>Online</th><th>Wydatki</th></tr></thead>
          <tbody>${dataRows}
          <tr class="total-row"><td>TOTAL</td><td>${fmtK(tSale)} PLN</td><td>${fmtK(tGot)} PLN</td><td>${fmtK(tKar)} PLN</td><td>${fmtK(tOnl)} PLN</td><td>${fmtK(tWyd)} PLN</td></tr>
          </tbody>
        </table>`;
    }

    if (rSecs.payments && filtDr.length > 0) {
      const paymentRows = filtDr.map(r => `<tr><td>${fmtDate(r.date)}</td><td>${fmtK(Number(r.cash||0))} PLN</td><td>${fmtK(Number(r.card||0))} PLN</td><td>${fmtK(DELIVERY_KEYS.reduce((sum,key)=>sum+Number(r[key]||0),0))} PLN</td></tr>`).join('');
      html += `<h2>💳 Payments by Day</h2><table><thead><tr><th>Date</th><th>Cash</th><th>Card</th><th>Online</th></tr></thead><tbody>${paymentRows}</tbody></table>`;
    }

    /* ── Cash Flow table ── */
    if (rSecs.cashflow && filtCf.length > 0) {
      let tInc=0, tExp2=0;
      const dataRows = filtCf.map(r => {
        const inc  = drMap[r.date] ? (drMap[r.date].cash_revenue||drMap[r.date].cash||drMap[r.date].gotowka||0) : 0;
        const exps = parseExp(r.expenses);
        tInc += inc;
        if (exps.length === 0) {
          const tot = r.total_expenses||r.total||0; tExp2+=tot;
          return `<tr><td>${fmtDate(r.date)}</td><td>${fmtK(inc)} PLN</td><td>—</td><td>${fmtK(tot)} PLN</td></tr>`;
        }
        return exps.map((e,i) => {
          const amt = e.amount||0; tExp2+=amt;
          return `<tr><td>${i===0?fmtDate(r.date):''}</td><td>${i===0?fmtK(inc)+' PLN':''}</td><td>${e.name||''}</td><td>${fmtK(amt)} PLN</td></tr>`;
        }).join('');
      }).join('');
      const bal2 = tInc - tExp2;
      html += `<h2>💰 Cash Flow Report</h2>
        <table>
          <thead><tr><th>Date</th><th>Income</th><th>Purpose of Expenses</th><th>Amount</th></tr></thead>
          <tbody>${dataRows}
          <tr class="total-row"><td colspan="3">Total Income</td><td>${fmtK(tInc)} PLN</td></tr>
          <tr class="total-row red"><td colspan="3">Total Expenses</td><td>${fmtK(tExp2)} PLN</td></tr>
          <tr class="total-row bal"><td colspan="3">Balance</td><td>${fmtK(bal2)} PLN</td></tr>
          </tbody>
        </table>`;
    }

    /* ── Hours table ── */
    if (rSecs.hours && filtDr.length > 0) {
      let tH = 0;
      const people = {};
      const dataRows = filtDr.map(r => {
        const workers=Array.isArray(r.worker_hours)?r.worker_hours:[];
        if (workers.length===0) { const h=Number(r.working_hours||0); tH+=h; people.Unassigned=(people.Unassigned||0)+h; return `<tr><td>${fmtDate(r.date)}</td><td>Unassigned</td><td>${h}h</td></tr>`; }
        return workers.map((worker,index)=>{ const h=Number(worker.hours||0); tH+=h; const name=worker.name||'Unassigned'; people[name]=(people[name]||0)+h; return `<tr><td>${index===0?fmtDate(r.date):''}</td><td>${name}</td><td>${h}h</td></tr>`; }).join('');
      }).join('');
      const personRows=Object.entries(people).sort((a,b)=>b[1]-a[1]).map(([name,hours])=>`<tr><td>${name}</td><td>${hours}h</td></tr>`).join('');
      html += `<h2>⏱ Hours Report</h2>
        <table><thead><tr><th>Employee</th><th>Total Hours</th></tr></thead><tbody>${personRows}<tr class="total-row"><td>TOTAL</td><td>${tH}h</td></tr></tbody></table>
        <h2>Hours by Day</h2>
        <table>
          <thead><tr><th>Date</th><th>Employee</th><th>Hours</th></tr></thead>
          <tbody>${dataRows}
          </tbody>
        </table>`;
    }

    html += '</body></html>';
    return html;
  }

  async function exportCSV() {
    try {
      const csv = buildCSV();
      const { f, t } = resolveRange();
      const fileName = `dostana_${branch}_${f}_${t}.csv`.replace(/\s/g,'_');
      const path = FileSystem.cacheDirectory + fileName;
      await FileSystem.writeAsStringAsync(path, csv, { encoding: FileSystem.EncodingType.UTF8 });
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(path, { mimeType: 'text/csv', dialogTitle: 'Export CSV', UTI: 'public.comma-separated-values-text' });
      } else {
        Alert.alert('Sharing not available', 'Cannot share files on this device.');
      }
    } catch (e) { Alert.alert('CSV Export Failed', e.message); }
  }

  async function exportPDF() {
    try {
      const html = buildPDFHtml();
      const { uri } = await Print.printToFileAsync({ html, base64: false });
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(uri, { mimeType: 'application/pdf', dialogTitle: 'Export PDF', UTI: 'com.adobe.pdf' });
      } else {
        await Print.printAsync({ uri });
      }
    } catch (e) { Alert.alert('PDF Export Failed', e.message); }
  }

  /* ── derived (Summary tab) ── */
  const rev = dr.reduce((s, r) => s + (r.total_revenue || r.revenue || 0), 0);
  const revLast = drLast.reduce((s, r) => s + (r.total_revenue || r.revenue || 0), 0);
  const totalCF = cf.reduce((s, r) => s + (r.total_expenses || 0), 0);
  const totalHours = dr.reduce((s, r) => s + (r.working_hours || 0), 0);
  const revPct = pct(rev, revLast);
  const revPerHr = totalHours > 0 ? Math.round(rev / totalHours) : 0;
  const avgDay = dr.length > 0 ? Math.round(rev / dr.length) : 0;
  const bestDay = dr.reduce((best, r) => { const v = r.total_revenue || r.revenue || 0; return v > (best?.val || 0) ? { val: v, date: r.date } : best; }, null);
  const deliveryRev = dr.reduce((s, r) => s + DELIVERY_KEYS.reduce((d, k) => d + (r[k] || 0), 0), 0);
  const delivPct = rev > 0 ? Math.round(deliveryRev / rev * 100) : 0;
  const target = revLast > 0 ? Math.round(revLast * 1.05) : null;
  const targetPct = target && rev > 0 ? Math.min(100, Math.round(rev / target * 100)) : null;
  const staffTotals = {};
  dr.forEach(report => {
    const workers = Array.isArray(report.worker_hours) ? report.worker_hours : [];
    workers.forEach(worker => {
      const name = canonicalWorkerName(worker);
      staffTotals[name] = (staffTotals[name] || 0) + Number(worker?.hours || 0);
    });
  });

  let chickenKg = 0, lambKg = 0, specCost = 0;
  spec.forEach(o => {
    extractItems(o.items).forEach(it => {
      const qty = parseFloat(it.qty || 0);
      const kgPerUnit = parseUnitKg(it.unit);
      const nm = (it.name || '').toLowerCase();
      if (nm.includes('kurczak')) chickenKg += qty * (kgPerUnit || 1);
      else if (nm.includes('baran')) lambKg += qty * (kgPerUnit || 1);
      specCost += qty * (it.price || 0);
    });
  });
  const foodCostPct = rev > 0 && specCost > 0 ? (specCost / rev * 100).toFixed(1) : null;
  const inneTotal = cf.reduce((s, r) => { const exps = parseExp(r.expenses); return s + exps.filter(e => e.name === 'Inne').reduce((x, e) => x + parseFloat(e.amount || 0), 0); }, 0);
  const innePct = totalCF > 0 ? Math.round(inneTotal / totalCF * 100) : 0;

  const warnings = [];
  if (delivPct > 40) warnings.push({ icon: '🚚', txt: `High delivery: ${delivPct}% of revenue (target <40%)` });
  if (totalCF > 0 && totalCF / rev > 0.5) warnings.push({ icon: '💸', txt: `CF expenses ${Math.round(totalCF / rev * 100)}% of revenue — check costs` });
  if (innePct > 20) warnings.push({ icon: '⚠️', txt: `"Inne" is ${innePct}% of expenses — add descriptions` });
  if (foodCostPct && parseFloat(foodCostPct) > 15) warnings.push({ icon: '📦', txt: `Food cost ${foodCostPct}% — reduce SPEC ordering` });
  if (viewPeriod === 'this' && dr.length < Number(today.slice(8)) - 3) warnings.push({ icon: '📋', txt: `Only ${dr.length} reports this month — improve consistency` });

  const last7Hours = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - 6 + i);
    const iso = d.toISOString().slice(0, 10);
    const r = dr.find(x => x.date === iso);
    return { iso, hrs: r?.working_hours || 0, day: dayName(iso) };
  });
  const maxHrs = Math.max(...last7Hours.map(d => d.hrs), 1);

  /* Rank */
  const branchRevMap = {};
  allDr.forEach(r => { const b = r.branch || ''; branchRevMap[b] = (branchRevMap[b] || 0) + (r.total_revenue || r.revenue || 0); });
  const sorted = Object.entries(branchRevMap).sort((a, b) => b[1] - a[1]);
  const myRank = sorted.findIndex(([b]) => b === branch) + 1 || '?';
  const rankCount = sorted.length;
  const rankPercentile = typeof myRank === 'number' && rankCount > 0 ? Math.round((1 - (myRank - 1) / rankCount) * 100) : null;
  const rankReasonParts = [];
  if (typeof myRank === 'number' && myRank === 1) rankReasonParts.push('Your branch is currently leading the chain for this period.');
  else if (typeof myRank === 'number' && myRank <= 3) rankReasonParts.push('Your branch is in the top group for this period.');
  else if (typeof myRank === 'number' && rankCount > 0) rankReasonParts.push(`Your branch is currently #${myRank} out of ${rankCount}.`);
  rankReasonParts.push('Ranking is calculated from submitted branch performance for the selected period. Other branches’ sales amounts are hidden for privacy.');
  if (viewPeriod === 'this' && dr.length < Number(today.slice(8)) - 3) rankReasonParts.push('Submitting reports consistently can help the branch ranking stay accurate.');
  if (revPct !== null && revPct < 0) rankReasonParts.push('Your branch is lower than last month, so growth needs attention.');
  if (delivPct > 40) rankReasonParts.push('Delivery share is high; stronger direct sales may improve performance quality.');
  if (foodCostPct && parseFloat(foodCostPct) > 15) rankReasonParts.push('Food/SPEC cost is above target, so ordering control can improve your score.');
  if (totalCF > 0 && rev > 0 && totalCF / rev > 0.5) rankReasonParts.push('Cash-flow expenses are high compared with your own revenue, so cost control needs attention.');
  if (totalHours > 0 && revPerHr < 120) rankReasonParts.push('Revenue per labour hour is low; scheduling and productivity may need review.');
  const rankExplanation = rankReasonParts.join(' ');
  const { arrow: revArrow, color: arrowColor } = trendArrow(revPct);

  return (
    <SafeAreaView style={s.safe}>
      {/* Header */}
      <View style={s.header}>
        <View>
          <Text style={s.headerTitle}>📊 {branch}</Text>
          <Text style={s.headerSub}>{rangeLabel}</Text>
        </View>
        <View style={[s.rankBadge, { backgroundColor: myRank <= 3 ? '#FFF8E1' : '#F5F5F5' }]}>
          <Text style={[s.rankTxt, { color: myRank <= 3 ? '#E65100' : COLORS.primary }]}>#{myRank}</Text>
          <Text style={s.rankLbl}>in chain</Text>
        </View>
      </View>

      <InnerTabBar active={tab} onPress={setTab} />
      {tab !== 'Rank' && tab !== 'Report' ? <View style={{ backgroundColor: '#fff', paddingHorizontal: 12, paddingVertical: 9 }}>
        <View style={{ flexDirection: 'row', gap: 7 }}>
          {[['this','This Month'],['last','Last Month'],['custom','Custom']].map(([key,label]) => (
            <TouchableOpacity key={key} onPress={() => setViewPeriod(key)} style={{ flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: 'center', backgroundColor: viewPeriod === key ? COLORS.primary : '#F1F3F4' }}>
              <Text style={{ fontSize: 11, fontWeight: '800', color: viewPeriod === key ? '#fff' : '#555' }}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
        {viewPeriod === 'custom' ? <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}><TextInput style={{ flex: 1, borderWidth: 1, borderColor: '#DDD', borderRadius: 8, padding: 8 }} value={viewFrom} onChangeText={setViewFrom} placeholder="YYYY-MM-DD" /><TextInput style={{ flex: 1, borderWidth: 1, borderColor: '#DDD', borderRadius: 8, padding: 8 }} value={viewTo} onChangeText={setViewTo} placeholder="YYYY-MM-DD" /></View> : null}
      </View> : null}

      <ScrollView
        contentContainerStyle={s.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={COLORS.primary} />}
      >

        {(tab !== 'Report' && (periodLoading || periodError)) ? (
          <View style={[s.center, { marginTop: 24 }]}>
            {periodLoading ? <ActivityIndicator size="large" color={COLORS.primary} /> : <Text>Reports unavailable for this period</Text>}
          </View>
        ) : <>
        {/* ══ SUMMARY ══════════════════════════════════════════ */}
        {tab === 'Summary' && (<>

          <SectionCard title="Period Summary" color={COLORS.primary}>
            <View style={{ flexDirection: 'row' }}>
              <StatCard label="Revenue" value={`${fmtK(rev)} PLN`} color={COLORS.primary} bg="#E8F5E9" />
              <StatCard label="CF Expenses" value={`${fmtK(totalCF)} PLN`} color="#D32F2F" bg="#FFEBEE" />
            </View>
            <View style={{ flexDirection: 'row', marginTop: 0 }}>
              <StatCard label="Hours" value={`${totalHours}h`} color="#555" bg="#F5F5F5" />
              <StatCard label="vs Last Month" value={revArrow} color={arrowColor} bg={revPct && revPct > 0 ? '#E8F5E9' : revPct && revPct < 0 ? '#FFEBEE' : '#F5F5F5'} />
            </View>
            {bestDay && <View style={s.infoBox}><Text style={s.infoTxt}>🏆 Best day: {bestDay.date} — {fmtK(bestDay.val)} PLN</Text></View>}
            {target && (
              <View style={{ marginTop: 10 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#555' }}>🎯 Monthly Target</Text>
                  <Text style={{ fontSize: 11, fontWeight: '800', color: COLORS.primary }}>{targetPct}% of {fmtK(target)} PLN</Text>
                </View>
                <View style={s.barWrap}><View style={[s.barFill, { width: `${targetPct}%`, backgroundColor: targetPct >= 100 ? '#2E7D32' : COLORS.primary }]} /></View>
              </View>
            )}
          </SectionCard>

          {warnings.length > 0 && (
            <SectionCard title="⚠️ Warnings" color={COLORS.danger}>
              {warnings.map((w, i) => (
                <View key={i} style={s.warnRow}>
                  <Text style={{ fontSize: 16 }}>{w.icon}</Text>
                  <Text style={s.warnTxt}>{w.txt}</Text>
                </View>
              ))}
            </SectionCard>
          )}

          <SectionCard title="📦 SPEC for this period" color="#6A1B9A">
            <View style={{ flexDirection: 'row' }}>
              <StatCard label="Chicken" value={`${Math.round(chickenKg)}kg`} color="#D32F2F" bg="#FFEBEE" />
              <StatCard label="Lamb" value={`${Math.round(lambKg)}kg`} color="#E65100" bg="#FFF3E0" />
              <StatCard label="Orders" value={String(spec.length)} color="#6A1B9A" bg="#F3E5F5" />
            </View>
            <View style={{ flexDirection: 'row', marginTop: 0 }}>
              <StatCard
                label="Est. Cost"
                value={specCost > 0 ? `${fmtK(specCost)} PLN` : '—'}
                color="#6A1B9A"
                bg="#F3E5F5"
              />
              {foodCostPct && (
                <StatCard
                  label="Food Cost %"
                  value={`${foodCostPct}%`}
                  color={parseFloat(foodCostPct) > 15 ? COLORS.danger : '#6A1B9A'}
                  bg={parseFloat(foodCostPct) > 15 ? '#FFEBEE' : '#F3E5F5'}
                  sub={parseFloat(foodCostPct) > 15 ? '⚠️ High' : '✅ OK'}
                />
              )}
            </View>
            {foodCostPct && (
              <View style={[s.infoBox, { backgroundColor: parseFloat(foodCostPct) > 15 ? '#FFEBEE' : '#F3E5F5', marginTop: 8 }]}>
                <Text style={[s.infoTxt, { color: parseFloat(foodCostPct) > 15 ? COLORS.danger : '#6A1B9A', fontSize: 13, fontWeight: '900' }]}>
                  💰 ~{fmtK(specCost)} PLN estimated food cost this month
                </Text>
                <Text style={[s.infoTxt, { color: parseFloat(foodCostPct) > 15 ? COLORS.danger : '#6A1B9A' }]}>
                  📊 {foodCostPct}% of revenue {parseFloat(foodCostPct) > 15 ? '⚠️ Reduce SPEC ordering' : '✅ Within target'}
                </Text>
              </View>
            )}
          </SectionCard>

          <SectionCard title="👨‍🍳 Hours Efficiency" color="#1565C0">
            <View style={{ flexDirection: 'row' }}>
              <StatCard label="Total Hours" value={`${totalHours}h`} color="#1565C0" bg="#E3F2FD" />
              <StatCard label="Rev / Hour" value={`${fmtK(revPerHr)} PLN`} color="#1565C0" bg="#E3F2FD" />
              <StatCard label="Avg / Day" value={`${fmtK(avgDay)} PLN`} color="#555" bg="#F5F5F5" />
            </View>
            <View style={s.hoursBar}>
              {last7Hours.map((d, i) => {
                const h = maxHrs > 0 ? Math.max(4, (d.hrs / maxHrs) * 70) : 4;
                return (
                  <View key={i} style={s.hourCol}>
                    <Text style={s.hourVal}>{d.hrs > 0 ? d.hrs : ''}</Text>
                    <View style={[s.hourBar, { height: h, backgroundColor: d.hrs > 0 ? '#1565C0' : '#EEE' }]} />
                    <Text style={s.hourDay}>{d.day}</Text>
                  </View>
                );
              })}
            </View>
          </SectionCard>

        </>)}

        {/* ══ DAILY ════════════════════════════════════════════ */}
        {tab === 'Daily' && (<>
          {drAll.length > 0 && (() => {
            const totalRev = drAll.reduce((s, r) => s + (r.total_revenue || r.revenue || 0), 0);
            const totalExp = cfAll.reduce((s, r) => s + (r.total_expenses || r.total || 0), 0);
            const bal = totalRev - totalExp;
            return (
              <View style={s.cfHeader}>
                <View style={s.cfHCell}>
                  <Text style={s.cfHLbl}>Total Revenue</Text>
                  <Text style={[s.cfHVal, { color: COLORS.primary }]}>{fmtK(totalRev)} PLN</Text>
                </View>
                <View style={[s.cfHCell, s.cfHMid]}>
                  <Text style={s.cfHLbl}>Total Expenses</Text>
                  <Text style={[s.cfHVal, { color: COLORS.danger }]}>{fmtK(totalExp)} PLN</Text>
                </View>
                <View style={s.cfHCell}>
                  <Text style={s.cfHLbl}>Balance</Text>
                  <Text style={[s.cfHVal, { color: bal >= 0 ? COLORS.primary : COLORS.danger }]}>
                    {bal >= 0 ? '+' : ''}{fmtK(bal)} PLN
                  </Text>
                </View>
              </View>
            );
          })()}
          <View style={s.listHeader}>
            <Text style={s.listHeaderTxt}>📋 {drAll.length} reports</Text>
          </View>
          {drAll.length === 0
            ? <View style={s.empty}><Text style={s.emptyTxt}>No daily reports found</Text></View>
            : [...drAll].sort((a, b) => b.date.localeCompare(a.date)).map(r => {
              const rv = r.total_revenue || r.revenue || 0;
              const hrs = r.working_hours || 0;
              const delivTotal = DELIVERY_KEYS.reduce((d, k) => d + (r[k] || 0), 0);
              const dPct = rv > 0 ? Math.round(delivTotal / rv * 100) : 0;
              const key = `dr_${r.id || r.date}`;
              return (
                <View key={key} style={[s.recCard, r.date >= from && { borderLeftColor: COLORS.primary }]}>
                  <TouchableOpacity onPress={() => toggle(key)} activeOpacity={0.7}>
                    <View style={s.recHeader}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                          <Text style={s.recDate}>{r.date} <Text style={s.recDay}>{dayName(r.date)}</Text></Text>
                          <Text style={s.recRev}>{fmtK(rv)} PLN</Text>
                        </View>
                        <View style={{ flexDirection: 'row', gap: 10, marginTop: 3 }}>
                          <Text style={s.recMeta}>⏱ {hrs}h</Text>
                          {delivTotal > 0 && <Text style={s.recMeta}>🛵 {dPct}%</Text>}
                          {r.date < from && <Text style={[s.recMeta, { color: '#aaa' }]}>prev. month</Text>}
                        </View>
                      </View>
                      <View style={s.recActions}>
                        <TouchableOpacity onPress={() => openEditDR(r)} style={s.editBtn}><Text style={{ fontSize: 14 }}>✏️</Text></TouchableOpacity>
                        <TouchableOpacity onPress={() => confirmDelete('dr', r.id)} style={s.delBtn}><Text style={{ fontSize: 14 }}>🗑️</Text></TouchableOpacity>
                      </View>
                    </View>
                  </TouchableOpacity>
                  {expanded[key] && (
                    <View style={s.expandBody}>
                      {DELIVERY_KEYS.map(k => r[k] > 0 && (
                        <View key={k} style={s.detailRow}>
                          <Text style={s.detailLbl}>{DELIVERY_LABELS[k]}</Text>
                          <Text style={s.detailVal}>{fmtK(r[k])} PLN</Text>
                        </View>
                      ))}
                      {(r.card || r.karta) > 0 && <View style={s.detailRow}><Text style={s.detailLbl}>Card</Text><Text style={s.detailVal}>{fmtK(r.card || r.karta)} PLN</Text></View>}
                      {(r.cash || r.gotowka) > 0 && <View style={s.detailRow}><Text style={s.detailLbl}>Cash</Text><Text style={s.detailVal}>{fmtK(r.cash || r.gotowka)} PLN</Text></View>}
                      {r.notes ? <Text style={s.notesTxt}>📝 {r.notes}</Text> : null}
                    </View>
                  )}
                </View>
              );
            })
          }
        </>)}

        {/* ══ CASH ═════════════════════════════════════════════ */}
        {tab === 'Cash' && (<>
          {/* Income / Expenses / Balance strip */}
          {cfAll.length > 0 && (() => {
            const totalExp = cfAll.reduce((sum, r) => sum + (r.total_expenses || r.total || 0), 0);
            const totalInc = drAll.reduce((sum, r) => sum + (r.cash_revenue || r.cash || r.gotowka || 0), 0);
            const bal = totalInc - totalExp;
            return (
              <View style={s.cfHeader}>
                <View style={s.cfHCell}>
                  <Text style={s.cfHLbl}>Total Income</Text>
                  <Text style={[s.cfHVal, { color: COLORS.primary }]}>{fmtK(totalInc)} PLN</Text>
                </View>
                <View style={[s.cfHCell, s.cfHMid]}>
                  <Text style={s.cfHLbl}>Total Expenses</Text>
                  <Text style={[s.cfHVal, { color: COLORS.danger }]}>{fmtK(totalExp)} PLN</Text>
                </View>
                <View style={s.cfHCell}>
                  <Text style={s.cfHLbl}>Balance</Text>
                  <Text style={[s.cfHVal, { color: bal >= 0 ? COLORS.primary : COLORS.danger }]}>
                    {bal >= 0 ? '+' : ''}{fmtK(bal)} PLN
                  </Text>
                </View>
              </View>
            );
          })()}
          <View style={s.listHeader}>
            <Text style={s.listHeaderTxt}>💰 {cfAll.length} reports</Text>
          </View>
          {cfAll.length === 0
            ? <View style={s.empty}><Text style={s.emptyTxt}>No cash flow reports found</Text></View>
            : [...cfAll].sort((a, b) => b.date.localeCompare(a.date)).map(r => {
              const exps = parseExp(r.expenses);
              const key = `cf_${r.id || r.date}`;
              return (
                <View key={key} style={[s.recCard, { borderLeftColor: '#D32F2F' }]}>
                  <TouchableOpacity onPress={() => toggle(key)} activeOpacity={0.7}>
                    <View style={s.recHeader}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                          <Text style={s.recDate}>{r.date} <Text style={s.recDay}>{dayName(r.date)}</Text></Text>
                          <Text style={[s.recRev, { color: '#D32F2F' }]}>{fmtK(r.total_expenses || 0)} PLN</Text>
                        </View>
                        <Text style={s.recMeta}>{exps.length} expense{exps.length !== 1 ? 's' : ''}{exps.length > 0 ? ` · ${exps.map(e => e.name).join(', ')}` : ''}</Text>
                      </View>
                      <View style={s.recActions}>
                        <TouchableOpacity onPress={() => openEditCF(r)} style={s.editBtn}><Text style={{ fontSize: 14 }}>✏️</Text></TouchableOpacity>
                        <TouchableOpacity onPress={() => confirmDelete('cf', r.id)} style={s.delBtn}><Text style={{ fontSize: 14 }}>🗑️</Text></TouchableOpacity>
                      </View>
                    </View>
                  </TouchableOpacity>
                  {expanded[key] && (
                    <View style={s.expandBody}>
                      {exps.map((e, i) => (
                        <View key={i} style={s.detailRow}>
                          <Text style={s.detailLbl}>{e.name}</Text>
                          <Text style={[s.detailVal, { color: '#D32F2F' }]}>{fmtK(e.amount)} PLN</Text>
                        </View>
                      ))}
                      {r.notes ? <Text style={s.notesTxt}>📝 {r.notes}</Text> : null}
                    </View>
                  )}
                </View>
              );
            })
          }
        </>)}

        {/* ══ SPEC ═════════════════════════════════════════════ */}
        {tab === 'SPEC' && (<>
          {spec.length > 0 && (() => {
            const totalCost = spec.reduce((s, o) => {
              return s + extractItems(o.items).reduce((x, it) => x + parseFloat(it.qty || 0) * priceForItem(it), 0);
            }, 0);
            const totalKg = spec.reduce((s, o) => {
              return s + extractItems(o.items).reduce((x, it) => {
                const qty = parseFloat(it.qty || 0);
                return x + (it.totalKg || qty * parseUnitKg(it.unit) || qty);
              }, 0);
            }, 0);
            return (
              <View style={s.cfHeader}>
                <View style={s.cfHCell}>
                  <Text style={s.cfHLbl}>Est. Total Cost</Text>
                  <Text style={[s.cfHVal, { color: '#6A1B9A' }]}>~{fmtK(totalCost)} PLN</Text>
                </View>
                <View style={[s.cfHCell, s.cfHMid]}>
                  <Text style={s.cfHLbl}>Total Weight</Text>
                  <Text style={[s.cfHVal, { color: '#E65100' }]}>{Math.round(totalKg)} kg</Text>
                </View>
                <View style={s.cfHCell}>
                  <Text style={s.cfHLbl}>Orders</Text>
                  <Text style={[s.cfHVal, { color: '#555' }]}>{spec.length}</Text>
                </View>
              </View>
            );
          })()}
          <View style={s.listHeader}>
            <Text style={s.listHeaderTxt}>📦 {spec.length} orders total</Text>
          </View>
          {spec.length === 0
            ? <View style={s.empty}><Text style={s.emptyTxt}>No SPEC orders found</Text></View>
            : [...spec].sort((a, b) => (b.date || '').localeCompare(a.date || '')).map((o, idx) => {
              const items = extractItems(o.items);
              const totalKg = items.reduce((s, it) => {
                const qty = parseFloat(it.qty || 0);
                return s + (it.totalKg || qty * parseUnitKg(it.unit) || qty);
              }, 0);
              const orderCost = items.reduce((s, it) => {
                return s + parseFloat(it.qty || 0) * priceForItem(it);
              }, 0);
              const key = `sp_${o.id || idx}`;
              return (
                <View key={key} style={[s.recCard, { borderLeftColor: '#6A1B9A' }]}>
                  <TouchableOpacity onPress={() => toggle(key)} activeOpacity={0.7}>
                    <View style={s.recHeader}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                          <Text style={s.recDate}>{o.date} <Text style={s.recDay}>{o.date ? dayName(o.date) : ''}</Text></Text>
                          <View style={{ alignItems: 'flex-end' }}>
                            <Text style={[s.recRev, { color: '#6A1B9A' }]}>~{fmtK(orderCost)} PLN</Text>
                            <Text style={{ fontSize: 11, color: '#aaa', fontWeight: '600' }}>{Math.round(totalKg)}kg</Text>
                          </View>
                        </View>
                        <Text style={s.recMeta}>{items.length} items · {o.note || 'no note'}</Text>
                      </View>
                      <Text style={s.chevron}>{expanded[key] ? '▲' : '▼'}</Text>
                    </View>
                  </TouchableOpacity>
                  {expanded[key] && (
                    <View style={s.expandBody}>
                      {items.map((it, i) => (
                        <View key={i} style={s.detailRow}>
                          <Text style={s.detailLbl}>{it.name}</Text>
                          <View style={{ alignItems: 'flex-end' }}>
                            <Text style={[s.detailVal, { color: '#6A1B9A' }]}>{it.qty} {it.unit || 'kg'}</Text>
                            <Text style={{ fontSize: 10, color: '#aaa' }}>~{fmtK(parseFloat(it.qty || 0) * priceForItem(it))} PLN</Text>
                          </View>
                        </View>
                      ))}
                      {orderCost > 0 && (
                        <View style={[s.detailRow, { borderTopWidth: 1, borderTopColor: '#EEE', marginTop: 4, paddingTop: 4 }]}>
                          <Text style={[s.detailLbl, { fontWeight: '800' }]}>Est. Total</Text>
                          <Text style={[s.detailVal, { color: '#6A1B9A', fontSize: 13 }]}>~{fmtK(orderCost)} PLN</Text>
                        </View>
                      )}
                    </View>
                  )}
                </View>
              );
            })
          }
        </>)}

        {/* ══ RANK ═════════════════════════════════════════════ */}
        {tab === 'Rank' && (<>

          <SectionCard title="Your Position" color={COLORS.primary}>
            <View style={s.rankBig}>
              <Text style={s.rankNumber}>#{myRank}</Text>
              <Text style={s.rankOf}>out of {rankCount} branches</Text>
              <Text style={[s.rankRev, { color: COLORS.primary }]}>Your branch performance only</Text>
            </View>
            <View style={{ flexDirection: 'row', marginTop: 8 }}>
              <StatCard label="Position" value={rankPercentile ? `Top ${rankPercentile}%` : '—'} color={COLORS.primary} bg="#E8F5E9" />
              <StatCard label="Branches" value={`${rankCount}`} color="#555" bg="#F5F5F5" />
              <StatCard label="vs Last Mo" value={revArrow} color={arrowColor} bg="#F5F5F5" />
            </View>
            <View style={[s.infoBox, { marginTop: 10 }]}>
              <Text style={s.infoTxt}>{rankExplanation}</Text>
            </View>
          </SectionCard>

          <SectionCard title="Chain Leaderboard" color="#E65100">
            <Text style={s.privacyNote}>Other branch sales are hidden. Managers can only see ranking position, not sales amounts.</Text>
            {sorted.slice(0, 10).map(([b], i) => {
              const isMe = b === branch;
              const medal = i === 0 ? '1st' : i === 1 ? '2nd' : i === 2 ? '3rd' : `#${i + 1}`;
              return (
                <View key={b} style={[s.rankRow, isMe && s.rankRowMe]}>
                  <Text style={s.rankPos}>{medal}</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.rankBranchName, isMe && { color: COLORS.primary }]}>{b}{isMe ? ' ← You' : ''}</Text>
                    <Text style={s.rankPrivate}>{isMe ? 'Your branch' : 'Sales hidden'}</Text>
                  </View>
                  <Text style={[s.rankVal, isMe && { color: COLORS.primary }]}>{isMe ? 'You' : `#${i + 1}`}</Text>
                </View>
              );
            })}
          </SectionCard>

        </>)}

        {/* ══ STAFF ════════════════════════════════════════════ */}
        {tab === 'Staff' && (<>

          <SectionCard title="👨‍🍳 Staff Overview" color="#1B5E20">
            <View style={{ flexDirection: 'row' }}>
              <StatCard label="Total Hours" value={`${totalHours}h`} color="#1B5E20" bg="#E8F5E9" />
              <StatCard label="Est. Salary" value={`${fmtK(totalHours * 22)} PLN`} color="#D32F2F" bg="#FFEBEE" />
              <StatCard label="Avg/Day" value={`${dr.length > 0 ? Math.round(totalHours / dr.length) : 0}h`} color="#555" bg="#F5F5F5" />
            </View>
            <View style={[s.infoBox, { marginTop: 10 }]}>
              <Text style={s.infoTxt}>💡 Estimated at 22 PLN/hr · {dr.length} working days this month</Text>
            </View>
          </SectionCard>

          <SectionCard title="📈 Labor Efficiency" color="#1565C0">
            <View style={{ flexDirection: 'row' }}>
              <StatCard label="Rev / Hour" value={`${fmtK(revPerHr)} PLN`} color="#1565C0" bg="#E3F2FD" />
              <StatCard label="Labor % Rev"
                value={totalHours > 0 && rev > 0 ? `${Math.round(totalHours * 22 / rev * 100)}%` : '—'}
                color={totalHours > 0 && rev > 0 && (totalHours * 22 / rev) > 0.25 ? COLORS.danger : '#1565C0'}
                bg={totalHours > 0 && rev > 0 && (totalHours * 22 / rev) > 0.25 ? '#FFEBEE' : '#E3F2FD'} />
            </View>
          </SectionCard>

          <SectionCard title="👥 Hours by Employee" color="#1B5E20">
            {Object.keys(staffTotals).length === 0
              ? <Text style={s.emptyTxt}>No employee hour entries for this period</Text>
              : Object.entries(staffTotals).sort((a,b)=>b[1]-a[1]).map(([name,hours]) => (
                <View key={name} style={s.staffRow}>
                  <Text style={[s.staffDate,{flex:1,width:'auto'}]}>{name}</Text>
                  <Text style={s.staffHrs}>{hours}h</Text>
                  <Text style={[s.staffRev,{width:70}]}>{fmtK(hours*22)} PLN</Text>
                </View>
              ))}
          </SectionCard>

          <SectionCard title="📅 Daily Hours" color="#1565C0">
            {dr.length === 0
              ? <Text style={s.emptyTxt}>No reports yet this month</Text>
              : [...dr].sort((a, b) => b.date.localeCompare(a.date)).map(r => {
                const h = r.working_hours || 0;
                const v = r.total_revenue || r.revenue || 0;
                return (
                  <View key={r.date} style={s.staffRow}>
                    <Text style={s.staffDate}>{r.date}</Text>
                    <View style={s.staffBarWrap}><View style={[s.staffBar, { width: `${Math.min(100, h / 12 * 100)}%` }]} /></View>
                    <Text style={s.staffHrs}>{h}h</Text>
                    <Text style={s.staffRev}>{fmtK(v)}</Text>
                  </View>
                );
              })
            }
          </SectionCard>

        </>)}

        {/* ══ REPORT ═══════════════════════════════════════════ */}
        {tab === 'Report' && (<>

          {/* Period */}
          <SectionCard title="📅 Period" color="#1565C0">
            <View style={rp.chipRow}>
              {[['today','Today'],['week','7 Days'],['month','This Month'],['lastMonth','Last Month'],['custom','Custom']].map(([k,lbl])=>(
                <TouchableOpacity key={k} style={[rp.chip, rPeriod===k && rp.chipOn]} onPress={()=>{setRPeriod(k);setReportReady(false);}}>
                  <Text style={[rp.chipTxt, rPeriod===k && rp.chipTxtOn]}>{lbl}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {rPeriod==='custom'&&(
              <View style={{flexDirection:'row',gap:10,marginTop:10,alignItems:'center'}}>
                <View style={{flex:1}}>
                  <Text style={rp.inputLbl}>From (YYYY-MM-DD)</Text>
                  <TextInput style={rp.dateInput} value={rFrom} onChangeText={v=>{setRFrom(v);setReportReady(false);}} placeholder="2026-05-01"/>
                </View>
                <View style={{flex:1}}>
                  <Text style={rp.inputLbl}>To (YYYY-MM-DD)</Text>
                  <TextInput style={rp.dateInput} value={rTo} onChangeText={v=>{setRTo(v);setReportReady(false);}} placeholder="2026-05-20"/>
                </View>
              </View>
            )}
          </SectionCard>

          {/* Sections */}
          <SectionCard title="📋 Include Sections" color="#555">
            <View style={rp.chipRow}>
              {[['daily','Daily Sales'],['cashflow','Cash Flow'],['hours','Hours'],['platforms','Platforms'],['payments','Payments']].map(([k,lbl])=>(
                <TouchableOpacity key={k} style={[rp.chip, rSecs[k] && rp.chipOn]} onPress={()=>{setRSecs(p=>({...p,[k]:!p[k]}));setReportReady(false);}}>
                  <Text style={[rp.chipTxt, rSecs[k] && rp.chipTxtOn]}>{rSecs[k]?'✓ ':''}{lbl}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </SectionCard>

          {/* Platform filter */}
          {rSecs.platforms&&(
            <SectionCard title="🛵 Platforms" color="#E65100">
              <View style={rp.chipRow}>
                {Object.keys(rPlat).map(k=>(
                  <TouchableOpacity key={k} style={[rp.chip, rPlat[k] && {backgroundColor:'#FFF3E0',borderColor:'#E65100'}]} onPress={()=>{setRPlat(p=>({...p,[k]:!p[k]}));setReportReady(false);}}>
                    <Text style={[rp.chipTxt, rPlat[k] && {color:'#E65100',fontWeight:'800'}]}>{rPlat[k]?'✓ ':''}{DELIVERY_LABELS[k]}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </SectionCard>
          )}

          {/* Payment filter */}
          {rSecs.payments&&(
            <SectionCard title="💳 Payment Methods" color="#1B5E20">
              <View style={rp.chipRow}>
                {[['cash','Cash'],['card','Card']].map(([k,lbl])=>(
                  <TouchableOpacity key={k} style={[rp.chip, rPay[k] && {backgroundColor:'#E8F5E9',borderColor:'#1B5E20'}]} onPress={()=>{setRPay(p=>({...p,[k]:!p[k]}));setReportReady(false);}}>
                    <Text style={[rp.chipTxt, rPay[k] && {color:'#1B5E20',fontWeight:'800'}]}>{rPay[k]?'✓ ':''}{lbl}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </SectionCard>
          )}

          {/* Generate button */}
          <TouchableOpacity style={rp.generateBtn} onPress={generateReport} activeOpacity={0.85}>
            <Text style={rp.generateTxt}>⚡ Generate Report</Text>
          </TouchableOpacity>

          {/* Report preview + export */}
          {reportReady&&(
            <View style={rp.previewCard}>
              <Text style={rp.previewTitle}>Report Preview</Text>
              <ScrollView style={rp.previewScroll} horizontal showsHorizontalScrollIndicator={false}>
                <ScrollView nestedScrollEnabled>
                  <Text style={rp.previewTxt} selectable>{reportText}</Text>
                </ScrollView>
              </ScrollView>

              {/* Export buttons */}
              <View style={rp.exportRow}>
                <TouchableOpacity style={[rp.exportBtn,{backgroundColor:'#1B5E20'}]} onPress={exportPDF} activeOpacity={0.85}>
                  <Text style={rp.exportIcon}>📄</Text>
                  <Text style={rp.exportLbl}>PDF</Text>
                  <Text style={rp.exportSub}>Print ready</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[rp.exportBtn,{backgroundColor:'#1565C0'}]} onPress={exportCSV} activeOpacity={0.85}>
                  <Text style={rp.exportIcon}>📊</Text>
                  <Text style={rp.exportLbl}>CSV</Text>
                  <Text style={rp.exportSub}>Excel / Sheets</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[rp.exportBtn,{backgroundColor:'#E65100'}]} onPress={shareText} activeOpacity={0.85}>
                  <Text style={rp.exportIcon}>📤</Text>
                  <Text style={rp.exportLbl}>Text</Text>
                  <Text style={rp.exportSub}>WhatsApp / email</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

        </>)}

        </>}
      </ScrollView>

      {/* ══ EDIT MODAL ════════════════════════════════════════ */}
      <Modal visible={!!editModal} transparent animationType="slide" onRequestClose={() => setEditModal(null)}>
        <KeyboardAvoidingView style={s.modalOverlay} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={s.modalBox}>
            <Text style={s.modalTitle}>{editModal?.type === 'dr' ? '✏️ Edit Daily Report' : '✏️ Edit Cash Flow'}</Text>
            <Text style={s.modalDate}>{editModal?.record?.date}</Text>
            <ScrollView style={{ maxHeight: 320 }} showsVerticalScrollIndicator={false}>
              {editModal && Object.entries(editModal.fields).map(([key, val]) => (
                <View key={key} style={s.fieldRow}>
                  <Text style={s.fieldLabel}>{key.replace(/^exp_/, '').replace(/_/g, ' ').toUpperCase()}</Text>
                  <TextInput
                    style={s.fieldInput}
                    value={val}
                    onChangeText={v => setEditModal(prev => ({ ...prev, fields: { ...prev.fields, [key]: v } }))}
                    keyboardType="numeric"
                    placeholder="0"
                    selectTextOnFocus
                  />
                </View>
              ))}
            </ScrollView>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
              <TouchableOpacity style={[s.modalBtn, { backgroundColor: '#F0F0F0' }]} onPress={() => setEditModal(null)} activeOpacity={0.7}>
                <Text style={{ color: '#555', fontWeight: '700', fontSize: 14 }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[s.modalBtn, { backgroundColor: COLORS.primary, flex: 1 }]} onPress={saveEdit} disabled={saving} activeOpacity={0.8}>
                <Text style={{ color: '#fff', fontWeight: '800', fontSize: 14 }}>{saving ? 'Saving…' : 'Save Changes'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

export default function ManagerMyDataScreen() {
  const { user } = useAuth();
  const branch = user?.branch || '';
  return <MyDataErrorBoundary branch={branch} deferHeavy={false} />;
}

/* ─── styles ───────────────────────────────────────────────── */
const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F4F6F8' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { backgroundColor: '#fff', paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: '#EEE' },
  headerTitle: { fontSize: 17, fontWeight: '900', color: '#222' },
  headerSub: { fontSize: 11, color: '#aaa', marginTop: 2 },
  rankBadge: { borderRadius: 10, padding: 8, alignItems: 'center', minWidth: 52 },
  rankTxt: { fontSize: 18, fontWeight: '900' },
  rankLbl: { fontSize: 9, color: '#aaa', marginTop: 1 },
  content: { padding: 14, paddingBottom: 30 },
  infoBox: { marginTop: 10, backgroundColor: '#F0FFF4', borderRadius: 8, padding: 10 },
  infoTxt: { fontSize: 12, color: '#2E7D32', fontWeight: '700' },
  barWrap: { height: 8, backgroundColor: '#E0E0E0', borderRadius: 4, overflow: 'hidden' },
  barFill: { height: 8, borderRadius: 4 },
  warnRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#F5F5F5' },
  warnTxt: { flex: 1, fontSize: 12, color: '#555', lineHeight: 18 },
  hoursBar: { flexDirection: 'row', alignItems: 'flex-end', height: 100, marginTop: 12, gap: 4 },
  hourCol: { flex: 1, alignItems: 'center', gap: 2 },
  hourBar: { width: '80%', borderRadius: 3, minHeight: 4 },
  hourVal: { fontSize: 9, color: '#888' },
  hourDay: { fontSize: 9, color: '#aaa', marginTop: 2 },
  // list tabs
  listHeader: { paddingVertical: 8, paddingHorizontal: 2, marginBottom: 4 },
  listHeaderTxt: { fontSize: 12, color: '#888', fontWeight: '700' },
  cfHeader: { flexDirection: 'row', backgroundColor: '#fff', borderRadius: 14, padding: 14, marginBottom: 12, shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2 },
  cfHCell:  { flex: 1, alignItems: 'center' },
  cfHMid:   { borderLeftWidth: 1, borderRightWidth: 1, borderColor: '#F0F0F0' },
  cfHLbl:   { fontSize: 10, color: '#aaa', fontWeight: '700', marginBottom: 3, textAlign: 'center' },
  cfHVal:   { fontSize: 16, fontWeight: '900', textAlign: 'center' },
  empty: { padding: 40, alignItems: 'center' },
  emptyTxt: { color: '#aaa', fontSize: 13, textAlign: 'center' },
  recCard: { backgroundColor: '#fff', borderRadius: 12, padding: 13, marginBottom: 8, borderLeftWidth: 3, borderLeftColor: '#EEE', shadowColor: '#000', shadowOpacity: 0.04, shadowRadius: 4, elevation: 1 },
  recHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  recDate: { fontSize: 13, fontWeight: '800', color: '#222' },
  recDay: { fontSize: 11, color: '#999', fontWeight: '600' },
  recRev: { fontSize: 14, fontWeight: '900', color: COLORS.primary },
  recMeta: { fontSize: 11, color: '#999' },
  recActions: { flexDirection: 'row', gap: 5 },
  editBtn: { padding: 6, backgroundColor: '#E3F2FD', borderRadius: 8 },
  delBtn: { padding: 6, backgroundColor: '#FFEBEE', borderRadius: 8 },
  expandBody: { marginTop: 10, borderTopWidth: 1, borderTopColor: '#F0F0F0', paddingTop: 8 },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  detailLbl: { fontSize: 12, color: '#888' },
  detailVal: { fontSize: 12, fontWeight: '700', color: '#333' },
  notesTxt: { fontSize: 12, color: '#aaa', marginTop: 6, fontStyle: 'italic' },
  chevron: { fontSize: 12, color: '#bbb', paddingTop: 2 },
  // rank
  rankBig: { alignItems: 'center', paddingVertical: 12 },
  rankNumber: { fontSize: 52, fontWeight: '900', color: COLORS.primary },
  rankOf: { fontSize: 13, color: '#888', marginTop: 2 },
  rankRev: { fontSize: 16, fontWeight: '800', marginTop: 4 },
  rankRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, gap: 10, borderBottomWidth: 1, borderBottomColor: '#F5F5F5' },
  rankRowMe: { backgroundColor: '#E8F5E9', borderRadius: 8, paddingHorizontal: 6 },
  rankPos: { fontSize: 16, width: 30 },
  rankBranchName: { fontSize: 12, fontWeight: '700', color: '#333' },
  rankPrivate: { fontSize: 10, color: '#999', marginTop: 2 },
  privacyNote: { fontSize: 11, color: '#777', lineHeight: 16, marginBottom: 8 },
  rankBarWrap: { height: 4, backgroundColor: '#EEE', borderRadius: 2, marginTop: 3, overflow: 'hidden' },
  rankBarFill: { height: 4, borderRadius: 2 },
  rankVal: { fontSize: 12, fontWeight: '800', color: '#555', width: 50, textAlign: 'right' },
  // staff
  staffRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, gap: 8, borderBottomWidth: 1, borderBottomColor: '#F5F5F5' },
  staffDate: { fontSize: 11, color: '#888', width: 82 },
  staffBarWrap: { flex: 1, height: 8, backgroundColor: '#EEE', borderRadius: 4, overflow: 'hidden' },
  staffBar: { height: 8, backgroundColor: '#1565C0', borderRadius: 4 },
  staffHrs: { fontSize: 12, fontWeight: '700', color: '#333', width: 28, textAlign: 'right' },
  staffRev: { fontSize: 11, color: COLORS.primary, fontWeight: '700', width: 45, textAlign: 'right' },
  // edit modal
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  modalBox: { backgroundColor: '#fff', borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 22, paddingBottom: 36 },
  modalTitle: { fontSize: 16, fontWeight: '900', color: '#222', marginBottom: 3 },
  modalDate: { fontSize: 12, color: '#888', marginBottom: 14 },
  fieldRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F5F5F5' },
  fieldLabel: { flex: 1, fontSize: 11, fontWeight: '700', color: '#555' },
  fieldInput: { borderWidth: 1, borderColor: '#E0E0E0', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, minWidth: 110, fontSize: 14, textAlign: 'right', color: '#222' },
  modalBtn: { borderRadius: 12, padding: 14, alignItems: 'center', justifyContent: 'center' },
});

/* ─── report tab styles ─────────────────────────────────────── */
const rp = StyleSheet.create({
  chipRow:      { flexDirection:'row', flexWrap:'wrap', gap:8 },
  chip:         { paddingHorizontal:12, paddingVertical:7, borderRadius:20, borderWidth:1.5, borderColor:'#DDD', backgroundColor:'#F8F8F8' },
  chipOn:       { backgroundColor:'#E8F5E9', borderColor:COLORS.primary },
  chipTxt:      { fontSize:12, color:'#888', fontWeight:'600' },
  chipTxtOn:    { color:COLORS.primary, fontWeight:'800' },
  inputLbl:     { fontSize:10, color:'#aaa', fontWeight:'700', marginBottom:4 },
  dateInput:    { borderWidth:1, borderColor:'#E0E0E0', borderRadius:8, paddingHorizontal:10, paddingVertical:8, fontSize:13, color:'#333' },
  generateBtn:  { backgroundColor:COLORS.primary, borderRadius:14, paddingVertical:16, alignItems:'center', marginTop:4, marginBottom:14 },
  generateTxt:  { color:'#fff', fontSize:15, fontWeight:'900', letterSpacing:0.5 },
  previewCard:  { backgroundColor:'#fff', borderRadius:14, padding:16, marginBottom:20, shadowColor:'#000', shadowOpacity:0.06, shadowRadius:6, elevation:2 },
  previewTitle: { fontSize:13, fontWeight:'900', color:'#333', marginBottom:10 },
  previewScroll:{ maxHeight:300, borderRadius:8, backgroundColor:'#F8F8F8', padding:10, marginBottom:14 },
  previewTxt:   { fontFamily: Platform.OS==='ios'?'Courier New':'monospace', fontSize:11, color:'#333', lineHeight:17 },
  exportRow:    { flexDirection:'row', gap:10 },
  exportBtn:    { flex:1, borderRadius:12, padding:12, alignItems:'center', gap:2 },
  exportIcon:   { fontSize:22 },
  exportLbl:    { fontSize:13, fontWeight:'900', color:'#fff', marginTop:2 },
  exportSub:    { fontSize:9, color:'rgba(255,255,255,0.75)', fontWeight:'600' },
});
