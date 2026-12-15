import { useState } from 'react';
import { AlertTriangle, CheckCircle2, KeyRound, Loader2, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useClientsStore } from '../../store/clientsStore';
import { ACCOUNT_STATUS, metaAds, type MetaStatus } from '../../lib/metaAds';

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const inp = 'w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';

/** Conexões (tokens) e contas de anúncio da agência. */
export const AdsSetup = ({ status, onChange, canEdit, canLink }: {
  status: MetaStatus | null; onChange: () => Promise<void>; canEdit: boolean; canLink: boolean;
}) => {
  const clients = useClientsStore(s => s.clients);
  const [label, setLabel] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key); setMsg(null);
    try { const t = await fn(); if (t) setMsg({ ok: true, text: t }); await onChange(); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    finally { setBusy(null); }
  };

  const connect = () => run('connect', async () => {
    const r = await metaAds.call<{ accounts: number }>('connect', { label: label.trim() || 'Meta Ads', token: token.trim() });
    setToken(''); setLabel('');
    return r.accounts
      ? `Conectado. ${r.accounts} conta(s) de anúncio encontradas. O histórico começa a carregar na próxima coleta (até 20 min).`
      : 'Conectado, mas nenhuma conta de anúncio foi encontrada. Atribua as contas ao usuário do sistema no Business Manager e clique em "Atualizar contas".';
  });

  const connectFacebook = async () => {
    setBusy('facebook'); setMsg(null);
    try {
      const r = await metaAds.call<{ url: string }>('oauth_start');
      window.location.assign(r.url);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
      setBusy(null);
    }
  };

  const connections = status?.connections ?? [];
  const accounts = status?.accounts ?? [];

  return (
    <div className="space-y-5">
      {msg && (
        <p className={`text-sm rounded-lg px-3 py-2 border ${msg.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'}`}>{msg.text}</p>
      )}

      {/* Conexões */}
      <div className="bg-white rounded-xl border border-slate-200">
        <div className="px-4 sm:px-5 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Conexões com a Meta</h3>
        </div>
        <div className="divide-y divide-slate-100">
          {connections.map(c => (
            <div key={c.id} className="px-4 sm:px-5 py-3 flex flex-wrap items-start gap-3">
              <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${c.status === 'active' ? 'bg-emerald-50 text-emerald-600' : 'bg-red-50 text-red-600'}`}>
                {c.status === 'active' ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              </div>
              <div className="flex-1 min-w-[200px]">
                <p className="text-sm font-medium text-slate-900">{c.label}</p>
                <p className="text-xs text-slate-500">
                  {c.meta_user_name ?? 'Usuário do sistema'} · {c.status === 'active' ? 'ativa' : 'precisa reconectar'} ·
                  {c.expires_at ? ` expira em ${new Date(c.expires_at).toLocaleDateString('pt-BR')}` : ' não expira'} · contas atualizadas {when(c.discovered_at)}
                </p>
                {c.last_error && <p className="text-xs text-red-600 mt-1 break-words">{c.last_error}</p>}
              </div>
              <div className="flex gap-1.5">
                <button onClick={() => run(`disc:${c.id}`, async () => { const r = await metaAds.call<{ accounts: number }>('discover', { connectionId: c.id }); return `${r.accounts} conta(s) encontradas.`; })}
                  disabled={!!busy} className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                  {busy === `disc:${c.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}Atualizar contas
                </button>
                {canEdit && (
                  <button onClick={() => {
                    if (!confirm(`Remover a conexão "${c.label}"? Os números das contas dela serão apagados do sistema. (Para revogar o token de vez, exclua-o também no Business Manager.)`)) return;
                    void run(`del:${c.id}`, async () => { await metaAds.call('disconnect', { connectionId: c.id }); return 'Conexão removida.'; });
                  }} disabled={!!busy} className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50">
                    {busy === `del:${c.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}Remover
                  </button>
                )}
              </div>
            </div>
          ))}
          {!connections.length && <p className="px-5 py-4 text-sm text-slate-500">Nenhuma conexão ainda.</p>}
        </div>

        {canEdit && (
          <div className="border-t border-slate-200 px-4 sm:px-5 py-4 flex flex-wrap items-center gap-3">
            <button onClick={connectFacebook} disabled={!!busy}
              className="flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#1877F2] hover:bg-[#166FE5] text-white text-sm font-semibold disabled:opacity-60">
              {busy === 'facebook' ? <Loader2 className="w-4 h-4 animate-spin" /> : (
                <svg aria-hidden="true" viewBox="0 0 24 24" className="w-4 h-4 fill-current"><path d="M24 12.07C24 5.41 18.63 0 12 0S0 5.41 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.7 4.53-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07z" /></svg>
              )}
              {connections.length ? 'Conectar outra conta com Facebook' : 'Conectar com Facebook'}
            </button>
            <p className="text-xs text-slate-500 flex-1 min-w-[220px]">
              Você escolhe o portfólio e as contas de anúncio no Facebook. Pedimos só leitura dos relatórios (ads_read): nada é alterado nas campanhas.
            </p>
          </div>
        )}

        {canEdit ? (
          <details className="border-t border-slate-200 px-4 sm:px-5 py-4 space-y-3 group">
            <summary className="text-sm font-medium text-slate-900 flex items-center gap-1.5 cursor-pointer list-none"><KeyRound className="w-4 h-4 text-slate-500" />Avançado: conectar com token do usuário do sistema</summary>
            <ol className="text-xs text-slate-500 list-decimal pl-4 space-y-0.5">
              <li>Business Manager → Configurações do negócio → Usuários do sistema → escolha o usuário.</li>
              <li>Atribua a ele as contas de anúncio com a permissão <b>Ver desempenho</b>.</li>
              <li>Clique em <b>Gerar token</b>, escolha o app, validade <b>Nunca</b> e marque só <b>ads_read</b>.</li>
              <li>Cole o token abaixo. Ele é guardado criptografado e não aparece mais em lugar nenhum.</li>
            </ol>
            <div className="grid sm:grid-cols-[200px_1fr_auto] gap-2">
              <input value={label} onChange={e => setLabel(e.target.value)} maxLength={80} placeholder="Nome (ex.: BM Aclive)" className={inp} />
              <input value={token} onChange={e => setToken(e.target.value)} type="password" autoComplete="off" spellCheck={false} placeholder="Token (EAA…)" className={inp} />
              <button onClick={connect} disabled={!!busy || token.trim().length < 40}
                className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50">
                {busy === 'connect' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}Conectar
              </button>
            </div>
          </details>
        ) : (
          <p className="border-t border-slate-200 px-5 py-3 text-xs text-slate-500">Só o administrador da agência conecta ou remove tokens.</p>
        )}
      </div>

      {/* Contas */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-4 sm:px-5 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Contas de anúncio</h3>
          <p className="text-xs text-slate-500 mt-0.5">Vincule cada conta ao cliente para filtrar o painel por cliente. Desligue a coleta das contas que não quer acompanhar.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-slate-500 bg-slate-50">
              <tr>
                <th className="text-left font-medium px-4 py-2">Conta</th>
                <th className="text-left font-medium px-3 py-2">Cliente</th>
                <th className="text-left font-medium px-3 py-2">Situação</th>
                <th className="text-left font-medium px-3 py-2">Última coleta</th>
                <th className="text-center font-medium px-4 py-2">Coletar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accounts.map(a => (
                <tr key={a.id}>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-slate-900">{a.name ?? a.id}</p>
                    <p className="text-[11px] text-slate-400">{a.id.replace('act_', '')}{a.business_name ? ` · ${a.business_name}` : ''}{a.currency ? ` · ${a.currency}` : ''}</p>
                  </td>
                  <td className="px-3 py-2.5">
                    <select value={a.client_id ?? ''} disabled={!canLink || !!busy}
                      onChange={e => run(`link:${a.id}`, () => metaAds.linkClient(a.id, e.target.value || null))}
                      className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-sm max-w-[200px] disabled:opacity-60">
                      <option value="">— sem cliente —</option>
                      {clients.map(c => <option key={c.id} value={c.id}>{c.companyName}</option>)}
                    </select>
                  </td>
                  <td className="px-3 py-2.5 text-xs">
                    <span className={a.account_status === 1 ? 'text-emerald-700' : 'text-amber-700'}>{ACCOUNT_STATUS[a.account_status ?? 0] ?? `Status ${a.account_status}`}</span>
                    {a.sync_enabled && a.backfill_pending > 0 && <p className="text-slate-400">carregando histórico…</p>}
                    {a.last_error && <p className="text-red-600 max-w-[260px] truncate" title={a.last_error}>{a.last_error}</p>}
                  </td>
                  <td className={`px-3 py-2.5 text-xs ${a.stale ? 'text-amber-700' : 'text-slate-500'}`}>{when(a.last_synced_at)}</td>
                  <td className="px-4 py-2.5 text-center">
                    <input type="checkbox" checked={a.sync_enabled} disabled={!canLink || !!busy} className="w-4 h-4 accent-blue-600"
                      onChange={e => run(`sync:${a.id}`, () => metaAds.setSync(a.id, e.target.checked))} />
                  </td>
                </tr>
              ))}
              {!accounts.length && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">As contas aparecem aqui depois de conectar.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {/* Erros recentes */}
      {!!status?.recent_errors.length && (
        <div className="bg-white rounded-xl border border-slate-200">
          <div className="px-4 sm:px-5 py-3 border-b border-slate-200"><h3 className="text-sm font-semibold text-slate-900">Falhas nas últimas 24 horas</h3></div>
          <ul className="divide-y divide-slate-100 text-xs">
            {status.recent_errors.map((e, i) => (
              <li key={i} className="px-4 sm:px-5 py-2 flex flex-wrap gap-x-3">
                <span className="text-slate-500">{when(e.started_at)}</span>
                <span className="font-medium text-slate-700">{e.job}{e.account_id ? ` · ${e.account_id}` : ''}</span>
                <span className="text-red-600 break-words flex-1 min-w-[200px]">{e.error}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
