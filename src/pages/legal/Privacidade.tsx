import { LegalLayout, Mail } from './LegalLayout';
import { LEGAL } from './legal';

export const Privacidade = () => (
  <LegalLayout title="Política de Privacidade">
    <p>
      Esta política explica como o {LEGAL.produto}, operado por {LEGAL.razaoSocial} ("nós"), coleta, usa, guarda e protege
      dados pessoais, de acordo com a Lei Geral de Proteção de Dados (Lei nº 13.709/2018, LGPD) e com os Termos da
      Plataforma da Meta.
    </p>

    <h2>1. Quem somos</h2>
    <p>
      O {LEGAL.produto} é uma plataforma de gestão para agências e empresas, com um painel de desempenho de tráfego pago.
      Para falar sobre privacidade, escreva para <Mail />.
    </p>

    <h2>2. Dados que coletamos</h2>
    <ul>
      <li><strong>Cadastro:</strong> nome, e-mail, empresa e dados de acesso à plataforma.</li>
      <li>
        <strong>Dados recebidos da Meta (Facebook), quando você conecta sua conta:</strong> identificador e nome do usuário
        do Meta usado na conexão; as contas de anúncio que você liberou (ID, nome, moeda, fuso e situação); e métricas de
        desempenho dessas contas, como investimento, impressões, alcance, cliques, leads, mensagens, compras e resultados por
        campanha, conjunto e anúncio.
      </li>
      <li><strong>Uso:</strong> registros técnicos de acesso (data, hora e IP) para segurança e auditoria.</li>
    </ul>

    <h2>3. Permissão da Meta que usamos</h2>
    <p>
      Pedimos somente a permissão <strong>ads_read</strong>, que permite <em>ler</em> relatórios de desempenho das contas
      de anúncio que você escolher. Não criamos, alteramos, pausamos nem excluímos anúncios, não publicamos nada em seu nome
      e não acessamos mensagens nem dados de pessoas que viram seus anúncios.
    </p>

    <h2>4. Para que usamos os dados</h2>
    <ul>
      <li>Mostrar painéis e relatórios de desempenho de anúncios para a sua empresa e para os clientes que você cadastrar.</li>
      <li>Atualizar esses números automaticamente ao longo do dia.</li>
      <li>Manter a conta segura, prevenir fraudes e cumprir obrigações legais.</li>
    </ul>
    <p>
      Não vendemos, alugamos nem compartilhamos dados recebidos da Meta com terceiros para publicidade, e não os usamos para
      criar perfis de pessoas nem para qualquer finalidade diferente das listadas acima.
    </p>

    <h2>5. Base legal</h2>
    <p>
      Tratamos os dados para executar o contrato com você (art. 7º, V, da LGPD), por legítimo interesse em manter o serviço
      seguro (art. 7º, IX) e para cumprir obrigações legais (art. 7º, II).
    </p>

    <h2>6. Guarda e segurança</h2>
    <p>
      O token de acesso da Meta é guardado criptografado (AES-256) e nunca é mostrado na interface. Os dados ficam em
      servidores de nuvem com acesso separado por empresa, conexão criptografada (HTTPS) e registro de auditoria. Só a sua
      empresa vê os números das contas que ela conectou.
    </p>

    <h2>7. Compartilhamento</h2>
    <p>
      Usamos provedores de infraestrutura (hospedagem e banco de dados) que tratam os dados apenas em nosso nome e com
      obrigação de sigilo. Podemos divulgar dados quando a lei ou uma ordem judicial exigir.
    </p>

    <h2>8. Por quanto tempo guardamos</h2>
    <p>
      Enquanto a conexão estiver ativa ou sua conta existir. Quando você remove a conexão no {LEGAL.produto}, remove o app
      nas configurações do Facebook ou pede a exclusão, apagamos na hora o token, as contas e as métricas recebidas da Meta,
      salvo obrigação legal de guarda.
    </p>

    <h2>9. Seus direitos</h2>
    <p>
      Você pode pedir confirmação, acesso, correção, portabilidade, anonimização ou exclusão dos seus dados e revogar o
      consentimento escrevendo para <Mail />. Veja também a página de <a className="underline" href="/exclusao-de-dados">exclusão de dados</a>.
    </p>

    <h2>10. Alterações</h2>
    <p>Podemos atualizar esta política. A data da última atualização fica no topo, e mudanças importantes são avisadas na plataforma.</p>
  </LegalLayout>
);
