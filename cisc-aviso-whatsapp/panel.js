import { contactsFromFile, reportToCSV } from './lib/contacts.js';
import { campaignCounts, campaignFinished, nextPending, recoverInterrupted, shouldPauseAfterError, shouldPauseForBatch } from './lib/campaign.js';
import { prepareAttachment, isPDFFile } from './lib/attachment.js';
import { BUILT_IN_VARIABLE_NAMES, createDefaultTemplates, formatDateBR, normalizeVariableName, renderTemplate, unknownTemplateVariables, vigenciaForDate } from './lib/templates.js';
import { DEFAULT_DRIVE_ENDPOINT, DRIVE_STATUS_LABELS, compactCampaignForDrive, sanitizeDriveText, validateDriveConfig } from './lib/drive-sync.js';

const $ = id => document.getElementById(id);
const todayISO = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
const campaignNameWithToday = value => {
  const base = String(value || 'Aviso de calor').replace(/\s+—\s+\d{4}-\d{2}-\d{2}$/, '').trim() || 'Aviso de calor';
  return `${base} — ${todayISO()}`;
};
function refreshCampaignDate() {
  state.campaignDate = todayISO();
  state.campaignName = campaignNameWithToday(state.campaignName);
}

const emptyState = () => {
  const templates = createDefaultTemplates();
  const selected = templates[0];
  return {
    version: 6,
    currentStep: 'contacts',
    campaignName: `Aviso de calor — ${todayISO()}`,
    campaignDate: todayISO(),
    listName: '',
    contacts: [],
    rejected: [],
    image: null,
    templates,
    customVariables: [],
    selectedTemplateId: selected.id,
    templateName: selected.name,
    caption: selected.body,
    delaySeconds: 10,
    batchSize: 40,
    batchPauseSeconds: 120,
    campaign: null,
    history: []
  };
};

let state = emptyState();
let whatsappTab = null;
let connectionReady = false;
let runController = null;
let toastTimer = null;
let persistTimer = null;
let dialogResolver = null;
let activeHistoryId = null;
let driveConfig = { endpointUrl: DEFAULT_DRIVE_ENDPOINT, writeKey: '' };
let driveProfiles = {
  CISC: { endpointUrl: DEFAULT_DRIVE_ENDPOINT, writeKey: '' },
  CIEVS: { endpointUrl: DEFAULT_DRIVE_ENDPOINT, writeKey: '' }
};
let activeDriveProfile = 'CISC';
let driveRuntime = { status: 'not_configured', message: 'Salve a configuração e teste a conexão antes do primeiro envio.' };
let driveFieldsInitialized = false;
let editingVariableId = null;
const activeDriveSyncs = new Map();

function selectedTemplate() {
  return state.templates.find(template => template.id === state.selectedTemplateId) || state.templates[0];
}

function ensureTemplates(previousVersion = 6) {
  const previousTemplates = Array.isArray(state.templates) ? state.templates : [];
  const selectedBefore = previousTemplates.find(template => template.id === state.selectedTemplateId);
  const defaults = createDefaultTemplates();
  const defaultIds = new Set(defaults.map(template => template.id));
  const customTemplates = previousTemplates.filter(template => !template.builtIn && !defaultIds.has(template.id));
  state.templates = [...defaults, ...customTemplates];
  if (!state.templates.some(template => template.id === state.selectedTemplateId)) state.selectedTemplateId = defaults[0].id;
  if (previousVersion < 5 && selectedBefore?.builtIn && !['running', 'paused'].includes(state.campaign?.status)) {
    state.selectedTemplateId = defaults[0].id;
    state.caption = defaults[0].body;
  }
  if (!state.templateName || previousVersion < 5 && selectedBefore?.builtIn) state.templateName = selectedTemplate().name;
  if (!state.caption?.trim()) state.caption = selectedTemplate().body;
  state.version = 6;
}

const statusLabels = {
  pending: 'Pendente', sending: 'Enviando', sent: 'Enviado',
  failed: 'Falha', unknown: 'Revisar', skipped: 'Ignorado'
};

function formatPhone(phone) {
  const ddd = phone.slice(2, 4);
  const local = phone.slice(4);
  return `+55 (${ddd}) ${local.length === 9 ? `${local.slice(0, 5)}-${local.slice(5)}` : `${local.slice(0, 4)}-${local.slice(4)}`}`;
}

function showToast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3200);
}

async function persist() {
  const { image, ...withoutImage } = state;
  await chrome.storage.local.set({ ciscState: withoutImage });
}

function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => persist().catch(() => showToast('Não foi possível salvar os dados localmente.')), 250);
}

async function persistImage() {
  if (state.image) await chrome.storage.local.set({ ciscImage: state.image });
  else await chrome.storage.local.remove('ciscImage');
}

function downloadText(filename, text, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function metadataReady() {
  return Boolean(state.campaignName.trim() && state.campaignDate && state.listName.trim() && state.contacts.length);
}

function messageContentReady() {
  return Boolean(state.image || state.caption.trim());
}

async function archiveCurrentCampaign() {
  const campaign = state.campaign;
  if (!campaign || campaign.archived) return null;
  const archivedAt = new Date().toISOString();
  const driveProfile = campaign.driveProfile || activeDriveProfile;
  const archivedCampaign = {
    ...structuredClone(campaign),
    archived: true,
    contacts: structuredClone(state.contacts),
    archivedAt,
    driveProfile,
    sync: {
      status: driveConfigComplete(driveProfile) ? 'ready' : 'not_configured',
      attempts: 0,
      lastAttemptAt: null,
      syncedAt: null,
      error: ''
    }
  };
  state.history ||= [];
  state.history.unshift(archivedCampaign);
  campaign.archived = true;
  campaign.archivedAt = archivedAt;
  await persist();
  render();
  void syncCampaignById(archivedCampaign.id);
  return archivedCampaign;
}

function setStep(step) {
  if (['running', 'paused'].includes(state.campaign?.status) && step !== 'sending') {
    showToast('Retome ou pare o envio atual antes de alterar a preparação.');
    return;
  }
  if (step === 'review' && (!metadataReady() || !messageContentReady())) {
    showToast('Preencha campanha, data, lista e contatos. Inclua uma legenda ou um anexo antes de revisar.');
    return;
  }
  state.currentStep = step;
  if (step === 'review') $('confirm-review').checked = false;
  persistSoon();
  render();
}

function renderVariables(preparationLocked) {
  const now = new Date();
  state.customVariables ||= [];
  $('vigencia-example').textContent = vigenciaForDate(now);
  $('today-example').textContent = formatDateBR(now);
  const unknown = unknownTemplateVariables(state.caption, state.customVariables);
  $('template-warning').hidden = !unknown.length;
  $('template-warning').textContent = unknown.length
    ? `Variável não cadastrada: ${unknown.map(name => `{{${name}}}`).join(', ')}. Crie a variável ou corrija o modelo antes de enviar.`
    : '';
  $('custom-variables-list').innerHTML = state.customVariables.length
    ? state.customVariables.map(variable => `
      <div class="custom-variable-item">
        <strong>{{${escapeHTML(variable.name)}}}</strong>
        <p>${escapeHTML(variable.value)}</p>
        <div class="custom-variable-actions">
          <button class="text-button" type="button" data-variable-edit="${escapeHTML(variable.id)}" ${preparationLocked ? 'disabled' : ''}>Editar</button>
          <button class="text-button" type="button" data-variable-delete="${escapeHTML(variable.id)}" ${preparationLocked ? 'disabled' : ''}>Excluir</button>
        </div>
      </div>`).join('')
    : '<p class="custom-variable-empty">Nenhuma variável personalizada cadastrada.</p>';
  $('variable-name').disabled = preparationLocked;
  $('variable-value').disabled = preparationLocked;
  $('save-variable').disabled = preparationLocked || !$('variable-name').value.trim() || !$('variable-value').value.trim();
  $('save-variable').textContent = editingVariableId ? 'Salvar alteração' : 'Adicionar variável';
  $('cancel-variable-edit').hidden = !editingVariableId;
  $('cancel-variable-edit').disabled = preparationLocked;
}

function render() {
  document.querySelectorAll('.step-panel').forEach(panel => {
    const active = panel.id === `panel-${state.currentStep}`;
    panel.hidden = !active;
    panel.classList.toggle('active', active);
  });
  document.querySelectorAll('[data-step]').forEach(button => {
    const active = button.dataset.step === state.currentStep;
    button.classList.toggle('active', active);
    button.disabled = state.campaign?.status === 'running' && button.dataset.step !== 'sending';
    if (active) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });

  const preparationLocked = ['running', 'paused'].includes(state.campaign?.status);
  $('to-aviso').disabled = !metadataReady() || preparationLocked;
  $('to-review').disabled = !metadataReady() || !messageContentReady() || preparationLocked;
  $('campaign-name').disabled = preparationLocked;
  $('campaign-date').disabled = preparationLocked;
  $('list-name').disabled = preparationLocked;
  $('caption').disabled = preparationLocked;
  $('delay').disabled = preparationLocked;
  $('batch-size').disabled = preparationLocked;
  $('batch-pause').disabled = preparationLocked;
  $('csv-input').disabled = preparationLocked;
  $('image-input').disabled = preparationLocked;
  $('replace-contacts').disabled = preparationLocked;
  $('remove-image').disabled = preparationLocked;
  $('download-template').disabled = false;
  $('contacts-result').hidden = !state.contacts.length;
  $('contacts-summary').textContent = `${state.contacts.length} ${state.contacts.length === 1 ? 'contato válido' : 'contatos válidos'}`;
  $('contacts-preview').innerHTML = state.contacts.slice(0, 8).map(contact =>
    `<tr><td>${escapeHTML(contact.name)}</td><td>${formatPhone(contact.phone)}</td></tr>`
  ).join('') + (state.contacts.length > 8 ? `<tr><td colspan="2">+ ${state.contacts.length - 8} outros contatos</td></tr>` : '');
  $('rejected-details').hidden = !state.rejected.length;
  $('rejected-summary').textContent = `${state.rejected.length} ${state.rejected.length === 1 ? 'linha ignorada' : 'linhas ignoradas'}`;
  $('rejected-list').innerHTML = state.rejected.map(item =>
    `<li>Linha ${item.line}: ${escapeHTML(item.name || 'Sem nome')} — ${escapeHTML(item.reason)}</li>`
  ).join('');

  if (document.activeElement !== $('campaign-name')) $('campaign-name').value = state.campaignName;
  if (document.activeElement !== $('campaign-date')) $('campaign-date').value = state.campaignDate;
  if (document.activeElement !== $('list-name')) $('list-name').value = state.listName;

  const isPDF = state.image?.kind === 'pdf';
  $('image-result').hidden = !state.image;
  $('pdf-info').hidden = !isPDF;
  $('review-pdf-info').hidden = !isPDF;
  $('image-preview').hidden = !state.image || isPDF;
  $('review-image').hidden = !state.image || isPDF;
  if (state.image) {
    if (!isPDF) {
      $('image-preview').src = state.image.dataUrl;
      $('review-image').src = state.image.dataUrl;
    }
    $('image-metadata').textContent = isPDF
      ? `${state.image.name} · PDF · ${Math.round(state.image.size / 1024)} KB`
      : `${state.image.name} · ${state.image.width}×${state.image.height} · ${Math.round(state.image.size / 1024)} KB`;
  }
  $('review-attachment-type').textContent = state.image
    ? `${isPDF ? 'PDF' : 'Imagem'} · ${state.image.name}`
    : 'Nenhum — somente texto';
  if (document.activeElement !== $('caption') && $('caption').value !== state.caption) $('caption').value = state.caption;
  $('caption-count').textContent = `${state.caption.length}/1000`;
  const currentTemplate = selectedTemplate();
  $('template-select').innerHTML = state.templates.map(template =>
    `<option value="${escapeHTML(template.id)}" ${template.id === state.selectedTemplateId ? 'selected' : ''}>${escapeHTML(template.name)}</option>`
  ).join('');
  $('template-select').disabled = preparationLocked;
  $('template-name').disabled = preparationLocked;
  $('new-template').disabled = preparationLocked;
  $('save-template').disabled = preparationLocked || !$('template-name').value.trim();
  $('delete-template').disabled = preparationLocked || Boolean(currentTemplate.builtIn);
  if (document.activeElement !== $('template-name')) $('template-name').value = state.templateName;
  const previewContact = state.contacts[0] || { name: 'Nome Exemplo' };
  $('template-preview-text').textContent = renderTemplate(state.caption, previewContact, new Date(), state.customVariables);
  renderVariables(preparationLocked);
  if (document.activeElement !== $('delay')) $('delay').value = state.delaySeconds;
  if (document.activeElement !== $('batch-size')) $('batch-size').value = state.batchSize;
  if (document.activeElement !== $('batch-pause')) $('batch-pause').value = state.batchPauseSeconds;
  $('review-campaign-name').textContent = state.campaignName;
  $('review-campaign-date').textContent = state.campaignDate;
  $('review-list-name').textContent = state.listName;
  $('review-count').textContent = `${state.contacts.length} contatos`;
  $('review-delay').textContent = `${state.delaySeconds} segundos`;
  $('review-batch').textContent = `${state.batchSize} mensagens · pausa de ${state.batchPauseSeconds} segundos por lote`;
  $('review-caption').textContent = renderTemplate(state.caption, previewContact, new Date(), state.customVariables) || 'Sem legenda — somente o anexo será enviado.';
  $('review-contacts').innerHTML = state.contacts.slice(0, 5).map(contact =>
    `<li>${escapeHTML(contact.name)} — ${formatPhone(contact.phone)}</li>`
  ).join('');
  $('start-campaign').disabled = !$('confirm-review').checked || !connectionReady || !messageContentReady() || !metadataReady();
  renderCampaign();
  renderDrive();
  renderHistory();
  renderLogs();
  $('clear-data').disabled = state.campaign?.status === 'running';
}

function renderCampaign() {
  const campaign = state.campaign;
  $('no-campaign').hidden = Boolean(campaign);
  $('campaign-content').hidden = !campaign;
  if (!campaign) return;
  const counts = campaignCounts(state.contacts);
  const processed = counts.sent + counts.failed + counts.unknown + counts.skipped;
  const total = state.contacts.length;
  const percent = total ? Math.round(processed / total * 100) : 0;
  const campaignLabels = {
    running: 'Envio em andamento', paused: 'Envio pausado', stopped: 'Envio interrompido', completed: 'Envio concluído'
  };
  $('campaign-status').textContent = campaignLabels[campaign.status] || campaign.status;
  $('campaign-subtitle').textContent = `${campaign.name || state.campaignName} · ${campaign.date || state.campaignDate} · Lista: ${campaign.listName || state.listName}`;
  $('campaign-fraction').textContent = `${processed}/${total}`;
  $('progress-fill').style.width = `${percent}%`;
  document.querySelector('.progress').setAttribute('aria-valuenow', String(percent));
  $('metric-sent').textContent = counts.sent;
  $('metric-pending').textContent = counts.pending + counts.sending;
  $('metric-failed').textContent = counts.failed;
  $('metric-unknown').textContent = counts.unknown;
  const current = state.contacts.find(contact => contact.status === 'sending');
  $('current-contact').textContent = current
    ? `Preparando: ${current.name} · ${formatPhone(current.phone)}`
    : counts.unknown ? 'Há contatos que precisam de conferência manual na conversa.' : '';
  $('pause-campaign').hidden = campaign.status !== 'running';
  $('resume-campaign').hidden = campaign.status !== 'paused';
  $('resume-campaign').disabled = !connectionReady;
  $('stop-campaign').hidden = !['running', 'paused'].includes(campaign.status);
  $('campaign-message').textContent = campaign.message || '';
  $('campaign-message').className = `campaign-message ${counts.unknown ? 'warning' : ''}`;
  $('report-preview').innerHTML = state.contacts.map(contact =>
    `<tr><td>${escapeHTML(contact.name)}<br><small>${formatPhone(contact.phone)}</small></td><td class="status-${contact.status}" title="${escapeHTML(contact.detail || '')}">${statusLabels[contact.status] || contact.status}</td></tr>`
  ).join('');
  $('new-campaign').disabled = campaign.status === 'running';
}

function showHistoryDetails(id) {
  const item = state.history.find(campaign => campaign.id === id);
  if (!item) return;
  activeHistoryId = id;
  $('history-dialog-title').textContent = item.name || 'Campanha sem nome';
  const fields = [
    ['Data', item.date], ['Lista', item.listName], ['Status', item.status],
    ['Template', item.templateName], ['Anexo', item.attachmentName || item.attachmentType],
    ['Início', item.startedAt], ['Conclusão', item.completedAt || '—'],
    ['Intervalo', item.delaySeconds ? `${item.delaySeconds} segundos` : '—'],
    ['Script', item.scriptVersion || '—'], ['Arquivado em', item.archivedAt || '—'],
    [`Drive ${item.driveProfile || 'CISC'}`, DRIVE_STATUS_LABELS[item.sync?.status] || 'Não sincronizada'],
    ['Última sincronização', item.sync?.syncedAt || item.sync?.lastAttemptAt || '—']
  ];
  $('history-dialog-meta').innerHTML = `<dl class="history-meta-grid">${fields.map(([label, value]) =>
    `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value ?? '—')}</dd></div>`).join('')}</dl>
    <div class="caption-review"><strong>Template da mensagem</strong><p>${escapeHTML(item.captionTemplate || 'Não registrado')}</p></div>
    ${item.sync?.error ? `<p class="history-sync-status error">${escapeHTML(item.sync.error)}</p>` : ''}`;
  $('history-dialog-sync').disabled = item.sync?.status === 'syncing';
  $('history-dialog-sync').textContent = item.sync?.status === 'syncing' ? 'Sincronizando…' : item.sync?.status === 'synced' ? 'Sincronizar novamente' : 'Sincronizar com o Drive';
  $('history-dialog-contacts').innerHTML = (item.contacts || []).map((contact, index) => `
    <details class="history-contact" ${index === 0 ? 'open' : ''}>
      <summary>${escapeHTML(contact.name)} · ${escapeHTML(statusLabels[contact.status] || contact.status)}</summary>
      <p>${formatPhone(contact.phone)}<br>Atualizado: ${escapeHTML(contact.updatedAt || '—')}<br>
      ${escapeHTML(contact.detail || '')}</p>
      <strong>Mensagem enviada/preparada</strong>
      <pre>${escapeHTML(contact.renderedCaption || 'Mensagem não registrada nesta versão.')}</pre>
    </details>`).join('');
  $('history-dialog').showModal();
}

function renderHistory() {
  $('history-details').hidden = !state.history.length;
  $('history-summary').textContent = `Campanhas anteriores (${state.history.length})`;
  $('history-list').innerHTML = state.history.map(item => {
    const counts = campaignCounts(item.contacts || []);
    return `<div class="campaign-history-item">
      <strong>${escapeHTML(item.name || 'Campanha sem nome')}</strong>
      <p>${escapeHTML(item.date || '')} · Lista: ${escapeHTML(item.listName || '')}<br>
      ${counts.sent}/${(item.contacts || []).length} enviados · ${escapeHTML(item.status)}</p>
      <span class="history-sync-status ${escapeHTML(item.sync?.status || 'not_configured')}">${escapeHTML(item.driveProfile || 'CISC')}: ${escapeHTML(DRIVE_STATUS_LABELS[item.sync?.status] || 'Não sincronizada')}</span>
      <button class="text-button" type="button" data-history-details="${escapeHTML(item.id)}">Detalhes</button>
      <button class="text-button" type="button" data-history-export="${escapeHTML(item.id)}">Baixar relatório</button>
      <button class="text-button" type="button" data-history-sync="${escapeHTML(item.id)}" ${item.sync?.status === 'syncing' ? 'disabled' : ''}>${item.sync?.status === 'syncing' ? 'Sincronizando…' : item.sync?.status === 'synced' ? 'Sincronizar novamente' : 'Sincronizar'}</button>
    </div>`;
  }).join('');
}

function driveConfigComplete(profile = activeDriveProfile) {
  const config = driveProfiles[profile] || (profile === activeDriveProfile ? driveConfig : null);
  try {
    validateDriveConfig(config || {});
    return true;
  } catch (_) {
    return false;
  }
}

function renderDrive() {
  $('drive-profile').value = activeDriveProfile;
  if (!driveFieldsInitialized) {
    $('drive-endpoint').value = driveConfig.endpointUrl || DEFAULT_DRIVE_ENDPOINT;
    $('drive-key').value = driveConfig.writeKey || '';
    driveFieldsInitialized = true;
  }
  const status = driveRuntime.status || 'not_configured';
  $('drive-status-badge').textContent = `${activeDriveProfile}: ${DRIVE_STATUS_LABELS[status] || DRIVE_STATUS_LABELS.not_configured}`;
  $('drive-status-badge').className = `drive-status-badge ${status}`;
  $('drive-status-message').textContent = driveRuntime.message || '';
  $('drive-status-message').className = `drive-status-message ${status}`;
  $('save-drive-config').disabled = status === 'syncing';
  $('test-drive-connection').disabled = status === 'syncing';
  if ($('history-dialog').open && activeHistoryId) {
    const item = state.history.find(campaign => campaign.id === activeHistoryId);
    if (item) {
      $('history-dialog-sync').disabled = item.sync?.status === 'syncing';
      $('history-dialog-sync').textContent = item.sync?.status === 'syncing' ? 'Sincronizando…' : item.sync?.status === 'synced' ? 'Sincronizar novamente' : 'Sincronizar com o Drive';
    }
  }
}

async function saveDriveConfig({ silent = false } = {}) {
  try {
    driveConfig = validateDriveConfig({
      endpointUrl: $('drive-endpoint').value,
      writeKey: $('drive-key').value
    });
    driveProfiles[activeDriveProfile] = driveConfig;
    await chrome.storage.local.set({ ciscDriveConfig: { activeProfile: activeDriveProfile, profiles: driveProfiles } });
    state.history.forEach(item => {
      if ((item.driveProfile || 'CISC') === activeDriveProfile && item.sync?.status === 'not_configured') {
        item.sync.status = 'ready';
        item.sync.error = '';
      }
    });
    driveRuntime = { status: 'ready', message: `Configuração do ${activeDriveProfile} salva. Teste a conexão antes do primeiro envio.` };
    await persist();
    render();
    if (!silent) showToast('Configuração da sincronização salva neste navegador.');
    return true;
  } catch (error) {
    driveRuntime = { status: 'error', message: sanitizeDriveText(error.message, $('drive-key').value.trim()) };
    renderDrive();
    if (!silent) showToast('Revise a URL e a chave de escrita.');
    return false;
  }
}

async function testDriveConnection() {
  if (!await saveDriveConfig({ silent: true })) return;
  driveRuntime = { status: 'syncing', message: 'Testando a conexão com o Apps Script…' };
  renderDrive();
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'CISC_DRIVE_REQUEST',
      action: 'ping',
      profile: activeDriveProfile,
      endpointUrl: driveConfig.endpointUrl,
      token: driveConfig.writeKey
    });
    if (!response?.ok) {
      driveRuntime = { status: 'error', message: sanitizeDriveText(response?.error || 'A conexão falhou.', driveConfig.writeKey) };
    } else {
      driveRuntime = { status: 'ready', message: 'Conexão testada com sucesso. As próximas campanhas arquivadas serão sincronizadas automaticamente.' };
      showToast('Conexão com o Google Drive confirmada.');
    }
  } catch (_) {
    driveRuntime = { status: 'error', message: 'Não foi possível testar a conexão. Reabra o painel e tente novamente.' };
  }
  renderDrive();
}

function syncCampaignById(id) {
  if (activeDriveSyncs.has(id)) return activeDriveSyncs.get(id);
  const promise = performDriveSync(id).finally(() => activeDriveSyncs.delete(id));
  activeDriveSyncs.set(id, promise);
  return promise;
}

async function performDriveSync(id) {
  const item = state.history.find(campaign => campaign.id === id);
  if (!item) return;
  item.logs ||= [];
  item.sync ||= { status: 'ready', attempts: 0, lastAttemptAt: null, syncedAt: null, error: '' };
  const profile = item.driveProfile || activeDriveProfile;
  const config = driveProfiles[profile] || driveConfig;
  item.driveProfile = profile;
  if (!driveConfigComplete(profile)) {
    item.sync.status = 'not_configured';
    item.sync.error = `Configure a sincronização do ${profile} e depois use Sincronizar nesta campanha.`;
    driveRuntime = { status: 'not_configured', message: `Configure a sincronização do ${profile} para enviar as campanhas ao histórico compartilhado.` };
    await persist();
    render();
    return;
  }

  item.sync.status = 'syncing';
  item.sync.attempts = Number(item.sync.attempts || 0) + 1;
  item.sync.lastAttemptAt = new Date().toISOString();
  item.sync.error = '';
  driveRuntime = { status: 'syncing', message: `Sincronizando “${item.name || 'campanha'}” com o Drive do ${profile}…` };
  await persist();
  render();

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'CISC_DRIVE_REQUEST',
      action: 'append_campaign',
      profile,
      endpointUrl: config.endpointUrl,
      token: config.writeKey,
      campaign: compactCampaignForDrive(item, config.writeKey)
    });
    if (!response?.ok) {
      const code = response?.code || 'NO_RESPONSE';
      const message = sanitizeDriveText(response?.error || 'A sincronização falhou. Tente novamente.', config.writeKey);
      item.sync.status = 'error';
      item.sync.error = message;
      item.logs.push({ at: new Date().toISOString(), stage: 'drive_sync_error', code, message });
      driveRuntime = { status: 'error', message: `${message} A campanha local foi preservada; tente novamente pelo histórico.` };
    } else {
      item.sync.status = 'synced';
      item.sync.syncedAt = new Date().toISOString();
      item.sync.error = '';
      item.logs.push({ at: item.sync.syncedAt, stage: 'drive_synced', campaignId: item.id });
      driveRuntime = { status: 'synced', message: 'Campanha sincronizada. O reenvio usa o mesmo ID e não duplica o histórico compartilhado.' };
      showToast(`Campanha sincronizada com o Drive do ${profile}.`);
    }
  } catch (_) {
    const message = 'A conexão foi interrompida. A campanha local foi preservada; tente novamente pelo histórico.';
    item.sync.status = 'error';
    item.sync.error = message;
    item.logs.push({ at: new Date().toISOString(), stage: 'drive_sync_error', code: 'PANEL_CONNECTION_ERROR', message });
    driveRuntime = { status: 'error', message };
  }
  await persist();
  render();
}

function renderLogs() {
  const logs = state.campaign?.logs || [];
  $('logs-summary').textContent = `Logs técnicos (${logs.length})`;
  $('copy-logs').disabled = !logs.length;
  $('export-logs').disabled = !logs.length;
  $('logs-preview').textContent = logs.length
    ? logs.slice(-30).map(entry => {
        const { at, stage, ...details } = entry;
        return `${at}  ${stage}  ${Object.keys(details).length ? JSON.stringify(details) : ''}`;
      }).join('\n')
    : 'Nenhum evento registrado ainda. Os logs aparecem quando uma tentativa começa.';
}

function currentLogsPayload(campaign = state.campaign) {
  return {
    campaign: campaign ? {
      id: campaign.id,
      name: campaign.name,
      date: campaign.date,
      listName: campaign.listName,
      templateName: campaign.templateName,
      attachmentName: campaign.attachmentName,
      status: campaign.status
    } : null,
    logs: campaign?.logs || []
  };
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function askConfirmation(title, message, confirmText = 'Confirmar') {
  if ($('confirm-dialog').open) $('confirm-dialog').close();
  $('dialog-title').textContent = title;
  $('dialog-message').textContent = message;
  $('dialog-confirm').textContent = confirmText;
  $('confirm-dialog').showModal();
  return new Promise(resolve => { dialogResolver = resolve; });
}

function resolveDialog(value) {
  dialogResolver?.(value);
  dialogResolver = null;
  if ($('confirm-dialog').open) $('confirm-dialog').close();
}

async function whatsappTabs() {
  return chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
}

async function sendToWhatsApp(message, timeout = 65000, tabIdOverride = null) {
  const tabs = await whatsappTabs();
  const preferred = tabIdOverride
    ? tabs.find(tab => tab.id === tabIdOverride)
    : state.campaign?.tabId
      ? tabs.find(tab => tab.id === state.campaign.tabId)
      : tabs.find(tab => tab.active) || tabs[0];
  if (!preferred?.id) throw new Error('Abra o WhatsApp Web e conecte a conta antes de continuar.');
  whatsappTab = preferred;
  let timer;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(preferred.id, message),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('O WhatsApp Web não respondeu no prazo esperado.')), timeout); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function ensureAndPing(tab, timeout = 5000) {
  await chrome.runtime.sendMessage({ type: 'CISC_ENSURE_WHATSAPP', tabId: tab.id });
  return sendToWhatsApp({ type: 'CISC_PING' }, timeout, tab.id);
}

async function refreshConnection({ silent = false } = {}) {
  connectionReady = false;
  if (!silent) {
    $('connection-dot').className = 'status-dot';
    $('connection-title').textContent = 'Verificando WhatsApp Web';
    $('connection-detail').textContent = 'Preparando a conexão e os scripts da página.';
    render();
  }
  const tabs = await whatsappTabs();
  whatsappTab = tabs.find(tab => tab.active) || tabs[0] || null;
  if (!whatsappTab) {
    $('connection-dot').className = 'status-dot error';
    $('connection-title').textContent = 'WhatsApp Web não localizado';
    $('connection-detail').textContent = 'Abra web.whatsapp.com e conecte a conta desejada.';
    render();
    return;
  }

  let response = null;
  for (let attempt = 0; attempt < 3 && !response?.ok; attempt += 1) {
    try {
      response = await ensureAndPing(whatsappTab);
    } catch (_) {
      await new Promise(resolve => setTimeout(resolve, 600));
    }
  }

  if (!response?.ok && state.campaign?.status !== 'running') {
    try {
      await chrome.tabs.reload(whatsappTab.id);
      for (let attempt = 0; attempt < 6 && !response?.ok; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        try {
          response = await ensureAndPing(whatsappTab);
        } catch (_) { /* tenta novamente enquanto a aba carrega */ }
      }
    } catch (_) { /* status detalhado abaixo */ }
  }

  connectionReady = Boolean(response?.ok);
  if (connectionReady) {
    $('connection-dot').className = 'status-dot ready';
    $('connection-title').textContent = 'WhatsApp Web pronto';
    $('connection-detail').textContent = `Script ${chrome.runtime.getManifest().version} ativo. Confira a conta conectada.`;
  } else {
    $('connection-dot').className = 'status-dot error';
    $('connection-title').textContent = 'WhatsApp Web não está pronto';
    $('connection-detail').textContent = 'Aguarde a página carregar e toque em Atualizar. Se necessário, reconecte a conta.';
    if (state.campaign?.status === 'running') {
      state.campaign.status = 'paused';
      state.campaign.message = 'A conexão ou a conta do WhatsApp mudou durante o envio. Revise a conta e retome manualmente.';
      await persist();
    }
  }
  render();
}

async function interruptibleDelay(seconds, controller) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline && !controller.paused && !controller.stopped) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

async function startCampaign() {
  refreshCampaignDate();
  if (!messageContentReady() || !metadataReady() || !$('confirm-review').checked) {
    showToast('Preencha campanha, lista, contatos e uma legenda ou anexo antes de iniciar.');
    return;
  }
  await refreshConnection();
  if (!connectionReady || !whatsappTab?.id) {
    showToast('Conecte o WhatsApp Web antes de iniciar.');
    return;
  }
  if (['completed', 'stopped'].includes(state.campaign?.status)) await archiveCurrentCampaign();
  state.contacts.forEach(contact => {
    contact.status = 'pending';
    contact.detail = '';
    contact.updatedAt = null;
  });
  state.campaign = {
    id: crypto.randomUUID(),
    name: state.campaignName.trim(),
    date: state.campaignDate,
    listName: state.listName.trim(),
    templateName: state.templateName.trim(),
    captionTemplate: state.caption,
    customVariables: structuredClone(state.customVariables),
    attachmentType: state.image?.type || '',
    attachmentName: state.image?.name || '',
    delaySeconds: state.delaySeconds,
    batchSize: state.batchSize,
    batchPauseSeconds: state.batchPauseSeconds,
    driveProfile: activeDriveProfile,
    scriptVersion: chrome.runtime.getManifest().version,
    status: 'running',
    startedAt: new Date().toISOString(),
    completedAt: null,
    message: '',
    tabId: whatsappTab.id,
    logs: [{ at: new Date().toISOString(), stage: 'campaign_started', contacts: state.contacts.length, scriptVersion: chrome.runtime.getManifest().version }]
  };
  state.currentStep = 'sending';
  await persist();
  chrome.runtime.sendMessage({ type: 'CISC_KEEP_AWAKE' });
  render();
  runLoop();
}

async function runLoop() {
  if (runController?.loopActive) return;
  const controller = runController || { paused: false, stopped: false, loopActive: false };
  runController = controller;
  controller.loopActive = true;
  try {
    while (state.campaign?.status === 'running' && !controller.paused && !controller.stopped) {
      const contact = nextPending(state.contacts);
      if (!contact) {
        state.campaign.status = 'completed';
        state.campaign.completedAt = new Date().toISOString();
        state.campaign.message = 'Não há mais contatos pendentes. Exporte o relatório para arquivar o resultado.';
        await persist();
        render();
        break;
      }
      contact.status = 'sending';
      contact.detail = '';
      contact.updatedAt = new Date().toISOString();
      state.campaign.message = '';
      await persist();
      render();

      contact.renderedCaption = renderTemplate(state.caption, contact, new Date(), state.customVariables);
      let response;
      try {
        response = await sendToWhatsApp({
          type: 'CISC_SEND',
          payload: { phone: contact.phone, caption: contact.renderedCaption, image: state.image }
        }, 80000);
      } catch (error) {
        response = {
          ok: false,
          code: 'NO_RESPONSE',
          error: error.message || 'O WhatsApp Web não respondeu. Confira a conversa antes de retomar.',
          beforeDispatch: false
        };
      }

      state.campaign.logs ||= [];
      if (Array.isArray(response?.logs)) state.campaign.logs.push(...response.logs);
      else state.campaign.logs.push({ at: new Date().toISOString(), stage: 'attempt_finished_without_logs', code: response?.code || 'NO_RESPONSE' });

      contact.updatedAt = new Date().toISOString();
      if (response?.ok) {
        contact.status = 'sent';
        contact.detail = response.confirmation === 'preview_closed'
          ? 'Prévia fechada após o clique de envio. Não comprova entrega ou leitura.'
          : 'Nova mensagem de saída detectada após o clique. Não comprova entrega ou leitura.';
      } else if (response?.code === 'PENDING_DRAFT' && response?.beforeDispatch !== false) {
        contact.status = 'pending';
        contact.detail = 'Ainda não tentado: há um rascunho ou mídia pendente em outra conversa.';
        state.campaign.message = response.error;
      } else {
        contact.status = response?.beforeDispatch === false ? 'unknown' : 'failed';
        contact.detail = response?.error || 'Falha não identificada.';
        state.campaign.message = contact.detail;
      }
      await persist();
      render();

      if (!response?.ok && shouldPauseAfterError(response?.code, response?.beforeDispatch !== false)) {
        if (state.campaign.status === 'running') state.campaign.status = 'paused';
        controller.paused = true;
        state.campaign.message = contact.status === 'unknown'
          ? 'Resultado incerto. Confira a conversa; a retomada não reenviará este contato automaticamente.'
          : response?.code === 'PENDING_DRAFT'
            ? response.error
            : `${contact.detail} O envio foi pausado para revisão.`;
        await persist();
        render();
      }
      if (controller.paused || controller.stopped || state.campaign.status !== 'running') break;
      if (nextPending(state.contacts)) {
        const processedAttempts = state.contacts.filter(item => ['sent', 'failed', 'unknown', 'skipped'].includes(item.status)).length;
        const batchSize = Math.max(1, Number(state.campaign.batchSize || state.batchSize) || 40);
        const batchPauseSeconds = Math.max(0, Number(state.campaign.batchPauseSeconds ?? state.batchPauseSeconds) || 0);
        if (shouldPauseForBatch(processedAttempts, batchSize) && batchPauseSeconds > 0) {
          state.campaign.message = `Lote de ${batchSize} mensagens processadas. Pausa de ${batchPauseSeconds} segundos antes de continuar.`;
          state.campaign.logs.push({ at: new Date().toISOString(), stage: 'batch_pause_started', processedAttempts, seconds: batchPauseSeconds });
          await persist();
          render();
          await interruptibleDelay(batchPauseSeconds, controller);
          state.campaign.logs.push({ at: new Date().toISOString(), stage: 'batch_pause_finished', processedAttempts });
        } else {
          await interruptibleDelay(state.campaign.delaySeconds || state.delaySeconds, controller);
        }
      }
    }
  } finally {
    controller.loopActive = false;
    if (runController === controller) runController = null;
    chrome.runtime.sendMessage({ type: 'CISC_ALLOW_SLEEP' });
    if (state.campaign?.status === 'running' && campaignFinished(state.contacts)) {
      state.campaign.status = 'completed';
      state.campaign.completedAt = new Date().toISOString();
    }
    await persist();
    if (['completed', 'stopped'].includes(state.campaign?.status) && !state.campaign?.archived) await archiveCurrentCampaign();
    else render();
  }
}

async function pauseCampaign() {
  if (!state.campaign || state.campaign.status !== 'running') return;
  if (runController) runController.paused = true;
  state.campaign.status = 'paused';
  state.campaign.message = 'Pausa solicitada. Se uma mensagem já estava em preparação, aguarde o resultado antes de fechar o WhatsApp Web.';
  await persist();
  render();
}

async function resumeCampaign() {
  if (!state.campaign || state.campaign.status !== 'paused') return;
  const counts = campaignCounts(state.contacts);
  if (counts.unknown + counts.failed > 0) {
    const confirmed = await askConfirmation(
      'Conversas com falha revisadas?',
      `Há ${counts.failed} falha(s) e ${counts.unknown} resultado(s) incerto(s). Abra essas conversas e envie ou descarte manualmente qualquer imagem ou rascunho pendente. A extensão não reenviará esses contatos; seguirá somente para os pendentes depois da sua confirmação.`,
      'Revisei e quero retomar'
    );
    if (!confirmed) return;
  }
  await refreshConnection();
  if (!connectionReady) {
    showToast('O WhatsApp Web precisa estar conectado para retomar.');
    return;
  }
  if (runController) {
    runController.paused = false;
    runController.stopped = false;
  }
  state.campaign.status = 'running';
  state.campaign.message = '';
  await persist();
  chrome.runtime.sendMessage({ type: 'CISC_KEEP_AWAKE' });
  render();
  runLoop();
}

async function stopCampaign() {
  if (!state.campaign || !['running', 'paused'].includes(state.campaign.status)) return;
  const confirmed = await askConfirmation(
    'Parar este envio?',
    'Nenhum novo destinatário será processado. O relatório ficará disponível e você poderá preparar outro aviso depois.',
    'Parar envio'
  );
  if (!confirmed) return;
  if (runController) runController.stopped = true;
  state.campaign.status = 'stopped';
  state.campaign.message = 'Envio interrompido pelo operador. Contatos pendentes não serão processados.';
  state.campaign.completedAt ||= new Date().toISOString();
  await persist();
  await archiveCurrentCampaign();
  render();
}

async function processContactsFile(file) {
  if (['running', 'paused'].includes(state.campaign?.status)) {
    showToast('Pare o envio atual antes de substituir os contatos.');
    return;
  }
  if (!file) return;
  try {
    const { contacts, rejected } = await contactsFromFile(file);
    if (['completed', 'stopped'].includes(state.campaign?.status)) await archiveCurrentCampaign();
    state.contacts = contacts;
    state.rejected = rejected;
    if (!state.listName.trim()) state.listName = file.name.replace(/\.[^.]+$/, '');
    state.campaign = null;
    state.currentStep = 'contacts';
    await persist();
    render();
    showToast(`${contacts.length} contatos prontos para revisão.`);
  } catch (error) {
    showToast(error.message);
  } finally {
    $('csv-input').value = '';
  }
}

async function processImage(file) {
  if (['running', 'paused'].includes(state.campaign?.status)) {
    showToast('Pare o envio atual antes de substituir a imagem.');
    return;
  }
  if (!file) return;
  try {
    showToast(isPDFFile(file) ? 'Lendo o PDF…' : 'Lendo e otimizando a imagem…');
    state.image = await prepareAttachment(file);
    await persistImage();
    render();
    showToast(state.image.kind === 'pdf' ? 'PDF pronto. Confira o nome do arquivo e a legenda.' : 'Imagem pronta. Confira a prévia e a legenda.');
  } catch (error) {
    showToast(error.message);
  } finally {
    $('image-input').value = '';
  }
}

function setupDropzone(element, handler) {
  ['dragenter', 'dragover'].forEach(type => element.addEventListener(type, event => {
    event.preventDefault();
    element.classList.add('dragging');
  }));
  ['dragleave', 'drop'].forEach(type => element.addEventListener(type, event => {
    event.preventDefault();
    element.classList.remove('dragging');
  }));
  element.addEventListener('drop', event => handler(event.dataTransfer.files[0]));
}

function resetVariableForm() {
  editingVariableId = null;
  $('variable-name').value = '';
  $('variable-value').value = '';
}

function saveCustomVariable() {
  const name = normalizeVariableName($('variable-name').value);
  const value = $('variable-value').value.trim();
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    showToast('Use um nome iniciado por letra, apenas com letras, números e sublinhado.');
    return;
  }
  if (BUILT_IN_VARIABLE_NAMES.includes(name)) {
    showToast('Esse nome já pertence a uma variável automática. Escolha outro.');
    return;
  }
  if (!value) {
    showToast('Informe o texto que será inserido pela variável.');
    return;
  }
  if (state.customVariables.some(variable => variable.name === name && variable.id !== editingVariableId)) {
    showToast('Já existe uma variável com esse nome. Edite a variável existente.');
    return;
  }
  if (editingVariableId) {
    const variable = state.customVariables.find(item => item.id === editingVariableId);
    if (!variable) {
      resetVariableForm();
      render();
      return;
    }
    variable.name = name;
    variable.value = value;
    variable.updatedAt = new Date().toISOString();
  } else {
    state.customVariables.push({ id: crypto.randomUUID(), name, value, createdAt: new Date().toISOString() });
  }
  persistSoon();
  resetVariableForm();
  render();
  showToast('Variável salva neste navegador. Use o nome entre chaves duplas no modelo.');
}

async function deleteCustomVariable(id) {
  const variable = state.customVariables.find(item => item.id === id);
  if (!variable) return;
  const confirmed = await askConfirmation(
    'Excluir variável?',
    `A variável {{${variable.name}}} será removida deste navegador. Os modelos que a utilizam precisarão ser corrigidos.`,
    'Excluir variável'
  );
  if (!confirmed) return;
  state.customVariables = state.customVariables.filter(item => item.id !== id);
  if (editingVariableId === id) resetVariableForm();
  persistSoon();
  render();
  showToast('Variável excluída. Confira os modelos que utilizavam essa variável.');
}

function bindEvents() {
  document.querySelectorAll('[data-step]').forEach(button => button.addEventListener('click', () => setStep(button.dataset.step)));
  document.querySelectorAll('[data-back]').forEach(button => button.addEventListener('click', () => setStep(button.dataset.back)));
  $('to-aviso').addEventListener('click', () => setStep('aviso'));
  $('to-review').addEventListener('click', () => setStep('review'));
  $('refresh-connection').addEventListener('click', refreshConnection);
  $('open-whatsapp').addEventListener('click', async () => {
    const tabs = await whatsappTabs();
    if (tabs[0]?.id) {
      await chrome.tabs.update(tabs[0].id, { active: true });
      await chrome.windows.update(tabs[0].windowId, { focused: true });
    } else await chrome.tabs.create({ url: 'https://web.whatsapp.com/' });
    showToast('Conecte a conta e depois volte para atualizar a verificação.');
  });
  $('save-drive-config').addEventListener('click', () => saveDriveConfig());
  $('test-drive-connection').addEventListener('click', testDriveConnection);
  $('drive-profile').addEventListener('change', event => {
    activeDriveProfile = event.target.value === 'CIEVS' ? 'CIEVS' : 'CISC';
    driveConfig = driveProfiles[activeDriveProfile];
    driveFieldsInitialized = false;
    driveRuntime = driveConfigComplete()
      ? { status: 'ready', message: `Configuração do ${activeDriveProfile} carregada. Teste a conexão antes de usar.` }
      : { status: 'not_configured', message: `Informe a chave do ${activeDriveProfile}, salve e teste a conexão.` };
    chrome.storage.local.set({ ciscDriveConfig: { activeProfile: activeDriveProfile, profiles: driveProfiles } });
    renderDrive();
  });
  $('drive-settings').addEventListener('keydown', event => {
    if (event.key === 'Enter' && ['drive-endpoint', 'drive-key'].includes(event.target.id)) {
      event.preventDefault();
      saveDriveConfig();
    }
  });
  $('csv-input').addEventListener('change', event => processContactsFile(event.target.files[0]));
  $('replace-contacts').addEventListener('click', () => $('csv-input').click());
  $('download-template').addEventListener('click', () => {
    downloadText('modelo-contatos-cisc.csv', '\uFEFFNome;Telefone\r\nExemplo;\r\n');
  });
  setupDropzone($('csv-dropzone'), processContactsFile);
  $('image-input').addEventListener('change', event => processImage(event.target.files[0]));
  setupDropzone($('image-dropzone'), processImage);
  [['campaign-name', 'campaignName'], ['campaign-date', 'campaignDate'], ['list-name', 'listName']].forEach(([id, field]) => {
    $(id).addEventListener('input', event => {
      state[field] = event.target.value;
      persistSoon();
      render();
    });
  });
  $('remove-image').addEventListener('click', async () => {
    state.image = null;
    await persistImage();
    render();
  });
  $('campaign-name').addEventListener('change', () => {
    refreshCampaignDate();
    persistSoon();
    render();
  });
  $('template-select').addEventListener('change', event => {
    const template = state.templates.find(item => item.id === event.target.value);
    if (!template) return;
    state.selectedTemplateId = template.id;
    state.templateName = template.name;
    state.caption = template.body;
    persistSoon();
    render();
  });
  $('template-name').addEventListener('input', event => {
    state.templateName = event.target.value;
    persistSoon();
    render();
  });
  $('new-template').addEventListener('click', () => {
    const template = { id: crypto.randomUUID(), name: 'Novo modelo', body: state.caption, builtIn: false };
    state.templates.push(template);
    state.selectedTemplateId = template.id;
    state.templateName = template.name;
    persistSoon();
    render();
  });
  $('save-template').addEventListener('click', () => {
    const name = $('template-name').value.trim();
    if (!name) {
      showToast('Dê um nome ao modelo antes de salvar.');
      return;
    }
    let template = selectedTemplate();
    if (template.builtIn) {
      template = { id: crypto.randomUUID(), name, body: state.caption, builtIn: false };
      state.templates.push(template);
      state.selectedTemplateId = template.id;
    } else {
      template.name = name;
      template.body = state.caption;
      template.updatedAt = new Date().toISOString();
    }
    state.templateName = name;
    persistSoon();
    render();
    showToast('Modelo salvo neste navegador.');
  });
  $('delete-template').addEventListener('click', async () => {
    const template = selectedTemplate();
    if (template.builtIn) return;
    const confirmed = await askConfirmation('Excluir modelo?', `O modelo “${template.name}” será removido deste navegador.`, 'Excluir modelo');
    if (!confirmed) return;
    state.templates = state.templates.filter(item => item.id !== template.id);
    state.templates = [...createDefaultTemplates(), ...state.templates.filter(item => !item.builtIn)];
    state.selectedTemplateId = state.templates[0].id;
    state.templateName = state.templates[0].name;
    state.caption = state.templates[0].body;
    persistSoon();
    render();
  });
  $('save-variable').addEventListener('click', saveCustomVariable);
  $('cancel-variable-edit').addEventListener('click', () => {
    resetVariableForm();
    render();
  });
  ['variable-name', 'variable-value'].forEach(id => $(id).addEventListener('input', () => {
    renderVariables(['running', 'paused'].includes(state.campaign?.status));
  }));
  $('custom-variables-list').addEventListener('click', event => {
    const editButton = event.target.closest('[data-variable-edit]');
    if (editButton) {
      const variable = state.customVariables.find(item => item.id === editButton.dataset.variableEdit);
      if (!variable) return;
      editingVariableId = variable.id;
      $('variable-name').value = variable.name;
      $('variable-value').value = variable.value;
      render();
      $('variables-details').open = true;
      $('variable-value').focus();
      return;
    }
    const deleteButton = event.target.closest('[data-variable-delete]');
    if (deleteButton) void deleteCustomVariable(deleteButton.dataset.variableDelete);
  });
  $('caption').addEventListener('input', event => {
    state.caption = event.target.value;
    $('caption-count').textContent = `${state.caption.length}/1000`;
    persistSoon();
    render();
  });
  $('delay').addEventListener('change', event => {
    const value = Math.min(60, Math.max(5, Number(event.target.value) || 10));
    state.delaySeconds = value;
    event.target.value = value;
    persistSoon();
    render();
  });
  $('batch-size').addEventListener('change', event => {
    const value = Math.min(100, Math.max(1, Number(event.target.value) || 40));
    state.batchSize = value;
    event.target.value = value;
    persistSoon();
    render();
  });
  $('batch-pause').addEventListener('change', event => {
    const value = Math.min(600, Math.max(0, Number(event.target.value) || 0));
    state.batchPauseSeconds = value;
    event.target.value = value;
    persistSoon();
    render();
  });
  $('confirm-review').addEventListener('change', render);
  $('start-campaign').addEventListener('click', startCampaign);
  $('pause-campaign').addEventListener('click', pauseCampaign);
  $('resume-campaign').addEventListener('click', resumeCampaign);
  $('stop-campaign').addEventListener('click', stopCampaign);
  $('export-report').addEventListener('click', () => {
    if (!state.campaign) return;
    downloadText(`relatorio-cisc-${state.campaign.id.slice(0, 8)}.csv`, reportToCSV(state.contacts, state.campaign));
  });
  $('copy-logs').addEventListener('click', async () => {
    const logs = state.campaign?.logs || [];
    if (!logs.length) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(currentLogsPayload(), null, 2));
      showToast('Logs copiados sem os números completos dos contatos.');
    } catch (_) {
      showToast('Não foi possível copiar. Use Baixar logs JSON.');
    }
  });
  $('export-logs').addEventListener('click', () => {
    if (!state.campaign?.logs?.length) return;
    downloadText(`logs-cisc-${state.campaign.id.slice(0, 8)}.json`, JSON.stringify(currentLogsPayload(), null, 2), 'application/json;charset=utf-8');
  });
  $('history-list').addEventListener('click', event => {
    const detailsButton = event.target.closest('[data-history-details]');
    if (detailsButton) {
      showHistoryDetails(detailsButton.dataset.historyDetails);
      return;
    }
    const syncButton = event.target.closest('[data-history-sync]');
    if (syncButton) {
      void syncCampaignById(syncButton.dataset.historySync);
      return;
    }
    const button = event.target.closest('[data-history-export]');
    if (!button) return;
    const item = state.history.find(campaign => campaign.id === button.dataset.historyExport);
    if (!item) return;
    downloadText(`relatorio-cisc-${item.id.slice(0, 8)}.csv`, reportToCSV(item.contacts || [], item));
  });
  $('history-dialog-close').addEventListener('click', () => $('history-dialog').close());
  $('history-dialog-sync').addEventListener('click', () => {
    if (activeHistoryId) void syncCampaignById(activeHistoryId);
  });
  $('history-dialog-csv').addEventListener('click', () => {
    const item = state.history.find(campaign => campaign.id === activeHistoryId);
    if (!item) return;
    downloadText(`relatorio-cisc-${item.id.slice(0, 8)}.csv`, reportToCSV(item.contacts || [], item));
  });
  $('history-dialog-logs').addEventListener('click', () => {
    const item = state.history.find(campaign => campaign.id === activeHistoryId);
    if (!item) return;
    downloadText(`logs-cisc-${item.id.slice(0, 8)}.json`, JSON.stringify(currentLogsPayload(item), null, 2), 'application/json;charset=utf-8');
  });
  $('history-dialog-json').addEventListener('click', () => {
    const item = state.history.find(campaign => campaign.id === activeHistoryId);
    if (!item) return;
    downloadText(`campanha-completa-cisc-${item.id.slice(0, 8)}.json`, JSON.stringify(item, null, 2), 'application/json;charset=utf-8');
  });
  $('new-campaign').addEventListener('click', async () => {
    const confirmed = await askConfirmation(
      'Preparar novo aviso?',
      'Os contatos serão mantidos, mas a imagem, a legenda e o relatório atual serão removidos deste painel. Exporte o relatório antes, se necessário.',
      'Preparar novo aviso'
    );
    if (!confirmed) return;
    if (runController) runController.stopped = true;
    await archiveCurrentCampaign();
    state.contacts.forEach(contact => {
      contact.status = 'pending';
      contact.detail = '';
      contact.updatedAt = null;
    });
    state.campaign = null;
    state.image = null;
    state.caption = selectedTemplate().body;
    refreshCampaignDate();
    state.currentStep = 'aviso';
    await persistImage();
    await persist();
    render();
  });
  $('clear-data').addEventListener('click', async () => {
    const confirmed = await askConfirmation(
      'Limpar dados locais?',
      'Contatos, imagem, legenda, histórico local e configuração da sincronização serão removidos deste navegador. Os dados já gravados no Drive do CISC não serão apagados.',
      'Limpar tudo'
    );
    if (!confirmed) return;
    if (runController) runController.stopped = true;
    state = emptyState();
    driveConfig = { endpointUrl: DEFAULT_DRIVE_ENDPOINT, writeKey: '' };
    driveProfiles = {
      CISC: { endpointUrl: DEFAULT_DRIVE_ENDPOINT, writeKey: '' },
      CIEVS: { endpointUrl: DEFAULT_DRIVE_ENDPOINT, writeKey: '' }
    };
    activeDriveProfile = 'CISC';
    driveRuntime = { status: 'not_configured', message: 'Salve a configuração e teste a conexão antes do primeiro envio.' };
    driveFieldsInitialized = false;
    resetVariableForm();
    await chrome.storage.local.remove(['ciscState', 'ciscImage', 'ciscDriveConfig']);
    render();
    showToast('Dados locais removidos.');
  });
  $('dialog-cancel').addEventListener('click', () => resolveDialog(false));
  $('dialog-confirm').addEventListener('click', () => resolveDialog(true));
  $('confirm-dialog').addEventListener('cancel', event => {
    event.preventDefault();
    resolveDialog(false);
  });
}

async function init() {
  bindEvents();
  const saved = await chrome.storage.local.get(['ciscState', 'ciscImage', 'ciscDriveConfig']);
  state = { ...emptyState(), ...(saved.ciscState || {}), image: saved.ciscImage || null };
  const savedDrive = saved.ciscDriveConfig || {};
  driveProfiles = {
    CISC: { endpointUrl: DEFAULT_DRIVE_ENDPOINT, ...(savedDrive.profiles?.CISC || {}) },
    CIEVS: { endpointUrl: DEFAULT_DRIVE_ENDPOINT, ...(savedDrive.profiles?.CIEVS || {}) }
  };
  if (!savedDrive.profiles) driveProfiles.CISC = { endpointUrl: DEFAULT_DRIVE_ENDPOINT, ...savedDrive };
  activeDriveProfile = savedDrive.activeProfile === 'CIEVS' ? 'CIEVS' : 'CISC';
  driveConfig = driveProfiles[activeDriveProfile];
  driveRuntime = driveConfigComplete()
    ? { status: 'ready', message: 'Configuração carregada. Teste a conexão antes do primeiro envio neste computador.' }
    : { status: 'not_configured', message: 'Salve a configuração e teste a conexão antes do primeiro envio.' };
  const previousVersion = Number(state.version || 0);
  ensureTemplates(previousVersion);
  if (previousVersion < 6 && Number(state.delaySeconds) === 8) state.delaySeconds = 10;
  state.delaySeconds ||= 10;
  state.batchSize ||= 40;
  state.batchPauseSeconds ??= 120;
  state.customVariables = (Array.isArray(state.customVariables) ? state.customVariables : [])
    .filter(variable => variable && normalizeVariableName(variable.name))
    .map(variable => ({
      ...variable,
      id: variable.id || crypto.randomUUID(),
      name: normalizeVariableName(variable.name),
      value: String(variable.value ?? '')
    }));
  state.history ||= [];
  state.history.forEach(item => {
    item.driveProfile ||= 'CISC';
    item.sync ||= {
      status: item.archived ? (driveConfigComplete(item.driveProfile) ? 'ready' : 'not_configured') : 'not_configured',
      attempts: 0,
      lastAttemptAt: null,
      syncedAt: null,
      error: ''
    };
    if (item.sync.status === 'syncing') {
      item.sync.status = 'error';
      item.sync.error = 'A sincronização foi interrompida quando o painel foi fechado. Use Sincronizar para tentar novamente.';
    }
  });
  refreshCampaignDate();
  recoverInterrupted(state);
  if (state.campaign) state.currentStep = 'sending';
  if (!state.contacts?.length && !state.campaign) state.currentStep = 'contacts';
  await persist();
  render();
  if (['completed', 'stopped'].includes(state.campaign?.status) && !state.campaign?.archived) await archiveCurrentCampaign();
  await refreshConnection();
}

let connectionRefreshTimer = null;
chrome.runtime.onMessage.addListener(message => {
  if (message?.type !== 'CISC_WHATSAPP_UPDATED') return;
  clearTimeout(connectionRefreshTimer);
  connectionRefreshTimer = setTimeout(() => refreshConnection({ silent: true }).catch(() => {}), 700);
});

window.addEventListener('beforeunload', () => {
  if (state.campaign?.status === 'running') {
    state.campaign.status = 'paused';
    state.campaign.message = 'O painel foi fechado. Ao reabrir, confira qualquer resultado incerto antes de retomar.';
    persist();
  }
  chrome.runtime.sendMessage({ type: 'CISC_ALLOW_SLEEP' });
});

init().catch(error => {
  console.error(error);
  showToast('Não foi possível iniciar o painel. Reabra a extensão.');
});
