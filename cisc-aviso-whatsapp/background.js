import { compactCampaignForDrive, normalizeDriveEndpoint, sanitizeDriveText } from './lib/drive-sync.js';

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.windowId) return;
  await chrome.sidePanel.open({ windowId: tab.windowId });
});

const isWhatsAppTab = tab => Boolean(tab?.url?.startsWith('https://web.whatsapp.com/'));

async function ensureWhatsAppScripts(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/page-agent.js'],
      world: 'MAIN'
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/bridge.js'],
      world: 'ISOLATED'
    });
    return { ok: true, version: chrome.runtime.getManifest().version };
  } catch (error) {
    return { ok: false, error: error.message || 'Falha ao preparar o WhatsApp Web.' };
  }
}

function notifyPanel(tabId) {
  chrome.runtime.sendMessage({ type: 'CISC_WHATSAPP_UPDATED', tabId }).catch(() => {});
}

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !isWhatsAppTab(tab)) return;
  await ensureWhatsAppScripts(tabId);
  notifyPanel(tabId);
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!isWhatsAppTab(tab)) return;
  await ensureWhatsAppScripts(tabId);
  notifyPanel(tabId);
});

async function handleDriveRequest(message) {
  const token = String(message.token || '');
  let endpointUrl;
  try {
    endpointUrl = normalizeDriveEndpoint(message.endpointUrl);
    if (!token) throw new Error('Informe a chave de escrita antes de sincronizar.');
    if (!['ping', 'append_campaign'].includes(message.action)) throw new Error('Ação de sincronização não reconhecida.');
  } catch (error) {
    return { ok: false, code: 'INVALID_CONFIG', error: sanitizeDriveText(error.message, token) };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), message.action === 'ping' ? 20000 : 90000);
  try {
    const profile = message.profile === 'CIEVS' ? 'CIEVS' : 'CISC';
    const body = { action: message.action, token, profile };
    if (message.action === 'append_campaign') {
      const campaign = compactCampaignForDrive(message.campaign, token);
      if (!campaign.id || !Array.isArray(campaign.contacts)) {
        return { ok: false, code: 'INVALID_CAMPAIGN', error: 'A campanha não possui os dados necessários para sincronizar.' };
      }
      body.campaign = campaign;
    }

    const response = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'follow',
      signal: controller.signal
    });
    const raw = await response.text();
    let result;
    try {
      result = JSON.parse(raw);
    } catch (_) {
      return {
        ok: false,
        code: 'INVALID_RESPONSE',
        error: 'O Apps Script não retornou uma resposta JSON. Confira a implantação e o acesso do endpoint.'
      };
    }
    if (!response.ok) {
      return { ok: false, code: 'HTTP_ERROR', error: `O endpoint respondeu com HTTP ${response.status}.` };
    }
    if (!result?.ok) {
      return { ok: false, code: 'ENDPOINT_ERROR', error: sanitizeDriveText(result?.error || 'O endpoint recusou a solicitação.', token) };
    }
    return {
      ok: true,
      service: result.service || '',
      profile: result.profile || profile,
      time: result.time || null,
      campaignId: result.campaignId || body.campaign?.id || null,
      contacts: Number(result.contacts || 0),
      logs: Number(result.logs || 0)
    };
  } catch (error) {
    const messageText = error?.name === 'AbortError'
      ? 'A sincronização demorou mais que o esperado. Verifique a conexão e tente novamente.'
      : 'Não foi possível conectar ao Apps Script. Verifique a internet e a configuração.';
    return { ok: false, code: error?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR', error: messageText };
  } finally {
    clearTimeout(timeout);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'CISC_ENSURE_WHATSAPP') {
    ensureWhatsAppScripts(message.tabId).then(sendResponse);
    return true;
  }
  if (message?.type === 'CISC_DRIVE_REQUEST') {
    handleDriveRequest(message).then(sendResponse);
    return true;
  }
  if (message?.type === 'CISC_KEEP_AWAKE') {
    chrome.power.requestKeepAwake('system');
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type === 'CISC_ALLOW_SLEEP') {
    chrome.power.releaseKeepAwake();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
