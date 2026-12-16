/* Ponte entre o painel e o WhatsApp Web. Não faz requisições externas. */
(() => {
  if (window.__CISC_POA_BRIDGE_ACTIVE__) return;
  window.__CISC_POA_BRIDGE_ACTIVE__ = true;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const normalize = text => String(text || '')
    .replace(/[\u200B\u200C\u200D\uFEFF]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .trim();
  const comparableText = text => normalize(text).replace(/\s+/g, ' ');
  const failure = (code, message, beforeDispatch = true) => Object.assign(new Error(message), { code, beforeDispatch });
  let busy = false;
  let attemptLogs = [];

  const maskPhone = phone => phone ? `${phone.slice(0, 2)}********${phone.slice(-4)}` : '';
  function log(stage, details = {}) {
    attemptLogs.push({ at: new Date().toISOString(), stage, ...details });
  }

  function brazilVariants(digits) {
    const clean = String(digits || '').replace(/\D/g, '');
    const variants = new Set();
    if (!clean) return variants;
    variants.add(clean);
    if (/^55[1-9]\d{10}$/.test(clean) && clean[4] === '9') {
      variants.add(clean.slice(0, 4) + clean.slice(5));
    } else if (/^55[1-9]\d{9}$/.test(clean) && /^[6-9]/.test(clean[4])) {
      variants.add(clean.slice(0, 4) + '9' + clean.slice(4));
    }
    return variants;
  }

  function phonesMatch(expected, actual) {
    if (!expected || !actual) return false;
    const expectedSet = brazilVariants(expected);
    const actualSet = brazilVariants(actual);
    for (const candidate of expectedSet) {
      if (actualSet.has(candidate)) return true;
    }
    return false;
  }

  function readText(root) {
    if (!root) return '';
    let text = '';
    const walk = node => {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.nodeValue;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName;
      if (tag === 'BR') {
        text += '\n';
        return;
      }
      if (tag === 'IMG') {
        text += node.getAttribute('data-text') || node.getAttribute('alt') || '';
        return;
      }
      const block = /^(DIV|P|SECTION|ARTICLE|HEADER|FOOTER)$/.test(tag);
      if (block && text && !text.endsWith('\n')) text += '\n';
      node.childNodes.forEach(walk);
      if (block && text && !text.endsWith('\n')) text += '\n';
    };
    root.childNodes.forEach(walk);
    return text;
  }

  function visibleControl(element) {
    if (!element || element.disabled || element.getAttribute('aria-disabled') === 'true') return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width >= 10 && rect.height >= 10 && style.display !== 'none' && style.visibility !== 'hidden';
  }

  function allSendButtons(root = document) {
    if (!root) return [];
    const seen = new Set();
    root.querySelectorAll('[data-icon*="send"], [data-testid="send"]').forEach(icon => {
      const btn = icon.closest('button, [role="button"]') || icon.parentElement;
      if (btn) seen.add(btn);
    });
    root.querySelectorAll([
      'button[aria-label*="enviar" i]', '[role="button"][aria-label*="enviar" i]',
      'button[aria-label*="send" i]', '[role="button"][aria-label*="send" i]'
    ].join(',')).forEach(btn => seen.add(btn));
    return Array.from(seen).filter(visibleControl);
  }

  function sendButton(root) {
    return allSendButtons(root)[0] || null;
  }

  function composer() {
    return document.querySelector('#main footer [contenteditable="true"][role="textbox"]') ||
      document.querySelector('#main footer [contenteditable="true"]');
  }

  function isPdfPreview(dialog) {
    if (!dialog) return false;
    const testid = String(dialog.dataset?.testid || '');
    const signature = `${testid} ${dialog.textContent || ''}`;
    return /pdf|documento|document/i.test(signature);
  }

  function mediaDialog() {
    const explicit = document.querySelector([
      '[data-testid="media-editor"]',
      '[data-testid="media-caption-input-container"]',
      '[data-testid="media-viewer-modal"]',
      '[data-testid="document-editor"]',
      '[data-testid="document-caption-input-container"]'
    ].join(','));
    if (explicit) {
      const closest = explicit.closest('[role="dialog"], [data-testid="media-editor"], [data-testid="media-viewer-modal"]');
      let container = closest || explicit.parentElement;
      for (let depth = 0; container && depth < 10; depth += 1) {
        if ((container.querySelector('img, canvas') || isPdfPreview(container)) && sendButton(container)) return container;
        container = container.parentElement;
      }
      return closest || explicit;
    }

    const portal = Array.from(document.querySelectorAll('[role="dialog"], body > div:not(#app)')).find(dialog =>
      (dialog.querySelector('img, canvas') || isPdfPreview(dialog)) && sendButton(dialog)
    );
    if (portal) return portal;

    // Fallback para overlays de prévia montados dentro de #app (sem role="dialog" ou data-testid)
    const externalSendButtons = allSendButtons(document).filter(btn =>
      !btn.closest('#main footer') &&
      !btn.closest('#main header') &&
      !btn.closest('#pane-side') &&
      !btn.closest('[data-id]')
    );
    for (const btn of externalSendButtons) {
      let container = btn.parentElement;
      for (let depth = 0; container && depth < 12; depth += 1) {
        if (container === document.body || container.id === 'app') break;
        if (container.querySelector('#main footer, #pane-side, #main header')) break;
        if (container.querySelector('img[src^="blob:"], img[src^="data:image"], canvas') || isPdfPreview(container)) {
          return container;
        }
        container = container.parentElement;
      }
    }
    return null;
  }

  function isStickerDialog(dialog) {
    if (!dialog) return false;
    if (dialog.querySelector('[data-testid*="sticker-maker" i], [data-testid*="sticker-editor" i]')) return true;
    const headers = Array.from(dialog.querySelectorAll('h1, h2, h3, [role="heading"]'))
      .map(el => el.textContent || '')
      .join(' ');
    return /criar figurinha|nova figurinha|editar figurinha|create sticker|new sticker|edit sticker/i.test(headers);
  }

  function captionEditor(dialog) {
    const isVisibleEditor = element => {
      if (!element || element === composer()) return false;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width >= 20 && rect.height >= 10 && style.visibility !== 'hidden' && style.display !== 'none';
    };

    const explicit = dialog.querySelector([
      '[data-testid="media-caption-input-container"] [contenteditable="true"]',
      '[data-testid="media-caption-input-container"][contenteditable="true"]',
      '[data-testid="media-caption-input-container"] [contenteditable="plaintext-only"]',
      '[data-testid="media-caption-input-container"][contenteditable="plaintext-only"]',
      '[data-testid="document-caption-input-container"] [contenteditable="true"]',
      '[data-testid="document-caption-input-container"][contenteditable="true"]',
      '[data-testid="document-caption-input-container"] [contenteditable="plaintext-only"]',
      '[data-testid="document-caption-input-container"][contenteditable="plaintext-only"]'
    ].join(','));
    if (isVisibleEditor(explicit)) return explicit;

    const labeled = Array.from(dialog.querySelectorAll([
      '[contenteditable="true"][aria-label*="legenda" i]',
      '[contenteditable="true"][aria-label*="caption" i]',
      '[contenteditable="true"][aria-placeholder*="legenda" i]',
      '[contenteditable="true"][aria-placeholder*="caption" i]',
      '[contenteditable="true"][aria-label*="mensagem" i]',
      '[contenteditable="true"][aria-label*="message" i]'
    ].join(','))).find(isVisibleEditor);
    if (labeled) return labeled;

    const candidates = Array.from(dialog.querySelectorAll([
      '[contenteditable="true"][data-lexical-editor="true"]',
      '[contenteditable="true"][role="textbox"]',
      '[contenteditable="plaintext-only"][role="textbox"]',
      '[contenteditable="true"]',
      '[contenteditable="plaintext-only"]'
    ].join(','))).filter(isVisibleEditor);

    return candidates[candidates.length - 1] || null;
  }

  function invalidPhoneDialog() {
    return Array.from(document.querySelectorAll('[role="dialog"]')).find(dialog =>
      /número.*inválido|numero.*invalido|não.*whatsapp|nao.*whatsapp|inexistente|phone number.*invalid|isn.t on whatsapp/i.test(dialog.textContent || '')
    ) || null;
  }

  function ensureNoPendingWork() {
    if (mediaDialog()) {
      throw failure('PENDING_DRAFT', 'Há uma imagem ou prévia pendente na conversa atual. Envie ou descarte a mídia manualmente antes de retomar; nenhuma outra conversa será aberta.');
    }
    const box = composer();
    if (box && normalize(readText(box))) {
      throw failure('PENDING_DRAFT', 'Há um rascunho na conversa atual. Revise-o ou apague-o manualmente antes de retomar; nenhuma outra conversa será aberta.');
    }
    if (box?.querySelector('img[src^="blob:"], img[src^="data:image"], canvas, video') || document.querySelector('#main footer [data-testid="image-thumb"]')) {
      throw failure('PENDING_DRAFT', 'Há uma imagem anexada ou rascunho visual na conversa atual. Envie ou descarte a mídia manualmente antes de retomar.');
    }
  }

  function triggerClick(element) {
    const rect = element.getBoundingClientRect();
    const init = {
      bubbles: true, cancelable: true, view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    };
    element.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 1, isPrimary: true }));
    element.dispatchEvent(new MouseEvent('mousedown', init));
    element.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1, isPrimary: true }));
    element.dispatchEvent(new MouseEvent('mouseup', init));
    element.click();
  }

  function fileInputCandidates() {
    return Array.from(document.querySelectorAll('input[type="file"]')).map(input => {
      const accept = String(input.accept || '').toLowerCase();
      const menuItem = input.closest('li, [role="menuitem"], [role="button"], button');
      const menuText = normalize(menuItem?.textContent || menuItem?.getAttribute?.('aria-label') || '');
      const stickerLike = accept.includes('webp') ||
        accept.includes('sticker') ||
        /figurinha|sticker/i.test(menuText);
      const photoMenuLike = /fotos\s*e\s*v[ií]deos|photos\s*&\s*videos|galeria/i.test(menuText) && !stickerLike;
      return {
        input, accept, menuText,
        hasImage: accept.includes('image'),
        hasVideo: accept.includes('video'),
        inFooter: Boolean(input.closest('#main footer')),
        stickerLike,
        photoMenuLike
      };
    });
  }

  function imageFileInput() {
    const candidates = fileInputCandidates().filter(candidate =>
      !candidate.stickerLike && (
        (candidate.hasImage && candidate.hasVideo) ||
        (candidate.hasImage && candidate.photoMenuLike && !candidate.inFooter)
      )
    );
    candidates.sort((a, b) => Number(b.photoMenuLike) - Number(a.photoMenuLike));
    return candidates[0]?.input || null;
  }

  function documentFileInput() {
    const candidates = fileInputCandidates().filter(candidate => {
      if (candidate.stickerLike) return false;
      const accept = candidate.accept;
      return accept.includes('pdf') || accept === '*' || accept === '' || /documento|document/i.test(candidate.menuText);
    });
    candidates.sort((a, b) => Number(b.accept.includes('pdf')) - Number(a.accept.includes('pdf')));
    return candidates[0]?.input || null;
  }

  async function waitForMediaPreview(timeout, previousOutgoingCount, stage) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (!navigator.onLine) throw failure('OFFLINE', 'A conexão foi perdida. Retome depois de reconectar.');
      if (outgoingCount() > previousOutgoingCount) {
        log('media_sent_early', { previousOutgoingCount, currentOutgoingCount: outgoingCount() });
        throw failure('MEDIA_SENT_EARLY', 'O WhatsApp enviou a imagem antes da confirmação. Pare o envio e revise a conversa; nenhum texto será enviado.');
      }
      const dialog = mediaDialog();
      if (dialog) return dialog;
      await pause(200);
    }
    if (stage) log('media_preview_wait_expired', { stage });
    return null;
  }

  async function attachViaPaste(file, previousOutgoingCount) {
    const box = composer();
    if (!box) return null;
    box.click();
    box.focus();
    await pause(120);
    const transfer = new DataTransfer();
    transfer.items.add(file);
    box.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true, cancelable: true, clipboardData: transfer
    }));
    log('attach_paste_dispatched', { type: file.type, size: file.size });
    return waitForMediaPreview(4500, previousOutgoingCount, 'paste');
  }

  async function attachViaDrop(file, previousOutgoingCount) {
    const main = document.querySelector('#main');
    if (!main) return null;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    main.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    await pause(180);
    const target = main.querySelector('[data-testid*="drop" i], [class*="drag" i]') || main;
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    log('attach_drop_dispatched', { type: file.type, size: file.size });
    return waitForMediaPreview(4500, previousOutgoingCount, 'drop');
  }

  async function attachViaFileInput(file, previousOutgoingCount, kind = 'image') {
    log('file_inputs_detected', {
      kind,
      candidates: fileInputCandidates().map(({ accept, hasImage, hasVideo, inFooter, stickerLike, photoMenuLike }) =>
        ({ accept, hasImage, hasVideo, inFooter, stickerLike, photoMenuLike }))
    });
    let input = kind === 'pdf' ? documentFileInput() : imageFileInput();
    if (!input) {
      const attach = document.querySelector([
        '#main footer [data-icon="attach-menu-plus"]',
        '#main footer [data-icon="plus-rounded"]',
        '#main footer [aria-label*="anexar" i]',
        '#main footer [aria-label*="attach" i]',
        '#main footer [data-icon="plus"]'
      ].join(','));
      const clickable = attach?.closest('button, [role="button"]') || attach;
      if (!clickable) {
        log('attach_menu_not_found');
        return null;
      }
      triggerClick(clickable);
      log('attach_menu_opened', { label: clickable.getAttribute('aria-label') || clickable.dataset.icon || '' });
      try {
        input = await until(() => kind === 'pdf' ? documentFileInput() : imageFileInput(), { timeout: 5000, stage: kind === 'pdf' ? 'o seletor de Documento aparecer' : 'o seletor de Fotos e vídeos aparecer' });
      } catch (_) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        log('photo_video_input_not_found', {
          candidatesAfterMenu: fileInputCandidates().map(({ accept, hasImage, hasVideo, inFooter, stickerLike, photoMenuLike }) =>
            ({ accept, hasImage, hasVideo, inFooter, stickerLike, photoMenuLike }))
        });
        return null;
      }
    }
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    log('file_input_selected', { accept: String(input.accept || '') });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    log('file_input_change_dispatched');
    return waitForMediaPreview(12000, previousOutgoingCount, 'file_input');
  }

  async function until(check, { timeout = 20000, stage = 'a interface responder' } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (!navigator.onLine) throw failure('OFFLINE', 'A conexão foi perdida. Retome depois de reconectar.');
      const invalid = invalidPhoneDialog();
      if (invalid) {
        const button = Array.from(invalid.querySelectorAll('button, [role="button"]'))
          .find(item => /^(ok|fechar|close)$/i.test((item.textContent || '').trim()));
        button?.click();
        throw failure('INVALID_PHONE', 'O WhatsApp informou que o telefone é inválido ou não está disponível.');
      }
      const value = await check();
      if (value) return value;
      await pause(250);
    }
    throw failure('TIMEOUT', `Tempo esgotado ao aguardar ${stage}.`);
  }

  function activeRecipient() {
    return new Promise(resolve => {
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => finish({ phone: null, isGroup: false, chatId: '', isLid: false }), 2500);
      const listener = event => {
        if (event.source !== window || event.origin !== location.origin) return;
        if (event.data?.type !== 'CISC_POA_RECIPIENT_RESPONSE' || event.data?.requestId !== requestId) return;
        finish(event.data);
      };
      const finish = result => {
        clearTimeout(timer);
        window.removeEventListener('message', listener);
        resolve(result);
      };
      window.addEventListener('message', listener);
      window.postMessage({ type: 'CISC_POA_RECIPIENT_REQUEST', requestId }, location.origin);
    });
  }

  function headerContainsPhone(phone) {
    const text = document.querySelector('#main header')?.textContent || '';
    const digits = text.replace(/\D/g, '');
    if (digits.length < 10) return false;
    const normalized = (digits.length === 10 || digits.length === 11) ? `55${digits}` : digits;
    if (phonesMatch(phone, normalized)) return true;
    for (const variant of brazilVariants(phone)) {
      if (normalized.endsWith(variant) || variant.endsWith(normalized)) return true;
    }
    return false;
  }

  async function inspectRecipient(phone) {
    const result = await activeRecipient();
    if (result?.isGroup) return { matched: false, observed: result };
    const matched = phonesMatch(phone, result?.phone) || headerContainsPhone(phone);
    return { matched, observed: result };
  }

  async function verifyRecipient(phone) {
    const { matched } = await inspectRecipient(phone);
    return matched;
  }

  async function openChat(phone) {
    if (await verifyRecipient(phone)) {
      log('chat_already_open', { phone: maskPhone(phone) });
      return;
    }
    if (document.querySelector('[role="application"], [role="menu"]')) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await pause(150);
    }
    const link = document.createElement('a');
    link.href = `https://web.whatsapp.com/send?phone=${encodeURIComponent(phone)}`;
    link.style.display = 'none';
    const host = document.querySelector('#app') || document.body;
    host.appendChild(link);
    link.click();
    link.remove();

    let lastObserved = null;
    try {
      await until(async () => {
        const box = composer();
        const check = await inspectRecipient(phone);
        lastObserved = check.observed;
        return box && check.matched ? box : null;
      }, { timeout: 30000, stage: 'a conversa do destinatário abrir e ser confirmada' });
    } catch (error) {
      log('chat_confirm_timeout', {
        expectedPhone: maskPhone(phone),
        observedPhone: maskPhone(lastObserved?.phone),
        observedIsGroup: Boolean(lastObserved?.isGroup),
        observedIsLid: Boolean(lastObserved?.isLid),
        hasComposer: Boolean(composer()),
        headerHasDigits: (document.querySelector('#main header')?.textContent || '').replace(/\D/g, '').length >= 10
      });
      throw error;
    }
    log('chat_confirmed', {
      phone: maskPhone(phone),
      observedIsLid: Boolean(lastObserved?.isLid)
    });
    await pause(500);
  }

  function fileFromDataUrl(image) {
    const isPDF = image?.kind === 'pdf' || image?.type === 'application/pdf';
    if (!image?.dataUrl || (!isPDF && !['image/png', 'image/jpeg'].includes(image.type))) {
      throw failure('INVALID_IMAGE', 'Selecione uma imagem PNG, JPG ou um PDF válido.');
    }
    const parts = image.dataUrl.split(',');
    if (parts.length < 2) throw failure('INVALID_IMAGE', 'Não foi possível ler o anexo.');
    const binary = atob(parts[1]);
    const maxBytes = isPDF ? 20 * 1024 * 1024 : 6 * 1024 * 1024;
    if (!binary.length || binary.length > maxBytes) {
      throw failure('INVALID_IMAGE', isPDF ? 'O PDF precisa ter no máximo 20 MB.' : 'A imagem precisa ter no máximo 6 MB após a otimização.');
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const type = isPDF ? 'application/pdf' : image.type;
    return new File([bytes], image.name || `aviso-cisc.${isPDF ? 'pdf' : image.type === 'image/png' ? 'png' : 'jpg'}`, { type });
  }

  async function captionMatches(box, text, timeout = 1800) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (comparableText(readText(box)) === comparableText(text)) return true;
      await pause(100);
    }
    return comparableText(readText(box)) === comparableText(text);
  }

  function focusEditable(box) {
    box.click();
    box.focus();
    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(box);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  async function insertText(box, text) {
    focusEditable(box);
    await pause(100);

    const transfer = new DataTransfer();
    transfer.setData('text/plain', text);
    box.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true, cancelable: true, clipboardData: transfer
    }));
    if (await captionMatches(box, text)) {
      log('caption_inserted', { method: 'paste', length: text.length });
      return;
    }

    if (normalize(readText(box))) {
      throw failure('CAPTION_MISMATCH', 'A legenda foi inserida parcialmente. Apague-a manualmente antes de tentar novamente.');
    }

    focusEditable(box);
    document.execCommand('insertText', false, text);
    if (await captionMatches(box, text)) {
      log('caption_inserted', { method: 'execCommand', length: text.length });
      return;
    }
    if (normalize(readText(box))) {
      throw failure('CAPTION_MISMATCH', 'A legenda ficou divergente do texto revisado. Apague-a manualmente antes de tentar novamente.');
    }

    focusEditable(box);
    box.dispatchEvent(new InputEvent('beforeinput', {
      inputType: 'insertText', data: text, bubbles: true, cancelable: true
    }));
    if (await captionMatches(box, text)) {
      log('caption_inserted', { method: 'beforeinput', length: text.length });
      return;
    }
    throw failure('CAPTION_MISMATCH', 'Não foi possível inserir a legenda no campo da prévia. A mensagem não foi enviada.');
  }

  async function prepareText(caption) {
    if (!caption.trim()) throw failure('CAPTION_REQUIRED', 'Escreva a mensagem antes de iniciar um envio sem anexo.');
    if (mediaDialog()) throw failure('MEDIA_ALREADY_OPEN', 'Já existe uma prévia de mídia aberta. Feche-a antes de continuar.');
    const box = composer();
    if (!box) throw failure('COMPOSER_NOT_FOUND', 'O campo de mensagem não foi encontrado.');
    if (normalize(readText(box))) throw failure('EXISTING_DRAFT', 'Existe um rascunho nesta conversa. Revise-o antes de continuar.');
    await insertText(box, caption);
    log('text_preview_prepared', { length: caption.length });
    let button = null;
    try {
      button = await until(() => sendButton(document.querySelector('#main footer') || document), { timeout: 5000, stage: 'o botão de envio da mensagem ficar visível' });
    } catch (_) {
      throw failure('SEND_BUTTON_NOT_FOUND', 'O botão de envio da mensagem não foi encontrado.');
    }
    return { dialog: box, button, captionBox: box };
  }

  async function prepareImage(caption, image) {
    if (mediaDialog()) throw failure('MEDIA_ALREADY_OPEN', 'Já existe uma prévia de mídia aberta. Feche-a antes de continuar.');
    const box = composer();
    if (!box) throw failure('COMPOSER_NOT_FOUND', 'O campo de mensagem não foi encontrado.');
    if (normalize(readText(box))) throw failure('EXISTING_DRAFT', 'Existe um rascunho nesta conversa. Revise-o antes de continuar.');

    const file = fileFromDataUrl(image);
    const kind = image.kind === 'pdf' ? 'pdf' : 'image';
    const previousOutgoingCount = outgoingCount();
    log('attach_started', { previousOutgoingCount, kind });

    let method = 'paste';
    let dialog = await attachViaPaste(file, previousOutgoingCount);
    if (!dialog) {
      method = 'drop';
      dialog = await attachViaDrop(file, previousOutgoingCount);
    }
    if (!dialog) {
      method = 'file_input';
      dialog = await attachViaFileInput(file, previousOutgoingCount, kind);
    }
    if (!dialog) {
      throw failure('IMAGE_INPUT_NOT_FOUND', 'Não foi possível abrir a prévia de imagem do WhatsApp (paste, arrastar e menu Anexar). Nenhuma imagem ou texto foi enviado.');
    }

    if (kind === 'image' && isStickerDialog(dialog)) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      log('sticker_dialog_blocked', { method });
      throw failure('STICKER_DIALOG_BLOCKED', 'O WhatsApp abriu o editor de figurinhas em vez da prévia de foto. A prévia foi fechada e nada foi enviado.');
    }

    await pause(300);
    log('media_preview_opened', {
      method,
      kind,
      hasImage: Boolean(dialog.querySelector('img, canvas')),
      isDocumentPreview: kind === 'pdf' && isPdfPreview(dialog)
    });

    let captionBox = null;
    if (caption.trim()) {
      captionBox = await until(() => captionEditor(dialog), { timeout: 10000, stage: 'o campo de legenda aparecer' });
      if (normalize(readText(captionBox))) throw failure('EXISTING_CAPTION', 'A prévia já contém uma legenda. Revise-a antes de continuar.');
      await insertText(captionBox, caption);
    }
    if (outgoingCount() > previousOutgoingCount) {
      log('media_sent_early_after_preview', { previousOutgoingCount, currentOutgoingCount: outgoingCount() });
      throw failure('MEDIA_SENT_EARLY', 'A imagem apareceu como mensagem antes da confirmação. O texto não será enviado separadamente.');
    }

    let button = null;
    try {
      button = await until(() => sendButton(dialog), { timeout: 5000, stage: 'o botão de envio da imagem ficar visível' });
    } catch (_) {
      throw failure('SEND_BUTTON_NOT_FOUND', 'O botão de envio da imagem não foi encontrado.');
    }
    if (kind === 'image' && !dialog.querySelector('img, canvas')) throw failure('MEDIA_CHANGED', 'A imagem não está mais visível na prévia.');
    if (kind === 'pdf' && !isPdfPreview(dialog) && !dialog.querySelector('img, canvas')) {
      throw failure('MEDIA_CHANGED', 'A prévia do documento PDF não está mais visível.');
    }
    return { dialog, button, captionBox };
  }

  function rowLooksOutgoing(row) {
    if (row.dataset.id?.startsWith('true_') || row.classList.contains('message-out') || row.closest('.message-out')) return true;
    const testid = `${row.dataset?.testid || ''} ${row.getAttribute('data-testid') || ''}`;
    if (/msg-outgoing/i.test(testid)) return true;
    return Boolean(row.querySelector([
      '[data-testid="msg-dblcheck"]',
      '[data-testid="msg-check"]',
      '[data-testid="msg-status"]',
      '[data-icon="msg-dblcheck"]',
      '[data-icon="msg-check"]',
      '[data-icon="msg-time"]'
    ].join(',')));
  }

  function outgoingRows() {
    const rows = new Set();
    document.querySelectorAll('#main [data-id], #main [data-testid="msg-container"], #main [data-testid="msg-outgoing"]').forEach(row => {
      if (rowLooksOutgoing(row)) rows.add(row);
    });
    return Array.from(rows);
  }

  function outgoingCount() {
    return outgoingRows().length;
  }

  function messageTextSignature(value) {
    return comparableText(value).replace(/[*_]/g, '').replace(/\s+/g, ' ').trim();
  }

  function outgoingCaptionVisible(caption) {
    const expected = messageTextSignature(caption);
    if (!expected) return false;
    const candidates = new Set(outgoingRows());
    document.querySelectorAll('#main [data-id], #main [data-testid="msg-container"]').forEach(row => candidates.add(row));
    return Array.from(candidates).some(row => {
      if (!rowLooksOutgoing(row) && expected.length < 20) return false;
      if (row.classList.contains('message-in') || row.closest('.message-in')) return false;
      const actual = messageTextSignature(readText(row));
      return actual && (actual === expected || actual.includes(expected));
    });
  }

  async function dispatch(prepared, phone, caption) {
    if (!prepared.button.isConnected || !prepared.dialog.isConnected) {
      throw failure('MEDIA_CHANGED', 'A prévia da mensagem mudou. Revise-a antes de continuar.');
    }
    if (!visibleControl(prepared.button)) {
      throw failure('SEND_BUTTON_NOT_VISIBLE', 'O botão de envio encontrado não está visível e habilitado. Nenhum clique foi realizado.');
    }
    if (caption.trim() && (!prepared.captionBox?.isConnected || comparableText(readText(prepared.captionBox)) !== comparableText(caption))) {
      throw failure('CAPTION_MISMATCH', 'A legenda foi alterada depois da revisão. Reabra a prévia antes de continuar.');
    }
    if (!(await verifyRecipient(phone))) {
      throw failure('RECIPIENT_MISMATCH', 'A conversa aberta não corresponde mais ao destinatário.');
    }
    const previousCount = outgoingCount();
    const previousRows = outgoingRows().length;
    log('send_button_clicked', { phone: maskPhone(phone), previousCount, previousRows });
    prepared.button.click();
    try {
      return await until(() => {
        if (outgoingCount() > previousCount || outgoingRows().length > previousRows || outgoingCaptionVisible(caption)) {
          const method = outgoingCount() > previousCount || outgoingRows().length > previousRows ? 'outgoing_increase' : 'outgoing_caption_match';
          log('send_confirmed_in_interface', { method, previousCount, currentCount: outgoingCount() });
          return { messageId: '', confirmation: method };
        }
        if (!prepared.dialog.isConnected) {
          log('send_confirmed_in_interface', { method: 'preview_closed' });
          return { messageId: '', confirmation: 'preview_closed' };
        }
        return null;
      }, { timeout: 30000, stage: 'a confirmação da mensagem na conversa' });
    } catch (error) {
      error.beforeDispatch = false;
      throw error;
    }
  }

  async function sendVisualAviso({ phone, caption, image }) {
    log('send_started', { phone: maskPhone(phone), hasCaption: Boolean(caption?.trim()), hasAttachment: Boolean(image?.dataUrl), scriptVersion: chrome.runtime.getManifest().version });
    ensureNoPendingWork();
    log('preflight_before_chat_ok');
    await openChat(phone);
    ensureNoPendingWork();
    log('preflight_after_chat_ok');
    const prepared = image?.dataUrl ? await prepareImage(caption, image) : await prepareText(caption);
    return dispatch(prepared, phone, caption);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'CISC_PING') {
      sendResponse({ ok: true, ready: Boolean(document.querySelector('#app')), busy });
      return false;
    }
    if (message?.type !== 'CISC_SEND') return false;
    if (busy) {
      sendResponse({ ok: false, code: 'BUSY', error: 'Já existe um envio em preparação nesta aba.', beforeDispatch: true });
      return false;
    }
    busy = true;
    attemptLogs = [];
    sendResponseAsync(message.payload);
    async function sendResponseAsync(payload) {
      try {
        const result = await sendVisualAviso(payload);
        sendResponse({ ok: true, ...result, logs: attemptLogs });
      } catch (error) {
        log('send_error', { code: error.code || 'UNKNOWN_ERROR', message: error.message || 'Erro não identificado.', beforeDispatch: error.beforeDispatch !== false });
        sendResponse({
          ok: false,
          code: error.code || 'UNKNOWN_ERROR',
          error: error.message || 'Erro não identificado.',
          beforeDispatch: error.beforeDispatch !== false,
          logs: attemptLogs
        });
      } finally {
        busy = false;
      }
    }
    return true;
  });
})();
