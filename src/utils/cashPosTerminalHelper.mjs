/**
 * Helpers puros para normalização, persistência multi-tenant e exibição de apelidos
 * de maquininhas / terminais POS (ex.: PDC 6553598 ➔ POS 01).
 */

export const POS_NICKNAME_RULE_PREFIX = 'pos_nickname:';

/**
 * Remove prefixos operacionais ("PDC", "POS", "TERM", "#") e espaços de um código de maquininha.
 * Retorna string vazia para placeholders como "-", "N/A" ou "SEM".
 * @param {unknown} rawCode
 * @returns {string}
 */
export function normalizePosTerminalCode(rawCode) {
  let s = String(rawCode ?? '').trim();
  if (!s) return '';
  s = s
    .replace(/^(?:ID[\s_-]*)?(?:PDC|POS|TERM(?:INAL)?|MAQ(?:UININHA)?|NSERIE|N[\s°º]*SERIE)\b[\s:#_-]*/i, '')
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || /^(-+|n\/?a|none|null|undefined|sem)$/i.test(s)) {
    return '';
  }
  return s;
}

/**
 * Gera o pattern estável persistido em cash_reconciliation_rules para um código de terminal.
 * @param {unknown} rawCode
 * @returns {string}
 */
export function buildPosNicknameRulePattern(rawCode) {
  const clean = normalizePosTerminalCode(rawCode);
  return clean ? `${POS_NICKNAME_RULE_PREFIX}${clean}` : '';
}

function inferAcquirerFromNotesOrCode(notes = '', pattern = '') {
  const combined = `${notes} ${pattern}`.toUpperCase();
  if (combined.includes('REDE')) return 'rede';
  return 'c6pay';
}

function sanitizeNicknameText(raw) {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

/**
 * Extrai apelidos de maquininha cadastrados em regras `terminal_affinity`.
 * Aceita patterns com prefixo `pos_nickname:`, `PDC:` ou código direto.
 * @param {Array<Record<string, any>>} rules
 */
export function extractPosNicknamesFromRules(rules = []) {
  const byCode = {};
  if (!Array.isArray(rules)) {
    return { list: [], map: byCode };
  }

  for (const r of rules) {
    if (!r || r.is_active === false) continue;
    const ruleType = String(r.rule_type || '').trim();
    const rawPattern = String(r.pattern || '').trim();
    if (ruleType !== 'terminal_affinity' && !rawPattern.startsWith(POS_NICKNAME_RULE_PREFIX)) {
      continue;
    }

    const withoutPrefix = rawPattern.startsWith(POS_NICKNAME_RULE_PREFIX)
      ? rawPattern.slice(POS_NICKNAME_RULE_PREFIX.length)
      : rawPattern;
    const code = normalizePosTerminalCode(withoutPrefix);
    const nickname = sanitizeNicknameText(r.target_value);
    if (!code || !nickname) continue;

    const entry = {
      code,
      nickname,
      acquirer: inferAcquirerFromNotesOrCode(r.notes || '', rawPattern),
      pattern: buildPosNicknameRulePattern(code),
      ruleId: r.id ? String(r.id) : undefined,
      updatedAt: String(r.updated_at || r.created_at || '')
    };

    const prev = byCode[code];
    if (!prev || (!prev.ruleId && entry.ruleId) || (entry.updatedAt && entry.updatedAt > prev.updatedAt)) {
      byCode[code] = entry;
    }
  }

  const list = Object.values(byCode).sort((a, b) => a.nickname.localeCompare(b.nickname, 'pt-BR'));
  return { list, map: byCode };
}

export function buildPosNicknameStorageKey(tenantId) {
  const clean = String(tenantId || '').trim();
  return clean ? `cash_recon_pos_nicknames_${clean}` : '';
}

/**
 * Carrega o dicionário local de apelidos de maquininhas isolado estritamente por tenantId.
 */
export function loadPosNicknamesFromStorage(storage, tenantId) {
  const key = buildPosNicknameStorageKey(tenantId);
  if (!storage || !key) return {};
  try {
    const raw = storage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [rawK, rawV] of Object.entries(parsed)) {
      const code = normalizePosTerminalCode(rawV?.code ?? rawK);
      const nickname = sanitizeNicknameText(typeof rawV === 'string' ? rawV : rawV?.nickname);
      if (!code || !nickname) continue;
      out[code] = {
        code,
        nickname,
        acquirer: rawV?.acquirer === 'rede' ? 'rede' : 'c6pay',
        pattern: buildPosNicknameRulePattern(code),
        ...(rawV?.ruleId ? { ruleId: String(rawV.ruleId) } : {}),
        updatedAt: String(rawV?.updatedAt || '')
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function upsertPosNicknameInStorage(storage, tenantId, entry) {
  const key = buildPosNicknameStorageKey(tenantId);
  if (!storage || !key) return {};
  const existing = loadPosNicknamesFromStorage(storage, tenantId);
  const code = normalizePosTerminalCode(entry?.code);
  const nickname = sanitizeNicknameText(entry?.nickname);
  if (!code || !nickname) return existing;

  const updated = {
    ...existing,
    [code]: {
      code,
      nickname,
      acquirer: entry?.acquirer === 'rede' ? 'rede' : (existing[code]?.acquirer || 'c6pay'),
      pattern: buildPosNicknameRulePattern(code),
      ...(entry?.ruleId ? { ruleId: String(entry.ruleId) } : {}),
      updatedAt: String(entry?.updatedAt || new Date().toISOString())
    }
  };

  try {
    storage.setItem(key, JSON.stringify(updated));
  } catch {
    // Falha silenciosa se storage estiver indisponível
  }
  return updated;
}

export function removePosNicknameFromStorage(storage, tenantId, rawCode) {
  const key = buildPosNicknameStorageKey(tenantId);
  if (!storage || !key) return {};
  const existing = loadPosNicknamesFromStorage(storage, tenantId);
  const code = normalizePosTerminalCode(rawCode);
  if (!code) return existing;
  const updated = { ...existing };
  delete updated[code];
  try {
    storage.setItem(key, JSON.stringify(updated));
  } catch {
    // ignore
  }
  return updated;
}

function normalizeEntriesInput(input) {
  if (!input) return [];
  if (Array.isArray(input)) return input;
  if (typeof input === 'object') {
    if (input.map && typeof input.map === 'object') {
      return Object.values(input.map);
    }
    return Object.entries(input).map(([k, v]) =>
      typeof v === 'string'
        ? { code: k, nickname: v }
        : { ...(v || {}), code: v?.code || k }
    );
  }
  return [];
}

/**
 * Mescla entradas remotas (Supabase) e locais dando prioridade às regras persistidas com ruleId
 * ou com updatedAt mais recente.
 */
export function mergePosNicknameMaps(cloudEntries = {}, localEntries = {}) {
  const merged = {};
  const all = [...normalizeEntriesInput(localEntries), ...normalizeEntriesInput(cloudEntries)];

  for (const item of all) {
    if (!item) continue;
    const code = normalizePosTerminalCode(item.code);
    const nickname = sanitizeNicknameText(item.nickname);
    if (!code || !nickname) continue;

    const normalized = {
      code,
      nickname,
      acquirer: item.acquirer === 'rede' ? 'rede' : (merged[code]?.acquirer || 'c6pay'),
      pattern: buildPosNicknameRulePattern(code),
      ...(item.ruleId ? { ruleId: String(item.ruleId) } : merged[code]?.ruleId ? { ruleId: merged[code].ruleId } : {}),
      updatedAt: String(item.updatedAt || merged[code]?.updatedAt || '')
    };

    const prev = merged[code];
    if (!prev || (!prev.ruleId && normalized.ruleId) || (normalized.updatedAt && normalized.updatedAt >= prev.updatedAt)) {
      merged[code] = normalized;
    }
  }
  return merged;
}

/**
 * Converte mapa completo `{ [code]: PosTerminalEntry }` para `{ [code]: nickname }` (uso no engine).
 */
export function toPosNicknameLookupMap(posNicknamesMap = {}) {
  const lookup = {};
  for (const item of normalizeEntriesInput(posNicknamesMap)) {
    const code = normalizePosTerminalCode(item?.code);
    const nick = sanitizeNicknameText(item?.nickname);
    if (code && nick) {
      lookup[code] = nick;
    }
  }
  return lookup;
}

export function resolvePosNicknameFromMap(posNicknamesMap, rawCode) {
  const code = normalizePosTerminalCode(rawCode);
  if (!code || !posNicknamesMap || typeof posNicknamesMap !== 'object') return '';
  const direct = posNicknamesMap[code];
  if (typeof direct === 'string') return sanitizeNicknameText(direct);
  if (direct && typeof direct === 'object') return sanitizeNicknameText(direct.nickname);
  if (posNicknamesMap.map && typeof posNicknamesMap.map === 'object') {
    const nested = posNicknamesMap.map[code];
    if (typeof nested === 'string') return sanitizeNicknameText(nested);
    if (nested && typeof nested === 'object') return sanitizeNicknameText(nested.nickname);
  }
  return '';
}

/**
 * Formata exibição padronizada de maquininha: ex. "POS 01 (PDC 6553598)" ou "PDC 6553598".
 */
export function formatPosTerminalDisplay({
  code = '',
  nickname = '',
  acquirer = 'c6pay',
  fallback = ''
} = {}) {
  const cleanCode = normalizePosTerminalCode(code);
  const cleanNick = sanitizeNicknameText(nickname);
  const codeTag = cleanCode
    ? `${acquirer === 'c6pay' ? 'PDC ' : ''}${cleanCode}`
    : '';

  if (cleanNick && codeTag) {
    return `${cleanNick} (${codeTag})`;
  }
  if (cleanNick) return cleanNick;
  if (codeTag) return codeTag;
  return String(fallback || '').trim();
}

/**
 * Varre relatórios de adquirentes da sessão atual e consolida as maquininhas detectadas
 * (PDC na C6 Pay e código POS na Rede), permitindo ao usuário nomear POS 01, POS 02, etc.
 */
export function collectDetectedPosTerminals(parsedFiles = [], posNicknamesMap = {}) {
  const map = new Map();

  for (const f of parsedFiles || []) {
    if (!f || f.status !== 'ok') continue;
    const isC6 = f.fileType === 'adquirente_c6pay';
    const isRede = f.fileType === 'adquirente_rede';
    if (!isC6 && !isRede) continue;

    const acquirer = isC6 ? 'c6pay' : 'rede';
    for (const row of f.rows || []) {
      if (!row) continue;
      const rawCode = isC6
        ? (row.idPdc || row.terminalCode)
        : (row.terminalCode || row.idPdc);
      const code = normalizePosTerminalCode(rawCode);
      if (!code) continue;

      const key = `${acquirer}:${code}`;
      const amt = Math.max(0, Number(row.amountCents || 0));
      const isApproved = row.isApproved !== false && amt > 0;
      const timeStr = String(row.timeStr || '').trim();
      const dateStr = String(row.dateStr || '').trim();

      const bucket = map.get(key) || {
        code,
        acquirer,
        acquirerLabel: isC6 ? 'C6 Pay' : 'Rede',
        nickname: resolvePosNicknameFromMap(posNicknamesMap, code),
        txCount: 0,
        approvedCount: 0,
        totalAmountCents: 0,
        firstTimeStr: '',
        lastTimeStr: '',
        dates: new Set()
      };

      bucket.txCount += 1;
      if (isApproved) {
        bucket.approvedCount += 1;
        bucket.totalAmountCents += amt;
      }
      if (timeStr) {
        if (!bucket.firstTimeStr || timeStr < bucket.firstTimeStr) bucket.firstTimeStr = timeStr;
        if (!bucket.lastTimeStr || timeStr > bucket.lastTimeStr) bucket.lastTimeStr = timeStr;
      }
      if (dateStr) bucket.dates.add(dateStr);

      map.set(key, bucket);
    }
  }

  return Array.from(map.values())
    .map((b) => ({
      code: b.code,
      acquirer: b.acquirer,
      acquirerLabel: b.acquirerLabel,
      nickname: b.nickname || resolvePosNicknameFromMap(posNicknamesMap, b.code),
      displayLabel: formatPosTerminalDisplay({
        code: b.code,
        nickname: b.nickname || resolvePosNicknameFromMap(posNicknamesMap, b.code),
        acquirer: b.acquirer
      }),
      txCount: b.txCount,
      approvedCount: b.approvedCount,
      totalAmountCents: b.totalAmountCents,
      firstTimeStr: b.firstTimeStr,
      lastTimeStr: b.lastTimeStr,
      dates: Array.from(b.dates).sort()
    }))
    .sort((a, b) => b.totalAmountCents - a.totalAmountCents || b.txCount - a.txCount);
}
