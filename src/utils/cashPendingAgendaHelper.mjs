/**
 * Helper puro da Agenda Cross-Dias de Pendências de Caixa:
 * - Clientes em espera (falha no pagamento para cobrar/receber em outro dia)
 * - Notas / Cupons fiscais pendentes de compras em dinheiro na gaveta
 * Isolamento estrito por tenantId, merge resiliente e detecção de quitações bancárias cross-day.
 */

export const CASH_AGENDA_RULE_PATTERN = 'cash_pending_agenda:items';

export function buildCashAgendaStorageKey(tenantId) {
  return `cash_recon_agenda_${String(tenantId || 'default').trim()}`;
}

export function getTodayLocalIsoDate(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDaysToIsoDate(isoDate, days = 0) {
  const clean = String(isoDate || '').trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return getTodayLocalIsoDate();
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + Math.round(Number(days || 0)));
  return d.toISOString().slice(0, 10);
}

function makeUid(prefix = 'ag') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeIso(raw, fallback = '') {
  const s = String(raw || '').trim();
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return fallback;
}

function normalizeTitleKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function pickRicherAgendaRecord(a, b) {
  const score = (x) =>
    (x.customerOrSupplier ? 4 : 0) +
    (x.contactPhone ? 2 : 0) +
    (Array.isArray(x.attachments) && x.attachments.length > 0 ? 2 : 0) +
    (x.sourceItemId ? 1 : 0);
  const tsCmp = String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt));
  // Prefere o mais recentemente atualizado; empate usa o mais completo
  const primary = tsCmp > 0 ? b : tsCmp < 0 ? a : score(b) > score(a) ? b : a;
  const secondary = primary === a ? b : a;
  const mergedAttachments = sanitizeAttachments([
    ...(secondary.attachments || []),
    ...(primary.attachments || [])
  ]);
  const seenHist = new Set();
  const mergedHistory = sanitizeHistory([...(secondary.history || []), ...(primary.history || [])]).filter((h) => {
    const key = `${h.action}|${h.text}`;
    if (seenHist.has(key)) return false;
    seenHist.add(key);
    return true;
  });
  return normalizeCashAgendaItem({
    ...secondary,
    ...primary,
    customerOrSupplier: primary.customerOrSupplier || secondary.customerOrSupplier || '',
    contactPhone: primary.contactPhone || secondary.contactPhone || '',
    operatorName: primary.operatorName || secondary.operatorName || '',
    sourceSessionId: primary.sourceSessionId || secondary.sourceSessionId || null,
    sourceItemId: primary.sourceItemId || secondary.sourceItemId || null,
    attachments: mergedAttachments,
    history: mergedHistory
  });
}

/**
 * Remove duplicidades acidentais de itens em espera referentes à mesma venda (sourceItemId)
 * ou registros idênticos sem sourceItemId distinto.
 */
export function deduplicateCashAgendaItems(items = []) {
  const byId = new Map();
  for (const raw of Array.isArray(items) ? items : []) {
    const item = normalizeCashAgendaItem(raw);
    if (!item) continue;
    const prev = byId.get(item.id);
    if (!prev || String(item.updatedAt).localeCompare(String(prev.updatedAt)) >= 0) {
      byId.set(item.id, item);
    }
  }

  const uniqueBySource = new Map();
  const uniqueByFallbackSig = new Map();
  const result = [];

  // Processa do mais antigo para o mais novo ou comparando diretamente
  for (const item of byId.values()) {
    if (item.status !== 'waiting') {
      result.push(item);
      continue;
    }

    if (item.sourceItemId) {
      const srcKey = `${item.tenantId}|${item.kind}|${item.sourceItemId}`;
      const existingIdx = uniqueBySource.get(srcKey);
      if (existingIdx !== undefined) {
        result[existingIdx] = pickRicherAgendaRecord(result[existingIdx], item);
        continue;
      }
      const sigKey = `${item.tenantId}|${item.kind}|${item.originDate}|${item.amountCents}|${normalizeTitleKey(item.title)}`;
      const existingSigIdx = uniqueByFallbackSig.get(sigKey);
      if (
        existingSigIdx !== undefined &&
        (!result[existingSigIdx].sourceItemId || result[existingSigIdx].sourceItemId === item.sourceItemId)
      ) {
        result[existingSigIdx] = pickRicherAgendaRecord(result[existingSigIdx], item);
        uniqueBySource.set(srcKey, existingSigIdx);
        continue;
      }
      const idx = result.length;
      result.push(item);
      uniqueBySource.set(srcKey, idx);
      if (!uniqueByFallbackSig.has(sigKey)) uniqueByFallbackSig.set(sigKey, idx);
      continue;
    }

    const sigKey = `${item.tenantId}|${item.kind}|${item.originDate}|${item.amountCents}|${normalizeTitleKey(item.title)}`;
    const existingIdx = uniqueByFallbackSig.get(sigKey);
    if (existingIdx !== undefined) {
      result[existingIdx] = pickRicherAgendaRecord(result[existingIdx], item);
      continue;
    }
    const idx = result.length;
    result.push(item);
    uniqueByFallbackSig.set(sigKey, idx);
  }

  return result
    .filter(Boolean)
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
}

/**
 * Localiza se já existe uma pendência ativa ("waiting") para a mesma operação do PDV ou assinatura.
 */
export function findExistingWaitingAgendaItem(items = [], candidate = {}) {
  const list = (Array.isArray(items) ? items : []).map(normalizeCashAgendaItem).filter(Boolean);
  const cleanTenant = String(candidate.tenantId || '').trim();
  const cleanKind = candidate.kind === 'missing_receipt' ? 'missing_receipt' : candidate.kind === 'payment_awaiting' ? 'payment_awaiting' : '';
  const cleanSourceId = candidate.sourceItemId ? String(candidate.sourceItemId).trim() : '';
  const cleanOrigin = normalizeIso(candidate.originDate, '');
  const cleanAmount = Math.round(Number(candidate.amountCents || 0));
  const cleanTitle = normalizeTitleKey(candidate.title);

  if (cleanSourceId) {
    const bySource = list.find(
      (it) =>
        it.status === 'waiting' &&
        (!cleanTenant || it.tenantId === cleanTenant) &&
        (!cleanKind || it.kind === cleanKind) &&
        it.sourceItemId === cleanSourceId
    );
    if (bySource) return bySource;
  }

  if (cleanOrigin && cleanAmount > 0 && cleanTitle) {
    return (
      list.find(
        (it) =>
          it.status === 'waiting' &&
          (!cleanTenant || it.tenantId === cleanTenant) &&
          (!cleanKind || it.kind === cleanKind) &&
          it.originDate === cleanOrigin &&
          it.amountCents === cleanAmount &&
          normalizeTitleKey(it.title) === cleanTitle &&
          (!cleanSourceId || !it.sourceItemId || it.sourceItemId === cleanSourceId)
      ) || null
    );
  }

  return null;
}

/**
 * Cria uma pendência ou atualiza a existente em caso de reenvio / duplo clique para o mesmo item.
 */
export function upsertWaitingCashAgendaItem(items = [], params = {}) {
  const cleanList = deduplicateCashAgendaItems(items);
  const existing = findExistingWaitingAgendaItem(cleanList, params);
  const nowIso = String(params.nowIso || new Date().toISOString());

  if (!existing) {
    const created = createCashAgendaItem({ ...params, nowIso });
    return {
      items: deduplicateCashAgendaItems([created, ...cleanList]),
      item: created,
      created: true
    };
  }

  const nextDue = normalizeIso(params.dueDate, existing.dueDate);
  const nextCustomer = String(params.customerOrSupplier || '').trim() || existing.customerOrSupplier;
  const nextPhone = String(params.contactPhone || '').replace(/\D+/g, '').slice(0, 15) || existing.contactPhone;
  const nextOperator = String(params.operatorName || '').trim() || existing.operatorName;
  const nextTitle = String(params.title || '').trim() || existing.title;
  const nextDesc = String(params.description || '').trim() || existing.description;
  const updated = addCashAgendaNote(
    {
      ...existing,
      dueDate: nextDue,
      title: nextTitle,
      description: nextDesc,
      customerOrSupplier: nextCustomer,
      contactPhone: nextPhone,
      operatorName: nextOperator,
      sourceSessionId: params.sourceSessionId ?? existing.sourceSessionId ?? null,
      sourceItemId: params.sourceItemId ?? existing.sourceItemId ?? null,
      sourceCategory: params.sourceCategory ?? existing.sourceCategory
    },
    {
      action: 'note',
      text: `Dados/prazo atualizados (${nextDue.split('-').reverse().join('/')}${nextCustomer ? ` • ${nextCustomer}` : ''})`,
      attachments: params.attachments || [],
      nowIso
    }
  );

  return {
    items: deduplicateCashAgendaItems(cleanList.map((it) => (it.id === existing.id ? updated : it))),
    item: updated,
    created: false
  };
}

function sanitizeAttachments(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((a) => a && typeof a.dataUrl === 'string' && a.dataUrl.trim().length > 0)
    .slice(0, 6)
    .map((a, idx) => ({
      id: String(a.id || `att_${idx}_${Date.now()}`),
      fileName: String(a.fileName || 'anexo').trim().slice(0, 120),
      mimeType: String(a.mimeType || 'image/jpeg').trim().slice(0, 80),
      dataUrl: String(a.dataUrl),
      uploadedAt: String(a.uploadedAt || new Date().toISOString())
    }));
}

function sanitizeHistory(rawHist) {
  if (!Array.isArray(rawHist)) return [];
  return rawHist
    .filter((h) => h && typeof h.text === 'string' && h.text.trim().length > 0)
    .slice(-40)
    .map((h, idx) => ({
      id: String(h.id || `hist_${idx}`),
      at: String(h.at || new Date().toISOString()),
      action: ['created', 'contacted', 'rescheduled', 'resolved', 'reopened', 'note'].includes(h.action)
        ? h.action
        : 'note',
      text: String(h.text).trim(),
      ...(h.author ? { author: String(h.author).trim() } : {})
    }));
}

export function normalizeCashAgendaItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const tenantId = String(raw.tenantId || '').trim();
  if (!id || !tenantId) return null;

  const amountCents = Math.max(0, Math.round(Number(raw.amountCents || 0)));
  const originDate = normalizeIso(raw.originDate, getTodayLocalIsoDate());
  const dueDate = normalizeIso(raw.dueDate, addDaysToIsoDate(originDate, 1));
  const kind = raw.kind === 'missing_receipt' ? 'missing_receipt' : 'payment_awaiting';
  const status = ['waiting', 'resolved', 'cancelled'].includes(raw.status) ? raw.status : 'waiting';
  const createdAt = String(raw.createdAt || new Date().toISOString());
  const updatedAt = String(raw.updatedAt || createdAt);

  return {
    id,
    tenantId,
    kind,
    status,
    amountCents,
    originDate,
    dueDate,
    title: String(raw.title || (kind === 'missing_receipt' ? 'Nota / Cupom Pendente' : 'Cliente em Espera')).trim(),
    description: String(raw.description || '').trim(),
    customerOrSupplier: String(raw.customerOrSupplier || '').trim(),
    contactPhone: String(raw.contactPhone || '').replace(/\D+/g, '').slice(0, 15),
    operatorName: String(raw.operatorName || '').trim(),
    sourceSessionId: raw.sourceSessionId ? String(raw.sourceSessionId) : null,
    sourceItemId: raw.sourceItemId ? String(raw.sourceItemId) : null,
    sourceCategory: raw.sourceCategory ? String(raw.sourceCategory) : undefined,
    attachments: sanitizeAttachments(raw.attachments),
    history: sanitizeHistory(raw.history),
    resolvedAt: raw.resolvedAt ? String(raw.resolvedAt) : null,
    resolvedDate: raw.resolvedDate ? normalizeIso(raw.resolvedDate, '') || null : null,
    resolvedMethod: raw.resolvedMethod || undefined,
    resolvedSessionId: raw.resolvedSessionId ? String(raw.resolvedSessionId) : null,
    resolvedBankItemId: raw.resolvedBankItemId ? String(raw.resolvedBankItemId) : null,
    resolvedBankItemIds: Array.isArray(raw.resolvedBankItemIds)
      ? Array.from(new Set(raw.resolvedBankItemIds.map((x) => String(x || '').trim()).filter(Boolean)))
      : raw.resolvedBankItemId
        ? String(raw.resolvedBankItemId)
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : undefined,
    resolvedReceiptNumber: raw.resolvedReceiptNumber ? String(raw.resolvedReceiptNumber).trim() : '',
    resolvedNotes: raw.resolvedNotes ? String(raw.resolvedNotes).trim() : '',
    createdAt,
    updatedAt
  };
}

export function createCashAgendaItem(params = {}) {
  const nowIso = String(params.nowIso || new Date().toISOString());
  const originDate = normalizeIso(params.originDate, getTodayLocalIsoDate());
  const dueDate = normalizeIso(params.dueDate, addDaysToIsoDate(originDate, 1));
  const kind = params.kind === 'missing_receipt' ? 'missing_receipt' : 'payment_awaiting';
  const amountCents = Math.max(0, Math.round(Number(params.amountCents || 0)));

  const initialText =
    params.description && String(params.description).trim()
      ? String(params.description).trim()
      : kind === 'missing_receipt'
        ? 'Falta na gaveta registrada para entrega futura de nota/cupom fiscal.'
        : 'Pagamento não concluído no caixa — deixado em espera para cobrança.';

  const item = normalizeCashAgendaItem({
    id: params.id || makeUid('ag'),
    tenantId: String(params.tenantId || '').trim(),
    kind,
    status: 'waiting',
    amountCents,
    originDate,
    dueDate,
    title:
      params.title ||
      (kind === 'missing_receipt' ? 'Cupom / Nota Fiscal Pendente' : 'Cliente em Espera'),
    description: initialText,
    customerOrSupplier: params.customerOrSupplier || '',
    contactPhone: params.contactPhone || '',
    operatorName: params.operatorName || '',
    sourceSessionId: params.sourceSessionId || null,
    sourceItemId: params.sourceItemId || null,
    sourceCategory: params.sourceCategory || undefined,
    attachments: params.attachments || [],
    history: [
      {
        id: makeUid('h'),
        at: nowIso,
        action: 'created',
        text: initialText,
        ...(params.operatorName ? { author: String(params.operatorName).trim() } : {})
      }
    ],
    resolvedAt: null,
    resolvedDate: null,
    createdAt: nowIso,
    updatedAt: nowIso
  });

  if (!item) {
    throw new Error('Dados inválidos ao criar item na Agenda de Pendências.');
  }
  return item;
}

export function addCashAgendaNote(item, { action = 'note', text = '', author = '', attachments = [], nowIso } = {}) {
  const ts = String(nowIso || new Date().toISOString());
  const cleanText = String(text || '').trim();
  const nextAttachments = sanitizeAttachments([...(item.attachments || []), ...(attachments || [])]);
  const nextHistory = cleanText
    ? [
        ...(item.history || []),
        {
          id: makeUid('h'),
          at: ts,
          action,
          text: cleanText,
          ...(author ? { author: String(author).trim() } : {})
        }
      ]
    : [...(item.history || [])];

  return normalizeCashAgendaItem({
    ...item,
    attachments: nextAttachments,
    history: nextHistory,
    updatedAt: ts
  });
}

export function rescheduleCashAgendaItem(item, { newDueDate, reason = '', author = '', nowIso } = {}) {
  const ts = String(nowIso || new Date().toISOString());
  const targetDue = normalizeIso(newDueDate, addDaysToIsoDate(getTodayLocalIsoDate(), 1));
  const noteText = reason
    ? `Reagendado para ${targetDue.split('-').reverse().join('/')} (${String(reason).trim()})`
    : `Reagendado para ${targetDue.split('-').reverse().join('/')}`;

  return addCashAgendaNote(
    {
      ...item,
      dueDate: targetDue
    },
    { action: 'rescheduled', text: noteText, author, nowIso: ts }
  );
}

export function settleCashAgendaItem(
  item,
  {
    resolvedDate,
    resolvedMethod = 'pix',
    resolvedSessionId = null,
    resolvedBankItemId = null,
    resolvedBankItemIds = null,
    resolvedReceiptNumber = '',
    resolvedNotes = '',
    attachments = [],
    author = '',
    nowIso
  } = {}
) {
  const ts = String(nowIso || new Date().toISOString());
  const effDate = normalizeIso(resolvedDate, getTodayLocalIsoDate());
  const cleanIds = Array.isArray(resolvedBankItemIds) && resolvedBankItemIds.length > 0
    ? Array.from(new Set(resolvedBankItemIds.map((x) => String(x || '').trim()).filter(Boolean)))
    : resolvedBankItemId
      ? String(resolvedBankItemId)
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
      : [];
  const summaryParts = [
    item.kind === 'missing_receipt' ? 'Nota/Cupom fiscal registrado' : 'Pagamento confirmado e quitado',
    `em ${effDate.split('-').reverse().join('/')}`,
    resolvedMethod ? `(${String(resolvedMethod).toUpperCase()})` : '',
    resolvedReceiptNumber ? `• Doc: ${String(resolvedReceiptNumber).trim()}` : '',
    resolvedNotes ? `• ${String(resolvedNotes).trim()}` : ''
  ].filter(Boolean);

  return normalizeCashAgendaItem({
    ...item,
    status: 'resolved',
    resolvedAt: ts,
    resolvedDate: effDate,
    resolvedMethod,
    resolvedSessionId,
    resolvedBankItemId: cleanIds[0] || resolvedBankItemId || null,
    resolvedBankItemIds: cleanIds.length > 0 ? cleanIds : undefined,
    resolvedReceiptNumber,
    resolvedNotes,
    attachments: sanitizeAttachments([...(item.attachments || []), ...(attachments || [])]),
    history: [
      ...(item.history || []),
      {
        id: makeUid('h'),
        at: ts,
        action: 'resolved',
        text: summaryParts.join(' '),
        ...(author ? { author: String(author).trim() } : {})
      }
    ],
    updatedAt: ts
  });
}

export function reopenCashAgendaItem(item, { newDueDate, reason = '', author = '', nowIso } = {}) {
  const ts = String(nowIso || new Date().toISOString());
  const targetDue = normalizeIso(newDueDate, addDaysToIsoDate(getTodayLocalIsoDate(), 1));
  const noteText = reason
    ? `Reaberto p/ ${targetDue.split('-').reverse().join('/')} (${String(reason).trim()})`
    : `Pendência reaberta para ${targetDue.split('-').reverse().join('/')}`;

  return normalizeCashAgendaItem({
    ...item,
    status: 'waiting',
    dueDate: targetDue,
    resolvedAt: null,
    resolvedDate: null,
    resolvedMethod: undefined,
    resolvedSessionId: null,
    resolvedBankItemId: null,
    resolvedBankItemIds: undefined,
    history: [
      ...(item.history || []),
      {
        id: makeUid('h'),
        at: ts,
        action: 'reopened',
        text: noteText,
        ...(author ? { author: String(author).trim() } : {})
      }
    ],
    updatedAt: ts
  });
}

export function evaluateAgendaNotifications(items = [], todayIso = getTodayLocalIsoDate()) {
  const cleanToday = normalizeIso(todayIso, getTodayLocalIsoDate());
  const normalized = (Array.isArray(items) ? items : []).map(normalizeCashAgendaItem).filter(Boolean);
  const waitingItems = normalized
    .filter((it) => it.status === 'waiting')
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || b.amountCents - a.amountCents);
  const resolvedItems = normalized
    .filter((it) => it.status === 'resolved')
    .sort((a, b) => String(b.resolvedAt || b.updatedAt).localeCompare(String(a.resolvedAt || a.updatedAt)));

  const overdueItems = waitingItems.filter((it) => it.dueDate < cleanToday);
  const dueTodayItems = waitingItems.filter((it) => it.dueDate === cleanToday);
  const upcomingItems = waitingItems.filter((it) => it.dueDate > cleanToday);

  const paymentAwaitingCount = waitingItems.filter((it) => it.kind === 'payment_awaiting').length;
  const missingReceiptCount = waitingItems.filter((it) => it.kind === 'missing_receipt').length;

  const totalWaitingCents = waitingItems.reduce((s, it) => s + Number(it.amountCents || 0), 0);
  const totalOverdueOrTodayCents = [...overdueItems, ...dueTodayItems].reduce(
    (s, it) => s + Number(it.amountCents || 0),
    0
  );

  const urgency =
    overdueItems.length + dueTodayItems.length > 0
      ? 'urgent'
      : waitingItems.length > 0
        ? 'active'
        : 'clear';

  return {
    todayIso: cleanToday,
    openCount: waitingItems.length,
    overdueCount: overdueItems.length,
    dueTodayCount: dueTodayItems.length,
    upcomingCount: upcomingItems.length,
    resolvedCount: resolvedItems.length,
    paymentAwaitingCount,
    missingReceiptCount,
    totalWaitingCents,
    totalOverdueOrTodayCents,
    urgency,
    waitingItems,
    overdueItems,
    dueTodayItems,
    upcomingItems,
    resolvedItems
  };
}

const AGENDA_MATCH_STOPWORDS = new Set([
  'mesa',
  'delivery',
  'balcao',
  'totem',
  'debito',
  'credito',
  'voucher',
  'pix',
  'dinheiro',
  'pendente',
  'cliente',
  'falha',
  'pagamento',
  'pago',
  'venda',
  'valor',
  'compra',
  'nota',
  'cupom',
  'fiscal',
  'para',
  'pelo',
  'pela',
  'com',
  'sem',
  'em',
  'dia',
  'espera',
  'agenda'
]);

function normalizeSearchStr(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function extractAgendaMatchTokens(agendaItem) {
  const combined = `${agendaItem?.customerOrSupplier || ''} ${agendaItem?.title || ''}`;
  const tokens = normalizeSearchStr(combined)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !AGENDA_MATCH_STOPWORDS.has(w));
  return Array.from(new Set(tokens));
}

function evaluateAgendaVsBankCompatibility(agendaItem, realItem) {
  const aAmt = Math.round(Number(agendaItem?.amountCents || 0));
  const rAmt = Math.round(Number(realItem?.amountCents || 0));
  const diffCents = rAmt - aAmt;
  const absDiff = Math.abs(diffCents);
  const maxAmt = Math.max(aAmt, rAmt, 1);
  const similarityPct = Math.round((1 - absDiff / maxAmt) * 100);

  const tokens = extractAgendaMatchTokens(agendaItem);
  const realText = normalizeSearchStr(
    `${realItem?.description || ''} ${realItem?.terminalName || ''} ${realItem?.referenceCode || ''}`
  );
  const matchedTokens = tokens.filter((t) => realText.includes(t));
  const nameMatched = matchedTokens.length > 0;

  const isExact = absDiff === 0;
  const isSuggestedMatch = isExact || absDiff <= 500 || similarityPct >= 88 || nameMatched;

  return {
    diffCents,
    absDiff,
    similarityPct,
    nameMatched,
    matchedTokens,
    isExact,
    isSuggestedMatch
  };
}

/**
 * Em um fechamento futuro (ex.: sexta 27/11), compara entradas bancárias sem par (extraInBank)
 * contra pendências abertas de recebimento de dias anteriores (ex.: R$ 72,00 de 23/11).
 */
export function findCrossDayAgendaMatchesForExtras(extraInBank = [], agendaItems = [], currentReferenceDate = '') {
  const extras = Array.isArray(extraInBank) ? extraInBank : [];
  const items = (Array.isArray(agendaItems) ? agendaItems : [])
    .map(normalizeCashAgendaItem)
    .filter((it) => it && it.status === 'waiting' && it.kind === 'payment_awaiting');

  const cleanRef = normalizeIso(currentReferenceDate, '');
  const candidates = [];

  for (const realItem of extras) {
    const rAmt = Math.round(Number(realItem?.amountCents || 0));
    if (rAmt <= 0) continue;

    let bestMatch = null;
    for (const agendaItem of items) {
      if (cleanRef && agendaItem.originDate === cleanRef) continue;
      const metrics = evaluateAgendaVsBankCompatibility(agendaItem, realItem);
      if (!metrics.isSuggestedMatch) continue;

      const bestScore = (metrics.nameMatched ? 200 : 0) + metrics.similarityPct;
      if (
        !bestMatch ||
        bestScore > bestMatch._score ||
        (bestScore === bestMatch._score && metrics.absDiff < bestMatch.absDiff)
      ) {
        bestMatch = {
          realItem,
          agendaItem,
          similarityPct: metrics.similarityPct,
          diffCents: metrics.diffCents,
          absDiff: metrics.absDiff,
          nameMatched: metrics.nameMatched,
          _score: bestScore
        };
      }
    }

    if (bestMatch) {
      const { _score, ...clean } = bestMatch;
      candidates.push(clean);
    }
  }

  candidates.sort(
    (a, b) =>
      Number(Boolean(b.nameMatched)) - Number(Boolean(a.nameMatched)) ||
      b.similarityPct - a.similarityPct ||
      a.absDiff - b.absDiff
  );
  return candidates;
}

function formatBrlPlain(cents) {
  return `R$ ${(Math.abs(Math.round(Number(cents || 0))) / 100).toFixed(2).replace('.', ',')}`;
}

function getAgendaTimeProxSec(sysItem, realItem) {
  if (!sysItem?.dateStr || !realItem?.dateStr || sysItem.dateStr !== realItem.dateStr) return Infinity;
  const sysSec = Number(sysItem.secondsOfDay || 0);
  const realSec = Number(realItem.secondsOfDay || 0);
  if (sysSec <= 0 || realSec <= 0) return Infinity;
  let dt = Math.abs(sysSec - realSec);
  // Compensa relatórios Rede sem AM/PM onde tarde (ex.: 13:37) vem como 01:37
  if (dt > 1800 && realItem.source === 'rede' && realSec < 12 * 3600 && sysSec >= 12 * 3600) {
    dt = Math.min(dt, Math.abs(sysSec - (realSec + 12 * 3600)));
  }
  return dt;
}

/**
 * Extrai pares já conciliados no caixa onde o recebimento real possui sobra embutida >= R$ 1,00
 * (ex.: Rede R$ 108,00 vinculada à MESA 009 R$ 36,00 = sobra de R$ 72,00 para quitar pendência Cross-Dias).
 */
export function extractMatchedSurplusReceipts(matchedPairs = []) {
  const results = [];
  for (const pair of Array.isArray(matchedPairs) ? matchedPairs : []) {
    const sysItems = Array.isArray(pair?.systemItems) ? pair.systemItems : [];
    const realItems = Array.isArray(pair?.realItems) ? pair.realItems : [];
    if (realItems.length !== 1 || sysItems.length === 0) continue;

    const realItem = realItems[0];
    if (!realItem?.id || Number(realItem.amountCents || 0) <= 0) continue;

    const sysSum = sysItems.reduce((s, it) => s + Math.round(Number(it?.amountCents || 0)), 0);
    const realSum = Math.round(Number(realItem.amountCents || 0));
    const surplusCents = realSum - sysSum;
    if (surplusCents < 100 || sysSum <= 0) continue;

    const companionDescription = sysItems
      .map((s) => String(s?.description || s?.referenceCode || 'Venda PDV').trim())
      .filter(Boolean)
      .join(' + ');

    results.push({
      id: realItem.id,
      surplusCents,
      sysSum,
      realSum,
      companionSystemItems: sysItems,
      companionDescription,
      fullRealItem: realItem,
      item: {
        ...realItem,
        amountCents: surplusCents,
        originalAmountCents: realItem.originalAmountCents ?? realSum,
        description: `${realItem.description || realItem.source?.toUpperCase() || 'RECEBIMENTO'} (sobra +${formatBrlPlain(surplusCents)} de ${formatBrlPlain(realSum)} após ${companionDescription || 'venda PDV'})`
      }
    });
  }
  return results;
}

/**
 * Constrói a resolução manual apropriada no motor ao baixar uma pendência Cross-Dias:
 * - Usa `partial_agenda_deduction` quando o recebimento escolhido também cobre venda de hoje (preserva o restante no caixa).
 * - Usa `ignore_item` quando 100% do(s) recebimento(s) pertence à quitação da Agenda.
 */
export function buildAgendaSettlementManualResolution({
  agendaItem,
  settledItem,
  selectedRealItems = [],
  deductMode = 'auto',
  deductAmountCents
} = {}) {
  const effectiveAgenda = settledItem || agendaItem || {};
  const list = Array.isArray(selectedRealItems) ? selectedRealItems.filter(Boolean) : [];
  const realIds = list.map((it) => it.fullRealItem?.id || it.id).filter(Boolean);
  const titleNote = `Quitação Agenda Cross-Dias: ${effectiveAgenda.title || 'Pendência'}`;

  if (realIds.length === 1) {
    const first = list[0];
    const targetAmt = Math.round(Number(deductAmountCents ?? effectiveAgenda.amountCents ?? 0));
    const fullAmt = Math.round(
      Number(first?.fullRealItem?.amountCents ?? first?.originalAmountCents ?? first?.amountCents ?? 0)
    );
    const shouldPartial =
      targetAmt > 0 &&
      fullAmt > targetAmt + 50 &&
      (deductMode === 'partial' || (deductMode === 'auto' && Boolean(first?.isMatchedSurplus)));

    if (shouldPartial) {
      return {
        action: 'partial_agenda_deduction',
        systemIds: [],
        realIds,
        deductAmountCents: targetAmt,
        ...(effectiveAgenda.id ? { agendaItemId: effectiveAgenda.id } : {}),
        note: `${titleNote} (abatimento parcial de ${formatBrlPlain(targetAmt)} em ${formatBrlPlain(fullAmt)})`
      };
    }
  }

  return {
    action: 'ignore_item',
    systemIds: [],
    realIds,
    ...(effectiveAgenda.id ? { agendaItemId: effectiveAgenda.id } : {}),
    note: titleNote
  };
}

function buildPartialSuggestionObject({ agendaItem, fullReal, companionItems, surplusCents, compatMetrics, targetAmt, originBr }) {
  const sugId = `sug_agenda_partial_${agendaItem.id}_${fullReal.id}`;
  const fullAmt = Math.round(Number(fullReal.amountCents || 0));
  const deductAmountCents =
    Math.abs(surplusCents - targetAmt) <= 50
      ? Math.min(surplusCents, fullAmt - 1)
      : Math.min(targetAmt, fullAmt - 1);
  const companionNames = (companionItems || [])
    .map((s) => `${String(s.description || s.referenceCode || 'Venda PDV').trim()} (${formatBrlPlain(s.amountCents)})`)
    .join(' + ');
  const customerNote = agendaItem.customerOrSupplier ? ` (${agendaItem.customerOrSupplier})` : '';

  return {
    id: sugId,
    agendaItem,
    realItems: [fullReal],
    companionSystemItems: companionItems || [],
    deductAmountCents,
    amountCents: surplusCents,
    fullReceiptAmountCents: fullAmt,
    diffCents: compatMetrics.diffCents,
    absDiff: compatMetrics.absDiff,
    similarityPct: compatMetrics.similarityPct,
    nameMatched: compatMetrics.nameMatched,
    matchType: 'partial_cross_day',
    reasonText: `Recebimento de ${formatBrlPlain(fullAmt)} (${String(fullReal.source || '').toUpperCase()} ${fullReal.timeStr || ''}) cobre ${companionNames} e sobra ${formatBrlPlain(surplusCents)} — compatível para abater apenas ${formatBrlPlain(deductAmountCents)} da pendência "${agendaItem.title}"${customerNote} de ${originBr} sem apagar a venda de hoje.`
  };
}

/**
 * Gera sugestões ricas de quitação cross-dias para a aba Sugestões, Roteiro 100% e Banner:
 * - Detecta recebimentos 1:1 (exato, aproximado <= R$ 5,00 / >= 88%, ou mesmo nome de cliente no OFX)
 * - Detecta sobras embutidas em recebimentos maiores (tanto já vinculados manualmente quanto extra+falta no mesmo horário)
 * - Detecta também recebimentos divididos em 2 pagamentos (ex.: 2 PIX que somam R$ 72,00)
 */
export function findCrossDayAgendaSuggestions({
  extraInBank = [],
  matchedPairs = [],
  missingInBank = [],
  agendaItems = [],
  currentReferenceDate = '',
  rejectedIds = []
} = {}) {
  const extras = (Array.isArray(extraInBank) ? extraInBank : []).filter((r) => Number(r?.amountCents || 0) > 0);
  const missingList = (Array.isArray(missingInBank) ? missingInBank : []).filter(
    (s) => s && Number(s.amountCents || 0) > 0 && (s.category === 'pix' || s.category === 'cartao')
  );
  const matchedSurpluses = extractMatchedSurplusReceipts(matchedPairs);
  const waitingItems = (Array.isArray(agendaItems) ? agendaItems : [])
    .map(normalizeCashAgendaItem)
    .filter((it) => it && it.status === 'waiting' && it.kind === 'payment_awaiting');

  const cleanRef = normalizeIso(currentReferenceDate, '');
  const rejectedSet = new Set(Array.isArray(rejectedIds) ? rejectedIds : []);
  const suggestions = [];

  for (const agendaItem of waitingItems) {
    if (cleanRef && agendaItem.originDate === cleanRef) continue;
    const targetAmt = Math.round(Number(agendaItem.amountCents || 0));
    if (targetAmt <= 0) continue;
    const originBr = agendaItem.originDate.split('-').reverse().join('/');

    // 1. Candidatos 1:1 em sobras livres (extraInBank)
    const singleCandidates = [];
    for (const r of extras) {
      const m = evaluateAgendaVsBankCompatibility(agendaItem, r);
      if (!m.isSuggestedMatch) continue;
      singleCandidates.push({ realItem: r, ...m });
    }
    singleCandidates.sort(
      (a, b) =>
        Number(Boolean(b.nameMatched && b.isExact)) - Number(Boolean(a.nameMatched && a.isExact)) ||
        Number(Boolean(b.isExact)) - Number(Boolean(a.isExact)) ||
        Number(Boolean(b.nameMatched)) - Number(Boolean(a.nameMatched)) ||
        b.similarityPct - a.similarityPct ||
        a.absDiff - b.absDiff
    );

    const emittedIdsForAgenda = new Set();
    for (const c of singleCandidates.slice(0, 2)) {
      const sugId = `sug_agenda_${agendaItem.id}_${c.realItem.id}`;
      if (rejectedSet.has(sugId)) continue;
      emittedIdsForAgenda.add(c.realItem.id);
      const customerNote = agendaItem.customerOrSupplier ? ` (${agendaItem.customerOrSupplier})` : '';
      const diffNote =
        c.absDiff === 0
          ? 'valor exato'
          : `dif. ${c.diffCents > 0 ? '+' : '-'}R$ ${(c.absDiff / 100).toFixed(2).replace('.', ',')}`;
      const matchReason = c.nameMatched
        ? `Nome compatível + ${diffNote}`
        : c.isExact
          ? 'Valor exato em Recebimentos s/ venda'
          : `${c.similarityPct}% semelhante (${diffNote})`;

      suggestions.push({
        id: sugId,
        agendaItem,
        realItems: [c.realItem],
        amountCents: c.realItem.amountCents,
        diffCents: c.diffCents,
        absDiff: c.absDiff,
        similarityPct: c.similarityPct,
        nameMatched: c.nameMatched,
        matchType: 'single_cross_day',
        reasonText: `Pendência da Agenda "${agendaItem.title}"${customerNote} de ${originBr} combina com entrada de hoje (${matchReason}).`
      });
    }

    // 2. Sobras embutidas dentro de recebimentos mistos (já vinculados em matchedPairs ou par extra+falta no mesmo horário)
    let hasPartialExact = false;
    for (const src of matchedSurpluses) {
      if (emittedIdsForAgenda.has(src.id)) continue;
      const compat = evaluateAgendaVsBankCompatibility(agendaItem, src.item);
      if (!compat.isSuggestedMatch) continue;
      const partialSug = buildPartialSuggestionObject({
        agendaItem,
        fullReal: src.fullRealItem,
        companionItems: src.companionSystemItems,
        surplusCents: src.surplusCents,
        compatMetrics: compat,
        targetAmt,
        originBr
      });
      if (rejectedSet.has(partialSug.id)) continue;
      emittedIdsForAgenda.add(src.id);
      if (compat.absDiff <= 50) hasPartialExact = true;
      suggestions.push(partialSug);
    }

    const hasPerfectSingle = singleCandidates.some((c) => c.isExact || c.nameMatched);
    if (!hasPerfectSingle && !hasPartialExact && missingList.length > 0) {
      let bestEmbedded = null;
      for (const extra of extras) {
        if (emittedIdsForAgenda.has(extra.id)) continue;
        if (Number(extra.amountCents || 0) <= targetAmt + 500) continue;
        for (const miss of missingList) {
          if (miss.category !== extra.category) continue;
          if (miss.amountCents >= extra.amountCents) continue;
          const surplus = extra.amountCents - miss.amountCents;
          const synthetic = { ...extra, amountCents: surplus };
          const compat = evaluateAgendaVsBankCompatibility(agendaItem, synthetic);
          if (!compat.isExact && compat.absDiff > 500 && compat.similarityPct < 92) continue;
          const dt = getAgendaTimeProxSec(miss, extra);
          if (dt > 25 * 60) continue;
          const score = compat.absDiff * 10000 + dt;
          if (!bestEmbedded || score < bestEmbedded.score) {
            bestEmbedded = { extra, miss, surplus, compat, score };
          }
        }
      }
      if (bestEmbedded) {
        const partialSug = buildPartialSuggestionObject({
          agendaItem,
          fullReal: bestEmbedded.extra,
          companionItems: [bestEmbedded.miss],
          surplusCents: bestEmbedded.surplus,
          compatMetrics: bestEmbedded.compat,
          targetAmt,
          originBr
        });
        if (!rejectedSet.has(partialSug.id)) {
          emittedIdsForAgenda.add(bestEmbedded.extra.id);
          hasPartialExact = bestEmbedded.compat.absDiff <= 50;
          suggestions.push(partialSug);
        }
      }
    }

    // 3. Candidato dividido em 2 pagamentos (soma exata +-50c) quando não há 1:1 nem parcial exato
    if (!hasPerfectSingle && !hasPartialExact && extras.length >= 2) {
      let bestPair = null;
      for (let i = 0; i < extras.length && i < 80; i++) {
        const a = extras[i];
        if (emittedIdsForAgenda.has(a.id) || a.amountCents >= targetAmt) continue;
        for (let j = i + 1; j < extras.length && j < 80; j++) {
          const b = extras[j];
          if (emittedIdsForAgenda.has(b.id)) continue;
          const sum = Number(a.amountCents || 0) + Number(b.amountCents || 0);
          const absDiff = Math.abs(sum - targetAmt);
          if (absDiff <= 50) {
            if (!bestPair || absDiff < bestPair.absDiff) {
              bestPair = { pair: [a, b], sum, diffCents: sum - targetAmt, absDiff };
            }
          }
        }
      }
      if (bestPair) {
        const sugId = `sug_agenda_${agendaItem.id}_${bestPair.pair.map((p) => p.id).join('_')}`;
        if (!rejectedSet.has(sugId)) {
          suggestions.push({
            id: sugId,
            agendaItem,
            realItems: bestPair.pair,
            amountCents: bestPair.sum,
            diffCents: bestPair.diffCents,
            absDiff: bestPair.absDiff,
            similarityPct: 100,
            nameMatched: false,
            matchType: 'split_cross_day',
            reasonText: `Soma de 2 recebimentos sem venda de hoje (${(bestPair.pair[0].amountCents / 100).toFixed(2).replace('.', ',')} + ${(bestPair.pair[1].amountCents / 100).toFixed(2).replace('.', ',')}) quita a pendência "${agendaItem.title}" de ${originBr}.`
          });
        }
      }
    }
  }

  suggestions.sort(
    (a, b) =>
      Number(Boolean(b.nameMatched)) - Number(Boolean(a.nameMatched)) ||
      b.similarityPct - a.similarityPct ||
      a.absDiff - b.absDiff
  );
  return suggestions;
}

/**
 * Ranqueia TODOS os recebimentos sobrando (extraInBank) e sobras embutidas em pares conciliados
 * na tela de Baixar da Agenda — funciona mesmo quando NÃO há sugestão automática.
 */
export function rankExtrasForAgendaSettlement(
  agendaItem,
  extraInBank = [],
  searchQuery = '',
  matchedSurplusSources = []
) {
  const extras = Array.isArray(extraInBank) ? extraInBank : [];
  const surplusList = Array.isArray(matchedSurplusSources) ? matchedSurplusSources : [];
  const seenIds = new Set();
  const combinedRows = [];

  for (const r of extras) {
    if (!r || Number(r.amountCents || 0) <= 0) continue;
    if (r.id) seenIds.add(r.id);
    combinedRows.push({
      item: r,
      fullRealItem: r,
      isMatchedSurplus: false,
      surplusCents: null,
      companionDescription: '',
      companionSystemItems: []
    });
  }

  for (const s of surplusList) {
    const baseItem = s?.item;
    if (!baseItem || Number(baseItem.amountCents || 0) <= 0) continue;
    const rawId = s.id || s.fullRealItem?.id || baseItem.id;
    if (rawId && seenIds.has(rawId)) continue;
    if (rawId) seenIds.add(rawId);
    combinedRows.push({
      item: baseItem,
      fullRealItem: s.fullRealItem || baseItem,
      isMatchedSurplus: true,
      surplusCents: s.surplusCents ?? baseItem.amountCents,
      companionDescription: s.companionDescription || '',
      companionSystemItems: s.companionSystemItems || []
    });
  }

  const normQ = normalizeSearchStr(searchQuery);
  const digitQ = String(searchQuery || '').replace(/[^\d]/g, '');

  const enriched = combinedRows
    .map((entry) => {
      const r = entry.item;
      const metrics = agendaItem
        ? evaluateAgendaVsBankCompatibility(agendaItem, r)
        : {
            diffCents: 0,
            absDiff: Math.round(Number(r.amountCents || 0)),
            similarityPct: 0,
            nameMatched: false,
            matchedTokens: [],
            isExact: false,
            isSuggestedMatch: false
          };
      return {
        ...entry,
        ...metrics
      };
    })
    .filter((entry) => {
      if (!normQ) return true;
      const r = entry.item;
      const fullAmt = Number(entry.fullRealItem?.amountCents || r.amountCents || 0);
      const brVal = (Number(r.amountCents || 0) / 100).toFixed(2).replace('.', ',');
      const dotVal = (Number(r.amountCents || 0) / 100).toFixed(2);
      const brFullVal = (fullAmt / 100).toFixed(2).replace('.', ',');
      const dotFullVal = (fullAmt / 100).toFixed(2);
      const text = normalizeSearchStr(
        `${r.description || ''} ${entry.companionDescription || ''} ${r.source || ''} ${r.category || ''} ${r.referenceCode || ''} ${r.terminalName || ''} ${r.timeStr || ''} ${r.dateStr || ''} ${brVal} ${dotVal} ${brFullVal} ${dotFullVal}`
      );
      if (text.includes(normQ)) return true;
      if (digitQ && digitQ.length >= 2) {
        const amtDigits = String(Math.round(Number(r.amountCents || 0)));
        const fullDigits = String(Math.round(fullAmt));
        if (
          brVal.replace(/\D/g, '').includes(digitQ) ||
          brFullVal.replace(/\D/g, '').includes(digitQ) ||
          amtDigits.includes(digitQ) ||
          fullDigits.includes(digitQ)
        ) {
          return true;
        }
      }
      return false;
    });

  enriched.sort(
    (a, b) =>
      Number(Boolean(b.nameMatched)) - Number(Boolean(a.nameMatched)) ||
      Number(Boolean(b.isSuggestedMatch)) - Number(Boolean(a.isSuggestedMatch)) ||
      a.absDiff - b.absDiff ||
      String(a.item.timeStr || '').localeCompare(String(b.item.timeStr || ''))
  );

  return enriched;
}

/**
 * Converte a baixa de uma Nota/Cupom Fiscal pendente em lançamento de justificativa de saída na gaveta.
 */
export function buildSettlementAdjustmentFromReceipt(agendaItem) {
  const docPart = agendaItem?.resolvedReceiptNumber ? `NF/Cupom ${agendaItem.resolvedReceiptNumber} • ` : 'Nota/Cupom • ';
  const originBr = normalizeIso(agendaItem?.originDate, '')
    ? agendaItem.originDate.split('-').reverse().join('/')
    : '';
  const detailText = agendaItem?.resolvedNotes || agendaItem?.description || agendaItem?.title || 'Compra em dinheiro';
  return {
    id: `adj_ag_${agendaItem?.id || Date.now()}`,
    direction: 'outflow',
    description: `${docPart}${detailText}${originBr ? ` (Pendência de ${originBr})` : ''}`.slice(0, 140),
    amountCents: Math.max(0, Math.round(Number(agendaItem?.amountCents || 0))),
    operator: agendaItem?.customerOrSupplier || agendaItem?.operatorName || '',
    createdAt: agendaItem?.resolvedAt || new Date().toISOString()
  };
}

export function mergeCashAgendaLists(localList = [], remoteList = []) {
  return deduplicateCashAgendaItems([
    ...(Array.isArray(remoteList) ? remoteList : []),
    ...(Array.isArray(localList) ? localList : [])
  ]);
}

export function parseCashAgendaFromRules(rules = [], tenantId = '') {
  const cleanTenant = String(tenantId || '').trim();
  const list = Array.isArray(rules) ? rules : [];
  const matching = list
    .filter(
      (r) =>
        r &&
        (!cleanTenant || !r.tenant_id || r.tenant_id === cleanTenant) &&
        r.rule_type === 'engine_setting' &&
        r.is_active !== false &&
        String(r.pattern || '').trim() === CASH_AGENDA_RULE_PATTERN &&
        String(r.target_value || '').trim().length > 0
    )
    .sort((a, b) =>
      String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''))
    );

  if (matching.length === 0) return [];
  try {
    const parsed = JSON.parse(String(matching[0].target_value));
    if (!Array.isArray(parsed)) return [];
    return deduplicateCashAgendaItems(parsed);
  } catch {
    return [];
  }
}

export function loadCashAgendaFromStorage(storage, tenantId) {
  if (!storage || !tenantId) return [];
  try {
    const raw = storage.getItem(buildCashAgendaStorageKey(tenantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return deduplicateCashAgendaItems(parsed);
  } catch {
    return [];
  }
}

export function saveCashAgendaToStorage(storage, tenantId, items = []) {
  if (!storage || !tenantId) return;
  try {
    const normalized = deduplicateCashAgendaItems(items);
    storage.setItem(buildCashAgendaStorageKey(tenantId), JSON.stringify(normalized));
  } catch {
    // ignora falha de cota do storage local
  }
}
