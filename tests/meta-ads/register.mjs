// Permite rodar a Edge Function (Deno) no Node para os testes:
// - redireciona o import https://esm.sh/@supabase/supabase-js@2 para o pacote local
// - expõe Deno.env lendo process.env
import { register } from 'node:module';
globalThis.Deno = { env: { get: (k) => process.env[k] } };
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(spec, ctx, next) {
    if (spec.startsWith('https://esm.sh/@supabase/supabase-js')) return next('@supabase/supabase-js', ctx);
    return next(spec, ctx);
  }`), import.meta.url);
