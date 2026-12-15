import https from 'node:https';
import http from 'node:http';
import crypto from 'node:crypto';
import {
  parseUploadedCashFile,
  parseMoneyToCents,
  parseCashDateTime,
  addDaysIso
} from '../../../src/utils/cashFileParsers.mjs';
import {
  sanitizeCnpjDigits,
  normalizeFlexibleApiDate
} from '../../../src/utils/cashPdvApiHelper.mjs';
import { normalizeAsciiUpper } from '../../../src/utils/cashFormulaRules.mjs';

export const C6_BANK_CONFIG_RULE_PATTERN = '__C6_BANK_MTLS_CONFIG_V1__';

export const C6_BASE_URLS = Object.freeze({
  sandbox: 'https://baas-api-sandbox.c6bank.info',
  production: 'https://baas-api.c6bank.info'
});

export const PAYGO_EDI_BASE_URLS = Object.freeze({
  sandbox: 'https://api-sandbox.paygo.com.br',
  production: 'https://api.paygo.com.br'
});

const C6_VAULT_PREFIX = 'C6ENCv1:';
const MAX_DATE_CHUNK_SPAN_DAYS = 28; // 29 calendar days inclusive (strictly <= 30-day C6 BaaS limit)
const MAX_PAGINATION_PAGES = 50;

const c6OAuthTokenCache = new Map();

export function clearC6TokenCache() {
  c6OAuthTokenCache.clear();
}

export function normalizeC6Environment(rawEnv, fallback = 'sandbox') {
  const clean = String(rawEnv || '').trim().toLowerCase();
  if (clean === 'production' || clean === 'prod' || clean === 'producao' || clean === 'produção') {
    return 'production';
  }
  if (clean === 'sandbox' || clean === 'homologacao' || clean === 'homologação' || clean === 'hml') {
    return 'sandbox';
  }
  return fallback === 'production' ? 'production' : 'sandbox';
}

function normalizePemText(pem) {
  return String(pem || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

/**
 * Inspeciona e valida criptograficamente o par Certificado X.509 (.crt) e Chave Privada (.key).
 * Nunca retorna a chave privada nem valores BigInt (compatível com JSON.stringify no Node v24+).
 */
export function inspectCertificatePair(certPem, keyPem) {
  const cleanCert = normalizePemText(certPem);
  const cleanKey = normalizePemText(keyPem);

  if (!cleanCert || !cleanCert.includes('CERTIFICATE-----')) {
    throw new Error('Certificado X.509 (.crt) ausente ou fora do formato PEM.');
  }
  if (!cleanKey || !cleanKey.includes('PRIVATE KEY-----')) {
    throw new Error('Chave privada (.key) ausente ou fora do formato PEM.');
  }

  let x509;
  try {
    x509 = new crypto.X509Certificate(cleanCert);
  } catch (err) {
    throw new Error(`Certificado X.509 (.crt) inválido: ${err?.message || 'falha de leitura ASN.1'}`);
  }

  let privateKey;
  try {
    privateKey = crypto.createPrivateKey(cleanKey);
  } catch (err) {
    throw new Error(`Chave privada (.key) inválida ou protegida por passphrase: ${err?.message || 'falha de leitura PEM'}`);
  }

  if (typeof x509.checkPrivateKey === 'function' && !x509.checkPrivateKey(privateKey)) {
    throw new Error('O certificado (.crt) e a chave privada (.key) não pertencem ao mesmo par criptográfico.');
  }

  // Prova explícita de assinatura e verificação com a chave pública do X.509
  const probePayload = crypto.randomBytes(32);
  const keyType = String(privateKey.asymmetricKeyType || 'rsa');
  const signAlg = keyType === 'ed25519' || keyType === 'ed448' ? null : 'sha256';
  let verified = false;
  try {
    const signature = crypto.sign(signAlg, probePayload, privateKey);
    verified = crypto.verify(signAlg, probePayload, x509.publicKey, signature);
  } catch (err) {
    throw new Error(`Falha na validação criptográfica do par certificado/chave: ${err?.message || 'erro de assinatura'}`);
  }

  if (!verified) {
    throw new Error('O certificado (.crt) e a chave privada (.key) falharam na prova de assinatura digital.');
  }

  const subject = String(x509.subject || '');
  const issuer = String(x509.issuer || '');
  const validFrom = String(x509.validFrom || '');
  const validTo = String(x509.validTo || '');
  const serialNumber = String(x509.serialNumber || '');
  const detectedEnvironment = /sandbox/i.test(`${issuer} ${subject}`) ? 'sandbox' : 'production';
  const embeddedCnpj = (subject.match(/(\d{14})/) || [])[1] || '';
  const modulusLength = Number(privateKey.asymmetricKeyDetails?.modulusLength || 0) || null;
  const validToMs = Date.parse(validTo);
  const isExpired = Number.isFinite(validToMs) ? validToMs < Date.now() : false;

  return {
    subject,
    issuer,
    validFrom,
    validTo,
    serialNumber,
    detectedEnvironment,
    embeddedCnpj,
    keyType,
    modulusLength,
    isExpired
  };
}

function resolveC6EncryptionKeyBuffer(secretKey) {
  if (secretKey !== undefined) {
    const explicit = String(secretKey || '').trim();
    if (!explicit) {
      throw new Error('Chave secreta explícita para criptografia C6 não pode ser vazia.');
    }
    return crypto.createHash('sha256').update(explicit, 'utf8').digest();
  }

  const envSecret = String(
    process.env.C6_CREDENTIALS_SECRET ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.GEMINI_VAULT_SECRET ||
      (process.env.NODE_ENV === 'production' ? '' : 'xpoint-chatboot-c6-mtls-dev-fallback-secret')
  ).trim();

  if (!envSecret) {
    throw new Error(
      'Segredo de criptografia não configurado no servidor (defina C6_CREDENTIALS_SECRET ou SUPABASE_SERVICE_ROLE_KEY).'
    );
  }

  return crypto.createHash('sha256').update(envSecret, 'utf8').digest();
}

/**
 * Criptografa credenciais mTLS do C6 Bank usando AES-256-GCM (IV aleatório de 12 bytes + AuthTag de 16 bytes).
 */
export function encryptC6Credentials(payloadObj, secretKey) {
  if (!payloadObj || typeof payloadObj !== 'object') {
    throw new Error('Payload de credenciais C6 inválido para criptografia.');
  }
  const key = resolveC6EncryptionKeyBuffer(secretKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const plaintext = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${C6_VAULT_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Descriptografa credenciais mTLS do C6 Bank salvas com AES-256-GCM.
 */
export function decryptC6Credentials(encryptedStr, secretKey) {
  const trimmed = String(encryptedStr || '').trim();
  if (!trimmed || !trimmed.startsWith(C6_VAULT_PREFIX)) {
    throw new Error('Formato de credenciais criptografadas C6 inválido ou ausente.');
  }

  const encoded = trimmed.slice(C6_VAULT_PREFIX.length);
  const parts = encoded.split(':');
  if (parts.length !== 3) {
    throw new Error('Estrutura de envelope criptografado C6 corrompida.');
  }

  const [ivB64, tagB64, cipherB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');

  if (iv.length !== 12) {
    throw new Error('IV inválido no envelope AES-256-GCM do C6 Bank.');
  }
  if (authTag.length !== 16) {
    throw new Error('AuthTag inválida no envelope AES-256-GCM do C6 Bank.');
  }

  const key = resolveC6EncryptionKeyBuffer(secretKey);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const parsed = JSON.parse(decrypted);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Conteúdo descriptografado C6 inválido.');
  }
  return parsed;
}

/**
 * Executa chamada HTTPS (ou HTTP apenas em testes locais) com certificado mTLS.
 */
function performMtlsRequest({
  baseUrl,
  path,
  method = 'GET',
  headers = {},
  body = null,
  certPem = '',
  keyPem = '',
  ca = undefined,
  rejectUnauthorized = true,
  timeoutMs = 25000
}) {
  return new Promise((resolve, reject) => {
    let targetUrl;
    try {
      targetUrl = new URL(path, baseUrl);
    } catch (err) {
      reject(new Error(`URL inválida para chamada C6 Bank (${baseUrl}${path}): ${err?.message || ''}`));
      return;
    }

    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const bodyBuffer =
      body === null || body === undefined
        ? null
        : Buffer.isBuffer(body)
          ? body
          : Buffer.from(String(body), 'utf8');

    const reqHeaders = {
      Connection: 'close',
      ...headers
    };
    if (bodyBuffer && reqHeaders['Content-Length'] === undefined) {
      reqHeaders['Content-Length'] = bodyBuffer.length;
    }

    const reqOptions = {
      protocol: targetUrl.protocol,
      hostname: targetUrl.hostname,
      port: targetUrl.port || (isHttps ? 443 : 80),
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method,
      headers: reqHeaders,
      agent: false
    };

    if (isHttps) {
      if (certPem) reqOptions.cert = normalizePemText(certPem);
      if (keyPem) reqOptions.key = normalizePemText(keyPem);
      if (ca) reqOptions.ca = ca;
      reqOptions.rejectUnauthorized = rejectUnauthorized !== false;
    }

    const req = transport.request(reqOptions, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const rawText = Buffer.concat(chunks).toString('utf8');
        let json = null;
        if (rawText) {
          try {
            json = JSON.parse(rawText);
          } catch {
            json = null;
          }
        }
        resolve({
          httpStatus: Number(res.statusCode || 0),
          ok: Number(res.statusCode || 0) >= 200 && Number(res.statusCode || 0) < 300,
          headers: res.headers || {},
          rawText,
          json
        });
      });
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout de ${timeoutMs}ms excedido ao conectar em ${targetUrl.hostname}.`));
    });

    req.on('error', (err) => {
      reject(err);
    });

    if (bodyBuffer) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

function extractUpstreamErrorDetail(resp, fallbackMsg) {
  if (!resp) return fallbackMsg;
  const j = resp.json;
  if (j && typeof j === 'object') {
    const msg =
      j.error_description ||
      j.detail ||
      j.message ||
      j.title ||
      (typeof j.error === 'string' ? j.error : j.error?.message) ||
      '';
    if (msg) return `HTTP ${resp.httpStatus}: ${String(msg).trim()}`;
  }
  const snippet = String(resp.rawText || '').trim().slice(0, 180);
  if (snippet) return `HTTP ${resp.httpStatus}: ${snippet}`;
  return `${fallbackMsg} (HTTP ${resp.httpStatus || 0})`;
}

/**
 * Autentica via mTLS OAuth2 (`POST /v1/auth` com `grant_type=client_credentials`) no C6 Bank,
 * mantendo cache em memória até `expires_in - 60s`.
 */
export async function authenticateC6Mtls({
  environment,
  clientId,
  clientSecret,
  certPem,
  keyPem,
  forceRefresh = false,
  baseUrlOverride = '',
  ca = undefined,
  rejectUnauthorized = true,
  timeoutMs = 20000
} = {}) {
  const cleanClientId = String(clientId || '').trim();
  const cleanClientSecret = String(clientSecret || '').trim();
  if (!cleanClientId) {
    throw new Error('Client ID do C6 Bank é obrigatório.');
  }
  if (!cleanClientSecret) {
    throw new Error('Client Secret do C6 Bank é obrigatório.');
  }

  const certInfo = inspectCertificatePair(certPem, keyPem);
  const resolvedEnv = normalizeC6Environment(environment, certInfo.detectedEnvironment);
  const baseUrl = String(baseUrlOverride || C6_BASE_URLS[resolvedEnv]).replace(/\/+$/, '');

  const cacheKey = crypto
    .createHash('sha256')
    .update(`${resolvedEnv}|${baseUrl}|${cleanClientId}|${cleanClientSecret}|${certInfo.serialNumber}`, 'utf8')
    .digest('hex');

  if (!forceRefresh) {
    const cached = c6OAuthTokenCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAtMs) {
      return {
        ...cached.value,
        cached: true
      };
    }
  }

  const formBody = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: cleanClientId,
    client_secret: cleanClientSecret
  }).toString();

  const resp = await performMtlsRequest({
    baseUrl,
    path: '/v1/auth',
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: formBody,
    certPem,
    keyPem,
    ca,
    rejectUnauthorized,
    timeoutMs
  });

  if (!resp.ok || !resp.json?.access_token) {
    const err = new Error(extractUpstreamErrorDetail(resp, 'Falha na autenticação OAuth2 mTLS do C6 Bank'));
    err.httpStatus = resp.httpStatus;
    throw err;
  }

  const accessToken = String(resp.json.access_token);
  const tokenType = String(resp.json.token_type || 'Bearer');
  const expiresIn = Math.max(1, Number(resp.json.expires_in || 600));
  const scope = String(resp.json.scope || '').trim();
  const scopes = scope
    ? scope
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const tokenResult = {
    accessToken,
    tokenType,
    expiresIn,
    scope,
    scopes,
    environment: resolvedEnv,
    baseUrl,
    httpStatus: resp.httpStatus,
    certInfo,
    cached: false
  };

  if (expiresIn > 65) {
    c6OAuthTokenCache.set(cacheKey, {
      expiresAtMs: Date.now() + (expiresIn - 60) * 1000,
      value: tokenResult
    });
  }

  return tokenResult;
}

/**
 * Divide um intervalo ISO `[startDate, endDate]` em janelas de no máximo `maxSpanDays + 1` dias corridos
 * para respeitar o limite estrito de 30 dias do C6 Bank (`/v1/statement` e `/v1/c6pay/statement/*`).
 */
export function splitIsoDateRangeIntoChunks(startDate, endDate, maxSpanDays = MAX_DATE_CHUNK_SPAN_DAYS) {
  const normStart = normalizeFlexibleApiDate(startDate);
  const normEnd = normalizeFlexibleApiDate(endDate || startDate);
  if (!normStart || !normEnd) {
    throw new Error('Período inválido. Informe startDate e endDate válidos no formato YYYY-MM-DD ou DD/MM/YYYY.');
  }

  const first = normStart <= normEnd ? normStart : normEnd;
  const last = normStart <= normEnd ? normEnd : normStart;
  const span = Math.max(1, Math.min(29, Math.floor(Number(maxSpanDays) || MAX_DATE_CHUNK_SPAN_DAYS)));

  const chunks = [];
  let cursor = first;
  let guard = 0;
  while (cursor <= last && guard < 120) {
    const candidateEnd = addDaysIso(cursor, span);
    const chunkEnd = candidateEnd && candidateEnd < last ? candidateEnd : last;
    chunks.push({ startDate: cursor, endDate: chunkEnd });
    const nextCursor = addDaysIso(chunkEnd, 1);
    if (!nextCursor || nextCursor <= cursor) break;
    cursor = nextCursor;
    guard += 1;
  }

  return chunks;
}

function sanitizeOfxTagValue(value) {
  return String(value ?? '')
    .replace(/[<>\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseEntryTimestampToOfxDtPosted(rawDateVal, rawTimeVal = '') {
  const rawStr = String(rawDateVal ?? '').trim();
  const dt = parseCashDateTime(rawDateVal, rawTimeVal);

  // Se for timestamp ISO UTC com hora explícita (ex.: 2026-07-02T14:22:10.000Z), converte para horário de Brasília (-03:00)
  const isoUtcMatch = rawStr.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?Z$/i);
  if (isoUtcMatch) {
    const utcMs = Date.parse(rawStr);
    if (Number.isFinite(utcMs)) {
      const brtDate = new Date(utcMs - 3 * 3600 * 1000);
      const yyyy = brtDate.getUTCFullYear();
      const mm = String(brtDate.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(brtDate.getUTCDate()).padStart(2, '0');
      const hh = String(brtDate.getUTCHours()).padStart(2, '0');
      const mi = String(brtDate.getUTCMinutes()).padStart(2, '0');
      const ss = String(brtDate.getUTCSeconds()).padStart(2, '0');
      return {
        dateStr: `${yyyy}-${mm}-${dd}`,
        timeStr: `${hh}:${mi}:${ss}`,
        dtPosted: `${yyyy}${mm}${dd}${hh}${mi}${ss}`
      };
    }
  }

  const compactDate = dt.dateStr ? dt.dateStr.replace(/-/g, '') : '';
  if (!compactDate) {
    return { dateStr: '', timeStr: '', dtPosted: '' };
  }
  if (dt.hasTime && dt.timeStr) {
    return {
      dateStr: dt.dateStr,
      timeStr: dt.timeStr,
      dtPosted: `${compactDate}${dt.timeStr.replace(/:/g, '')}`
    };
  }
  return {
    dateStr: dt.dateStr,
    timeStr: '',
    dtPosted: compactDate
  };
}

function parseApiDecimalAmountToCents(rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === '') return 0;
  if (typeof rawVal === 'number') {
    return Number.isFinite(rawVal) ? Math.round(rawVal * 100) : 0;
  }
  return parseMoneyToCents(rawVal);
}

function deterministicFitId(seed) {
  return `C6_${crypto.createHash('sha1').update(String(seed), 'utf8').digest('hex').slice(0, 20).toUpperCase()}`;
}

/**
 * Converte lançamentos da conta corrente (`/v1/statement`) e PIX recebidos/devolvidos (`/v2/pix/pix`)
 * em um arquivo OFX padrão (`<BANKID>336`, `<ORG>BANCO C6 S.A.`) pronto para `parseUploadedCashFile`.
 */
export function buildC6VirtualOfxText({
  statementEntries = [],
  pixItems = [],
  startDate,
  endDate,
  accountId = '',
  cnpj = ''
} = {}) {
  const cleanStart = String(startDate || '').replace(/-/g, '') || '20260101';
  const cleanEnd = String(endDate || startDate || '').replace(/-/g, '') || cleanStart;
  const acctId = sanitizeOfxTagValue(accountId || sanitizeCnpjDigits(cnpj) || 'C6BANK-CONTA');

  const txBlocks = [];
  const seenFitIds = new Set();
  const seenEndToEndIds = new Set();
  const detectedStatementChargebacks = [];

  for (let idx = 0; idx < statementEntries.length; idx++) {
    const entry = statementEntries[idx];
    if (!entry || typeof entry !== 'object') continue;

    const rawAmount =
      entry.amount ??
      entry.value ??
      entry.transaction_amount ??
      entry.valor ??
      0;
    let rawCents = parseApiDecimalAmountToCents(rawAmount);
    if (rawCents === 0 && entry.amount_cents !== undefined) {
      rawCents = Math.round(Number(entry.amount_cents) || 0);
    }
    if (rawCents === 0) continue;

    const typeToken = String(
      entry.type ??
        entry.operation ??
        entry.direction ??
        entry.nature ??
        entry.credit_debit ??
        ''
    ).trim();
    const isDebit =
      rawCents < 0 ||
      /^(D|DEB|DEBIT|DEBITO|DÉBITO|OUT|OUTFLOW|SAIDA|SAÍDA|-)$/i.test(typeToken);

    const absCents = Math.abs(rawCents);
    const signedCents = isDebit ? -absCents : absCents;
    const trnType = isDebit ? 'DEBIT' : 'CREDIT';

    const dt = parseEntryTimestampToOfxDtPosted(
      entry.date || entry.transaction_date || entry.movement_date || entry.booking_date || entry.created_at || startDate,
      entry.time || entry.transaction_time || ''
    );
    if (!dt.dtPosted) continue;

    const e2eId = String(entry.end_to_end_id || entry.endToEndId || '').trim();
    if (e2eId) seenEndToEndIds.add(e2eId);

    const counterpartyName = String(
      entry.counterparty?.name ||
        entry.counterparty_name ||
        entry.payer_name ||
        entry.payer?.name ||
        ''
    ).trim();

    const memoParts = [
      entry.title,
      entry.description,
      entry.history,
      entry.memo,
      entry.transaction_type,
      counterpartyName,
      e2eId
    ]
      .map((p) => sanitizeOfxTagValue(p))
      .filter(Boolean);

    const dedupedMemoParts = [];
    for (const part of memoParts) {
      if (!dedupedMemoParts.some((existing) => existing.toUpperCase().includes(part.toUpperCase()))) {
        dedupedMemoParts.push(part);
      }
    }
    const memo = (dedupedMemoParts.join(' - ') || (isDebit ? 'DEBITO CONTA C6' : 'CREDITO CONTA C6')).slice(0, 240);

    const rawId = sanitizeOfxTagValue(
      entry.id || entry.entry_id || entry.transaction_id || entry.authentication_code || e2eId || ''
    );
    const fitid = rawId || deterministicFitId(`${dt.dtPosted}|${signedCents}|${trnType}|${memo}|${idx}`);
    if (seenFitIds.has(fitid)) continue;
    seenFitIds.add(fitid);

    const refnum = sanitizeOfxTagValue(entry.authentication_code || entry.txid || e2eId || '');

    if (
      isDebit &&
      /(CHARGEBACK|ESTORNO|DEVOLUCAO|CONTESTAC|REVERSAO|AJUSTE\s+A\s+DEBITO)/i.test(normalizeAsciiUpper(memo))
    ) {
      detectedStatementChargebacks.push({
        id: fitid,
        kind: /PIX/i.test(memo) ? 'pix_return' : 'chargeback',
        dateStr: dt.dateStr,
        settlementDate: dt.dateStr,
        originalSaleDate: '',
        amountCents: absCents,
        grossCents: absCents,
        netCents: absCents,
        mdrCents: 0,
        nsu: refnum,
        authCode: '',
        tid: fitid,
        bandeira: /PIX/i.test(memo) ? 'PIX' : 'C6',
        paymentType: /PIX/i.test(memo) ? 'PIX' : '',
        cardNumber: '',
        terminalId: '',
        reasonCode: 'STATEMENT_REVERSAL',
        reasonLabel: 'Estorno / Chargeback identificado no Extrato C6',
        status: 'CONFIRMADO_EXTRATO',
        memo
      });
    }

    txBlocks.push(
      [
        '<STMTTRN>',
        `<TRNTYPE>${trnType}`,
        `<DTPOSTED>${dt.dtPosted}`,
        `<TRNAMT>${(signedCents / 100).toFixed(2)}`,
        `<FITID>${fitid}`,
        ...(refnum ? [`<REFNUM>${refnum}`] : []),
        `<MEMO>${memo}`,
        '</STMTTRN>'
      ].join('\n')
    );
  }

  // Complementa com PIX recebidos/devolvidos de /v2/pix/pix caso ainda não constem em /v1/statement
  for (let pIdx = 0; pIdx < pixItems.length; pIdx++) {
    const pix = pixItems[pIdx];
    if (!pix || typeof pix !== 'object') continue;

    const e2eId = sanitizeOfxTagValue(pix.endToEndId || pix.end_to_end_id || '');
    const txid = sanitizeOfxTagValue(pix.txid || '');
    const amountCents = Math.abs(parseApiDecimalAmountToCents(pix.valor ?? pix.amount));
    const dt = parseEntryTimestampToOfxDtPosted(pix.horario || pix.created_at || startDate);
    const payerName = sanitizeOfxTagValue(pix.pagador?.nome || pix.nomePagador || 'CLIENTE');
    const infoPagador = sanitizeOfxTagValue(pix.infoPagador || '');

    if (amountCents > 0 && dt.dtPosted && (!e2eId || (!seenEndToEndIds.has(e2eId) && !seenFitIds.has(e2eId)))) {
      const fitid = e2eId || deterministicFitId(`PIX|${dt.dtPosted}|${amountCents}|${txid}|${pIdx}`);
      if (!seenFitIds.has(fitid)) {
        seenFitIds.add(fitid);
        if (e2eId) seenEndToEndIds.add(e2eId);
        const memoSuffix = [txid, infoPagador].filter(Boolean).join(' - ');
        const memo = `PIX RECEBIDO DE ${payerName}${memoSuffix ? ` - ${memoSuffix}` : ''}`.slice(0, 240);
        txBlocks.push(
          [
            '<STMTTRN>',
            '<TRNTYPE>CREDIT',
            `<DTPOSTED>${dt.dtPosted}`,
            `<TRNAMT>${(amountCents / 100).toFixed(2)}`,
            `<FITID>${fitid}`,
            ...(txid || e2eId ? [`<REFNUM>${txid || e2eId}`] : []),
            `<MEMO>${memo}`,
            '</STMTTRN>'
          ].join('\n')
        );
      }
    }

    const devolucoes = Array.isArray(pix.devolucoes) ? pix.devolucoes : [];
    for (let dIdx = 0; dIdx < devolucoes.length; dIdx++) {
      const dev = devolucoes[dIdx];
      if (!dev || typeof dev !== 'object') continue;
      const devStatus = String(dev.status || 'DEVOLVIDO').toUpperCase();
      if (devStatus && /NAO_REALIZADO|CANCELADO|REJEITADO|FALHA/.test(devStatus)) continue;

      const devCents = Math.abs(parseApiDecimalAmountToCents(dev.valor ?? dev.amount));
      if (devCents <= 0) continue;

      const devDt = parseEntryTimestampToOfxDtPosted(
        dev.horario?.liquidacao || dev.horario?.solicitacao || pix.horario || startDate
      );
      if (!devDt.dtPosted) continue;

      const devId = sanitizeOfxTagValue(dev.rtrId || dev.id || '');
      const fitid = devId || deterministicFitId(`PIXDEV|${devDt.dtPosted}|${devCents}|${e2eId}|${dIdx}`);
      if (seenFitIds.has(fitid)) continue;
      seenFitIds.add(fitid);

      const memo = `DEVOLUCAO PIX ${payerName} ${devId || txid}`.replace(/\s+/g, ' ').trim().slice(0, 240);
      txBlocks.push(
        [
          '<STMTTRN>',
          '<TRNTYPE>DEBIT',
          `<DTPOSTED>${devDt.dtPosted}`,
          `<TRNAMT>${(-devCents / 100).toFixed(2)}`,
          `<FITID>${fitid}`,
          ...(devId ? [`<REFNUM>${devId}`] : []),
          `<MEMO>${memo}`,
          '</STMTTRN>'
        ].join('\n')
      );
    }
  }

  const virtualOfxText = [
    'OFXHEADER:100',
    'DATA:OFXSGML',
    'VERSION:102',
    'SECURITY:NONE',
    'ENCODING:UTF-8',
    'CHARSET:NONE',
    'COMPRESSION:NONE',
    'OLDFILEUID:NONE',
    'NEWFILEUID:NONE',
    '',
    '<OFX>',
    '<SIGNONMSGSRSV1>',
    '<SONRS>',
    '<STATUS><CODE>0<SEVERITY>INFO</STATUS>',
    `<DTSERVER>${cleanEnd}235959`,
    '<LANGUAGE>POR',
    '<FI><ORG>BANCO C6 S.A.<FID>336</FI>',
    '</SONRS>',
    '</SIGNONMSGSRSV1>',
    '<BANKMSGSRSV1>',
    '<STMTTRNRS>',
    '<TRNUID>1',
    '<STATUS><CODE>0<SEVERITY>INFO</STATUS>',
    '<STMTRS>',
    '<CURDEF>BRL',
    '<BANKACCTFROM>',
    '<BANKID>336',
    `<ACCTID>${acctId}`,
    '<ACCTTYPE>CHECKING',
    '</BANKACCTFROM>',
    '<BANKTRANLIST>',
    `<DTSTART>${cleanStart}000000`,
    `<DTEND>${cleanEnd}235959`,
    ...txBlocks,
    '</BANKTRANLIST>',
    '</STMTRS>',
    '</STMTTRNRS>',
    '</BANKMSGSRSV1>',
    '</OFX>'
  ].join('\n');

  return {
    virtualOfxText,
    detectedStatementChargebacks
  };
}

function extractPixReturnChargebacks(pixItems = [], fallbackDate = '') {
  const results = [];
  for (const pix of pixItems) {
    if (!pix || typeof pix !== 'object') continue;
    const saleDt = parseCashDateTime(pix.horario || fallbackDate);
    const e2eId = String(pix.endToEndId || pix.end_to_end_id || '').trim();
    const txid = String(pix.txid || '').trim();
    const payerName = String(pix.pagador?.nome || '').trim();
    const devolucoes = Array.isArray(pix.devolucoes) ? pix.devolucoes : [];

    for (const dev of devolucoes) {
      if (!dev || typeof dev !== 'object') continue;
      const status = String(dev.status || 'DEVOLVIDO').trim().toUpperCase();
      if (/NAO_REALIZADO|CANCELADO|REJEITADO|FALHA/.test(status)) continue;
      const amountCents = Math.abs(parseApiDecimalAmountToCents(dev.valor ?? dev.amount));
      if (amountCents <= 0) continue;

      const devDt = parseCashDateTime(dev.horario?.liquidacao || dev.horario?.solicitacao || pix.horario || fallbackDate);
      const devId = String(dev.rtrId || dev.id || deterministicFitId(`PIX_CB|${e2eId}|${amountCents}`)).trim();
      results.push({
        id: devId,
        kind: 'pix_return',
        dateStr: devDt.dateStr || saleDt.dateStr || fallbackDate,
        settlementDate: devDt.dateStr || '',
        originalSaleDate: saleDt.dateStr || '',
        amountCents,
        grossCents: amountCents,
        netCents: amountCents,
        mdrCents: 0,
        nsu: txid,
        authCode: e2eId,
        tid: devId,
        bandeira: 'PIX',
        paymentType: 'PIX',
        cardNumber: '',
        terminalId: '',
        reasonCode: 'PIX_DEVOLUCAO',
        reasonLabel: String(dev.motivo || 'Devolução PIX C6 Bank').trim(),
        status: status || 'DEVOLVIDO',
        memo: `DEVOLUCAO PIX ${payerName} ${devId}`.replace(/\s+/g, ' ').trim()
      });
    }
  }
  return results;
}

function inferC6PaySubType(rawType) {
  const upper = normalizeAsciiUpper(rawType);
  if (upper.includes('PIX')) return 'pix';
  if (upper.includes('DEBIT') || upper.includes('VOUCHER')) return 'debito';
  return 'credito';
}

function normalizeSingleC6PaySaleRecord(item, rowIndex, fallbackDate = '') {
  if (!item || typeof item !== 'object') return null;

  const dateRaw =
    item['transaction-date'] ||
    item.transaction_date ||
    item.sale_date ||
    item.date ||
    item['settlement-date'] ||
    item.settlement_date ||
    item.created_at ||
    fallbackDate;
  const hourRaw =
    item['transaction-hour'] ||
    item.transaction_hour ||
    item.transaction_time ||
    item.hour ||
    item.time ||
    '';

  const dt = parseCashDateTime(dateRaw, hourRaw);
  const paymentTypeRaw = String(
    item['payment-type'] || item.payment_type || item.modality || item.modalidade || item.type || 'CREDIT'
  ).trim();
  const subType = inferC6PaySubType(paymentTypeRaw);
  const category = subType === 'pix' ? 'pix' : 'cartao';

  const grossCents = Math.abs(
    parseApiDecimalAmountToCents(
      item['gross-amount'] ?? item.gross_amount ?? item.grossAmount ?? item.amount ?? item.valor_bruto
    )
  );
  if (!dt.dateStr && grossCents === 0) return null;

  const feeCents = Math.abs(
    parseApiDecimalAmountToCents(item.mdr ?? item.fee_amount ?? item.fee ?? item.taxa ?? 0)
  );
  const netExplicit =
    item['net-amount'] ?? item.net_amount ?? item.netAmount ?? item.liquid_amount ?? item.valor_liquido;
  const netCents =
    netExplicit !== undefined && netExplicit !== null && String(netExplicit).trim() !== ''
      ? Math.abs(parseApiDecimalAmountToCents(netExplicit))
      : Math.max(0, grossCents - feeCents);

  const statusRaw = String(item.status || 'APROVADA').trim();
  const statusUpper = normalizeAsciiUpper(statusRaw);
  const signal = String(item['amount-signal'] || item.amount_signal || '+').trim();
  const isRejected =
    signal === '-' ||
    /CANCEL|NEGAD|RECUSAD|ESTORN|CHARGEBACK|REFUND|FALHA/.test(statusUpper);

  const bandeira = String(
    item['brand-name'] || item.brand_name || item.brand || item.bandeira || (subType === 'pix' ? 'PIX' : '')
  ).trim();
  const nsu = String(item.nsu || item.nsu_cv || '').trim();
  const authCode = String(
    item['authorization-code'] || item.authorization_code || item.auth_code || ''
  ).trim();
  const tid = String(item.tid || item.transaction_id || item.id || '').trim();
  const terminalId = String(
    item['terminal-id'] || item.terminal_id || item.pos_id || item.id_pdc || ''
  ).trim();
  const expectedSettlementDate =
    normalizeFlexibleApiDate(
      item['expected-date'] ||
        item.expected_date ||
        item['settlement-date'] ||
        item.settlement_date ||
        ''
    ) || '';

  return {
    rowIndex,
    source: 'c6pay',
    isApproved: !isRejected && grossCents > 0,
    statusRaw: statusRaw || 'APROVADA',
    category,
    subType,
    bandeira,
    amountCents: grossCents,
    feeCents,
    netCents,
    nsu,
    authCode,
    tid,
    idPdc: terminalId,
    terminalCode: terminalId,
    expectedSettlementDate,
    dateStr: dt.dateStr,
    timeStr: dt.timeStr,
    secondsOfDay: dt.secondsOfDay,
    hasTime: dt.hasTime
  };
}

function normalizePaygoEdiPayload(ediBody, fallbackDate = '') {
  const salesRows = [];
  const chargebacks = [];
  if (!ediBody || typeof ediBody !== 'object') {
    return { salesRows, chargebacks };
  }

  const c6PayBlock = ediBody['c6-pay'] || ediBody.c6_pay || ediBody.c6Pay || ediBody;
  const directSales = Array.isArray(c6PayBlock?.sales) ? c6PayBlock.sales : [];
  const settledSales = Array.isArray(c6PayBlock?.settlements?.sales) ? c6PayBlock.settlements.sales : [];

  for (const s of [...directSales, ...settledSales]) {
    salesRows.push(s);
  }

  const ediChargebacks = Array.isArray(c6PayBlock?.settlements?.chargebacks)
    ? c6PayBlock.settlements.chargebacks
    : Array.isArray(c6PayBlock?.chargebacks)
      ? c6PayBlock.chargebacks
      : [];

  for (const cb of ediChargebacks) {
    if (!cb || typeof cb !== 'object') continue;
    const grossCents = Math.abs(parseApiDecimalAmountToCents(cb['gross-amount'] ?? cb.gross_amount ?? cb.amount));
    const netCents = Math.abs(
      parseApiDecimalAmountToCents(cb['net-amount'] ?? cb.net_amount ?? cb['gross-amount'] ?? cb.amount)
    );
    const mdrCents = Math.abs(parseApiDecimalAmountToCents(cb.mdr ?? 0));
    const dateStr =
      normalizeFlexibleApiDate(
        cb['chargeback-solicitation-date'] ||
          cb.chargeback_solicitation_date ||
          cb['settlement-date'] ||
          cb.settlement_date ||
          fallbackDate
      ) || fallbackDate;
    const settlementDate = normalizeFlexibleApiDate(cb['settlement-date'] || cb.settlement_date || '') || '';
    const originalSaleDate =
      normalizeFlexibleApiDate(cb['transaction-date'] || cb.transaction_date || cb.original_sale_date || '') || '';
    const nsu = String(cb.nsu || '').trim();
    const authCode = String(cb['authorization-code'] || cb.authorization_code || '').trim();
    const tid = String(cb.tid || '').trim();
    const bandeira = String(cb['brand-name'] || cb.brand_name || cb.bandeira || '').trim();
    const paymentType = String(cb['payment-type'] || cb.payment_type || '').trim();
    const cardNumber = String(cb['card-number'] || cb.card_number || '').trim();
    const terminalId = String(cb['terminal-id'] || cb.terminal_id || '').trim();
    const id = String(
      cb.id || tid || deterministicFitId(`CB|${dateStr}|${grossCents}|${nsu}|${authCode}`)
    ).trim();

    chargebacks.push({
      id,
      kind: 'chargeback',
      dateStr,
      settlementDate,
      originalSaleDate,
      amountCents: grossCents || netCents,
      grossCents: grossCents || netCents,
      netCents: netCents || grossCents,
      mdrCents,
      nsu,
      authCode,
      tid,
      bandeira,
      paymentType,
      cardNumber,
      terminalId,
      reasonCode: String(cb['reason-code'] || cb.reason_code || 'CHARGEBACK_EDI').trim(),
      reasonLabel: String(
        cb['reason-transaction'] || cb.reason_label || 'Contestação / Chargeback C6 Pay (PayGo EDI)'
      ).trim(),
      status: 'CHARGEBACK',
      memo: `CHARGEBACK C6 PAY ${bandeira} NSU ${nsu} AUT ${authCode}`.replace(/\s+/g, ' ').trim()
    });
  }

  const ediRefunds = Array.isArray(c6PayBlock?.settlements?.refunds)
    ? c6PayBlock.settlements.refunds
    : Array.isArray(c6PayBlock?.refunds)
      ? c6PayBlock.refunds
      : [];

  for (const rf of ediRefunds) {
    if (!rf || typeof rf !== 'object') continue;
    const grossCents = Math.abs(parseApiDecimalAmountToCents(rf['gross-amount'] ?? rf.gross_amount ?? rf.amount));
    const netCents = Math.abs(
      parseApiDecimalAmountToCents(rf['net-amount'] ?? rf.net_amount ?? rf['gross-amount'] ?? rf.amount)
    );
    const mdrCents = Math.abs(parseApiDecimalAmountToCents(rf.mdr ?? 0));
    const dateStr =
      normalizeFlexibleApiDate(
        rf['refund-solicitation-date'] ||
          rf.refund_solicitation_date ||
          rf['settlement-date'] ||
          rf.settlement_date ||
          fallbackDate
      ) || fallbackDate;
    const settlementDate = normalizeFlexibleApiDate(rf['settlement-date'] || rf.settlement_date || '') || '';
    const originalSaleDate = normalizeFlexibleApiDate(rf['transaction-date'] || rf.transaction_date || '') || '';
    const nsu = String(rf.nsu || '').trim();
    const authCode = String(rf['authorization-code'] || rf.authorization_code || '').trim();
    const tid = String(rf.tid || '').trim();
    const bandeira = String(rf['brand-name'] || rf.brand_name || rf.bandeira || '').trim();
    const id = String(rf.id || tid || deterministicFitId(`RF|${dateStr}|${grossCents}|${nsu}`)).trim();

    chargebacks.push({
      id,
      kind: 'refund',
      dateStr,
      settlementDate,
      originalSaleDate,
      amountCents: grossCents || netCents,
      grossCents: grossCents || netCents,
      netCents: netCents || grossCents,
      mdrCents,
      nsu,
      authCode,
      tid,
      bandeira,
      paymentType: String(rf['payment-type'] || rf.payment_type || '').trim(),
      cardNumber: String(rf['card-number'] || rf.card_number || '').trim(),
      terminalId: String(rf['terminal-id'] || rf.terminal_id || '').trim(),
      reasonCode: 'REFUND_EDI',
      reasonLabel: 'Cancelamento / Estorno de Venda C6 Pay (PayGo EDI)',
      status: 'CANCELAMENTO',
      memo: `CANCELAMENTO C6 PAY ${bandeira} NSU ${nsu}`.replace(/\s+/g, ' ').trim()
    });
  }

  const ediAdjusts = Array.isArray(c6PayBlock?.settlements?.adjusts) ? c6PayBlock.settlements.adjusts : [];
  for (const adj of ediAdjusts) {
    if (!adj || typeof adj !== 'object') continue;
    const signal = String(adj['amount-signal'] || adj.amount_signal || '').trim();
    const typeText = String(adj.type || '').trim();
    const reasonText = String(adj['reason-transaction'] || adj.reason || '').trim();
    const isDebitAdjust =
      signal === '-' || /DEBIT|DÉBITO|CHARGEBACK|ESTORNO/i.test(`${typeText} ${reasonText}`);
    if (!isDebitAdjust) continue;

    const amtCents = Math.abs(parseApiDecimalAmountToCents(adj.amount ?? adj['gross-amount']));
    if (amtCents <= 0) continue;
    const dateStr =
      normalizeFlexibleApiDate(adj['settlement-date'] || adj.settlement_date || fallbackDate) || fallbackDate;
    const id = String(adj.id || deterministicFitId(`ADJ|${dateStr}|${amtCents}|${reasonText}`)).trim();

    chargebacks.push({
      id,
      kind: 'debit_adjust',
      dateStr,
      settlementDate: dateStr,
      originalSaleDate: '',
      amountCents: amtCents,
      grossCents: amtCents,
      netCents: amtCents,
      mdrCents: 0,
      nsu: '',
      authCode: '',
      tid: id,
      bandeira: 'C6 PAY',
      paymentType: '',
      cardNumber: '',
      terminalId: '',
      reasonCode: 'ADJUST_DEBIT_EDI',
      reasonLabel: reasonText || 'Ajuste a Débito C6 Pay (PayGo EDI)',
      status: 'AJUSTE_DEBITO',
      memo: `AJUSTE DEBITO C6 PAY ${reasonText}`.replace(/\s+/g, ' ').trim()
    });
  }

  return { salesRows, chargebacks };
}

async function fetchOptionalPaygoEdi({
  paygoConfig,
  defaultEnvironment,
  defaultCnpj,
  dateChunks,
  paygoBaseUrlOverride = '',
  ca = undefined,
  rejectUnauthorized = true
}) {
  const hasStaticToken = Boolean(paygoConfig?.token && String(paygoConfig.token).trim());
  const hasLoginCreds = Boolean(
    paygoConfig?.email &&
      String(paygoConfig.email).trim() &&
      paygoConfig?.password &&
      String(paygoConfig.password).trim()
  );

  if (!hasStaticToken && !hasLoginCreds) {
    return {
      status: { ok: false, skipped: true, count: 0, detail: 'Credenciais PayGo EDI opcionais não informadas.' },
      salesRows: [],
      chargebacks: []
    };
  }

  const merchant = sanitizeCnpjDigits(paygoConfig?.merchantCnpj || defaultCnpj || '');
  if (!merchant) {
    return {
      status: { ok: false, skipped: true, count: 0, detail: 'CNPJ do estabelecimento ausente para consulta PayGo EDI.' },
      salesRows: [],
      chargebacks: []
    };
  }

  const paygoEnv = normalizeC6Environment(paygoConfig?.environment, defaultEnvironment);
  const baseUrl = String(paygoBaseUrlOverride || PAYGO_EDI_BASE_URLS[paygoEnv]).replace(/\/+$/, '');

  let bearerToken = hasStaticToken ? String(paygoConfig.token).trim() : '';
  if (!bearerToken && hasLoginCreds) {
    const authResp = await performMtlsRequest({
      baseUrl,
      path: '/auth/reconciliation/token',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        email: String(paygoConfig.email).trim(),
        password: String(paygoConfig.password).trim(),
        grant_type: 'password'
      }),
      ca,
      rejectUnauthorized,
      timeoutMs: 15000
    });

    if (!authResp.ok || !authResp.json?.access_token) {
      return {
        status: {
          ok: false,
          httpStatus: authResp.httpStatus,
          count: 0,
          detail: extractUpstreamErrorDetail(authResp, 'Falha ao autenticar na API PayGo EDI')
        },
        salesRows: [],
        chargebacks: []
      };
    }
    bearerToken = String(authResp.json.access_token).trim();
  }

  const allSales = [];
  const allChargebacks = [];
  let lastHttpStatus = 200;

  for (const chunk of dateChunks) {
    let page = 1;
    while (page <= MAX_PAGINATION_PAGES) {
      const path = `/reconciliation/c6pay/edi/v2/merchants/${encodeURIComponent(merchant)}/period?startDate=${chunk.startDate}&endDate=${chunk.endDate}&page=${page}&size=100`;
      const resp = await performMtlsRequest({
        baseUrl,
        path,
        method: 'GET',
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          Accept: 'application/json'
        },
        ca,
        rejectUnauthorized,
        timeoutMs: 20000
      });

      lastHttpStatus = resp.httpStatus;
      if (!resp.ok) {
        return {
          status: {
            ok: false,
            httpStatus: resp.httpStatus,
            count: allSales.length + allChargebacks.length,
            detail: extractUpstreamErrorDetail(resp, 'Falha ao consultar período na API PayGo EDI')
          },
          salesRows: allSales,
          chargebacks: allChargebacks
        };
      }

      const parsed = normalizePaygoEdiPayload(resp.json, chunk.startDate);
      allSales.push(...parsed.salesRows);
      allChargebacks.push(...parsed.chargebacks);

      const lastPage = Number(resp.json?.['last-page'] ?? resp.json?.last_page ?? 1);
      if (!lastPage || page >= lastPage) break;
      page += 1;
    }
  }

  return {
    status: {
      ok: true,
      httpStatus: lastHttpStatus,
      count: allSales.length + allChargebacks.length
    },
    salesRows: allSales,
    chargebacks: allChargebacks
  };
}

/**
 * Executa diagnóstico passo a passo de homologação C6 Bank mTLS:
 * 1. Certificado X.509 & Chave Privada
 * 2. Handshake mTLS
 * 3. Token OAuth2 & Escopos
 * 4. Endpoint de Extrato (`/v1/statement`)
 * 5. Endpoint PIX (`/v2/pix/pix`)
 * 6. Endpoint C6 Pay (`/v1/c6pay/statement/transactions`)
 */
export async function testC6BankHomologation({
  environment,
  clientId,
  clientSecret,
  certPem,
  keyPem,
  baseUrlOverride = '',
  ca = undefined,
  rejectUnauthorized = true
} = {}) {
  const steps = {
    certCheck: { ok: false, detail: 'Pendente' },
    mtlsHandshake: { ok: false, httpStatus: 0, detail: 'Pendente' },
    oauthToken: { ok: false, expiresIn: 0, scopes: [], detail: 'Pendente' },
    statementEndpoint: { ok: false, httpStatus: 0, count: 0, detail: 'Pendente' },
    pixEndpoint: { ok: false, httpStatus: 0, count: 0, detail: 'Pendente' },
    c6PayEndpoint: { ok: false, httpStatus: 0, count: 0, detail: 'Pendente' }
  };

  let certInfo = null;
  try {
    certInfo = inspectCertificatePair(certPem, keyPem);
    const expiryNote = certInfo.isExpired ? ' (ATENÇÃO: certificado expirado)' : '';
    steps.certCheck = {
      ok: !certInfo.isExpired,
      detail: `Par X.509 RSA/${certInfo.modulusLength || 'OK'} validado (${certInfo.detectedEnvironment.toUpperCase()})${certInfo.embeddedCnpj ? ` • CNPJ ${certInfo.embeddedCnpj}` : ''}${expiryNote}.`
    };
    if (certInfo.isExpired) {
      return {
        ok: false,
        environment: normalizeC6Environment(environment, certInfo.detectedEnvironment),
        certInfo,
        steps,
        message: `O certificado X.509 expirou em ${certInfo.validTo}. Gere um novo certificado no portal C6 Developers.`
      };
    }
  } catch (err) {
    steps.certCheck = {
      ok: false,
      detail: err?.message || 'Falha na validação do certificado .crt e chave .key.'
    };
    return {
      ok: false,
      environment: normalizeC6Environment(environment, 'sandbox'),
      certInfo: null,
      steps,
      message: steps.certCheck.detail
    };
  }

  const resolvedEnv = normalizeC6Environment(environment, certInfo.detectedEnvironment);
  let auth;
  try {
    auth = await authenticateC6Mtls({
      environment: resolvedEnv,
      clientId,
      clientSecret,
      certPem,
      keyPem,
      forceRefresh: true,
      baseUrlOverride,
      ca,
      rejectUnauthorized
    });
    steps.mtlsHandshake = {
      ok: true,
      httpStatus: auth.httpStatus || 200,
      detail: `Conexão mTLS estabelecida com ${auth.baseUrl}.`
    };
    steps.oauthToken = {
      ok: true,
      expiresIn: auth.expiresIn,
      scopes: auth.scopes,
      detail: `Token Bearer emitido (${auth.expiresIn}s, ${auth.scopes.length} escopos habilitados).`
    };
  } catch (err) {
    const httpStatus = Number(err?.httpStatus || 0);
    const handshakeSucceeded = httpStatus > 0;
    steps.mtlsHandshake = {
      ok: handshakeSucceeded,
      httpStatus,
      detail: handshakeSucceeded
        ? `Túnel mTLS conectado (HTTP ${httpStatus}), porém credenciais OAuth2 foram recusadas.`
        : `Falha no handshake TLS mútuo: ${err?.message || 'erro de rede/certificado'}`
    };
    steps.oauthToken = {
      ok: false,
      expiresIn: 0,
      scopes: [],
      detail: err?.message || 'Falha ao obter access_token OAuth2.'
    };
    return {
      ok: false,
      environment: resolvedEnv,
      certInfo,
      steps,
      message: steps.oauthToken.detail
    };
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const yesterdayIso = addDaysIso(todayIso, -1) || todayIso;
  const authHeaders = {
    Authorization: `Bearer ${auth.accessToken}`,
    Accept: 'application/json'
  };

  // Probe 1: Extrato Conta Corrente (/v1/statement)
  try {
    const stResp = await performMtlsRequest({
      baseUrl: auth.baseUrl,
      path: `/v1/statement?start_date=${yesterdayIso}&end_date=${todayIso}&page=1`,
      method: 'GET',
      headers: authHeaders,
      certPem,
      keyPem,
      ca,
      rejectUnauthorized,
      timeoutMs: 15000
    });
    const entries = Array.isArray(stResp.json?.entries) ? stResp.json.entries : [];
    steps.statementEndpoint = {
      ok: stResp.ok,
      httpStatus: stResp.httpStatus,
      count: entries.length,
      detail: stResp.ok
        ? `Extrato Conta Corrente acessível (HTTP ${stResp.httpStatus}, ${entries.length} lançamentos recentes).`
        : extractUpstreamErrorDetail(stResp, 'Escopo de Extrato indisponível')
    };
  } catch (err) {
    steps.statementEndpoint = {
      ok: false,
      httpStatus: 0,
      count: 0,
      detail: `Erro ao testar /v1/statement: ${err?.message || 'falha de rede'}`
    };
  }

  // Probe 2: PIX (/v2/pix/pix)
  try {
    const pixResp = await performMtlsRequest({
      baseUrl: auth.baseUrl,
      path: `/v2/pix/pix?inicio=${yesterdayIso}T00:00:00Z&fim=${todayIso}T23:59:59Z`,
      method: 'GET',
      headers: authHeaders,
      certPem,
      keyPem,
      ca,
      rejectUnauthorized,
      timeoutMs: 15000
    });
    const pixList = Array.isArray(pixResp.json?.pix) ? pixResp.json.pix : [];
    steps.pixEndpoint = {
      ok: pixResp.ok,
      httpStatus: pixResp.httpStatus,
      count: pixList.length,
      detail: pixResp.ok
        ? `API PIX Bacen acessível (HTTP ${pixResp.httpStatus}, ${pixList.length} PIX recentes).`
        : extractUpstreamErrorDetail(pixResp, 'Escopo PIX não habilitado neste token')
    };
  } catch (err) {
    steps.pixEndpoint = {
      ok: false,
      httpStatus: 0,
      count: 0,
      detail: `Erro ao testar /v2/pix/pix: ${err?.message || 'falha de rede'}`
    };
  }

  // Probe 3: C6 Pay Statement (/v1/c6pay/statement/transactions?page=1)
  try {
    const c6pResp = await performMtlsRequest({
      baseUrl: auth.baseUrl,
      path: `/v1/c6pay/statement/transactions?start_date=${yesterdayIso}&end_date=${todayIso}&page=1`,
      method: 'GET',
      headers: authHeaders,
      certPem,
      keyPem,
      ca,
      rejectUnauthorized,
      timeoutMs: 15000
    });
    const content = Array.isArray(c6pResp.json?.content) ? c6pResp.json.content : [];
    steps.c6PayEndpoint = {
      ok: c6pResp.ok,
      httpStatus: c6pResp.httpStatus,
      count: content.length,
      detail: c6pResp.ok
        ? `API C6 Pay Maquininha acessível (HTTP ${c6pResp.httpStatus}, ${content.length} vendas recentes).`
        : extractUpstreamErrorDetail(c6pResp, 'Escopo C6 Pay opcional não habilitado neste token')
    };
  } catch (err) {
    steps.c6PayEndpoint = {
      ok: false,
      httpStatus: 0,
      count: 0,
      detail: `Erro ao testar /v1/c6pay/statement/transactions: ${err?.message || 'falha de rede'}`
    };
  }

  const anyReportOk =
    steps.statementEndpoint.ok || steps.pixEndpoint.ok || steps.c6PayEndpoint.ok;
  const overallOk =
    steps.certCheck.ok && steps.mtlsHandshake.ok && steps.oauthToken.ok && anyReportOk;

  return {
    ok: overallOk,
    environment: resolvedEnv,
    certInfo,
    steps,
    message: overallOk
      ? `Homologação C6 Bank mTLS (${resolvedEnv.toUpperCase()}) validada com sucesso!`
      : 'Autenticação OAuth2 concluída, porém nenhum endpoint de relatório (Extrato/PIX/C6 Pay) respondeu com sucesso.'
  };
}

/**
 * Busca Extrato Conta Corrente, PIX, Vendas/Recebíveis C6 Pay e EDI PayGo opcional no período `[startDate, endDate]`
 * (fatiando automaticamente períodos > 29 dias), gera o OFX virtual padronizado (`<BANKID>336`) e devolve
 * `files` já parseados por `parseUploadedCashFile` + lista unificada de `chargebacks`.
 */
export async function fetchC6BankReports({
  environment,
  clientId,
  clientSecret,
  certPem,
  keyPem,
  startDate,
  endDate,
  accountId = '',
  cnpj = '',
  paygoConfig = null,
  baseUrlOverride = '',
  paygoBaseUrlOverride = '',
  ca = undefined,
  rejectUnauthorized = true
} = {}) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const normStartRaw = normalizeFlexibleApiDate(startDate || todayIso);
  const normEndRaw = normalizeFlexibleApiDate(endDate || normStartRaw);
  if (!normStartRaw || !normEndRaw) {
    throw new Error('Período inválido para sincronização C6-Rel. Informe datas reais YYYY-MM-DD ou DD/MM/YYYY.');
  }

  const normStart = normStartRaw <= normEndRaw ? normStartRaw : normEndRaw;
  const normEnd = normStartRaw <= normEndRaw ? normEndRaw : normStartRaw;
  const dateChunks = splitIsoDateRangeIntoChunks(normStart, normEnd, MAX_DATE_CHUNK_SPAN_DAYS);

  const auth = await authenticateC6Mtls({
    environment,
    clientId,
    clientSecret,
    certPem,
    keyPem,
    baseUrlOverride,
    ca,
    rejectUnauthorized
  });

  const resolvedCnpj = sanitizeCnpjDigits(cnpj || auth.certInfo?.embeddedCnpj || '');
  const authHeaders = {
    Authorization: `Bearer ${auth.accessToken}`,
    Accept: 'application/json'
  };

  const moduleStatuses = {
    statement: { ok: false, httpStatus: 0, count: 0 },
    pix: { ok: false, httpStatus: 0, count: 0 },
    c6PayTransactions: { ok: false, httpStatus: 0, count: 0 },
    c6PayReceivables: { ok: false, httpStatus: 0, count: 0 },
    paygoEdi: { ok: false, skipped: true, count: 0 }
  };

  const rawStatementEntries = [];
  const rawPixItems = [];
  const rawC6PayTransactions = [];
  const rawC6PayReceivables = [];

  // 1. Checking Account Statement (/v1/statement) paginado por janela <= 29 dias
  try {
    let stOk = true;
    let stStatus = 200;
    let stErrDetail = '';

    for (const chunk of dateChunks) {
      let page = 1;
      while (page <= MAX_PAGINATION_PAGES) {
        const resp = await performMtlsRequest({
          baseUrl: auth.baseUrl,
          path: `/v1/statement?start_date=${chunk.startDate}&end_date=${chunk.endDate}&page=${page}`,
          method: 'GET',
          headers: authHeaders,
          certPem,
          keyPem,
          ca,
          rejectUnauthorized
        });
        stStatus = resp.httpStatus;
        if (!resp.ok) {
          stOk = false;
          stErrDetail = extractUpstreamErrorDetail(resp, 'Falha ao consultar /v1/statement');
          break;
        }
        const entries =
          resp.json?.entries ||
          resp.json?.items ||
          resp.json?.content ||
          resp.json?.data ||
          (Array.isArray(resp.json) ? resp.json : []);
        if (Array.isArray(entries) && entries.length > 0) {
          rawStatementEntries.push(...entries);
        }
        const lastPage = Number(resp.json?.last_page ?? resp.json?.total_pages ?? resp.json?.lastPage ?? 0);
        if (!Array.isArray(entries) || entries.length === 0 || !lastPage || page >= lastPage) {
          break;
        }
        page += 1;
      }
      if (!stOk) break;
    }

    moduleStatuses.statement = {
      ok: stOk,
      httpStatus: stStatus,
      count: rawStatementEntries.length,
      ...(stErrDetail ? { detail: stErrDetail } : {})
    };
  } catch (err) {
    moduleStatuses.statement = {
      ok: false,
      httpStatus: 0,
      count: rawStatementEntries.length,
      detail: err?.message || 'Erro de rede em /v1/statement'
    };
  }

  // 2. PIX Recebidos (/v2/pix/pix) com paginação 0-based padrão Bacen
  try {
    let pixOk = true;
    let pixStatus = 200;
    let pixErrDetail = '';

    for (const chunk of dateChunks) {
      let pageIdx = 0;
      while (pageIdx < MAX_PAGINATION_PAGES) {
        const pageParam = pageIdx > 0 ? `&paginacao.paginaAtual=${pageIdx}` : '';
        const resp = await performMtlsRequest({
          baseUrl: auth.baseUrl,
          path: `/v2/pix/pix?inicio=${chunk.startDate}T00:00:00Z&fim=${chunk.endDate}T23:59:59Z${pageParam}`,
          method: 'GET',
          headers: authHeaders,
          certPem,
          keyPem,
          ca,
          rejectUnauthorized
        });
        pixStatus = resp.httpStatus;
        if (!resp.ok) {
          pixOk = false;
          pixErrDetail = extractUpstreamErrorDetail(resp, 'Escopo /v2/pix/pix indisponível');
          break;
        }
        const pixArr = Array.isArray(resp.json?.pix) ? resp.json.pix : [];
        if (pixArr.length > 0) {
          rawPixItems.push(...pixArr);
        }
        const totalPages = Number(resp.json?.parametros?.paginacao?.quantidadeDePaginas ?? 0);
        if (pixArr.length === 0 || !totalPages || pageIdx + 1 >= totalPages) {
          break;
        }
        pageIdx += 1;
      }
      if (!pixOk) break;
    }

    moduleStatuses.pix = {
      ok: pixOk,
      httpStatus: pixStatus,
      count: rawPixItems.length,
      ...(pixErrDetail ? { detail: pixErrDetail } : {})
    };
  } catch (err) {
    moduleStatuses.pix = {
      ok: false,
      httpStatus: 0,
      count: rawPixItems.length,
      detail: err?.message || 'Erro de rede em /v2/pix/pix'
    };
  }

  // 3. C6 Pay Transactions (/v1/c6pay/statement/transactions?page=1)
  try {
    let txOk = true;
    let txStatus = 200;
    let txErrDetail = '';

    for (const chunk of dateChunks) {
      let page = 1;
      while (page <= MAX_PAGINATION_PAGES) {
        const resp = await performMtlsRequest({
          baseUrl: auth.baseUrl,
          path: `/v1/c6pay/statement/transactions?start_date=${chunk.startDate}&end_date=${chunk.endDate}&page=${page}`,
          method: 'GET',
          headers: authHeaders,
          certPem,
          keyPem,
          ca,
          rejectUnauthorized
        });
        txStatus = resp.httpStatus;
        if (!resp.ok) {
          txOk = false;
          txErrDetail = extractUpstreamErrorDetail(resp, 'Escopo /v1/c6pay/statement/transactions indisponível');
          break;
        }
        const content =
          resp.json?.content ||
          resp.json?.transactions ||
          resp.json?.entries ||
          resp.json?.data ||
          [];
        if (Array.isArray(content) && content.length > 0) {
          rawC6PayTransactions.push(...content);
        }
        const lastPage = Number(resp.json?.last_page ?? resp.json?.total_pages ?? 0);
        if (!Array.isArray(content) || content.length === 0 || !lastPage || page >= lastPage) {
          break;
        }
        page += 1;
      }
      if (!txOk) break;
    }

    moduleStatuses.c6PayTransactions = {
      ok: txOk,
      httpStatus: txStatus,
      count: rawC6PayTransactions.length,
      ...(txErrDetail ? { detail: txErrDetail } : {})
    };
  } catch (err) {
    moduleStatuses.c6PayTransactions = {
      ok: false,
      httpStatus: 0,
      count: rawC6PayTransactions.length,
      detail: err?.message || 'Erro de rede em /v1/c6pay/statement/transactions'
    };
  }

  // 4. C6 Pay Receivables (/v1/c6pay/statement/receivables?page=1)
  try {
    let recOk = true;
    let recStatus = 200;
    let recErrDetail = '';

    for (const chunk of dateChunks) {
      let page = 1;
      while (page <= MAX_PAGINATION_PAGES) {
        const resp = await performMtlsRequest({
          baseUrl: auth.baseUrl,
          path: `/v1/c6pay/statement/receivables?start_date=${chunk.startDate}&end_date=${chunk.endDate}&page=${page}`,
          method: 'GET',
          headers: authHeaders,
          certPem,
          keyPem,
          ca,
          rejectUnauthorized
        });
        recStatus = resp.httpStatus;
        if (!resp.ok) {
          recOk = false;
          recErrDetail = extractUpstreamErrorDetail(resp, 'Escopo /v1/c6pay/statement/receivables indisponível');
          break;
        }
        const content = resp.json?.content || resp.json?.receivables || resp.json?.entries || [];
        if (Array.isArray(content) && content.length > 0) {
          rawC6PayReceivables.push(...content);
        }
        const lastPage = Number(resp.json?.last_page ?? resp.json?.total_pages ?? 0);
        if (!Array.isArray(content) || content.length === 0 || !lastPage || page >= lastPage) {
          break;
        }
        page += 1;
      }
      if (!recOk) break;
    }

    moduleStatuses.c6PayReceivables = {
      ok: recOk,
      httpStatus: recStatus,
      count: rawC6PayReceivables.length,
      ...(recErrDetail ? { detail: recErrDetail } : {})
    };
  } catch (err) {
    moduleStatuses.c6PayReceivables = {
      ok: false,
      httpStatus: 0,
      count: rawC6PayReceivables.length,
      detail: err?.message || 'Erro de rede em /v1/c6pay/statement/receivables'
    };
  }

  // 5. PayGo EDI opcional
  const paygoResult = await fetchOptionalPaygoEdi({
    paygoConfig,
    defaultEnvironment: auth.environment,
    defaultCnpj: resolvedCnpj,
    dateChunks,
    paygoBaseUrlOverride,
    ca,
    rejectUnauthorized
  });
  moduleStatuses.paygoEdi = paygoResult.status;

  // 6. Construção e parse do OFX Virtual (<BANKID>336, <ORG>BANCO C6 S.A.)
  const { virtualOfxText, detectedStatementChargebacks } = buildC6VirtualOfxText({
    statementEntries: rawStatementEntries,
    pixItems: rawPixItems,
    startDate: normStart,
    endDate: normEnd,
    accountId,
    cnpj: resolvedCnpj
  });

  const ofxFileName = `C6Bank_API_Extrato_${normStart}_a_${normEnd}.ofx`;
  const parsedOfxFile = await parseUploadedCashFile({
    fileName: ofxFileName,
    textContent: virtualOfxText
  });

  // 7. Consolidação de vendas C6 Pay / PayGo EDI + Chargebacks sem duplicatas
  const combinedRawSales = [...rawC6PayTransactions, ...paygoResult.salesRows];
  const c6PayRows = [];
  const seenSaleKeys = new Set();

  for (let i = 0; i < combinedRawSales.length; i++) {
    const row = normalizeSingleC6PaySaleRecord(combinedRawSales[i], c6PayRows.length + 1, normStart);
    if (!row) continue;
    const dedupKey = row.tid
      ? `tid:${row.tid}`
      : row.nsu
        ? `nsu:${row.nsu}|${row.dateStr}|${row.amountCents}`
        : `idx:${i}|${row.dateStr}|${row.timeStr}|${row.amountCents}`;
    if (seenSaleKeys.has(dedupKey)) continue;
    seenSaleKeys.add(dedupKey);
    c6PayRows.push(row);
  }

  const pixChargebacks = extractPixReturnChargebacks(rawPixItems, normStart);
  const chargebacks = [];
  const seenCbIds = new Set();
  for (const cb of [...paygoResult.chargebacks, ...pixChargebacks, ...detectedStatementChargebacks]) {
    if (!cb || !cb.id) continue;
    if (seenCbIds.has(cb.id)) continue;
    seenCbIds.add(cb.id);
    chargebacks.push(cb);
  }

  const files = [parsedOfxFile];
  if (c6PayRows.length > 0) {
    const distinctDates = new Set(c6PayRows.map((r) => r.dateStr).filter(Boolean));
    const sortedDates = [...distinctDates].sort();
    files.push({
      fileName: `C6Pay_API_Vendas_${normStart}_a_${normEnd}.json`,
      fileType: 'adquirente_c6pay',
      status: 'ok',
      periodStart: sortedDates[0] || normStart,
      periodEnd: sortedDates[sortedDates.length - 1] || normEnd,
      warnings: [],
      rows: c6PayRows,
      summary: {
        sourceOrigin: 'c6_bank_api',
        totalRows: c6PayRows.length,
        approvedRows: c6PayRows.filter((r) => r.isApproved).length,
        deniedRows: c6PayRows.filter((r) => !r.isApproved).length,
        distinctDatesCount: distinctDates.size,
        isSingleDayVirada: distinctDates.size <= 1,
        isSummaryReport: false,
        ediChargebacks: chargebacks
      }
    });
  }

  const syncedAt = new Date().toISOString();

  return {
    ok: true,
    environment: auth.environment,
    syncedAt,
    startDate: normStart,
    endDate: normEnd,
    certInfo: auth.certInfo,
    virtualOfxText,
    files,
    chargebacks,
    stats: {
      statementRows: rawStatementEntries.length,
      pixRows: rawPixItems.length,
      c6PayRows: c6PayRows.length,
      chargebacksCount: chargebacks.length
    },
    moduleStatuses
  };
}
