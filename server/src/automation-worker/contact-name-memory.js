/**
 * Motor de Memória e Auto-Cadastro de Nomes de Clientes (Contact Name Memory)
 *
 * Responsável por:
 * 1. Identificar contatos sem nome real salvo (nome nulo, vazio, placeholder, JID ou apenas dígitos do telefone).
 * 2. Extrair automaticamente o nome real do cliente a partir de mensagens de automação / PDV
 *    (ex: DataDivas / Gastrofood "*Segue seu pedido* -> *Nome*: Vinicius Greco"),
 *    ignorando estritamente blocos de Entregador/Motoboy/Vendedor/Empresa e notificações genéricas.
 * 3. Persistir o nome extraído em `contacts.name` (sem nunca sobrescrever `custom_name` nem nomes reais existentes),
 *    atualizando o CRM em tempo real via Supabase Realtime e alimentando os prompts da IA Luna.
 */

import {
  isPlaceholderContactName,
  isPhoneOnlyContactName,
  getBrPhoneVariations
} from '../event-processor/helpers.js';

const PENDING_NAME_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_HYDRATION_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 3000;

const pendingExtractedNamesCache = new Map();
const hydratedNameNegativeCache = new Map();

const PORTUGUESE_NAME_PARTICLES = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);

const NON_PERSON_NORMALIZED_NAMES = new Set([
  'nao identificado',
  'consumidor nao identificado',
  'cliente nao identificado',
  'nao informado',
  'sem nome',
  'sem cadastro',
  'anonimo',
  'desconhecido',
  'consumidor',
  'consumidor final',
  'cliente final',
  'cliente balcao',
  'balcao',
  'retirada',
  'retirada no balcao',
  'mesa',
  'entrega',
  'delivery',
  'ifood',
  'rappi',
  '99food',
  'aiqfome',
  'uber eats',
  'datadivas',
  'gastrofood',
  'xpoint',
  'x-point',
  'x point',
  'pix',
  'dinheiro',
  'cartao',
  'credito',
  'debito',
  'mercadopago',
  'mercado pago',
  'a definir',
  'nenhum',
  'n/a',
  'na',
  'ok',
  'sim',
  'nao',
  'teste',
  'test',
  'auto',
  'sistema',
  'admin',
  'administrador',
  'suporte',
  'atendimento'
]);

const GREETING_STOP_WORDS = new Set([
  'seja',
  'tudo',
  'bem',
  'bom',
  'boa',
  'dia',
  'tarde',
  'noite',
  'pessoal',
  'galera',
  'amigo',
  'amiga',
  'amigos',
  'parceiro',
  'parceira',
  'familia',
  'pedido',
  'pedidos',
  'seu',
  'sua',
  'seus',
  'suas',
  'nosso',
  'nossa',
  'aqui',
  'hoje',
  'amanha',
  'estamos',
  'estaremos',
  'obrigado',
  'obrigada',
  'parabens',
  'informamos',
  'avisamos',
  'aguardando',
  'pronto',
  'entregue',
  'cancelado',
  'preparando',
  'caminho',
  'acabou',
  'vindo',
  'chegou',
  'ola',
  'oi',
  'atencao',
  'confira',
  'atendimento',
  'precisamos',
  'gostaria',
  'voce',
  'voces',
  'senhor',
  'senhora',
  'sr',
  'sra',
  'caro',
  'cara',
  'prezado',
  'prezada',
  'cliente',
  'clientes',
  'vem',
  'bemvindo',
  'bemvinda',
  'solucoes',
  'empresa',
  'loja'
]);

function normalizeTextForComparison(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\*/g, '')
    .replace(/_/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function stripEmojisAndFormatting(value = '') {
  return String(value || '')
    .replace(/[*_`~]/g, '')
    .replace(/[\u200B-\u200D\uFE00-\uFE0F\uFEFF]/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '');
}

function setBoundedCacheEntry(cacheMap, key, value) {
  if (cacheMap.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cacheMap.keys().next().value;
    if (oldestKey !== undefined) cacheMap.delete(oldestKey);
  }
  cacheMap.set(key, value);
}

function formatCustomerNameCase(name = '') {
  const clean = String(name || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  const isAllLower = clean === clean.toLowerCase();
  const isAllUpper = clean === clean.toUpperCase();
  if (!isAllLower && !isAllUpper) {
    return clean;
  }

  return clean
    .split(' ')
    .map((word, index) => {
      if (!word) return '';
      const lower = word.toLowerCase();
      if (index > 0 && PORTUGUESE_NAME_PARTICLES.has(lower)) {
        return lower;
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .filter(Boolean)
    .join(' ');
}

/**
 * Determina se o contato ainda precisa que seu nome seja auto-cadastrado
 * (não possui custom_name válido e `name` está vazio, numérico, JID ou placeholder).
 */
export function isContactNameMissingOrNumeric(contact = null, phoneFallback = '', blockedNames = []) {
  if (!contact) return true;

  if (typeof contact.custom_name === 'string') {
    const trimmedCustom = contact.custom_name.trim();
    if (trimmedCustom && !isPlaceholderContactName(trimmedCustom, blockedNames)) {
      return false;
    }
  }

  const rawName = typeof contact.name === 'string' ? contact.name.trim() : '';
  if (!rawName) return true;

  if (
    rawName.includes('@s.whatsapp.net') ||
    rawName.includes('@lid') ||
    rawName.includes('@g.us') ||
    (contact.whatsapp_jid && rawName === String(contact.whatsapp_jid).trim())
  ) {
    return true;
  }

  if (isPlaceholderContactName(rawName, blockedNames)) {
    return true;
  }

  const phoneRef = String(contact.phone || phoneFallback || '').trim();
  if (phoneRef && rawName === phoneRef) {
    return true;
  }

  if (isPhoneOnlyContactName(rawName, phoneRef)) {
    return true;
  }

  return false;
}

/**
 * Higieniza e valida um candidato de nome extraído de mensagem antes de aceitá-lo como nome de pessoa.
 */
export function sanitizeExtractedCustomerName(rawCandidate, { blockedNames = [], phone = '', fromGreeting = false } = {}) {
  if (!rawCandidate || typeof rawCandidate !== 'string') return null;

  let candidate = stripEmojisAndFormatting(rawCandidate)
    .replace(/\r?\n.*$/s, '')
    .replace(/\s+(?:[-–—|]|\()\s*(?:\+?\d{2}\s*)?\(?\d{2}\)?\s*9?\d{4}[-.\s]?\d{4}\)?\s*$/i, '')
    .replace(/^[•\-–—:,.;!?"'()\s]+/, '')
    .replace(/[,.;:!?'"\-–—\s]+$/, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!candidate || candidate.length < 2 || candidate.length > 80) return null;

  // Nunca aceitar URLs, e-mails ou blocos com muitos números / códigos de pedido
  const lower = candidate.toLowerCase();
  if (lower.includes('@') || lower.includes('http://') || lower.includes('https://') || lower.includes('.com') || lower.includes('.br')) {
    return null;
  }
  if (/\d{4,}/.test(candidate)) return null;

  const letterCount = (candidate.match(/\p{L}/gu) || []).length;
  const digitCount = (candidate.match(/\d/g) || []).length;
  if (letterCount < 2 || digitCount > Math.max(1, Math.floor(candidate.length * 0.25))) {
    return null;
  }

  if (isPlaceholderContactName(candidate, blockedNames)) return null;
  if (isPhoneOnlyContactName(candidate, phone)) return null;

  const normalized = normalizeTextForComparison(candidate);
  if (
    !normalized ||
    NON_PERSON_NORMALIZED_NAMES.has(normalized) ||
    normalized.includes('sem numero') ||
    normalized.startsWith('consumidor ')
  ) {
    return null;
  }

  const words = normalized.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > 6) return null;

  if (fromGreeting) {
    if (words.length > 4) return null;
    if (!/^[A-ZÀ-ÖØ-Þ]/.test(candidate)) return null;
    if (words.some((w) => GREETING_STOP_WORDS.has(w))) return null;
  } else {
    // Rejeita valores rotulados que claramente são frases ou status (ex: "Aguardando retirada")
    const firstWord = words[0];
    if (words.length >= 3 && ['seu', 'sua', 'aguardando', 'retirada', 'entrega', 'pagamento'].includes(firstWord)) {
      return null;
    }
    if (words.every((w) => GREETING_STOP_WORDS.has(w))) {
      return null;
    }
  }

  return formatCustomerNameCase(candidate);
}

function classifySectionHeader(normLine = '') {
  if (!normLine) return null;

  // Se a própria linha é claramente um campo rotulado de cliente ("nome: ..."), não é cabeçalho de seção
  if (/^(?:nome(?:\s+completo|\s+do\s+(?:cliente|comprador|destinatario|solicitante))?|cliente)\s*[:=]/.test(normLine)) {
    return null;
  }

  if (
    /\b(?:entregador|motoboy|motorista|portador|vendedor|atendente|consultor|operador|representante|estabelecimento|remetente|dados\s+da\s+(?:empresa|loja)|informacoes\s+da\s+(?:empresa|loja))\b/.test(normLine)
  ) {
    return 'ignored';
  }

  if (
    /\b(?:informacoes\s+do\s+cliente|dados\s+do\s+cliente|segue\s+seu\s+pedido|resumo\s+do\s+pedido|dados\s+cadastrais|informacoes\s+da\s+entrega|destinatario|comprador)\b/.test(normLine)
  ) {
    return 'customer';
  }

  return null;
}

/**
 * Extrai o nome do cliente a partir do texto de uma mensagem automática / PDV (DataDivas, Gastrofood, etc.).
 * Ignora seções de entregador/motoboy/vendedor/empresa e saudações genéricas sem nome real.
 */
export function extractCustomerNameFromAutomationText(text = '', { blockedNames = [], phone = '' } = {}) {
  if (!text || typeof text !== 'string') return null;

  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let ignoredSection = false;

  // 1ª Passagem: Campos rotulados de cliente (ex: "*Nome*: Vinicius Greco", "Nome do Cliente: ...", "Cliente: ...")
  for (const rawLine of lines) {
    const normLine = normalizeTextForComparison(stripEmojisAndFormatting(rawLine));
    const sectionState = classifySectionHeader(normLine);
    if (sectionState === 'ignored') {
      ignoredSection = true;
      continue;
    }
    if (sectionState === 'customer') {
      ignoredSection = false;
    }

    if (ignoredSection) continue;

    // Suporta tanto linha única quanto segmentos separados por pipe ("Pedido N° 35568 | *Nome*: Sabrina Vitória")
    const segments = rawLine.split(/\s*\|\s*/);
    for (const seg of segments) {
      const cleanedSeg = stripEmojisAndFormatting(seg)
        .replace(/^[\s•\-–—📌👤🧑⭐✅📝📋🔹🔸▪️➤➔>]+/, '')
        .trim();
      if (!cleanedSeg) continue;

      const labelMatch = cleanedSeg.match(
        /^(?:nome(?:\s+completo|\s+social|\s+do\s+(?:cliente|comprador|destinat[aá]rio|solicitante|recebedor))?|cliente|comprador|destinat[aá]rio|consumidor|solicitante)\s*(?:[:=]|\s+-\s+)\s*(.+)$/i
      );
      if (labelMatch) {
        const extracted = sanitizeExtractedCustomerName(labelMatch[1], {
          blockedNames,
          phone,
          fromGreeting: false
        });
        if (extracted) {
          return extracted;
        }
      }
    }
  }

  // 2ª Passagem: Templates de saudação nominal confiáveis ("Olá, Vinicius Greco! Seu pedido saiu para entrega")
  const greetingText = stripEmojisAndFormatting(text.replace(/\r\n?/g, '\n')).trim();
  const firstLines = greetingText.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3);
  for (const line of firstLines) {
    const greetingMatch = line.match(
      /^(?:[Oo]l[aá]|[Oo]i|[Aa]ten[cç][aã]o|[Pp]arab[eé]ns|[Cc]aro(?:\(a\))?|[Pp]rezado(?:\(a\))?)(?:,\s*|\s+)([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ.'-]+(?:\s+(?:d[aeo]s?|e|[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ.'-]+)){0,3})(?:\s*[!.,?\n]|$)/
    );
    if (greetingMatch) {
      const extracted = sanitizeExtractedCustomerName(greetingMatch[1], {
        blockedNames,
        phone,
        fromGreeting: true
      });
      if (extracted) {
        return extracted;
      }
    }
  }

  return null;
}

/**
 * Varre uma lista de mensagens (priorizando mais recentes e automações/outbound PDV) para descobrir o nome do cliente.
 */
export function extractCustomerNameFromMessages(messages = [], { blockedNames = [], phone = '' } = {}) {
  if (!Array.isArray(messages) || messages.length === 0) return null;

  const sorted = [...messages].sort((a, b) => {
    const ta = a?.timestamp ? new Date(a.timestamp).getTime() : 0;
    const tb = b?.timestamp ? new Date(b.timestamp).getTime() : 0;
    return tb - ta;
  });

  // Prioriza mensagens de automação / outbound (PDV, DataDivas, etc.) antes de qualquer fallback
  const ordered = [
    ...sorted.filter((m) => m?.sender_type === 'automation' || m?.direction === 'outbound' || m?.direction === 'outgoing'),
    ...sorted.filter((m) => m?.sender_type !== 'automation' && m?.direction !== 'outbound' && m?.direction !== 'outgoing')
  ];

  for (const m of ordered) {
    const text = m?.text_content || m?.text || '';
    if (!text || typeof text !== 'string') continue;
    const discovered = extractCustomerNameFromAutomationText(text, { blockedNames, phone });
    if (discovered) {
      return discovered;
    }
  }

  return null;
}

export function cachePendingExtractedContactName(tenantId, phone, name) {
  if (!tenantId || !phone || !name) return;
  const expiresAt = Date.now() + PENDING_NAME_TTL_MS;
  for (const variant of getBrPhoneVariations(phone)) {
    setBoundedCacheEntry(pendingExtractedNamesCache, `${tenantId}_${variant}`, { name, expiresAt });
  }
}

export function peekPendingExtractedContactName(tenantId, phone) {
  if (!tenantId || !phone) return null;
  const now = Date.now();
  for (const variant of getBrPhoneVariations(phone)) {
    const key = `${tenantId}_${variant}`;
    const entry = pendingExtractedNamesCache.get(key);
    if (!entry) continue;
    if (now > entry.expiresAt) {
      pendingExtractedNamesCache.delete(key);
      continue;
    }
    return entry.name;
  }
  return null;
}

export function consumePendingExtractedContactName(tenantId, phone) {
  if (!tenantId || !phone) return null;
  const found = peekPendingExtractedContactName(tenantId, phone);
  if (found) {
    for (const variant of getBrPhoneVariations(phone)) {
      pendingExtractedNamesCache.delete(`${tenantId}_${variant}`);
    }
  }
  return found;
}

async function findContactByPhoneOrId({ supabase, tenantId, contactId, phone, jid }) {
  if (contactId) {
    const { data } = await supabase
      .from('contacts')
      .select('id, tenant_id, instance_id, phone, name, custom_name, whatsapp_jid')
      .eq('id', contactId)
      .maybeSingle();
    if (data) return data;
  }

  if (!tenantId) return null;

  const cleanPhone = String(phone || (jid ? String(jid).split('@')[0] : '')).replace(/\D/g, '');
  if (cleanPhone) {
    const phoneVars = getBrPhoneVariations(cleanPhone);
    const { data: byPhones } = await supabase
      .from('contacts')
      .select('id, tenant_id, instance_id, phone, name, custom_name, whatsapp_jid')
      .eq('tenant_id', tenantId)
      .in('phone', phoneVars.length > 0 ? phoneVars : [cleanPhone])
      .limit(1);
    if (byPhones && byPhones.length > 0) {
      return byPhones[0];
    }
  }

  if (jid) {
    const { data: byJid } = await supabase
      .from('contacts')
      .select('id, tenant_id, instance_id, phone, name, custom_name, whatsapp_jid')
      .eq('tenant_id', tenantId)
      .eq('whatsapp_jid', jid)
      .limit(1);
    if (byJid && byJid.length > 0) {
      return byJid[0];
    }
  }

  return null;
}

/**
 * Caso o contato não tenha nome salvo (ou esteja salvo apenas com o número de telefone),
 * extrai o nome da mensagem fornecida e cadastra automaticamente em `contacts.name`.
 */
export async function syncContactNameIfMissing({
  supabase,
  tenantId,
  contactId = null,
  contactInfo = null,
  phone = '',
  jid = '',
  candidateName = '',
  text = '',
  blockedNames = []
} = {}) {
  const cleanPhone = String(phone || contactInfo?.phone || (jid ? String(jid).split('@')[0] : '')).replace(/\D/g, '');
  const resolvedTenantId = tenantId || contactInfo?.tenant_id || null;

  const nameToSave = candidateName
    ? sanitizeExtractedCustomerName(candidateName, { blockedNames, phone: cleanPhone })
    : extractCustomerNameFromAutomationText(text, { blockedNames, phone: cleanPhone });

  if (!nameToSave) {
    return { updated: false, cached: false, name: null, contact: contactInfo || null, reason: 'no_name_extracted' };
  }

  if (!supabase || !resolvedTenantId) {
    return { updated: false, cached: false, name: nameToSave, contact: contactInfo || null, reason: 'missing_db_context' };
  }

  try {
    const targetContact =
      contactInfo ||
      (await findContactByPhoneOrId({
        supabase,
        tenantId: resolvedTenantId,
        contactId,
        phone: cleanPhone,
        jid
      }));

    if (!targetContact) {
      if (cleanPhone) {
        cachePendingExtractedContactName(resolvedTenantId, cleanPhone, nameToSave);
        return { updated: false, cached: true, name: nameToSave, contact: null, reason: 'cached_for_creation' };
      }
      return { updated: false, cached: false, name: nameToSave, contact: null, reason: 'contact_not_found' };
    }

    if (!isContactNameMissingOrNumeric(targetContact, cleanPhone, blockedNames)) {
      return { updated: false, cached: false, name: targetContact.name, contact: targetContact, reason: 'already_named' };
    }

    const { error: updateErr } = await supabase
      .from('contacts')
      .update({ name: nameToSave })
      .eq('id', targetContact.id);

    if (updateErr) {
      console.warn(`[ContactNameMemory] Falha ao atualizar nome do contato ${targetContact.id}:`, updateErr.message || updateErr);
      return { updated: false, cached: false, name: nameToSave, contact: targetContact, reason: 'update_error' };
    }

    hydratedNameNegativeCache.delete(`${resolvedTenantId}_${targetContact.id}`);
    console.log(`[ContactNameMemory] ✅ Nome auto-cadastrado na ficha do contato ${targetContact.id} (${targetContact.phone || cleanPhone}): "${nameToSave}"`);

    return {
      updated: true,
      cached: false,
      name: nameToSave,
      contact: { ...targetContact, name: nameToSave },
      reason: 'updated'
    };
  } catch (err) {
    console.warn('[ContactNameMemory] Aviso em syncContactNameIfMissing:', err?.message || err);
    return { updated: false, cached: false, name: nameToSave, contact: contactInfo || null, reason: 'exception' };
  }
}

/**
 * Inspeciona o histórico de conversas do contato sem nome no banco; se alguma automação/PDV já enviou o nome dele,
 * preenche automaticamente `contacts.name` e devolve o `contactInfo` atualizado.
 */
export async function resolveAndHydrateContactName({
  supabase,
  tenantId,
  contactInfo,
  blockedNames = [],
  force = false
} = {}) {
  if (!contactInfo || !supabase) return contactInfo;

  const resolvedTenantId = tenantId || contactInfo.tenant_id;
  if (!resolvedTenantId || !contactInfo.id) return contactInfo;

  if (!isContactNameMissingOrNumeric(contactInfo, contactInfo.phone, blockedNames)) {
    return contactInfo;
  }

  // Verifica se existe nome pendente recém-capturado pelo API Gateway / Outbox
  const cachedPending = consumePendingExtractedContactName(resolvedTenantId, contactInfo.phone);
  if (cachedPending) {
    const directSync = await syncContactNameIfMissing({
      supabase,
      tenantId: resolvedTenantId,
      contactInfo,
      phone: contactInfo.phone,
      candidateName: cachedPending,
      blockedNames
    });
    if (directSync.updated) {
      return directSync.contact;
    }
  }

  const cacheKey = `${resolvedTenantId}_${contactInfo.id}`;
  if (!force) {
    const cachedAt = hydratedNameNegativeCache.get(cacheKey);
    if (cachedAt && Date.now() - cachedAt < NEGATIVE_HYDRATION_TTL_MS) {
      return contactInfo;
    }
  }

  try {
    const { data: convs } = await supabase
      .from('conversations')
      .select('id')
      .eq('tenant_id', resolvedTenantId)
      .in('contact_id', [contactInfo.id])
      .order('updated_at', { ascending: false })
      .limit(5);

    const convIds = (convs || []).map((c) => c.id).filter(Boolean);
    if (convIds.length === 0) {
      setBoundedCacheEntry(hydratedNameNegativeCache, cacheKey, Date.now());
      return contactInfo;
    }

    const { data: recentMsgs } = await supabase
      .from('messages')
      .select('text_content, sender_type, direction, timestamp')
      .in('conversation_id', convIds)
      .order('timestamp', { ascending: false })
      .limit(80);

    const discoveredName = extractCustomerNameFromMessages(recentMsgs || [], {
      blockedNames,
      phone: contactInfo.phone
    });

    if (!discoveredName) {
      setBoundedCacheEntry(hydratedNameNegativeCache, cacheKey, Date.now());
      return contactInfo;
    }

    const { error: updateErr } = await supabase
      .from('contacts')
      .update({ name: discoveredName })
      .eq('id', contactInfo.id);

    if (updateErr) {
      console.warn(`[ContactNameMemory] Falha ao hidratar nome do contato ${contactInfo.id}:`, updateErr.message || updateErr);
      return contactInfo;
    }

    hydratedNameNegativeCache.delete(cacheKey);
    console.log(`[ContactNameMemory] ✅ Nome auto-cadastrado do histórico para contato ${contactInfo.id} (${contactInfo.phone}): "${discoveredName}"`);

    return {
      ...contactInfo,
      name: discoveredName
    };
  } catch (err) {
    console.warn('[ContactNameMemory] Aviso ao auto-hidratar nome do contato:', err?.message || err);
    return contactInfo;
  }
}

/**
 * Varre contatos sem nome (ou salvos apenas como número) no banco e hidrata seus nomes a partir de mensagens de automação/PDV.
 */
export async function backfillUnnamedContactsFromAutomationMessages({
  supabase,
  tenantId = null,
  limit = 1000
} = {}) {
  if (!supabase) return { scanned: 0, unnamedCount: 0, updatedCount: 0, updatedContacts: [] };

  let query = supabase
    .from('contacts')
    .select('id, tenant_id, instance_id, phone, name, custom_name, whatsapp_jid')
    .limit(limit);

  if (tenantId) {
    query = query.eq('tenant_id', tenantId);
  }

  const { data: allContacts, error } = await query;
  if (error || !allContacts) {
    throw error || new Error('Falha ao consultar contatos para backfill');
  }

  const { data: instances } = await supabase
    .from('whatsapp_instances')
    .select('tenant_id, display_name');

  const blockedByTenant = new Map();
  for (const inst of instances || []) {
    if (!inst.tenant_id || !inst.display_name) continue;
    if (!blockedByTenant.has(inst.tenant_id)) blockedByTenant.set(inst.tenant_id, []);
    blockedByTenant.get(inst.tenant_id).push(inst.display_name);
  }

  const unnamedContacts = allContacts.filter((c) => {
    const blocked = blockedByTenant.get(c.tenant_id) || [];
    return isContactNameMissingOrNumeric(c, c.phone, blocked) && !String(c.whatsapp_jid || '').endsWith('@g.us');
  });

  const updatedContacts = [];
  for (const contact of unnamedContacts) {
    const blocked = blockedByTenant.get(contact.tenant_id) || [];
    const hydrated = await resolveAndHydrateContactName({
      supabase,
      tenantId: contact.tenant_id,
      contactInfo: contact,
      blockedNames: blocked,
      force: true
    });
    if (hydrated && hydrated.name && hydrated.name !== contact.name) {
      updatedContacts.push({
        id: contact.id,
        tenant_id: contact.tenant_id,
        phone: contact.phone,
        oldName: contact.name,
        newName: hydrated.name
      });
    }
  }

  return {
    scanned: allContacts.length,
    unnamedCount: unnamedContacts.length,
    updatedCount: updatedContacts.length,
    updatedContacts
  };
}
