import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFParse } from 'pdf-parse';
import {
    generateTotemQuotePdfBuffer,
    dispatchTotemQuotePdfOnWhatsapp
} from '../src/automation-worker/totem-quote-pdf.js';
import {
    upsertTotemCustomer,
    createSharedCartTotem
} from '../src/automation-worker/totem-pro-integration.js';
import {
    createTotemVerificationLedger,
    validateTotemResponseAgainstLedger
} from '../src/automation-worker/totem-price-firewall.js';
import AutomationWorker from '../src/automation-worker/agent.js';

test('generateTotemQuotePdfBuffer builds valid A4 PDF with verified prices, customer block and zero static PIX keys', async () => {
    const pdfBuf = await generateTotemQuotePdfBuffer({
        quoteNumber: 'ORC-20261204-8821',
        title: 'Projeto Totem Clínica Saúde',
        companyName: 'X-Point Soluções — Totem Pro',
        companyCnpj: '50304377000102',
        shareCode: 'TP8821',
        shareUrl: 'https://totem.xpointsolucoes.com.br/montagem/TP8821',
        customer: {
            name: 'Marcelo Araujo Ltda',
            document: '50304377000102',
            whatsapp: '5516993872037'
        },
        deliveryAddress: {
            cep: '14505133',
            city: 'Ituverava',
            state: 'SP'
        },
        items: [
            {
                modelName: 'Gabinete de Piso',
                colorName: 'Branco TX',
                isKit: false,
                cutoutMonitorName: 'Monitor 21,5" Touch (Cliente)',
                quantity: 4,
                unitPixCents: 179000,
                subtotalPixCents: 716000
            }
        ],
        selectedShipping: {
            carrier: 'Fibrasil',
            name: 'Rodoviário',
            priceCents: 24544,
            deliveryDaysMin: 6,
            deliveryDaysMax: 6
        },
        pricing: {
            subtotalPixCents: 716000,
            shippingCents: 24544,
            totalPixWithShippingCents: 740544,
            totalCard1xWithShippingCents: 779520,
            totalCard10xInstallmentCents: 94041,
            totalCard10xTotalWithShippingCents: 940410
        },
        notes: 'Painel frontal liso sem abertura de impressora, com bandeja teclado/mouse.'
    });

    assert.ok(Buffer.isBuffer(pdfBuf));
    assert.equal(pdfBuf.subarray(0, 5).toString('utf-8'), '%PDF-');

    const parser = new PDFParse({ data: pdfBuf });
    try {
        const parsed = await parser.getText();
        const text = parsed.text || '';
        assert.ok(text.includes('ORC-20261204-8821'));
        assert.ok(text.includes('Marcelo Araujo Ltda'));
        assert.ok(text.includes('Ituverava/SP'));
        assert.ok(text.includes('7.405,44'));
        assert.ok(text.includes('TP8821'));
        assert.equal(text.includes('194dc499-e284-4249-9ecc-9182440e3edf'), false);
    } finally {
        await parser.destroy().catch(() => {});
    }
});

test('dispatchTotemQuotePdfOnWhatsapp uploads to chat_media, sends Baileys PDF document and records message', async () => {
    const sentPayloads = [];
    const insertedMsgs = [];
    const publishedEvents = [];

    const mockSock = {
        async sendMessage(jid, content, opts) {
            sentPayloads.push({ jid, content, opts });
            return { key: { id: 'wa-pdf-msg-1' } };
        }
    };

    const mockSupabase = {
        storage: {
            from(bucket) {
                assert.equal(bucket, 'chat_media');
                return {
                    async upload() { return { error: null }; },
                    getPublicUrl(path) {
                        return { data: { publicUrl: `https://storage.test/chat_media/${path}` } };
                    }
                };
            }
        },
        from(table) {
            return {
                insert(row) {
                    if (table === 'messages') insertedMsgs.push(row);
                    return {
                        select() {
                            return {
                                async maybeSingle() {
                                    return { data: { id: 'db-pdf-1', ...row }, error: null };
                                }
                            };
                        }
                    };
                },
                update() {
                    return {
                        async eq() { return { error: null }; }
                    };
                }
            };
        }
    };

    const mockRealtime = {
        async publishInboxEvent(tenantId, event, payload) {
            publishedEvents.push({ tenantId, event, payload });
        }
    };

    const pdfBuf = Buffer.from('%PDF-1.4\n%MockPDF');
    const res = await dispatchTotemQuotePdfOnWhatsapp({
        sock: mockSock,
        supabase: mockSupabase,
        realtime: mockRealtime,
        tenantId: 'tenant-1',
        instanceId: 'inst-1',
        conversationId: 'conv-1',
        jid: '5516993872037@s.whatsapp.net',
        botSettings: { id: 'bot-1', name: 'Closer de Vendas' },
        pdfBuffer: pdfBuf,
        fileName: 'Orcamento-TotemPro-TP8821.pdf',
        caption: 'Orçamento validado!'
    });

    assert.equal(res.sentToWhatsapp, true);
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].content.mimetype, 'application/pdf');
    assert.equal(sentPayloads[0].content.fileName, 'Orcamento-TotemPro-TP8821.pdf');
    assert.equal(insertedMsgs.length, 1);
    assert.equal(insertedMsgs[0].message_type, 'document');
    assert.equal(publishedEvents.length, 1);
});

test('upsertTotemCustomer and createSharedCartTotem integrate with Totem Concierge API and feed TotemPriceFirewall ledger', async () => {
    const recordedBodies = [];
    const mockFetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        recordedBodies.push(body);
        if (body.action === 'upsert_customer') {
            return new Response(
                JSON.stringify({ ok: true, customerId: 'cust_123', isNewCustomer: true, missingOrderFields: [] }),
                { status: 201, headers: { 'Content-Type': 'application/json' } }
            );
        }
        if (body.action === 'create_shared_cart') {
            return new Response(
                JSON.stringify({
                    ok: true,
                    shareCode: 'TP9999',
                    shareUrl: 'https://totem.xpointsolucoes.com.br/montagem/TP9999',
                    checkoutUrl: 'https://totem.xpointsolucoes.com.br/checkout?montagem=TP9999',
                    customerPreRegistered: true,
                    items: [{ modelName: 'Gabinete de Piso', colorName: 'Branco TX', quantity: 4, unitPixCents: 179000, subtotalPixCents: 716000 }],
                    pricing: {
                        subtotalPixCents: 716000,
                        totalPixWithShippingCents: 716000,
                        allowedPricesCents: [179000, 716000]
                    }
                }),
                { status: 201, headers: { 'Content-Type': 'application/json' } }
            );
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
    };

    const upsertRes = await upsertTotemCustomer({
        baseUrl: 'https://totem.xpointsolucoes.com.br',
        apiKey: 'test-key',
        cliente: { nome: 'Marcelo Araujo', cpf_cnpj: '50304377000102' },
        cep: '14505133',
        fetchImpl: mockFetch
    });
    assert.equal(upsertRes.ok, true);
    assert.equal(upsertRes.liveVerified, true);
    assert.equal(upsertRes.customerId, 'cust_123');

    const cartRes = await createSharedCartTotem({
        baseUrl: 'https://totem.xpointsolucoes.com.br',
        apiKey: 'test-key',
        itens: [{ modelo: 'piso', cor: 'branco', quantidade: 4 }],
        cep: '14505133',
        cliente: { nome: 'Marcelo Araujo', cpf_cnpj: '50304377000102' },
        fetchImpl: mockFetch
    });
    assert.equal(cartRes.ok, true);
    assert.equal(cartRes.shareCode, 'TP9999');

    const ledger = createTotemVerificationLedger();
    ledger.recordToolResult('Criar_carrinho_pronto_totem', cartRes);
    const check = validateTotemResponseAgainstLedger({
        text: 'Montei seu carrinho pronto com 4x Gabinete de Piso (R$ 1.790,00 cada, total R$ 7.160,00 no PIX): https://totem.xpointsolucoes.com.br/montagem/TP9999',
        ledger
    });
    assert.equal(check.ok, true);
});

test('generateContingencyResponse NEVER sends welcome greeting or wall-cabinet menu during an ongoing conversation', async () => {
    const ongoingDocReply = await AutomationWorker.generateContingencyResponse({
        textMessage: '',
        messageType: 'document',
        hasActiveSession: true,
        hasGreetingInCurrentSession: true,
        companyName: 'X-Point Soluções',
        companySettings: {
            nome_ia: 'X-Point Soluções',
            selectedCategory: 'software',
            documentationLink: 'https://totem.xpointsolucoes.com.br'
        }
    });
    assert.equal(/seja\s+(?:muito\s+)?bem[- ]vind/i.test(ongoingDocReply), false);
    assert.equal(ongoingDocReply.includes('modelo=cabinet-wall'), false);
    assert.ok(/recebi o arquivo|documento/i.test(ongoingDocReply));

    const ongoingTotemReply = await AutomationWorker.generateContingencyResponse({
        textMessage: 'quanto fica o de piso?',
        hasActiveSession: true,
        hasGreetingInCurrentSession: true,
        companyName: 'X-Point Soluções',
        companySettings: {
            nome_ia: 'X-Point Soluções',
            selectedCategory: 'software',
            documentationLink: 'https://totem.xpointsolucoes.com.br'
        }
    });
    assert.equal(/seja\s+(?:muito\s+)?bem[- ]vind/i.test(ongoingTotemReply), false);
    assert.equal(ongoingTotemReply.includes('/monte-seu-totem'), false);
});
