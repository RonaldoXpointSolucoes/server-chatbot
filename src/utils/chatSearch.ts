export type SearchScopeType = 'all' | 'contact' | 'company' | 'messages';

export interface SearchMatchMeta {
  normalizedTerm: string;
  rawTerm: string;
  source: 'contact' | 'company' | 'message' | 'note' | 'label';
  matchedText?: string;
  matchedTimestamp?: string | null;
  matchedMessageId?: string | null;
  matchedConversationId?: string | null;
  matchedCompanyName?: string | null;
  matchedSenderType?: string | null;
}

export interface LocalSearchCriteria {
  rawTerm: string;
  normTerm: string;
  digitsTerm: string;
  scope: SearchScopeType;
}

export interface ResolvedMatchedMessageBanner extends SearchMatchMeta {
  primaryDismissKey: string;
  dismissKeys: string[];
}

const SYSTEM_AUDIT_LOG_PATTERNS: RegExp[] = [
  /^(?:▶️|⏸️)\s*IA\s+Luna\b/i,
  /\bIA\s+Luna\s+(?:Retomada|Pausada)\b/i,
  /^✅\s*(?:Resolvido|Conversa\s+resolvida|Ticket\s+encerrado|Atendimento\s+encerrado)\b/i,
  /\bResolvido\s+(?:por|em\s+lote\s+por)\b/i,
  /^🎫\s*(?:Atribu[íi]do\s+para|Ticket\s+transferido)\b/i,
  /\bTicket\s+transferido\s+para\b/i,
  /^🔄\s*Esta\s+conversa\s+foi\s+reagendada\b/i,
  /^🔓\s*Conversa\s+reaberta\b/i
];

/**
 * Identifica logs internos de auditoria/sistema (`sender_type === 'system'`,
 * retomada/pausa da IA Luna, resolução ou atribuição de ticket por operador)
 * que NÃO devem disparar resultados de busca de mensagens nem o banner
 * flutuante "MENSAGEM ENCONTRADA EM ...".
 */
export const isSystemAuditMessage = (msg: any): boolean => {
  if (!msg || typeof msg !== 'object') return false;

  const senderRaw = String(msg.sender_type || msg.sender || '').trim().toLowerCase();
  if (senderRaw === 'system') return true;

  const idRaw = String(msg.id || '').trim().toLowerCase();
  if (idRaw.startsWith('system-')) return true;

  if (msg.raw_payload?.ai_resumed === true || msg.payload?.ai_resumed === true) {
    return true;
  }

  // Se houver remetente explícito de cliente, humano ou bot, nunca bloqueia fala legítima
  // a menos que não haja remetente conhecido (ex: last_message_preview / snippet residual)
  const isKnownConversationalSender =
    senderRaw === 'client' ||
    senderRaw === 'human' ||
    senderRaw === 'agent' ||
    senderRaw === 'bot' ||
    senderRaw === 'user';

  if (isKnownConversationalSender) {
    return false;
  }

  const rawText = String(msg.text_content ?? msg.text ?? msg.matchedText ?? '').trim();
  if (!rawText) return false;

  return SYSTEM_AUDIT_LOG_PATTERNS.some((rx) => rx.test(rawText));
};

/**
 * Normaliza texto para busca tolerante a acentos, caixa e espaços extras.
 */
export const normalizeSearchText = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
};

/**
 * Extrai apenas dígitos numéricos para comparar telefones e CPF/CNPJ sem máscara.
 */
export const extractSearchDigits = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\D/g, '');
};

/**
 * Higieniza termo livre para uso seguro dentro de filtros `.or(...)` do PostgREST,
 * evitando que vírgulas, parênteses ou asteriscos quebrem a sintaxe da query.
 */
export const sanitizePostgrestTerm = (term: string): string => {
  return String(term || '')
    .replace(/[,()\\*{}[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

/**
 * Constrói critério normalizado único a ser reutilizado fora de loops `.filter()`.
 */
export const buildLocalSearchCriteria = (
  searchTerm: string,
  scope: SearchScopeType = 'all'
): LocalSearchCriteria | null => {
  const rawTerm = String(searchTerm || '').trim();
  const normTerm = normalizeSearchText(rawTerm);
  if (!normTerm) return null;

  return {
    rawTerm,
    normTerm,
    digitsTerm: extractSearchDigits(rawTerm),
    scope
  };
};

const includesNormalized = (candidate: unknown, normTerm: string): boolean => {
  if (!candidate || !normTerm) return false;
  return normalizeSearchText(candidate).includes(normTerm);
};

const includesDigits = (candidate: unknown, digitsTerm: string): boolean => {
  if (!candidate || digitsTerm.length < 3) return false;
  return extractSearchDigits(candidate).includes(digitsTerm);
};

/**
 * Extrai um trecho legível ao redor da primeira ocorrência do termo pesquisado,
 * removendo formatação markdown excessiva para exibição na prévia do card.
 */
export const extractMatchSnippet = (
  text: string | null | undefined,
  term: string,
  maxLength = 76
): string => {
  const clean = String(text || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  if (clean.length <= maxLength) return clean;

  const normClean = normalizeSearchText(clean);
  const normTerm = normalizeSearchText(term);
  const matchIdx = normTerm ? normClean.indexOf(normTerm) : -1;

  if (matchIdx <= 18) {
    return clean.slice(0, maxLength - 1).trimEnd() + '…';
  }

  // Como normalizeSearchText preserva quase 1:1 o índice base em strings PT-BR, aproximamos o recorte com margem segura
  const approxStart = Math.max(0, Math.min(clean.length - maxLength, matchIdx - 22));
  const slice = clean.slice(approxStart, approxStart + maxLength - 2).trim();
  return `${approxStart > 0 ? '…' : ''}${slice}${approxStart + maxLength - 2 < clean.length ? '…' : ''}`;
};

/**
 * Gera chave canônica de dispensa do banner de mensagem encontrada:
 * `${conversationId}:${messageId}:${normalizedQuery}`
 */
export const buildMatchedMessageBannerKey = (
  conversationId: string | null | undefined,
  messageId: string | null | undefined,
  normalizedQuery: string | null | undefined
): string => {
  const cid = String(conversationId || '').trim();
  const mid = String(messageId || '').trim();
  const nq = normalizeSearchText(normalizedQuery || '');
  return `${cid}:${mid}:${nq}`;
};

/**
 * Gera todas as chaves estáveis associadas ao banner atual para que,
 * uma vez dispensado por `✕`, `"Ver na conversa"` ou `Escape`, nenhum
 * re-render, atualização Realtime ou normalização de ID ressuscite o banner.
 */
export const buildMatchedMessageBannerDismissKeys = (params: {
  chatId?: string | null;
  conversationId?: string | null;
  matchedConversationId?: string | null;
  messageId?: string | null;
  normalizedQuery?: string | null;
}): string[] => {
  const normQuery = normalizeSearchText(params.normalizedQuery || '');
  const msgId = String(params.messageId || '').trim();
  if (!normQuery) return [];

  const convCandidates = Array.from(
    new Set(
      [params.conversationId, params.matchedConversationId, params.chatId]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    )
  );

  const keys: string[] = [];
  for (const cid of convCandidates) {
    if (msgId) {
      keys.push(buildMatchedMessageBannerKey(cid, msgId, normQuery));
    }
    keys.push(buildMatchedMessageBannerKey(cid, '*', normQuery));
  }
  return keys;
};

export interface LocalSearchEvaluationInput {
  contact: any;
  criteria: LocalSearchCriteria;
  linkedCompanies?: any[];
  contactGroups?: any[];
}

/**
 * Avalia se um contato (e suas empresas vinculadas / grupos / mensagens em RAM / metadados de busca)
 * corresponde ao termo e ao escopo ativo (`all` | `contact` | `company` | `messages`).
 */
export const evaluateContactSearchMatch = ({
  contact,
  criteria,
  linkedCompanies = [],
  contactGroups = []
}: LocalSearchEvaluationInput): { matched: boolean; matchSource: SearchMatchMeta['source'] | null } => {
  const { normTerm, digitsTerm, scope } = criteria;
  if (!contact || !normTerm) return { matched: true, matchSource: null };

  const meta: SearchMatchMeta | undefined = contact.searchMatchMeta || undefined;
  const isMetaSystemAudit = Boolean(
    meta &&
      meta.source === 'message' &&
      isSystemAuditMessage({
        id: meta.matchedMessageId,
        sender_type: meta.matchedSenderType,
        text: meta.matchedText
      })
  );
  const hasCurrentMeta = Boolean(meta && meta.normalizedTerm === normTerm && !isMetaSystemAudit);

  const checkContactFields = (): boolean => {
    if (
      includesNormalized(contact.name, normTerm) ||
      includesNormalized(contact.custom_name, normTerm) ||
      includesNormalized(contact.push_name, normTerm) ||
      includesNormalized(contact.pushname, normTerm) ||
      includesNormalized(contact.phone, normTerm) ||
      includesNormalized(contact.whatsapp_jid, normTerm) ||
      includesNormalized(contact.document_number, normTerm)
    ) {
      return true;
    }

    if (digitsTerm.length >= 3) {
      if (
        includesDigits(contact.phone, digitsTerm) ||
        includesDigits(contact.whatsapp_jid, digitsTerm) ||
        includesDigits(contact.document_number, digitsTerm)
      ) {
        return true;
      }
    }

    return hasCurrentMeta && meta?.source === 'contact';
  };

  const checkCompanyFields = (): boolean => {
    const isDirectCompany =
      contact.document_type === 'cnpj' ||
      Boolean(contact.fantasy_name);

    if (includesNormalized(contact.fantasy_name, normTerm)) return true;

    if (isDirectCompany) {
      if (
        includesNormalized(contact.name, normTerm) ||
        includesNormalized(contact.custom_name, normTerm) ||
        includesNormalized(contact.document_number, normTerm) ||
        includesDigits(contact.document_number, digitsTerm)
      ) {
        return true;
      }
    }

    for (const comp of linkedCompanies) {
      if (!comp) continue;
      if (
        includesNormalized(comp.fantasy_name, normTerm) ||
        includesNormalized(comp.custom_name, normTerm) ||
        includesNormalized(comp.name, normTerm) ||
        includesNormalized(comp.document_number, normTerm) ||
        includesDigits(comp.document_number, digitsTerm)
      ) {
        return true;
      }
    }

    if (contactGroups.length > 0) {
      const contactTags: string[] = Array.isArray(contact.tags) ? contact.tags : [];
      for (const grp of contactGroups) {
        if (!grp?.id || !grp?.name) continue;
        const belongsToGroup =
          contactTags.includes(grp.id) ||
          linkedCompanies.some((lc) => Array.isArray(lc?.tags) && lc.tags.includes(grp.id));
        if (belongsToGroup && includesNormalized(grp.name, normTerm)) {
          return true;
        }
      }
    }

    return hasCurrentMeta && meta?.source === 'company';
  };

  const checkMessageFields = (): boolean => {
    if (normTerm.length < 2) return false;

    if (hasCurrentMeta && (meta?.source === 'message' || meta?.source === 'note')) {
      return true;
    }

    if (
      !isSystemAuditMessage({
        sender_type: contact.last_message_sender_type,
        text: contact.last_message_preview
      }) &&
      includesNormalized(contact.last_message_preview, normTerm)
    ) {
      return true;
    }

    if (Array.isArray(contact.messages) && contact.messages.length > 0) {
      // Verifica da mais recente para a mais antiga para retorno rápido, ignorando logs de auditoria do sistema
      for (let i = contact.messages.length - 1; i >= 0; i--) {
        const msg = contact.messages[i];
        if (!msg || isSystemAuditMessage(msg)) continue;
        if (
          includesNormalized(msg.text, normTerm) ||
          includesNormalized(msg.transcription, normTerm)
        ) {
          return true;
        }
      }
    }

    return false;
  };

  const checkLabelFields = (): boolean => {
    if (!Array.isArray(contact.conv_labels)) return false;
    return contact.conv_labels.some((lbl: any) => includesNormalized(lbl?.name, normTerm));
  };

  if (scope === 'contact') {
    return checkContactFields()
      ? { matched: true, matchSource: 'contact' }
      : { matched: false, matchSource: null };
  }

  if (scope === 'company') {
    return checkCompanyFields()
      ? { matched: true, matchSource: 'company' }
      : { matched: false, matchSource: null };
  }

  if (scope === 'messages') {
    return checkMessageFields()
      ? { matched: true, matchSource: meta?.source === 'note' ? 'note' : 'message' }
      : { matched: false, matchSource: null };
  }

  // scope === 'all': prioridade de correspondência clara para feedback visual
  if (checkContactFields()) return { matched: true, matchSource: 'contact' };
  if (checkCompanyFields()) return { matched: true, matchSource: 'company' };
  if (checkLabelFields()) return { matched: true, matchSource: 'label' };
  if (checkMessageFields()) return { matched: true, matchSource: meta?.source === 'note' ? 'note' : 'message' };

  return { matched: false, matchSource: null };
};

/**
 * Resolve de forma estrita e determinística se o banner flutuante
 * "MENSAGEM ENCONTRADA EM ..." deve ser exibido na conversa ativa:
 * - Retorna `null` imediatamente se `searchTerm.trim()` tiver `< 2` caracteres;
 * - Retorna `null` se o escopo for `'contact'` ou `'company'`;
 * - Retorna `null` se `searchMatchMeta.normalizedTerm` não corresponder à busca ativa;
 * - Retorna `null` se a mensagem for um log interno de auditoria (`sender_type === 'system'`);
 * - No escopo `'all'`, suprime o banner caso o próprio contato/empresa/etiqueta já corresponda ao termo;
 * - Retorna `null` se a chave do banner já tiver sido dispensada via `✕`, `"Ver na conversa"` ou `Escape`.
 */
export const resolveActiveMatchedMessageBanner = (params: {
  activeChat: any;
  searchTerm: string;
  searchScope: SearchScopeType;
  dismissedKeys?: ReadonlySet<string> | Set<string> | string[] | null;
  linkedCompanies?: any[];
  contactGroups?: any[];
}): ResolvedMatchedMessageBanner | null => {
  const {
    activeChat,
    searchTerm,
    searchScope,
    dismissedKeys,
    linkedCompanies = [],
    contactGroups = []
  } = params;

  const rawTrimmed = String(searchTerm || '').trim();
  if (rawTrimmed.length < 2) return null;

  const normQuery = normalizeSearchText(rawTrimmed);
  if (normQuery.length < 2) return null;

  if (searchScope === 'contact' || searchScope === 'company') return null;

  const meta: SearchMatchMeta | undefined | null = activeChat?.searchMatchMeta;
  if (!activeChat || !meta || meta.source !== 'message' || !meta.matchedMessageId) {
    return null;
  }

  if (!meta.normalizedTerm || meta.normalizedTerm !== normQuery) {
    return null;
  }

  if (
    meta.matchedConversationId &&
    activeChat.conv_id &&
    meta.matchedConversationId !== activeChat.conv_id
  ) {
    return null;
  }

  if (
    isSystemAuditMessage({
      id: meta.matchedMessageId,
      sender_type: meta.matchedSenderType,
      text: meta.matchedText
    })
  ) {
    return null;
  }

  if (Array.isArray(activeChat.messages) && activeChat.messages.length > 0) {
    const localMatchedMsg = activeChat.messages.find(
      (m: any) => m && String(m.id) === String(meta.matchedMessageId)
    );
    if (localMatchedMsg && isSystemAuditMessage(localMatchedMsg)) {
      return null;
    }
  }

  if (searchScope === 'all') {
    const criteria = buildLocalSearchCriteria(rawTrimmed, 'all');
    if (criteria) {
      const directEval = evaluateContactSearchMatch({
        contact: { ...activeChat, searchMatchMeta: undefined },
        criteria,
        linkedCompanies,
        contactGroups
      });
      if (
        directEval.matched &&
        (directEval.matchSource === 'contact' ||
          directEval.matchSource === 'company' ||
          directEval.matchSource === 'label')
      ) {
        return null;
      }
    }
  }

  const dismissKeys = buildMatchedMessageBannerDismissKeys({
    chatId: activeChat.id,
    conversationId: activeChat.conv_id,
    matchedConversationId: meta.matchedConversationId,
    messageId: meta.matchedMessageId,
    normalizedQuery: normQuery
  });

  if (dismissKeys.length === 0) return null;

  if (dismissedKeys) {
    const dismissedSet =
      dismissedKeys instanceof Set
        ? dismissedKeys
        : new Set(Array.isArray(dismissedKeys) ? dismissedKeys : Array.from(dismissedKeys));
    if (dismissKeys.some((k) => dismissedSet.has(k))) {
      return null;
    }
  }

  return {
    ...meta,
    primaryDismissKey: dismissKeys[0],
    dismissKeys
  };
};
