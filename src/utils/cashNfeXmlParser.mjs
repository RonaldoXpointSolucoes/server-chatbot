/**
 * Parser puro deterministico para NF-e / NFC-e XML (layout SEFAZ 2.00 / 3.10 / 4.00).
 * Sem dependencias externas (funciona tanto em Node.js quanto no browser).
 */

const BONIFICATION_CFOPS = new Set(['5910', '6910']);

function decodeXmlEntities(raw) {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function collapseSpaces(raw) {
  return decodeXmlEntities(raw).replace(/\s+/g, ' ').trim();
}

function sanitizeDigits(raw) {
  return String(raw || '').replace(/\D/g, '');
}

function extractFirstBlock(xml, tagName) {
  if (!xml) return '';
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tagName}>`, 'i');
  const m = xml.match(re);
  return m ? m[1] : '';
}

function extractAllBlocks(xml, tagName) {
  if (!xml) return [];
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}\\b([^>]*)>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tagName}>`, 'gi');
  const out = [];
  let match;
  while ((match = re.exec(xml)) !== null) {
    out.push({ attrs: match[1] || '', inner: match[2] || '' });
  }
  return out;
}

function extractTagText(xml, tagName) {
  if (!xml) return '';
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tagName}>`, 'i');
  const m = xml.match(re);
  return m ? collapseSpaces(m[1]) : '';
}

function parseXmlFloat(raw, fallback = 0) {
  const s = String(raw || '').trim();
  if (!s) return fallback;
  // XML fiscal usa ponto decimal; trata virgula apenas caso algum ERP malformado emita
  const normalized = s.includes(',') && !s.includes('.')
    ? s.replace(',', '.')
    : s.replace(/,/g, '');
  const n = Number.parseFloat(normalized);
  return Number.isFinite(n) ? n : fallback;
}

function parseXmlMoneyToCents(raw) {
  const n = parseXmlFloat(raw, 0);
  return Math.round(n * 100);
}

function cleanEanValue(raw) {
  const s = collapseSpaces(raw);
  if (!s || /^sem\s*gtin$/i.test(s) || /^0+$/.test(s)) return '';
  return s;
}

function normalizeIsoDateOnly(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return '';
}

function buildEmptyResult(errorMessage) {
  return {
    ok: false,
    errorMessage,
    accessKey: '',
    nfeNumber: '',
    serie: '',
    model: '',
    issueDate: '',
    issuedAt: '',
    supplier: { cnpj: '', name: '', tradeName: '', uf: '' },
    recipient: { cnpj: '', name: '' },
    totals: {
      productsCents: 0,
      discountCents: 0,
      freightCents: 0,
      ipiCents: 0,
      stCents: 0,
      fcpstCents: 0,
      otherCents: 0,
      invoiceTotalCents: 0,
      bonificationCents: 0,
      netPayableCents: 0
    },
    installments: [],
    items: []
  };
}

/**
 * Faz o parsing completo de uma NF-e / NFC-e XML em memoria.
 */
export function parseNfeXmlDocument(xmlInput, fileName = '') {
  try {
    const rawXml =
      typeof Buffer !== 'undefined' && Buffer.isBuffer(xmlInput)
        ? xmlInput.toString('utf8')
        : xmlInput instanceof Uint8Array
          ? new TextDecoder('utf-8').decode(xmlInput)
          : String(xmlInput || '');

    const cleanXml = rawXml.replace(/^\uFEFF/, '').trim();
    if (!cleanXml || !cleanXml.includes('<')) {
      return buildEmptyResult(`Conteudo XML vazio ou invalido${fileName ? ` (${fileName})` : ''}.`);
    }

    // Remove bloco de assinatura digital para evitar colisao de tags internas
    const xmlNoSig = cleanXml.replace(/<(?:[a-zA-Z0-9_-]+:)?Signature\b[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?Signature>/gi, '');

    const infNFeMatch = xmlNoSig.match(/<(?:[a-zA-Z0-9_-]+:)?infNFe\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?infNFe>/i);
    if (!infNFeMatch) {
      return buildEmptyResult(`Tag <infNFe> nao encontrada no XML${fileName ? ` (${fileName})` : ''}. Nao e uma NF-e/NFC-e valida.`);
    }

    const infNFeAttrs = infNFeMatch[1] || '';
    const infNFeBody = infNFeMatch[2] || '';
    const protNFeBody = extractFirstBlock(xmlNoSig, 'protNFe') || extractFirstBlock(xmlNoSig, 'infProt');

    const chNFeFromProt = sanitizeDigits(extractTagText(protNFeBody, 'chNFe'));
    const idAttrMatch = infNFeAttrs.match(/\bId\s*=\s*["'](?:NFe)?(\d{44})["']/i);
    const chNFeFromAttr = idAttrMatch ? idAttrMatch[1] : '';
    const accessKey =
      chNFeFromProt.length === 44
        ? chNFeFromProt
        : chNFeFromAttr.length === 44
          ? chNFeFromAttr
          : (chNFeFromProt || chNFeFromAttr);

    const ideBody = extractFirstBlock(infNFeBody, 'ide');
    const emitBody = extractFirstBlock(infNFeBody, 'emit');
    const destBody = extractFirstBlock(infNFeBody, 'dest');
    const totalBody = extractFirstBlock(infNFeBody, 'total');
    const icmsTotBody = extractFirstBlock(totalBody, 'ICMSTot') || totalBody;
    const cobrBody = extractFirstBlock(infNFeBody, 'cobr');

    const nfeNumber = extractTagText(ideBody, 'nNF');
    const serie = extractTagText(ideBody, 'serie');
    const model = extractTagText(ideBody, 'mod') || (accessKey.length === 44 ? accessKey.slice(20, 22) : '');
    const issuedAt = extractTagText(ideBody, 'dhEmi') || extractTagText(ideBody, 'dEmi');
    const issueDate = normalizeIsoDateOnly(issuedAt);

    const supplierCnpj = sanitizeDigits(extractTagText(emitBody, 'CNPJ') || extractTagText(emitBody, 'CPF'));
    const supplierName = extractTagText(emitBody, 'xNome');
    const supplierTradeName = extractTagText(emitBody, 'xFant') || supplierName;
    const enderEmitBody = extractFirstBlock(emitBody, 'enderEmit');
    const supplierUf = extractTagText(enderEmitBody || emitBody, 'UF');

    const recipientCnpj = sanitizeDigits(extractTagText(destBody, 'CNPJ') || extractTagText(destBody, 'CPF'));
    const recipientName = extractTagText(destBody, 'xNome');

    const detBlocks = extractAllBlocks(infNFeBody, 'det');
    const items = detBlocks.map((det, idx) => {
      const nItemAttr = det.attrs.match(/\bnItem\s*=\s*["'](\d+)["']/i);
      const nItem = nItemAttr ? Number(nItemAttr[1]) : idx + 1;

      const prodBody = extractFirstBlock(det.inner, 'prod') || det.inner;
      const impostoBody = extractFirstBlock(det.inner, 'imposto');
      const icmsBody = extractFirstBlock(impostoBody, 'ICMS');
      const ipiBody = extractFirstBlock(impostoBody, 'IPI');

      const cProd = extractTagText(prodBody, 'cProd');
      const cEAN = cleanEanValue(extractTagText(prodBody, 'cEAN'));
      const cEANTrib = cleanEanValue(extractTagText(prodBody, 'cEANTrib')) || cEAN;
      const xProd = extractTagText(prodBody, 'xProd');
      const ncm = sanitizeDigits(extractTagText(prodBody, 'NCM'));
      const cfop = sanitizeDigits(extractTagText(prodBody, 'CFOP'));
      const isBonification = BONIFICATION_CFOPS.has(cfop);

      const uCom = extractTagText(prodBody, 'uCom') || 'UN';
      const qCom = parseXmlFloat(extractTagText(prodBody, 'qCom'), 0);
      const vUnComCents = parseXmlMoneyToCents(extractTagText(prodBody, 'vUnCom'));
      const vProdCents = parseXmlMoneyToCents(extractTagText(prodBody, 'vProd'));
      const vDescCents = parseXmlMoneyToCents(extractTagText(prodBody, 'vDesc'));
      const vFreteCents = parseXmlMoneyToCents(extractTagText(prodBody, 'vFrete'));
      const vSegCents = parseXmlMoneyToCents(extractTagText(prodBody, 'vSeg'));
      const vOutroCents = parseXmlMoneyToCents(extractTagText(prodBody, 'vOutro')) + vSegCents;

      const vIpiCents = parseXmlMoneyToCents(extractTagText(ipiBody, 'vIPI'));
      const vStCents = parseXmlMoneyToCents(extractTagText(icmsBody, 'vICMSST'));
      const vFcpStCents = parseXmlMoneyToCents(extractTagText(icmsBody, 'vFCPST'));

      const netTotalCents = vProdCents - vDescCents + vFreteCents + vIpiCents + vStCents + vFcpStCents + vOutroCents;

      const uTrib = extractTagText(prodBody, 'uTrib') || uCom;
      const rawQTrib = parseXmlFloat(extractTagText(prodBody, 'qTrib'), 0);
      const qTrib = rawQTrib > 0 ? rawQTrib : qCom;
      const rawVUnTribCents = parseXmlMoneyToCents(extractTagText(prodBody, 'vUnTrib'));
      const vUnTribCents = rawVUnTribCents > 0 ? rawVUnTribCents : vUnComCents;

      const rawFactor = qCom > 0 && qTrib > 0 ? qTrib / qCom : 1;
      const conversionFactor = Number(rawFactor.toFixed(6)) || 1;

      const divisorTrib = qTrib > 0 ? qTrib : (qCom > 0 ? qCom : 1);
      const divisorCom = qCom > 0 ? qCom : 1;
      const effectiveUnitCostCents = isBonification ? 0 : Math.round(netTotalCents / divisorTrib);
      const effectiveCommercialUnitCostCents = isBonification ? 0 : Math.round(netTotalCents / divisorCom);

      return {
        nItem,
        cProd,
        cEAN,
        cEANTrib,
        xProd,
        ncm,
        cfop,
        isBonification,
        uCom,
        qCom,
        vUnComCents,
        vProdCents,
        vDescCents,
        vFreteCents,
        vIpiCents,
        vStCents,
        vFcpStCents,
        vOutroCents,
        netTotalCents,
        uTrib,
        qTrib,
        vUnTribCents,
        conversionFactor,
        effectiveUnitCostCents,
        effectiveCommercialUnitCostCents
      };
    });

    if (items.length === 0) {
      return buildEmptyResult(`Nenhum item (<det>) encontrado na NF-e${fileName ? ` (${fileName})` : ''}.`);
    }

    const installments = extractAllBlocks(cobrBody, 'dup').map((dup, idx) => ({
      number: extractTagText(dup.inner, 'nDup') || String(idx + 1).padStart(3, '0'),
      dueDate: normalizeIsoDateOnly(extractTagText(dup.inner, 'dVenc')),
      amountCents: parseXmlMoneyToCents(extractTagText(dup.inner, 'vDup'))
    }));

    const sumItemsField = (fn) => items.reduce((acc, it) => acc + fn(it), 0);
    const productsCents = icmsTotBody
      ? parseXmlMoneyToCents(extractTagText(icmsTotBody, 'vProd'))
      : sumItemsField((it) => it.vProdCents);
    const discountCents = icmsTotBody
      ? parseXmlMoneyToCents(extractTagText(icmsTotBody, 'vDesc'))
      : sumItemsField((it) => it.vDescCents);
    const freightCents = icmsTotBody
      ? parseXmlMoneyToCents(extractTagText(icmsTotBody, 'vFrete'))
      : sumItemsField((it) => it.vFreteCents);
    const ipiCents = icmsTotBody
      ? parseXmlMoneyToCents(extractTagText(icmsTotBody, 'vIPI'))
      : sumItemsField((it) => it.vIpiCents);
    const stCents = icmsTotBody
      ? parseXmlMoneyToCents(extractTagText(icmsTotBody, 'vST'))
      : sumItemsField((it) => it.vStCents);
    const fcpstCents = icmsTotBody
      ? parseXmlMoneyToCents(extractTagText(icmsTotBody, 'vFCPST'))
      : sumItemsField((it) => it.vFcpStCents);
    const segCents = icmsTotBody ? parseXmlMoneyToCents(extractTagText(icmsTotBody, 'vSeg')) : 0;
    const otherCents =
      (icmsTotBody ? parseXmlMoneyToCents(extractTagText(icmsTotBody, 'vOutro')) : sumItemsField((it) => it.vOutroCents)) +
      segCents;
    const parsedVnf = icmsTotBody ? parseXmlMoneyToCents(extractTagText(icmsTotBody, 'vNF')) : 0;
    const invoiceTotalCents = parsedVnf > 0 ? parsedVnf : sumItemsField((it) => it.netTotalCents);

    const bonificationCents = items
      .filter((it) => it.isBonification)
      .reduce((acc, it) => acc + it.netTotalCents, 0);
    const installmentsSumCents = installments.reduce((acc, d) => acc + d.amountCents, 0);
    const netPayableCents =
      installmentsSumCents > 0
        ? installmentsSumCents
        : Math.max(0, invoiceTotalCents - bonificationCents);

    return {
      ok: true,
      accessKey,
      nfeNumber,
      serie,
      model,
      issueDate,
      issuedAt,
      supplier: {
        cnpj: supplierCnpj,
        name: supplierName,
        tradeName: supplierTradeName,
        uf: supplierUf
      },
      recipient: {
        cnpj: recipientCnpj,
        name: recipientName
      },
      totals: {
        productsCents,
        discountCents,
        freightCents,
        ipiCents,
        stCents,
        fcpstCents,
        otherCents,
        invoiceTotalCents,
        bonificationCents,
        netPayableCents
      },
      installments,
      items
    };
  } catch (err) {
    return buildEmptyResult(err?.message || 'Erro inesperado ao interpretar XML NF-e.');
  }
}
