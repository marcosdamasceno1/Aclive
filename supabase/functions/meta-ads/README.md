# meta-ads — Tráfego pago (Meta Ads)

Adaptação do módulo `meta-ads-sync` ao Growth Expert (Supabase, sem servidor Node).

| Módulo original (Node)            | Aqui                                                          |
|-----------------------------------|---------------------------------------------------------------|
| `sql/001_schema.sql`              | `supabase/migrations/meta_ads.sql` (com `company_id` e RLS)   |
| Express `/api/meta/*`             | Funções SQL `meta_summary`, `meta_daily`, `meta_campaigns_report`, `meta_ads_report`, `meta_status` (RLS por agência) |
| `node-cron`                       | `pg_cron` → `private.meta_cron_tick()` → esta função (`tick`) a cada 20 min |
| `scripts/connect.ts`              | Tela **Tráfego pago → Contas e conexão** (`action: connect`), só administrador |
| `ENCRYPTION_KEY` / AES-256-GCM    | `META_ENCRYPTION_KEY` / WebCrypto AES-256-GCM                 |
| `withLock`                        | Cada rodada tem prazo (120 s) e continua de onde parou na próxima |
| Relatório assíncrono com espera   | Fila `meta_report_jobs`: inicia, acompanha e grava entre rodadas |
| Teste com `META_GRAPH_BASE`       | `npm run test:meta` (API da Meta falsa + banco em memória)    |

## Instalação
1. SQL Editor: rode `supabase/migrations/meta_ads.sql`.
2. Edge Functions → Secrets: `META_ENCRYPTION_KEY` (32 bytes em base64; gere no SQL Editor com
   `select encode(extensions.gen_random_bytes(32), 'base64');`). Guarde uma cópia em lugar seguro:
   sem ela os tokens salvos não podem ser lidos. Opcionais: `META_APP_ID`, `META_APP_SECRET`,
   `META_API_VERSION` (v26.0), `META_BACKFILL_DAYS` (90), `META_REPROCESS_DAYS` (28).
3. Crie a função `meta-ads` com este `index.ts`, **Verify JWT desligado**.
4. No sistema: Tráfego pago → Contas e conexão → **Conectar com Facebook** (ou, em Avançado, cole o token do usuário do sistema).

## Conectar com Facebook (Login do Facebook para Empresas)
Secrets: `META_APP_ID=1041177581815600`, `META_APP_SECRET` (Configurações do app → Básico), `META_LOGIN_CONFIG_ID=4192077927760144`
e, se o endereço mudar, `APP_URL` (padrão `https://growthexpert.com.br`).

- `oauth_start` (só admin): devolve o link do diálogo da Meta com `config_id`, `redirect_uri = APP_URL/meta/callback`
  e um `state` assinado (HMAC) que amarra o retorno à agência e ao usuário por 15 min.
- `oauth_callback` (só admin): confere o `state`, troca o `code` pelo token (segredo do app no corpo do POST) e
  salva pelo mesmo caminho do `connect` (validação, criptografia, sem duplicar o mesmo usuário da Meta, descoberta).
- Rotas do front: `/meta/callback` (logado) e as públicas `/privacidade`, `/termos`, `/exclusao-de-dados`.

## Avisos da Meta (exclusão de dados e app removido)
No app da Meta → Login do Facebook para Empresas → Configurações:
- Desautorizar: `https://<projeto>.supabase.co/functions/v1/meta-ads?meta_callback=deauthorize`
- Exclusão de dados: `https://<projeto>.supabase.co/functions/v1/meta-ads?meta_callback=deletion`

A função confere a assinatura do `signed_request` com `META_APP_SECRET` e apaga na hora as conexões desse usuário da
Meta (e os números das contas delas). Na exclusão, devolve `url` + `confirmation_code` apontando para `/exclusao-de-dados`.

## Jobs (por conta, no fuso da conta)
- intraday: ontem + hoje, se a última coleta tem mais de 15 min.
- daily (depois das 3h): campanhas + 7 dias.
- reprocess (depois das 4h): 28 dias, por relatório assíncrono.
- backfill: histórico de conta nova (`META_BACKFILL_DAYS`), em janelas de 30 dias.
- descoberta de contas novas: de hora em hora por conexão.

Regras mantidas: token nunca em log/URL/resposta, só `ads_read`, alcance/frequência fora dos totais.
