-- ═══════════════════════════════════════════════════════════════════════════
-- Tráfego pago: integração Meta Ads (modo Agência)
--
-- Rode DEPOIS de security_hardening.sql. Pode rodar mais de uma vez.
--
-- Como funciona
-- - Cada agência (company) cola o token do usuário do sistema do Business
--   Manager dela. O token é criptografado na Edge Function "meta-ads"
--   (AES-256-GCM, chave META_ENCRYPTION_KEY) e NUNCA volta para o navegador:
--   meta_connections não tem nenhuma permissão para usuários logados.
-- - A coleta roda na Edge Function "meta-ads", chamada pelo pg_cron a cada
--   20 minutos (fim desta migração).
-- - Fato diário no nível de anúncio; campanha/conta saem por agregação.
--   Alcance e frequência ficam fora (não se somam entre dias).
-- - Tudo é separado por agência (company_id) e só quem tem acesso à página
--   "Tráfego pago" (admin, gestor ou permissão "ads") enxerga os números.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── Quem pode ver tráfego pago ──────────────────────────────────────────────
-- Mesma regra da tela (src/utils/permissions.ts): admin sempre; com lista de
-- permissões, só se tiver "ads"; sem lista, admin e gestor.
CREATE OR REPLACE FUNCTION public.jwt_can_ads() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT public.jwt_company() IS NOT NULL AND (
    public.jwt_role() = 'admin'
    OR CASE WHEN jsonb_typeof(auth.jwt() -> 'app_metadata' -> 'permissions') = 'array'
            THEN (auth.jwt() -> 'app_metadata' -> 'permissions') ? 'ads'
            ELSE public.jwt_role() = 'manager' END)
$$;

-- ── Conexões (tokens) — só o servidor lê ────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.meta_connections (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       TEXT NOT NULL,
  label            TEXT NOT NULL,
  token_encrypted  TEXT NOT NULL,
  token_type       TEXT NOT NULL DEFAULT 'system_user',   -- system_user | user
  meta_user_id     TEXT,
  meta_user_name   TEXT,
  scopes           TEXT[],
  expires_at       TIMESTAMPTZ,                           -- null = não expira
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','invalid','revoked')),
  last_error       TEXT,
  discovered_at    TIMESTAMPTZ,
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meta_connections_company ON public.meta_connections (company_id);
ALTER TABLE public.meta_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meta_connections FROM anon, authenticated;

-- ── Contas de anúncio ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.meta_ad_accounts (
  company_id       TEXT NOT NULL,
  id               TEXT NOT NULL,                          -- act_123...
  connection_id    UUID NOT NULL REFERENCES public.meta_connections(id) ON DELETE CASCADE,
  name             TEXT,
  currency         TEXT,
  timezone_name    TEXT,
  account_status   INT,
  business_name    TEXT,
  client_id        TEXT,                                   -- cliente da agência (clients.id)
  sync_enabled     BOOLEAN NOT NULL DEFAULT true,
  last_synced_at   TIMESTAMPTZ,                            -- última coleta de hoje/ontem
  daily_on         DATE,                                   -- último "diário" (7 dias + campanhas)
  reprocess_on     DATE,                                   -- último reprocessamento (28 dias)
  backfill_queued_at TIMESTAMPTZ,
  backfilled_at    TIMESTAMPTZ,
  last_error       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE INDEX IF NOT EXISTS meta_ad_accounts_connection ON public.meta_ad_accounts (connection_id);
CREATE INDEX IF NOT EXISTS meta_ad_accounts_client ON public.meta_ad_accounts (company_id, client_id);
ALTER TABLE public.meta_ad_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meta_ad_accounts FROM anon, authenticated;
GRANT SELECT ON public.meta_ad_accounts TO authenticated;
-- A tela só altera o vínculo com o cliente e se a conta é sincronizada
GRANT UPDATE (client_id, sync_enabled) ON public.meta_ad_accounts TO authenticated;
DROP POLICY IF EXISTS ads_read ON public.meta_ad_accounts;
CREATE POLICY ads_read ON public.meta_ad_accounts FOR SELECT TO authenticated
  USING (company_id = public.jwt_company() AND public.jwt_can_ads());
DROP POLICY IF EXISTS ads_link ON public.meta_ad_accounts;
CREATE POLICY ads_link ON public.meta_ad_accounts FOR UPDATE TO authenticated
  USING (company_id = public.jwt_company() AND public.jwt_role() IN ('admin','manager'))
  WITH CHECK (company_id = public.jwt_company() AND public.jwt_role() IN ('admin','manager'));

-- O cliente vinculado tem que ser da mesma agência
CREATE OR REPLACE FUNCTION public.meta_ad_accounts_check_client() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.client_id IS NOT NULL AND NEW.client_id <> '' AND NOT EXISTS (
    SELECT 1 FROM public.clients c WHERE c.id::text = NEW.client_id AND c.company_id::text = NEW.company_id
  ) THEN
    RAISE EXCEPTION 'cliente inválido';
  END IF;
  IF NEW.client_id = '' THEN NEW.client_id := NULL; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS meta_ad_accounts_check_client ON public.meta_ad_accounts;
CREATE TRIGGER meta_ad_accounts_check_client BEFORE INSERT OR UPDATE ON public.meta_ad_accounts
  FOR EACH ROW EXECUTE FUNCTION public.meta_ad_accounts_check_client();

-- ── Campanhas (nome, status, orçamento) ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.meta_campaigns (
  company_id       TEXT NOT NULL,
  id               TEXT NOT NULL,
  account_id       TEXT NOT NULL,
  name             TEXT,
  objective        TEXT,
  status           TEXT,
  effective_status TEXT,
  daily_budget     NUMERIC(14,2),
  lifetime_budget  NUMERIC(14,2),
  start_time       TIMESTAMPTZ,
  stop_time        TIMESTAMPTZ,
  updated_time     TIMESTAMPTZ,
  synced_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE INDEX IF NOT EXISTS meta_campaigns_account ON public.meta_campaigns (company_id, account_id);
ALTER TABLE public.meta_campaigns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meta_campaigns FROM anon, authenticated;
GRANT SELECT ON public.meta_campaigns TO authenticated;
DROP POLICY IF EXISTS ads_read ON public.meta_campaigns;
CREATE POLICY ads_read ON public.meta_campaigns FOR SELECT TO authenticated
  USING (company_id = public.jwt_company() AND public.jwt_can_ads());

-- ── Fato diário por anúncio ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.meta_insights_daily (
  company_id         TEXT NOT NULL,
  account_id         TEXT NOT NULL,
  date               DATE NOT NULL,
  ad_id              TEXT NOT NULL,
  ad_name            TEXT,
  adset_id           TEXT,
  adset_name         TEXT,
  campaign_id        TEXT,
  campaign_name      TEXT,
  objective          TEXT,
  currency           TEXT,
  spend              NUMERIC(14,2) NOT NULL DEFAULT 0,
  impressions        BIGINT NOT NULL DEFAULT 0,
  reach              BIGINT NOT NULL DEFAULT 0,       -- do dia; não somar entre dias
  frequency          NUMERIC(10,4),                   -- do dia; não somar entre dias
  clicks             BIGINT NOT NULL DEFAULT 0,
  link_clicks        BIGINT NOT NULL DEFAULT 0,
  leads              NUMERIC(14,2) NOT NULL DEFAULT 0,
  messages           NUMERIC(14,2) NOT NULL DEFAULT 0,
  purchases          NUMERIC(14,2) NOT NULL DEFAULT 0,
  purchase_value     NUMERIC(14,2) NOT NULL DEFAULT 0,
  landing_page_views NUMERIC(14,2) NOT NULL DEFAULT 0,
  video_views_3s     NUMERIC(14,2) NOT NULL DEFAULT 0,
  fetched_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, account_id, date, ad_id)
);
CREATE INDEX IF NOT EXISTS meta_insights_campaign ON public.meta_insights_daily (company_id, campaign_id, date);
ALTER TABLE public.meta_insights_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meta_insights_daily FROM anon, authenticated;
GRANT SELECT ON public.meta_insights_daily TO authenticated;
DROP POLICY IF EXISTS ads_read ON public.meta_insights_daily;
CREATE POLICY ads_read ON public.meta_insights_daily FOR SELECT TO authenticated
  USING (company_id = public.jwt_company() AND public.jwt_can_ads());

-- ── Log das coletas ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.meta_sync_runs (
  id            BIGSERIAL PRIMARY KEY,
  company_id    TEXT NOT NULL,
  job           TEXT NOT NULL,       -- intraday | daily | reprocess | backfill | structure | discover
  account_id    TEXT,
  date_from     DATE,
  date_to       DATE,
  status        TEXT NOT NULL,       -- success | error
  rows_upserted INT DEFAULT 0,
  error         TEXT,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS meta_sync_runs_company ON public.meta_sync_runs (company_id, started_at DESC);
ALTER TABLE public.meta_sync_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meta_sync_runs FROM anon, authenticated;
GRANT SELECT ON public.meta_sync_runs TO authenticated;
DROP POLICY IF EXISTS ads_read ON public.meta_sync_runs;
CREATE POLICY ads_read ON public.meta_sync_runs FOR SELECT TO authenticated
  USING (company_id = public.jwt_company() AND public.jwt_can_ads());

-- ── Relatórios assíncronos da Meta (histórico e reprocessamento) — só servidor
CREATE TABLE IF NOT EXISTS public.meta_report_jobs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    TEXT NOT NULL,
  connection_id UUID NOT NULL REFERENCES public.meta_connections(id) ON DELETE CASCADE,
  account_id    TEXT NOT NULL,
  job           TEXT NOT NULL,                  -- backfill | reprocess | intraday
  date_from     DATE NOT NULL,
  date_to       DATE NOT NULL,
  report_run_id TEXT,
  status        TEXT NOT NULL DEFAULT 'queued', -- queued | running | done | error
  attempts      INT NOT NULL DEFAULT 0,
  error         TEXT,
  started_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meta_report_jobs_status ON public.meta_report_jobs (status, created_at);
CREATE INDEX IF NOT EXISTS meta_report_jobs_account ON public.meta_report_jobs (company_id, account_id);
ALTER TABLE public.meta_report_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meta_report_jobs FROM anon, authenticated;

-- ── Gravação dos números (só o servidor) ────────────────────────────────────
-- Apaga o intervalo e regrava (p_clear = true na 1ª parte). Assim correções
-- da Meta (anúncio que "perdeu" conversões) não deixam linhas velhas.
CREATE OR REPLACE FUNCTION public.meta_replace_insights(
  p_company TEXT, p_account TEXT, p_from DATE, p_to DATE, p_rows JSONB, p_clear BOOLEAN DEFAULT true)
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n INT;
BEGIN
  IF p_clear THEN
    DELETE FROM public.meta_insights_daily
    WHERE company_id = p_company AND account_id = p_account AND date BETWEEN p_from AND p_to;
  END IF;
  INSERT INTO public.meta_insights_daily AS t (
    company_id, account_id, date, ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name,
    objective, currency, spend, impressions, reach, frequency, clicks, link_clicks, leads, messages,
    purchases, purchase_value, landing_page_views, video_views_3s, fetched_at)
  SELECT p_company, p_account, r.date, r.ad_id, r.ad_name, r.adset_id, r.adset_name, r.campaign_id, r.campaign_name,
         r.objective, r.currency, COALESCE(r.spend,0), COALESCE(r.impressions,0), COALESCE(r.reach,0), r.frequency,
         COALESCE(r.clicks,0), COALESCE(r.link_clicks,0), COALESCE(r.leads,0), COALESCE(r.messages,0),
         COALESCE(r.purchases,0), COALESCE(r.purchase_value,0), COALESCE(r.landing_page_views,0),
         COALESCE(r.video_views_3s,0), now()
  FROM jsonb_to_recordset(COALESCE(p_rows, '[]'::jsonb)) AS r(
    date DATE, ad_id TEXT, ad_name TEXT, adset_id TEXT, adset_name TEXT, campaign_id TEXT, campaign_name TEXT,
    objective TEXT, currency TEXT, spend NUMERIC, impressions BIGINT, reach BIGINT, frequency NUMERIC,
    clicks BIGINT, link_clicks BIGINT, leads NUMERIC, messages NUMERIC, purchases NUMERIC,
    purchase_value NUMERIC, landing_page_views NUMERIC, video_views_3s NUMERIC)
  WHERE r.date BETWEEN p_from AND p_to AND r.ad_id IS NOT NULL
  ON CONFLICT (company_id, account_id, date, ad_id) DO UPDATE SET
    ad_name = EXCLUDED.ad_name, adset_id = EXCLUDED.adset_id, adset_name = EXCLUDED.adset_name,
    campaign_id = EXCLUDED.campaign_id, campaign_name = EXCLUDED.campaign_name, objective = EXCLUDED.objective,
    currency = EXCLUDED.currency, spend = EXCLUDED.spend, impressions = EXCLUDED.impressions, reach = EXCLUDED.reach,
    frequency = EXCLUDED.frequency, clicks = EXCLUDED.clicks, link_clicks = EXCLUDED.link_clicks,
    leads = EXCLUDED.leads, messages = EXCLUDED.messages, purchases = EXCLUDED.purchases,
    purchase_value = EXCLUDED.purchase_value, landing_page_views = EXCLUDED.landing_page_views,
    video_views_3s = EXCLUDED.video_views_3s, fetched_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.meta_replace_insights(TEXT, TEXT, DATE, DATE, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.meta_replace_insights(TEXT, TEXT, DATE, DATE, JSONB, BOOLEAN) TO service_role;

-- ── Consultas do dashboard ──────────────────────────────────────────────────
-- Rodam com a permissão de quem chama (RLS vale): só a própria agência.
-- p_accounts vazio = todas as contas da agência.

-- Totais somáveis + derivados de um conjunto de linhas
CREATE OR REPLACE FUNCTION public.meta_metrics(
  spend NUMERIC, impressions NUMERIC, clicks NUMERIC, link_clicks NUMERIC, leads NUMERIC, messages NUMERIC,
  purchases NUMERIC, purchase_value NUMERIC, landing_page_views NUMERIC)
RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'spend', COALESCE(spend,0), 'impressions', COALESCE(impressions,0), 'clicks', COALESCE(clicks,0),
    'link_clicks', COALESCE(link_clicks,0), 'leads', COALESCE(leads,0), 'messages', COALESCE(messages,0),
    'purchases', COALESCE(purchases,0), 'purchase_value', COALESCE(purchase_value,0),
    'landing_page_views', COALESCE(landing_page_views,0),
    'ctr',  CASE WHEN impressions > 0 THEN round(link_clicks / impressions * 100, 4) END,
    'cpc',  CASE WHEN link_clicks > 0 THEN round(spend / link_clicks, 4) END,
    'cpm',  CASE WHEN impressions > 0 THEN round(spend / impressions * 1000, 4) END,
    'cpl',  CASE WHEN leads > 0 THEN round(spend / leads, 4) END,
    'cost_per_message', CASE WHEN messages > 0 THEN round(spend / messages, 4) END,
    'roas', CASE WHEN spend > 0 THEN round(purchase_value / spend, 4) END)
$$;

CREATE OR REPLACE FUNCTION public.meta_check_period(p_from DATE, p_to DATE) RETURNS void
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR p_to - p_from > 1200 THEN
    RAISE EXCEPTION 'período inválido';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.meta_summary(p_accounts TEXT[], p_from DATE, p_to DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  days INT := p_to - p_from + 1;
  prev_to DATE := p_from - 1;
  prev_from DATE := p_from - days;
  cur JSONB; prev JSONB; synced TIMESTAMPTZ; ids TEXT[];
BEGIN
  PERFORM public.meta_check_period(p_from, p_to);
  ids := COALESCE(p_accounts, '{}');
  SELECT public.meta_metrics(SUM(spend), SUM(impressions), SUM(clicks), SUM(link_clicks), SUM(leads), SUM(messages),
                             SUM(purchases), SUM(purchase_value), SUM(landing_page_views))
    INTO cur FROM public.meta_insights_daily
   WHERE company_id = public.jwt_company() AND (cardinality(ids) = 0 OR account_id = ANY (ids))
     AND date BETWEEN p_from AND p_to;
  SELECT public.meta_metrics(SUM(spend), SUM(impressions), SUM(clicks), SUM(link_clicks), SUM(leads), SUM(messages),
                             SUM(purchases), SUM(purchase_value), SUM(landing_page_views))
    INTO prev FROM public.meta_insights_daily
   WHERE company_id = public.jwt_company() AND (cardinality(ids) = 0 OR account_id = ANY (ids))
     AND date BETWEEN prev_from AND prev_to;
  SELECT MIN(last_synced_at) INTO synced FROM public.meta_ad_accounts
   WHERE company_id = public.jwt_company() AND sync_enabled AND (cardinality(ids) = 0 OR id = ANY (ids));
  RETURN jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to),
    'previous_period', jsonb_build_object('from', prev_from, 'to', prev_to),
    'current', cur, 'previous', prev, 'last_synced_at', synced);
END $$;

CREATE OR REPLACE FUNCTION public.meta_daily(p_accounts TEXT[], p_from DATE, p_to DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE ids TEXT[] := COALESCE(p_accounts, '{}'); out JSONB;
BEGIN
  PERFORM public.meta_check_period(p_from, p_to);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('date', d.date) || d.m ORDER BY d.date), '[]'::jsonb) INTO out
  FROM (
    SELECT date, public.meta_metrics(SUM(spend), SUM(impressions), SUM(clicks), SUM(link_clicks), SUM(leads),
             SUM(messages), SUM(purchases), SUM(purchase_value), SUM(landing_page_views)) AS m
    FROM public.meta_insights_daily
    WHERE company_id = public.jwt_company() AND (cardinality(ids) = 0 OR account_id = ANY (ids))
      AND date BETWEEN p_from AND p_to
    GROUP BY date) d;
  RETURN out;
END $$;

CREATE OR REPLACE FUNCTION public.meta_campaigns_report(p_accounts TEXT[], p_from DATE, p_to DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE ids TEXT[] := COALESCE(p_accounts, '{}'); out JSONB;
BEGIN
  PERFORM public.meta_check_period(p_from, p_to);
  SELECT COALESCE(jsonb_agg(x.j ORDER BY x.spend DESC), '[]'::jsonb) INTO out
  FROM (
    SELECT SUM(i.spend) AS spend,
      jsonb_build_object(
        'account_id', i.account_id, 'campaign_id', i.campaign_id,
        'campaign_name', COALESCE(MAX(c.name), MAX(i.campaign_name)), 'objective', MAX(i.objective),
        'status', MAX(c.effective_status), 'daily_budget', MAX(c.daily_budget), 'lifetime_budget', MAX(c.lifetime_budget),
        'currency', MAX(i.currency))
      || public.meta_metrics(SUM(i.spend), SUM(i.impressions), SUM(i.clicks), SUM(i.link_clicks), SUM(i.leads),
           SUM(i.messages), SUM(i.purchases), SUM(i.purchase_value), SUM(i.landing_page_views)) AS j
    FROM public.meta_insights_daily i
    LEFT JOIN public.meta_campaigns c ON c.company_id = i.company_id AND c.id = i.campaign_id
    WHERE i.company_id = public.jwt_company() AND (cardinality(ids) = 0 OR i.account_id = ANY (ids))
      AND i.date BETWEEN p_from AND p_to
    GROUP BY i.account_id, i.campaign_id) x;
  RETURN out;
END $$;

CREATE OR REPLACE FUNCTION public.meta_ads_report(p_accounts TEXT[], p_campaign TEXT, p_from DATE, p_to DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE ids TEXT[] := COALESCE(p_accounts, '{}'); out JSONB;
BEGIN
  PERFORM public.meta_check_period(p_from, p_to);
  SELECT COALESCE(jsonb_agg(x.j ORDER BY x.spend DESC), '[]'::jsonb) INTO out
  FROM (
    SELECT SUM(spend) AS spend,
      jsonb_build_object('ad_id', ad_id, 'ad_name', MAX(ad_name), 'adset_name', MAX(adset_name),
        'campaign_id', MAX(campaign_id), 'campaign_name', MAX(campaign_name), 'account_id', MAX(account_id))
      || public.meta_metrics(SUM(spend), SUM(impressions), SUM(clicks), SUM(link_clicks), SUM(leads),
           SUM(messages), SUM(purchases), SUM(purchase_value), SUM(landing_page_views)) AS j
    FROM public.meta_insights_daily
    WHERE company_id = public.jwt_company() AND (cardinality(ids) = 0 OR account_id = ANY (ids))
      AND (p_campaign IS NULL OR campaign_id = p_campaign)
      AND date BETWEEN p_from AND p_to
    GROUP BY ad_id
    ORDER BY SUM(spend) DESC
    LIMIT 200) x;
  RETURN out;
END $$;

-- Saúde da integração (sem token): conexões, contas e erros recentes
CREATE OR REPLACE FUNCTION public.meta_status()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE cid TEXT := public.jwt_company();
BEGIN
  IF cid IS NULL OR NOT public.jwt_can_ads() THEN RAISE EXCEPTION 'sem permissão'; END IF;
  RETURN jsonb_build_object(
    'connections', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', id, 'label', label, 'token_type', token_type, 'status', status, 'last_error', last_error,
        'expires_at', expires_at, 'meta_user_name', meta_user_name, 'scopes', scopes,
        'discovered_at', discovered_at, 'created_at', created_at) ORDER BY created_at)
      FROM public.meta_connections WHERE company_id = cid), '[]'::jsonb),
    'accounts', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'currency', a.currency, 'timezone_name', a.timezone_name,
        'account_status', a.account_status, 'business_name', a.business_name, 'client_id', a.client_id,
        'sync_enabled', a.sync_enabled, 'last_synced_at', a.last_synced_at, 'backfilled_at', a.backfilled_at,
        'backfill_pending', (SELECT count(*) FROM public.meta_report_jobs j
                             WHERE j.company_id = cid AND j.account_id = a.id AND j.job = 'backfill' AND j.status IN ('queued','running')),
        'last_error', a.last_error, 'connection_id', a.connection_id,
        'stale', a.sync_enabled AND a.account_status IN (1,3,7,8,9)
                 AND (a.last_synced_at IS NULL OR now() - a.last_synced_at > interval '1 hour'))
        ORDER BY a.name)
      FROM public.meta_ad_accounts a WHERE a.company_id = cid), '[]'::jsonb),
    'recent_errors', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'job', job, 'account_id', account_id, 'date_from', date_from, 'date_to', date_to,
        'error', error, 'started_at', started_at) ORDER BY started_at DESC)
      FROM (SELECT * FROM public.meta_sync_runs
            WHERE company_id = cid AND status = 'error' AND started_at > now() - interval '24 hours'
            ORDER BY started_at DESC LIMIT 20) r), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.meta_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.meta_status() TO authenticated;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['meta_summary(text[],date,date)', 'meta_daily(text[],date,date)',
                           'meta_campaigns_report(text[],date,date)', 'meta_ads_report(text[],text,date,date)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
  END LOOP;
END $$;

-- ── Agenda: pg_cron chama a Edge Function a cada 20 minutos ─────────────────
-- O segredo do agendador fica numa tabela fora da API (schema private) e é
-- conferido pela própria função via meta_cron_check: nada para copiar à mão.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS private.meta_cron (
  id     INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  url    TEXT NOT NULL,
  secret TEXT NOT NULL
);
INSERT INTO private.meta_cron (id, url, secret)
VALUES (1, 'https://nkxyecdxgaxpnezfjkap.supabase.co/functions/v1/meta-ads', encode(extensions.gen_random_bytes(32), 'hex'))
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.meta_cron_check(p_secret TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, private AS $$
  SELECT EXISTS (SELECT 1 FROM private.meta_cron WHERE id = 1 AND secret = p_secret AND length(p_secret) >= 32)
$$;
REVOKE ALL ON FUNCTION public.meta_cron_check(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.meta_cron_check(TEXT) TO service_role;

CREATE OR REPLACE FUNCTION private.meta_cron_tick() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = private, public AS $$
DECLARE c private.meta_cron;
BEGIN
  SELECT * INTO c FROM private.meta_cron WHERE id = 1;
  IF c.url IS NULL THEN RETURN; END IF;
  PERFORM net.http_post(
    url := c.url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', c.secret),
    body := '{"action":"tick"}'::jsonb,
    timeout_milliseconds := 150000);
END $$;
REVOKE ALL ON FUNCTION private.meta_cron_tick() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'meta-ads-tick';
  PERFORM cron.schedule('meta-ads-tick', '*/20 * * * *', 'SELECT private.meta_cron_tick()');
  -- Limpa o log de respostas do pg_net (cresce rápido)
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'meta-ads-cleanup';
  PERFORM cron.schedule('meta-ads-cleanup', '17 5 * * *',
    $c$DELETE FROM public.meta_sync_runs WHERE started_at < now() - interval '30 days';
       DELETE FROM public.meta_report_jobs WHERE status IN ('done','error') AND updated_at < now() - interval '30 days'$c$);
END $$;
