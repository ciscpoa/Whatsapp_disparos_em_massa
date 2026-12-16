export const MAX_CONTACTS = 100;

const normalizedHeader = value => String(value || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .trim().toLowerCase().replace(/[^a-z]/g, '');

function delimiterScore(line, delimiter) {
  let quoted = false;
  let score = 0;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') i += 1;
      else quoted = !quoted;
    } else if (char === delimiter && !quoted) score += 1;
  }
  return score;
}

export function detectDelimiter(text) {
  const line = String(text).split(/\r?\n/).find(item => item.trim()) || '';
  return [',', ';', '\t'].sort((a, b) => delimiterScore(line, b) - delimiterScore(line, a))[0];
}

export function parseDelimited(text, delimiter = detectDelimiter(text)) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else field += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some(cell => cell.trim())) rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  row.push(field);
  if (row.some(cell => cell.trim())) rows.push(row);
  if (quoted) throw new Error('O CSV contém aspas não encerradas.');
  return rows;
}

export function normalizeBrazilianPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  if (!/^55[1-9]\d{9,10}$/.test(digits)) {
    return { valid: false, phone: '', reason: 'Use um telefone brasileiro com DDD.' };
  }
  return { valid: true, phone: digits, reason: '' };
}

export function contactsFromRows(rows) {
  if (!rows.length) throw new Error('A planilha está vazia.');
  const headers = rows[0].map(normalizedHeader);
  const phoneIndex = headers.findIndex(header => ['telefone', 'phone', 'celular', 'numero', 'whatsapp'].includes(header));
  if (phoneIndex < 0) throw new Error('Não encontrei a coluna Telefone. Baixe o CSV modelo.');
  const nameIndex = headers.findIndex(header => ['nome', 'name', 'contato'].includes(header));
  const contacts = [];
  const rejected = [];
  const seen = new Set();
  rows.slice(1).forEach((row, index) => {
    const line = index + 2;
    const name = String(row[nameIndex] ?? '').trim();
    const rawPhone = String(row[phoneIndex] ?? '').trim();
    if (!rawPhone && !name) return;
    const normalized = normalizeBrazilianPhone(rawPhone);
    if (!normalized.valid) {
      rejected.push({ line, name, phone: rawPhone, reason: normalized.reason });
      return;
    }
    if (seen.has(normalized.phone)) {
      rejected.push({ line, name, phone: rawPhone, reason: 'Telefone duplicado; apenas a primeira ocorrência será usada.' });
      return;
    }
    if (contacts.length >= MAX_CONTACTS) {
      rejected.push({ line, name, phone: rawPhone, reason: `Limite de ${MAX_CONTACTS} contatos por envio neste protótipo.` });
      return;
    }
    seen.add(normalized.phone);
    contacts.push({
      id: `${normalized.phone}-${contacts.length + 1}`,
      name: name || 'Sem nome',
      phone: normalized.phone,
      status: 'pending',
      detail: '',
      updatedAt: null
    });
  });
  if (!contacts.length) throw new Error('Nenhum telefone válido foi encontrado.');
  return { contacts, rejected };
}

export function contactsFromCSV(text) {
  return contactsFromRows(parseDelimited(text));
}

export function contactsFromXLSX(arrayBuffer) {
  if (!globalThis.XLSX) throw new Error('O leitor de XLSX não foi carregado. Reabra a extensão.');
  const workbook = globalThis.XLSX.read(arrayBuffer, { type: 'array' });
  const firstSheet = workbook.SheetNames[0];
  if (!firstSheet) throw new Error('O arquivo XLSX não possui uma planilha.');
  const rows = globalThis.XLSX.utils.sheet_to_json(workbook.Sheets[firstSheet], {
    header: 1,
    raw: false,
    defval: ''
  });
  return contactsFromRows(rows);
}

export async function contactsFromFile(file) {
  const filename = String(file?.name || '').toLowerCase();
  if (filename.endsWith('.xlsx')) return contactsFromXLSX(await file.arrayBuffer());
  if (filename.endsWith('.csv')) return contactsFromCSV(await file.text());
  throw new Error('Use uma lista de contatos em CSV ou XLSX.');
}

export function safeCSVCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function reportToCSV(contacts, campaign = {}) {
  if (typeof campaign === 'string') campaign = { id: campaign };
  const header = ['campanha_nome', 'campanha_data', 'lista', 'campanha_id', 'template', 'anexo', 'inicio_campanha', 'fim_campanha', 'nome', 'telefone', 'resultado', 'detalhe', 'atualizado_em', 'mensagem'];
  const labels = {
    pending: 'Pendente', sending: 'Enviando', sent: 'Enviado — confirmação na interface',
    failed: 'Falha antes do envio', unknown: 'Não confirmado — revisar conversa', skipped: 'Ignorado'
  };
  const lines = [header.map(safeCSVCell).join(';')];
  contacts.forEach(contact => {
    lines.push([
      campaign.name || '', campaign.date || '', campaign.listName || '', campaign.id || '',
      campaign.templateName || '', campaign.attachmentName || '', campaign.startedAt || '', campaign.completedAt || '',
      contact.name, contact.phone, labels[contact.status] || contact.status,
      contact.detail || '', contact.updatedAt || '', contact.renderedCaption || ''
    ].map(safeCSVCell).join(';'));
  });
  return `\uFEFF${lines.join('\r\n')}`;
}
