export const DEFAULT_DRIVE_ENDPOINT = 'https://script.google.com/macros/s/AKfycbxgikB2sozDK0XxMnkL8fkUWoiDP2yeL-llyGUgAgEe9EI0E2kuS-4XXZ0axVwEFnZh/exec';

export const DRIVE_STATUS_LABELS = {
  not_configured: 'Não configurada',
  ready: 'Pronta para sincronizar',
  syncing: 'Sincronizando',
  synced: 'Sincronizada',
  error: 'Erro na sincronização'
};

export function normalizeDriveEndpoint(value) {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('Informe a URL do endpoint do Apps Script.');
  let url;
  try {
    url = new URL(raw);
  } catch (_) {
    throw new Error('A URL do endpoint não é válida.');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'script.google.com' || !/^\/macros\/s\/[^/]+\/exec$/.test(url.pathname)) {
    throw new Error('Use a URL de implantação do Apps Script terminada em /exec.');
  }
  if (url.search || url.hash) throw new Error('Remova parâmetros ou marcadores da URL do endpoint.');
  return url.toString();
}

export function validateDriveConfig(config = {}) {
  const endpointUrl = normalizeDriveEndpoint(config.endpointUrl);
  const writeKey = String(config.writeKey || '').trim();
  if (!writeKey) throw new Error('Informe a chave de escrita usada no Apps Script.');
  return { endpointUrl, writeKey };
}

export function sanitizeDriveText(value, secret = '') {
  let text = String(value || '');
  if (secret) text = text.split(String(secret)).join('[chave oculta]');
  text = text.replace(/https?:\/\/[^\s<>"']+/gi, '[endereço oculto]');
  text = text.replace(/(?<!\d)(\+?55)?(\d{2})(\d{4,5})(\d{4})(?!\d)/g, (_, country = '', ddd, middle, end) => `${country || '55'}${ddd}********${end}`);
  return text.slice(0, 300);
}

function maskPhone(value) {
  const text = String(value || '');
  if (!text || text.includes('*')) return text;
  const digits = text.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 13) return sanitizeDriveText(text);
  return `${digits.slice(0, 2)}********${digits.slice(-4)}`;
}

function sanitizeLogValue(value, key = '', secret = '') {
  if (value === null || value === undefined) return value;
  if (/token|write_?key|endpoint/i.test(key)) return '[oculto]';
  if (Array.isArray(value)) return value.map(item => sanitizeLogValue(item, key, secret));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [childKey, sanitizeLogValue(childValue, childKey, secret)]));
  }
  if (typeof value !== 'string') return value;
  if (/phone|telefone|target/i.test(key)) return maskPhone(value);
  return sanitizeDriveText(value, secret);
}

export function compactCampaignForDrive(campaign = {}, secret = '') {
  return {
    id: String(campaign.id || ''),
    name: String(campaign.name || ''),
    date: String(campaign.date || ''),
    listName: String(campaign.listName || ''),
    templateName: String(campaign.templateName || ''),
    captionTemplate: String(campaign.captionTemplate || ''),
    customVariables: (campaign.customVariables || []).map(variable => ({
      name: String(variable.name || ''),
      value: String(variable.value ?? '')
    })),
    driveProfile: String(campaign.driveProfile || 'CISC'),
    attachmentType: String(campaign.attachmentType || ''),
    attachmentName: String(campaign.attachmentName || ''),
    delaySeconds: Number(campaign.delaySeconds || 0),
    batchSize: Number(campaign.batchSize || 40),
    batchPauseSeconds: Number(campaign.batchPauseSeconds || 0),
    scriptVersion: String(campaign.scriptVersion || ''),
    status: String(campaign.status || ''),
    startedAt: campaign.startedAt || null,
    completedAt: campaign.completedAt || null,
    archivedAt: campaign.archivedAt || null,
    contacts: (campaign.contacts || []).map(contact => ({
      id: String(contact.id || ''),
      name: String(contact.name || ''),
      phone: String(contact.phone || ''),
      status: String(contact.status || ''),
      detail: sanitizeDriveText(contact.detail || '', secret),
      updatedAt: contact.updatedAt || null,
      renderedCaption: String(contact.renderedCaption || '')
    })),
    logs: (campaign.logs || []).map(entry => sanitizeLogValue(entry, '', secret))
  };
}
