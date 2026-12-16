export function recoverInterrupted(state) {
  if (!state?.campaign) return state;
  if (state.campaign.status === 'running') state.campaign.status = 'paused';
  const current = state.contacts?.find(contact => contact.status === 'sending');
  if (current) {
    current.status = 'unknown';
    current.detail = 'O painel foi fechado ou recarregado durante o envio. Confira a conversa antes de retomar.';
    current.updatedAt = new Date().toISOString();
    state.campaign.status = 'paused';
    state.campaign.message = 'Há um resultado incerto. A retomada não tentará reenviar esse contato automaticamente.';
  }
  return state;
}

export function campaignCounts(contacts) {
  return contacts.reduce((counts, contact) => {
    counts[contact.status] = (counts[contact.status] || 0) + 1;
    return counts;
  }, { pending: 0, sending: 0, sent: 0, failed: 0, unknown: 0, skipped: 0 });
}

export function nextPending(contacts) {
  return contacts.find(contact => contact.status === 'pending') || null;
}

export function campaignFinished(contacts) {
  return !contacts.some(contact => ['pending', 'sending'].includes(contact.status));
}

export function shouldPauseForBatch(processedAttempts, batchSize) {
  const size = Math.max(1, Number(batchSize) || 40);
  return Number(processedAttempts) > 0 && Number(processedAttempts) % size === 0;
}

export function shouldPauseAfterError(code, beforeDispatch) {
  if (!beforeDispatch) return true;
  return [
    'OFFLINE', 'TIMEOUT', 'RECIPIENT_MISMATCH', 'EXISTING_DRAFT', 'EXISTING_CAPTION',
    'MEDIA_CHANGED', 'MEDIA_ALREADY_OPEN', 'CAPTION_MISMATCH', 'SEND_BUTTON_NOT_FOUND',
    'INVALID_IMAGE', 'UNKNOWN_ERROR', 'PENDING_DRAFT', 'IMAGE_INPUT_NOT_FOUND',
    'MEDIA_SENT_EARLY', 'CAPTION_CONTEXT_ERROR', 'SEND_BUTTON_NOT_VISIBLE',
    'STICKER_DIALOG_BLOCKED', 'CAPTION_REQUIRED', 'COMPOSER_NOT_FOUND'
  ].includes(code);
}
