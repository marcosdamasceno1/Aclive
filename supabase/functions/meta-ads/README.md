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
4. No sistema: Tráfego pago → Contas e conexão → cole o token do usuário do sistema.

## Jobs (por conta, no fuso da conta)
- intraday: ontem + hoje, se a última coleta tem mais de 15 min.
- daily (depois das 3h): campanhas + 7 dias.
- reprocess (depois das 4h): 28 dias, por relatório assíncrono.
- backfill: histórico de conta nova (`META_BACKFILL_DAYS`), em janelas de 30 dias.
- descoberta de contas novas: de hora em hora por conexão.

Regras mantidas: token nunca em log/URL/resposta, só `ads_read`, alcance/frequência fora dos totais.
