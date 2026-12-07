import { useMemo, useRef, useState } from 'react';
import { X, Upload, FileSpreadsheet, CheckCircle, AlertTriangle, Loader2, Download } from 'lucide-react';
import { useLeadsStore } from '../../store/leadsStore';
import { useLeadBoardsStore, colorOf, statusForStage } from '../../store/leadBoardsStore';
import { readCsvFile, parseCsv, downloadCsv } from '../../lib/csv';
import type { Lead, LeadStatus } from '../../types';

type Field = 'ignore' | 'name' | 'phone' | 'email' | 'city' | 'category' | 'website' | 'address' | 'notes';

const FIELDS: { key: Field; label: string }[] = [
  { key: 'ignore', label: 'Não importar' },
  { key: 'name', label: 'Nome' },
  { key: 'phone', label: 'Telefone / WhatsApp' },
  { key: 'email', label: 'E-mail' },
  { key: 'city', label: 'Cidade' },
  { key: 'category', label: 'Segmento' },
  { key: 'website', label: 'Site' },
  { key: 'address', label: 'Endereço' },
  { key: 'notes', label: 'Observações' },
];

const GUESS: [Field, RegExp][] = [
  ['email', /e-?mail|^mail$/],
  ['phone', /telefone|celular|whats|fone|phone|^tel|contato tel/],
  ['name', /^nome|name|empresa|razao|cliente|^contato$|^title$|^lead$/],
  ['city', /cidade|city|municipio|localidade/],
  ['category', /segmento|categoria|category|ramo|nicho|atividade/],
  ['website', /^site|website|url|pagina/],
  ['address', /endereco|address|^rua|logradouro/],
  ['notes', /obs|nota|notes|descricao|comentario/],
];

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const phoneKey = (p?: string) => { const d = (p ?? '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-11) : ''; };
const emailKey = (e?: string) => (e ?? '').trim().toLowerCase();

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;

const guessMapping = (headers: string[]): Field[] => {
  const used = new Set<Field>();
  return headers.map(h => {
    const n = norm(h);
    for (const [field, re] of GUESS) {
      if (!used.has(field) && re.test(n)) { used.add(field); return field; }
    }
    return 'ignore';
  });
};

export const ImportCsvModal = ({ legacy, defaultBoardId, onClose }: { legacy: boolean; defaultBoardId: string; onClose: () => void }) => {
  const { leads, importLeads } = useLeadsStore();
  const { boards, tags, boardStages } = useLeadBoardsStore();
  const input = useRef<HTMLInputElement>(null);

  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Field[]>([]);
  const [hasHeader, setHasHeader] = useState(true);
  const [keepExtra, setKeepExtra] = useState(true);
  const [skipDup, setSkipDup] = useState(true);
  const [boardId, setBoardId] = useState(defaultBoardId);
  const [stageId, setStageId] = useState<string>(() => (legacy ? 'new' : boardStages(defaultBoardId)[0]?.id ?? ''));
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ inserted: number; skipped: number; error?: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const stages = useMemo(() => (legacy ? [] : boardStages(boardId)), [legacy, boardStages, boardId]);

  const loadFile = async (file: File) => {
    setErr(''); setDone(null);
    if (file.size > MAX_BYTES) { setErr('Arquivo maior que 5 MB. Divida em partes menores.'); return; }
    if (!/\.(csv|txt)$/i.test(file.name)) { setErr('Envie um arquivo .csv (no Excel: Arquivo → Salvar como → CSV).'); return; }
    const text = await readCsvFile(file);
    const all = parseCsv(text, MAX_ROWS + 1);
    if (all.length === 0) { setErr('O arquivo está vazio.'); return; }
    const width = Math.max(...all.map(r => r.length));
    const padded = all.map(r => [...r, ...Array(width - r.length).fill('')]);
    const head = padded[0].map((h, i) => h || `Coluna ${i + 1}`);
    const guessed = guessMapping(head);
    const looksLikeHeader = guessed.some(g => g !== 'ignore');
    setFileName(file.name);
    setHasHeader(looksLikeHeader);
    setHeaders(looksLikeHeader ? head : head.map((_, i) => `Coluna ${i + 1}`));
    setRows(padded);
    setMapping(looksLikeHeader ? guessed : head.map((_, i) => (i === 0 ? 'name' : 'ignore')));
  };

  const dataRows = useMemo(() => (hasHeader ? rows.slice(1) : rows), [rows, hasHeader]);

  // Monta os leads e calcula o que entra, o que é repetido e o que falta nome
  const plan = useMemo(() => {
    const existingPhones = new Set(leads.map(l => phoneKey(l.phone)).filter(Boolean));
    const existingEmails = new Set(leads.map(l => emailKey(l.email)).filter(Boolean));
    const seenPhones = new Set<string>(); const seenEmails = new Set<string>();
    const ok: Omit<Lead, 'id' | 'createdAt'>[] = [];
    let dup = 0, empty = 0;
    const stage = stages.find(s => s.id === stageId);
    const status: LeadStatus = legacy ? (stageId as LeadStatus) : stage ? statusForStage(stage, stages[0]?.id === stage.id) : 'new';
    for (const r of dataRows.slice(0, MAX_ROWS)) {
      const get = (f: Field) => r.filter((_, i) => mapping[i] === f).map(v => v.trim()).filter(Boolean).join(' ').slice(0, f === 'notes' ? 2000 : 250);
      const phone = get('phone'); const email = get('email');
      const name = (get('name') || phone || email).slice(0, 120);
      if (!name) { empty++; continue; }
      const pk = phoneKey(phone); const ek = emailKey(email);
      const isDup = (pk && (existingPhones.has(pk) || seenPhones.has(pk))) || (ek && (existingEmails.has(ek) || seenEmails.has(ek)));
      if (pk) seenPhones.add(pk); if (ek) seenEmails.add(ek);
      if (isDup && skipDup) { dup++; continue; }
      const extra = keepExtra
        ? r.map((v, i) => (mapping[i] === 'ignore' && v.trim() ? `${headers[i]}: ${v.trim()}` : '')).filter(Boolean).join('\n')
        : '';
      const notes = [get('notes'), extra].filter(Boolean).join('\n').slice(0, 3000);
      ok.push({
        name,
        phone: phone || undefined,
        email: email || undefined,
        city: get('city') || undefined,
        category: get('category') || undefined,
        website: get('website') || undefined,
        address: get('address') || undefined,
        notes: notes || undefined,
        status,
        source: 'manual',
        ...(legacy ? {} : { boardId, stageId: stageId || null, tagIds }),
      });
    }
    return { ok, dup, empty, overLimit: Math.max(0, dataRows.length - MAX_ROWS) };
  }, [dataRows, mapping, headers, leads, skipDup, keepExtra, boardId, stageId, tagIds, stages, legacy]);

  const handleImport = async () => {
    if (!plan.ok.length) return;
    setBusy(true); setErr('');
    const res = await importLeads(plan.ok);
    setBusy(false);
    setDone({ inserted: res.inserted, skipped: plan.dup + plan.empty, error: res.error });
  };

  const template = () => downloadCsv('modelo-importacao-leads.csv', [
    ['Nome', 'Telefone', 'E-mail', 'Cidade', 'Segmento', 'Site', 'Observações'],
    ['Drogaria Saúde Popular', '(31) 98765-4321', 'contato@drogaria.com.br', 'Belo Horizonte', 'Farmácia', 'drogaria.com.br', 'Indicação do João'],
  ]);

  const mapped = new Set(mapping);
  const preview = dataRows.slice(0, 5);

  return (
    <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 sm:p-4">
      <div className="bg-white rounded-t-2xl sm:rounded-xl w-full max-w-3xl max-h-[92dvh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
            <h2 className="text-lg font-bold text-slate-900">Importar leads de CSV</h2>
          </div>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-slate-100 text-slate-500"><X className="w-5 h-5" /></button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {done ? (
            <div className="text-center py-8 space-y-3">
              {done.error
                ? <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
                : <CheckCircle className="w-10 h-10 text-emerald-500 mx-auto" />}
              <p className="text-lg font-bold text-slate-900">{done.inserted} lead(s) importado(s)</p>
              {done.skipped > 0 && <p className="text-sm text-slate-500">{done.skipped} linha(s) não entraram (repetidas ou sem nome).</p>}
              {done.error && <p className="text-sm text-red-600">A importação parou por um erro: {done.error}</p>}
            </div>
          ) : rows.length === 0 ? (
            <>
              <div
                onClick={() => input.current?.click()}
                onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={e => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files[0]; if (f) void loadFile(f); }}
                className={`border-2 border-dashed rounded-xl py-12 text-center cursor-pointer transition-colors ${dragOver ? 'border-emerald-400 bg-emerald-50' : 'border-slate-300 hover:border-slate-400'}`}
              >
                <Upload className="w-8 h-8 text-slate-400 mx-auto" />
                <p className="text-sm font-semibold text-slate-700 mt-3">Arraste o arquivo CSV aqui ou clique para escolher</p>
                <p className="text-xs text-slate-500 mt-1">Do Excel, Google Planilhas ou outro CRM · até 5.000 linhas</p>
                <input ref={input} type="file" accept=".csv,.txt,text/csv" className="hidden"
                  onChange={e => { const f = e.target.files?.[0]; if (f) void loadFile(f); e.target.value = ''; }} />
              </div>
              <button onClick={template} className="flex items-center gap-1.5 text-sm text-blue-600 hover:underline">
                <Download className="w-4 h-4" />Baixar planilha modelo
              </button>
              <p className="text-xs text-slate-500">No Excel: <b>Arquivo → Salvar como → CSV</b>. No Google Planilhas: <b>Arquivo → Fazer download → CSV</b>.</p>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-sm text-slate-700"><b>{fileName}</b> · {dataRows.length} linha(s)</p>
                <button onClick={() => { setRows([]); setHeaders([]); setFileName(''); }} className="text-sm text-blue-600">Trocar arquivo</button>
              </div>

              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={hasHeader} onChange={e => {
                  const v = e.target.checked; setHasHeader(v);
                  const head = rows[0]?.map((h, i) => (v ? h || `Coluna ${i + 1}` : `Coluna ${i + 1}`)) ?? [];
                  setHeaders(head);
                  if (v) setMapping(guessMapping(head));
                }} className="accent-blue-600" />
                A primeira linha é o cabeçalho (nomes das colunas)
              </label>

              <div>
                <p className="text-sm font-semibold text-slate-800 mb-2">Para onde vai cada coluna</p>
                <div className="grid sm:grid-cols-2 gap-2">
                  {headers.map((h, i) => (
                    <div key={i} className="flex items-center gap-2 border border-slate-200 rounded-lg px-3 py-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-800 truncate">{h}</p>
                        <p className="text-[11px] text-slate-400 truncate">{preview[0]?.[i] || '—'}</p>
                      </div>
                      <select value={mapping[i] ?? 'ignore'} onChange={e => setMapping(m => m.map((x, j) => (j === i ? e.target.value as Field : x)))}
                        className={`border rounded-lg px-2 py-1 text-xs bg-white ${mapping[i] && mapping[i] !== 'ignore' ? 'border-emerald-300 text-emerald-700' : 'border-slate-200 text-slate-500'}`}>
                        {FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
                {!mapped.has('name') && !mapped.has('phone') && (
                  <p className="text-xs text-amber-700 mt-2">Escolha pelo menos a coluna de Nome ou de Telefone.</p>
                )}
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                {!legacy && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1.5 uppercase tracking-wide">Janela</label>
                    <select value={boardId} onChange={e => { setBoardId(e.target.value); setStageId(boardStages(e.target.value)[0]?.id ?? ''); }}
                      className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white">
                      {boards.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1.5 uppercase tracking-wide">Etapa</label>
                  <select value={stageId} onChange={e => setStageId(e.target.value)} className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white">
                    {legacy
                      ? [['new', 'Novo'], ['contacted', 'Contatado'], ['proposal', 'Proposta'], ['client', 'Fechado'], ['lost', 'Perdido']].map(([v, l]) => <option key={v} value={v}>{l}</option>)
                      : stages.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
              </div>

              {!legacy && tags.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-slate-500 mb-1.5 uppercase tracking-wide">Tags para todos os importados</p>
                  <div className="flex flex-wrap gap-1.5">
                    {tags.map(t => {
                      const on = tagIds.includes(t.id);
                      return (
                        <button key={t.id} onClick={() => setTagIds(v => (on ? v.filter(x => x !== t.id) : [...v, t.id]))}
                          className={`text-xs px-2 py-1 rounded-full border ${on ? colorOf(t.color).chip : 'border-slate-200 text-slate-500'}`}>{t.name}</button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={skipDup} onChange={e => setSkipDup(e.target.checked)} className="accent-blue-600" />
                  Pular leads que já existem (mesmo telefone ou e-mail)
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={keepExtra} onChange={e => setKeepExtra(e.target.checked)} className="accent-blue-600" />
                  Guardar as colunas não importadas nas observações do lead
                </label>
              </div>

              {preview.length > 0 && (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50">
                      <tr>{headers.map((h, i) => (
                        <th key={i} className={`text-left px-2 py-1.5 font-semibold whitespace-nowrap ${mapping[i] === 'ignore' ? 'text-slate-400' : 'text-slate-700'}`}>
                          {FIELDS.find(f => f.key === mapping[i])?.label === 'Não importar' ? h : `${h} → ${FIELDS.find(f => f.key === mapping[i])?.label}`}
                        </th>
                      ))}</tr>
                    </thead>
                    <tbody>
                      {preview.map((r, ri) => (
                        <tr key={ri} className="border-t border-slate-100">
                          {r.map((c, ci) => <td key={ci} className={`px-2 py-1.5 whitespace-nowrap max-w-[180px] truncate ${mapping[ci] === 'ignore' ? 'text-slate-400' : 'text-slate-800'}`}>{c}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="flex flex-wrap gap-2 text-xs">
                <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 font-semibold">{plan.ok.length} para importar</span>
                {plan.dup > 0 && <span className="px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 font-semibold">{plan.dup} repetido(s)</span>}
                {plan.empty > 0 && <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 font-semibold">{plan.empty} sem nome/telefone</span>}
                {plan.overLimit > 0 && <span className="px-2.5 py-1 rounded-full bg-red-50 text-red-700 font-semibold">{plan.overLimit} acima do limite de 5.000</span>}
              </div>
            </>
          )}
          {err && <p className="text-sm text-red-600">{err}</p>}
        </div>

        <div className="flex gap-3 px-5 py-4 border-t border-slate-200">
          <button onClick={onClose} className="flex-1 border border-slate-200 text-slate-600 py-2.5 rounded-lg text-sm font-medium hover:bg-slate-50">
            {done ? 'Fechar' : 'Cancelar'}
          </button>
          {!done && rows.length > 0 && (
            <button onClick={() => void handleImport()} disabled={busy || plan.ok.length === 0}
              className="flex-1 flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white py-2.5 rounded-lg text-sm font-semibold">
              {busy ? <><Loader2 className="w-4 h-4 animate-spin" />Importando…</> : `Importar ${plan.ok.length} lead(s)`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
