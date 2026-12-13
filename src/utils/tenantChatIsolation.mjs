/**
 * Utilitários puros de isolamento estrito Multi-Tenant (Empresa Ativa x Caixas WhatsApp).
 *
 * Regra Inviolável:
 * Mesmo super-administradores (ex: ronaldo.xpointsolucoes@gmail.com) com acesso a múltiplas
 * empresas ou grupos econômicos NUNCA devem visualizar, mesclar ou injetar conversas, contatos,
 * mensagens ou caixas de entrada pertencentes a outra empresa dentro do workspace ativo.
 */

function normalizeToken(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return '';
  return trimmed;
}

export function isTemporaryContactId(rawId) {
  const id = normalizeToken(rawId);
  if (!id) return false;
  return id.startsWith('temp_') || id.startsWith('temp-');
}

/**
 * Constrói o conjunto canônico de identificadores (UUID e display_name/whatsapp_name)
 * das caixas pertencentes exclusivamente à empresa ativa.
 */
export function buildTenantInstanceTokenSet(instances = []) {
  const tokens = new Set();
  if (!Array.isArray(instances)) return tokens;

  for (const inst of instances) {
    if (!inst || typeof inst !== 'object') continue;
    const id = normalizeToken(inst.id);
    const displayName = normalizeToken(inst.display_name);
    const whatsappName = normalizeToken(inst.whatsapp_name);
    const name = normalizeToken(inst.name);

    if (id) {
      tokens.add(id);
      tokens.add(id.toLowerCase());
    }
    if (displayName) {
      tokens.add(displayName);
      tokens.add(displayName.toLowerCase());
    }
    if (whatsappName) {
      tokens.add(whatsappName);
      tokens.add(whatsappName.toLowerCase());
    }
    if (name) {
      tokens.add(name);
      tokens.add(name.toLowerCase());
    }
  }

  return tokens;
}

/**
 * Extrai o instance_id explícito vinculado ao card/contato (sufixo `<contactUuid>_<instanceId>` ou `contact.instance_id`),
 * ignorando marcadores neutros ('default', 'all') e IDs temporários (`temp_<timestamp>`).
 */
export function extractExplicitContactInstanceId(contact) {
  if (!contact || typeof contact !== 'object') return null;

  const rawId = normalizeToken(contact.id);
  if (rawId && rawId.includes('_')) {
    if (isTemporaryContactId(rawId)) {
      // Formato temp_<ts> não contém sufixo de instância; apenas temp_<ts>_<instId> conteria 3 partes
      const parts = rawId.split('_');
      if (parts.length >= 3) {
        const suffix = normalizeToken(parts.slice(2).join('_'));
        if (suffix && suffix !== 'default' && suffix !== 'all') {
          return suffix;
        }
      }
    } else {
      const idx = rawId.indexOf('_');
      const suffix = normalizeToken(rawId.slice(idx + 1));
      if (suffix && suffix !== 'default' && suffix !== 'all') {
        return suffix;
      }
    }
  }

  const directInst = normalizeToken(contact.instance_id);
  if (directInst && directInst !== 'default' && directInst !== 'all') {
    return directInst;
  }

  return null;
}

/**
 * Verifica se um identificador de caixa (UUID ou nome) pertence às caixas da empresa ativa.
 */
export function isInstanceOwnedByTenantTokens(instanceIdentifier, validTenantInstanceTokens, resolveCachedId) {
  const cleanInst = normalizeToken(instanceIdentifier);
  if (!cleanInst || cleanInst === 'default' || cleanInst === 'all') return true;
  if (!(validTenantInstanceTokens instanceof Set) || validTenantInstanceTokens.size === 0) {
    return true;
  }

  if (validTenantInstanceTokens.has(cleanInst) || validTenantInstanceTokens.has(cleanInst.toLowerCase())) {
    return true;
  }

  if (typeof resolveCachedId === 'function') {
    const resolved = normalizeToken(resolveCachedId(cleanInst));
    if (
      resolved &&
      (validTenantInstanceTokens.has(resolved) || validTenantInstanceTokens.has(resolved.toLowerCase()))
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Valida se um contato/conversa pertence estritamente à empresa ativa E a uma caixa dessa empresa.
 * NUNCA concede bypass por papel de usuário (nem para isRonaldo / owner / admin).
 */
export function isContactValidForActiveTenant(contact, context = {}) {
  if (!contact || typeof contact !== 'object') return false;

  const activeTenantId = normalizeToken(context.activeTenantId);
  const contactTenantId = normalizeToken(contact.tenant_id);
  const validTokens = context.validTenantInstanceTokens;
  const resolveCachedId = context.resolveCachedId;

  // 1. Se o contato tem tenant_id explícito diferente da empresa ativa -> BLOQUEIA SEMPRE
  if (activeTenantId && contactTenantId && contactTenantId !== activeTenantId) {
    return false;
  }

  const explicitInstId = extractExplicitContactInstanceId(contact);

  // 2. Se as caixas da empresa ativa já foram carregadas:
  if (validTokens instanceof Set && validTokens.size > 0) {
    // 2a. Qualquer caixa explícita do card DEVE pertencer à empresa ativa (sem exceção para super-admin)
    if (explicitInstId && !isInstanceOwnedByTenantTokens(explicitInstId, validTokens, resolveCachedId)) {
      return false;
    }

    // 2b. Se o card perdeu tenant_id (undefined/null) e não é um rascunho temporário local, exige caixa válida da empresa ativa
    if (activeTenantId && !contactTenantId && !isTemporaryContactId(contact.id)) {
      if (!explicitInstId || !isInstanceOwnedByTenantTokens(explicitInstId, validTokens, resolveCachedId)) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Decide se um payload recebido por upsertContactLocally pode entrar no estado da empresa ativa.
 */
export function canAcceptIncomingContactForTenant(incomingContact, context = {}) {
  if (!incomingContact || typeof incomingContact !== 'object') return false;

  const activeTenantId = normalizeToken(context.activeTenantId);
  const incomingTenantId = normalizeToken(incomingContact.tenant_id);
  const validTokens = context.validTenantInstanceTokens;
  const resolveCachedId = context.resolveCachedId;

  // 1. Rejeita imediatamente se pertencer a outro tenant_id
  if (activeTenantId && incomingTenantId && incomingTenantId !== activeTenantId) {
    return false;
  }

  const rawId = normalizeToken(incomingContact.id);
  const isTemp = isTemporaryContactId(rawId);
  const hasCompositeInst = Boolean(rawId && !isTemp && rawId.includes('_'));
  const isConversationScopedPayload = hasCompositeInst || Boolean(incomingContact.conv_id);

  // 2. Se for um card de conversa (ID composto ou com conv_id) e tivermos as caixas da empresa ativa carregadas,
  //    a caixa dessa conversa DEVE pertencer à empresa ativa.
  if (isConversationScopedPayload && validTokens instanceof Set && validTokens.size > 0) {
    const explicitInstId = extractExplicitContactInstanceId(incomingContact);
    if (explicitInstId && !isInstanceOwnedByTenantTokens(explicitInstId, validTokens, resolveCachedId)) {
      return false;
    }
    if (activeTenantId && !incomingTenantId && !explicitInstId) {
      return false;
    }
  }

  return true;
}

/**
 * Decide se um contato já presente na store pode ser mesclado/atualizado com um novo payload
 * (ex: evento Realtime UPDATE na tabela contacts onde o mesmo cliente/telefone existe em 2 empresas).
 */
export function canMergeExistingWithIncomingContact(existingContact, incomingContact, activeTenantId = null) {
  if (!existingContact || !incomingContact) return false;

  const cleanActive = normalizeToken(activeTenantId);
  const existingTenant = normalizeToken(existingContact.tenant_id);
  const incomingTenant = normalizeToken(incomingContact.tenant_id);

  // Jamais mesclar registros de empresas diferentes, mesmo com telefone/JID idêntico
  if (existingTenant && incomingTenant && existingTenant !== incomingTenant) {
    return false;
  }

  if (cleanActive) {
    if (existingTenant && existingTenant !== cleanActive) return false;
    if (incomingTenant && incomingTenant !== cleanActive) return false;
  }

  return true;
}

/**
 * Valida se um clique/deep-link de notificação (Service Worker / Web Push / URL) pertence à empresa ativa.
 */
export function shouldAcceptNotificationForActiveTenant(params = {}) {
  const activeTenantId = normalizeToken(params.activeTenantId);
  const payloadTenantId = normalizeToken(params.payloadTenantId);
  const conversationTenantId = normalizeToken(params.conversationTenantId);
  const contactTenantId = normalizeToken(params.contactTenantId);
  const targetInstanceId = normalizeToken(params.targetInstanceId);
  const validTokens = params.validTenantInstanceTokens;
  const resolveCachedId = params.resolveCachedId;

  if (activeTenantId) {
    if (payloadTenantId && payloadTenantId !== activeTenantId) return false;
    if (conversationTenantId && conversationTenantId !== activeTenantId) return false;
    if (contactTenantId && contactTenantId !== activeTenantId) return false;
  }

  if (
    targetInstanceId &&
    targetInstanceId !== 'default' &&
    targetInstanceId !== 'all' &&
    validTokens instanceof Set &&
    validTokens.size > 0
  ) {
    if (!isInstanceOwnedByTenantTokens(targetInstanceId, validTokens, resolveCachedId)) {
      return false;
    }
  }

  return true;
}

/**
 * Filtra estritamente a lista de caixas WhatsApp para conter APENAS caixas da empresa ativa,
 * impedindo vazamento de caixas de empresas irmãs do mesmo economic_group_id.
 */
export function filterInstancesForActiveTenant(instances = [], activeTenantId, companyPrimaryInstanceId = null) {
  if (!Array.isArray(instances)) return [];
  const cleanTenantId = normalizeToken(activeTenantId);
  const cleanPrimaryId = normalizeToken(companyPrimaryInstanceId);
  if (!cleanTenantId) return instances;

  return instances.filter((inst) => {
    if (!inst || typeof inst !== 'object') return false;
    const instTenantId = normalizeToken(inst.tenant_id);
    if (instTenantId) {
      return instTenantId === cleanTenantId;
    }
    return Boolean(cleanPrimaryId && normalizeToken(inst.id) === cleanPrimaryId);
  });
}

/**
 * Higieniza arrays de contatos (memória da store ou snapshot persistido no localStorage),
 * descartando qualquer card de outra empresa ou de caixa pertencente a outra empresa.
 */
export function sanitizeContactsForActiveTenant(contacts = [], context = {}) {
  if (!Array.isArray(contacts)) return [];
  return contacts.filter((c) => isContactValidForActiveTenant(c, context));
}
