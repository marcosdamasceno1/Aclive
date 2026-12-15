// meta-ads — Tráfego pago (Meta Ads), modo Agência.
//
// Duas entradas no mesmo endereço:
// 1) Agendador (pg_cron, a cada 20 min): { action: "tick" } com o cabeçalho
//    x-cron-secret, conferido no banco (meta_cron_check). Coleta tudo.
// 2) Tela do sistema (usuário logado): connect | disconnect | discover | sync.
//
// Verify JWT: DESLIGADO (o agendador não tem login). A checagem é feita aqui.
//
// SEGURANÇA
// - Agência e papel vêm do app_metadata do JWT validado no servidor.
// - O token da Meta é criptografado (AES-256-GCM, META_ENCRYPTION_KEY) antes
//   de ir para o banco e nunca volta para o navegador nem vai para log:
//   ele viaja no cabeçalho Authorization (não na URL) e toda mensagem de erro
//   passa por redact().
// - Cada agência só enxerga e coleta as próprias contas (company_id em tudo).
//
// Secrets (Supabase → Edge Functions → Secrets):
//   META_ENCRYPTION_KEY  32 bytes em base64 (obrigatório)
//   META_APP_ID / META_APP_SECRET  (validação do token e appsecret_proof; obrigatórios para
//                        "Conectar com Facebook" e para os avisos de exclusão de dados da Meta)
//   META_LOGIN_CONFIG_ID ID da configuração do Login do Facebook para Empresas ("Conectar com Facebook")
//   APP_URL              endereço do sistema (padrão https://growthexpert.com.br); o retorno do
//                        login é APP_URL/meta/callback
//
// 3) Avisos da Meta (sem login, assinados com META_APP_SECRET), configurados no app da Meta:
//    ?meta_callback=deletion     → pedido de exclusão de dados: apaga as conexões desse usuário
//    ?meta_callback=deauthorize  → app removido das integrações: apaga as conexões desse usuário
//   META_API_VERSION     padrão v26.0
//   META_BACKFILL_DAYS   histórico ao conectar uma conta (padrão 90, máx. 1095)
//   META_REPROCESS_DAYS  reprocessamento diário (padrão 28)
//   META_GRAPH_BASE      só para testes (servidor falso)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const env = (k: string) => (globalThis as unknown as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env.get(k);
const SUPABASE_URL = env('SUPABASE_URL') ?? '';
const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ANON_KEY = env('SUPABASE_ANON_KEY') ?? '';
const API_VERSION = /^v\d+\.\d+$/.test(env('META_API_VERSION') ?? '') ? env('META_API_VERSION')! : 'v26.0';
const GRAPH = (env('META_GRAPH_BASE') ?? 'https://graph.facebook.com').replace(/\/$/, '');
const APP_ID = env('META_APP_ID') ?? '';
const APP_SECRET = env('META_APP_SECRET') ?? '';
const LOGIN_CONFIG_ID = env('META_LOGIN_CONFIG_ID') ?? '';
const APP_URL = (env('APP_URL') ?? 'https://growthexpert.com.br').replace(/\/$/, '');
const REDIRECT_URI = `${APP_URL}/meta/callback`;
const OAUTH_STATE_TTL_MS = 15 * 60_000;
const intEnv = (k: string, d: number, max: number) => { const n = parseInt(env(k) ?? '', 10); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : d; };
const BACKFILL_DAYS = intEnv('META_BACKFILL_DAYS', 90, 1095);
const REPROCESS_DAYS = intEnv('META_REPROCESS_DAYS', 28, 60);
const TZ_DEFAULT = 'America/Sao_Paulo';
const SYNC_STATUSES = new Set([1, 3, 7, 8, 9]); // ativa, sem pagamento, em análise, etc.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// deno-lint-ignore no-explicit-any
type Any = any;

// ═══ Utilidades ══════════════════════════════════════════════════════════════
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const toNumber = (v: unknown) => {
  if (v === undefined || v === null || v === '') return 0;
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
};
/** Data YYYY-MM-DD no fuso (o "dia" da Meta fecha no fuso da conta). */
export const today = (tz = TZ_DEFAULT, now = Date.now()) => {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); }
  catch { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ_DEFAULT, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); }
};
export const hourIn = (tz = TZ_DEFAULT, now = Date.now()) => {
  try { return Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now)); }
  catch { return new Date(now).getUTCHours(); }
};
export const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
};
export const chunkRange = (from: string, to: string, days: number): [string, string][] => {
  const out: [string, string][] = [];
  for (let s = from; s <= to; s = addDays(s, days)) { const e = addDays(s, days - 1); out.push([s, e < to ? e : to]); }
  return out;
};
async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const res: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { res[i] = { status: 'fulfilled', value: await fn(items[i]) }; } catch (reason) { res[i] = { status: 'rejected', reason }; }
    }
  }));
  return res;
}

// Tira tokens de qualquer texto que vá para log, banco ou resposta
const SECRETS = new Set<string>();
export const redact = (s: unknown) => {
  let t = String(s instanceof Error ? s.message : s ?? '');
  for (const sec of SECRETS) if (sec) t = t.split(sec).join('[token]');
  return t.replace(/access_token=[^&\s"]+/g, 'access_token=[token]').replace(/\bEAA[A-Za-z0-9]{20,}/g, '[token]').slice(0, 1000);
};
const log = (level: 'info' | 'warn' | 'error', msg: string, extra: Record<string, unknown> = {}) =>
  console[level === 'info' ? 'log' : level](redact(JSON.stringify({ level, msg, ...extra })));

// ═══ Criptografia (WebCrypto) ════════════════════════════════════════════════
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), c => c.charCodeAt(0));
let keyPromise: Promise<CryptoKey> | null = null;
const encKey = () => {
  if (!keyPromise) {
    const raw = env('META_ENCRYPTION_KEY') ?? '';
    let bytes: Uint8Array<ArrayBuffer>;
    try { bytes = unb64(raw); } catch { bytes = new Uint8Array(); }
    if (bytes.length !== 32) return Promise.reject(new Error('META_ENCRYPTION_KEY ausente ou inválida (precisa de 32 bytes em base64)'));
    keyPromise = crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }
  return keyPromise;
};
export async function encrypt(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encKey(), new TextEncoder().encode(plain)));
  return `v1:${b64(iv)}:${b64(data)}`;
}
export async function decrypt(payload: string): Promise<string> {
  const [v, iv, data] = payload.split(':');
  if (v !== 'v1' || !iv || !data) throw new Error('token criptografado em formato inválido');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await encKey(), unb64(data));
  return new TextDecoder().decode(plain);
}
async function appSecretProof(token: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(token)));
  return [...sig].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ═══ Cliente da Graph API ════════════════════════════════════════════════════
export class MetaApiError extends Error {
  constructor(message: string, public code?: number, public subcode?: number, public status?: number) { super(message); this.name = 'MetaApiError'; }
}
/** Token inválido/expirado/sem permissão: não adianta tentar de novo. */
export class MetaAuthError extends MetaApiError { override name = 'MetaAuthError'; }
/** Meta pediu para esperar mais do que cabe nesta execução: continua na próxima. */
export class MetaThrottled extends MetaApiError { override name = 'MetaThrottled'; }

const RETRYABLE_CODES = new Set([1, 2, 4, 17, 32, 341, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008, 80009, 80014]);
const RETRYABLE_SUBCODES = new Set([1504022, 1504039, 2446079]);
const AUTH_CODES = new Set([10, 102, 190, 200, 270, 294]);
export const TOO_HEAVY_SUBCODES = new Set([1504018, 1504038, 1487534, 1504045]);

type Params = Record<string, string | number | boolean | undefined | object>;

export class MetaClient {
  private pauseUntil = 0;
  private proof: Promise<string> | null = null;
  constructor(private token: string, private deadline: number) { SECRETS.add(token); }

  private async url(path: string, params: Params) {
    const u = new URL(`${GRAPH}/${API_VERSION}/${path.replace(/^\//, '')}`);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      u.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    if (APP_SECRET) {
      if (!this.proof) this.proof = appSecretProof(this.token);
      u.searchParams.set('appsecret_proof', await this.proof);
    }
    return u;
  }

  private left() { return this.deadline - Date.now(); }

  async request<T>(method: 'GET' | 'POST', path: string, params: Params = {}, attempt = 0): Promise<T> {
    const wait = this.pauseUntil - Date.now();
    if (wait > 0) {
      if (wait > this.left() - 5_000) throw new MetaThrottled('Meta pediu pausa; continua na próxima coleta');
      await sleep(wait);
    }
    const u = await this.url(path, params);
    let res: Response;
    try {
      res = await fetch(u, {
        method,
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(Math.max(5_000, Math.min(60_000, this.left() - 2_000))),
      });
    } catch (err) {
      if (attempt < 3 && this.left() > 15_000) { await sleep(backoff(attempt)); return this.request<T>(method, path, params, attempt + 1); }
      throw new MetaApiError(`falha de rede: ${redact(err)}`);
    }
    this.inspectUsage(res.headers);
    const body: Any = await res.json().catch(() => ({}));
    if (res.ok && !body?.error) return body as T;

    const e = body?.error ?? {};
    const code: number | undefined = e.code, subcode: number | undefined = e.error_subcode;
    const msg = redact(`${e.message ?? res.statusText} (code ${code ?? '-'}/${subcode ?? '-'})`);
    if (code !== undefined && AUTH_CODES.has(code)) throw new MetaAuthError(msg, code, subcode, res.status);
    const tooHeavy = subcode !== undefined && TOO_HEAVY_SUBCODES.has(subcode);
    const retryable = !tooHeavy && (res.status >= 500 || (code !== undefined && RETRYABLE_CODES.has(code)) ||
      (subcode !== undefined && RETRYABLE_SUBCODES.has(subcode)) || e.is_transient === true);
    if (retryable && attempt < 4) {
      const ms = Math.max(backoff(attempt), this.pauseUntil - Date.now());
      if (ms > this.left() - 5_000) throw new MetaThrottled(msg, code, subcode, res.status);
      log('warn', 'Meta: limite/erro temporário, tentando de novo', { path: path.split('?')[0], code, subcode, attempt });
      await sleep(ms);
      return this.request<T>(method, path, params, attempt + 1);
    }
    throw new MetaApiError(msg, code, subcode, res.status);
  }
  get<T>(path: string, params: Params = {}) { return this.request<T>('GET', path, params); }
  post<T>(path: string, params: Params = {}) { return this.request<T>('POST', path, params); }

  async getAll<T>(path: string, params: Params = {}): Promise<T[]> {
    const all: T[] = [];
    let after: string | undefined;
    do {
      const page = await this.get<{ data?: T[]; paging?: { cursors?: { after?: string }; next?: string } }>(path, { limit: 500, ...params, after });
      if (page.data?.length) all.push(...page.data);
      after = page.paging?.next ? page.paging?.cursors?.after : undefined;
    } while (after);
    return all;
  }

  /** Lê os cabeçalhos de uso e desacelera antes de tomar bloqueio. */
  private inspectUsage(h: Headers) {
    let maxPct = 0, regainMin = 0;
    const parse = (v: string | null) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
    const buc = parse(h.get('x-business-use-case-usage'));
    if (buc && typeof buc === 'object') for (const entries of Object.values<Any>(buc)) for (const u of Array.isArray(entries) ? entries : []) {
      maxPct = Math.max(maxPct, u.call_count ?? 0, u.total_cputime ?? 0, u.total_time ?? 0);
      regainMin = Math.max(regainMin, u.estimated_time_to_regain_access ?? 0);
    }
    const acc = parse(h.get('x-ad-account-usage'));
    if (acc) { maxPct = Math.max(maxPct, acc.acc_id_util_pct ?? 0); if (acc.reset_time_duration) regainMin = Math.max(regainMin, acc.reset_time_duration / 60); }
    const ins = parse(h.get('x-fb-ads-insights-throttle'));
    if (ins) maxPct = Math.max(maxPct, ins.app_id_util_pct ?? 0, ins.acc_id_util_pct ?? 0);
    if (regainMin > 0) this.pauseUntil = Date.now() + Math.min(regainMin, 60) * 60_000;
    else if (maxPct >= 90) this.pauseUntil = Date.now() + 60_000;
    else if (maxPct >= 75) this.pauseUntil = Date.now() + 10_000;
  }
}
const backoff = (attempt: number) => Math.min(2 ** attempt * 2_000, 30_000) + Math.floor(Math.random() * 1_000);

// ═══ Contas, campanhas e insights ════════════════════════════════════════════
type MetaAdAccount = { id: string; name: string; currency: string; timezone_name: string; account_status: number; business_name?: string };
type MetaCampaign = { id: string; name: string; objective?: string; status?: string; effective_status?: string; daily_budget?: string; lifetime_budget?: string; start_time?: string; stop_time?: string; updated_time?: string };

// Só campos liberados com ads_read (o objeto "business" exige business_management).
export const listAdAccounts = async (c: MetaClient) => {
  try {
    return await c.getAll<MetaAdAccount>('me/adaccounts', { fields: 'id,name,currency,timezone_name,account_status,business_name' });
  } catch (err) {
    if (!(err instanceof MetaApiError) || err.code !== 100) throw err;
    return c.getAll<MetaAdAccount>('me/adaccounts', { fields: 'id,name,currency,timezone_name,account_status' });
  }
};
export const listCampaigns = (c: MetaClient, accountId: string) =>
  c.getAll<MetaCampaign>(`${accountId}/campaigns`, { fields: 'id,name,objective,status,effective_status,daily_budget,lifetime_budget,start_time,stop_time,updated_time' });

const ZERO_DECIMAL = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);
export const budgetToCurrency = (v: string | undefined, currency: string) => {
  if (!v) return null;
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return null;
  return ZERO_DECIMAL.has(currency) ? n : n / 100;
};

const FIELDS = ['account_id', 'account_currency', 'campaign_id', 'campaign_name', 'objective', 'adset_id', 'adset_name',
  'ad_id', 'ad_name', 'spend', 'impressions', 'reach', 'frequency', 'clicks', 'inline_link_clicks', 'actions', 'action_values'].join(',');
const insightParams = (from: string, to: string) => ({
  level: 'ad', fields: FIELDS, time_range: { since: from, until: to }, time_increment: 1,
  use_unified_attribution_setting: true, action_report_time: 'conversion',
});

type ActionList = { action_type: string; value: string }[] | undefined;
const pick = (actions: ActionList, priority: string[]) => {
  if (!actions?.length) return 0;
  for (const t of priority) { const hit = actions.find(a => a.action_type === t); if (hit) return toNumber(hit.value); }
  return 0;
};
// Um action_type por métrica (a Meta repete o mesmo evento em vários tipos; somar contaria em dobro)
export const ACTION_MAP = {
  leads: ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead', 'onsite_web_lead'],
  messages: ['onsite_conversion.messaging_conversation_started_7d', 'onsite_conversion.total_messaging_connection'],
  purchases: ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase'],
  landingPageViews: ['landing_page_view', 'omni_landing_page_view'],
  videoViews3s: ['video_view'],
};
export const normalize = (r: Any) => ({
  date: r.date_start as string,
  ad_id: String(r.ad_id),
  ad_name: r.ad_name ?? null, adset_id: r.adset_id ?? null, adset_name: r.adset_name ?? null,
  campaign_id: r.campaign_id ?? null, campaign_name: r.campaign_name ?? null, objective: r.objective ?? null,
  currency: r.account_currency ?? null,
  spend: toNumber(r.spend), impressions: Math.round(toNumber(r.impressions)), reach: Math.round(toNumber(r.reach)),
  frequency: r.frequency ? toNumber(r.frequency) : null,
  clicks: Math.round(toNumber(r.clicks)), link_clicks: Math.round(toNumber(r.inline_link_clicks)),
  leads: pick(r.actions, ACTION_MAP.leads), messages: pick(r.actions, ACTION_MAP.messages),
  purchases: pick(r.actions, ACTION_MAP.purchases), purchase_value: pick(r.action_values, ACTION_MAP.purchases),
  landing_page_views: pick(r.actions, ACTION_MAP.landingPageViews), video_views_3s: pick(r.actions, ACTION_MAP.videoViews3s),
});

export const fetchInsightsSync = (c: MetaClient, accountId: string, from: string, to: string) =>
  c.getAll<Any>(`${accountId}/insights`, insightParams(from, to));
export const startAsyncReport = async (c: MetaClient, accountId: string, from: string, to: string) =>
  (await c.post<{ report_run_id: string }>(`${accountId}/insights`, insightParams(from, to))).report_run_id;
export const pollAsyncReport = (c: MetaClient, runId: string) =>
  c.get<{ async_status: string; async_percent_completion: number; error_message?: string }>(runId, { fields: 'async_status,async_percent_completion,error_message' });
export const fetchAsyncReport = (c: MetaClient, runId: string) => c.getAll<Any>(`${runId}/insights`);

// ═══ Banco ═══════════════════════════════════════════════════════════════════
const db = () => createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
type DB = ReturnType<typeof db>;
type Conn = { id: string; company_id: string; label: string; token_encrypted: string; status: string; discovered_at: string | null };
type Account = {
  company_id: string; id: string; connection_id: string; name: string; currency: string; timezone_name: string;
  account_status: number; sync_enabled: boolean; last_synced_at: string | null; daily_on: string | null;
  reprocess_on: string | null; backfill_queued_at: string | null; backfilled_at: string | null;
};

async function logRun(sb: DB, r: { company_id: string; job: string; account_id?: string | null; date_from?: string | null; date_to?: string | null; status: 'success' | 'error'; rows?: number; error?: string; started: number }) {
  await sb.from('meta_sync_runs').insert({
    company_id: r.company_id, job: r.job, account_id: r.account_id ?? null, date_from: r.date_from ?? null, date_to: r.date_to ?? null,
    status: r.status, rows_upserted: r.rows ?? 0, error: r.error ? redact(r.error) : null,
    started_at: new Date(r.started).toISOString(), finished_at: new Date().toISOString(),
  });
}

async function replaceInsights(sb: DB, company: string, account: string, from: string, to: string, raw: Any[]) {
  const rows = raw.map(normalize);
  const BATCH = 1000;
  let total = 0;
  for (let i = 0; i === 0 || i < rows.length; i += BATCH) {
    const { data, error } = await sb.rpc('meta_replace_insights', {
      p_company: company, p_account: account, p_from: from, p_to: to, p_rows: rows.slice(i, i + BATCH), p_clear: i === 0,
    });
    if (error) throw new Error(`gravação: ${error.message}`);
    total += Number(data ?? 0);
  }
  return total;
}

async function upsertAccounts(sb: DB, conn: Conn, accounts: MetaAdAccount[]) {
  if (!accounts.length) return;
  const { error } = await sb.from('meta_ad_accounts').upsert(accounts.map(a => ({
    company_id: conn.company_id, id: a.id, connection_id: conn.id, name: a.name, currency: a.currency,
    timezone_name: a.timezone_name, account_status: a.account_status, business_name: a.business_name || null,
    updated_at: new Date().toISOString(),
  })), { onConflict: 'company_id,id', ignoreDuplicates: false });
  if (error) throw new Error(`contas: ${error.message}`);
}

async function markConnection(sb: DB, id: string, err: unknown, invalid: boolean) {
  await sb.from('meta_connections').update({
    last_error: redact(err), updated_at: new Date().toISOString(), ...(invalid ? { status: 'invalid' } : {}),
  }).eq('id', id);
}

// ═══ Jobs ════════════════════════════════════════════════════════════════════
async function syncCampaigns(sb: DB, c: MetaClient, acc: Account) {
  const started = Date.now();
  const list = await listCampaigns(c, acc.id);
  if (list.length) {
    const { error } = await sb.from('meta_campaigns').upsert(list.map(x => ({
      company_id: acc.company_id, id: x.id, account_id: acc.id, name: x.name, objective: x.objective ?? null,
      status: x.status ?? null, effective_status: x.effective_status ?? null,
      daily_budget: budgetToCurrency(x.daily_budget, acc.currency), lifetime_budget: budgetToCurrency(x.lifetime_budget, acc.currency),
      start_time: x.start_time ?? null, stop_time: x.stop_time ?? null, updated_time: x.updated_time ?? null,
      synced_at: new Date().toISOString(),
    })), { onConflict: 'company_id,id' });
    if (error) throw new Error(`campanhas: ${error.message}`);
  }
  await logRun(sb, { company_id: acc.company_id, job: 'structure', account_id: acc.id, status: 'success', rows: list.length, started });
}

/** Coleta síncrona de um intervalo curto. Se a Meta reclamar do peso, vira relatório assíncrono. */
async function syncRange(sb: DB, c: MetaClient, acc: Account, job: string, from: string, to: string) {
  const started = Date.now();
  try {
    const raw = await fetchInsightsSync(c, acc.id, from, to);
    const n = await replaceInsights(sb, acc.company_id, acc.id, from, to, raw);
    await logRun(sb, { company_id: acc.company_id, job, account_id: acc.id, date_from: from, date_to: to, status: 'success', rows: n, started });
    return n;
  } catch (err) {
    if (err instanceof MetaApiError && err.subcode !== undefined && TOO_HEAVY_SUBCODES.has(err.subcode)) {
      await queueReports(sb, acc, job, [[from, to]]);
      return 0;
    }
    await logRun(sb, { company_id: acc.company_id, job, account_id: acc.id, date_from: from, date_to: to, status: 'error', error: redact(err), started });
    throw err;
  }
}

async function queueReports(sb: DB, acc: Account, job: string, ranges: [string, string][]) {
  if (!ranges.length) return;
  const { error } = await sb.from('meta_report_jobs').insert(ranges.map(([f, t]) => ({
    company_id: acc.company_id, connection_id: acc.connection_id, account_id: acc.id, job, date_from: f, date_to: t,
  })));
  if (error) throw new Error(`fila: ${error.message}`);
}

/** O que cada conta precisa agora (intraday, diário, reprocessamento, histórico). */
async function accountWork(sb: DB, c: MetaClient, acc: Account, force: boolean) {
  const tz = acc.timezone_name || TZ_DEFAULT;
  const t = today(tz);
  const patch: Record<string, unknown> = {};
  let rows = 0;

  // Hoje + ontem (ontem ainda recebe conversões atrasadas)
  const stale = !acc.last_synced_at || Date.now() - Date.parse(acc.last_synced_at) > 15 * 60_000;
  if (force || stale) {
    rows += await syncRange(sb, c, acc, 'intraday', addDays(t, -1), t);
    patch.last_synced_at = new Date().toISOString();
  }
  // Diário (depois das 3h no fuso da conta): 7 dias + campanhas
  if (!force && acc.daily_on !== t && hourIn(tz) >= 3) {
    await syncCampaigns(sb, c, acc);
    rows += await syncRange(sb, c, acc, 'daily', addDays(t, -7), addDays(t, -2));
    patch.daily_on = t;
  }
  // Reprocessamento (depois das 4h): atribuição da Meta fecha em 28 dias
  if (!force && acc.reprocess_on !== t && hourIn(tz) >= 4) {
    await queueReports(sb, acc, 'reprocess', chunkRange(addDays(t, -REPROCESS_DAYS), addDays(t, -8), 14));
    patch.reprocess_on = t;
  }
  // Histórico de conta nova
  if (!acc.backfill_queued_at) {
    await queueReports(sb, acc, 'backfill', chunkRange(addDays(t, -BACKFILL_DAYS), addDays(t, -2), 30));
    patch.backfill_queued_at = new Date().toISOString();
    if (!acc.daily_on) await syncCampaigns(sb, c, acc).catch(e => log('warn', 'campanhas', { account: acc.id, error: redact(e) }));
  }
  if (Object.keys(patch).length) {
    await sb.from('meta_ad_accounts').update({ ...patch, last_error: null }).eq('company_id', acc.company_id).eq('id', acc.id);
  }
  return rows;
}

/** Relatórios assíncronos: inicia os da fila, acompanha e grava os prontos. */
async function processReports(sb: DB, clients: Map<string, MetaClient>, deadline: number) {
  const { data: jobs } = await sb.from('meta_report_jobs').select('*').in('status', ['queued', 'running'])
    .order('created_at').limit(40);
  const running = new Map<string, number>();
  for (const j of jobs ?? []) if (j.status === 'running') running.set(j.connection_id, (running.get(j.connection_id) ?? 0) + 1);

  for (const j of jobs ?? []) {
    if (Date.now() > deadline - 20_000) break;
    const c = clients.get(j.connection_id);
    if (!c) continue;
    const now = new Date().toISOString();
    try {
      if (j.status === 'queued') {
        if ((running.get(j.connection_id) ?? 0) >= 3) continue;
        const runId = await startAsyncReport(c, j.account_id, j.date_from, j.date_to);
        await sb.from('meta_report_jobs').update({ status: 'running', report_run_id: runId, started_at: now, attempts: j.attempts + 1, updated_at: now }).eq('id', j.id);
        running.set(j.connection_id, (running.get(j.connection_id) ?? 0) + 1);
        continue;
      }
      const st = await pollAsyncReport(c, j.report_run_id);
      if (st.async_status === 'Job Completed' && st.async_percent_completion === 100) {
        const started = Date.now();
        const raw = await fetchAsyncReport(c, j.report_run_id);
        const n = await replaceInsights(sb, j.company_id, j.account_id, j.date_from, j.date_to, raw);
        await sb.from('meta_report_jobs').update({ status: 'done', updated_at: now, error: null }).eq('id', j.id);
        await logRun(sb, { company_id: j.company_id, job: j.job, account_id: j.account_id, date_from: j.date_from, date_to: j.date_to, status: 'success', rows: n, started });
        if (j.job === 'backfill') {
          const { count } = await sb.from('meta_report_jobs').select('id', { count: 'exact', head: true })
            .eq('company_id', j.company_id).eq('account_id', j.account_id).eq('job', 'backfill').in('status', ['queued', 'running']);
          if (!count) await sb.from('meta_ad_accounts').update({ backfilled_at: now }).eq('company_id', j.company_id).eq('id', j.account_id);
        }
      } else if (st.async_status === 'Job Failed' || st.async_status === 'Job Skipped' ||
                 (j.started_at && Date.now() - Date.parse(j.started_at) > 60 * 60_000)) {
        const retry = j.attempts < 3;
        await sb.from('meta_report_jobs').update({
          status: retry ? 'queued' : 'error', report_run_id: null, updated_at: now,
          error: redact(st.error_message ?? st.async_status ?? 'demorou demais'),
        }).eq('id', j.id);
      }
    } catch (err) {
      if (err instanceof MetaAuthError || err instanceof MetaThrottled) throw err;
      const retry = j.attempts < 3;
      await sb.from('meta_report_jobs').update({ status: retry ? 'queued' : 'error', report_run_id: null, error: redact(err), updated_at: now }).eq('id', j.id);
      if (!retry) await logRun(sb, { company_id: j.company_id, job: j.job, account_id: j.account_id, date_from: j.date_from, date_to: j.date_to, status: 'error', error: redact(err), started: Date.now() });
    }
  }
}

async function discover(sb: DB, conn: Conn, c: MetaClient) {
  const started = Date.now();
  const accounts = await listAdAccounts(c);
  await upsertAccounts(sb, conn, accounts);
  await sb.from('meta_connections').update({ discovered_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString() }).eq('id', conn.id);
  await logRun(sb, { company_id: conn.company_id, job: 'discover', status: 'success', rows: accounts.length, started });
  return accounts.length;
}

/**
 * Uma rodada de coleta. company = só uma agência (botão "atualizar agora");
 * sem company = todas (agendador). Para antes do prazo e continua na próxima.
 */
export async function runTick(sb: DB, opts: { company?: string; force?: boolean; budgetMs: number }) {
  const deadline = Date.now() + opts.budgetMs;
  let q = sb.from('meta_connections').select('id, company_id, label, token_encrypted, status, discovered_at').eq('status', 'active');
  if (opts.company) q = q.eq('company_id', opts.company);
  const { data: conns, error } = await q;
  if (error) throw new Error(error.message);

  const clients = new Map<string, MetaClient>();
  const summary = { connections: 0, accounts: 0, failed: 0, rows: 0, pending: false };
  for (const conn of (conns ?? []) as Conn[]) {
    let c: MetaClient;
    try { c = new MetaClient(await decrypt(conn.token_encrypted), deadline); }
    catch (err) { await markConnection(sb, conn.id, err, false); continue; }
    clients.set(conn.id, c);
    summary.connections++;
    try {
      if (!conn.discovered_at || Date.now() - Date.parse(conn.discovered_at) > 60 * 60_000) await discover(sb, conn, c);
    } catch (err) {
      await markConnection(sb, conn.id, err, err instanceof MetaAuthError);
      if (err instanceof MetaAuthError) { clients.delete(conn.id); continue; }
    }

    const { data: accs } = await sb.from('meta_ad_accounts').select('*').eq('connection_id', conn.id).eq('sync_enabled', true)
      .order('last_synced_at', { ascending: true, nullsFirst: true });
    const list = ((accs ?? []) as Account[]).filter(a => SYNC_STATUSES.has(a.account_status));
    const results = await mapLimit(list, 3, async (acc) => {
      if (Date.now() > deadline - 15_000) { summary.pending = true; return 0; }
      return accountWork(sb, c, acc, !!opts.force);
    });
    for (const [i, r] of results.entries()) {
      if (r.status === 'fulfilled') { summary.accounts++; summary.rows += r.value; continue; }
      summary.failed++;
      const err = r.reason;
      if (err instanceof MetaAuthError) { await markConnection(sb, conn.id, err, true); clients.delete(conn.id); break; }
      if (!(err instanceof MetaThrottled)) {
        await sb.from('meta_ad_accounts').update({ last_error: redact(err) }).eq('company_id', list[i].company_id).eq('id', list[i].id);
      } else summary.pending = true;
    }
  }
  if (!opts.force) {
    try { await processReports(sb, clients, deadline); }
    catch (err) { if (!(err instanceof MetaThrottled)) log('error', 'relatórios', { error: redact(err) }); }
  }
  return summary;
}

// ═══ Validação do token ══════════════════════════════════════════════════════
async function inspectToken(token: string) {
  const c = new MetaClient(token, Date.now() + 30_000);
  const me = await c.get<{ id: string; name?: string }>('me', { fields: 'id,name' });
  let expiresAt: string | null = null, scopes: string[] | null = null, type = 'system_user', valid = true;
  if (APP_ID && APP_SECRET) {
    try {
      const u = new URL(`${GRAPH}/${API_VERSION}/debug_token`);
      u.searchParams.set('input_token', token);
      const res = await fetch(u, { headers: { Authorization: `Bearer ${APP_ID}|${APP_SECRET}` }, signal: AbortSignal.timeout(15_000) });
      const d: Any = (await res.json().catch(() => ({})))?.data;
      if (d) {
        valid = !!d.is_valid;
        expiresAt = d.expires_at ? new Date(d.expires_at * 1000).toISOString() : null;
        // Tokens do Login para Empresas podem trazer as permissões só em granular_scopes
        const granular = Array.isArray(d.granular_scopes) ? d.granular_scopes.map((g: Any) => String(g?.scope ?? '')).filter(Boolean) : [];
        const plain = Array.isArray(d.scopes) ? d.scopes.map(String) : [];
        scopes = plain.length || granular.length ? [...new Set([...plain, ...granular])] : null;
        type = d.type === 'SYSTEM_USER' ? 'system_user' : 'user';
      }
    } catch { /* validação extra é opcional */ }
  }
  return { me, expiresAt, scopes, type, valid };
}

/** Lê uma conta de anúncio de verdade (lista + insights) para confirmar o acesso de leitura. */
async function probeAdsRead(token: string): Promise<{ ok: boolean; reason: string }> {
  try {
    const c = new MetaClient(token, Date.now() + 30_000);
    const accs = await c.get<{ data?: { id: string }[] }>('me/adaccounts', { fields: 'id', limit: 1 });
    const id = accs.data?.[0]?.id;
    if (!id) return { ok: false, reason: 'nenhuma conta de anúncio liberada' };
    await c.get(`${id}/insights`, { fields: 'spend', date_preset: 'last_7d', limit: 1 });
    return { ok: true, reason: 'ok' };
  } catch (err) {
    return { ok: false, reason: redact(err).slice(0, 200) };
  }
}

// ═══ Salvar / remover conexão ════════════════════════════════════════════════
class UserFacingError extends Error { constructor(message: string, public status = 400) { super(message); } }

/** Valida o token na Meta, criptografa, salva (sem duplicar o mesmo usuário da Meta) e descobre as contas. */
async function saveConnection(sb: DB, company: string, userId: string, token: string, label: string) {
  const { count } = await sb.from('meta_connections').select('id', { count: 'exact', head: true }).eq('company_id', company);
  SECRETS.add(token);
  let info;
  try { info = await inspectToken(token); }
  catch (err) { throw new UserFacingError(err instanceof MetaAuthError ? 'A Meta recusou esse token (inválido, expirado ou sem permissão).' : `Não foi possível validar o token: ${redact(err)}`); }
  if (!info.valid) throw new UserFacingError('A Meta informou que esse token não é válido.');
  if (info.scopes && !info.scopes.includes('ads_read') && !info.scopes.includes('ads_management')) {
    // O debug_token nem sempre lista as permissões de tokens do Login para Empresas: testa a leitura de verdade.
    const probe = await probeAdsRead(token);
    if (!probe.ok) {
      log('warn', 'token sem ads_read', { scopes: info.scopes, type: info.type, probe: probe.reason });
      throw new UserFacingError(`O token não tem a permissão ads_read (permissões recebidas: ${info.scopes.join(', ') || 'nenhuma'}; teste de leitura: ${probe.reason}). Gere de novo marcando ads_read.`);
    }
    log('info', 'ads_read fora da lista do debug_token, mas a leitura funcionou', { scopes: info.scopes, type: info.type });
  }
  // Mesmo usuário da Meta já conectado nesta agência: troca o token em vez de duplicar
  const fields = {
    label, token_encrypted: await encrypt(token), token_type: info.type, meta_user_id: info.me.id,
    meta_user_name: info.me.name ?? null, scopes: info.scopes, expires_at: info.expiresAt,
    status: 'active', last_error: null, updated_at: new Date().toISOString(),
  };
  const { data: same } = await sb.from('meta_connections').select('id').eq('company_id', company).eq('meta_user_id', info.me.id)
    .order('created_at').limit(1).maybeSingle();
  if (!same && (count ?? 0) >= 10) throw new UserFacingError('Limite de 10 conexões por agência. Remova uma antes.');
  const { data: conn, error } = same
    ? await sb.from('meta_connections').update(fields).eq('id', same.id).eq('company_id', company)
        .select('id, company_id, label, token_encrypted, status, discovered_at').single()
    : await sb.from('meta_connections').insert({ ...fields, company_id: company, created_by: userId })
        .select('id, company_id, label, token_encrypted, status, discovered_at').single();
  if (error || !conn) throw new UserFacingError('Não foi possível salvar a conexão.', 500);
  let accounts = 0;
  try { accounts = await discover(sb, conn as Conn, new MetaClient(token, Date.now() + 40_000)); }
  catch (err) { await markConnection(sb, conn.id, err, err instanceof MetaAuthError); }
  return { id: conn.id as string, accounts, expiresAt: info.expiresAt };
}

/** Apaga a conexão e os números das contas dela. */
async function removeConnection(sb: DB, company: string, id: string) {
  const { data: accs } = await sb.from('meta_ad_accounts').select('id').eq('company_id', company).eq('connection_id', id);
  const ids = (accs ?? []).map(a => a.id as string);
  if (ids.length) {
    await sb.from('meta_insights_daily').delete().eq('company_id', company).in('account_id', ids);
    await sb.from('meta_campaigns').delete().eq('company_id', company).in('account_id', ids);
  }
  await sb.from('meta_connections').delete().eq('id', id).eq('company_id', company);
}

// ═══ Conectar com Facebook (Login do Facebook para Empresas) ════════════════
const b64url = (u: Uint8Array) => b64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string): Uint8Array<ArrayBuffer> => {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('base64url inválido');
  return unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
};
const hmacKey = (secret: Uint8Array<ArrayBuffer>, usage: 'sign' | 'verify') =>
  crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
const stateSecret = (): Uint8Array<ArrayBuffer> => {
  const raw = env('META_ENCRYPTION_KEY') ?? '';
  if (!raw) throw new Error('META_ENCRYPTION_KEY ausente');
  return new TextEncoder().encode(`oauth-state:${raw}`) as Uint8Array<ArrayBuffer>;
};

/** state assinado (HMAC): amarra o retorno do Facebook à agência e ao usuário que clicou, por 15 min. */
export async function signOAuthState(company: string, user: string, now = Date.now()): Promise<string> {
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ c: company, u: user, t: now, n: nonce })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(stateSecret(), 'sign'), new TextEncoder().encode(payload)));
  return `${payload}.${b64url(sig)}`;
}
export async function verifyOAuthState(state: string, company: string, user: string, now = Date.now()): Promise<boolean> {
  try {
    const [payload, sig] = state.split('.');
    if (!payload || !sig || state.length > 1000) return false;
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(stateSecret(), 'verify'), unb64url(sig), new TextEncoder().encode(payload));
    if (!ok) return false;
    const d = JSON.parse(new TextDecoder().decode(unb64url(payload))) as { c?: string; u?: string; t?: number };
    return d.c === company && d.u === user && typeof d.t === 'number' && now - d.t >= 0 && now - d.t <= OAUTH_STATE_TTL_MS;
  } catch { return false; }
}

export function oauthDialogUrl(state: string): string {
  const u = new URL(`https://www.facebook.com/${API_VERSION}/dialog/oauth`);
  u.searchParams.set('client_id', APP_ID);
  u.searchParams.set('redirect_uri', REDIRECT_URI);
  u.searchParams.set('config_id', LOGIN_CONFIG_ID);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('override_default_response_type', 'true');
  u.searchParams.set('state', state);
  return u.toString();
}

/** Troca o code do login pelo token (o segredo do app vai no corpo, não na URL). */
async function exchangeCode(code: string): Promise<string> {
  const res = await fetch(`${GRAPH}/${API_VERSION}/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: APP_ID, client_secret: APP_SECRET, redirect_uri: REDIRECT_URI, code }),
    signal: AbortSignal.timeout(20_000),
  });
  const body: Any = await res.json().catch(() => ({}));
  if (!res.ok || !body?.access_token) {
    throw new UserFacingError(body?.error?.message ? `O Facebook recusou a conexão: ${redact(body.error.message)}` : 'O Facebook recusou a conexão. Tente de novo.');
  }
  SECRETS.add(body.access_token);
  return String(body.access_token);
}

// ═══ Avisos da Meta: exclusão de dados e app removido ═══════════════════════
export async function parseSignedRequest(signed: string, secret: string): Promise<Record<string, unknown>> {
  const [sig, payload] = signed.split('.', 2);
  if (!sig || !payload) throw new Error('signed_request inválido');
  const key = await hmacKey(new TextEncoder().encode(secret) as Uint8Array<ArrayBuffer>, 'verify');
  if (!(await crypto.subtle.verify('HMAC', key, unb64url(sig), new TextEncoder().encode(payload)))) throw new Error('assinatura inválida');
  const data = JSON.parse(new TextDecoder().decode(unb64url(payload))) as Record<string, unknown>;
  if (data.algorithm && String(data.algorithm).toUpperCase() !== 'HMAC-SHA256') throw new Error('algoritmo inesperado');
  return data;
}

async function metaPlatformCallback(req: Request, sb: DB, kind: 'deletion' | 'deauthorize'): Promise<Response> {
  if (!APP_SECRET) return json({ error: 'not_configured' }, 503);
  let metaUserId: string;
  try {
    const form = await req.formData();
    const signed = form.get('signed_request');
    if (typeof signed !== 'string' || signed.length > 4_000) return json({ error: 'bad_request' }, 400);
    metaUserId = String((await parseSignedRequest(signed, APP_SECRET)).user_id ?? '');
  } catch { return json({ error: 'bad_request' }, 400); }
  if (!/^\d{1,30}$/.test(metaUserId)) return json({ error: 'bad_request' }, 400);

  const { data: conns } = await sb.from('meta_connections').select('id, company_id').eq('meta_user_id', metaUserId);
  for (const c of conns ?? []) await removeConnection(sb, c.company_id as string, c.id as string);
  log('info', kind === 'deletion' ? 'exclusão de dados (Meta)' : 'app removido (Meta)', { connections: (conns ?? []).length });

  if (kind === 'deauthorize') return json({ ok: true });
  // A exclusão é feita na hora; o código identifica o pedido na página pública de status.
  const code = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${b64url(crypto.getRandomValues(new Uint8Array(6)))}`;
  return json({ url: `${APP_URL}/exclusao-de-dados?codigo=${encodeURIComponent(code)}`, confirmation_code: code });
}

// ═══ HTTP ════════════════════════════════════════════════════════════════════
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_\-.|]{40,2000}$/;

export async function handle(req: Request, sbIn?: DB): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const sb = sbIn ?? db();
  try {
    // ── Avisos da Meta (exclusão de dados / app removido) ──
    const metaCb = new URL(req.url).searchParams.get('meta_callback');
    if (metaCb === 'deletion' || metaCb === 'deauthorize') return await metaPlatformCallback(req, sb, metaCb);

    const raw = await req.text();
    if (raw.length > 5_000) return json({ error: 'too_large' }, 413);
    const body = JSON.parse(raw || '{}') as Record<string, unknown>;
    const action = String(body.action ?? '');

    // ── Agendador ──
    if (action === 'tick') {
      const secret = req.headers.get('x-cron-secret') ?? '';
      const { data: ok } = secret.length >= 32 ? await sb.rpc('meta_cron_check', { p_secret: secret }) : { data: false };
      if (ok !== true) return json({ error: 'unauthorized' }, 401);
      const summary = await runTick(sb, { budgetMs: 120_000 });
      log('info', 'coleta', summary);
      return json({ ok: true, ...summary });
    }

    // ── Usuário logado ──
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!jwt || jwt === ANON_KEY) return json({ error: 'unauthorized' }, 401);
    const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
    const { data: { user }, error: uErr } = await userClient.auth.getUser(jwt);
    if (uErr || !user) return json({ error: 'unauthorized' }, 401);
    const am = (user.app_metadata ?? {}) as Record<string, unknown>;
    const company = typeof am.company_id === 'string' ? am.company_id : '';
    const role = typeof am.role === 'string' ? am.role : '';
    const perms = Array.isArray(am.permissions) ? am.permissions as string[] : null;
    const canAds = role === 'admin' || (perms ? perms.includes('ads') : role === 'manager');
    if (!company || !canAds) return json({ error: 'Sem permissão.' }, 403);
    const isAdmin = role === 'admin';

    if (action === 'connect') {
      if (!isAdmin) return json({ error: 'Só o administrador da agência conecta contas.' }, 403);
      const token = String(body.token ?? '').trim().replace(/^Bearer\s+/i, '');
      const label = String(body.label ?? '').trim().slice(0, 80) || 'Meta Ads';
      if (!TOKEN_RE.test(token)) return json({ error: 'Token em formato inválido.' }, 400);
      const r = await saveConnection(sb, company, user.id, token, label);
      return json({ ok: true, ...r });
    }

    if (action === 'oauth_start') {
      if (!isAdmin) return json({ error: 'Só o administrador da agência conecta contas.' }, 403);
      if (!APP_ID || !APP_SECRET || !LOGIN_CONFIG_ID) return json({ error: 'Conectar com Facebook ainda não foi configurado no servidor (META_APP_ID, META_APP_SECRET e META_LOGIN_CONFIG_ID).' }, 503);
      return json({ ok: true, url: oauthDialogUrl(await signOAuthState(company, user.id)) });
    }

    if (action === 'oauth_callback') {
      if (!isAdmin) return json({ error: 'Só o administrador da agência conecta contas.' }, 403);
      if (!APP_ID || !APP_SECRET) return json({ error: 'Conectar com Facebook ainda não foi configurado no servidor.' }, 503);
      const code = String(body.code ?? '');
      const state = String(body.state ?? '');
      if (!code || code.length > 1_500 || !/^[A-Za-z0-9_\-#.]+$/.test(code)) return json({ error: 'Retorno do Facebook inválido.' }, 400);
      if (!(await verifyOAuthState(state, company, user.id))) return json({ error: 'A conexão expirou ou foi iniciada por outro usuário. Clique em "Conectar com Facebook" de novo.' }, 400);
      const token = await exchangeCode(code);
      const label = String(body.label ?? '').trim().slice(0, 80) || 'Facebook';
      const r = await saveConnection(sb, company, user.id, token, label);
      return json({ ok: true, ...r });
    }

    if (action === 'disconnect') {
      if (!isAdmin) return json({ error: 'Só o administrador da agência remove conexões.' }, 403);
      const id = String(body.connectionId ?? '');
      if (!UUID_RE.test(id)) return json({ error: 'Conexão inválida.' }, 400);
      const { data: conn } = await sb.from('meta_connections').select('id').eq('id', id).eq('company_id', company).maybeSingle();
      if (!conn) return json({ error: 'Conexão não encontrada.' }, 404);
      await removeConnection(sb, company, id);
      return json({ ok: true });
    }

    if (action === 'discover') {
      const id = String(body.connectionId ?? '');
      const { data: conn } = await sb.from('meta_connections').select('id, company_id, label, token_encrypted, status, discovered_at')
        .eq('id', id).eq('company_id', company).maybeSingle();
      if (!UUID_RE.test(id) || !conn) return json({ error: 'Conexão não encontrada.' }, 404);
      try {
        const n = await discover(sb, conn as Conn, new MetaClient(await decrypt(conn.token_encrypted), Date.now() + 40_000));
        if (conn.status === 'invalid' && isAdmin) await sb.from('meta_connections').update({ status: 'active' }).eq('id', id);
        return json({ ok: true, accounts: n });
      } catch (err) {
        await markConnection(sb, id, err, err instanceof MetaAuthError);
        return json({ error: err instanceof MetaAuthError ? 'A Meta recusou o token desta conexão. Gere um novo e conecte de novo.' : redact(err) }, 400);
      }
    }

    if (action === 'sync') {
      // No máximo uma atualização manual por minuto por agência
      const { count } = await sb.from('meta_sync_runs').select('id', { count: 'exact', head: true })
        .eq('company_id', company).eq('job', 'intraday').gte('started_at', new Date(Date.now() - 60_000).toISOString());
      if ((count ?? 0) > 0) return json({ error: 'Atualizado há menos de 1 minuto. Aguarde um pouco.' }, 429);
      const summary = await runTick(sb, { company, force: true, budgetMs: 45_000 });
      return json({ ok: true, ...summary });
    }

    return json({ error: 'Ação inválida.' }, 400);
  } catch (err) {
    if (err instanceof UserFacingError) return json({ error: err.message }, err.status);
    log('error', 'meta-ads', { error: redact(err) });
    return json({ error: 'Erro interno.' }, 500);
  }
}

const D = (globalThis as unknown as { Deno?: { serve(h: (r: Request) => Promise<Response>): void } }).Deno;
if (D?.serve && !env('META_TEST')) D.serve(req => handle(req));
