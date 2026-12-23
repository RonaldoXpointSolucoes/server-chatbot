/**
 * Conversor Resiliente de Pagamento para Pedidos Pix Não Pagos (`Status = 1`) no GastroFood
 * (`gastrofood-payment-switch.js`)
 *
 * Resolve o incidente real da Vanessa (Pedido `#14486`, `Status = 1`, `Pix Online` não pago):
 * - Inspeciona ao vivo o estado real do `BnPedido` + `ListaPedidoPagamento` no XData/GastroFood.
 * - Decodifica streams binários `ClienteJson` e `EnderecoJson` (UTF-16LE com/sem BOM `FF FE` ou UTF-8)
 *   e reconstrói `{ jsOrder }` completo a partir do ERP caso `order_payload` não esteja em cache/banco.
 * - Converte `Pix Online` pendente (`Status = 1`) para `Cartao Credito`, `Debito com Maquininha` ou `Dinheiro`:
 *   • Tier 1 (Primário): Atualização In-Place preservando o mesmo `CdPedido` (`PATCH BnPedidoPagamento` ->
 *     `PATCH BnPedido { Status: 2 }` -> `POST PedidoService/EnviarPedidoParaSocket` + Verificação Estrita).
 *   • Tier 2 (Fallback Automático): Se o Tier 1 falhar HTTP/verificação ou o pedido estiver `Status = 9`,
 *     lança pedido substituto via `POST PedidoCardapioService/FinalizeOrder` com o pagamento offline,
 *     valida `Status >= 2`, cancela o pedido antigo (`Status = 9`) em best-effort e marca o link Pix como `SUPERSEDED`.
 */

import crypto from 'node:crypto';
import {
  cleanGastrofoodUuid,
  normalizeGastrofoodPhone,
  normalizeGastrofoodPaymentMethod,
  parseGastrofoodBrtDateMs,
  resolveGastrofoodOrderNumberFromUuid,
  getPendingGastrofoodPixOrder,
  clearPendingGastrofoodPixOrder,
  recordSubmittedGastrofoodOrder,
  buildGastrofoodOrderFingerprint,
  getVerifiedGastrofoodCustomer,
  fetchGastrofoodCustomerWithAddresses,
  evaluatePreOrderCartGuard,
  withGastrofoodOrderLock
} from './gastrofood-order-firewall.js';
import {
  normalizeSearchText,
  toSafeGastrofoodNumber,
  buildOfficialCustumerObject,
  sanitizeOfficialGastrofoodFinalizePayload,
  ZERO_UUID
} from './gastrofood-menu-helper.js';
import {
  findPendingPixLinksForConversation,
  markPixPaymentLinksStatus
} from '../pix/pix-link-service.js';
import { updateOrderPaymentInCustomerProfile } from './contact-profile-memory.js';

const DEFAULT_GASTROFOOD_TOKEN =
  'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpYXQiOjE1OTgyNzA4NTksImV4cCI6MTg5MzQxMzI1OX0.mhHkRKeJgvfHmKDe4cZFKLAJKUBVplIlB5GJVBMkjQw';
const DEFAULT_NUVEM_BASE_URL = 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem';
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

function buildAuthHeader(token) {
  const t = String(token || DEFAULT_GASTROFOOD_TOKEN).trim();
  return t.toLowerCase().startsWith('bearer ') ? t : `Bearer ${t}`;
}

function resolveGastrofoodNuvemConfig({
  companySettings = {},
  baseUrl = '',
  jwtToken = '',
  estabGuid = ''
} = {}) {
  let resolvedBaseUrl = '';
  const explicitBase = String(baseUrl || '').trim();
  if (explicitBase) {
    resolvedBaseUrl = explicitBase
      .replace(/\/PedidoCardapioService(?:\/.*)?$/i, '')
      .replace(/\/PedidoService(?:\/.*)?$/i, '')
      .replace(/\/BnPedido(?:\(.*|\/.*|\?.*)?$/i, '')
      .replace(/\/+$/, '');
  }

  if (!resolvedBaseUrl) {
    const urlCandidates = [
      companySettings?.pedido_json_url,
      companySettings?.status_pedido_json_url,
      companySettings?.pagamento_pix_json_url,
      companySettings?.cliente_json_url
    ].filter(Boolean);

    for (const rawUrl of urlCandidates) {
      const strUrl = String(rawUrl).trim();
      const nuvemIdx = strUrl.toLowerCase().indexOf('/v6/server/nuvem');
      if (nuvemIdx > 0) {
        resolvedBaseUrl = strUrl.slice(0, nuvemIdx + '/v6/server/nuvem'.length);
        break;
      }
      try {
        const parsed = new URL(strUrl);
        if (parsed.origin && parsed.origin !== 'null') {
          resolvedBaseUrl = `${parsed.origin}/v6/server/nuvem`;
          break;
        }
      } catch {
        // Ignore malformed URL candidate
      }
    }
  }

  if (!resolvedBaseUrl) {
    resolvedBaseUrl = DEFAULT_NUVEM_BASE_URL;
  }

  const resolvedToken = buildAuthHeader(
    jwtToken ||
      companySettings?.pedido_json_token ||
      companySettings?.status_pedido_json_token ||
      companySettings?.pagamento_pix_json_token ||
      DEFAULT_GASTROFOOD_TOKEN
  );

  const resolvedEstabGuid = cleanGastrofoodUuid(
    estabGuid || companySettings?.gfood_store_id || ''
  );

  return {
    baseUrl: resolvedBaseUrl.replace(/\/+$/, ''),
    jwtToken: resolvedToken,
    estabGuid: resolvedEstabGuid
  };
}

function mapGastrofoodStatusLabel(statusNum) {
  const s = Number(statusNum);
  if (s === 1) return 'AGUARDANDO_PAGAMENTO_PIX_ONLINE';
  if (s === 2) return 'LIBERADO_PARA_INTEGRACAO_PDV';
  if (s === 9) return 'CANCELADO_OU_EXPIRADO';
  if (s >= 3 && s !== 9) return 'INTEGRADO_NO_PDV';
  return 'DESCONHECIDO';
}

function swapUtf16BytePairs(buf) {
  const evenLen = buf.length - (buf.length % 2);
  const out = Buffer.allocUnsafe(evenLen);
  for (let i = 0; i < evenLen; i += 2) {
    out[i] = buf[i + 1];
    out[i + 1] = buf[i];
  }
  return out;
}

/**
 * Decodes GastroFood `/BnPedido(<id>)/ClienteJson` and `/BnPedido(<id>)/EnderecoJson` payloads,
 * safely handling UTF-16LE (with `FF FE` BOM or raw alternating `\x00` bytes as returned by Delphi XData),
 * UTF-16BE (`FE FF`), and standard UTF-8 Buffers, ArrayBuffers, Uint8Arrays, or strings.
 */
export function decodeGastrofoodStreamJson(bufferOrText) {
  if (bufferOrText === null || bufferOrText === undefined) return null;

  if (
    typeof bufferOrText === 'object' &&
    !Buffer.isBuffer(bufferOrText) &&
    !(bufferOrText instanceof ArrayBuffer) &&
    !ArrayBuffer.isView(bufferOrText)
  ) {
    return bufferOrText;
  }

  let decodedText = '';

  if (
    Buffer.isBuffer(bufferOrText) ||
    bufferOrText instanceof ArrayBuffer ||
    ArrayBuffer.isView(bufferOrText)
  ) {
    const buf = Buffer.isBuffer(bufferOrText)
      ? bufferOrText
      : ArrayBuffer.isView(bufferOrText)
        ? Buffer.from(bufferOrText.buffer, bufferOrText.byteOffset, bufferOrText.byteLength)
        : Buffer.from(bufferOrText);

    if (buf.length === 0) return null;

    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      decodedText = buf.subarray(2).toString('utf16le');
    } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
      decodedText = swapUtf16BytePairs(buf.subarray(2)).toString('utf16le');
    } else if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      decodedText = buf.subarray(3).toString('utf8');
    } else {
      const sampleLen = Math.min(buf.length - (buf.length % 2), 64);
      const samplePairs = Math.floor(sampleLen / 2);
      let oddNulls = 0;
      let evenNulls = 0;
      for (let i = 0; i < sampleLen; i += 2) {
        if (buf[i] === 0x00) evenNulls++;
        if (buf[i + 1] === 0x00) oddNulls++;
      }

      if (samplePairs >= 2 && oddNulls >= Math.ceil(samplePairs * 0.6) && evenNulls === 0) {
        decodedText = buf.toString('utf16le');
      } else if (samplePairs >= 2 && evenNulls >= Math.ceil(samplePairs * 0.6) && oddNulls === 0) {
        decodedText = swapUtf16BytePairs(buf).toString('utf16le');
      } else {
        decodedText = buf.toString('utf8');
      }
    }
  } else if (typeof bufferOrText === 'string') {
    let rawStr = bufferOrText;
    if (rawStr.includes('\u0000')) {
      // Check if string represents raw UTF-16LE bytes misread as Latin-1 / single-byte string
      let allSingleByte = true;
      for (let i = 0; i < Math.min(rawStr.length, 256); i++) {
        if (rawStr.charCodeAt(i) > 0xff) {
          allSingleByte = false;
          break;
        }
      }
      if (allSingleByte && rawStr.length >= 4 && rawStr.charCodeAt(1) === 0) {
        decodedText = Buffer.from(rawStr, 'latin1').toString('utf16le');
      } else {
        decodedText = rawStr.replace(/\u0000/g, '');
      }
    } else {
      decodedText = rawStr;
    }
  } else {
    return null;
  }

  const cleaned = decodedText
    .replace(/^\uFEFF/, '')
    .replace(/\u0000+$/g, '')
    .trim();

  if (!cleaned) return null;

  try {
    const parsed = JSON.parse(cleaned);
    if (typeof parsed === 'string') {
      try {
        return JSON.parse(parsed);
      } catch {
        return null;
      }
    }
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    // Secondary recovery if embedded nulls remained inside a valid JSON string
    if (cleaned.includes('\u0000')) {
      try {
        const stripped = cleaned.replace(/\u0000/g, '').trim();
        const parsed = JSON.parse(stripped);
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function fetchStreamAndDecodeJson(url, headers, fetchImpl) {
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000)
    });
    if (!res || !res.ok) return null;
    if (typeof res.arrayBuffer === 'function') {
      const ab = await res.arrayBuffer();
      return decodeGastrofoodStreamJson(Buffer.from(ab));
    }
    if (typeof res.text === 'function') {
      const txt = await res.text();
      return decodeGastrofoodStreamJson(txt);
    }
    if (typeof res.json === 'function') {
      return await res.json();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Inspects the live status and payment rows of an order directly in GastroFood XData (`BnPedido` + `ListaPedidoPagamento`).
 */
export async function inspectLiveGastrofoodOrderStatus({
  companySettings = {},
  baseUrl = '',
  jwtToken = '',
  estabGuid = '',
  orderId = null,
  orderNumber = null,
  clientGuid = null,
  fetchImpl = globalThis.fetch
} = {}) {
  const resolved = resolveGastrofoodNuvemConfig({
    companySettings,
    baseUrl,
    jwtToken,
    estabGuid
  });

  let cleanOrderId = cleanGastrofoodUuid(orderId || '');
  let cleanOrderNumber = '';

  if (!cleanOrderId && orderId !== null && orderId !== undefined) {
    const candidateNum = String(orderId).replace(/[{}#\s]/g, '').trim();
    if (/^\d+$/.test(candidateNum)) {
      cleanOrderNumber = candidateNum;
    }
  }

  if (orderNumber !== null && orderNumber !== undefined && String(orderNumber).trim() !== '') {
    const uuidFromNumber = cleanGastrofoodUuid(orderNumber);
    if (uuidFromNumber && !cleanOrderId) {
      cleanOrderId = uuidFromNumber;
    } else if (!uuidFromNumber) {
      cleanOrderNumber = String(orderNumber).replace(/[{}#\s]/g, '').trim();
    }
  }

  const cleanClientGuid = cleanGastrofoodUuid(clientGuid || '');

  if (!cleanOrderId && !cleanOrderNumber && !cleanClientGuid) {
    return {
      ok: false,
      found: false,
      errorCode: 'MISSING_ORDER_IDENTIFIER',
      orderId: null,
      orderNumber: null,
      status: null,
      statusLabel: 'DESCONHECIDO',
      isUnpaidPixWaitingGateway: false,
      isIntegratedInPdv: false,
      isCancelled: false,
      orderTotal: 0,
      payments: [],
      rawOrder: null
    };
  }

  const headers = {
    Authorization: resolved.jwtToken,
    Accept: 'application/json'
  };

  let rawOrder = null;

  try {
    if (cleanOrderId) {
      const res = await fetchImpl(`${resolved.baseUrl}/BnPedido(${cleanOrderId})`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(10000)
      });

      if (res.status === 404) {
        if (!cleanOrderNumber) {
          return {
            ok: true,
            found: false,
            orderId: cleanOrderId,
            orderNumber: null,
            status: null,
            statusLabel: 'NAO_ENCONTRADO',
            isUnpaidPixWaitingGateway: false,
            isIntegratedInPdv: false,
            isCancelled: false,
            orderTotal: 0,
            payments: [],
            rawOrder: null
          };
        }
      } else if (!res.ok) {
        return {
          ok: false,
          found: false,
          httpStatus: res.status,
          errorCode: `HTTP_${res.status}`,
          orderId: cleanOrderId,
          orderNumber: cleanOrderNumber || null,
          status: null,
          statusLabel: 'ERRO_HTTP',
          isUnpaidPixWaitingGateway: false,
          isIntegratedInPdv: false,
          isCancelled: false,
          orderTotal: 0,
          payments: [],
          rawOrder: null
        };
      } else {
        const json = await res.json().catch(() => null);
        const unwrapped = json?.data || json;
        rawOrder = Array.isArray(unwrapped?.value) ? (unwrapped.value[0] || null) : unwrapped;
      }
    }

    if (!rawOrder && cleanOrderNumber) {
      const numClause = /^\d+$/.test(cleanOrderNumber)
        ? `CdPedido eq ${Number(cleanOrderNumber)}`
        : `CdPedido eq '${cleanOrderNumber.replace(/'/g, "''")}'`;
      const filterExpr = resolved.estabGuid
        ? `FkUsuarioEstab eq ${resolved.estabGuid} and ${numClause}`
        : numClause;
      const filterUrl =
        `${resolved.baseUrl}/BnPedido?$filter=${encodeURIComponent(filterExpr)}` +
        `&$orderby=${encodeURIComponent('DataHora desc')}&$top=3`;

      const res = await fetchImpl(filterUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(10000)
      });
      if (!res.ok) {
        return {
          ok: false,
          found: false,
          httpStatus: res.status,
          errorCode: `HTTP_${res.status}`,
          orderId: cleanOrderId || null,
          orderNumber: cleanOrderNumber,
          status: null,
          statusLabel: 'ERRO_HTTP',
          isUnpaidPixWaitingGateway: false,
          isIntegratedInPdv: false,
          isCancelled: false,
          orderTotal: 0,
          payments: [],
          rawOrder: null
        };
      }
      const json = await res.json().catch(() => ({}));
      const rows = Array.isArray(json?.value) ? json.value : (Array.isArray(json) ? json : []);
      rawOrder = rows[0] || null;
    }

    if (!rawOrder && cleanClientGuid) {
      const filterExpr = resolved.estabGuid
        ? `FkUsuarioEstab eq ${resolved.estabGuid} and FkUsuarioCliente eq ${cleanClientGuid}`
        : `FkUsuarioCliente eq ${cleanClientGuid}`;
      const filterUrl =
        `${resolved.baseUrl}/BnPedido?$filter=${encodeURIComponent(filterExpr)}` +
        `&$orderby=${encodeURIComponent('DataHora desc')}&$top=3`;

      const res = await fetchImpl(filterUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(10000)
      });
      if (!res.ok) {
        return {
          ok: false,
          found: false,
          httpStatus: res.status,
          errorCode: `HTTP_${res.status}`,
          orderId: null,
          orderNumber: null,
          status: null,
          statusLabel: 'ERRO_HTTP',
          isUnpaidPixWaitingGateway: false,
          isIntegratedInPdv: false,
          isCancelled: false,
          orderTotal: 0,
          payments: [],
          rawOrder: null
        };
      }
      const json = await res.json().catch(() => ({}));
      const rows = Array.isArray(json?.value) ? json.value : (Array.isArray(json) ? json : []);
      rawOrder = rows.find((r) => Number(r?.Status) === 1) || rows[0] || null;
    }
  } catch (err) {
    return {
      ok: false,
      found: false,
      errorCode: 'NETWORK_ERROR',
      error: err?.message || String(err),
      orderId: cleanOrderId || null,
      orderNumber: cleanOrderNumber || null,
      status: null,
      statusLabel: 'ERRO_REDE',
      isUnpaidPixWaitingGateway: false,
      isIntegratedInPdv: false,
      isCancelled: false,
      orderTotal: 0,
      payments: [],
      rawOrder: null
    };
  }

  if (!rawOrder || typeof rawOrder !== 'object') {
    return {
      ok: true,
      found: false,
      orderId: cleanOrderId || null,
      orderNumber: cleanOrderNumber || null,
      status: null,
      statusLabel: 'NAO_ENCONTRADO',
      isUnpaidPixWaitingGateway: false,
      isIntegratedInPdv: false,
      isCancelled: false,
      orderTotal: 0,
      payments: [],
      rawOrder: null
    };
  }

  const resolvedOrderId =
    cleanGastrofoodUuid(rawOrder.PedidoId || rawOrder.IdPedido || rawOrder.id || cleanOrderId) ||
    cleanOrderId ||
    null;
  const resolvedOrderNumber =
    rawOrder.CdPedido !== undefined && rawOrder.CdPedido !== null && String(rawOrder.CdPedido).trim() !== ''
      ? String(rawOrder.CdPedido).trim()
      : (cleanOrderNumber || null);
  const status = Number(rawOrder.Status ?? rawOrder.status ?? 0);

  let payments = Array.isArray(rawOrder.ListaPedidoPagamento) ? rawOrder.ListaPedidoPagamento : [];
  if (payments.length === 0 && resolvedOrderId) {
    try {
      const pagRes = await fetchImpl(
        `${resolved.baseUrl}/BnPedido(${resolvedOrderId})/ListaPedidoPagamento`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(8000)
        }
      );
      if (pagRes && pagRes.ok) {
        const pagJson = await pagRes.json().catch(() => ({}));
        payments = Array.isArray(pagJson?.value)
          ? pagJson.value
          : (Array.isArray(pagJson) ? pagJson : []);
      }
    } catch {
      // Proceed with fallback order total computation from BnPedido fields
    }
  }

  const paymentsSum = payments.reduce((sum, p) => sum + (Number(p?.Valor || 0) || 0), 0);
  const computedFromHeader = Number(
    Math.max(
      0,
      Number(rawOrder.SubTotal || 0) +
        Number(rawOrder.TxServico ?? rawOrder.TxEntrega ?? 0) -
        Number(rawOrder.Desconto || 0) +
        Number(rawOrder.Acrescimo || 0)
    ).toFixed(2)
  );
  const orderTotal = paymentsSum > 0 ? Number(paymentsSum.toFixed(2)) : computedFromHeader;

  return {
    ok: true,
    found: true,
    orderId: resolvedOrderId,
    orderNumber: resolvedOrderNumber,
    status,
    statusLabel: mapGastrofoodStatusLabel(status),
    isUnpaidPixWaitingGateway: status === 1,
    isIntegratedInPdv: status >= 2 && status !== 9,
    isCancelled: status === 9,
    orderTotal,
    payments,
    rawOrder
  };
}

/**
 * Reconstructs a Spec #4 `{ jsOrder }` payload directly from live GastroFood ERP resources:
 * - `/BnPedido(<id>)`
 * - `/BnPedido(<id>)/ClienteJson` (UTF-16LE / UTF-8 stream)
 * - `/BnPedido(<id>)/EnderecoJson` (UTF-16LE / UTF-8 stream)
 * - `/BnPedido(<id>)/ListaPedidoItem` + `/BnPedidoItem(<itemId>)/ListaItemCustomizado`
 */
export async function reconstructJsOrderFromLiveGastrofood({
  baseUrl = '',
  jwtToken = '',
  companySettings = {},
  estabGuid = '',
  orderId,
  rawOrder = null,
  fetchImpl = globalThis.fetch
} = {}) {
  const cleanId = cleanGastrofoodUuid(orderId || rawOrder?.PedidoId || rawOrder?.IdPedido || '');
  if (!cleanId) {
    return { ok: false, errorCode: 'MISSING_ORDER_ID', jsOrder: null };
  }

  const resolved = resolveGastrofoodNuvemConfig({
    companySettings,
    baseUrl,
    jwtToken,
    estabGuid
  });

  const headers = {
    Authorization: resolved.jwtToken,
    Accept: 'application/json'
  };

  let orderHeader = rawOrder;
  if (!orderHeader || typeof orderHeader !== 'object') {
    try {
      const ordRes = await fetchImpl(`${resolved.baseUrl}/BnPedido(${cleanId})`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000)
      });
      if (!ordRes || !ordRes.ok) {
        return {
          ok: false,
          errorCode: `ORDER_HEADER_HTTP_${ordRes?.status || 'ERR'}`,
          jsOrder: null
        };
      }
      orderHeader = await ordRes.json();
    } catch (err) {
      return {
        ok: false,
        errorCode: 'ORDER_HEADER_NETWORK_ERROR',
        error: err?.message || String(err),
        jsOrder: null
      };
    }
  }

  const moduleNum = Number(orderHeader?.Modulo ?? orderHeader?.module ?? 1) === 2 ? 2 : 1;

  const [clienteStreamObj, enderecoStreamObj, itemsRes] = await Promise.all([
    fetchStreamAndDecodeJson(`${resolved.baseUrl}/BnPedido(${cleanId})/ClienteJson`, headers, fetchImpl),
    moduleNum === 1
      ? fetchStreamAndDecodeJson(`${resolved.baseUrl}/BnPedido(${cleanId})/EnderecoJson`, headers, fetchImpl)
      : Promise.resolve(null),
    fetchImpl(`${resolved.baseUrl}/BnPedido(${cleanId})/ListaPedidoItem`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000)
    }).catch(() => null)
  ]);

  if (!itemsRes || !itemsRes.ok) {
    return {
      ok: false,
      errorCode: `ORDER_ITEMS_HTTP_${itemsRes?.status || 'ERR'}`,
      jsOrder: null
    };
  }

  const itemsJson = await itemsRes.json().catch(() => ({}));
  const rawItems = Array.isArray(itemsJson?.value)
    ? itemsJson.value
    : (Array.isArray(itemsJson) ? itemsJson : []);

  if (rawItems.length === 0) {
    return {
      ok: false,
      errorCode: 'EMPTY_LIVE_ORDER_ITEMS',
      jsOrder: null
    };
  }

  const enrichedRawItems = await Promise.all(
    rawItems.map(async (it) => {
      if (Array.isArray(it?.ListaItemCustomizado)) {
        return { raw: it, rawCustoms: it.ListaItemCustomizado };
      }
      const idPedidoItem = cleanGastrofoodUuid(it?.IdPedidoItem || it?.idPedidoItem || '');
      if (!idPedidoItem) {
        return { raw: it, rawCustoms: [] };
      }
      try {
        const custRes = await fetchImpl(
          `${resolved.baseUrl}/BnPedidoItem(${idPedidoItem})/ListaItemCustomizado`,
          {
            method: 'GET',
            headers,
            signal: AbortSignal.timeout(6000)
          }
        );
        if (custRes && custRes.ok) {
          const cj = await custRes.json().catch(() => ({}));
          const rawCustoms = Array.isArray(cj?.value) ? cj.value : (Array.isArray(cj) ? cj : []);
          return { raw: it, rawCustoms };
        }
      } catch {
        // Fallback to empty customs on transient sub-resource error
      }
      return { raw: it, rawCustoms: [] };
    })
  );

  const headerSubTotal = Number(toSafeGastrofoodNumber(orderHeader?.SubTotal, 0).toFixed(2));
  let sumAssumingValorIncludesAddons = 0;
  let sumAssumingValorExcludesAddons = 0;

  const tempMapped = enrichedRawItems.map(({ raw: it, rawCustoms }) => {
    const qty = Math.max(1, Number(toSafeGastrofoodNumber(it?.Quantidade ?? it?.amount, 1)) || 1);
    const rawValor = Number(toSafeGastrofoodNumber(it?.Valor ?? it?.price, 0).toFixed(2));
    const itemsCuston = rawCustoms.map((c) => {
      const custProdId = cleanGastrofoodUuid(c?.FkProduto || c?.IdProduto || '');
      const custStepId = cleanGastrofoodUuid(c?.FkPasso || c?.fkPasso || '') || ZERO_UUID;
      const custAmt = Math.max(1, Number(toSafeGastrofoodNumber(c?.Quantidade ?? c?.amount, 1)) || 1);
      const custPrice = Number(toSafeGastrofoodNumber(c?.Valor ?? c?.price, 0).toFixed(2));
      const numPasso = Number(toSafeGastrofoodNumber(c?.NumeroPasso ?? c?.numberPasso, 1)) || 1;
      const rawTypeCalc = Number(toSafeGastrofoodNumber(c?.TipoCalcCustom ?? c?.typeCalc, 0));
      const typeCalc = [0, 1, 2].includes(rawTypeCalc) ? rawTypeCalc : 0;
      const code = String(c?.Codigo ?? c?.code ?? '0').trim().slice(0, 20) || '0';
      const codePdv = String(c?.CodigoPdv ?? c?.codePdv ?? code ?? 'C').trim().slice(0, 20) || 'C';

      return {
        ...(custProdId ? { id: custProdId } : {}),
        idBag: crypto.randomUUID(),
        code,
        codePdv,
        name: String(c?.Descricao ?? c?.name ?? 'Opcao').trim().slice(0, 60),
        amount: custAmt,
        price: custPrice,
        numberPasso: numPasso,
        typeCalc,
        fkPasso: custStepId
      };
    });

    const addonSum = itemsCuston.reduce((acc, c) => acc + c.price * c.amount, 0);
    sumAssumingValorIncludesAddons += rawValor * qty;
    sumAssumingValorExcludesAddons += (rawValor + addonSum) * qty;

    return { it, qty, rawValor, addonSum, itemsCuston };
  });

  const valorAlreadyIncludesAddons =
    headerSubTotal <= 0 ||
    Math.abs(sumAssumingValorIncludesAddons - headerSubTotal) <= 0.05 ||
    Math.abs(sumAssumingValorExcludesAddons - headerSubTotal) > 0.05;

  const reconstructedItems = tempMapped.map(({ it, qty, rawValor, addonSum, itemsCuston }) => {
    const unitPrice = valorAlreadyIncludesAddons
      ? rawValor
      : Number((rawValor + addonSum).toFixed(2));
    const prodUuid = cleanGastrofoodUuid(it?.FkProduto || it?.IdProduto || it?.id || '');
    const code = String(it?.Codigo ?? it?.code ?? '1').trim().slice(0, 20) || '1';
    const codePdv = String(it?.CodigoPdv ?? it?.codePdv ?? code ?? '0').trim().slice(0, 20) || '0';
    const rawUnit = String(it?.TipoUnitario ?? it?.unitary ?? 'UN').trim().toUpperCase().slice(0, 2);

    return {
      ...(prodUuid ? { id: prodUuid } : {}),
      idBag: crypto.randomUUID(),
      code,
      codePdv,
      name: String(it?.Descricao ?? it?.name ?? 'Item').trim().slice(0, 100),
      amount: qty,
      unitary: rawUnit || 'UN',
      price: unitPrice,
      complement: String(it?.Complemento ?? it?.complement ?? '').trim().slice(0, 200),
      generatesPoints: Boolean(it?.GeraPontos === true || it?.generatesPoints === true),
      imgProd: String(it?.Imagem ?? it?.imgProd ?? '').trim(),
      itemsCuston
    };
  });

  const subTotal = Number(
    reconstructedItems.reduce((acc, item) => acc + item.amount * item.price, 0).toFixed(2)
  );
  const txDelivery =
    moduleNum === 2
      ? 0
      : Number(
          Math.max(
            0,
            toSafeGastrofoodNumber(orderHeader?.TxServico ?? orderHeader?.TxEntrega, 0)
          ).toFixed(2)
        );
  const discount = Number(Math.max(0, toSafeGastrofoodNumber(orderHeader?.Desconto, 0)).toFixed(2));
  const netTotal = Number(Math.max(0, subTotal + txDelivery - discount).toFixed(2));

  const fkStore =
    resolved.estabGuid ||
    cleanGastrofoodUuid(orderHeader?.FkUsuarioEstab || '');
  const rawCustomerId =
    cleanGastrofoodUuid(
      orderHeader?.FkUsuarioCliente ||
        clienteStreamObj?.IdUsuario ||
        clienteStreamObj?.idUsuario ||
        ''
    );

  const custumer = buildOfficialCustumerObject({
    fkCustomer: rawCustomerId,
    cpf: orderHeader?.CpfCnpj || clienteStreamObj?.CpfCnpj || clienteStreamObj?.cpfCnpj || '',
    custumer: {
      IdUsuario: rawCustomerId,
      Codigo: clienteStreamObj?.Codigo ?? clienteStreamObj?.codigo ?? '',
      NomeRazao: clienteStreamObj?.NomeRazao ?? clienteStreamObj?.nomeRazao ?? 'Cliente',
      Fantasia: clienteStreamObj?.Fantasia ?? clienteStreamObj?.fantasia ?? '',
      CpfCnpj: clienteStreamObj?.CpfCnpj ?? clienteStreamObj?.cpfCnpj ?? orderHeader?.CpfCnpj ?? '',
      Ddi: clienteStreamObj?.Ddi ?? clienteStreamObj?.ddi ?? '55',
      Telefone: clienteStreamObj?.Telefone ?? clienteStreamObj?.telefone ?? ''
    }
  });

  const previsaoMins = Number(orderHeader?.PrevisaoEntrega || 0);
  const estimatedDeliveryInMinutes =
    previsaoMins > 0
      ? `${previsaoMins} ${previsaoMins === 1 ? 'min' : 'mins'}`
      : (moduleNum === 2 ? '15 mins' : '30 mins');

  const jsOrder = {
    idBag: crypto.randomUUID(),
    fkStore,
    fkCustomer: custumer.IdUsuario,
    origin: 13,
    module: moduleNum,
    subTotal,
    txDelivery,
    discount,
    pagto: 'Pix Online',
    received: netTotal,
    cpf: String(orderHeader?.CpfCnpj || custumer.CpfCnpj || '').replace(/\D/g, '').slice(0, 14),
    estimatedDeliveryInMinutes,
    custumer
  };

  if (moduleNum === 1) {
    const end = (enderecoStreamObj && typeof enderecoStreamObj === 'object') ? enderecoStreamObj : {};
    const idEnd = cleanGastrofoodUuid(end.IdEndereco || end.idEndereco || '') || ZERO_UUID;
    const distRaw = String(end.Distancia ?? end.distancia ?? '0,05').trim().replace('.', ',');
    jsOrder.address = {
      IdEndereco: idEnd,
      Cep: String(end.Cep ?? end.cep ?? '').replace(/\D/g, '').slice(0, 8),
      Logradouro: String(end.Logradouro ?? end.logradouro ?? '').trim().slice(0, 100),
      Numero: String(end.Numero ?? end.numero ?? '').trim().slice(0, 10),
      Bairro: String(end.Bairro ?? end.bairro ?? '').trim().slice(0, 50),
      Cidade: String(end.Cidade ?? end.cidade ?? '').trim().slice(0, 50),
      Uf: (String(end.Uf ?? end.uf ?? 'SP').trim().slice(0, 2).toUpperCase() || 'SP'),
      Complemento: String(end.Complemento ?? end.complemento ?? '').trim().slice(0, 50),
      Referencia: String(end.Referencia ?? end.referencia ?? '').trim().slice(0, 50),
      Bloco: String(end.Bloco ?? end.bloco ?? '').trim().slice(0, 20),
      Ap: String(end.Ap ?? end.ap ?? '').trim().slice(0, 20),
      Distancia: (distRaw && distRaw !== '0' ? distRaw : '0,05').slice(0, 20),
      Tempo: (String(end.Tempo ?? end.tempo ?? '10 mins').trim() || '10 mins').slice(0, 20),
      Latitude: String(end.Latitude ?? end.latitude ?? '').trim().slice(0, 20),
      Longitude: String(end.Longitude ?? end.longitude ?? '').trim().slice(0, 20)
    };
  }

  jsOrder.items = reconstructedItems;

  return {
    ok: true,
    jsOrder
  };
}

function parseExplicitChangeAmount(rawChange) {
  if (rawChange === null || rawChange === undefined) {
    return { provided: false, amount: null };
  }
  const str = String(rawChange).trim();
  if (!str) {
    return { provided: false, amount: null };
  }
  const num = toSafeGastrofoodNumber(rawChange, NaN);
  if (!Number.isFinite(num)) {
    return { provided: true, amount: NaN };
  }
  // Treat 0 (frequently passed by LLM tool schemas for optional NUMBER fields when no change is needed) as not provided
  if (num === 0) {
    return { provided: false, amount: null };
  }
  return { provided: true, amount: Number(num.toFixed(2)) };
}

function extractUsableJsOrder(candidatePayload) {
  if (!candidatePayload || typeof candidatePayload !== 'object') return null;
  const jsOrder =
    candidatePayload.jsOrder && typeof candidatePayload.jsOrder === 'object'
      ? candidatePayload.jsOrder
      : candidatePayload;
  const items = Array.isArray(jsOrder.items) ? jsOrder.items : [];
  if (items.length === 0) return null;
  return jsOrder;
}

function refreshOrderBagIds(jsOrder) {
  const cloned = JSON.parse(JSON.stringify(jsOrder));
  cloned.idBag = crypto.randomUUID();
  if (Array.isArray(cloned.items)) {
    cloned.items = cloned.items.map((it) => ({
      ...it,
      idBag: crypto.randomUUID(),
      ...(Array.isArray(it.itemsCuston)
        ? {
            itemsCuston: it.itemsCuston.map((c) => ({
              ...c,
              idBag: crypto.randomUUID()
            }))
          }
        : {})
    }));
  }
  return cloned;
}

function formatPaymentSwitchThermalAlertText({
  mode = 'in_place_update',
  orderNumber = '',
  oldOrderNumber = '',
  normalizedPaymentMethod = '',
  receivedAmount = 0,
  orderTotal = 0
} = {}) {
  const cleanNum = String(orderNumber || '').replace(/^#/, '').trim() || 'S/N';
  const cleanOldNum = String(oldOrderNumber || '').replace(/^#/, '').trim();
  const methodUpper = String(normalizedPaymentMethod || 'PAGTO ENTREGA').trim().toUpperCase();
  const totalNum = Number(orderTotal || 0);
  const recvNum = Number(receivedAmount || 0);
  const totalFmt = totalNum > 0 ? `R$ ${totalNum.toFixed(2).replace('.', ',')}` : '';
  const trocoPart =
    methodUpper === 'DINHEIRO' && recvNum > totalNum && totalNum > 0
      ? ` - TROCO P/ R$ ${recvNum.toFixed(2).replace('.', ',')}`
      : '';

  if (mode === 'already_integrated_in_pdv') {
    return `ATENCAO CAIXA: PEDIDO #${cleanNum} JA INTEGRADO - CLIENTE SOLICITOU ${methodUpper} NA ENTREGA${totalFmt ? ` (${totalFmt})` : ''}${trocoPart}`;
  }
  if (mode === 'replacement_order') {
    const oldPart = cleanOldNum && cleanOldNum !== cleanNum ? ` (SUBSTITUI PIX #${cleanOldNum})` : '';
    return `TROCA PAGTO WHATSAPP: NOVO PEDIDO #${cleanNum}${oldPart} EM ${methodUpper}${totalFmt ? ` (${totalFmt})` : ''}${trocoPart}`;
  }
  return `TROCA PAGTO WHATSAPP: PEDIDO #${cleanNum} ALTERADO DE PIX P/ ${methodUpper}${totalFmt ? ` (${totalFmt})` : ''}${trocoPart}`;
}

/**
 * Converts an unpaid `Pix Online` (`Status = 1`) GastroFood order to an offline payment method
 * (`"Cartao Credito"`, `"Debito com Maquininha"`, or `"Dinheiro"`), releasing it immediately into the DataDivas PDV.
 */
export async function convertUnpaidPixOrderPayment({
  tenantId,
  conversationId,
  contactId = null,
  phone = '',
  companySettings = {},
  contactInfo = null,
  orderId = null,
  orderNumber = null,
  newPaymentMethod = '',
  changeForAmount = null,
  supabaseClient = undefined,
  fetchImpl = globalThis.fetch,
  dispatchPrinterAlertFn = null
} = {}) {
  const rawMethodStr = String(newPaymentMethod || '').trim();
  const normMethodText = normalizeSearchText(rawMethodStr);

  if (!normMethodText) {
    return {
      ok: false,
      errorCode: 'MISSING_PAYMENT_METHOD',
      requiresClarification: true,
      message: 'Pergunte ao cliente qual será a nova forma de pagamento: Cartão de Crédito, Cartão de Débito ou Dinheiro.'
    };
  }

  // Guard 1 (Ambiguous Card): "cartão" / "maquininha" without specifying Crédito or Débito
  const mentionsGenericCard = /\b(cart(?:ao|oes)|maquininha)\b/.test(normMethodText);
  const specifiesCredit = /\bcredito\b/.test(normMethodText);
  const specifiesDebit = /\bdebito\b/.test(normMethodText);

  if (mentionsGenericCard && !specifiesCredit && !specifiesDebit) {
    return {
      ok: false,
      errorCode: 'AMBIGUOUS_CARD_TYPE',
      requiresClarification: true,
      message: 'Pergunte primeiro ao cliente se será Cartão de Crédito ou Cartão de Débito.'
    };
  }

  const normalizedPaymentMethod = normalizeGastrofoodPaymentMethod(rawMethodStr, {
    isPixOnline: false
  });

  if (
    normalizedPaymentMethod === 'Pix' ||
    normalizedPaymentMethod === 'Pix Online' ||
    /\bpix\b/i.test(normalizedPaymentMethod)
  ) {
    return {
      ok: false,
      errorCode: 'TARGET_MUST_BE_OFFLINE_PAYMENT',
      message: 'A conversão de pagamento deve ser para Cartão de Crédito, Cartão de Débito ou Dinheiro na entrega/retirada.'
    };
  }

  const validOfflineTargets = new Set([
    'Cartao Credito',
    'Debito com Maquininha',
    'Dinheiro'
  ]);
  if (!validOfflineTargets.has(normalizedPaymentMethod)) {
    return {
      ok: false,
      errorCode: 'UNSUPPORTED_PAYMENT_METHOD',
      requiresClarification: true,
      message: 'Confirme com o cliente se o pagamento será em Cartão de Crédito, Cartão de Débito ou Dinheiro.'
    };
  }

  const resolvedConfig = resolveGastrofoodNuvemConfig({ companySettings });
  const estabGuid = resolvedConfig.estabGuid;
  const resolvedPhone = normalizeGastrofoodPhone(phone || contactInfo?.phone || '');
  const resolvedContactId = contactId || contactInfo?.id || null;

  return await withGastrofoodOrderLock(
    {
      tenantId,
      conversationId,
      storeId: estabGuid,
      phone: resolvedPhone
    },
    async () => {
      // 1. Resolve target pending Pix order across all 5 tiers
      let explicitOrderId = cleanGastrofoodUuid(orderId || '');
      let explicitOrderNumber = '';

      if (!explicitOrderId && orderId !== null && orderId !== undefined) {
        const rawCand = String(orderId).replace(/[{}#\s]/g, '').trim();
        if (/^\d+$/.test(rawCand)) explicitOrderNumber = rawCand;
      }
      if (orderNumber !== null && orderNumber !== undefined && String(orderNumber).trim() !== '') {
        const uuidCand = cleanGastrofoodUuid(orderNumber);
        if (uuidCand && !explicitOrderId) explicitOrderId = uuidCand;
        else if (!uuidCand) explicitOrderNumber = String(orderNumber).replace(/[{}#\s]/g, '').trim();
      }

      const pendingLinksForConv = await findPendingPixLinksForConversation({
        tenantId,
        conversationId,
        supabaseClient
      });

      let matchedPixLink = null;
      if (explicitOrderId || explicitOrderNumber) {
        matchedPixLink =
          pendingLinksForConv.find((lnk) => {
            if (explicitOrderId && cleanGastrofoodUuid(lnk.orderId) === explicitOrderId) return true;
            if (explicitOrderNumber && String(lnk.orderNumber || '') === explicitOrderNumber) return true;
            return false;
          }) || null;

        if (!matchedPixLink) {
          const targetedLinks = await findPendingPixLinksForConversation({
            tenantId,
            orderId: explicitOrderId || null,
            orderNumber: explicitOrderNumber || null,
            supabaseClient
          });
          matchedPixLink = targetedLinks[0] || null;
        }
      } else {
        matchedPixLink = pendingLinksForConv[0] || null;
      }

      const pendingFirewallEntry = getPendingGastrofoodPixOrder({
        tenantId,
        conversationId,
        storeId: estabGuid,
        phone: resolvedPhone
      });

      let candidateOrderId =
        explicitOrderId ||
        cleanGastrofoodUuid(matchedPixLink?.orderId || '') ||
        cleanGastrofoodUuid(pendingFirewallEntry?.pedidoId || '');
      let candidateOrderNumber =
        explicitOrderNumber ||
        String(matchedPixLink?.orderNumber || '').trim() ||
        String(pendingFirewallEntry?.cdPedido || '').trim();

      // Tier 4: contacts.customer_profile.recent_orders within 6h
      if (!candidateOrderId && !candidateOrderNumber) {
        let profileObj = contactInfo?.customer_profile || null;
        if (!profileObj && supabaseClient && typeof supabaseClient.from === 'function' && resolvedContactId) {
          try {
            const { data: cRow } = await supabaseClient
              .from('contacts')
              .select('id, id_gastro_food, customer_profile')
              .eq('id', resolvedContactId)
              .maybeSingle();
            if (cRow?.customer_profile) profileObj = cRow.customer_profile;
            if (cRow?.id_gastro_food && contactInfo && !contactInfo.id_gastro_food) {
              contactInfo.id_gastro_food = cRow.id_gastro_food;
            }
          } catch {
            // Ignore DB read error
          }
        }

        const recentOrders = Array.isArray(profileObj?.recent_orders) ? profileObj.recent_orders : [];
        const nowMs = Date.now();
        const within6h = recentOrders.filter((ro) => {
          if (!ro?.date) return false;
          const ms = parseGastrofoodBrtDateMs(ro.date) ?? Date.parse(ro.date);
          return Number.isFinite(ms) && nowMs - ms <= SIX_HOURS_MS && nowMs - ms >= -60_000;
        });

        const preferredRecent =
          within6h.find((ro) => ro.payment_pending_pix === true || /pix/i.test(String(ro.payment_method || ''))) ||
          within6h[0] ||
          null;

        if (preferredRecent) {
          candidateOrderId = cleanGastrofoodUuid(preferredRecent.order_id || '');
          candidateOrderNumber = !cleanGastrofoodUuid(preferredRecent.order_number || '')
            ? String(preferredRecent.order_number || '').replace(/^#/, '').trim()
            : '';
        }
      }

      // Tier 5: Live BnPedido for customer within 6h
      let liveInspection = null;
      if (!candidateOrderId && !candidateOrderNumber) {
        let clientGuid = cleanGastrofoodUuid(
          contactInfo?.id_gastro_food ||
            getVerifiedGastrofoodCustomer({ tenantId, conversationId })?.IdUsuario ||
            ''
        );

        if (!clientGuid && resolvedPhone) {
          try {
            const custLookup = await fetchGastrofoodCustomerWithAddresses({
              rawPhone: resolvedPhone,
              storeId: estabGuid,
              companySettings,
              fetchImpl
            });
            if (custLookup?.cadastrado && custLookup.idUsuario) {
              clientGuid = cleanGastrofoodUuid(custLookup.idUsuario);
            }
          } catch {
            // Ignore customer lookup error
          }
        }

        if (clientGuid) {
          const byClientInspection = await inspectLiveGastrofoodOrderStatus({
            companySettings,
            baseUrl: resolvedConfig.baseUrl,
            jwtToken: resolvedConfig.jwtToken,
            estabGuid,
            clientGuid,
            fetchImpl
          });
          if (byClientInspection.ok && byClientInspection.found && byClientInspection.rawOrder) {
            const orderDateMs = parseGastrofoodBrtDateMs(
              byClientInspection.rawOrder.DataHora || byClientInspection.rawOrder.dataHora
            );
            if (orderDateMs === null || Date.now() - orderDateMs <= SIX_HOURS_MS) {
              liveInspection = byClientInspection;
              candidateOrderId = byClientInspection.orderId || '';
              candidateOrderNumber = byClientInspection.orderNumber || '';
            }
          }
        }
      }

      if (!candidateOrderId && !candidateOrderNumber) {
        return {
          ok: false,
          errorCode: 'PENDING_PIX_ORDER_NOT_FOUND',
          message: 'Nenhum pedido Pix pendente recente foi localizado para conversão.'
        };
      }

      if (!liveInspection) {
        liveInspection = await inspectLiveGastrofoodOrderStatus({
          companySettings,
          baseUrl: resolvedConfig.baseUrl,
          jwtToken: resolvedConfig.jwtToken,
          estabGuid,
          orderId: candidateOrderId || null,
          orderNumber: candidateOrderNumber || null,
          fetchImpl
        });
      }

      if (!liveInspection.ok || !liveInspection.found || !liveInspection.orderId) {
        return {
          ok: false,
          errorCode: liveInspection.ok ? 'PENDING_PIX_ORDER_NOT_FOUND' : 'GASTROFOOD_INSPECT_FAILED',
          orderId: candidateOrderId || null,
          orderNumber: candidateOrderNumber || null,
          message: 'Não foi possível localizar o pedido Pix pendente no GastroFood.'
        };
      }

      const PedidoId = liveInspection.orderId;
      const resolvedOrderNumber = String(
        liveInspection.orderNumber || candidateOrderNumber || ''
      ).trim();

      if (!matchedPixLink && pendingLinksForConv.length > 0) {
        matchedPixLink =
          pendingLinksForConv.find(
            (lnk) =>
              cleanGastrofoodUuid(lnk.orderId) === PedidoId ||
              (resolvedOrderNumber && String(lnk.orderNumber || '') === resolvedOrderNumber)
          ) || pendingLinksForConv[0];
      }

      const orderTotal = Number(
        (
          liveInspection.orderTotal > 0
            ? liveInspection.orderTotal
            : Number(matchedPixLink?.amount || pendingFirewallEntry?.total || 0)
        ).toFixed(2)
      );

      // Validate cash change (`troco_para`) when `Dinheiro`
      const parsedChange = parseExplicitChangeAmount(changeForAmount);
      if (normalizedPaymentMethod === 'Dinheiro' && parsedChange.provided) {
        if (!Number.isFinite(parsedChange.amount) || parsedChange.amount < orderTotal) {
          const totalFmt = `R$ ${orderTotal.toFixed(2).replace('.', ',')}`;
          return {
            ok: false,
            errorCode: 'INVALID_CHANGE_AMOUNT',
            orderTotal,
            orderId: PedidoId,
            orderNumber: resolvedOrderNumber,
            message: `O valor informado para troco deve ser maior ou igual ao total do pedido (${totalFmt}). Confirme com o cliente para quanto ele precisa de troco.`
          };
        }
      }

      const receivedAmount =
        normalizedPaymentMethod === 'Dinheiro' &&
        parsedChange.provided &&
        parsedChange.amount > orderTotal
          ? Number(parsedChange.amount.toFixed(2))
          : orderTotal;

      // Branch: Already integrated in DataDivas PDV (`status >= 2 && status !== 9`)
      if (liveInspection.status >= 2 && liveInspection.status !== 9) {
        const alreadySameOfflineMethod = (liveInspection.payments || []).some(
          (p) => String(p?.FormaPagto || '').trim().toLowerCase() === normalizedPaymentMethod.toLowerCase()
        );

        await markPixPaymentLinksStatus({
          shortCode: matchedPixLink?.shortCode || null,
          conversationId,
          orderId: PedidoId,
          orderNumber: resolvedOrderNumber || null,
          status: alreadySameOfflineMethod ? 'CONVERTED' : 'PAID',
          ...(alreadySameOfflineMethod
            ? {
                convertedOrderId: PedidoId,
                convertedOrderNumber: resolvedOrderNumber || null
              }
            : {}),
          supabaseClient
        }).catch(() => {});

        clearPendingGastrofoodPixOrder({
          tenantId,
          conversationId,
          storeId: estabGuid,
          phone: resolvedPhone
        });

        if (typeof dispatchPrinterAlertFn === 'function') {
          try {
            await dispatchPrinterAlertFn({
              mode: 'already_integrated_in_pdv',
              orderId: PedidoId,
              orderNumber: resolvedOrderNumber,
              status: liveInspection.status,
              normalizedPaymentMethod,
              receivedAmount,
              orderTotal,
              message: formatPaymentSwitchThermalAlertText({
                mode: 'already_integrated_in_pdv',
                orderNumber: resolvedOrderNumber,
                normalizedPaymentMethod,
                receivedAmount,
                orderTotal
              })
            });
          } catch {
            // Non-blocking printer callback
          }
        }

        return {
          ok: true,
          mode: 'already_integrated_in_pdv',
          orderId: PedidoId,
          orderNumber: String(resolvedOrderNumber),
          oldOrderId: PedidoId,
          oldOrderNumber: String(resolvedOrderNumber),
          newOrderId: PedidoId,
          newOrderNumber: String(resolvedOrderNumber),
          status: liveInspection.status,
          normalizedPaymentMethod,
          receivedAmount,
          orderTotal
        };
      }

      const jsonHeaders = {
        Authorization: resolvedConfig.jwtToken,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      };

      // =========================================================================
      // ATTEMPT 1 (Primary — Direct In-Place Update on `status === 1`)
      // =========================================================================
      let attempt1Error = null;

      if (liveInspection.status === 1) {
        try {
          let paymentsList = Array.isArray(liveInspection.payments) ? liveInspection.payments : [];
          if (paymentsList.length === 0) {
            const pagRes = await fetchImpl(
              `${resolvedConfig.baseUrl}/BnPedido(${PedidoId})/ListaPedidoPagamento`,
              {
                method: 'GET',
                headers: { Authorization: resolvedConfig.jwtToken, Accept: 'application/json' },
                signal: AbortSignal.timeout(8000)
              }
            );
            if (!pagRes.ok) {
              throw new Error(`GET ListaPedidoPagamento HTTP ${pagRes.status}`);
            }
            const pagJson = await pagRes.json().catch(() => ({}));
            paymentsList = Array.isArray(pagJson?.value)
              ? pagJson.value
              : (Array.isArray(pagJson) ? pagJson : []);
          }

          const primaryPayment = paymentsList.find((p) => cleanGastrofoodUuid(p?.IdPedidoPagamento));
          const idPedidoPagamento = cleanGastrofoodUuid(primaryPayment?.IdPedidoPagamento || '');
          if (!idPedidoPagamento) {
            throw new Error('NO_PAYMENT_ROW_ID_FOUND');
          }

          // 1. PATCH /BnPedidoPagamento(<IdPedidoPagamento>)
          const patchPayRes = await fetchImpl(
            `${resolvedConfig.baseUrl}/BnPedidoPagamento(${idPedidoPagamento})`,
            {
              method: 'PATCH',
              headers: jsonHeaders,
              body: JSON.stringify({
                FormaPagto: normalizedPaymentMethod,
                Valor: orderTotal,
                Recebido: receivedAmount
              }),
              signal: AbortSignal.timeout(10000)
            }
          );
          if (!patchPayRes.ok) {
            const errTxt = await patchPayRes.text().catch(() => '');
            throw new Error(`PATCH BnPedidoPagamento HTTP ${patchPayRes.status}: ${errTxt.slice(0, 160)}`);
          }

          // 2. PATCH /BnPedido(<PedidoId>) { Status: 2 }
          const patchOrderRes = await fetchImpl(
            `${resolvedConfig.baseUrl}/BnPedido(${PedidoId})`,
            {
              method: 'PATCH',
              headers: jsonHeaders,
              body: JSON.stringify({ Status: 2 }),
              signal: AbortSignal.timeout(10000)
            }
          );
          if (!patchOrderRes.ok) {
            const errTxt = await patchOrderRes.text().catch(() => '');
            throw new Error(`PATCH BnPedido HTTP ${patchOrderRes.status}: ${errTxt.slice(0, 160)}`);
          }

          // 3. POST /PedidoService/EnviarPedidoParaSocket { AIdPedido: "{<UPPERCASE_PEDIDO_UUID>}" }
          const socketRes = await fetchImpl(
            `${resolvedConfig.baseUrl}/PedidoService/EnviarPedidoParaSocket`,
            {
              method: 'POST',
              headers: jsonHeaders,
              body: JSON.stringify({ AIdPedido: `{${PedidoId.toUpperCase()}}` }),
              signal: AbortSignal.timeout(10000)
            }
          );
          if (!socketRes.ok) {
            const errTxt = await socketRes.text().catch(() => '');
            throw new Error(`POST EnviarPedidoParaSocket HTTP ${socketRes.status}: ${errTxt.slice(0, 160)}`);
          }

          // 4. Strict Verification: Re-read BnPedido + ListaPedidoPagamento
          const verified = await inspectLiveGastrofoodOrderStatus({
            companySettings,
            baseUrl: resolvedConfig.baseUrl,
            jwtToken: resolvedConfig.jwtToken,
            estabGuid,
            orderId: PedidoId,
            fetchImpl
          });

          if (!verified.ok || !verified.found) {
            throw new Error('STRICT_VERIFY_READ_FAILED');
          }
          if (!(Number(verified.status) >= 2 && Number(verified.status) !== 9)) {
            throw new Error(`STRICT_VERIFY_STATUS_STILL_${verified.status}`);
          }
          const paymentVerified = (verified.payments || []).some(
            (p) => String(p?.FormaPagto || '').trim() === normalizedPaymentMethod
          );
          if (!paymentVerified) {
            throw new Error(
              `STRICT_VERIFY_FORMA_PAGTO_MISMATCH:${(verified.payments || []).map((p) => p?.FormaPagto).join(',')}`
            );
          }

          // 5. Verified in-place conversion succeeded!
          await markPixPaymentLinksStatus({
            shortCode: matchedPixLink?.shortCode || null,
            conversationId,
            orderId: PedidoId,
            orderNumber: resolvedOrderNumber || null,
            status: 'CONVERTED',
            convertedOrderId: PedidoId,
            convertedOrderNumber: String(resolvedOrderNumber),
            supabaseClient
          });

          clearPendingGastrofoodPixOrder({
            tenantId,
            conversationId,
            storeId: estabGuid,
            phone: resolvedPhone
          });

          await updateOrderPaymentInCustomerProfile({
            supabaseClient,
            tenantId,
            contactId: resolvedContactId,
            contactInfo,
            oldOrderId: PedidoId,
            oldOrderNumber: String(resolvedOrderNumber),
            newOrderId: PedidoId,
            newOrderNumber: String(resolvedOrderNumber),
            newPaymentMethod: normalizedPaymentMethod
          });

          if (typeof dispatchPrinterAlertFn === 'function') {
            try {
              await dispatchPrinterAlertFn({
                mode: 'in_place_update',
                orderId: PedidoId,
                orderNumber: String(resolvedOrderNumber),
                status: Number(verified.status),
                normalizedPaymentMethod,
                receivedAmount,
                orderTotal,
                message: formatPaymentSwitchThermalAlertText({
                  mode: 'in_place_update',
                  orderNumber: String(resolvedOrderNumber),
                  normalizedPaymentMethod,
                  receivedAmount,
                  orderTotal
                })
              });
            } catch {
              // Non-blocking printer callback
            }
          }

          return {
            ok: true,
            mode: 'in_place_update',
            orderId: PedidoId,
            orderNumber: String(resolvedOrderNumber),
            oldOrderId: PedidoId,
            oldOrderNumber: String(resolvedOrderNumber),
            newOrderId: PedidoId,
            newOrderNumber: String(resolvedOrderNumber),
            status: Number(verified.status),
            normalizedPaymentMethod,
            receivedAmount,
            orderTotal
          };
        } catch (errAttempt1) {
          attempt1Error = errAttempt1?.message || String(errAttempt1);
        }
      } else {
        attempt1Error = `ORDER_STATUS_${liveInspection.status}_REQUIRES_REPLACEMENT`;
      }

      // =========================================================================
      // ATTEMPT 2 (Automatic Fallback — Launch Replacement `FinalizeOrder`)
      // =========================================================================
      let attempt2Error = null;

      try {
        // 1. Obtain `{ jsOrder }` from pendingEntry -> pixLink -> live ERP reconstruction
        const firewallPayloadMatch =
          pendingFirewallEntry &&
          (!pendingFirewallEntry.pedidoId || pendingFirewallEntry.pedidoId === PedidoId)
            ? extractUsableJsOrder(pendingFirewallEntry.orderPayload)
            : null;
        const pixLinkPayloadMatch = extractUsableJsOrder(matchedPixLink?.orderPayload);

        let baseJsOrder = firewallPayloadMatch || pixLinkPayloadMatch || null;

        if (!baseJsOrder) {
          const reconstructed = await reconstructJsOrderFromLiveGastrofood({
            baseUrl: resolvedConfig.baseUrl,
            jwtToken: resolvedConfig.jwtToken,
            companySettings,
            estabGuid,
            orderId: PedidoId,
            rawOrder: liveInspection.rawOrder,
            fetchImpl
          });
          if (!reconstructed.ok || !reconstructed.jsOrder) {
            throw new Error(reconstructed.errorCode || 'RECONSTRUCT_JSORDER_FAILED');
          }
          baseJsOrder = reconstructed.jsOrder;
        }

        // 2. Clone & mutate for offline payment replacement
        const mutatedOrder = refreshOrderBagIds(baseJsOrder);
        mutatedOrder.fkStore =
          cleanGastrofoodUuid(mutatedOrder.fkStore || estabGuid || liveInspection.rawOrder?.FkUsuarioEstab || '') ||
          mutatedOrder.fkStore;
        mutatedOrder.pagto = normalizedPaymentMethod;
        mutatedOrder.received = receivedAmount;
        mutatedOrder.origin = 13;

        const sanitizedEnvelope = sanitizeOfficialGastrofoodFinalizePayload(
          { jsOrder: mutatedOrder },
          {
            defaultStoreId: estabGuid || mutatedOrder.fkStore,
            isPixOnline: false,
            allowDiscount: true
          }
        );
        const finalJsOrder = sanitizedEnvelope.jsOrder;
        finalJsOrder.pagto = normalizedPaymentMethod;
        finalJsOrder.received = receivedAmount;
        finalJsOrder.origin = 13;

        const replacementFingerprint = buildGastrofoodOrderFingerprint(finalJsOrder);
        const guardBlock = evaluatePreOrderCartGuard({
          tenantId,
          conversationId,
          storeId: finalJsOrder.fkStore || estabGuid,
          phone: finalJsOrder?.custumer?.Telefone || resolvedPhone,
          fingerprint: replacementFingerprint,
          allowReplaceUnpaidPixOrderId: PedidoId
        });
        if (guardBlock) {
          throw new Error(`PRE_ORDER_GUARD_BLOCKED:${guardBlock.reason}`);
        }

        // 3. Submit to POST /PedidoCardapioService/FinalizeOrder
        const finalizeUrl =
          companySettings?.pedido_json_url ||
          `${resolvedConfig.baseUrl}/PedidoCardapioService/FinalizeOrder`;

        const finalizeRes = await fetchImpl(finalizeUrl, {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({ jsOrder: finalJsOrder }),
          signal: AbortSignal.timeout(45000)
        });

        if (!finalizeRes.ok) {
          const errTxt = await finalizeRes.text().catch(() => '');
          throw new Error(`POST FinalizeOrder HTTP ${finalizeRes.status}: ${errTxt.slice(0, 180)}`);
        }

        const finalizeData = await finalizeRes.json().catch(() => null);
        if (!finalizeData || finalizeData.result === false || finalizeData.value === false) {
          throw new Error(
            `FinalizeOrder rejected: ${String(finalizeData?.ARetorno || JSON.stringify(finalizeData || {})).slice(0, 180)}`
          );
        }

        const resolvedIds = await resolveGastrofoodOrderNumberFromUuid({
          resData: finalizeData,
          token: resolvedConfig.jwtToken,
          companySettings,
          nuvemBaseUrl: resolvedConfig.baseUrl,
          fetchImpl
        });

        let newOrderId = cleanGastrofoodUuid(resolvedIds.pedidoId || '');
        let newOrderNumber = String(resolvedIds.cdPedido || '').trim();

        // Verify live BnPedido for the newly created replacement order (`Status >= 2 && Status !== 9`)
        const verifiedNew = await inspectLiveGastrofoodOrderStatus({
          companySettings,
          baseUrl: resolvedConfig.baseUrl,
          jwtToken: resolvedConfig.jwtToken,
          estabGuid: finalJsOrder.fkStore || estabGuid,
          orderId: newOrderId || null,
          orderNumber: newOrderNumber || null,
          fetchImpl
        });

        if (!verifiedNew.ok || !verifiedNew.found) {
          throw new Error('REPLACEMENT_ORDER_NOT_FOUND_ON_VERIFY');
        }
        if (Number(verifiedNew.status) === 1 || Number(verifiedNew.status) === 9 || Number(verifiedNew.status) < 2) {
          throw new Error(`REPLACEMENT_ORDER_INVALID_STATUS_${verifiedNew.status}`);
        }

        newOrderId = verifiedNew.orderId || newOrderId;
        newOrderNumber = String(verifiedNew.orderNumber || newOrderNumber || '').trim();
        const verifiedNewStatus = Number(verifiedNew.status);

        // 4. Best-effort cancel old order (`Status = 9`) so it can never be paid or integrated later
        if (liveInspection.status !== 9 && PedidoId && PedidoId !== newOrderId) {
          try {
            await fetchImpl(`${resolvedConfig.baseUrl}/BnPedido(${PedidoId})`, {
              method: 'PATCH',
              headers: jsonHeaders,
              body: JSON.stringify({ Status: 9 }),
              signal: AbortSignal.timeout(8000)
            });
          } catch {
            // Best-effort cancellation only
          }
        }

        // 5. Mark old Pix link SUPERSEDED, clear pending Pix lock, record submitted replacement & update customer_profile
        await markPixPaymentLinksStatus({
          shortCode: matchedPixLink?.shortCode || null,
          conversationId,
          orderId: PedidoId,
          orderNumber: resolvedOrderNumber || null,
          status: 'SUPERSEDED',
          convertedOrderId: newOrderId,
          convertedOrderNumber: String(newOrderNumber),
          supabaseClient
        });

        clearPendingGastrofoodPixOrder({
          tenantId,
          conversationId,
          storeId: estabGuid,
          phone: resolvedPhone
        });

        recordSubmittedGastrofoodOrder({
          tenantId,
          conversationId,
          storeId: finalJsOrder.fkStore || estabGuid,
          phone: finalJsOrder?.custumer?.Telefone || resolvedPhone,
          fingerprint: replacementFingerprint,
          pagto: normalizedPaymentMethod,
          status: verifiedNewStatus,
          total: orderTotal,
          response: resolvedIds.enrichedResData
        });

        await updateOrderPaymentInCustomerProfile({
          supabaseClient,
          tenantId,
          contactId: resolvedContactId,
          contactInfo,
          oldOrderId: PedidoId,
          oldOrderNumber: String(resolvedOrderNumber),
          newOrderId,
          newOrderNumber: String(newOrderNumber),
          newPaymentMethod: normalizedPaymentMethod
        });

        if (typeof dispatchPrinterAlertFn === 'function') {
          try {
            await dispatchPrinterAlertFn({
              mode: 'replacement_order',
              orderId: newOrderId,
              orderNumber: String(newOrderNumber),
              oldOrderId: PedidoId,
              oldOrderNumber: String(resolvedOrderNumber),
              status: verifiedNewStatus,
              normalizedPaymentMethod,
              receivedAmount,
              orderTotal,
              message: formatPaymentSwitchThermalAlertText({
                mode: 'replacement_order',
                orderNumber: String(newOrderNumber),
                oldOrderNumber: String(resolvedOrderNumber),
                normalizedPaymentMethod,
                receivedAmount,
                orderTotal
              })
            });
          } catch {
            // Non-blocking printer callback
          }
        }

        return {
          ok: true,
          mode: 'replacement_order',
          orderId: newOrderId,
          orderNumber: String(newOrderNumber),
          oldOrderId: PedidoId,
          oldOrderNumber: String(resolvedOrderNumber),
          newOrderId,
          newOrderNumber: String(newOrderNumber),
          status: verifiedNewStatus,
          normalizedPaymentMethod,
          receivedAmount,
          orderTotal,
          attempt1Error
        };
      } catch (errAttempt2) {
        attempt2Error = errAttempt2?.message || String(errAttempt2);
      }

      return {
        ok: false,
        errorCode: 'CONVERSION_FAILED_BOTH_TIERS',
        orderId: PedidoId,
        orderNumber: String(resolvedOrderNumber),
        attempt1Error,
        attempt2Error
      };
    }
  );
}
