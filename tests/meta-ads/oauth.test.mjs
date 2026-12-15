// "Conectar com Facebook" (Login do Facebook para Empresas) e avisos da Meta
// (exclusão de dados / app removido), contra uma Meta e um Supabase Auth falsos.
// Rodar: npm run test:meta
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { fakeDb } from './fake-db.mjs';

const TOKEN = 'EAAOauthToken' + 'z'.repeat(60);
const APP_SECRET = 'segredo-do-app';
const seen = [];
let server, base;
let insightsOk = true;  // a leitura de insights funciona com o token?
let debugData = null; // resposta do debug_token (null = padrão do Login para Empresas)

const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise(r => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => r(b)); });
const users = {
  'jwt-admin': { id: 'user-1', aud: 'authenticated', app_metadata: { company_id: 'agencia-A', role: 'admin' } },
  'jwt-manager': { id: 'user-2', aud: 'authenticated', app_metadata: { company_id: 'agencia-A', role: 'manager' } },
};

before(async () => {
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const body = await readBody(req);
    seen.push({ method: req.method, path: u.pathname, query: u.search, body });
    const auth = (req.headers.authorization ?? '').replace(/^Bearer /, '');

    // Supabase Auth
    if (u.pathname === '/auth/v1/user') return users[auth] ? json(res, 200, users[auth]) : json(res, 401, { message: 'invalid jwt' });

    const path = u.pathname.replace(/^\/v26\.0\//, '');
    if (path === 'oauth/access_token' && req.method === 'POST') {
      const p = new URLSearchParams(body);
      if (p.get('client_secret') !== APP_SECRET || p.get('redirect_uri') !== 'https://growthexpert.com.br/meta/callback') return json(res, 400, { error: { message: 'bad app', code: 1 } });
      if (p.get('code') !== 'good-code') return json(res, 400, { error: { message: 'This authorization code has expired.', code: 100 } });
      return json(res, 200, { access_token: TOKEN, token_type: 'bearer' });
    }
    // Igual ao Login para Empresas: ads_read só em granular_scopes
    if (path === 'debug_token') return json(res, 200, { data: debugData ?? { is_valid: true, type: 'SYSTEM_USER', scopes: ['public_profile'], granular_scopes: [{ scope: 'ads_read', target_ids: ['77'] }], expires_at: 0 } });
    if (auth !== TOKEN) return json(res, 400, { error: { message: 'Invalid OAuth access token', code: 190 } });
    if (path === 'me') return json(res, 200, { id: 'su-oauth', name: 'Growth Expert (sistema)' });
    if (path === 'act_77/insights' && insightsOk) return json(res, 200, { data: [{ spend: '1.00' }] });
    if (path === 'act_77/insights') return json(res, 400, { error: { message: '(#200) Ad account owner has NOT grant ads_management or ads_read permission', code: 200 } });
    if (path === 'me/adaccounts') return json(res, 200, { data: [{ id: 'act_77', name: 'Cliente OAuth', currency: 'BRL', timezone_name: 'America/Sao_Paulo', account_status: 1 }] });
    return json(res, 404, { error: { message: 'rota falsa não existe: ' + path, code: 100 } });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, {
    META_GRAPH_BASE: base, SUPABASE_URL: base, SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
    META_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'), META_APP_ID: '1041177581815600',
    META_APP_SECRET: APP_SECRET, META_LOGIN_CONFIG_ID: '4192077927760144', META_TEST: '1',
  });
});
after(() => server?.close());

const load = () => import('../../supabase/functions/meta-ads/index.ts');
const call = async (m, sb, jwt, body) => {
  const res = await m.handle(new Request('http://x/functions/v1/meta-ads', {
    method: 'POST', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), sb);
  return { status: res.status, body: await res.json() };
};
const signed = (payload, secret = APP_SECRET) => {
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${createHmac('sha256', secret).update(p).digest('base64url')}.${p}`;
};
const metaCallback = (m, sb, kind, signedRequest) => m.handle(new Request(`http://x/functions/v1/meta-ads?meta_callback=${kind}`, {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ signed_request: signedRequest }),
}), sb);

test('state do OAuth: vale para a mesma agência e usuário por 15 min, e não pode ser adulterado', async () => {
  const m = await load();
  const now = Date.now();
  const s = await m.signOAuthState('agencia-A', 'user-1', now);
  assert.equal(await m.verifyOAuthState(s, 'agencia-A', 'user-1', now + 60_000), true);
  assert.equal(await m.verifyOAuthState(s, 'agencia-B', 'user-1', now), false, 'outra agência');
  assert.equal(await m.verifyOAuthState(s, 'agencia-A', 'user-2', now), false, 'outro usuário');
  assert.equal(await m.verifyOAuthState(s, 'agencia-A', 'user-1', now + 16 * 60_000), false, 'expirado');
  const [p, sig] = s.split('.');
  const forged = Buffer.from(JSON.stringify({ c: 'agencia-B', u: 'user-1', t: now, n: 'x' })).toString('base64url');
  assert.equal(await m.verifyOAuthState(`${forged}.${sig}`, 'agencia-B', 'user-1', now), false, 'payload trocado');
  assert.equal(await m.verifyOAuthState(`${p}.AAAA`, 'agencia-A', 'user-1', now), false, 'assinatura errada');
  assert.equal(await m.verifyOAuthState('lixo', 'agencia-A', 'user-1', now), false);
});

test('oauth_start devolve o diálogo do Login para Empresas com config_id, retorno e state', async () => {
  const m = await load();
  const { status, body } = await call(m, fakeDb(), 'jwt-admin', { action: 'oauth_start' });
  assert.equal(status, 200);
  const u = new URL(body.url);
  assert.equal(u.origin + u.pathname, 'https://www.facebook.com/v26.0/dialog/oauth');
  assert.equal(u.searchParams.get('client_id'), '1041177581815600');
  assert.equal(u.searchParams.get('config_id'), '4192077927760144');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://growthexpert.com.br/meta/callback');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.ok(await m.verifyOAuthState(u.searchParams.get('state'), 'agencia-A', 'user-1'));
  assert.ok(!body.url.includes(APP_SECRET));
});

test('só o administrador conecta pelo Facebook', async () => {
  const m = await load();
  assert.equal((await call(m, fakeDb(), 'jwt-manager', { action: 'oauth_start' })).status, 403);
  assert.equal((await call(m, fakeDb(), 'jwt-manager', { action: 'oauth_callback', code: 'good-code', state: 'x' })).status, 403);
  assert.equal((await call(m, fakeDb(), 'jwt-ninguem', { action: 'oauth_start' })).status, 401);
});

test('oauth_callback troca o code, salva a conexão criptografada e descobre as contas', async () => {
  const m = await load();
  const sb = fakeDb();
  const state = await m.signOAuthState('agencia-A', 'user-1');
  const { status, body } = await call(m, sb, 'jwt-admin', { action: 'oauth_callback', code: 'good-code', state });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.accounts, 1);
  const c = sb.tables.meta_connections[0];
  assert.equal(c.company_id, 'agencia-A');
  assert.equal(c.meta_user_id, 'su-oauth');
  assert.equal(c.token_type, 'system_user');
  assert.ok(!c.token_encrypted.includes(TOKEN));
  assert.equal(await m.decrypt(c.token_encrypted), TOKEN);
  assert.deepEqual(sb.tables.meta_ad_accounts.map(a => [a.company_id, a.id, a.connection_id]), [['agencia-A', 'act_77', c.id]]);
  assert.ok(!JSON.stringify(body).includes(TOKEN), 'o token não volta para o navegador');

  // Conectar de novo com o mesmo usuário da Meta não duplica
  const again = await call(m, sb, 'jwt-admin', { action: 'oauth_callback', code: 'good-code', state: await m.signOAuthState('agencia-A', 'user-1') });
  assert.equal(again.status, 200);
  assert.equal(sb.tables.meta_connections.length, 1);

  // O segredo do app e o token não vão em URL. Exceção: debug_token, que pela própria API da Meta
  // recebe o token inspecionado em input_token (chamada servidor → Meta, por HTTPS, sem log).
  for (const r of seen) {
    assert.ok(!r.query.includes(APP_SECRET), r.path);
    if (r.path.endsWith('/debug_token')) continue;
    assert.ok(!r.query.includes(TOKEN), r.path);
  }
});

test('oauth_callback recusa state de outro usuário e code inválido sem salvar nada', async () => {
  const m = await load();
  const sb = fakeDb();
  const other = await call(m, sb, 'jwt-admin', { action: 'oauth_callback', code: 'good-code', state: await m.signOAuthState('agencia-A', 'user-2') });
  assert.equal(other.status, 400);
  const bad = await call(m, sb, 'jwt-admin', { action: 'oauth_callback', code: 'expired-code', state: await m.signOAuthState('agencia-A', 'user-1') });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /Facebook recusou/);
  assert.equal(sb.tables.meta_connections.length, 0);
});

test('aviso de exclusão da Meta: apaga só as conexões desse usuário e devolve url + código', async () => {
  const m = await load();
  const sb = fakeDb();
  const enc = await m.encrypt(TOKEN);
  sb.tables.meta_connections.push(
    { id: 'c-alvo', company_id: 'agencia-A', label: 'FB', token_encrypted: enc, status: 'active', meta_user_id: '5550001' },
    { id: 'c-outra', company_id: 'agencia-B', label: 'FB', token_encrypted: enc, status: 'active', meta_user_id: '9990002' },
  );
  sb.tables.meta_ad_accounts.push({ company_id: 'agencia-A', id: 'act_1', connection_id: 'c-alvo' });
  sb.tables.meta_insights_daily.push({ company_id: 'agencia-A', account_id: 'act_1', date: '2026-12-01', ad_id: 'a' });
  sb.tables.meta_campaigns.push({ company_id: 'agencia-A', account_id: 'act_1', id: 'c1' });

  const res = await metaCallback(m, sb, 'deletion', signed({ algorithm: 'HMAC-SHA256', user_id: '5550001', issued_at: 1 }));
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.ok(b.confirmation_code);
  assert.equal(b.url, `https://growthexpert.com.br/exclusao-de-dados?codigo=${encodeURIComponent(b.confirmation_code)}`);
  assert.deepEqual(sb.tables.meta_connections.map(c => c.id), ['c-outra']);
  assert.equal(sb.tables.meta_insights_daily.length, 0);
  assert.equal(sb.tables.meta_campaigns.length, 0);
});

test('aviso de app removido funciona, e assinatura falsa é recusada', async () => {
  const m = await load();
  const sb = fakeDb();
  sb.tables.meta_connections.push({ id: 'c1', company_id: 'agencia-A', label: 'FB', token_encrypted: 'v1:x:y', status: 'active', meta_user_id: '123' });
  const forged = await metaCallback(m, sb, 'deauthorize', signed({ algorithm: 'HMAC-SHA256', user_id: '123' }, 'outro-segredo'));
  assert.equal(forged.status, 400);
  assert.equal(sb.tables.meta_connections.length, 1);
  const ok = await metaCallback(m, sb, 'deauthorize', signed({ algorithm: 'HMAC-SHA256', user_id: '123' }));
  assert.equal(ok.status, 200);
  assert.equal(sb.tables.meta_connections.length, 0);
});

test('sem ads_read em scopes nem em granular_scopes: recusa e mostra as permissões recebidas', async () => {
  const m = await load();
  const sb = fakeDb();
  debugData = { is_valid: true, type: 'SYSTEM_USER', scopes: ['public_profile'], granular_scopes: [{ scope: 'business_management' }], expires_at: 0 };
  insightsOk = false;
  try {
    const r = await call(m, sb, 'jwt-admin', { action: 'oauth_callback', code: 'good-code', state: await m.signOAuthState('agencia-A', 'user-1') });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /permissões recebidas: public_profile, business_management; teste de leitura: \(#200\)/);
    assert.equal(sb.tables.meta_connections.length, 0);
  } finally { debugData = null; insightsOk = true; }
});

test('debug_token só com public_profile, mas a leitura funciona: aceita a conexão', async () => {
  const m = await load();
  const sb = fakeDb();
  debugData = { is_valid: true, type: 'SYSTEM_USER', scopes: ['public_profile'], expires_at: 0 };
  try {
    const r = await call(m, sb, 'jwt-admin', { action: 'oauth_callback', code: 'good-code', state: await m.signOAuthState('agencia-A', 'user-1') });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(sb.tables.meta_connections.length, 1);
  } finally { debugData = null; }
});
