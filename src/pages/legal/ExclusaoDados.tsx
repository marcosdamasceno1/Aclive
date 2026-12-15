import { useSearchParams } from 'react-router-dom';
import { LegalLayout, Mail } from './LegalLayout';
import { LEGAL } from './legal';

/** /exclusao-de-dados — também recebe ?codigo=… (link que a Meta mostra depois de um pedido de exclusão). */
export const ExclusaoDados = () => {
  const [params] = useSearchParams();
  const codigo = (params.get('codigo') ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);

  return (
    <LegalLayout title="Exclusão de dados">
      {codigo && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
          <p><strong>Código de confirmação:</strong> {codigo}</p>
          <p><strong>Situação:</strong> concluída. Os dados recebidos da Meta ligados à sua conta foram apagados assim que recebemos o pedido.</p>
        </div>
      )}

      <p>Você pode apagar os dados que o {LEGAL.produto} recebeu da Meta (Facebook) de três formas:</p>

      <h2>1. Pelo Facebook</h2>
      <ul>
        <li>Abra <strong>Configurações do negócio → Integrações → Apps conectados</strong> no portfólio usado na conexão (ou, numa conta pessoal, Configurações e privacidade → Configurações → Apps e sites).</li>
        <li>Encontre o <strong>{LEGAL.produto}</strong> e clique em <strong>Remover</strong>.</li>
        <li>A Meta nos avisa na hora e apagamos o token, as contas e as métricas dessa conexão. Se você pedir a exclusão pelo Facebook, receberá um código para conferir nesta página.</li>
      </ul>

      <h2>2. Pelo {LEGAL.produto}</h2>
      <ul>
        <li>Em <strong>Tráfego pago → Contas e conexão</strong>, clique em <strong>Remover</strong> na conexão. Os números das contas dessa conexão são apagados junto.</li>
      </ul>

      <h2>3. Por e-mail</h2>
      <p>Escreva para <Mail /> com o assunto "Exclusão de dados" e o e-mail da sua conta. Respondemos em até 15 dias.</p>

      <h2>O que é apagado</h2>
      <p>O token de acesso, a lista de contas de anúncio e todas as métricas recebidas da Meta por essa conexão, salvo obrigação legal de guarda.</p>
    </LegalLayout>
  );
};
