/* Executa no contexto da página apenas para confirmar a conversa aberta. */
(() => {
  if (window.__CISC_POA_PAGE_AGENT__) return;
  window.__CISC_POA_PAGE_AGENT__ = true;

  const Store = { Chat: null, Contact: null, ApiContact: null, WidFactory: null, LidCache: null };
  let lastStoreScan = 0;

  function safeRequire(name) {
    try {
      return typeof window.require === 'function' ? window.require(name) : null;
    } catch (_) {
      return null;
    }
  }

  function scanStore() {
    const collections = safeRequire('WAWebCollections');
    if (!Store.Chat) {
      Store.Chat = collections?.Chat ||
        safeRequire('WAWebChatCollection')?.ChatCollection ||
        window.Store?.Chat ||
        null;
    }
    if (!Store.Contact) {
      Store.Contact = collections?.Contact ||
        safeRequire('WAWebContactCollection')?.ContactCollection ||
        window.Store?.Contact ||
        null;
    }
    if (!Store.ApiContact) {
      Store.ApiContact = safeRequire('WAWebApiContact') || null;
    }
    if (!Store.WidFactory) {
      Store.WidFactory = safeRequire('WAWebWidFactory') || null;
    }
    if (!Store.LidCache) {
      Store.LidCache = safeRequire('WAWebLidPnCache') ||
        safeRequire('WAWebLid1X1MigrationUtils') ||
        null;
    }

    if (Store.Contact || Date.now() - lastStoreScan < 30000) return;
    lastStoreScan = Date.now();
    try {
      const chunk = window.webpackChunkwhatsapp_web_client;
      if (!chunk) return;
      chunk.push([
        [`cisc_poa_recipient_${Date.now()}`], {},
        require => {
          Object.keys(require.m || {}).some(key => {
            try {
              const module = require(key);
              const candidates = [module, module?.default, module?.Contact].filter(Boolean);
              for (const candidate of candidates) {
                if (candidate?.Contact) {
                  Store.Contact = candidate.Contact;
                  return true;
                }
                if (candidate?.get && candidate?._index) {
                  const ids = Object.keys(candidate._index);
                  if (ids.some(id => /@c\.us|@lid/.test(id))) {
                    Store.Contact = candidate;
                    return true;
                  }
                }
              }
            } catch (_) { /* Módulos mudam; a confirmação falhará fechada. */ }
            return false;
          });
        }
      ]);
    } catch (_) { /* Sem acesso interno: a ponte usa somente o que conseguir confirmar. */ }
  }

  function serialized(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    return value._serialized || value.serialized || value.id || '';
  }

  function isLidValue(value) {
    if (!value) return false;
    if (typeof value === 'object' && value.server === 'lid') return true;
    return /@lid$/i.test(String(serialized(value) || value || ''));
  }

  function asPhone(value) {
    if (!value) return null;
    if (typeof value === 'object' && (value.server === 'lid' || value.server === 'g.us')) return null;
    const raw = serialized(value) || (typeof value === 'object' ? value.user : '');
    const text = String(raw || value || '');
    if (/@g\.us|@lid|@newsletter|@broadcast/i.test(text)) return null;
    const digits = text.split('@')[0].split(':')[0].replace(/\D/g, '');
    return /^[1-9]\d{9,14}$/.test(digits) ? digits : null;
  }

  function resolveWidToPhone(value) {
    const direct = asPhone(value);
    if (direct) return direct;
    if (!value || !isLidValue(value)) return null;

    scanStore();
    const candidates = [value];
    if (typeof value === 'string' && Store.WidFactory?.createWid) {
      try {
        const created = Store.WidFactory.createWid(value);
        if (created) candidates.unshift(created);
      } catch (_) { /* Ignora falha na criação de Wid. */ }
    }

    for (const target of candidates) {
      const resolvers = [
        () => Store.ApiContact?.getPhoneNumber?.(target),
        () => Store.ApiContact?.getAlternateUserWid?.(target),
        () => Store.LidCache?.getPhoneNumber?.(target),
        () => Store.LidCache?.getCurrentPhoneNumber?.(target),
        () => Store.LidCache?.getPnForLid?.(target)
      ];
      for (const resolve of resolvers) {
        try {
          const phone = asPhone(resolve());
          if (phone) return phone;
        } catch (_) { /* Tenta o próximo resolvedor. */ }
      }
    }
    return null;
  }

  function findChatFromDom() {
    const header = document.querySelector('#main header');
    const main = document.querySelector('#main');
    if (!header && !main) return null;
    const elements = [];
    if (header) elements.push(header, ...Array.from(header.querySelectorAll('*')).slice(0, 150));
    if (main) elements.push(main, ...Array.from(main.children).slice(0, 20));

    for (const element of elements) {
      const key = Object.keys(element).find(name =>
        name.startsWith('__reactFiber') || name.startsWith('__reactInternalInstance')
      );
      if (!key) continue;
      let fiber = element[key];
      for (let depth = 0; fiber && depth < 80; depth += 1) {
        const props = fiber.memoizedProps || fiber.pendingProps;
        const chat = props?.chat ||
          props?.data?.chat ||
          props?.convo ||
          props?.chatModel ||
          fiber.stateNode?.props?.chat;
        if (chat?.id) return chat;
        fiber = fiber.return;
      }
    }
    return null;
  }

  function findChatFromStore() {
    scanStore();
    try {
      const active = Store.Chat?.getActive?.();
      if (active?.id) return active;
      const models = Store.Chat?.getModelsArray?.();
      if (Array.isArray(models)) {
        return models.find(item => item?.active && item?.id) || null;
      }
    } catch (_) { /* Falha fechada. */ }
    return null;
  }

  function extractPhoneFromChat(chat) {
    if (!chat) return null;
    const values = [
      chat.phoneNumber, chat.pn, chat.wid, chat.id,
      chat.__x_phoneNumber, chat.__x_id,
      chat.contact?.phoneNumber, chat.contact?.pn, chat.contact?.wid, chat.contact?.id,
      chat.contact?.__x_phoneNumber, chat.contact?.__x_id
    ];
    for (const value of values) {
      const phone = asPhone(value);
      if (phone) return phone;
    }
    for (const value of values) {
      const phone = resolveWidToPhone(value);
      if (phone) return phone;
    }
    return null;
  }

  function activeRecipient() {
    const domChat = findChatFromDom();
    const storeChat = findChatFromStore();
    const chat = domChat || storeChat;
    if (!chat) return { phone: null, isGroup: false, chatId: '', isLid: false };

    const chatId = String(serialized(chat.id) || '');
    const isGroup = Boolean(chat.isGroup || chat.id?.server === 'g.us' || chatId.endsWith('@g.us'));
    const isLid = isLidValue(chat.id) || isLidValue(chatId);

    if (isGroup) return { phone: null, isGroup: true, chatId, isLid: false };

    let phone = extractPhoneFromChat(domChat) || extractPhoneFromChat(storeChat);

    if (!phone && chatId) {
      scanStore();
      try {
        const contact = Store.Contact?.get?.(chat.id) ||
          Store.Contact?.get?.(chatId) ||
          Store.Contact?._index?.[chatId];
        if (contact) {
          const contactValues = [
            contact.phoneNumber, contact.pn, contact.wid, contact.id,
            contact.__x_phoneNumber, contact.__x_id
          ];
          for (const value of contactValues) {
            phone = resolveWidToPhone(value);
            if (phone) break;
          }
        }
      } catch (_) { /* Falha fechada. */ }
    }

    return { phone, isGroup: false, chatId, isLid };
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const request = event.data;
    if (!request || request.type !== 'CISC_POA_RECIPIENT_REQUEST') return;
    let result;
    try {
      result = activeRecipient();
    } catch (_) {
      result = { phone: null, isGroup: false, chatId: '', isLid: false };
    }
    window.postMessage({
      type: 'CISC_POA_RECIPIENT_RESPONSE',
      requestId: request.requestId,
      ...result
    }, location.origin);
  });
})();
