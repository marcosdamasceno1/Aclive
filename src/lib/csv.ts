/**
 * csv.ts — leitura e escrita de CSV para a aba Leads.
 *
 * Leitura: aceita vírgula, ponto e vírgula (Excel em português) ou tabulação,
 * campos entre aspas com quebras de linha, e arquivos em UTF-8 ou no formato
 * antigo do Windows (acentos do Excel).
 * Escrita: protege contra "injeção de fórmula" — um valor que começa com
 * = + - @ abriria como fórmula no Excel; ele ganha um apóstrofo na frente.
 */

/** Lê o arquivo como texto, detectando UTF-8 ou Windows-1252 (Excel). */
export const readCsvFile = async (file: File): Promise<string> => {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
};

const detectDelimiter = (text: string): string => {
  // Conta separadores fora de aspas na primeira linha
  const firstLine: string[] = [];
  let inQuotes = false;
  for (const ch of text.slice(0, 5000)) {
    if (ch === '"') inQuotes = !inQuotes;
    if (!inQuotes && (ch === '\n' || ch === '\r')) break;
    firstLine.push(ch);
  }
  const line = firstLine.join('');
  const counts = [';', ',', '\t'].map(d => [d, line.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
};

/** Converte o texto em linhas e colunas (RFC 4180 + variações comuns). */
export const parseCsv = (text: string, maxRows = 10000): string[][] => {
  const delim = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '') { inQuotes = true; continue; }
    if (ch === delim) { row.push(field); field = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(c => c.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length > maxRows) break;
      continue;
    }
    field += ch;
  }
  row.push(field);
  if (row.some(c => c.trim() !== '')) rows.push(row);
  return rows.map(r => r.map(c => c.trim()));
};

/** Valor seguro para planilhas (evita que vire fórmula ao abrir no Excel). */
export const csvCell = (v: unknown): string => {
  let s = String(v ?? '');
  // Números e telefones (+55 31 9…, -10,5) passam intactos
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s().,-]+$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export const toCsv = (rows: unknown[][]): string => rows.map(r => r.map(csvCell).join(',')).join('\r\n');

export const downloadCsv = (filename: string, rows: unknown[][]) => {
  // BOM para o Excel abrir com acentos corretos
  const blob = new Blob(['\uFEFF' + toCsv(rows)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};
