/**
 * Tráfego pago (Meta Ads): leitura dos números e ações de conexão.
 * - Números: funções SQL (meta_summary, meta_daily…), que só devolvem
 *   dados da agência logada (RLS no banco).
 * - Token: só vai para a Edge Function "meta-ads", que criptografa e
 *   nunca devolve. O navegador não guarda nem recebe tokens.
 */
import { supabaseData as supabase } from './supabase';

export interface MetaMetrics {
  spend: number; impressions: number; clicks: number; link_clicks: number; leads: number; messages: number;
  purchases: number; purchase_value: number; landing_page_views: number;
  ctr: number | null; cpc: number | null; cpm: number | null; cpl: number | null; cost_per_message: number | null; roas: number | null;
}
export interface MetaSummary {
  period: { from: string; to: string };
  previous_period: { from: string; to: string };
  current: MetaMetrics; previous: MetaMetrics; last_synced_at: string | null;
}
export type MetaDay = MetaMetrics & { date: string };
export type MetaCampaignRow = MetaMetrics & {
  account_id: string; campaign_id: string; campaign_name: string | null; objective: string | null; status: string | null;
  daily_budget: number | null; lifetime_budget: number | null; currency: string | null;
};
export type MetaAdRow = MetaMetrics & {
  ad_id: string; ad_name: string | null; adset_name: string | null; campaign_id: string | null; campaign_name: string | null; account_id: string;
};
export interface MetaConnection {
  id: string; label: string; token_type: string; status: 'active' | 'invalid' | 'revoked'; last_error: string | null;
  expires_at: string | null; meta_user_name: string | null; scopes: string[] | null; discovered_at: string | null; created_at: string;
}
export interface MetaAccount {
  id: string; name: string | null; currency: string | null; timezone_name: string | null; account_status: number | null;
  business_name: string | null; client_id: string | null; sync_enabled: boolean; last_synced_at: string | null;
  backfilled_at: string | null; backfill_pending: number; last_error: string | null; connection_id: string; stale: boolean;
}
export interface MetaStatus {
  connections: MetaConnection[];
  accounts: MetaAccount[];
  recent_errors: { job: string; account_id: string | null; date_from: string | null; date_to: string | null; error: string | null; started_at: string }[];
}

const num = (v: unknown) => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown) => (v == null ? null : Number(v));
/** O Postgres devolve NUMERIC como texto em alguns casos: normaliza. */
const metrics = <T extends object>(r: T): T => {
  const o = { ...r } as Record<string, unknown>;
  for (const k of ['spend', 'impressions', 'clicks', 'link_clicks', 'leads', 'messages', 'purchases', 'purchase_value', 'landing_page_views', 'daily_budget', 'lifetime_budget']) if (k in o) o[k] = k.endsWith('budget') ? numOrNull(o[k]) : num(o[k]);
  for (const k of ['ctr', 'cpc', 'cpm', 'cpl', 'cost_per_message', 'roas']) if (k in o) o[k] = numOrNull(o[k]);
  return o as T;
};

const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
};

export const metaAds = {
  status: () => rpc<MetaStatus>('meta_status', {}),
  summary: async (accounts: string[], from: string, to: string) => {
    const s = await rpc<MetaSummary>('meta_summary', { p_accounts: accounts, p_from: from, p_to: to });
    return { ...s, current: metrics(s.current), previous: metrics(s.previous) };
  },
  daily: async (accounts: string[], from: string, to: string) =>
    (await rpc<MetaDay[]>('meta_daily', { p_accounts: accounts, p_from: from, p_to: to })).map(metrics),
  campaigns: async (accounts: string[], from: string, to: string) =>
    (await rpc<MetaCampaignRow[]>('meta_campaigns_report', { p_accounts: accounts, p_from: from, p_to: to })).map(metrics),
  ads: async (accounts: string[], campaign: string | null, from: string, to: string) =>
    (await rpc<MetaAdRow[]>('meta_ads_report', { p_accounts: accounts, p_campaign: campaign, p_from: from, p_to: to })).map(metrics),

  /** Ações que passam pela Edge Function (token, coleta, descoberta). */
  call: async <T = Record<string, unknown>>(action: string, body: Record<string, unknown> = {}): Promise<T> => {
    const { data, error } = await supabase.functions.invoke('meta-ads', { body: { action, ...body } });
    if (error) {
      // Mensagem amigável que a função devolveu (400/403/429)
      const ctx = (error as { context?: Response }).context;
      if (ctx && typeof ctx.json === 'function') {
        const j = await ctx.json().catch(() => null) as { error?: string } | null;
        if (j?.error) throw new Error(j.error);
      }
      throw new Error('Não foi possível falar com o servidor. Confira se a função meta-ads foi publicada.');
    }
    if (data && typeof data === 'object' && 'error' in data && data.error) throw new Error(String(data.error));
    return data as T;
  },

  linkClient: async (accountId: string, clientId: string | null) => {
    const { error } = await supabase.from('meta_ad_accounts').update({ client_id: clientId }).eq('id', accountId);
    if (error) throw new Error(error.message.includes('cliente inválido') ? 'Cliente inválido.' : error.message);
  },
  setSync: async (accountId: string, enabled: boolean) => {
    const { error } = await supabase.from('meta_ad_accounts').update({ sync_enabled: enabled }).eq('id', accountId);
    if (error) throw new Error(error.message);
  },
};

export const ACCOUNT_STATUS: Record<number, string> = {
  1: 'Ativa', 2: 'Desativada', 3: 'Pagamento pendente', 7: 'Em análise', 8: 'Acerto pendente', 9: 'Período de carência', 100: 'Encerrando', 101: 'Encerrada',
};
