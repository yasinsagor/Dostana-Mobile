import 'react-native-url-polyfill/auto';
import { buildBranchWorkerRows } from './branchWorkerRows';
import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://fqjblkdolxxawvvyoewr.supabase.co';
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_uYyqG984_qGCZkF-T4cOqA_Vlb1ibgU';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

function withSignal(query, signal) {
  return signal ? query.abortSignal(signal) : query;
}

export async function fetchGoogleReviewDashboard(signal) {
  const [{ data: metrics, error: metricError }, { data: reviews, error: reviewError }] = await Promise.all([
    withSignal(supabase.from('google_place_metrics').select('branch,rating,user_rating_count,fetched_at').order('fetched_at', { ascending: false }).limit(500), signal),
    withSignal(supabase.from('google_reviews').select('branch,rating,review_time').gte('review_time', new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString()).order('review_time', { ascending: false }).limit(1000), signal),
  ]);
  if (metricError) throw metricError;
  if (reviewError) throw reviewError;
  const latest = new Map();
  (metrics || []).forEach(row => { if (!latest.has(row.branch)) latest.set(row.branch, row); });
  const summary = [...latest.values()].map(row => {
    const branchReviews = (reviews || []).filter(item => item.branch === row.branch);
    const avgMonth = branchReviews.length ? branchReviews.reduce((sum, item) => sum + (Number(item.rating) || 0), 0) / branchReviews.length : 0;
    return {
      branch: row.branch,
      rating: Number(row.rating || 0),
      total_reviews: Number(row.user_rating_count || 0),
      month_reviews: branchReviews.length,
      month_rating: Math.round(avgMonth * 10) / 10,
      low_reviews: branchReviews.filter(item => Number(item.rating || 0) > 0 && Number(item.rating || 0) <= 3).length,
      fetched_at: row.fetched_at,
    };
  }).sort((a, b) => b.rating - a.rating || b.total_reviews - a.total_reviews);
  return summary;
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {}
  }
  return [];
}

function mapDailyReport(row) {
  if (!row) return row;
  return {
    ...row,
    revenue: row.utarg ?? row.total_revenue ?? 0,
    repos: row.restaumatic ?? 0,
    wydatki: row.cashflow_expenses ?? [],
  };
}

function normalizeDailyReport(report, includeId = false) {
  const allowed = [
    'id', 'date', 'branch', 'total_revenue', 'utarg', 'cash', 'card', 'wolt',
    'glovo', 'uber_eats', 'bolt', 'pyszne', 'restaumatic', 'total_delivery',
    'cashflow_expenses', 'total_expenses', 'worker_hours', 'working_hours',
    'net_profit', 'notes', 'manager_adjusted_at', 'manager_adjusted_by_branch',
  ];
  const normalized = { ...report };
  if (report.utarg !== undefined || report.revenue !== undefined || (includeId && report.total_revenue !== undefined)) {
    normalized.utarg = report.utarg ?? report.revenue ?? report.total_revenue ?? 0;
  }
  if (report.restaumatic !== undefined || report.repos !== undefined) {
    normalized.restaumatic = report.restaumatic ?? report.repos ?? 0;
  }
  if (report.cashflow_expenses !== undefined || report.wydatki !== undefined) {
    normalized.cashflow_expenses = parseJsonArray(report.cashflow_expenses ?? report.wydatki);
  }
  if (includeId && !normalized.id) {
    const branch = String(normalized.branch || 'branch').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    normalized.id = `${branch}_${normalized.date}`;
  }
  return Object.fromEntries(allowed.filter(key => normalized[key] !== undefined).map(key => [key, normalized[key]]));
}

export function mapCashflowReport(row) {
  return {
    id: row.id,
    date: row.date,
    branch: row.branch,
    expenses: parseJsonArray(row.cashflow_expenses),
    total_expenses: Number(row.total_expenses || 0),
    balance: Number(row.total_revenue || row.utarg || 0) - Number(row.total_expenses || 0),
    notes: null,
    submitted_at: row.submitted_at,
    created_at: row.created_at,
  };
}

// HACCP register. Mobile can read the approved instructions and append signed
// entries. Register history is deliberately unavailable to the public client;
// it is reviewed through the authenticated manager portal.
export async function fetchHaccpInstructions() {
  const { data, error } = await supabase
    .from('haccp_instructions')
    .select('code,register_type,title,description,steps,limits,sort_order')
    .eq('active', true)
    .order('sort_order');
  if (error) throw error;
  return data || [];
}

export async function insertHaccpEntry(entry) {
  const { error } = await supabase.from('haccp_register_entries').insert([entry]);
  if (error) throw error;
}

export async function fetchHaccpEquipment(branch) {
  if (!branch) return [];
  const { data, error } = await supabase
    .from('haccp_equipment')
    .select('*')
    .eq('branch', branch)
    .eq('active', true)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function saveHaccpEquipment(item) {
  const payload = {
    branch: item.branch,
    register_type: item.register_type,
    equipment_group: item.equipment_group,
    name: item.name,
    minimum_limit: item.minimum_limit ?? null,
    maximum_limit: item.maximum_limit ?? null,
    unit: item.unit ?? null,
    frequency_count: item.frequency_count || 1,
    frequency_unit: item.frequency_unit || 'day',
    instructions: item.instructions || null,
    sort_order: item.sort_order || 0,
    active: item.active ?? true,
  };
  if (item.id) {
    const { data, error } = await supabase
      .from('haccp_equipment')
      .update(payload)
      .eq('id', item.id)
      .select()
      .single();
    if (error) throw error;
    return data;
  }
  const { data, error } = await supabase
    .from('haccp_equipment')
    .insert([payload])
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deactivateHaccpEquipment(id) {
  const { error } = await supabase.from('haccp_equipment').update({ active: false }).eq('id', id);
  if (error) throw error;
}

export async function fetchHaccpCompletion(branch, date) {
  if (!branch || !date) return [];
  const { data, error } = await supabase.rpc('haccp_required_completion', {
    input_branch: branch,
    input_date: date,
  });
  if (error) throw error;
  return data || [];
}

export async function fetchActiveBranches() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const { data, error } = await supabase.from('branch_settings')
      .select('branch,pin').eq('active', true).order('branch').abortSignal(controller.signal);
    if (error) throw error;
    return (data || []).map(item => ({ name: item.branch, pin: String(item.pin || '').trim() }));
  } finally { clearTimeout(timeout); }
}

// Daily reports
export async function fetchDailyReports(branch, from, to, signal) {
  const query = supabase
    .from('daily_reports')
    .select('*')
    .eq('branch', branch)
    .gte('date', from)
    .lte('date', to)
    .order('date', { ascending: false });
  const { data, error } = await withSignal(query, signal);
  if (error) throw error;
  return (data || []).map(mapDailyReport);
}

export async function fetchAllDailyReports(from, to, signal) {
  const query = supabase
    .from('daily_reports')
    .select('*')
    .gte('date', from)
    .lte('date', to)
    .order('date', { ascending: false });
  const { data, error } = await withSignal(query, signal);
  if (error) throw error;
  return (data || []).map(mapDailyReport);
}

// Dashboard only renders these summary values; don't transfer expense lists or notes.
export async function fetchDashboardDailyReports(from, to, signal) {
  const query = supabase.from('daily_reports')
    .select('date,branch,total_revenue,utarg,cash,net_profit,working_hours')
    .gte('date', from)
    .lte('date', to)
    .order('date', { ascending: false });
  const { data, error } = await withSignal(query, signal);
  if (error) throw error;
  return (data || []).map(mapDailyReport);
}

export async function insertDailyReport(report) {
  const { data, error } = await supabase.from('daily_reports').insert([normalizeDailyReport(report, true)]).select().single();
  if (error) throw error;
  return mapDailyReport(data);
}

export async function updateDailyReport(id, updates) {
  const { data, error } = await supabase.from('daily_reports').update(normalizeDailyReport(updates)).eq('id', id).select().single();
  if (error) throw error;
  return mapDailyReport(data);
}

export async function deleteDailyReport(id) {
  const { error } = await supabase.from('daily_reports').delete().eq('id', id);
  if (error) throw error;
}

// Cashflow reports
export async function fetchCashflowReports(branch, from, to) {
  const { data, error } = await supabase
    .from('daily_reports')
    .select('*')
    .eq('branch', branch)
    .gte('date', from)
    .lte('date', to)
    .order('date', { ascending: false });
  if (error) throw error;
  return (data || []).map(mapCashflowReport);
}

export async function updateCashflowReport(id, updates) {
  const values = {};
  if (updates.expenses !== undefined) values.cashflow_expenses = parseJsonArray(updates.expenses);
  if (updates.total_expenses !== undefined) values.total_expenses = Number(updates.total_expenses || 0);
  if (values.total_expenses !== undefined) {
    const { data: current, error: readError } = await supabase
      .from('daily_reports').select('total_revenue,utarg').eq('id', id).single();
    if (readError) throw readError;
    values.net_profit = Number(current.total_revenue || current.utarg || 0) - values.total_expenses;
  }
  const { data, error } = await supabase.from('daily_reports').update(values).eq('id', id).select().single();
  if (error) throw error;
  return mapCashflowReport(data);
}

export async function deleteCashflowReport(id) {
  const { data: current, error: readError } = await supabase
    .from('daily_reports').select('total_revenue,utarg').eq('id', id).single();
  if (readError) throw readError;
  const { error } = await supabase.from('daily_reports').update({
    cashflow_expenses: [],
    total_expenses: 0,
    net_profit: Number(current.total_revenue || current.utarg || 0),
  }).eq('id', id);
  if (error) throw error;
}

export async function saveCashflowReport(branch, date, expenses) {
  const total = parseJsonArray(expenses).reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const { data: existing, error: readError } = await supabase
    .from('daily_reports').select('*').eq('branch', branch).eq('date', date).maybeSingle();
  if (readError) throw readError;
  if (existing) return updateCashflowReport(existing.id, { expenses, total_expenses: total });
  return insertDailyReport({ branch, date, cashflow_expenses: expenses, total_expenses: total, net_profit: -total });
}

// SPEC orders
export async function fetchSpecOrders(branch, signal) {
  let query = supabase.from('spec_orders').select('*').order('date', { ascending: false });
  if (branch) query = query.eq('branch', branch);
  const { data, error } = await withSignal(query, signal);
  if (error) throw error;
  return data;
}

export async function fetchAllSpecOrders() {
  const { data, error } = await supabase
    .from('spec_orders')
    .select('*')
    .order('date', { ascending: false });
  if (error) throw error;
  return data;
}

export async function insertSpecOrder(order) {
  const id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
  const { data, error } = await supabase.from('spec_orders').insert([{ id, ...order }]).select().single();
  if (error) throw error;
  return data;
}

export async function updateSpecOrder(id, updates) {
  const { data, error } = await supabase.from('spec_orders').update(updates).eq('id', id).select().single();
  if (error) throw error;
  return data;
}

export async function deleteSpecOrder(id) {
  const { error } = await supabase.from('spec_orders').delete().eq('id', id);
  if (error) throw error;
}

// SPEC products catalogue
export async function fetchSpecProducts() {
  const { data, error } = await supabase.from('spec_products').select('*').order('sort_order').order('name');
  if (error) throw error;
  return data;
}

// Branch workers — stored in 'branch_workers' table (branch, name, active)
// Falls back to distinct staff_name from schedules if table doesn't exist yet
export async function fetchBranchWorkers(branch) {
  try {
    const { data, error } = await supabase
      .from('branch_workers')
      .select('name')
      .eq('branch', branch)
      .eq('active', true)
      .order('name');
    if (!error && data && data.length > 0) return data.map(r => r.name);
  } catch {}
  // Fallback: distinct names from schedules
  try {
    const { data } = await supabase
      .from('schedules')
      .select('staff_name')
      .eq('branch', branch);
    if (data && data.length > 0) {
      return [...new Set(data.map(r => r.staff_name).filter(Boolean))].sort();
    }
  } catch {}
  return [];
}

export async function fetchBranchWorkerRecords(branch) {
  try {
    const { data, error } = await supabase
      .from('branch_workers')
      .select('id,name')
      .eq('branch', branch)
      .eq('active', true)
      .order('name');
    if (!error && data?.length) return data.map(row => ({ id: row.id, name: String(row.name || '').trim() }));
  } catch {}
  const names = await fetchBranchWorkers(branch);
  return names.map(name => ({ id: null, name: String(name || '').trim() }));
}

export async function saveBranchWorkers(branch, names) {
  try {
    const rows = buildBranchWorkerRows(branch, names);
    if (!rows.length) return;
    const { error } = await supabase.from('branch_workers').upsert(rows, { onConflict: 'branch,name', ignoreDuplicates: false });
    if (error) throw error;
  } catch (error) {
    // Roster sync is best-effort; do not fail a report save or log staff names.
    console.warn('Branch worker sync failed', error?.code || 'request_failed');
  }
}
