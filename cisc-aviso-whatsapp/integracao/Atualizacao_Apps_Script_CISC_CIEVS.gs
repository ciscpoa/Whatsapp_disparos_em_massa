const CONFIG = {
  PROFILES: {
    CISC: {
      WRITE_KEY: 'COLE_A_CHAVE_ATUAL_DO_CISC',
      FOLDER_ID: '1MnzsKVpKIQPB4oG-H_ioc4O240Ews5Cx',
      SHEET_NAME: 'CISC — Histórico de campanhas'
    },
    CIEVS: {
      WRITE_KEY: 'COLE_A_CHAVE_NOVA_DO_CIEVS',
      FOLDER_ID: '1MlDLlsLM7oWr4MBSTUqOI6JHxGbKQ2Uc',
      SHEET_NAME: 'CIEVS — Histórico de campanhas'
    }
  }
};

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const profileName = String(body.profile || 'CISC').toUpperCase();
    const profile = CONFIG.PROFILES[profileName];

    if (!profile || body.token !== profile.WRITE_KEY) {
      return json_({ ok: false, error: 'Equipe ou chave inválida.' });
    }
    if (body.action === 'ping') {
      return json_({ ok: true, service: 'cisc-campaign-sync', profile: profileName, time: new Date() });
    }
    if (body.action !== 'append_campaign') {
      return json_({ ok: false, error: 'Ação desconhecida.' });
    }

    const campaign = body.campaign;
    if (!campaign || !campaign.id || !Array.isArray(campaign.contacts)) {
      return json_({ ok: false, error: 'Campanha inválida.' });
    }
    if (campaign.contacts.length > 200) {
      return json_({ ok: false, error: 'Máximo de 200 contatos por campanha.' });
    }

    return json_(saveCampaign_(campaign, profile, profileName));
  } catch (error) {
    return json_({ ok: false, error: String(error.message || error) });
  }
}

function saveCampaign_(campaign, profile, profileName) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const folder = DriveApp.getFolderById(profile.FOLDER_ID);
    const filename = `${campaign.id}.json`;
    const content = JSON.stringify(campaign);
    const existing = folder.getFilesByName(filename);
    let file;

    if (existing.hasNext()) {
      file = existing.next();
      file.setContent(content);
    } else {
      file = folder.createFile(filename, content, MimeType.PLAIN_TEXT);
    }

    const workbook = getWorkbook_(folder, profile.SHEET_NAME);
    const campaigns = workbook.getSheetByName('Campanhas') || workbook.insertSheet('Campanhas');
    const sends = workbook.getSheetByName('Envios') || workbook.insertSheet('Envios');
    const logsSheet = workbook.getSheetByName('Logs') || workbook.insertSheet('Logs');

    upsert_(
      campaigns,
      ['id', 'nome', 'data', 'lista', 'template', 'anexo', 'status', 'inicio', 'conclusao', 'intervalo_segundos', 'script', 'arquivado_em', 'legenda_template', 'equipe', 'lote_mensagens', 'pausa_lote_segundos'],
      campaign.id,
      [
        campaign.id, campaign.name, campaign.date, campaign.listName,
        campaign.templateName, campaign.attachmentName, campaign.status,
        campaign.startedAt, campaign.completedAt, campaign.delaySeconds,
        campaign.scriptVersion, campaign.archivedAt, campaign.captionTemplate,
        profileName, campaign.batchSize || 40, campaign.batchPauseSeconds || 0
      ]
    );

    campaign.contacts.forEach(contact => {
      const key = `${campaign.id}|${contact.phone}`;
      upsert_(
        sends,
        ['campanha_id', 'campanha', 'data', 'lista', 'contato', 'telefone', 'resultado', 'detalhe', 'atualizado_em', 'mensagem'],
        key,
        [
          campaign.id, campaign.name, campaign.date, campaign.listName,
          contact.name, contact.phone, contact.status, contact.detail,
          contact.updatedAt, contact.renderedCaption || ''
        ]
      );
    });

    (campaign.logs || []).forEach(entry => {
      const details = Object.assign({}, entry);
      delete details.at;
      delete details.stage;
      delete details.phone;
      const key = `${campaign.id}|${entry.at}|${entry.stage}|${entry.phone || ''}`;
      upsert_(
        logsSheet,
        ['campanha_id', 'timestamp', 'etapa', 'telefone_mascarado', 'detalhes'],
        key,
        [campaign.id, entry.at, entry.stage, entry.phone || '', JSON.stringify(details)]
      );
    });

    return {
      ok: true,
      profile: profileName,
      campaignId: campaign.id,
      contacts: campaign.contacts.length,
      logs: (campaign.logs || []).length,
      driveFileUrl: file.getUrl(),
      spreadsheetUrl: workbook.getUrl()
    };
  } finally {
    lock.releaseLock();
  }
}

function getWorkbook_(folder, sheetName) {
  const files = folder.getFilesByName(sheetName);
  let workbook;
  if (files.hasNext()) {
    workbook = SpreadsheetApp.openById(files.next().getId());
  } else {
    workbook = SpreadsheetApp.create(sheetName);
    DriveApp.getFileById(workbook.getId()).moveTo(folder);
  }

  const campaigns = workbook.getSheetByName('Campanhas') || workbook.insertSheet('Campanhas');
  workbook.setActiveSheet(campaigns);

  const emptyDefault = workbook.getSheetByName('Página1') || workbook.getSheetByName('Sheet1');
  if (emptyDefault && emptyDefault.getLastRow() === 0 && workbook.getSheets().length > 1) {
    workbook.deleteSheet(emptyDefault);
  }

  return workbook;
}

function upsert_(sheet, headers, key, row) {
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }

  const lastRow = sheet.getLastRow();
  const values = lastRow > 1
    ? sheet.getRange(2, 1, lastRow - 1, 1).getValues()
    : [];

  for (let i = 0; i < values.length; i += 1) {
    if (String(values[i][0]) === key) {
      sheet.getRange(i + 2, 1, 1, row.length).setValues([row.map(cell_)]);
      return;
    }
  }
  sheet.getRange(lastRow + 1, 1, 1, row.length).setValues([row.map(cell_)]);
}

function cell_(value) {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /^[=+\-@]/.test(text) ? `'${text}` : text;
}

function json_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function setupProfile(profileName) {
  const profile = CONFIG.PROFILES[profileName];
  if (!profile) throw new Error('Equipe não encontrada.');
  const folder = DriveApp.getFolderById(profile.FOLDER_ID);
  const workbook = getWorkbook_(folder, profile.SHEET_NAME);
  return {
    profile: profileName,
    folder: folder.getUrl(),
    spreadsheet: workbook.getUrl()
  };
}

function setupCisc() {
  return setupProfile('CISC');
}

function setupCievs() {
  return setupProfile('CIEVS');
}

function testProfilePing(profileName) {
  const profile = CONFIG.PROFILES[profileName];
  const endpoint = 'COLE_A_URL_ATUAL_DO_APPS_SCRIPT';
  const response = UrlFetchApp.fetch(endpoint, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({
      action: 'ping',
      profile: profileName,
      token: profile.WRITE_KEY
    }),
    followRedirects: true,
    muteHttpExceptions: true
  });
  Logger.log('Equipe: ' + profileName);
  Logger.log('Código HTTP: ' + response.getResponseCode());
  Logger.log('Resposta: ' + response.getContentText());
}

function testCiscPing() {
  testProfilePing('CISC');
}

function testCievsPing() {
  testProfilePing('CIEVS');
}
