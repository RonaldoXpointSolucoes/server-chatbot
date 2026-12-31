export const DEFAULT_REMOTE_ADMIN_EMAIL = 'ronaldo.xpointsolucoes@gmail.com';
export const DEFAULT_XPOINT_RUSTDESK_HOST = '179.199.142.157:21116';
export const DEFAULT_XPOINT_RUSTDESK_PUBLIC_KEY = '6qc86QUPst9+H4QjXyQvSLPbGU6ef25iO+ESoi3figk=';
export const LEGACY_GLOBAL_ALLOWED_EMAILS_KEY = 'xpoint_allowed_google_emails_v1';
export const LEGACY_VERIFIED_GOOGLE_EMAIL_KEY = 'xpoint_google_oauth_verified_email';

const ALLOWED_EMAILS_KEY_PREFIX = 'xpoint_allowed_google_emails_v2_';
const VERIFIED_EMAIL_KEY_PREFIX = 'xpoint_google_oauth_verified_email_v2_';

/**
 * Normaliza e valida um ID de tenant, descartando placeholders vazios ou inválidos.
 */
export function normalizeRemoteTenantId(tenantId) {
  const clean = String(tenantId || '').trim();
  if (!clean || clean === 'undefined' || clean === 'null') return null;
  return clean;
}

/**
 * Normaliza endereços de e-mail para comparações determinísticas sem sensibilidade a maiúsculas.
 */
export function normalizeRemoteEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmailAddress(cleanEmail) {
  return Boolean(cleanEmail && cleanEmail.includes('@') && cleanEmail.includes('.'));
}

/**
 * Determina estritamente (default-deny) se uma empresa possui o módulo de Acesso Remoto ativo.
 */
export function isRemoteAccessEnabledForCompany(company) {
  return company?.settings?.remote_access_enabled === true;
}

/**
 * Resolve a habilitação do Acesso Remoto entre o tenant principal e um fallback sem vazar flags entre empresas.
 */
export function resolveRemoteAccessEnabled(primaryCompany, fallbackCompany) {
  if (primaryCompany && primaryCompany.settings && typeof primaryCompany.settings === 'object') {
    return isRemoteAccessEnabledForCompany(primaryCompany);
  }

  const primaryId = normalizeRemoteTenantId(primaryCompany?.id);
  const fallbackId = normalizeRemoteTenantId(fallbackCompany?.id);

  if (!fallbackCompany) return false;
  if (primaryId && fallbackId && primaryId !== fallbackId) return false;

  return isRemoteAccessEnabledForCompany(fallbackCompany);
}

/**
 * Retorna a chave de storage isolada por empresa para a lista de e-mails Google autorizados.
 */
export function getScopedAllowedEmailsStorageKey(tenantId) {
  const cleanId = normalizeRemoteTenantId(tenantId);
  return cleanId ? `${ALLOWED_EMAILS_KEY_PREFIX}${cleanId}` : null;
}

/**
 * Retorna a chave de storage isolada por empresa para o e-mail Google autenticado na sessão.
 */
export function getScopedVerifiedEmailStorageKey(tenantId) {
  const cleanId = normalizeRemoteTenantId(tenantId);
  return cleanId ? `${VERIFIED_EMAIL_KEY_PREFIX}${cleanId}` : null;
}

/**
 * Lê a lista de e-mails Google autorizados estritamente no escopo do tenant ativo.
 */
export function readScopedAllowedGoogleEmails(storage, tenantId) {
  const key = getScopedAllowedEmailsStorageKey(tenantId);
  if (!key) return [];

  const emails = new Set([normalizeRemoteEmail(DEFAULT_REMOTE_ADMIN_EMAIL)]);
  if (!storage || typeof storage.getItem !== 'function') {
    return Array.from(emails);
  }

  try {
    const raw = storage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        parsed.forEach((item) => {
          const clean = normalizeRemoteEmail(item);
          if (isValidEmailAddress(clean)) emails.add(clean);
        });
      }
    }
  } catch (_) {
    // ignora JSON corrompido no storage local
  }

  return Array.from(emails);
}

/**
 * Grava a lista de e-mails Google autorizados estritamente na chave do tenant informado.
 */
export function writeScopedAllowedGoogleEmails(storage, tenantId, emails = []) {
  const key = getScopedAllowedEmailsStorageKey(tenantId);
  if (!key) return [];

  const unique = Array.from(
    new Set(
      [DEFAULT_REMOTE_ADMIN_EMAIL, ...(Array.isArray(emails) ? emails : [])]
        .map(normalizeRemoteEmail)
        .filter(isValidEmailAddress)
    )
  );

  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(key, JSON.stringify(unique));
    } catch (_) {
      // ignora restrição de quota
    }
  }

  return unique;
}

/**
 * Lê o último e-mail Google verificado exclusivamente para a empresa informada.
 */
export function readScopedVerifiedGoogleEmail(storage, tenantId) {
  const key = getScopedVerifiedEmailStorageKey(tenantId);
  if (!key || !storage || typeof storage.getItem !== 'function') return null;

  try {
    const clean = normalizeRemoteEmail(storage.getItem(key));
    return isValidEmailAddress(clean) ? clean : null;
  } catch (_) {
    return null;
  }
}

/**
 * Salva ou remove o e-mail Google verificado exclusivamente na chave da empresa informada.
 */
export function writeScopedVerifiedGoogleEmail(storage, tenantId, email) {
  const key = getScopedVerifiedEmailStorageKey(tenantId);
  if (!key || !storage) return;

  const clean = normalizeRemoteEmail(email);
  try {
    if (isValidEmailAddress(clean)) {
      if (typeof storage.setItem === 'function') storage.setItem(key, clean);
    } else if (typeof storage.removeItem === 'function') {
      storage.removeItem(key);
    }
  } catch (_) {
    // ignora falha de storage
  }
}

/**
 * Remove as chaves legadas globais de OAuth/allowlist para impedir vazamento entre empresas.
 */
export function clearLegacyGlobalRemoteStorage(storage) {
  if (!storage || typeof storage.removeItem !== 'function') return;
  try {
    storage.removeItem(LEGACY_GLOBAL_ALLOWED_EMAILS_KEY);
    storage.removeItem(LEGACY_VERIFIED_GOOGLE_EMAIL_KEY);
  } catch (_) {
    // ignora falha de storage
  }
}

/**
 * Limpa chaves remotas da empresa atual e chaves globais legadas (ex.: ao trocar de workspace).
 */
export function clearScopedRemoteStorageForTenant(storage, tenantId) {
  clearLegacyGlobalRemoteStorage(storage);
  if (!storage || typeof storage.removeItem !== 'function') return;

  const allowedKey = getScopedAllowedEmailsStorageKey(tenantId);
  const verifiedKey = getScopedVerifiedEmailStorageKey(tenantId);
  try {
    if (allowedKey) storage.removeItem(allowedKey);
    if (verifiedKey) storage.removeItem(verifiedKey);
  } catch (_) {
    // ignora falha de storage
  }
}

/**
 * Verifica se um contato/empresa pertence ao tenant ativo quando tenant_id está preenchido.
 */
export function isContactOwnedByTenant(contact, tenantId) {
  if (!contact || typeof contact !== 'object') return false;
  const activeId = normalizeRemoteTenantId(tenantId);
  const recordTenantId = normalizeRemoteTenantId(contact.tenant_id);
  if (!activeId || !recordTenantId) return true;
  return recordTenantId === activeId;
}

/**
 * Filtra coleções de contatos ou empresas vinculadas preservando apenas registros da empresa ativa.
 */
export function filterRecordsByTenant(records, tenantId) {
  if (!Array.isArray(records)) return [];
  const activeId = normalizeRemoteTenantId(tenantId);
  if (!activeId) return [];
  return records.filter((item) => isContactOwnedByTenant(item, activeId));
}

/**
 * Extrai e higieniza e-mails válidos de uma string separada por vírgula, ponto-e-vírgula ou quebra de linha.
 */
export function parseAllowedEmailsInput(rawInput) {
  if (!rawInput) return [];
  const tokens = String(rawInput).split(/[\n,;]+/);
  return Array.from(new Set(tokens.map(normalizeRemoteEmail).filter(isValidEmailAddress)));
}

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function isIpv4Address(value) {
  const trimmed = String(value || '').trim();
  if (!IPV4_PATTERN.test(trimmed)) return false;
  return trimmed.split('.').every((octet) => Number(octet) >= 0 && Number(octet) <= 255);
}

/**
 * Normaliza e valida um ID do RustDesk (6 a 15 dígitos numéricos), rejeitando IPs e textos curtos.
 */
export function normalizeRustDeskId(rawId) {
  if (rawId === null || rawId === undefined) return null;
  const trimmed = String(rawId).trim();
  if (!trimmed || isIpv4Address(trimmed)) return null;

  const compact = trimmed.replace(/[\s-]+/g, '');
  if (!/^\d{6,15}$/.test(compact)) return null;
  return compact;
}

/**
 * Formata um ID do RustDesk em blocos de 3 dígitos para leitura fácil (ex: "123 456 789").
 */
export function formatRustDeskId(rawId) {
  const clean = normalizeRustDeskId(rawId);
  if (!clean) return String(rawId || '').trim();
  return clean.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * Infere automaticamente o papel (role) e o subgrupo/setor da máquina pelo nome ou função informada.
 */
export function inferMachineRoleAndGroup(nameOrRole = '', explicitGroup = '') {
  const sample = `${nameOrRole} ${explicitGroup}`.toLowerCase();
  let machineRole = 'desktop';
  let inferredGroup = 'Geral';

  if (/\b(pdv|caixa|frente|balc[aã]o|totem|autoatendimento|checkout)\b/i.test(sample)) {
    machineRole = 'pdv';
    inferredGroup = 'Frente de Caixa / PDV';
  } else if (/\b(srv|servidor|server|banco|dados|erp|fiscal|concentrador)\b/i.test(sample)) {
    machineRole = 'server';
    inferredGroup = 'Servidores';
  } else if (/\b(note|notebook|laptop|macbook|m[oó]vel)\b/i.test(sample)) {
    machineRole = 'notebook';
    inferredGroup = 'Escritório / Gestão';
  } else if (/\b(finan|adm|escrit[oó]rio|rh|compras|ger[eê]ncia|recep[cç][aã]o|suporte)\b/i.test(sample)) {
    machineRole = 'desktop';
    inferredGroup = 'Escritório / Gestão';
  }

  const cleanExplicit = String(explicitGroup || '').trim();
  return {
    machineRole,
    groupName: cleanExplicit || inferredGroup,
  };
}

function generateDeterministicMachineId(tenantId, rustdeskId) {
  const prefix = String(tenantId || 'tenant').slice(0, 8);
  return `rm_${prefix}_${rustdeskId}`;
}

/**
 * Normaliza a configuração do servidor Relay RustDesk da empresa.
 */
export function normalizeCompanyRelayConfig(rawRelay) {
  const modeRaw = String(rawRelay?.mode || 'xpoint_relay').trim().toLowerCase();
  const mode =
    modeRaw === 'public' || modeRaw === 'custom' || modeRaw === 'xpoint_relay'
      ? modeRaw
      : 'xpoint_relay';

  const host =
    mode === 'xpoint_relay'
      ? DEFAULT_XPOINT_RUSTDESK_HOST
      : String(rawRelay?.host || '').trim();

  const publicKey =
    mode === 'xpoint_relay'
      ? DEFAULT_XPOINT_RUSTDESK_PUBLIC_KEY
      : String(rawRelay?.publicKey || '').trim();

  const allowCompanyAdminManage = rawRelay?.allowCompanyAdminManage !== false;

  return {
    mode,
    host,
    publicKey,
    allowCompanyAdminManage,
  };
}

/**
 * Gera o deep-link oficial `rustdesk://...` para conexão ou transferência de arquivos em 1 clique no cliente RustDesk.
 */
export function buildRustDeskLaunchUri(machine, relayConfig, options = {}) {
  const cleanId = normalizeRustDeskId(machine?.rustdeskId || machine);
  if (!cleanId) return '';

  const action = options?.action === 'file-transfer' ? 'file-transfer' : 'connect';
  const relay = normalizeCompanyRelayConfig(relayConfig);
  const password = String(machine?.unattendedPassword || '').trim();
  const cleanAlias = String(options?.alias || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  if (relay.mode === 'public' || !relay.host) {
    const publicQuery = [];
    if (password) publicQuery.push(`password=${encodeURIComponent(password)}`);
    if (cleanAlias) publicQuery.push(`alias=${encodeURIComponent(cleanAlias)}`);
    const publicQs = publicQuery.length > 0 ? `?${publicQuery.join('&')}` : '';
    if (action === 'file-transfer') {
      return `rustdesk://file-transfer/${cleanId}${publicQs}`;
    }
    return `rustdesk://connection/new/${cleanId}${publicQs}`;
  }

  const queryParts = [];
  if (relay.publicKey) {
    queryParts.push(`key=${encodeURIComponent(relay.publicKey)}`);
  }
  if (password) {
    queryParts.push(`password=${encodeURIComponent(password)}`);
  }
  if (cleanAlias) {
    queryParts.push(`alias=${encodeURIComponent(cleanAlias)}`);
  }
  const qs = queryParts.length > 0 ? `?${queryParts.join('&')}` : '';
  return `rustdesk://${action}/${cleanId}@${relay.host}${qs}`;
}

/**
 * Higieniza e valida um registro de máquina vinculando-o estritamente ao tenant informado.
 */
export function sanitizeCompanyRemoteMachine(rawMachine, activeTenantId, options = {}) {
  const cleanTenant = normalizeRemoteTenantId(activeTenantId);
  if (!cleanTenant || !rawMachine || typeof rawMachine !== 'object') return null;

  const recordTenant = normalizeRemoteTenantId(rawMachine.tenantId || rawMachine.tenant_id);
  if (recordTenant && recordTenant !== cleanTenant && !options.forceAdoptTenant) {
    return null;
  }

  const rustdeskId = normalizeRustDeskId(
    rawMachine.rustdeskId || rawMachine.rustdesk_id || rawMachine.deviceId || rawMachine.remote_id
  );
  if (!rustdeskId) return null;

  const rawName = String(
    rawMachine.name || rawMachine.displayName || rawMachine.hostname || ''
  ).trim();
  const name = rawName || `Computador ${formatRustDeskId(rustdeskId)}`;

  const explicitGroup = String(
    rawMachine.groupName || rawMachine.group || rawMachine.funcao || options.defaultGroupName || ''
  ).trim();

  const inferred = inferMachineRoleAndGroup(name, explicitGroup);
  const validRoles = new Set(['pdv', 'server', 'desktop', 'notebook']);
  const machineRole = validRoles.has(rawMachine.machineRole)
    ? rawMachine.machineRole
    : inferred.machineRole;

  const hostname = String(rawMachine.hostname || '').trim() || undefined;
  const localIpCandidate = String(rawMachine.localIp || rawMachine.ipMaq || rawMachine.ip || '').trim();
  const localIp = localIpCandidate || undefined;
  const unattendedPassword = String(rawMachine.unattendedPassword || rawMachine.password || '').trim() || undefined;
  const notes = String(rawMachine.notes || '').trim() || undefined;

  return {
    id: String(rawMachine.id || generateDeterministicMachineId(cleanTenant, rustdeskId)).trim(),
    tenantId: cleanTenant,
    name,
    rustdeskId,
    groupName: inferred.groupName,
    machineRole,
    ...(hostname ? { hostname } : {}),
    ...(localIp ? { localIp } : {}),
    ...(unattendedPassword ? { unattendedPassword } : {}),
    ...(notes ? { notes } : {}),
    isFavorite: Boolean(rawMachine.isFavorite),
    createdAt: rawMachine.createdAt || new Date().toISOString(),
    updatedAt: rawMachine.updatedAt || new Date().toISOString(),
    ...(rawMachine.lastConnectedAt ? { lastConnectedAt: rawMachine.lastConnectedAt } : {}),
    ...(rawMachine.lastConnectedBy ? { lastConnectedBy: rawMachine.lastConnectedBy } : {}),
  };
}

function parseSingleTextMachineLine(line, cleanTenant, defaultGroupName) {
  const trimmed = String(line || '').trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null;

  // Ignora cabeçalhos comuns de planilhas CSV
  if (/^(nome|maquina|m[aá]quina|computador|displayname)\s*[|,;\t]/i.test(trimmed)) {
    return null;
  }

  // Caso 1: Linha apenas com o ID RustDesk
  const bareId = normalizeRustDeskId(trimmed);
  if (bareId) {
    return sanitizeCompanyRemoteMachine(
      {
        rustdeskId: bareId,
        name: `Computador ${formatRustDeskId(bareId)}`,
        groupName: defaultGroupName || '',
      },
      cleanTenant,
      { forceAdoptTenant: true, defaultGroupName }
    );
  }

  // Caso 2: Colunas explícitas separadas por pipe (|), ponto-e-vírgula (;), tab (\t)
  let tokens = [];
  if (trimmed.includes('|')) {
    tokens = trimmed.split('|').map((t) => t.trim());
  } else if (trimmed.includes('\t')) {
    tokens = trimmed.split('\t').map((t) => t.trim());
  } else if (trimmed.includes(';')) {
    tokens = trimmed.split(';').map((t) => t.trim());
  } else if (trimmed.includes(',')) {
    tokens = trimmed.split(',').map((t) => t.trim());
  }

  if (tokens.length >= 2) {
    const idIndex = tokens.findIndex((tok) => Boolean(normalizeRustDeskId(tok)));
    if (idIndex !== -1) {
      const rustdeskId = normalizeRustDeskId(tokens[idIndex]);
      const remaining = tokens.filter((_, idx) => idx !== idIndex);
      const ipIndex = remaining.findIndex((tok) => isIpv4Address(tok));
      const localIp = ipIndex !== -1 ? remaining.splice(ipIndex, 1)[0] : '';

      const name = remaining[0] || `Computador ${formatRustDeskId(rustdeskId)}`;
      const groupName = remaining[1] || defaultGroupName || '';
      const unattendedPassword = remaining[2] || '';
      const notes = remaining.slice(3).filter(Boolean).join(' • ');

      return sanitizeCompanyRemoteMachine(
        {
          name,
          rustdeskId,
          groupName,
          unattendedPassword,
          localIp,
          notes,
        },
        cleanTenant,
        { forceAdoptTenant: true, defaultGroupName }
      );
    }
  }

  // Caso 3: Texto natural com separador hífen ou dois-pontos (ex: "Servidor Principal - 987 654 321 - Servidores" ou "Notebook: 456789123")
  const idMatch = trimmed.match(/(?:^|[\s:=-])(\d{3}[\s-]?\d{3}[\s-]?\d{3,4}|\d{6,15})(?=$|[\s,;|)-])/);
  if (idMatch) {
    const rustdeskId = normalizeRustDeskId(idMatch[1]);
    if (rustdeskId) {
      const before = trimmed.slice(0, idMatch.index).replace(/[\s:=-]+$/, '').trim();
      const after = trimmed
        .slice((idMatch.index || 0) + idMatch[0].length)
        .replace(/^[\s:=-]+/, '')
        .trim();

      const afterParts = after
        ? after.split(/\s+-\s+|\s*\|\s*/).map((p) => p.trim()).filter(Boolean)
        : [];

      let localIp = '';
      const nonIpAfter = [];
      for (const p of afterParts) {
        if (!localIp && isIpv4Address(p)) {
          localIp = p;
        } else {
          nonIpAfter.push(p);
        }
      }

      const name = before || nonIpAfter.shift() || `Computador ${formatRustDeskId(rustdeskId)}`;
      const groupName = nonIpAfter[0] || defaultGroupName || '';
      const unattendedPassword = nonIpAfter[1] || '';

      return sanitizeCompanyRemoteMachine(
        {
          name,
          rustdeskId,
          groupName,
          unattendedPassword,
          localIp,
        },
        cleanTenant,
        { forceAdoptTenant: true, defaultGroupName }
      );
    }
  }

  return null;
}

/**
 * Automação inteligente de importação em lote de máquinas RustDesk para o grupo exclusivo de uma empresa.
 * Suporta JSON (AppRemoto/RustDesk), CSV/Excel (|, ;, Tab, vírgula), texto natural ("Nome - ID - Setor") ou lista de IDs.
 */
export function parseBulkRemoteMachinesInput(rawInput, options = {}) {
  const cleanTenant = normalizeRemoteTenantId(options.tenantId);
  const defaultGroupName = String(options.defaultGroupName || '').trim();
  if (!cleanTenant || !rawInput || !String(rawInput).trim()) {
    return { machines: [], skippedCount: 0, errors: [] };
  }

  const text = String(rawInput).trim();
  const seenIds = new Set();
  const machines = [];
  let skippedCount = 0;
  const errors = [];

  // Tenta interpretar como JSON (array direto ou objeto { machines / devices })
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.machines)
        ? parsed.machines
        : Array.isArray(parsed?.devices)
        ? parsed.devices
        : null;

      if (arr) {
        arr.forEach((item, idx) => {
          const candidateId = normalizeRustDeskId(
            item?.rustdeskId || item?.rustdesk_id || item?.id || item?.deviceId
          );
          if (!candidateId) {
            skippedCount++;
            errors.push(`Item JSON #${idx + 1}: ID RustDesk inválido ou ausente.`);
            return;
          }
          if (seenIds.has(candidateId)) {
            skippedCount++;
            return;
          }
          const machine = sanitizeCompanyRemoteMachine(
            { ...item, rustdeskId: candidateId },
            cleanTenant,
            { forceAdoptTenant: true, defaultGroupName }
          );
          if (machine) {
            seenIds.add(candidateId);
            machines.push(machine);
          } else {
            skippedCount++;
          }
        });
        return { machines, skippedCount, errors };
      }
    } catch (_) {
      // Se não for JSON válido, segue para o parser linha a linha
    }
  }

  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    const parsedMachine = parseSingleTextMachineLine(trimmed, cleanTenant, defaultGroupName);
    if (!parsedMachine) {
      if (!/^(nome|maquina|m[aá]quina|computador|displayname)\s*[|,;\t]/i.test(trimmed) && !trimmed.startsWith('#')) {
        skippedCount++;
        errors.push(`Linha ${idx + 1}: Não foi possível identificar um ID RustDesk válido em "${trimmed.slice(0, 50)}".`);
      }
      return;
    }
    if (seenIds.has(parsedMachine.rustdeskId)) {
      skippedCount++;
      return;
    }
    seenIds.add(parsedMachine.rustdeskId);
    machines.push(parsedMachine);
  });

  return { machines, skippedCount, errors };
}

/**
 * Mescla ou substitui o grupo de máquinas de uma empresa preservando favoritos, IDs internos e histórico de conexão.
 */
export function mergeCompanyRemoteMachines(existingMachines = [], incomingMachines = [], options = {}) {
  const cleanTenant = normalizeRemoteTenantId(options.tenantId);
  if (!cleanTenant) return [];

  const mode = options.mode === 'replace' ? 'replace' : 'merge';
  const safeExisting = Array.isArray(existingMachines)
    ? existingMachines
        .map((m) => sanitizeCompanyRemoteMachine(m, cleanTenant))
        .filter(Boolean)
    : [];

  const existingByRustId = new Map(safeExisting.map((m) => [m.rustdeskId, m]));
  const nowIso = new Date().toISOString();

  if (mode === 'replace') {
    const replaced = [];
    const seen = new Set();
    (Array.isArray(incomingMachines) ? incomingMachines : []).forEach((raw) => {
      const sanitized = sanitizeCompanyRemoteMachine(raw, cleanTenant, { forceAdoptTenant: true });
      if (!sanitized || seen.has(sanitized.rustdeskId)) return;
      seen.add(sanitized.rustdeskId);
      const prev = existingByRustId.get(sanitized.rustdeskId);
      replaced.push(
        prev
          ? {
              ...prev,
              ...sanitized,
              id: prev.id,
              tenantId: cleanTenant,
              isFavorite: prev.isFavorite ?? sanitized.isFavorite,
              createdAt: prev.createdAt || sanitized.createdAt,
              lastConnectedAt: prev.lastConnectedAt || sanitized.lastConnectedAt,
              lastConnectedBy: prev.lastConnectedBy || sanitized.lastConnectedBy,
              updatedAt: nowIso,
            }
          : { ...sanitized, tenantId: cleanTenant, updatedAt: nowIso }
      );
    });
    return replaced;
  }

  // Modo merge: atualiza existentes e adiciona novos mantendo ordem estável
  const resultMap = new Map(safeExisting.map((m) => [m.rustdeskId, m]));
  (Array.isArray(incomingMachines) ? incomingMachines : []).forEach((raw) => {
    const sanitized = sanitizeCompanyRemoteMachine(raw, cleanTenant, { forceAdoptTenant: true });
    if (!sanitized) return;
    const prev = resultMap.get(sanitized.rustdeskId);
    if (prev) {
      resultMap.set(sanitized.rustdeskId, {
        ...prev,
        ...sanitized,
        id: prev.id,
        tenantId: cleanTenant,
        unattendedPassword: sanitized.unattendedPassword || prev.unattendedPassword,
        localIp: sanitized.localIp || prev.localIp,
        hostname: sanitized.hostname || prev.hostname,
        notes: sanitized.notes || prev.notes,
        isFavorite: prev.isFavorite ?? sanitized.isFavorite,
        createdAt: prev.createdAt || sanitized.createdAt,
        lastConnectedAt: prev.lastConnectedAt,
        lastConnectedBy: prev.lastConnectedBy,
        updatedAt: nowIso,
      });
    } else {
      resultMap.set(sanitized.rustdeskId, {
        ...sanitized,
        tenantId: cleanTenant,
        updatedAt: nowIso,
      });
    }
  });

  return Array.from(resultMap.values());
}

/**
 * Extrai com isolamento multi-tenant rigoroso a configuração e as máquinas exclusivas da empresa ativa.
 * Se o objeto de empresa não corresponder ao activeTenantId, retorna zero máquinas imediatamente.
 */
export function getScopedCompanyRemoteConfig(company, activeTenantId) {
  const cleanActiveTenant = normalizeRemoteTenantId(activeTenantId || company?.id);
  const companyId = normalizeRemoteTenantId(company?.id);

  const emptyConfig = {
    tenantId: cleanActiveTenant,
    groupLabel: company?.name ? `Grupo ${company.name}` : 'Grupo da Empresa',
    relay: normalizeCompanyRelayConfig(null),
    machines: [],
  };

  if (!company || !cleanActiveTenant || (companyId && companyId !== cleanActiveTenant)) {
    return emptyConfig;
  }

  const rawCfg = company?.settings?.remote_machines_config || {};
  const rawMachines = Array.isArray(rawCfg.machines)
    ? rawCfg.machines
    : Array.isArray(company?.settings?.remote_machines)
    ? company.settings.remote_machines
    : [];

  const seen = new Set();
  const machines = [];
  rawMachines.forEach((item) => {
    // Isolamento estrito: se o item tiver tenantId explícito de outra empresa, descarta!
    const sanitized = sanitizeCompanyRemoteMachine(item, cleanActiveTenant, {
      forceAdoptTenant: false,
    });
    if (sanitized && !seen.has(sanitized.rustdeskId)) {
      seen.add(sanitized.rustdeskId);
      machines.push(sanitized);
    }
  });

  const defaultLabel = company?.name ? `Grupo ${company.name}` : 'Grupo da Empresa';
  return {
    tenantId: cleanActiveTenant,
    groupLabel: String(rawCfg.groupLabel || defaultLabel).trim() || defaultLabel,
    relay: normalizeCompanyRelayConfig(rawCfg.relay),
    machines,
    updatedAt: rawCfg.updatedAt || null,
    updatedBy: rawCfg.updatedBy || null,
  };
}

/**
 * Exporta a lista de máquinas da empresa para texto estruturado legível para edição rápida / backup.
 */
export function serializeCompanyMachinesToBulkText(machines = []) {
  if (!Array.isArray(machines) || machines.length === 0) return '';
  return machines
    .map((m) => {
      const parts = [
        m.name || `Computador ${formatRustDeskId(m.rustdeskId)}`,
        formatRustDeskId(m.rustdeskId),
        m.groupName || 'Geral',
      ];
      if (m.unattendedPassword || m.localIp) {
        parts.push(m.unattendedPassword || '');
      }
      if (m.localIp) {
        parts.push(m.localIp);
      }
      return parts.join(' | ');
    })
    .join('\n');
}

/**
 * Determina se o usuário logado possui permissão para cadastrar, importar ou editar o grupo de máquinas da empresa.
 */
export function canManageCompanyRemoteMachines({
  userEmail,
  userRole,
  isSuperAdmin = false,
  allowCompanyAdminManage = true,
} = {}) {
  const cleanEmail = normalizeRemoteEmail(userEmail);
  if (isSuperAdmin || cleanEmail === normalizeRemoteEmail(DEFAULT_REMOTE_ADMIN_EMAIL)) {
    return true;
  }
  if (!allowCompanyAdminManage) {
    return false;
  }
  const role = String(userRole || '').trim().toLowerCase();
  return role === 'admin' || role === 'owner' || role === 'master' || role === 'super_admin' || role === 'gestor';
}
