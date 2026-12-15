import type { ReactNode } from 'react';
import { LEGAL } from './legal';

export const Mail = () => <a className="underline" href={`mailto:${LEGAL.email}`}>{LEGAL.email}</a>;

/** Layout das páginas públicas (sem login). */
export const LegalLayout = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="min-h-screen bg-white">
    <main className="mx-auto max-w-3xl px-6 py-12 text-slate-700">
      <a href="/" className="text-sm font-semibold text-blue-600">{LEGAL.produto}</a>
      <h1 className="mt-4 text-3xl font-bold text-slate-900">{title}</h1>
      <p className="mt-2 text-sm text-slate-500">Última atualização: {LEGAL.atualizadoEm}</p>
      <div className="mt-8 space-y-4 leading-relaxed [&_h2]:mt-8 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-slate-900 [&_ul]:list-disc [&_ul]:pl-6 [&_li]:mt-1">
        {children}
      </div>
      <footer className="mt-12 border-t border-slate-200 pt-6 text-sm text-slate-500 space-y-2">
        <p>
          {LEGAL.razaoSocial}{LEGAL.cnpj && ` · CNPJ ${LEGAL.cnpj}`}{LEGAL.endereco && ` · ${LEGAL.endereco}`} · <Mail />
        </p>
        <p className="space-x-4">
          <a className="underline" href="/privacidade">Privacidade</a>
          <a className="underline" href="/termos">Termos de uso</a>
          <a className="underline" href="/exclusao-de-dados">Exclusão de dados</a>
        </p>
      </footer>
    </main>
  </div>
);
