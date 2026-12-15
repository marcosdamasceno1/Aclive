import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { metaAds } from '../lib/metaAds';

/** Retorno do "Conectar com Facebook" (Login do Facebook para Empresas): /meta/callback?code=…&state=… */
export const MetaCallback = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const ran = useRef(false);
  // Lido uma vez: o code só vale uma vez
  const [input] = useState(() => ({ code: params.get('code'), st: params.get('state'), denied: params.get('error') ?? params.get('error_reason') }));
  const invalid = !!input.denied || !input.code || !input.st;
  const [state, setState] = useState<'loading' | 'ok' | 'error'>(invalid ? 'error' : 'loading');
  const [message, setMessage] = useState(invalid
    ? (input.denied ? 'A conexão foi cancelada no Facebook.' : 'O Facebook não devolveu os dados da conexão. Tente de novo.')
    : 'Conectando sua conta do Facebook…');

  useEffect(() => {
    if (ran.current) return; // StrictMode roda o efeito duas vezes
    ran.current = true;
    // Tira o code da barra de endereço (e do histórico) antes de usar
    window.history.replaceState(null, '', '/meta/callback');
    if (invalid || !input.code || !input.st) return;
    metaAds.call<{ accounts: number }>('oauth_callback', { code: input.code, state: input.st })
      .then(r => {
        setState('ok');
        setMessage(r.accounts
          ? `Conectado! ${r.accounts} conta(s) de anúncio encontradas. O histórico começa a carregar na próxima coleta (até 20 min).`
          : 'Conectado, mas nenhuma conta de anúncio foi liberada. Conecte de novo e marque as contas de anúncio no Facebook.');
      })
      .catch(e => { setState('error'); setMessage(e instanceof Error ? e.message : String(e)); });
  }, [input, invalid]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="bg-white rounded-xl border border-slate-200 p-6 max-w-md w-full text-center space-y-4">
        <div className={`w-12 h-12 rounded-full mx-auto flex items-center justify-center ${state === 'error' ? 'bg-red-50 text-red-600' : state === 'ok' ? 'bg-emerald-50 text-emerald-600' : 'bg-blue-50 text-blue-600'}`}>
          {state === 'loading' ? <Loader2 className="w-6 h-6 animate-spin" /> : state === 'ok' ? <CheckCircle2 className="w-6 h-6" /> : <AlertTriangle className="w-6 h-6" />}
        </div>
        <h1 className="text-lg font-semibold text-slate-900">Conexão com o Facebook</h1>
        <p className={`text-sm ${state === 'error' ? 'text-red-700' : 'text-slate-600'}`}>{message}</p>
        {state !== 'loading' && (
          <button onClick={() => navigate('/ads?tab=setup', { replace: true })}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium">
            Ir para Contas e conexão
          </button>
        )}
      </div>
    </div>
  );
};
