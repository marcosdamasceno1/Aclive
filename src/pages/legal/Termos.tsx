import { LegalLayout, Mail } from './LegalLayout';
import { LEGAL } from './legal';

export const Termos = () => (
  <LegalLayout title="Termos de Uso">
    <p>Estes termos valem para o uso do {LEGAL.produto}, operado por {LEGAL.razaoSocial}. Ao criar uma conta ou usar a plataforma, você concorda com eles.</p>

    <h2>1. O serviço</h2>
    <p>
      O {LEGAL.produto} oferece ferramentas de gestão para agências e empresas, incluindo um painel que reúne as métricas das
      campanhas de tráfego pago das contas de anúncio que você conectar.
    </p>

    <h2>2. Sua conta</h2>
    <ul>
      <li>Você responde pelas informações cadastradas e por manter sua senha em sigilo.</li>
      <li>Você responde pelo que fazem os usuários que convidar para a sua empresa na plataforma.</li>
    </ul>

    <h2>3. Conexão com a Meta</h2>
    <ul>
      <li>Ao conectar sua conta do Facebook, você declara ter autorização para compartilhar conosco os dados de desempenho das contas de anúncio escolhidas, inclusive de clientes que você gerencia.</li>
      <li>O acesso é somente de leitura. Você pode desconectar quando quiser, no {LEGAL.produto} ou nas configurações do Facebook.</li>
      <li>O uso desses dados também segue os Termos e Políticas da Meta.</li>
    </ul>

    <h2>4. Uso permitido</h2>
    <p>
      É proibido usar a plataforma para fins ilegais, tentar acessar dados de outras empresas, contornar limites técnicos,
      revender o acesso sem autorização ou violar políticas de serviços integrados, como a Meta.
    </p>

    <h2>5. Disponibilidade</h2>
    <p>
      Trabalhamos para manter o serviço no ar, mas ele pode passar por manutenção ou ficar indisponível por falhas de
      terceiros, como instabilidade nas APIs da Meta. Os números exibidos dependem dos dados entregues por essas plataformas.
    </p>

    <h2>6. Pagamento e cancelamento</h2>
    <p>
      Planos pagos seguem as condições contratadas. Você pode cancelar a qualquer momento. Depois do cancelamento, os dados
      seguem a <a className="underline" href="/privacidade">Política de Privacidade</a>.
    </p>

    <h2>7. Responsabilidade</h2>
    <p>
      O {LEGAL.produto} é uma ferramenta de análise: as decisões sobre campanhas e investimentos são suas. Na medida
      permitida pela lei, não respondemos por lucros cessantes ou danos indiretos decorrentes do uso do serviço.
    </p>

    <h2>8. Alterações e foro</h2>
    <p>
      Podemos alterar estes termos, avisando na plataforma. Nas relações de consumo vale o foro do domicílio do consumidor;
      nas relações entre empresas, o da sede de {LEGAL.razaoSocial}. Contato: <Mail />.
    </p>
  </LegalLayout>
);
