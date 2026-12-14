// Teste do coletor Meta Ads contra uma API da Meta falsa (servidor local).
// Rodar: npm run test:meta
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fakeDb } from './fake-db.mjs';

const GOOD = 'EAAGoodToken' + 'a'.repeat(60);
const BAD = 'EAABadToken' + 'b'.repeat(60);
const OTHER = 'EAAOtherAgency' + 'c'.repeat(60);
const seen = [];                 // todas as requisições recebidas
const calls = {};                // contador por rota
let server;

const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
const day = (offset) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
const row = (date, ad, extra = {}) => ({
  account_id: '1', account_currency: 'BRL', date_start: date, date_stop: date, ad_id: ad, ad_name: 'Anúncio ' + ad,
  adset_id: 's1', adset_name: 'Conjunto', campaign_id: 'c1', campaign_name: 'Campanha 1', objective: 'OUTCOME_LEADS',
  spend: '10.50', impressions: '1000', reach: '800', frequency: '1.25', clicks: '40', inline_link_clicks: '30',
  actions: [
    { action_type: 'lead', value: '3' }, { action_type: 'onsite_conversion.lead_grouped', value: '3' },
    { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '2' },
    { action_type: 'landing_page_view', value: '20' },
  ],
  action_values: [{ action_type: 'purchase', value: '99.90' }], ...extra,
});

before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    seen.push({ method: req.method, path: u.pathname, query: u.search, token });
    const path = u.pathname.replace(/^\/v26\.0\//, '');
    const key = `${req.method} ${path}`;
    calls[key] = (calls[key] ?? 0) + 1;

    if (token === BAD) return json(res, 400, { error: { message: 'Error validating access token', code: 190, error_subcode: 463 } });
    if (![GOOD, OTHER].includes(token)) return json(res, 400, { error: { message: 'no token', code: 190 } });

    if (path === 'me') return json(res, 200, { id: 'su1', name: 'Conversions API System User' });
    if (path === 'me/adaccounts') {
      // Igual à Meta real: o objeto "business" exige business_management (token só com ads_read)
      if ((u.searchParams.get('fields') ?? '').includes('business{')) return json(res, 400, { error: { message: '(#100) Requires business_management permission to access the field.', code: 100 } });
      if (token === OTHER) return json(res, 200, { data: [{ id: 'act_9', name: 'Outra agência', currency: 'BRL', timezone_name: 'America/Sao_Paulo', account_status: 1 }] });
      // duas páginas
      if (!u.searchParams.get('after')) return json(res, 200, { data: [{ id: 'act_1', name: 'Cliente A', currency: 'BRL', timezone_name: 'America/Sao_Paulo', account_status: 1, business_name: 'A' }], paging: { cursors: { after: 'p2' }, next: 'http://next' } });
      return json(res, 200, { data: [{ id: 'act_2', name: 'Cliente B (desativada)', currency: 'BRL', timezone_name: 'America/Sao_Paulo', account_status: 2 }] });
    }
    if (/^act_\d+\/campaigns$/.test(path)) return json(res, 200, { data: [{ id: 'c1', name: 'Campanha 1', effective_status: 'ACTIVE', daily_budget: '5000' }] });
    if (path === 'act_1/insights' && req.method === 'GET') {
      // 1ª chamada: erro temporário (deve tentar de novo)
      if (calls[key] === 1) return json(res, 500, { error: { message: 'temporário', code: 2, is_transient: true } });
      const tr = JSON.parse(u.searchParams.get('time_range'));
      if (!u.searchParams.get('after')) return json(res, 200, { data: [row(tr.since, 'ad1')], paging: { cursors: { after: 'n' }, next: 'http://next' } },
        { 'x-business-use-case-usage': JSON.stringify({ '1': [{ call_count: 10, total_cputime: 5, total_time: 5 }] }) });
      return json(res, 200, { data: [row(tr.until, 'ad2')] });
    }
    if (path === 'act_9/insights' && req.method === 'GET') { const tr = JSON.parse(u.searchParams.get('time_range')); return json(res, 200, { data: [{ ...row(tr.until, 'x9'), account_id: '9' }] }); }
    if (/^act_\d+\/insights$/.test(path) && req.method === 'POST') return json(res, 200, { report_run_id: 'rr_' + calls[key] });
    if (/^rr_\d+$/.test(path)) {
      // 1ª consulta: rodando; depois: pronto
      return json(res, 200, calls[key] === 1
        ? { async_status: 'Job Running', async_percent_completion: 40 }
        : { async_status: 'Job Completed', async_percent_completion: 100 });
    }
    if (/^rr_\d+\/insights$/.test(path)) return json(res, 200, { data: [row(day(-40), 'old1'), row(day(-41), 'old2')] });
    return json(res, 404, { error: { message: 'rota falsa não existe: ' + path, code: 100 } });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.META_GRAPH_BASE = `http://127.0.0.1:${server.address().port}`;
  process.env.META_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  process.env.META_BACKFILL_DAYS = '60';
  process.env.META_TEST = '1';
});
after(() => server?.close());

const load = () => import('../../supabase/functions/meta-ads/index.ts');

test('criptografia: ida e volta, e o texto guardado não contém o token', async () => {
  const m = await load();
  const enc = await m.encrypt(GOOD);
  assert.ok(enc.startsWith('v1:'));
  assert.ok(!enc.includes(GOOD));
  assert.equal(await m.decrypt(enc), GOOD);
});

test('normalize usa um único action_type por métrica (sem contar em dobro)', async () => {
  const m = await load();
  const n = m.normalize(row('2026-12-01', 'ad1'));
  assert.equal(n.leads, 3);            // lead + lead_grouped não somam
  assert.equal(n.messages, 2);
  assert.equal(n.landing_page_views, 20);
  assert.equal(n.purchase_value, 99.9);
  assert.equal(n.spend, 10.5);
  assert.equal(n.link_clicks, 30);
});

test('coleta completa: contas, intraday com nova tentativa, histórico assíncrono e isolamento por agência', async () => {
  const m = await load();
  const sb = fakeDb();
  sb.tables.meta_connections.push(
    { id: 'conn-a', company_id: 'agencia-A', label: 'A', token_encrypted: await m.encrypt(GOOD), status: 'active', discovered_at: null },
    { id: 'conn-bad', company_id: 'agencia-A', label: 'velho', token_encrypted: await m.encrypt(BAD), status: 'active', discovered_at: null },
    { id: 'conn-b', company_id: 'agencia-B', label: 'B', token_encrypted: await m.encrypt(OTHER), status: 'active', discovered_at: null },
  );

  const s1 = await m.runTick(sb, { budgetMs: 60_000 });
  assert.equal(s1.connections, 3);

  // Contas descobertas com paginação; a desativada existe mas não é sincronizada
  const accA = sb.tables.meta_ad_accounts.filter(a => a.company_id === 'agencia-A').map(a => a.id).sort();
  assert.deepEqual(accA, ['act_1', 'act_2']);
  assert.equal(sb.tables.meta_ad_accounts.find(a => a.id === 'act_1').business_name, 'A');
  assert.ok(sb.tables.meta_ad_accounts.find(a => a.id === 'act_1').last_synced_at);
  assert.equal(sb.tables.meta_ad_accounts.find(a => a.id === 'act_2').last_synced_at, null);

  // Intraday: tentou de novo depois do erro 500 e leu as 2 páginas
  const sp = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(Date.now());
  const yest = new Date(`${sp}T12:00:00Z`); yest.setUTCDate(yest.getUTCDate() - 1);
  const today = sb.tables.meta_insights_daily.filter(r => r.company_id === 'agencia-A' && r.account_id === 'act_1' &&
    (r.date === sp || r.date === yest.toISOString().slice(0, 10)));
  assert.equal(today.length, 2);
  assert.equal(today[0].leads, 3);

  // Token inválido: conexão marcada para reconectar, sem vazar o token
  const bad = sb.tables.meta_connections.find(c => c.id === 'conn-bad');
  assert.equal(bad.status, 'invalid');
  assert.ok(!String(bad.last_error).includes(BAD));

  // Histórico entrou na fila (60 dias em janelas de 30)
  const jobs = sb.tables.meta_report_jobs.filter(j => j.account_id === 'act_1' && j.job === 'backfill');
  assert.ok(jobs.length >= 2);

  // Mais rodadas até a fila terminar (inicia → consulta → grava)
  for (let i = 0; i < 6 && sb.tables.meta_report_jobs.some(j => ['queued', 'running'].includes(j.status)); i++) {
    await m.runTick(sb, { budgetMs: 60_000 });
  }
  assert.ok(sb.tables.meta_report_jobs.every(j => j.status === 'done'), JSON.stringify(sb.tables.meta_report_jobs.map(j => [j.job, j.status, j.error])));
  assert.ok(sb.tables.meta_ad_accounts.find(a => a.id === 'act_1').backfilled_at);
  assert.ok(sb.tables.meta_insights_daily.some(r => r.account_id === 'act_1' && r.ad_id === 'old1'));

  // Isolamento: dados de cada agência ficam com o company_id dela
  assert.ok(sb.tables.meta_insights_daily.filter(r => r.account_id === 'act_9').every(r => r.company_id === 'agencia-B'));
  assert.ok(sb.tables.meta_insights_daily.filter(r => r.account_id === 'act_1').every(r => r.company_id === 'agencia-A'));

  // Orçamento em centavos convertido
  assert.equal(sb.tables.meta_campaigns.find(c => c.id === 'c1' && c.company_id === 'agencia-A').daily_budget, 50);
});

test('o token nunca vai na URL (só no cabeçalho Authorization)', () => {
  assert.ok(seen.length > 10);
  for (const r of seen) {
    assert.ok(!r.query.includes('access_token'), r.path);
    assert.ok(![GOOD, BAD, OTHER].some(t => r.query.includes(t)), r.path);
  }
});

test('atualizar agora (force) refaz só hoje/ontem da agência pedida', async () => {
  const m = await load();
  const sb = fakeDb();
  sb.tables.meta_connections.push(
    { id: 'conn-a', company_id: 'agencia-A', label: 'A', token_encrypted: await m.encrypt(GOOD), status: 'active', discovered_at: new Date().toISOString() },
    { id: 'conn-b', company_id: 'agencia-B', label: 'B', token_encrypted: await m.encrypt(OTHER), status: 'active', discovered_at: new Date().toISOString() },
  );
  sb.tables.meta_ad_accounts.push(
    { company_id: 'agencia-A', id: 'act_1', connection_id: 'conn-a', currency: 'BRL', timezone_name: 'America/Sao_Paulo', account_status: 1, sync_enabled: true, last_synced_at: new Date().toISOString(), backfill_queued_at: new Date().toISOString() },
    { company_id: 'agencia-B', id: 'act_9', connection_id: 'conn-b', currency: 'BRL', timezone_name: 'America/Sao_Paulo', account_status: 1, sync_enabled: true, last_synced_at: null, backfill_queued_at: new Date().toISOString() },
  );
  const before9 = calls['GET act_9/insights'] ?? 0;
  const s = await m.runTick(sb, { company: 'agencia-A', force: true, budgetMs: 30_000 });
  assert.equal(s.connections, 1);
  assert.equal(calls['GET act_9/insights'] ?? 0, before9, 'não pode coletar outra agência');
  assert.ok(sb.tables.meta_insights_daily.some(r => r.company_id === 'agencia-A'));
  assert.equal(sb.tables.meta_report_jobs.length, 0);
});

test('agendador sem o segredo certo é recusado', async () => {
  const m = await load();
  const sb = fakeDb('s'.repeat(40));
  const res = await m.handle(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 'errado'.repeat(8) }, body: '{"action":"tick"}' }), sb);
  assert.equal(res.status, 401);
  const ok = await m.handle(new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': 's'.repeat(40) }, body: '{"action":"tick"}' }), sb);
  assert.equal(ok.status, 200);
  const noAuth = await m.handle(new Request('http://x', { method: 'POST', body: '{"action":"sync"}' }), sb);
  assert.equal(noAuth.status, 401);
});

test('redact apaga tokens de mensagens de erro', async () => {
  const m = await load();
  const msg = m.redact(new Error(`falhou https://graph.facebook.com/x?access_token=${GOOD}&a=1 e ${GOOD}`));
  assert.ok(!msg.includes(GOOD));
});
