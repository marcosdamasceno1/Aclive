// Banco em memória com o pedaço da API do supabase-js que a função usa.
export function fakeDb(cronSecret = 'x'.repeat(40)) {
  const tables = {
    meta_connections: [], meta_ad_accounts: [], meta_campaigns: [], meta_insights_daily: [],
    meta_sync_runs: [], meta_report_jobs: [],
  };
  const keys = {
    meta_ad_accounts: ['company_id', 'id'], meta_campaigns: ['company_id', 'id'],
    meta_insights_daily: ['company_id', 'account_id', 'date', 'ad_id'],
  };
  const uuid = () => crypto.randomUUID();
  const defaults = {
    meta_connections: () => ({ id: uuid(), status: 'active', discovered_at: null, created_at: new Date().toISOString() }),
    meta_ad_accounts: () => ({ sync_enabled: true, last_synced_at: null, daily_on: null, reprocess_on: null, backfill_queued_at: null, backfilled_at: null, client_id: null }),
    meta_report_jobs: () => ({ id: uuid(), status: 'queued', attempts: 0, report_run_id: null, started_at: null, created_at: new Date().toISOString() }),
    meta_sync_runs: () => ({ id: uuid() }),
  };

  class Q {
    constructor(t) { this.t = t; this.filters = []; this.op = 'select'; this.orderBy = null; this.lim = null; this.one = null; }
    select(_c, o = {}) { if (this.op === 'select') { this.head = !!o.head; this.count = o.count; } this.returning = true; return this; }
    insert(rows) { this.op = 'insert'; this.rows = Array.isArray(rows) ? rows : [rows]; return this; }
    upsert(rows, o = {}) { this.op = 'upsert'; this.rows = Array.isArray(rows) ? rows : [rows]; this.conflict = (o.onConflict ?? '').split(','); return this; }
    update(p) { this.op = 'update'; this.patch = p; return this; }
    delete() { this.op = 'delete'; return this; }
    eq(c, v) { this.filters.push(r => r[c] === v); return this; }
    in(c, vs) { this.filters.push(r => vs.includes(r[c])); return this; }
    gte(c, v) { this.filters.push(r => r[c] >= v); return this; }
    order(c, o = {}) { this.orderBy = [c, o.ascending !== false]; return this; }
    limit(n) { this.lim = n; return this; }
    single() { this.one = 'single'; return this; }
    maybeSingle() { this.one = 'maybe'; return this; }
    match(r) { return this.filters.every(f => f(r)); }
    run() {
      const T = tables[this.t];
      let out = [];
      if (this.op === 'insert') {
        out = this.rows.map(r => ({ ...(defaults[this.t]?.() ?? {}), ...structuredClone(r) }));
        T.push(...out);
      } else if (this.op === 'upsert') {
        for (const r of this.rows) {
          const ex = T.find(x => this.conflict.every(k => x[k] === r[k]));
          if (ex) Object.assign(ex, structuredClone(r)); else T.push({ ...(defaults[this.t]?.() ?? {}), ...structuredClone(r) });
        }
      } else if (this.op === 'update') {
        for (const r of T) if (this.match(r)) { Object.assign(r, structuredClone(this.patch)); if (this.returning) out.push(r); }
      } else if (this.op === 'delete') {
        tables[this.t] = T.filter(r => !this.match(r));
      } else {
        out = T.filter(r => this.match(r));
        if (this.orderBy) { const [c, asc] = this.orderBy; out = [...out].sort((a, b) => ((a[c] ?? '') < (b[c] ?? '') ? -1 : (a[c] ?? '') > (b[c] ?? '') ? 1 : 0) * (asc ? 1 : -1)); }
        if (this.lim) out = out.slice(0, this.lim);
      }
      const count = out.length;
      let data = structuredClone(out);
      if (this.one) data = data[0] ?? null;
      if (this.head) data = null;
      return { data, error: null, count };
    }
    then(res, rej) { try { res(this.run()); } catch (e) { rej(e); } }
  }

  return {
    tables,
    from: (t) => new Q(t),
    async rpc(fn, a) {
      if (fn === 'meta_cron_check') return { data: a.p_secret === cronSecret, error: null };
      if (fn === 'meta_replace_insights') {
        const T = tables.meta_insights_daily;
        if (a.p_clear) tables.meta_insights_daily = T.filter(r => !(r.company_id === a.p_company && r.account_id === a.p_account && r.date >= a.p_from && r.date <= a.p_to));
        let n = 0;
        for (const r of a.p_rows) {
          if (r.date < a.p_from || r.date > a.p_to) continue;
          const row = { ...r, company_id: a.p_company, account_id: a.p_account };
          const L = tables.meta_insights_daily;
          const i = L.findIndex(x => keys.meta_insights_daily.every(k => x[k] === row[k]));
          if (i >= 0) L[i] = row; else L.push(row);
          n++;
        }
        return { data: n, error: null };
      }
      return { data: null, error: { message: 'rpc desconhecida ' + fn } };
    },
  };
}
