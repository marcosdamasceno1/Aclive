import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, Loader2, Megaphone, RefreshCw, Settings2, X,
} from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { useClientsStore } from '../store/clientsStore';
import { hasPageAccess } from '../utils/permissions';
import {
  metaAds, type MetaAdRow, type MetaCampaignRow, type MetaDay, type MetaStatus, type MetaSummary,
} from '../lib/metaAds';
import { AdsSetup } from './ads/AdsSetup';

// ── Período ─────────────────────────────────────────────────────────────────
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const shift = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return iso(d); };
type PeriodKey = 'today' | 'yesterday' | '7d' | '14d' | '30d' | 'month' | 'last_month' | 'custom';
const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'today', label: 'Hoje' }, { key: 'yesterday', label: 'Ontem' }, { key: '7d', label: '7 dias' },
  { key: '14d', label: '14 dias' }, { key: '30d', label: '30 dias' }, { key: 'month', label: 'Este mês' },
  { key: 'last_month', label: 'Mês passado' }, { key: 'custom', label: 'Personalizado' },
];
const rangeOf = (k: PeriodKey, custom: [string, string]): [string, string] => {
  const now = new Date();
  switch (k) {
    case 'today': return [shift(0), shift(0)];
    case 'yesterday': return [shift(-1), shift(-1)];
    case '7d': return [shift(-6), shift(0)];
    case '14d': return [shift(-13), shift(0)];
    case '30d': return [shift(-29), shift(0)];
    case 'month': return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), shift(0)];
    case 'last_month': return [iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), iso(new Date(now.getFullYear(), now.getMonth(), 0))];
    default: return custom;
  }
};

// ── Formatação ──────────────────────────────────────────────────────────────
const money = (v: number | null | undefined, cur = 'BRL') =>
  v == null ? '—' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: cur || 'BRL', maximumFractionDigits: v >= 1000 ? 0 : 2 }).format(v);
const int = (v: number | null | undefined) => (v == null ? '—' : new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 }).format(v));
const pct = (v: number | null | undefined) => (v == null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`);
const ago = (iso?: string | null) => {
  if (!iso) return 'nunca';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return 'agora'; if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60); if (h < 24) return `há ${h} h`;
  return `há ${Math.round(h / 24)} d`;
};
const STATUS_LABEL: Record<string, [string, string]> = {
  ACTIVE: ['Ativa', 'bg-emerald-50 text-emerald-700'], PAUSED: ['Pausada', 'bg-slate-100 text-slate-600'],
  CAMPAIGN_PAUSED: ['Pausada', 'bg-slate-100 text-slate-600'], ARCHIVED: ['Arquivada', 'bg-slate-100 text-slate-500'],
  DELETED: ['Excluída', 'bg-slate-100 text-slate-500'], IN_PROCESS: ['Em análise', 'bg-amber-50 text-amber-700'],
  WITH_ISSUES: ['Com problema', 'bg-red-50 text-red-700'],
};

// ── Cartão de métrica com variação ──────────────────────────────────────────
const Kpi = ({ label, value, cur, prev, lowerIsBetter, format }: {
  label: string; value: number | null; cur?: string; prev: number | null; lowerIsBetter?: boolean;
  format: 'money' | 'int' | 'pct' | 'x';
}) => {
  const fmt = (v: number | null) => format === 'money' ? money(v, cur) : format === 'pct' ? pct(v) : format === 'x' ? (v == null ? '—' : `${v.toFixed(2)}x`) : int(v);
  const delta = value != null && prev != null && prev !== 0 ? ((value - prev) / Math.abs(prev)) * 100 : null;
  const good = delta == null ? null : lowerIsBetter ? delta < 0 : delta > 0;
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="text-2xl font-semibold text-slate-900 tracking-tight mt-1">{fmt(value)}</p>
      <p className="text-[11px] mt-1.5 flex flex-wrap items-center gap-x-1 text-slate-400">
        {delta == null ? <span>sem comparação</span> : (
          <>
            <span className={`inline-flex items-center font-semibold ${Math.abs(delta) < 0.5 ? 'text-slate-500' : good ? 'text-emerald-600' : 'text-red-600'}`}>
              {delta >= 0 ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownRight className="w-3 h-3" />}
              {Math.abs(delta).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%
            </span>
            <span className="hidden sm:inline">vs. período anterior ({fmt(prev)})</span>
            <span className="sm:hidden">vs. anterior</span>
          </>
        )}
      </p>
    </div>
  );
};

type ChartMetric = 'leads' | 'messages' | 'link_clicks' | 'cpl';
const CHART_METRICS: { key: ChartMetric; label: string }[] = [
  { key: 'leads', label: 'Leads' }, { key: 'cpl', label: 'CPL' }, { key: 'messages', label: 'Conversas' }, { key: 'link_clicks', label: 'Cliques' },
];

export const Ads = () => {
  const currentUser = useAuthStore(s => s.currentUser);
  const clients = useClientsStore(s => s.clients);
  const [tab, setTab] = useState<'panel' | 'setup'>(() => (new URLSearchParams(window.location.search).get('tab') === 'setup' ? 'setup' : 'panel'));
  const [status, setStatus] = useState<MetaStatus | null>(null);
  const [statusErr, setStatusErr] = useState<string | null>(null);
  const [period, setPeriod] = useState<PeriodKey>('7d');
  const [custom, setCustom] = useState<[string, string]>([shift(-6), shift(0)]);
  const [scope, setScope] = useState('all'); // all | client:<id> | acc:<id>
  const [summary, setSummary] = useState<MetaSummary | null>(null);
  const [days, setDays] = useState<MetaDay[]>([]);
  const [campaigns, setCampaigns] = useState<MetaCampaignRow[]>([]);
  const [ads, setAds] = useState<MetaAdRow[]>([]);
  const [campaignFilter, setCampaignFilter] = useState<MetaCampaignRow | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [chartMetric, setChartMetric] = useState<ChartMetric>('leads');
  const [, setTick] = useState(0);

  const allowed = hasPageAccess(currentUser, 'ads');
  const [from, to] = rangeOf(period, custom);

  const loadStatus = useCallback(async () => {
    try { setStatus(await metaAds.status()); setStatusErr(null); }
    catch (e) { setStatusErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    metaAds.status()
      .then(st => { if (alive) { setStatus(st); setStatusErr(null); } })
      .catch(e => { if (alive) setStatusErr(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [allowed]);
  // Atualiza o "há X min" e recarrega o status a cada 5 min
  useEffect(() => {
    const t = setInterval(() => { setTick(x => x + 1); void loadStatus(); }, 300_000);
    const m = setInterval(() => setTick(x => x + 1), 60_000);
    return () => { clearInterval(t); clearInterval(m); };
  }, [loadStatus]);

  const accounts = useMemo(() => status?.accounts ?? [], [status]);
  const selectedIds = useMemo(() => {
    if (scope.startsWith('acc:')) return [scope.slice(4)];
    if (scope.startsWith('client:')) return accounts.filter(a => a.client_id === scope.slice(7)).map(a => a.id);
    return [];
  }, [scope, accounts]);
  const currency = useMemo(() => {
    const list = selectedIds.length ? accounts.filter(a => selectedIds.includes(a.id)) : accounts;
    return list.find(a => a.currency)?.currency ?? 'BRL';
  }, [accounts, selectedIds]);

  const [reloadKey, setReloadKey] = useState(0);
  const emptyScope = scope !== 'all' && !selectedIds.length;
  useEffect(() => {
    if (!allowed || !status?.accounts.length || emptyScope) return;
    let alive = true;
    const t = setTimeout(() => { if (alive) { setLoading(true); setError(null); } }, 0);
    Promise.all([metaAds.summary(selectedIds, from, to), metaAds.daily(selectedIds, from, to), metaAds.campaigns(selectedIds, from, to)])
      .then(([sm, d, c]) => { if (alive) { setSummary(sm); setDays(d); setCampaigns(c); } })
      .catch(e => { if (alive) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; clearTimeout(t); };
  }, [allowed, status, emptyScope, selectedIds, from, to, reloadKey]);

  useEffect(() => {
    if (!allowed || !status?.accounts.length || emptyScope) return;
    let alive = true;
    metaAds.ads(selectedIds, campaignFilter?.campaign_id ?? null, from, to)
      .then(r => { if (alive) setAds(r); }).catch(() => { if (alive) setAds([]); });
    return () => { alive = false; };
  }, [allowed, status, emptyScope, selectedIds, campaignFilter, from, to, reloadKey]);

  const syncNow = async () => {
    setSyncing(true); setSyncMsg(null);
    try {
      await metaAds.call('sync');
      await loadStatus(); setReloadKey(k => k + 1);
      setSyncMsg('Dados atualizados.');
    } catch (e) { setSyncMsg(e instanceof Error ? e.message : String(e)); }
    finally { setSyncing(false); setTimeout(() => setSyncMsg(null), 6000); }
  };

  if (!allowed) {
    return <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500">Você não tem acesso a esta página.</div>;
  }

  const cur = emptyScope ? undefined : summary?.current, prev = emptyScope ? undefined : summary?.previous;
  const invalid = status?.connections.filter(c => c.status === 'invalid') ?? [];
  const stale = accounts.filter(a => a.stale && (!selectedIds.length || selectedIds.includes(a.id)));
  const pendingHistory = accounts.filter(a => a.sync_enabled && a.backfill_pending > 0).length;
  const clientName = (id: string | null) => clients.find(c => c.id === id)?.companyName ?? null;
  const accName = (id: string) => accounts.find(a => a.id === id)?.name ?? id;
  const grouped = clients.filter(c => accounts.some(a => a.client_id === c.id));
  const showPurchases = (cur?.purchases ?? 0) > 0 || (prev?.purchases ?? 0) > 0;
  const shownCampaigns = emptyScope ? [] : campaigns;
  const shownAds = emptyScope ? [] : ads;
  const chartData = (emptyScope ? [] : days).map(d => ({ ...d, label: d.date.slice(8, 10) + '/' + d.date.slice(5, 7) }));

  return (
    <div className="space-y-5">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight flex items-center gap-2"><Megaphone className="w-5 h-5 text-blue-600" />Tráfego pago</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Meta Ads{status?.accounts.length ? ` · atualizado ${ago(summary?.last_synced_at ?? accounts.map(a => a.last_synced_at).filter(Boolean).sort()[0] ?? null)}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="flex bg-slate-100 rounded-lg p-0.5 flex-1 sm:flex-none">
            <button onClick={() => setTab('panel')} className={`flex-1 sm:flex-none px-3 py-1.5 rounded-md text-sm font-medium ${tab === 'panel' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>Painel</button>
            <button onClick={() => setTab('setup')} className={`flex-1 sm:flex-none whitespace-nowrap px-3 py-1.5 rounded-md text-sm font-medium flex items-center justify-center gap-1.5 ${tab === 'setup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>
              <Settings2 className="w-3.5 h-3.5" /><span className="sm:hidden">Contas</span><span className="hidden sm:inline">Contas e conexão</span>
              {invalid.length > 0 && <span className="w-2 h-2 rounded-full bg-red-500" />}
            </button>
          </div>
          {tab === 'panel' && !!accounts.length && (
            <button onClick={syncNow} disabled={syncing}
              title="Atualizar agora" className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium whitespace-nowrap disabled:opacity-60">
              {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}<span className="hidden sm:inline">Atualizar agora</span><span className="sm:hidden">Atualizar</span>
            </button>
          )}
        </div>
      </div>
      {syncMsg && <p className="text-sm text-slate-600 bg-slate-100 rounded-lg px-3 py-2">{syncMsg}</p>}
      {statusErr && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">Não foi possível carregar: {statusErr}. Confira se o SQL meta_ads.sql foi aplicado.</p>}

      {tab === 'setup' ? (
        <AdsSetup status={status} onChange={loadStatus} canEdit={currentUser?.role === 'admin'} canLink={currentUser?.role === 'admin' || currentUser?.role === 'manager'} />
      ) : !status ? (
        !statusErr && <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
      ) : !accounts.length ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center">
          <Megaphone className="w-10 h-10 text-blue-600 mx-auto mb-3" />
          <h2 className="text-lg font-semibold text-slate-900">Conecte o Meta Ads</h2>
          <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">Cole o token do usuário do sistema do seu Business Manager. As contas de anúncio aparecem sozinhas e os números são atualizados a cada 20 minutos.</p>
          <button onClick={() => setTab('setup')} className="mt-4 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium">Conectar agora</button>
        </div>
      ) : (
        <>
          {/* Avisos */}
          {invalid.length > 0 && (
            <div className="flex items-start gap-2 text-sm bg-red-50 border border-red-200 text-red-800 rounded-lg px-3 py-2.5">
              <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
              <span>A Meta recusou o token de {invalid.map(c => `"${c.label}"`).join(', ')}. Os números pararam de atualizar. <button onClick={() => setTab('setup')} className="underline font-medium">Reconectar</button></span>
            </div>
          )}
          {!invalid.length && stale.length > 0 && (
            <div className="flex items-start gap-2 text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2.5">
              <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
              <span>{stale.length === 1 ? `A conta "${stale[0].name}" está` : `${stale.length} contas estão`} sem atualizar há mais de 1 hora. A coleta tenta de novo sozinha a cada 20 min.</span>
            </div>
          )}
          {pendingHistory > 0 && (
            <p className="text-xs text-slate-500">Carregando o histórico de {pendingHistory} conta(s) em segundo plano. Períodos antigos podem aparecer incompletos por algumas horas.</p>
          )}

          {/* Filtros */}
          <div className="flex flex-wrap items-center gap-2">
            <select value={scope} onChange={e => { setScope(e.target.value); setCampaignFilter(null); }}
              className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm max-w-full sm:max-w-xs">
              <option value="all">Todas as contas ({accounts.length})</option>
              {grouped.length > 0 && (
                <optgroup label="Por cliente">
                  {grouped.map(c => <option key={c.id} value={`client:${c.id}`}>{c.companyName}</option>)}
                </optgroup>
              )}
              <optgroup label="Por conta">
                {accounts.map(a => <option key={a.id} value={`acc:${a.id}`}>{a.name ?? a.id}{clientName(a.client_id) ? ` · ${clientName(a.client_id)}` : ''}</option>)}
              </optgroup>
            </select>
            <div className="flex flex-wrap gap-1">
              {PERIODS.map(p => (
                <button key={p.key} onClick={() => setPeriod(p.key)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border ${period === p.key ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'}`}>
                  {p.label}
                </button>
              ))}
            </div>
            {period === 'custom' && (
              <div className="flex items-center gap-1.5 text-sm">
                <input type="date" value={custom[0]} max={custom[1]} onChange={e => setCustom([e.target.value, custom[1]])} className="px-2 py-1.5 rounded-lg border border-slate-200 text-sm" />
                <span className="text-slate-400">até</span>
                <input type="date" value={custom[1]} min={custom[0]} onChange={e => setCustom([custom[0], e.target.value])} className="px-2 py-1.5 rounded-lg border border-slate-200 text-sm" />
              </div>
            )}
            {loading && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
          </div>
          {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

          {/* KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi label="Investimento" value={cur?.spend ?? null} prev={prev?.spend ?? null} cur={currency} format="money" />
            <Kpi label="Leads" value={cur?.leads ?? null} prev={prev?.leads ?? null} format="int" />
            <Kpi label="Custo por lead (CPL)" value={cur?.cpl ?? null} prev={prev?.cpl ?? null} cur={currency} format="money" lowerIsBetter />
            <Kpi label="Conversas iniciadas" value={cur?.messages ?? null} prev={prev?.messages ?? null} format="int" />
            <Kpi label="Custo por conversa" value={cur?.cost_per_message ?? null} prev={prev?.cost_per_message ?? null} cur={currency} format="money" lowerIsBetter />
            <Kpi label="Cliques no link" value={cur?.link_clicks ?? null} prev={prev?.link_clicks ?? null} format="int" />
            <Kpi label="CTR (link)" value={cur?.ctr ?? null} prev={prev?.ctr ?? null} format="pct" />
            <Kpi label="CPM" value={cur?.cpm ?? null} prev={prev?.cpm ?? null} cur={currency} format="money" lowerIsBetter />
            {showPurchases && <>
              <Kpi label="Compras" value={cur?.purchases ?? null} prev={prev?.purchases ?? null} format="int" />
              <Kpi label="Valor de compras" value={cur?.purchase_value ?? null} prev={prev?.purchase_value ?? null} cur={currency} format="money" />
              <Kpi label="ROAS" value={cur?.roas ?? null} prev={prev?.roas ?? null} format="x" />
              <Kpi label="CPC (link)" value={cur?.cpc ?? null} prev={prev?.cpc ?? null} cur={currency} format="money" lowerIsBetter />
            </>}
          </div>

          {/* Gráfico diário */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-semibold text-slate-900">Investimento × {CHART_METRICS.find(m => m.key === chartMetric)?.label} por dia</h3>
              <div className="flex gap-1">
                {CHART_METRICS.map(m => (
                  <button key={m.key} onClick={() => setChartMetric(m.key)}
                    className={`px-2 py-1 rounded-md text-xs font-medium ${chartMetric === m.key ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-100'}`}>{m.label}</button>
                ))}
              </div>
            </div>
            {chartData.length ? (
              <ResponsiveContainer width="100%" height={260}>
                <ComposedChart data={chartData} margin={{ top: 5, right: 5, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis yAxisId="l" tick={{ fontSize: 11 }} tickFormatter={v => money(Number(v), currency).replace(/,\d+$/, '')} width={70} />
                  <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 11 }} allowDecimals={chartMetric === 'cpl'} width={45} />
                  <Tooltip
                    contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #e2e8f0' }}
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    formatter={(v: any, name: any) => [name === 'spend' || name === 'cpl' ? money(Number(v), currency) : int(Number(v)),
                      name === 'spend' ? 'Investimento' : CHART_METRICS.find(m => m.key === name)?.label ?? name] as [string, string]}
                  />
                  <Bar yAxisId="l" dataKey="spend" fill="#3b82f6" radius={[4, 4, 0, 0]} maxBarSize={36} />
                  <Line yAxisId="r" dataKey={chartMetric} stroke="#10b981" strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
                </ComposedChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-[260px] flex items-center justify-center text-sm text-slate-500">{loading ? 'Carregando…' : 'Sem dados no período.'}</div>
            )}
          </div>

          {/* Campanhas */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 sm:px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Campanhas</h3>
              <span className="text-xs text-slate-400 hidden sm:inline">clique numa campanha para ver os anúncios</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-slate-500 bg-slate-50">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">Campanha</th>
                    <th className="text-left font-medium px-3 py-2">Status</th>
                    <th className="text-right font-medium px-3 py-2">Orçamento</th>
                    <th className="text-right font-medium px-3 py-2">Investimento</th>
                    <th className="text-right font-medium px-3 py-2">Leads</th>
                    <th className="text-right font-medium px-3 py-2">CPL</th>
                    <th className="text-right font-medium px-3 py-2">Conversas</th>
                    <th className="text-right font-medium px-3 py-2">CTR</th>
                    <th className="text-right font-medium px-4 py-2">CPC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shownCampaigns.map(c => {
                    const st = STATUS_LABEL[c.status ?? ''];
                    const on = campaignFilter?.campaign_id === c.campaign_id;
                    return (
                      <tr key={`${c.account_id}:${c.campaign_id}`} onClick={() => setCampaignFilter(on ? null : c)}
                        className={`cursor-pointer ${on ? 'bg-blue-50' : 'hover:bg-slate-50'}`}>
                        <td className="px-4 py-2.5">
                          <p className="font-medium text-slate-900 max-w-[280px] truncate" title={c.campaign_name ?? ''}>{c.campaign_name ?? c.campaign_id}</p>
                          {!selectedIds.length || selectedIds.length > 1 ? <p className="text-[11px] text-slate-400 truncate max-w-[280px]">{accName(c.account_id)}</p> : null}
                        </td>
                        <td className="px-3 py-2.5">{st ? <span className={`text-[11px] font-medium px-1.5 py-0.5 rounded ${st[1]}`}>{st[0]}</span> : <span className="text-slate-400 text-xs">—</span>}</td>
                        <td className="px-3 py-2.5 text-right text-slate-600 whitespace-nowrap">{c.daily_budget != null ? `${money(c.daily_budget, c.currency ?? currency)}/dia` : c.lifetime_budget != null ? money(c.lifetime_budget, c.currency ?? currency) : '—'}</td>
                        <td className="px-3 py-2.5 text-right font-medium text-slate-900 whitespace-nowrap">{money(c.spend, c.currency ?? currency)}</td>
                        <td className="px-3 py-2.5 text-right">{int(c.leads)}</td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">{money(c.cpl, c.currency ?? currency)}</td>
                        <td className="px-3 py-2.5 text-right">{int(c.messages)}</td>
                        <td className="px-3 py-2.5 text-right">{pct(c.ctr)}</td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">{money(c.cpc, c.currency ?? currency)}</td>
                      </tr>
                    );
                  })}
                  {!shownCampaigns.length && <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-500">Nenhuma campanha com entrega no período.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          {/* Anúncios */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 sm:px-5 py-3 border-b border-slate-200 flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Ranking de anúncios</h3>
              {campaignFilter && (
                <button onClick={() => setCampaignFilter(null)} className="flex items-center gap-1 text-xs bg-blue-50 text-blue-700 rounded-full pl-2 pr-1.5 py-0.5">
                  {campaignFilter.campaign_name}<X className="w-3 h-3" />
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-slate-500 bg-slate-50">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">#</th>
                    <th className="text-left font-medium px-3 py-2">Anúncio</th>
                    <th className="text-right font-medium px-3 py-2">Investimento</th>
                    <th className="text-right font-medium px-3 py-2">Leads</th>
                    <th className="text-right font-medium px-3 py-2">CPL</th>
                    <th className="text-right font-medium px-3 py-2">Conversas</th>
                    <th className="text-right font-medium px-3 py-2">CTR</th>
                    <th className="text-right font-medium px-4 py-2">CPM</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shownAds.slice(0, 50).map((a, i) => (
                    <tr key={a.ad_id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 text-slate-400 text-xs">{i + 1}</td>
                      <td className="px-3 py-2.5">
                        <p className="font-medium text-slate-900 max-w-[300px] truncate" title={a.ad_name ?? ''}>{a.ad_name ?? a.ad_id}</p>
                        <p className="text-[11px] text-slate-400 truncate max-w-[300px]">{a.campaign_name}{a.adset_name ? ` · ${a.adset_name}` : ''}</p>
                      </td>
                      <td className="px-3 py-2.5 text-right font-medium text-slate-900 whitespace-nowrap">{money(a.spend, currency)}</td>
                      <td className="px-3 py-2.5 text-right">{int(a.leads)}</td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">{money(a.cpl, currency)}</td>
                      <td className="px-3 py-2.5 text-right">{int(a.messages)}</td>
                      <td className="px-3 py-2.5 text-right">{pct(a.ctr)}</td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">{money(a.cpm, currency)}</td>
                    </tr>
                  ))}
                  {!shownAds.length && <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-500">Nenhum anúncio com entrega no período.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
          <p className="text-[11px] text-slate-400">
            Números da Meta com a atribuição configurada em cada conjunto. Os últimos 28 dias ainda podem mudar (conversões atrasadas) e são reprocessados todo dia. Alcance e frequência não aparecem nos totais porque não se somam entre dias.
          </p>
        </>
      )}
    </div>
  );
};

