/**
 * Motor de Inteligência, Memória de Perfil de Compra & Liberação PIX por Confiança
 * (`contact-profile-memory.js`)
 *
 * Responsabilidades:
 * 1. Classificar fidelidade do cliente (`novo` = 0, `conhecido` = 1–2, `super_cliente` = > 2 pedidos).
 * 2. Sincronizar e deduplicar múltiplos endereços (`ListaEndereco` GastroFood + `contacts.addresses`)
 *    preservando rótulos (`Casa`, `Trabalho`, `Principal`) e complementos (`Ap 14`, `Bloco`, `Referência`).
 * 3. Consolidar hábitos reais de compra (`cutlery_preference`, `preferred_fulfillment`, `preferred_payment`,
 *    `delivery_instructions`, `favorite_items`, `preparation_preferences`, `recent_orders`).
 * 4. Auto-aplicar o hábito de descartáveis/talheres (`Não.` / `Sim`) no payload do GastroFood quando o
 *    cliente já tem padrão conhecido e não pediu diferente na mensagem atual.
 * 5. Validar comprovantes PIX (OCR Vision / PDF) para Super Clientes (> 2 pedidos), liberar o pedido
 *    retido em `Status = 1` no GastroFood (`BnPedidoPagamento` -> `"Pix"`, `BnPedido` -> `Status = 2`,
 *    `EnviarPedidoParaSocket`) e imprimir cupom térmico de 40 colunas na impressora do caixa SEM pausar a IA.
 */

import {
    cleanGastrofoodUuid,
    normalizeGastrofoodPhone,
    fetchGastrofoodCustomerWithAddresses,
    resolveGastrofoodOrderNumberFromUuid,
    getPendingGastrofoodPixOrder,
    clearPendingGastrofoodPixOrder
} from './gastrofood-order-firewall.js';
import {
    normalizeSearchText,
    extractRawGastrofoodId
} from './gastrofood-menu-helper.js';
import { dispatchAvisoImpressao, normalizeThermalPrinterText } from './aviso-impressao-helper.js';
import { evaluateContactAddressStatus } from './contact-address-memory.js';
import { syncCustomerAutoLabels } from './contact-auto-labels.js';

const DEFAULT_GASTROFOOD_TOKEN =
    'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpYXQiOjE1OTgyNzA4NTksImV4cCI6MTg5MzQxMzI1OX0.mhHkRKeJgvfHmKDe4cZFKLAJKUBVplIlB5GJVBMkjQw';
const BASE_USUARIO_URL = 'https://service.xpointsolucoes.com.br:8443/v6/usuario_2.0';
const BASE_NUVEM_URL = 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem';
const PROFILE_SYNC_CACHE_TTL_MS = 5 * 60 * 1000;

const profileSyncCache = new Map();

function buildAuthHeader(token) {
    const t = String(token || DEFAULT_GASTROFOOD_TOKEN).trim();
    return t.toLowerCase().startsWith('bearer ') ? t : `Bearer ${t}`;
}

function toTitleCasePtBr(str = '') {
    const raw = String(str || '').trim();
    if (!raw) return '';
    if (raw !== raw.toUpperCase() && raw !== raw.toLowerCase()) return raw;
    const lowerWords = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'na', 'no', 'com', 'sem']);
    return raw
        .toLowerCase()
        .split(/\s+/)
        .map((w, idx) => {
            if (w.length <= 2 && idx > 0 && lowerWords.has(w)) return w;
            if (idx > 0 && lowerWords.has(w)) return w;
            return w.charAt(0).toUpperCase() + w.slice(1);
        })
        .join(' ');
}

function normalizeStreetKey(rawStreet = '') {
    return normalizeSearchText(rawStreet).replace(
        /^(?:rua|r|avenida|av|praca|pc|pca|alameda|al|travessa|tv|estrada|est|rodovia|rod|viela)\s+/i,
        ''
    );
}

function normalizeCoordStr(val = '') {
    const s = String(val ?? '').trim().replace(',', '.');
    if (!s || s === '0') return '';
    const n = Number(s);
    if (!Number.isFinite(n) || Math.abs(n) < 0.001) return '';
    return String(n);
}

function pickFreshestContinuityState(stateA = null, stateB = null) {
    const a = stateA && typeof stateA === 'object' ? stateA : null;
    const b = stateB && typeof stateB === 'object' ? stateB : null;
    if (a && !b) return a;
    if (b && !a) return b;
    if (!a && !b) return null;
    const tsA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
    const tsB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
    if (Number.isFinite(tsB) && Number.isFinite(tsA) && tsB > tsA) return b;
    return a;
}

async function readExistingDbContinuityState(db, contactId, tenantId = null) {
    if (!db || typeof db.from !== 'function' || !contactId) return null;
    try {
        let q = db.from('contacts').select('id, customer_profile').eq('id', contactId);
        if (tenantId && typeof q.eq === 'function') {
            q = q.eq('tenant_id', tenantId);
        }
        const res = typeof q.maybeSingle === 'function' ? await q.maybeSingle() : await q;
        const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
        const cs = row?.customer_profile?.continuity_state;
        return cs && typeof cs === 'object' ? cs : null;
    } catch {
        return null;
    }
}

/**
 * Classifica o nível de fidelidade do cliente:
 * - 0 pedidos: `novo`
 * - 1 a 2 pedidos: `conhecido`
 * - > 2 pedidos (3+): `super_cliente` (elegível para liberação rápida de comprovante PIX)
 */
export function computeCustomerLoyaltyTier(totalOrdersCount = 0, existingProfile = {}) {
    const count = Math.max(0, Number(totalOrdersCount || 0) || 0);
    const override = String(existingProfile?.trusted_pix_override || 'auto').trim();

    let tier = 'novo';
    let label = 'Novo Cliente';
    if (count > 2) {
        tier = 'super_cliente';
        label = 'Super Cliente';
    } else if (count >= 1) {
        tier = 'conhecido';
        label = 'Cliente Conhecido';
    }

    let trustedPixReceipt = count > 2;
    if (override === 'force_manual_validation') trustedPixReceipt = false;
    else if (override === 'force_trusted') trustedPixReceipt = true;

    return {
        tier,
        label,
        trustedPixReceipt
    };
}

/**
 * Mescla endereços existentes em `contacts.addresses` com `ListaEndereco` do GastroFood,
 * enriquecendo complementos faltantes (ex: `Ap: "14"`, `IdEndereco`) e preservando múltiplos endereços e rótulos.
 */
export function mergeGastrofoodAddressesIntoContact({
    existingAddresses = [],
    gastrofoodAddresses = [],
    rootContact = null
} = {}) {
    const result = [];

    const seedList = Array.isArray(existingAddresses) && existingAddresses.length > 0
        ? existingAddresses
        : (rootContact && (rootContact.address_street || rootContact.cep)
            ? [{
                label: 'Principal',
                cep: rootContact.cep || '',
                street: rootContact.address_street || '',
                number: rootContact.address_number || '',
                neighborhood: rootContact.address_neighborhood || '',
                city: rootContact.address_city || '',
                state: rootContact.address_state || '',
                apartment: rootContact.ap || '',
                block: rootContact.block || '',
                reference: rootContact.reference || '',
                latitude: rootContact.latitude || '',
                longitude: rootContact.longitude || ''
            }]
            : []);

    for (let i = 0; i < seedList.length; i++) {
        const a = seedList[i] || {};
        const street = String(a.street || a.address_street || '').trim();
        const number = String(a.number || a.address_number || '').trim();
        const cep = String(a.cep || '').replace(/\D/g, '').slice(0, 8);
        if (!street && !cep) continue;

        result.push({
            label: String(a.label || (i === 0 ? 'Principal' : `Endereço ${i + 1}`)).trim(),
            id_endereco: cleanGastrofoodUuid(a.id_endereco || a.IdEndereco || '') || '',
            cep,
            street,
            number,
            neighborhood: String(a.neighborhood || a.address_neighborhood || '').trim(),
            city: String(a.city || a.address_city || '').trim(),
            state: String(a.state || a.address_state || 'SP').trim().toUpperCase().slice(0, 2) || 'SP',
            apartment: String(a.apartment || a.ap || '').trim(),
            block: String(a.block || '').trim(),
            reference: String(a.reference || '').trim(),
            latitude: normalizeCoordStr(a.latitude),
            longitude: normalizeCoordStr(a.longitude),
            Distancia: String(a.Distancia || a.distancia || '').trim(),
            Tempo: String(a.Tempo || a.tempo || '').trim()
        });
    }

    const incoming = Array.isArray(gastrofoodAddresses) ? gastrofoodAddresses : [];
    for (const gf of incoming) {
        if (!gf || typeof gf !== 'object') continue;
        const gfId = cleanGastrofoodUuid(gf.IdEndereco || gf.idEndereco || '');
        const gfCep = String(gf.Cep || gf.cep || '').replace(/\D/g, '').slice(0, 8);
        const gfStreetRaw = String(gf.Logradouro || gf.logradouro || gf.street || '').trim();
        const gfStreet = toTitleCasePtBr(gfStreetRaw);
        const gfNum = String(gf.Numero || gf.numero || gf.number || '').trim();
        const gfNeighborhood = toTitleCasePtBr(gf.Bairro || gf.bairro || gf.neighborhood || '');
        const gfCity = toTitleCasePtBr(gf.Cidade || gf.cidade || gf.city || '');
        const gfUf = String(gf.Uf || gf.uf || gf.state || 'SP').trim().toUpperCase().slice(0, 2) || 'SP';
        const gfAp = String(gf.Ap || gf.ap || gf.Complemento || gf.complemento || '').trim();
        const gfBlock = String(gf.Bloco || gf.bloco || '').trim();
        const gfRef = String(gf.Referencia || gf.referencia || '').trim();
        const gfLat = normalizeCoordStr(gf.Latitude || gf.latitude);
        const gfLon = normalizeCoordStr(gf.Longitude || gf.longitude);

        if (!gfStreet && !gfCep) continue;

        const gfStreetNorm = normalizeStreetKey(gfStreet);
        const gfNumNorm = normalizeSearchText(gfNum);

        const matchIdx = result.findIndex((ex) => {
            if (gfId && ex.id_endereco && gfId === ex.id_endereco) return true;
            const exNumNorm = normalizeSearchText(ex.number);
            if (!gfNumNorm || exNumNorm !== gfNumNorm) return false;
            if (gfCep.length === 8 && ex.cep.length === 8 && gfCep === ex.cep) {
                if (!ex.apartment || !gfAp || normalizeSearchText(ex.apartment) === normalizeSearchText(gfAp)) {
                    return true;
                }
            }
            const exStreetNorm = normalizeStreetKey(ex.street);
            if (gfStreetNorm && exStreetNorm && (gfStreetNorm === exStreetNorm || gfStreetNorm.includes(exStreetNorm) || exStreetNorm.includes(gfStreetNorm))) {
                if (!ex.apartment || !gfAp || normalizeSearchText(ex.apartment) === normalizeSearchText(gfAp)) {
                    return true;
                }
            }
            return false;
        });

        if (matchIdx >= 0) {
            const cur = result[matchIdx];
            result[matchIdx] = {
                ...cur,
                id_endereco: cur.id_endereco || gfId || '',
                cep: cur.cep || gfCep,
                street: cur.street || gfStreet,
                number: cur.number || gfNum,
                neighborhood: cur.neighborhood || gfNeighborhood,
                city: cur.city || gfCity,
                state: cur.state || gfUf,
                apartment: cur.apartment || gfAp,
                block: cur.block || gfBlock,
                reference: cur.reference || gfRef,
                latitude: cur.latitude || gfLat,
                longitude: cur.longitude || gfLon
            };
        } else if (result.length < 5) {
            const autoLabel =
                result.length === 0
                    ? 'Principal'
                    : /comercial|escritorio|trabalho|empresa|loja/i.test(gfRef)
                    ? 'Trabalho'
                    : `Endereço ${result.length + 1}`;
            result.push({
                label: autoLabel,
                id_endereco: gfId || '',
                cep: gfCep,
                street: gfStreet,
                number: gfNum,
                neighborhood: gfNeighborhood,
                city: gfCity,
                state: gfUf,
                apartment: gfAp,
                block: gfBlock,
                reference: gfRef,
                latitude: gfLat,
                longitude: gfLon,
                Distancia: String(gf.Distancia || '').trim(),
                Tempo: String(gf.Tempo || '').trim()
            });
        }
    }

    return result;
}

function splitPreparationAndDeliveryNotes(rawNote = '') {
    const clean = String(rawNote || '').trim();
    if (!clean) return { prepNotes: [], deliveryNotes: [] };
    const sentences = clean
        .split(/[.;|\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);

    const prepNotes = [];
    const deliveryNotes = [];
    for (const s of sentences) {
        if (/\b(portaria|interfone|campainha|portao|portão|entregar|deixar na|recepcao|recepção|bloco|guarita)\b/i.test(s)) {
            deliveryNotes.push(s);
        } else {
            prepNotes.push(s);
        }
    }
    return { prepNotes, deliveryNotes };
}

/**
 * Consolida o perfil 360º do cliente cruzando:
 * - `gastrofoodUser` (`ValidaTelefone`: `QtdPedidos`, `IdUsuario`, `CpfCnpj`)
 * - `gastrofoodOrders` (`BnPedido` enriquecidos com itens, customizações, pagamentos e endereço)
 * - `chatMessages` (mensagens do cliente e confirmações automáticas do PDV no WhatsApp)
 * Preservando escolhas marcadas como `manual` por operadores na `Ficha do Contato`.
 */
export function buildCustomerProfileFromSources({
    existingProfile = {},
    gastrofoodUser = null,
    gastrofoodOrders = [],
    chatMessages = []
} = {}) {
    const prev = (existingProfile && typeof existingProfile === 'object') ? existingProfile : {};

    const validGfOrders = (Array.isArray(gastrofoodOrders) ? gastrofoodOrders : []).filter(
        (o) => o && Number(o.Status) !== 9 && Number(o.Status) !== 1
    );

    const distinctOrderNumbers = new Set();
    for (const o of validGfOrders) {
        if (o.CdPedido) distinctOrderNumbers.add(String(o.CdPedido).trim());
    }

    // Extrai pedidos confirmados das mensagens automáticas do PDV no WhatsApp
    let chatNoCutlerySignals = 0;
    let chatWantsCutlerySignals = 0;
    let chatDeliverySignals = 0;
    let chatPickupSignals = 0;
    const paymentCounts = new Map();
    const deliveryNotesSet = new Set();
    const prepPrefsMap = new Map();
    const favoriteItemsCounts = new Map();

    const bumpPayment = (rawPagto) => {
        const norm = normalizeSearchText(rawPagto);
        if (!norm) return;
        let canonical = '';
        if (/\bpix\b/.test(norm)) canonical = 'Pix';
        else if (/\bdebito\b/.test(norm)) canonical = 'Cartão de Débito';
        else if (/\bcredito\b|\bcartao\b/.test(norm)) canonical = 'Cartão de Crédito';
        else if (/\bdinheiro\b|\bespecie\b/.test(norm)) canonical = 'Dinheiro';
        if (canonical) {
            paymentCounts.set(canonical, (paymentCounts.get(canonical) || 0) + 1);
        }
    };

    for (const m of (Array.isArray(chatMessages) ? chatMessages : [])) {
        const txt = String(m?.text_content || '').trim();
        if (!txt) continue;
        const sender = String(m?.sender_type || '').toLowerCase();

        if (sender === 'automation' || /Segue seu pedido|SEU PEDIDO EST[ÁA] (?:SENDO PREPARADO|A CAMINHO)|SEU PEDIDO FOI CONCLU[ÍI]DO/i.test(txt)) {
            const numMatch = txt.match(/\*?Pedido\s*N[°ºo]?\s*\*?\s*:\s*\*?\s*(\d+)/i);
            const senhaMatch = !numMatch ? txt.match(/\*?Senha\s*N[°ºo]?\s*\*?\s*:\s*\*?\s*(\d+)/i) : null;
            if (numMatch && numMatch[1] && numMatch[1] !== '0') {
                distinctOrderNumbers.add(numMatch[1]);
            } else if (senhaMatch && senhaMatch[1] && senhaMatch[1] !== '0') {
                distinctOrderNumbers.add(`senha_${senhaMatch[1]}_${String(m?.timestamp || '').slice(0, 10)}`);
            }
            if (/SEU PEDIDO EST[ÁA] A CAMINHO|Informa[çc][õo]es da Entrega/i.test(txt)) {
                chatDeliverySignals++;
            }
            // Extrai itens de cupons "⭐*Segue seu pedido*⭐" enviados pelo PDV quando não vierem do BnPedido
            if (/Segue seu pedido/i.test(txt)) {
                const lines = txt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
                for (const ln of lines) {
                    const itemLineMatch = ln.match(/^(\d+)\s+([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s/-]{2,35}?)\s+R\$\s*(\d+(?:[.,]\d{2})?)/i);
                    if (itemLineMatch) {
                        const qty = Number(itemLineMatch[1] || 1) || 1;
                        const prodTitle = toTitleCasePtBr(itemLineMatch[2].trim());
                        if (prodTitle && !/^(taxa|total|subtotal|desconto|troco)/i.test(prodTitle)) {
                            if (validGfOrders.length === 0) {
                                favoriteItemsCounts.set(prodTitle, (favoriteItemsCounts.get(prodTitle) || 0) + qty);
                            }
                        }
                    }
                }
            }
        }

        if (sender === 'client') {
            const norm = normalizeSearchText(txt);
            if (/\b(sem\s+talher\w*|nao\s+precisa\s+(?:de\s+)?talher\w*|sem\s+descartave\w*|nao\s+quero\s+talher\w*)\b/.test(norm)) {
                chatNoCutlerySignals++;
            } else if (/\b(com\s+talher\w*|manda\s+talher\w*|preciso\s+de\s+talher\w*|enviar\s+talher\w*|quero\s+talher\w*)\b/.test(norm)) {
                chatWantsCutlerySignals++;
            }

            if (/\b(para\s+entrega|pode\s+entregar|deixar\s+na\s+portaria|entregar\s+na\s+portaria|^entrega\b)\b/.test(norm)) {
                chatDeliverySignals++;
            } else if (/\b(retirada|vou\s+retirar|retirar\s+na\s+loja|buscar\s+ no\s+balcao)\b/.test(norm)) {
                chatPickupSignals++;
            }

            if (/\b(cartao\s+de\s+credito|no\s+credito|^credito$|ser\s+credito|pagar\s+(?:no\s+|com\s+)?credito|pagamento\s+(?:no\s+|em\s+)?credito|\bcredito\b)\b/.test(norm)) {
                bumpPayment('Cartão de Crédito');
            }
            if (/\b(cartao\s+de\s+debito|no\s+debito|^debito$|ser\s+debito|pagar\s+(?:no\s+|com\s+)?debito|pagamento\s+(?:no\s+|em\s+)?debito|\bdebito\b)\b/.test(norm)) {
                bumpPayment('Cartão de Débito');
            }
            if (/\b(dinheiro|especie|troco\s+p(?:ara|ra))\b/.test(norm)) {
                bumpPayment('Dinheiro');
            }
            if (
                /\bpix\b/.test(norm) &&
                !/\b(nao\s+(?:vai\s+ser\s+|quero\s+|consigo\s+)?pix|mudar\s+(?:de\s+|o\s+)?pix|trocar\s+(?:de\s+|o\s+)?pix)\b/.test(norm)
            ) {
                bumpPayment('Pix');
            }
            const portariaMatch = txt.match(/([^\n.?!]*\b(?:deixar na portaria|entregar na portaria|portaria|interfone\s*\w+)[^\n.?!]*)/i);
            if (portariaMatch && portariaMatch[1]) {
                deliveryNotesSet.add(portariaMatch[1].trim());
            }
        }
    }

    // Analisa pedidos estruturados do GastroFood (BnPedido)
    let gfDeliveryOrders = 0;
    let gfPickupOrders = 0;
    let gfNoCutleryCount = 0;
    let gfWantsCutleryCount = 0;
    let totalSpentSum = 0;
    let ordersWithValue = 0;
    const recentOrders = [];

    for (const o of validGfOrders) {
        const mod = Number(o.Modulo ?? o.Module ?? 1);
        if (mod === 1) gfDeliveryOrders++;
        else if (mod === 2) gfPickupOrders++;

        const payments = Array.isArray(o.payments) ? o.payments : (Array.isArray(o.ListaPedidoPagamento) ? o.ListaPedidoPagamento : []);
        let orderPayLabel = '';
        let paymentSum = 0;
        for (const p of payments) {
            const fp = String(p?.FormaPagto || '').trim();
            if (fp && fp.toUpperCase() !== 'DINHEIRO') {
                orderPayLabel = fp;
                bumpPayment(fp);
            } else if (fp && !orderPayLabel) {
                orderPayLabel = fp;
            }
            paymentSum += Number(p?.Valor || 0) || 0;
        }
        if (orderPayLabel && orderPayLabel.toUpperCase() === 'DINHEIRO' && paymentSum > 0) {
            bumpPayment('Dinheiro');
        }

        const orderTotal = Number((paymentSum > 0 ? paymentSum : Number(o.Total || o.VrTotal || o.SubTotal || 0)).toFixed(2));
        if (orderTotal > 0) {
            totalSpentSum += orderTotal;
            ordersWithValue++;
        }

        const items = Array.isArray(o.items) ? o.items : (Array.isArray(o.ListaPedidoItem) ? o.ListaPedidoItem : []);
        const itemSummaries = [];
        const orderNotes = [];

        for (const it of items) {
            const itemName = toTitleCasePtBr(it.Descricao || it.name || 'Item');
            const qty = Number(it.Quantidade || it.amount || 1) || 1;
            const customs = Array.isArray(it.customItems) ? it.customItems : (Array.isArray(it.ListaItemCustomizado) ? it.ListaItemCustomizado : []);
            const visibleAddons = [];

            for (const c of customs) {
                const cDesc = String(c?.Descricao || c?.name || '').trim();
                const cNorm = normalizeSearchText(cDesc);
                if (!cDesc) continue;
                if (cNorm === 'nao') {
                    gfNoCutleryCount++;
                } else if (/^sim\b/.test(cNorm) && (/talher|descartave/.test(cNorm) || Number(c?.Valor || 0) === 0.5)) {
                    gfWantsCutleryCount++;
                } else {
                    visibleAddons.push(toTitleCasePtBr(cDesc));
                }
            }

            const favLabel = visibleAddons.length > 0
                ? `${itemName} (${visibleAddons.slice(0, 4).join(', ')})`
                : itemName;
            favoriteItemsCounts.set(favLabel, (favoriteItemsCounts.get(favLabel) || 0) + qty);

            itemSummaries.push(`${qty}x ${favLabel}`);

            const comp = String(it.Complemento || it.complement || '').trim();
            if (comp) {
                orderNotes.push(comp);
                const { prepNotes, deliveryNotes } = splitPreparationAndDeliveryNotes(comp);
                for (const dn of deliveryNotes) deliveryNotesSet.add(dn);
                for (const pn of prepNotes) {
                    const key = `${itemName.toLowerCase()}:${normalizeSearchText(pn)}`;
                    if (!prepPrefsMap.has(key)) {
                        prepPrefsMap.set(key, `${itemName}: ${pn}`);
                    }
                }
            }
        }

        const addrObj = o.address || {};
        const addrStreet = toTitleCasePtBr(addrObj.Logradouro || addrObj.logradouro || '');
        const addrNum = String(addrObj.Numero || addrObj.numero || '').trim();
        const addrAp = String(addrObj.Ap || addrObj.ap || addrObj.Complemento || '').trim();
        const addrBairro = toTitleCasePtBr(addrObj.Bairro || addrObj.bairro || '');
        const addrSummary = addrStreet
            ? `${addrStreet}${addrNum ? `, ${addrNum}` : ''}${addrAp ? ` (${/^ap/i.test(addrAp) ? addrAp : `Ap ${addrAp}`})` : ''}${addrBairro ? ` - ${addrBairro}` : ''}`
            : '';

        recentOrders.push({
            order_number: String(o.CdPedido || '').trim(),
            order_id: cleanGastrofoodUuid(o.PedidoId || o.IdPedido || ''),
            date: String(o.DataHora || '').trim(),
            items_summary: itemSummaries.join(' + ') || 'Pedido GastroFood',
            notes: orderNotes.join(' | '),
            total: orderTotal,
            fulfillment: mod === 2 ? 'pickup' : 'delivery',
            payment_method: orderPayLabel || '',
            address_summary: addrSummary
        });
    }

    // Preserva pedidos recentes já salvos na ficha que não vieram neste lote (evitando duplicatas UUID vs inteiro CdPedido)
    const knownOrderIds = new Set(
        recentOrders.map((ro) => cleanGastrofoodUuid(ro.order_id)).filter(Boolean)
    );
    const prevRecent = Array.isArray(prev.recent_orders) ? prev.recent_orders : [];
    for (const pr of prevRecent) {
        if (!pr?.order_number) continue;
        const prNumStr = String(pr.order_number).trim();
        const prNumAsUuid = cleanGastrofoodUuid(prNumStr);
        const prOrderId = cleanGastrofoodUuid(pr.order_id || '') || prNumAsUuid;

        if (prOrderId && knownOrderIds.has(prOrderId)) {
            continue;
        }
        if (!prNumAsUuid) {
            distinctOrderNumbers.add(prNumStr);
        }
        if (!recentOrders.some((ro) => ro.order_number === prNumStr || (prOrderId && cleanGastrofoodUuid(ro.order_id) === prOrderId))) {
            recentOrders.push(pr);
            if (prOrderId) knownOrderIds.add(prOrderId);
        }
    }
    recentOrders.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    const gfQtdPedidos = Math.max(0, Number(gastrofoodUser?.QtdPedidos || 0) || 0);
    const prevCount = Math.max(0, Number(prev.total_orders_count || 0) || 0);
    const totalOrdersCount = Math.max(gfQtdPedidos, validGfOrders.length, distinctOrderNumbers.size, prevCount);

    const loyalty = computeCustomerLoyaltyTier(totalOrdersCount, prev);

    // Determina modalidade habitual (preservando edição manual do operador)
    let preferredFulfillment = prev.preferred_fulfillment || 'ask';
    const fulfillmentSource = prev.preferred_fulfillment_source === 'manual' ? 'manual' : 'auto';
    if (fulfillmentSource !== 'manual') {
        const totalDelivery = gfDeliveryOrders * 2 + chatDeliverySignals;
        const totalPickup = gfPickupOrders * 2 + chatPickupSignals;
        if (totalDelivery >= 2 && totalPickup === 0) {
            preferredFulfillment = 'delivery';
        } else if (totalDelivery >= 3 && totalDelivery >= totalPickup * 4) {
            preferredFulfillment = 'delivery';
        } else if (totalPickup >= 2 && totalDelivery === 0) {
            preferredFulfillment = 'pickup';
        } else if (prev.preferred_fulfillment && prev.preferred_fulfillment !== 'ask') {
            preferredFulfillment = prev.preferred_fulfillment;
        } else {
            preferredFulfillment = 'ask';
        }
    }

    // Determina preferência de talheres descartáveis (preservando edição manual do operador)
    let cutleryPreference = prev.cutlery_preference || 'ask';
    const cutlerySource = prev.cutlery_preference_source === 'manual' ? 'manual' : 'auto';
    if (cutlerySource !== 'manual') {
        const noCutleryScore = gfNoCutleryCount + chatNoCutlerySignals;
        const wantsCutleryScore = gfWantsCutleryCount + chatWantsCutlerySignals;
        if (noCutleryScore >= 1 && wantsCutleryScore === 0) {
            cutleryPreference = 'no_cutlery';
        } else if (noCutleryScore >= 2 && noCutleryScore >= wantsCutleryScore * 3) {
            cutleryPreference = 'no_cutlery';
        } else if (wantsCutleryScore >= 2 && noCutleryScore === 0) {
            cutleryPreference = 'wants_cutlery';
        } else if (prev.cutlery_preference && prev.cutlery_preference !== 'ask') {
            cutleryPreference = prev.cutlery_preference;
        } else {
            cutleryPreference = 'ask';
        }
    }

    // Pagamento habitual
    let preferredPayment = String(prev.preferred_payment || '').trim();
    if (prev.preferred_payment_source !== 'manual' && paymentCounts.size > 0) {
        preferredPayment = [...paymentCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }

    // Instruções habituais de entrega (ex: "Deixar na portaria")
    const autoDeliveryNote = [...deliveryNotesSet][0] || '';
    const deliveryInstructions =
        prev.delivery_instructions_source === 'manual'
            ? String(prev.delivery_instructions || '').trim()
            : (String(prev.delivery_instructions || '').trim() || autoDeliveryNote);

    const favoriteItems = favoriteItemsCounts.size > 0
        ? [...favoriteItemsCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6)
            .map(([label]) => label)
        : (Array.isArray(prev.favorite_items) ? prev.favorite_items : []);

    const mergedPrepPrefs = Array.from(
        new Set([
            ...prepPrefsMap.values(),
            ...(Array.isArray(prev.preparation_preferences) ? prev.preparation_preferences : [])
        ])
    ).slice(0, 8);

    const computedAvgTicket = ordersWithValue > 0
        ? Number((totalSpentSum / ordersWithValue).toFixed(2))
        : Number(prev.average_ticket || 0);
    const computedTotalSpent = ordersWithValue > 0
        ? Number(Math.max(totalSpentSum, Number(prev.total_spent || 0)).toFixed(2))
        : Number(prev.total_spent || 0);

    const gastrofoodCodigo = String(
        gastrofoodUser?.Codigo ?? gastrofoodUser?.codigo ?? prev.gastrofood_codigo ?? ''
    ).trim().slice(0, 20);

    const preservedContinuityState =
        prev.continuity_state && typeof prev.continuity_state === 'object'
            ? prev.continuity_state
            : null;

    return {
        ...prev,
        version: 1,
        ...(gastrofoodCodigo ? { gastrofood_codigo: gastrofoodCodigo } : {}),
        ...(preservedContinuityState ? { continuity_state: preservedContinuityState } : {}),
        customer_tier: loyalty.tier,
        customer_tier_label: loyalty.label,
        total_orders_count: totalOrdersCount,
        gastrofood_orders_count: Math.max(gfQtdPedidos, validGfOrders.length),
        trusted_pix_receipt: loyalty.trustedPixReceipt,
        trusted_pix_override: String(prev.trusted_pix_override || 'auto'),
        total_spent: computedTotalSpent,
        average_ticket: computedAvgTicket,
        last_order_at: recentOrders[0]?.date || prev.last_order_at || null,
        preferred_fulfillment: preferredFulfillment,
        preferred_fulfillment_source: fulfillmentSource,
        cutlery_preference: cutleryPreference,
        cutlery_preference_source: cutlerySource,
        preferred_payment: preferredPayment,
        preferred_payment_source: prev.preferred_payment_source || 'auto',
        delivery_instructions: deliveryInstructions,
        delivery_instructions_source: prev.delivery_instructions_source || 'auto',
        favorite_items: favoriteItems,
        preparation_preferences: mergedPrepPrefs,
        recent_orders: recentOrders.slice(0, 10),
        last_synced_at: new Date().toISOString()
    };
}

function doesClientTextOverrideCutlery(recentClientText = '', defaultPref = 'no_cutlery') {
    const norm = normalizeSearchText(recentClientText);
    if (!norm) return false;
    if (defaultPref === 'no_cutlery') {
        // Cliente pediu explicitamente COM talher hoje
        if (/\b(com\s+talher\w*|manda\s+talher\w*|mandar\s+talher\w*|preciso\s+de\s+talher\w*|quero\s+talher\w*|enviar\s+talher\w*|incluir\s+talher\w*|adiciona\w*\s+talher\w*)\b/.test(norm)) {
            return true;
        }
    } else if (defaultPref === 'wants_cutlery') {
        if (/\b(sem\s+talher\w*|nao\s+precisa\s+(?:de\s+)?talher\w*|sem\s+descartave\w*)\b/.test(norm)) {
            return true;
        }
    }
    return false;
}

/**
 * Auto-aplica a preferência conhecida de talheres/descartáveis (`Não.` R$ 0,00 ou `Sim`) nos itens do pedido
 * caso o passo obrigatório de descartáveis ainda não tenha sido preenchido pela LLM e o cliente não tenha pedido o oposto hoje.
 */
export function applyCustomerProfileDefaultsToOrderPayload({
    payload,
    customerProfile = null,
    catalog = null,
    recentClientText = ''
} = {}) {
    if (!payload || typeof payload !== 'object' || !customerProfile) {
        return { payload, autoAppliedCutleryCount: 0 };
    }

    const pref = customerProfile.cutlery_preference;
    if (pref !== 'no_cutlery' && pref !== 'wants_cutlery') {
        return { payload, autoAppliedCutleryCount: 0 };
    }

    if (doesClientTextOverrideCutlery(recentClientText, pref)) {
        return { payload, autoAppliedCutleryCount: 0 };
    }

    const cloned = structuredClone(payload);
    const jsOrder = (cloned.jsOrder && typeof cloned.jsOrder === 'object') ? cloned.jsOrder : cloned;
    const items = Array.isArray(jsOrder.items) ? jsOrder.items : [];
    const catalogProducts = Array.isArray(catalog?.produtos) ? catalog.produtos : [];
    const getSteps = (pid) => {
        if (!pid || !catalog?.passosByProduto) return [];
        if (catalog.passosByProduto instanceof Map) {
            return catalog.passosByProduto.get(pid) || catalog.passosByProduto.get(String(pid).toLowerCase()) || [];
        }
        return catalog.passosByProduto[pid] || catalog.passosByProduto[String(pid).toLowerCase()] || [];
    };

    let autoAppliedCutleryCount = 0;

    for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const itemCode = extractRawGastrofoodId(item.code || item.codigo || '');
        const itemId = extractRawGastrofoodId(item.id || '');
        const itemNameNorm = normalizeSearchText(item.name || '');

        const matchedProd = catalogProducts.find((p) => {
            if (itemId && String(p.id || '').toUpperCase() === itemId.toUpperCase()) return true;
            if (itemCode && p.codigo && String(p.codigo).trim() === itemCode) return true;
            if (itemNameNorm && normalizeSearchText(p.name) === itemNameNorm) return true;
            return false;
        });

        if (!matchedProd) continue;
        const steps = getSteps(matchedProd.id);
        if (!Array.isArray(steps) || steps.length === 0) continue;

        const customList = Array.isArray(item.itemsCuston) ? item.itemsCuston : [];

        for (const st of steps) {
            if (!st || st.ativo === false) continue;
            const questionNorm = normalizeSearchText(`${st.pergunta || ''} ${st.sub_titulo || ''}`);
            const isCutleryStep = /\b(descartave\w*|talher\w*)\b/.test(questionNorm);
            if (!isCutleryStep) continue;

            const rawStepId = extractRawGastrofoodId(st.raw_passo_id || st.id || '');
            const alreadySelected = customList.some((c) => {
                const cStep = extractRawGastrofoodId(c?.fkPasso || c?.stepId || '');
                if (rawStepId && cStep && cStep.toUpperCase() === rawStepId.toUpperCase()) return true;
                const cCode = String(c?.code || c?.codigo || '').trim();
                return (st.opcoes || []).some((o) => cCode && String(o?.codigo || '').trim() === cCode);
            });

            if (alreadySelected) continue;

            const targetOption = (st.opcoes || []).find((o) => {
                if (!o || o.ativo === false) return false;
                const dNorm = normalizeSearchText(o.descricao || '');
                if (pref === 'no_cutlery') {
                    return dNorm === 'nao' || dNorm.startsWith('nao ') || dNorm.startsWith('sem ');
                }
                return dNorm === 'sim' || dNorm.startsWith('sim ') || dNorm.startsWith('com ');
            });

            if (targetOption) {
                customList.push({
                    ...(targetOption.produto_opcao_id ? { id: extractRawGastrofoodId(targetOption.produto_opcao_id) } : {}),
                    code: String(targetOption.codigo || extractRawGastrofoodId(targetOption.id)),
                    codePdv: String(targetOption.codigo_pdv || targetOption.codigo || 'C'),
                    name: String(targetOption.descricao || '').trim(),
                    amount: 1,
                    price: Number(targetOption.preco || 0),
                    numberPasso: Number(st.numero_passo ?? 1) || 1,
                    typeCalc: Number(st.tipo_calc_custom ?? 0) || 0,
                    fkPasso: String(rawStepId)
                });
                item.itemsCuston = customList;
                autoAppliedCutleryCount++;
            }
        }
    }

    return {
        payload: cloned,
        autoAppliedCutleryCount
    };
}

/**
 * Monta a seção de prompt injetada na IA Luna com toda a inteligência conhecida sobre o cliente.
 */
export function buildCustomerProfilePromptSection(contactInfo = {}) {
    const profile = contactInfo?.customer_profile;
    if (!profile || typeof profile !== 'object' || Object.keys(profile).length === 0) {
        return '';
    }

    const tier = profile.customer_tier || 'novo';
    const totalOrders = Number(profile.total_orders_count || 0);
    const addressStatus = evaluateContactAddressStatus(contactInfo);

    const tierHeader =
        tier === 'super_cliente'
            ? `⭐ SUPER CLIENTE / CLIENTE ANTIGO DA CASA (${totalOrders} pedidos concluídos • Alta Confiança)`
            : tier === 'conhecido'
            ? `Cliente Conhecido (${totalOrders} pedido(s) anterior(es))`
            : `Novo Cliente (1º atendimento / sem pedidos concluídos registrados)`;

    const lines = [
        `\n\n### PERFIL DE COMPRA, HISTÓRICO & MEMÓRIA INTELIGENTE DESTE CLIENTE ###`,
        `- Classificação de Fidelidade: ${tierHeader}`
    ];

    if (profile.cutlery_preference === 'no_cutlery') {
        lines.push(
            `- HÁBITO DE TALHERES DESCARTÁVEIS (REGRA ATIVA): Este cliente historicamente NÃO pede talheres descartáveis. ` +
            `NÃO pergunte sobre talheres descartáveis! Siga automaticamente o padrão "Sem talheres descartáveis (Grátis)" e apenas mencione "Descartáveis: Não" no resumo final (só inclua talheres se o cliente pedir explicitamente hoje).`
        );
    } else if (profile.cutlery_preference === 'wants_cutlery') {
        lines.push(
            `- HÁBITO DE TALHERES DESCARTÁVEIS: Este cliente costuma pedir talheres descartáveis. Já considere a opção com talheres por padrão e mostre claramente no resumo.`
        );
    }

    if (profile.preferred_fulfillment === 'delivery') {
        if (addressStatus.hasMultipleValidAddresses) {
            const addrChoices = addressStatus.validAddresses
                .map((a, idx) => `${idx + 1}) ${a.label}: ${a.formattedSummary}`)
                .join(' | ');
            lines.push(
                `- HÁBITO DE ENTREGA + MÚLTIPLOS ENDEREÇOS (REGRA ATIVA): Este cliente SEMPRE pede para ENTREGA e possui ${addressStatus.validAddressesCount} endereços na ficha (${addrChoices}). ` +
                `NÃO pergunte "Entrega ou Retirada na loja?"! Siga direto como ENTREGA e pergunte apenas em qual dos endereços cadastrados ele está hoje.`
            );
        } else if (addressStatus.hasCompleteAddress) {
            lines.push(
                `- HÁBITO DE ENTREGA (REGRA ATIVA): Este cliente SEMPRE pede para ENTREGA no endereço cadastrado (${addressStatus.formattedSummary}). ` +
                `NÃO pergunte "Entrega ou Retirada na loja?"! Siga direto como ENTREGA, chame "Validar_cliente_cadastrado" + "Calcular_taxa_entrega_gastrofood" para esse endereço salvo e já apresente o endereço e a taxa calculada no resumo do pedido.`
            );
        } else {
            lines.push(
                `- HÁBITO DE ENTREGA: Este cliente costuma pedir para ENTREGA (não pergunte "Entrega ou Retirada?", siga direto solicitando apenas CEP e número se ainda não houver endereço).`
            );
        }
    } else if (profile.preferred_fulfillment === 'pickup') {
        lines.push(
            `- HÁBITO DE RETIRADA: Este cliente costuma retirar os pedidos no balcão da loja. Confirme brevemente no resumo como Retirada na loja.`
        );
    }

    if (profile.delivery_instructions) {
        lines.push(`- Observação Habitual de Entrega: "${profile.delivery_instructions}" (mantenha nas observações se o cliente confirmar entrega no mesmo local).`);
    }
    if (profile.preferred_payment) {
        lines.push(
            `- Forma de Pagamento Habitual: ${profile.preferred_payment} (apenas histórico informativo — PROIBIDO pré-selecionar ou assumir no resumo sem perguntar a forma de pagamento no atendimento atual).`
        );
    }
    if (Array.isArray(profile.favorite_items) && profile.favorite_items.length > 0) {
        lines.push(`- Pratos Mais Pedidos pelo Cliente: ${profile.favorite_items.join(' | ')}.`);
    }
    if (Array.isArray(profile.preparation_preferences) && profile.preparation_preferences.length > 0) {
        lines.push(`- Preferências Conhecidas de Preparo: ${profile.preparation_preferences.join(' | ')}.`);
    }
    if (Array.isArray(profile.recent_orders) && profile.recent_orders.length > 0) {
        const recentBrief = profile.recent_orders
            .slice(0, 3)
            .map((o) => {
                const pendingTag = o.payment_pending_pix === true ? ' [PIX PENDENTE NÃO PAGO]' : '';
                return `#${o.order_number || '?'} (${String(o.date || '').slice(0, 10)})${pendingTag}: ${o.items_summary} — R$ ${Number(o.total || 0).toFixed(2).replace('.', ',')}`;
            })
            .join(' ; ');
        lines.push(`- Últimos Pedidos Registrados: ${recentBrief}`);
    }

    // Regra crítica de comprovante PIX por nível de confiança
    if (profile.trusted_pix_receipt === true) {
        lines.push(
            `- 🟢 PROTOCOLO ESPECIAL DE COMPROVANTE PIX PARA SUPER CLIENTE (> 2 PEDIDOS NA CASA):\n` +
            `  • Se este cliente enviar uma imagem ou PDF de COMPROVANTE DE PAGAMENTO PIX (seja após pagar pelo link Pix / Copia e Cola ou diretamente na chave PIX da loja):\n` +
            `  • NÃO chame "Escalar_humano" e NÃO diga "Vou chamar uma pessoa responsável"! Em vez disso, chame IMEDIATAMENTE a ferramenta "Confirmar_comprovante_pix_cliente_antigo" passando o valor esperado do pedido e o resumo OCR do comprovante.\n` +
            `  • Se a ferramenta confirmar "ok: true", agradeça o envio do comprovante com carinho e avise que, como ele já é cliente especial da casa, o pedido já foi liberado diretamente para preparo na cozinha! (Somente chame "Escalar_humano" se a ferramenta retornar divergência de valor ou comprovante inválido).`
        );
    } else {
        lines.push(
            `- 🔒 PROTOCOLO DE SEGURANÇA PIX PARA CLIENTE NOVO / ATÉ 2 PEDIDOS (${totalOrders} pedido(s)):\n` +
            `  • Se este cliente enviar imagem/PDF de comprovante PIX manual sem confirmação automática via QR Code online, NUNCA libere o pedido sozinho: chame "Escalar_humano" (motivo: "validar comprovante pix 1o pedido") para que um operador confira o pagamento no banco.`
        );
    }

    return lines.join('\n') + '\n';
}

export const formatCustomerProfileForPrompt = buildCustomerProfilePromptSection;

function parseBrlCurrencyAmounts(text = '') {
    const amounts = [];
    const regex = /R\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{2})|\d+(?:[.,]\d{2}))/gi;
    let m;
    while ((m = regex.exec(String(text || ''))) !== null) {
        const raw = m[1];
        const normalized = raw.includes(',')
            ? raw.replace(/\./g, '').replace(',', '.')
            : raw;
        const val = Number(normalized);
        if (Number.isFinite(val) && val > 0) {
            amounts.push(Number(val.toFixed(2)));
        }
    }
    return amounts;
}

/**
 * Verifica se o texto OCR / análise multimodal corresponde a um comprovante PIX real,
 * se o valor pago confere com o total do pedido e se o cliente tem histórico (> 2 pedidos)
 * para liberação automática com cupom térmico no caixa.
 */
export function evaluatePixReceiptVerification({
    customerProfile = {},
    receiptAnalysisText = '',
    expectedOrderTotal = null
} = {}) {
    const text = String(receiptAnalysisText || '').trim();
    const norm = normalizeSearchText(text);

    const hasReceiptKeyword = /\b(comprovante|transferencia|pix\s+enviado|pix\s+realizado|pagamento\s+realizado|transacao\s+pix|autenticacao|id\s+da\s+transacao)\b/.test(norm);
    const hasPixSignal = /\bpix\b/.test(norm) || /\be\d{18,32}\b/i.test(text);
    const isPixReceipt = Boolean(text && hasReceiptKeyword && hasPixSignal);

    const amounts = parseBrlCurrencyAmounts(text);
    const expected = Number(expectedOrderTotal);
    const hasExpected = Number.isFinite(expected) && expected > 0;

    let extractedAmount = amounts[0] ?? null;
    let amountMatches = !hasExpected;
    if (hasExpected && amounts.length > 0) {
        const exact = amounts.find((a) => Math.abs(a - expected) <= 0.05);
        if (exact !== undefined) {
            extractedAmount = exact;
            amountMatches = true;
        } else {
            amountMatches = false;
        }
    } else if (hasExpected && amounts.length === 0) {
        amountMatches = false;
    }

    const payerMatch = text.match(/Pagador\s*:\s*([^\n|-]+)/i);
    const receiverMatch = text.match(/Recebedor\s*:\s*([^\n|-]+)/i);
    const payerName = payerMatch ? payerMatch[1].trim() : '';
    const receiverName = receiverMatch ? receiverMatch[1].trim() : '';

    const loyalty = computeCustomerLoyaltyTier(customerProfile?.total_orders_count || 0, customerProfile);
    const isTrustedCustomer = customerProfile?.trusted_pix_receipt === true || loyalty.trustedPixReceipt === true;

    if (!isPixReceipt) {
        return {
            isPixReceipt: false,
            extractedAmount,
            amountMatches: false,
            payerName,
            receiverName,
            eligibleForAutoRelease: false,
            reason: 'not_a_pix_receipt',
            shouldEscalateToHuman: true
        };
    }

    if (!isTrustedCustomer) {
        return {
            isPixReceipt: true,
            extractedAmount,
            amountMatches,
            payerName,
            receiverName,
            eligibleForAutoRelease: false,
            reason: 'insufficient_order_history',
            shouldEscalateToHuman: true
        };
    }

    if (!amountMatches) {
        return {
            isPixReceipt: true,
            extractedAmount,
            amountMatches: false,
            payerName,
            receiverName,
            eligibleForAutoRelease: false,
            reason: 'amount_mismatch',
            shouldEscalateToHuman: true
        };
    }

    return {
        isPixReceipt: true,
        extractedAmount,
        amountMatches: true,
        payerName,
        receiverName,
        eligibleForAutoRelease: true,
        reason: 'approved_trusted_customer_pix_receipt',
        shouldEscalateToHuman: false
    };
}

/**
 * Libera o pedido PIX de Super Cliente (> 2 pedidos) no GastroFood (`Status = 1` -> `Status = 2`,
 * `FormaPagto = "Pix"` + `EnviarPedidoParaSocket`) e imprime recado térmico de 40 colunas na impressora
 * do estabelecimento avisando o caixa para apenas conferir o PIX no banco — SEM pausar a IA!
 */
export async function confirmTrustedCustomerPixOrderAndNotifyPrinter({
    tenantId,
    conversationId,
    contactInfo = {},
    companySettings = {},
    pedidoId = '',
    cdPedido = '',
    expectedOrderTotal = null,
    receiptAnalysisText = '',
    fetchImpl = fetch,
    logFn = null
} = {}) {
    const profile = contactInfo?.customer_profile || {};
    const storeId = cleanGastrofoodUuid(companySettings?.gfood_store_id || '');
    const normPhone = normalizeGastrofoodPhone(contactInfo?.phone || '');

    const pendingPix = getPendingGastrofoodPixOrder({
        tenantId,
        conversationId,
        storeId,
        phone: normPhone
    });

    const resolvedPedidoId = cleanGastrofoodUuid(pedidoId || pendingPix?.pedidoId || '');
    const resolvedCdPedido = String(cdPedido || pendingPix?.cdPedido || '').replace(/[{}#\s]/g, '').trim();

    const verification = evaluatePixReceiptVerification({
        customerProfile: profile,
        receiptAnalysisText,
        expectedOrderTotal
    });

    if (!verification.eligibleForAutoRelease) {
        return {
            ok: false,
            releasedInGastrofood: false,
            printedThermalAlert: false,
            pausedAi: false,
            verification,
            pedidoId: resolvedPedidoId,
            cdPedido: resolvedCdPedido
        };
    }

    const token =
        companySettings?.pedido_json_token ||
        companySettings?.status_pedido_json_token ||
        DEFAULT_GASTROFOOD_TOKEN;
    const headers = {
        Authorization: buildAuthHeader(token),
        'Content-Type': 'application/json',
        Accept: 'application/json'
    };

    let releasedInGastrofood = false;
    if (resolvedPedidoId) {
        try {
            // 1. Atualiza FormaPagto em BnPedidoPagamento para "Pix" (evitando que saia como DINHEIRO)
            const listPagRes = await fetchImpl(
                `${BASE_NUVEM_URL}/BnPedido(${resolvedPedidoId})/ListaPedidoPagamento`,
                { method: 'GET', headers: { Authorization: headers.Authorization, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) }
            );
            if (listPagRes.ok) {
                const pagJson = await listPagRes.json();
                const pagRows = Array.isArray(pagJson?.value) ? pagJson.value : [];
                for (const pag of pagRows) {
                    const idPag = cleanGastrofoodUuid(pag?.IdPedidoPagamento || '');
                    if (idPag) {
                        await fetchImpl(`${BASE_NUVEM_URL}/BnPedidoPagamento(${idPag})`, {
                            method: 'PATCH',
                            headers,
                            body: JSON.stringify({ FormaPagto: 'Pix' }),
                            signal: AbortSignal.timeout(8000)
                        });
                    }
                }
            }

            // 2. Avança BnPedido de Status = 1 (Aguardando Pagto Online) para Status = 2 (Pronto p/ Integrar no PDV)
            const patchOrderRes = await fetchImpl(`${BASE_NUVEM_URL}/BnPedido(${resolvedPedidoId})`, {
                method: 'PATCH',
                headers,
                body: JSON.stringify({ Status: 2 }),
                signal: AbortSignal.timeout(8000)
            });

            // 3. Notifica o socket do Gestor/PDV DataDivas para imprimir imediatamente na cozinha
            const socketRes = await fetchImpl(`${BASE_NUVEM_URL}/PedidoService/EnviarPedidoParaSocket`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ AIdPedido: `{${resolvedPedidoId}}` }),
                signal: AbortSignal.timeout(8000)
            });

            releasedInGastrofood = Boolean(patchOrderRes?.ok || socketRes?.ok);
        } catch (err) {
            console.warn('[CustomerProfileMemory] Aviso ao liberar BnPedido PIX no GastroFood:', err?.message || err);
        }
    }

    // Limpa trava de PIX pendente da conversa após liberação
    clearPendingGastrofoodPixOrder({
        tenantId,
        conversationId,
        storeId,
        phone: normPhone
    });

    // 4. Imprime recado de conferência de PIX na impressora térmica do estabelecimento (SEM pausar a IA!)
    const customerName = String(contactInfo?.name || verification.payerName || 'Cliente').trim();
    const amountValue = verification.extractedAmount ?? expectedOrderTotal ?? 0;
    const formattedAmount = Number(amountValue) > 0
        ? `R$ ${Number(amountValue).toFixed(2).replace('.', ',')}`
        : 'valor no WhatsApp';
    const orderTag = resolvedCdPedido ? `Pedido #${resolvedCdPedido}` : (resolvedPedidoId ? `Pedido ${resolvedPedidoId.slice(0, 8)}` : 'Pedido WhatsApp');
    const ordersCount = Number(profile.total_orders_count || 3);

    const rawThermalMsg =
        `ATENCAO: CONFIRMAR PIX CLIENTE ANTIGO (${ordersCount} PEDIDOS) - ${customerName} | ${orderTag} (${formattedAmount}). ` +
        `ENVIARAM COMPROVANTE NO WHATSAPP. FALTA SO CONFIRMAR O PIX NO BANCO, PODE SEGUIR O PEDIDO!`;
    const thermalMsg = normalizeThermalPrinterText(rawThermalMsg, 180);

    const resolvedEstab = String(
        companySettings?.aviso_impressao_estabelecimento ||
        companySettings?.gfood_slug ||
        ''
    ).trim();
    const printerSettings = {
        ...companySettings,
        ...(resolvedEstab ? { aviso_impressao_estabelecimento: resolvedEstab } : {}),
        aviso_impressao_impressora: String(companySettings?.aviso_impressao_impressora || 'CAIXA').trim()
    };

    const printResult = await dispatchAvisoImpressao({
        companySettings: printerSettings,
        message: thermalMsg,
        action: 'Aviso Impressao Confirmar PIX Cliente Antigo',
        tenantId,
        logFn,
        fetchImpl
    });

    return {
        ok: true,
        releasedInGastrofood,
        printedThermalAlert: Boolean(printResult?.dispatched),
        pausedAi: false,
        thermalMessage: thermalMsg,
        verification,
        pedidoId: resolvedPedidoId,
        cdPedido: resolvedCdPedido
    };
}

/**
 * Busca dados reais do cliente no GastroFood (`ValidaTelefone` -> `ListaEndereco` -> `BnPedido` com itens/pagamentos)
 * + histórico de mensagens no Supabase, reconstrói `customer_profile` + `addresses` e salva em `public.contacts`.
 */
export async function syncAndPersistContactProfile({
    supabase,
    tenantId,
    contactInfo,
    companySettings = {},
    forceGastrofoodFetch = false,
    fetchImpl = fetch
} = {}) {
    if (!contactInfo || !contactInfo.id || !supabase) return contactInfo;

    const cacheKey = `${tenantId}:${contactInfo.id}`;
    if (!forceGastrofoodFetch) {
        const cached = profileSyncCache.get(cacheKey);
        if (cached && (Date.now() - cached.timestamp) < PROFILE_SYNC_CACHE_TTL_MS && contactInfo.customer_profile?.version) {
            return contactInfo;
        }
    }

    const normPhone = normalizeGastrofoodPhone(contactInfo.phone || '');
    const storeId = cleanGastrofoodUuid(companySettings?.gfood_store_id || '');
    const token =
        companySettings?.cliente_json_token ||
        companySettings?.pedido_json_token ||
        companySettings?.status_pedido_json_token ||
        DEFAULT_GASTROFOOD_TOKEN;
    const headers = {
        Authorization: buildAuthHeader(token),
        'Content-Type': 'application/json',
        Accept: 'application/json'
    };

    let gastrofoodUser = null;
    let listaEndereco = [];
    let gastrofoodOrders = [];

    // 1. Consulta GastroFood caso o tenant tenha integração configurada
    const hasGastrofoodIntegration = Boolean(
        storeId || companySettings?.cliente_json_url || companySettings?.pedido_json_url
    );

    if (hasGastrofoodIntegration && normPhone.length >= 10) {
        try {
            const clienteUrl = companySettings?.cliente_json_url || `${BASE_USUARIO_URL}/LoginService/ValidaTelefone`;
            const lookup = await fetchGastrofoodCustomerWithAddresses({
                rawPhone: normPhone,
                clienteUrl,
                storeId,
                companySettings,
                token,
                fetchImpl
            });

            if (lookup?.cadastrado && lookup.idUsuario) {
                gastrofoodUser = lookup.dados_cadastro || { IdUsuario: lookup.idUsuario };
                listaEndereco = Array.isArray(gastrofoodUser.ListaEndereco) ? gastrofoodUser.ListaEndereco : [];

                const siblingIds = Array.isArray(lookup.siblingUserIds) && lookup.siblingUserIds.length > 0
                    ? lookup.siblingUserIds
                    : [cleanGastrofoodUuid(lookup.idUsuario)].filter(Boolean);

                if (siblingIds.length > 0) {
                    try {
                        let rawOrders = Array.isArray(lookup.storeOrders) && lookup.storeOrders.length > 0
                            ? lookup.storeOrders
                            : null;

                        if (!rawOrders) {
                            const userClause = siblingIds.length === 1
                                ? `FkUsuarioCliente eq ${siblingIds[0]}`
                                : `(${siblingIds.map((id) => `FkUsuarioCliente eq ${id}`).join(' or ')})`;
                            const filterParts = [userClause];
                            if (storeId) filterParts.push(`FkUsuarioEstab eq ${storeId}`);
                            const bnUrl =
                                `${BASE_NUVEM_URL}/BnPedido?$filter=${encodeURIComponent(filterParts.join(' and '))}` +
                                `&$orderby=${encodeURIComponent('DataHora desc')}&$top=8`;
                            const bnRes = await fetchImpl(bnUrl, {
                                method: 'GET',
                                headers: { Authorization: headers.Authorization, Accept: 'application/json' },
                                signal: AbortSignal.timeout(8000)
                            });
                            if (bnRes.ok) {
                                const bnJson = await bnRes.json();
                                rawOrders = Array.isArray(bnJson?.value) ? bnJson.value : [];
                            } else {
                                rawOrders = [];
                            }
                        }

                        // Enriquece até os 5 pedidos concluídos mais recentes com itens + customizações + pagamento
                        const validTop = rawOrders.filter((r) => Number(r?.Status) !== 9 && Number(r?.Status) !== 1).slice(0, 5);
                        gastrofoodOrders = await Promise.all(
                            validTop.map(async (ord) => {
                                const pid = cleanGastrofoodUuid(ord.PedidoId || ord.IdPedido || '');
                                if (!pid) return ord;
                                const [itemsRes, pagRes] = await Promise.all([
                                    fetchImpl(`${BASE_NUVEM_URL}/BnPedido(${pid})/ListaPedidoItem`, {
                                        method: 'GET',
                                        headers: { Authorization: headers.Authorization, Accept: 'application/json' },
                                        signal: AbortSignal.timeout(6000)
                                    }).catch(() => null),
                                    fetchImpl(`${BASE_NUVEM_URL}/BnPedido(${pid})/ListaPedidoPagamento`, {
                                        method: 'GET',
                                        headers: { Authorization: headers.Authorization, Accept: 'application/json' },
                                        signal: AbortSignal.timeout(6000)
                                    }).catch(() => null)
                                ]);

                                let items = [];
                                if (itemsRes?.ok) {
                                    const ij = await itemsRes.json().catch(() => ({}));
                                    const rawItems = Array.isArray(ij?.value) ? ij.value : [];
                                    items = await Promise.all(
                                        rawItems.map(async (it, idx) => {
                                            const idItem = cleanGastrofoodUuid(it?.IdPedidoItem || '');
                                            if (!idItem || idx >= 4) return it;
                                            try {
                                                const custRes = await fetchImpl(
                                                    `${BASE_NUVEM_URL}/BnPedidoItem(${idItem})/ListaItemCustomizado`,
                                                    {
                                                        method: 'GET',
                                                        headers: { Authorization: headers.Authorization, Accept: 'application/json' },
                                                        signal: AbortSignal.timeout(5000)
                                                    }
                                                );
                                                if (custRes.ok) {
                                                    const cj = await custRes.json().catch(() => ({}));
                                                    return {
                                                        ...it,
                                                        customItems: Array.isArray(cj?.value) ? cj.value : []
                                                    };
                                                }
                                            } catch {}
                                            return it;
                                        })
                                    );
                                }
                                let payments = [];
                                if (pagRes?.ok) {
                                    const pj = await pagRes.json().catch(() => ({}));
                                    payments = Array.isArray(pj?.value) ? pj.value : [];
                                }
                                const fallbackAddr = listaEndereco[0] || null;
                                return {
                                    ...ord,
                                    items,
                                    payments,
                                    ...(fallbackAddr && Number(ord.Modulo ?? 1) === 1 ? { address: fallbackAddr } : {})
                                };
                            })
                        );
                    } catch {}
                }
            }
        } catch (err) {
            console.warn('[CustomerProfileMemory] Aviso ao consultar histórico GastroFood:', err?.message || err);
        }
    }

    // 2. Busca mensagens históricas das conversas deste contato no Supabase
    let chatMessages = [];
    try {
        const { data: convs } = await supabase
            .from('conversations')
            .select('id')
            .eq('tenant_id', tenantId)
            .eq('contact_id', contactInfo.id)
            .order('updated_at', { ascending: false })
            .limit(4);

        const convIds = (convs || []).map((c) => c.id);
        if (convIds.length > 0) {
            const { data: msgs } = await supabase
                .from('messages')
                .select('sender_type, text_content, timestamp')
                .in('conversation_id', convIds)
                .order('timestamp', { ascending: false })
                .limit(80);
            chatMessages = msgs || [];
        }
    } catch {}

    // 3. Mescla endereços e perfil 360º
    const mergedAddresses = mergeGastrofoodAddressesIntoContact({
        existingAddresses: contactInfo.addresses,
        gastrofoodAddresses: listaEndereco,
        rootContact: contactInfo
    });

    const dbContinuityState = await readExistingDbContinuityState(supabase, contactInfo.id, tenantId);
    const freshestSyncContinuity = pickFreshestContinuityState(
        contactInfo.customer_profile?.continuity_state,
        dbContinuityState
    );

    const nextProfile = buildCustomerProfileFromSources({
        existingProfile: {
            ...(contactInfo.customer_profile || {}),
            ...(freshestSyncContinuity ? { continuity_state: freshestSyncContinuity } : {})
        },
        gastrofoodUser,
        gastrofoodOrders,
        chatMessages
    });

    const primaryAddr = mergedAddresses[0] || {};
    const resolvedGastroId =
        cleanGastrofoodUuid(gastrofoodUser?.IdUsuario || contactInfo.id_gastro_food || '') ||
        contactInfo.id_gastro_food ||
        null;
    const updatePayload = {
        customer_profile: nextProfile,
        ...(mergedAddresses.length > 0 ? {
            addresses: mergedAddresses,
            cep: primaryAddr.cep || contactInfo.cep || null,
            address_street: primaryAddr.street || contactInfo.address_street || null,
            address_number: primaryAddr.number || contactInfo.address_number || null,
            address_neighborhood: primaryAddr.neighborhood || contactInfo.address_neighborhood || null,
            address_city: primaryAddr.city || contactInfo.address_city || null,
            address_state: primaryAddr.state || contactInfo.address_state || null,
            ap: primaryAddr.apartment || contactInfo.ap || null,
            block: primaryAddr.block || contactInfo.block || null,
            reference: primaryAddr.reference || contactInfo.reference || null,
            latitude: primaryAddr.latitude || contactInfo.latitude || null,
            longitude: primaryAddr.longitude || contactInfo.longitude || null
        } : {}),
        ...(resolvedGastroId ? { id_gastro_food: resolvedGastroId } : {})
    };

    try {
        await supabase.from('contacts').update(updatePayload).eq('id', contactInfo.id);
    } catch (err) {
        console.warn('[CustomerProfileMemory] Aviso ao persistir customer_profile em contacts:', err?.message || err);
    }

    let syncedAutoTags = contactInfo.tags;
    try {
        const labelSyncRes = await syncCustomerAutoLabels({
            supabase,
            tenantId,
            contactId: contactInfo.id,
            customerProfile: nextProfile,
            existingTags: Array.isArray(contactInfo.tags) ? contactInfo.tags : undefined
        });
        if (Array.isArray(labelSyncRes?.tags)) {
            syncedAutoTags = labelSyncRes.tags;
        }
    } catch (lblErr) {
        console.warn('[CustomerProfileMemory] Aviso ao sincronizar etiquetas automáticas:', lblErr?.message || lblErr);
    }

    profileSyncCache.set(cacheKey, { timestamp: Date.now() });

    return {
        ...contactInfo,
        ...updatePayload,
        ...(Array.isArray(syncedAutoTags) ? { tags: syncedAutoTags } : {})
    };
}

/**
 * Registra imediatamente na ficha (`contacts.customer_profile`) um pedido recém-enviado pela IA,
 * mantendo histórico, contadores, fidelidade e hábitos sempre atualizados em tempo real.
 */
export async function recordOrderInCustomerProfile({
    supabase,
    contactInfo,
    finalPayload = {},
    resData = {},
    computedTotal = 0,
    companySettings = {},
    token = '',
    isPendingUnpaidPix = false,
    orderStatus = null,
    fetchImpl = fetch
} = {}) {
    if (!supabase || !contactInfo?.id) return null;

    const jsOrder = finalPayload?.jsOrder || finalPayload || {};
    const prev = (contactInfo.customer_profile && typeof contactInfo.customer_profile === 'object')
        ? contactInfo.customer_profile
        : {};

    const resolvedIds = await resolveGastrofoodOrderNumberFromUuid({
        resData,
        token,
        companySettings,
        fetchImpl
    });
    const cdPedido = resolvedIds.cdPedido;
    const pedidoId = resolvedIds.pedidoId;
    const moduleNum = Number(jsOrder.module ?? 1);
    const items = Array.isArray(jsOrder.items) ? jsOrder.items : [];

    let usedNoCutlery = false;
    let usedWantsCutlery = false;
    const itemSummaries = [];
    const notesList = [];
    const nextPrepPrefs = new Set(Array.isArray(prev.preparation_preferences) ? prev.preparation_preferences : []);
    const nextFavs = new Set(Array.isArray(prev.favorite_items) ? prev.favorite_items : []);
    let detectedDeliveryNote = '';

    for (const it of items) {
        const name = toTitleCasePtBr(it.name || 'Item');
        const qty = Number(it.amount || 1) || 1;
        const addons = [];
        for (const c of (Array.isArray(it.itemsCuston) ? it.itemsCuston : [])) {
            const cName = String(c?.name || '').trim();
            const cNorm = normalizeSearchText(cName);
            if (!cName) continue;
            if (cNorm === 'nao') usedNoCutlery = true;
            else if (/^sim\b/.test(cNorm) && /talher|descartave/.test(cNorm)) usedWantsCutlery = true;
            else addons.push(toTitleCasePtBr(cName));
        }
        const label = addons.length > 0 ? `${name} (${addons.slice(0, 4).join(', ')})` : name;
        nextFavs.add(label);
        itemSummaries.push(`${qty}x ${label}`);

        if (it.complement) {
            notesList.push(it.complement);
            const { prepNotes, deliveryNotes } = splitPreparationAndDeliveryNotes(it.complement);
            for (const pn of prepNotes) nextPrepPrefs.add(`${name}: ${pn}`);
            if (deliveryNotes[0] && !detectedDeliveryNote) detectedDeliveryNote = deliveryNotes[0];
        }
    }

    const prevRecent = Array.isArray(prev.recent_orders) ? prev.recent_orders : [];
    const matchesExistingEntry = (r) => {
        if (!r) return false;
        if (cdPedido && String(r.order_number || '').trim() === cdPedido) return true;
        if (pedidoId) {
            const existingId = cleanGastrofoodUuid(r.order_id || r.order_number || '');
            if (existingId && existingId === pedidoId) return true;
        }
        return false;
    };
    const alreadyListed = Boolean((cdPedido || pedidoId) && prevRecent.some(matchesExistingEntry));
    const nextCount = alreadyListed
        ? Math.max(1, Number(prev.total_orders_count || 1))
        : Number(prev.total_orders_count || 0) + 1;
    const loyalty = computeCustomerLoyaltyTier(nextCount, prev);

    const addr = jsOrder.address || {};
    const addrSummary = addr.Logradouro
        ? `${toTitleCasePtBr(addr.Logradouro)}${addr.Numero ? `, ${addr.Numero}` : ''}${addr.Ap ? ` (Ap ${addr.Ap})` : ''}${addr.Bairro ? ` - ${toTitleCasePtBr(addr.Bairro)}` : ''}`
        : '';

    const rawPagto = String(jsOrder.pagto || '').trim();
    const effectiveOrderStatus =
        orderStatus !== null && orderStatus !== undefined && orderStatus !== ''
            ? Number(orderStatus)
            : (resData?.Status !== undefined && resData?.Status !== null ? Number(resData.Status) : null);
    const pendingUnpaidPixFlag = Boolean(
        isPendingUnpaidPix === true ||
        (/^pix\s+online$/i.test(rawPagto) && effectiveOrderStatus === 1)
    );
    const normalizedEntryPayment = rawPagto ? rawPagto.replace(/^Pix Online$/i, 'Pix') : '';

    const newOrderEntry = {
        order_number: cdPedido || 'Novo',
        order_id: pedidoId,
        date: new Date().toISOString(),
        items_summary: itemSummaries.join(' + ') || 'Pedido WhatsApp',
        notes: notesList.join(' | '),
        total: Number(computedTotal || jsOrder.received || jsOrder.subTotal || 0),
        fulfillment: moduleNum === 2 ? 'pickup' : 'delivery',
        payment_method: normalizedEntryPayment,
        ...(pendingUnpaidPixFlag ? { payment_pending_pix: true } : {}),
        address_summary: addrSummary
    };

    const mergedRecent = [
        newOrderEntry,
        ...prevRecent.filter((r) => !matchesExistingEntry(r))
    ].slice(0, 10);

    const nextTotalSpent = Number((Number(prev.total_spent || 0) + (alreadyListed ? 0 : newOrderEntry.total)).toFixed(2));
    const nextAvgTicket = nextCount > 0 ? Number((nextTotalSpent / nextCount).toFixed(2)) : newOrderEntry.total;

    const dbContinuityBeforeRecord = await readExistingDbContinuityState(
        supabase,
        contactInfo.id,
        contactInfo.tenant_id || null
    );
    const preservedRecordContinuity = pickFreshestContinuityState(
        prev.continuity_state,
        dbContinuityBeforeRecord
    );

    const updatedProfile = {
        ...prev,
        version: 1,
        ...(preservedRecordContinuity ? { continuity_state: preservedRecordContinuity } : {}),
        customer_tier: loyalty.tier,
        customer_tier_label: loyalty.label,
        total_orders_count: nextCount,
        trusted_pix_receipt: loyalty.trustedPixReceipt,
        total_spent: nextTotalSpent,
        average_ticket: nextAvgTicket,
        last_order_at: newOrderEntry.date,
        preferred_fulfillment:
            prev.preferred_fulfillment_source === 'manual'
                ? prev.preferred_fulfillment
                : (nextCount >= 2 ? (moduleNum === 2 ? 'pickup' : 'delivery') : (prev.preferred_fulfillment || 'ask')),
        cutlery_preference:
            prev.cutlery_preference_source === 'manual'
                ? prev.cutlery_preference
                : (usedNoCutlery ? 'no_cutlery' : usedWantsCutlery ? 'wants_cutlery' : (prev.cutlery_preference || 'ask')),
        preferred_payment:
            prev.preferred_payment_source === 'manual'
                ? prev.preferred_payment
                : (pendingUnpaidPixFlag || !normalizedEntryPayment
                    ? (prev.preferred_payment || '')
                    : normalizedEntryPayment),
        delivery_instructions:
            prev.delivery_instructions_source === 'manual'
                ? prev.delivery_instructions
                : (prev.delivery_instructions || detectedDeliveryNote || ''),
        favorite_items: [...nextFavs].slice(0, 6),
        preparation_preferences: [...nextPrepPrefs].slice(0, 8),
        recent_orders: mergedRecent,
        last_synced_at: new Date().toISOString()
    };

    try {
        await supabase
            .from('contacts')
            .update({ customer_profile: updatedProfile })
            .eq('id', contactInfo.id);
        contactInfo.customer_profile = updatedProfile;

        if (contactInfo.tenant_id) {
            const labelSyncRes = await syncCustomerAutoLabels({
                supabase,
                tenantId: contactInfo.tenant_id,
                contactId: contactInfo.id,
                customerProfile: updatedProfile,
                existingTags: Array.isArray(contactInfo.tags) ? contactInfo.tags : undefined
            });
            if (Array.isArray(labelSyncRes?.tags)) {
                contactInfo.tags = labelSyncRes.tags;
            }
        }
    } catch (err) {
        console.warn('[CustomerProfileMemory] Erro ao registrar pedido na ficha do contato:', err?.message || err);
    }

    return updatedProfile;
}

/**
 * Atualiza a forma de pagamento (e número/ID quando substituído via Tier 2) de um pedido em
 * `contacts.customer_profile.recent_orders`, limpando a flag `payment_pending_pix`.
 */
export async function updateOrderPaymentInCustomerProfile({
    supabaseClient = undefined,
    supabase = undefined,
    tenantId = null,
    contactId = null,
    contactInfo = null,
    oldOrderId = null,
    oldOrderNumber = null,
    newOrderId = null,
    newOrderNumber = null,
    newPaymentMethod = ''
} = {}) {
    let sb = supabaseClient !== undefined ? supabaseClient : supabase;
    if (sb === undefined) {
        try {
            const mod = await import('../supabase.js');
            sb = mod.supabase || null;
        } catch {
            sb = null;
        }
    }

    const resolvedContactId = contactId || contactInfo?.id || null;
    if (!resolvedContactId && !contactInfo) {
        return { ok: false, updated: false, customerProfile: null };
    }

    let baseProfile =
        contactInfo?.customer_profile && typeof contactInfo.customer_profile === 'object'
            ? contactInfo.customer_profile
            : null;

    const memContinuityState =
        contactInfo?.customer_profile?.continuity_state &&
        typeof contactInfo.customer_profile.continuity_state === 'object'
            ? contactInfo.customer_profile.continuity_state
            : null;
    let dbContinuityState = null;

    if (sb && typeof sb.from === 'function' && resolvedContactId) {
        try {
            let query = sb.from('contacts').select('id, tenant_id, customer_profile').eq('id', resolvedContactId);
            if (tenantId && typeof query.eq === 'function') {
                query = query.eq('tenant_id', tenantId);
            }
            const { data: row } = typeof query.maybeSingle === 'function' ? await query.maybeSingle() : await query;
            if (row?.customer_profile && typeof row.customer_profile === 'object') {
                dbContinuityState =
                    row.customer_profile.continuity_state &&
                    typeof row.customer_profile.continuity_state === 'object'
                        ? row.customer_profile.continuity_state
                        : null;
                baseProfile = row.customer_profile;
            }
        } catch {
            // Usa customer_profile em memória caso consulta falhe
        }
    }

    if (!baseProfile || typeof baseProfile !== 'object') {
        baseProfile = {};
    }

    const preservedPaymentContinuity = pickFreshestContinuityState(
        memContinuityState,
        dbContinuityState || baseProfile.continuity_state
    );

    const cleanOldId = cleanGastrofoodUuid(oldOrderId || '');
    const cleanOldNum = String(oldOrderNumber || '').replace(/^#/, '').trim();
    const cleanNewId = cleanGastrofoodUuid(newOrderId || oldOrderId || '');
    const cleanNewNum = String(newOrderNumber || oldOrderNumber || '').replace(/^#/, '').trim();
    const cleanPayment = String(newPaymentMethod || '').trim();

    const prevRecent = Array.isArray(baseProfile.recent_orders) ? baseProfile.recent_orders : [];
    let matchedAny = false;

    const updatedRecentRaw = prevRecent.map((entry) => {
        if (!entry || typeof entry !== 'object') return entry;
        const entryId = cleanGastrofoodUuid(entry.order_id || '');
        const entryNum = String(entry.order_number || '').replace(/^#/, '').trim();

        const idMatches = Boolean(cleanOldId && entryId && cleanOldId === entryId);
        const numMatches = Boolean(cleanOldNum && entryNum && cleanOldNum === entryNum);

        if (!idMatches && !numMatches) {
            return entry;
        }

        matchedAny = true;
        const nextEntry = {
            ...entry,
            ...(cleanNewId ? { order_id: cleanNewId } : {}),
            ...(cleanNewNum ? { order_number: cleanNewNum } : {}),
            ...(cleanPayment ? { payment_method: cleanPayment } : {}),
            ...(cleanOldNum && cleanNewNum && cleanOldNum !== cleanNewNum
                ? { converted_from_order_number: cleanOldNum }
                : {})
        };
        delete nextEntry.payment_pending_pix;
        return nextEntry;
    });

    // Deduplica caso o novo número/UUID já estivesse presente na lista
    const seenKeys = new Set();
    const dedupedRecent = [];
    for (const item of updatedRecentRaw) {
        if (!item || typeof item !== 'object') continue;
        const kId = cleanGastrofoodUuid(item.order_id || '');
        const kNum = String(item.order_number || '').replace(/^#/, '').trim();
        const dedupKey = kId ? `id:${kId}` : (kNum ? `num:${kNum}` : '');
        if (dedupKey && seenKeys.has(dedupKey)) continue;
        if (dedupKey) seenKeys.add(dedupKey);
        dedupedRecent.push(item);
    }

    const updatedProfile = {
        ...baseProfile,
        ...(preservedPaymentContinuity ? { continuity_state: preservedPaymentContinuity } : {}),
        ...(baseProfile.preferred_payment_source !== 'manual' && cleanPayment
            ? { preferred_payment: cleanPayment }
            : {}),
        recent_orders: dedupedRecent.slice(0, 10),
        last_synced_at: new Date().toISOString()
    };

    if (contactInfo && typeof contactInfo === 'object') {
        contactInfo.customer_profile = updatedProfile;
    }

    if (sb && typeof sb.from === 'function' && resolvedContactId) {
        try {
            await sb
                .from('contacts')
                .update({ customer_profile: updatedProfile })
                .eq('id', resolvedContactId);
        } catch (err) {
            console.warn('[CustomerProfileMemory] Aviso ao atualizar pagamento convertido em contacts:', err?.message || err);
        }
    }

    return {
        ok: true,
        updated: matchedAny,
        customerProfile: updatedProfile
    };
}
