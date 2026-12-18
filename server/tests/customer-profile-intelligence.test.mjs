import test from 'node:test';
import assert from 'node:assert/strict';

import {
    computeCustomerLoyaltyTier,
    mergeGastrofoodAddressesIntoContact,
    buildCustomerProfileFromSources,
    applyCustomerProfileDefaultsToOrderPayload,
    buildCustomerProfilePromptSection,
    evaluatePixReceiptVerification,
    confirmTrustedCustomerPixOrderAndNotifyPrinter
} from '../src/automation-worker/contact-profile-memory.js';

import {
    evaluateContactAddressStatus,
    buildContactAddressPromptDirective
} from '../src/automation-worker/contact-address-memory.js';

import {
    recordPendingGastrofoodPixOrder,
    getPendingGastrofoodPixOrder,
    resetGastrofoodFirewallStateForTests
} from '../src/automation-worker/gastrofood-order-firewall.js';

test('computeCustomerLoyaltyTier classifies novo (0), conhecido (1-2), and super_cliente (>2)', () => {
    assert.deepEqual(computeCustomerLoyaltyTier(0), {
        tier: 'novo',
        label: 'Novo Cliente',
        trustedPixReceipt: false
    });
    assert.deepEqual(computeCustomerLoyaltyTier(1), {
        tier: 'conhecido',
        label: 'Cliente Conhecido',
        trustedPixReceipt: false
    });
    assert.deepEqual(computeCustomerLoyaltyTier(2), {
        tier: 'conhecido',
        label: 'Cliente Conhecido',
        trustedPixReceipt: false
    });
    assert.deepEqual(computeCustomerLoyaltyTier(3), {
        tier: 'super_cliente',
        label: 'Super Cliente',
        trustedPixReceipt: true
    });
    assert.deepEqual(computeCustomerLoyaltyTier(12), {
        tier: 'super_cliente',
        label: 'Super Cliente',
        trustedPixReceipt: true
    });
});

test('mergeGastrofoodAddressesIntoContact enriches Ap 14 on matching street+number and preserves distinct multiple addresses with labels', () => {
    const existingAddresses = [
        {
            label: 'Casa',
            cep: '06754160',
            street: 'Praça Miguel Ortega',
            number: '180',
            neighborhood: 'Parque Assunção',
            city: 'Taboão da Serra',
            state: 'SP',
            apartment: '',
            latitude: '-23.6009743',
            longitude: '-46.7652522'
        }
    ];

    const listaEndereco = [
        {
            IdEndereco: '5F5F9565-1770-4C6F-8716-9142A490F82E',
            Cep: '06754160',
            Logradouro: 'PRAÇA MIGUEL ORTEGA',
            Numero: '180',
            Bairro: 'PARQUE ASSUNÇÃO',
            Cidade: 'TABOÃO DA SERRA',
            Uf: 'SP',
            Ap: '14',
            Latitude: '-23,6043764',
            Longitude: '-46,7623115'
        },
        {
            IdEndereco: 'AA11BB22-1770-4C6F-8716-9142A490F999',
            Cep: '06754000',
            Logradouro: 'Avenida Aprígio Bezerra da Silva',
            Numero: '1200',
            Bairro: 'Centro',
            Cidade: 'Taboão da Serra',
            Uf: 'SP',
            Referencia: 'Comercial'
        },
        {
            IdEndereco: 'CC33DD44-1770-4C6F-8716-9142A490F888',
            Cep: '06755010',
            Logradouro: 'Rua das Flores',
            Numero: '50',
            Bairro: 'Jardim',
            Cidade: 'Taboão da Serra',
            Uf: 'SP'
        }
    ];

    const merged = mergeGastrofoodAddressesIntoContact({
        existingAddresses,
        gastrofoodAddresses: listaEndereco
    });

    assert.equal(merged.length, 3);
    assert.equal(merged[0].label, 'Casa');
    assert.equal(merged[0].apartment, '14');
    assert.equal(merged[0].id_endereco, '5F5F9565-1770-4C6F-8716-9142A490F82E');
    assert.equal(merged[1].number, '1200');
    assert.equal(merged[1].label, 'Trabalho');
    assert.equal(merged[2].number, '50');
    assert.equal(merged[2].label, 'Endereço 3');
});

test('buildCustomerProfileFromSources reconstructs Rose Cruz real Super Cliente profile, habits, and order history', () => {
    const gastrofoodUser = {
        IdUsuario: '8724FEBF-B98C-48AC-AC92-DB3BCE879F2F',
        NomeRazao: 'ROSE CRUZ',
        QtdPedidos: 3
    };

    const gastrofoodOrders = [
        {
            PedidoId: '5DCE89FC-6403-4589-8148-310C2DA74A8A',
            CdPedido: 14420,
            Modulo: 1,
            DataHora: '2026-12-18T11:55:30.784',
            Status: 13,
            SubTotal: 28,
            items: [
                {
                    Descricao: 'OMELETE',
                    Quantidade: 1,
                    Valor: 28,
                    Complemento: 'Bem passada, sem tomate e com bastante queijo. Deixar na portaria.',
                    customItems: [
                        { Descricao: 'Arroz Branco' },
                        { Descricao: 'Feijão' },
                        { Descricao: 'Purê' },
                        { Descricao: 'Não.', FkPasso: '4ED36E37-7548-4FE5-9DF9-1FF96E173330' }
                    ]
                }
            ],
            payments: [{ FormaPagto: 'Pix', Valor: 28 }],
            address: { Logradouro: 'PRAÇA MIGUEL ORTEGA', Numero: '180', Ap: '14', Bairro: 'PARQUE ASSUNÇÃO' }
        },
        {
            PedidoId: 'CB718EC3-9E8B-4F2E-90EC-B87E85510DFA',
            CdPedido: 14268,
            Modulo: 1,
            DataHora: '2026-12-04T11:23:30.297',
            Status: 13,
            SubTotal: 28,
            items: [
                {
                    Descricao: 'OMELETE',
                    Quantidade: 1,
                    Valor: 28,
                    Complemento: 'Bem passada, sem tomate e com bastante queijo.',
                    customItems: [
                        { Descricao: 'Arroz Branco' },
                        { Descricao: 'Feijão' },
                        { Descricao: 'Purê' },
                        { Descricao: 'Não.' }
                    ]
                }
            ],
            payments: [{ FormaPagto: 'Pix', Valor: 33 }],
            address: { Logradouro: 'PRAÇA MIGUEL ORTEGA', Numero: '180', Ap: '14', Bairro: 'PARQUE ASSUNÇÃO' }
        }
    ];

    const chatMessages = [
        {
            sender_type: 'client',
            text_content: 'Não precisa talheres , nem bebida.\nPagamento pix.',
            timestamp: '2026-12-04T14:20:42Z'
        },
        {
            sender_type: 'client',
            text_content: 'Entrega, pode deixar na portaria. Obrigada!',
            timestamp: '2026-12-04T14:21:51Z'
        },
        {
            sender_type: 'automation',
            text_content: '⭐*Segue seu pedido*⭐\n*Pedido N°*: 14341\n*End*: Praça Miguel Ortega, 180\n1 Omelete R$ 28,00',
            timestamp: '2026-12-10T14:12:41Z'
        },
        {
            sender_type: 'client',
            text_content: 'Sem talheres e nem bebidas',
            timestamp: '2026-12-18T14:53:15Z'
        }
    ];

    const profile = buildCustomerProfileFromSources({
        existingProfile: {},
        gastrofoodUser,
        gastrofoodOrders,
        chatMessages
    });

    assert.equal(profile.customer_tier, 'super_cliente');
    assert.ok(profile.total_orders_count >= 3);
    assert.equal(profile.trusted_pix_receipt, true);
    assert.equal(profile.preferred_fulfillment, 'delivery');
    assert.equal(profile.cutlery_preference, 'no_cutlery');
    assert.equal(profile.preferred_payment, 'Pix');
    assert.match(profile.delivery_instructions.toLowerCase(), /portaria/);
    assert.ok(profile.favorite_items.some((it) => /omelete/i.test(it)));
    assert.ok(profile.preparation_preferences.some((p) => /bem passada/i.test(p)));
    assert.ok(Array.isArray(profile.recent_orders) && profile.recent_orders.length >= 2);
});

test('buildCustomerProfileFromSources preserves manual operator overrides on re-sync', () => {
    const profile = buildCustomerProfileFromSources({
        existingProfile: {
            cutlery_preference: 'wants_cutlery',
            cutlery_preference_source: 'manual',
            preferred_fulfillment: 'pickup',
            preferred_fulfillment_source: 'manual',
            trusted_pix_override: 'force_manual_validation'
        },
        gastrofoodUser: { QtdPedidos: 6 },
        gastrofoodOrders: [],
        chatMessages: [{ sender_type: 'client', text_content: 'Sem talheres, entrega por favor' }]
    });

    assert.equal(profile.customer_tier, 'super_cliente');
    assert.equal(profile.cutlery_preference, 'wants_cutlery');
    assert.equal(profile.preferred_fulfillment, 'pickup');
    assert.equal(profile.trusted_pix_receipt, false);
});

test('applyCustomerProfileDefaultsToOrderPayload auto-injects "Não." into missing cutlery step when customer profile prefers no_cutlery', () => {
    const catalog = {
        grupos: [{ id: 'G1', descricao: 'Pratos', status: 0 }],
        produtos: [{ id: '3CA00A4F-1DFA-4237-BD2D-AC605EF2A96C', codigo: '610', name: 'OMELETE', price: 28, grupo_id: 'G1', status: 0 }],
        passosByProduto: new Map([
            [
                '3CA00A4F-1DFA-4237-BD2D-AC605EF2A96C',
                [
                    {
                        id: '4ED36E37-7548-4FE5-9DF9-1FF96E173330',
                        raw_passo_id: '4ED36E37-7548-4FE5-9DF9-1FF96E173330',
                        numero_passo: 2,
                        pergunta: 'Deseja descartáveis?',
                        obrigatorio: true,
                        qtd_min: 1,
                        qtd_max: 1,
                        qtd_free: 0,
                        tipo_calc_custom: 0,
                        ativo: true,
                        opcoes: [
                            { id: '1885', codigo: '1885', codigo_pdv: 'C', descricao: 'Não.', preco: 0, ativo: true },
                            { id: '1886', codigo: '1886', codigo_pdv: 'C050', descricao: 'Sim, enviar talheres', preco: 0.5, ativo: true }
                        ]
                    }
                ]
            ]
        ])
    };

    const rawPayload = {
        jsOrder: {
            module: 1,
            pagto: 'Pix',
            items: [
                {
                    code: '610',
                    name: 'OMELETE',
                    amount: 1,
                    price: 28,
                    itemsCuston: []
                }
            ]
        }
    };

    const enriched = applyCustomerProfileDefaultsToOrderPayload({
        payload: rawPayload,
        customerProfile: {
            cutlery_preference: 'no_cutlery',
            preferred_fulfillment: 'delivery'
        },
        catalog,
        recentClientText: 'Uma omelete bem passada, sem tomate e bastante queijo'
    });

    assert.equal(enriched.autoAppliedCutleryCount, 1);
    assert.equal(enriched.payload.jsOrder.items[0].itemsCuston.length, 1);
    assert.equal(enriched.payload.jsOrder.items[0].itemsCuston[0].code, '1885');
    assert.equal(enriched.payload.jsOrder.items[0].itemsCuston[0].price, 0);
});

test('applyCustomerProfileDefaultsToOrderPayload does NOT override when client explicitly asks for cutlery in current message', () => {
    const catalog = {
        grupos: [{ id: 'G1', descricao: 'Pratos', status: 0 }],
        produtos: [{ id: '3CA00A4F-1DFA-4237-BD2D-AC605EF2A96C', codigo: '610', name: 'OMELETE', price: 28, grupo_id: 'G1', status: 0 }],
        passosByProduto: new Map([
            [
                '3CA00A4F-1DFA-4237-BD2D-AC605EF2A96C',
                [
                    {
                        id: '4ED36E37-7548-4FE5-9DF9-1FF96E173330',
                        raw_passo_id: '4ED36E37-7548-4FE5-9DF9-1FF96E173330',
                        numero_passo: 2,
                        pergunta: 'Deseja descartáveis?',
                        obrigatorio: true,
                        qtd_min: 1,
                        qtd_max: 1,
                        ativo: true,
                        opcoes: [
                            { id: '1885', codigo: '1885', descricao: 'Não.', preco: 0, ativo: true },
                            { id: '1886', codigo: '1886', descricao: 'Sim, enviar talheres', preco: 0.5, ativo: true }
                        ]
                    }
                ]
            ]
        ])
    };

    const rawPayload = {
        jsOrder: {
            module: 1,
            items: [{ code: '610', name: 'OMELETE', amount: 1, price: 28, itemsCuston: [] }]
        }
    };

    const enriched = applyCustomerProfileDefaultsToOrderPayload({
        payload: rawPayload,
        customerProfile: { cutlery_preference: 'no_cutlery' },
        catalog,
        recentClientText: 'Hoje manda talher descartável por favor'
    });

    assert.equal(enriched.autoAppliedCutleryCount, 0);
    assert.equal(enriched.payload.jsOrder.items[0].itemsCuston.length, 0);
});

test('evaluateContactAddressStatus and prompt directives handle 1 vs 2+ saved addresses with delivery habit', () => {
    const twoAddrContact = {
        name: 'Rose Cruz',
        customer_profile: {
            customer_tier: 'super_cliente',
            total_orders_count: 4,
            preferred_fulfillment: 'delivery',
            cutlery_preference: 'no_cutlery'
        },
        addresses: [
            {
                label: 'Casa',
                cep: '06754160',
                street: 'Praça Miguel Ortega',
                number: '180',
                apartment: '14',
                neighborhood: 'Parque Assunção',
                city: 'Taboão da Serra',
                state: 'SP'
            },
            {
                label: 'Trabalho',
                cep: '06754000',
                street: 'Av. Aprígio Bezerra da Silva',
                number: '1200',
                neighborhood: 'Centro',
                city: 'Taboão da Serra',
                state: 'SP'
            }
        ]
    };

    const status = evaluateContactAddressStatus(twoAddrContact);
    assert.equal(status.hasCompleteAddress, true);
    assert.equal(status.validAddressesCount, 2);
    assert.equal(status.hasMultipleValidAddresses, true);

    const addrPrompt = buildContactAddressPromptDirective(twoAddrContact);
    assert.match(addrPrompt, /2 endereços completos/i);
    assert.match(addrPrompt, /Casa/i);
    assert.match(addrPrompt, /Trabalho/i);

    const profilePrompt = buildCustomerProfilePromptSection(twoAddrContact);
    assert.match(profilePrompt, /SUPER CLIENTE/i);
    assert.match(profilePrompt, /NÃO pergunte.*Entrega ou Retirada/i);
    assert.match(profilePrompt, /NÃO pergunte sobre talheres descartáveis/i);
    assert.match(profilePrompt, /qual dos endereços cadastrados/i);
});

test('evaluatePixReceiptVerification blocks auto-release for new customers (<= 2 orders) and approves matching receipt for super_cliente (> 2 orders)', () => {
    const bbReceiptOcr =
        '[Imagem enviada pelo Cliente — Análise Visual (Gemini Vision)]: 1. TIPO E CONTEXTO: Comprovante oficial de transferência PIX realizado pelo aplicativo do Banco do Brasil.\n' +
        '2. TEXTOS E DADOS VISÍVEIS (OCR): - Título: Comprovante BB / Pix Enviado - Valor: R$ 28,00 - Data/Hora: 18/12/2026 às 11:55:37 - Recebedor: Locaserv Marketing e Servicos Ltda - Pagador: Rosanir Alves da Cruz';

    // New customer (1 order) -> must NOT auto-release, requires human validation
    const newCustEval = evaluatePixReceiptVerification({
        customerProfile: { total_orders_count: 1, customer_tier: 'conhecido' },
        receiptAnalysisText: bbReceiptOcr,
        expectedOrderTotal: 28.00
    });
    assert.equal(newCustEval.isPixReceipt, true);
    assert.equal(newCustEval.eligibleForAutoRelease, false);
    assert.equal(newCustEval.reason, 'insufficient_order_history');
    assert.equal(newCustEval.shouldEscalateToHuman, true);

    // Super Cliente (3 orders) + matching R$ 28,00 -> eligibleForAutoRelease = true!
    const superCustEval = evaluatePixReceiptVerification({
        customerProfile: { total_orders_count: 3, customer_tier: 'super_cliente', trusted_pix_receipt: true },
        receiptAnalysisText: bbReceiptOcr,
        expectedOrderTotal: 28.00
    });
    assert.equal(superCustEval.isPixReceipt, true);
    assert.equal(superCustEval.amountMatches, true);
    assert.equal(superCustEval.extractedAmount, 28);
    assert.equal(superCustEval.eligibleForAutoRelease, true);
    assert.equal(superCustEval.shouldEscalateToHuman, false);

    // Super Cliente (4 orders) BUT wrong amount (R$ 28,00 receipt for R$ 55,00 order) -> escalate to human!
    const mismatchEval = evaluatePixReceiptVerification({
        customerProfile: { total_orders_count: 4, customer_tier: 'super_cliente', trusted_pix_receipt: true },
        receiptAnalysisText: bbReceiptOcr,
        expectedOrderTotal: 55.00
    });
    assert.equal(mismatchEval.isPixReceipt, true);
    assert.equal(mismatchEval.amountMatches, false);
    assert.equal(mismatchEval.eligibleForAutoRelease, false);
    assert.equal(mismatchEval.reason, 'amount_mismatch');
    assert.equal(mismatchEval.shouldEscalateToHuman, true);
});

test('confirmTrustedCustomerPixOrderAndNotifyPrinter releases GastroFood Status=1 PIX order to kitchen and prints 40-col thermal slip without pausing AI', async () => {
    resetGastrofoodFirewallStateForTests();

    const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
    const conversationId = '046141b3-2831-4d3e-89be-6592fe2ea3af';
    const storeId = '6D0187D9-E905-4479-AB15-B908F0222607';
    const pedidoId = '5DCE89FC-6403-4589-8148-310C2DA74A8A';

    recordPendingGastrofoodPixOrder({
        tenantId,
        conversationId,
        storeId,
        phone: '11979580806',
        pagto: 'Pix Online',
        cdPedido: '14420',
        pedidoId,
        status: 1
    });

    assert.ok(getPendingGastrofoodPixOrder({ tenantId, conversationId, storeId, phone: '11979580806' }));

    const httpCalls = [];
    const fakeFetch = async (url, init = {}) => {
        const u = String(url);
        const method = String(init.method || 'GET').toUpperCase();
        httpCalls.push({ method, url: u, body: init.body ? String(init.body) : null });

        if (u.includes('/ListaPedidoPagamento') && method === 'GET') {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    value: [{ IdPedidoPagamento: '6AA0EB1E-9B35-4329-A98B-85A09228A2F0', FormaPagto: 'DINHEIRO', Valor: 28 }]
                }),
                text: async () => JSON.stringify({ value: [{ IdPedidoPagamento: '6AA0EB1E-9B35-4329-A98B-85A09228A2F0', FormaPagto: 'DINHEIRO', Valor: 28 }] })
            };
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({ result: true }),
            text: async () => '{"result":true}'
        };
    };

    const companySettings = {
        gfood_store_id: storeId,
        pedido_json_token: 'Bearer TEST_TOKEN',
        aviso_impressao_ativo: true,
        aviso_impressao_estabelecimento: 'burguerplus',
        aviso_impressao_impressora: 'CAIXA'
    };

    const result = await confirmTrustedCustomerPixOrderAndNotifyPrinter({
        tenantId,
        conversationId,
        contactInfo: {
            name: 'Rose Cruz',
            phone: '5511979580806',
            customer_profile: {
                total_orders_count: 3,
                customer_tier: 'super_cliente',
                trusted_pix_receipt: true
            }
        },
        companySettings,
        pedidoId,
        cdPedido: '14420',
        expectedOrderTotal: 28.00,
        receiptAnalysisText:
            '1. TIPO E CONTEXTO: Comprovante oficial de transferência PIX Banco do Brasil. 2. OCR: Valor: R$ 28,00 - Pix Enviado - Pagador: Rosanir Alves da Cruz',
        fetchImpl: fakeFetch
    });

    assert.equal(result.ok, true);
    assert.equal(result.releasedInGastrofood, true);
    assert.equal(result.printedThermalAlert, true);
    assert.equal(result.pausedAi, false);

    // Pending PIX lock must be cleared
    assert.equal(getPendingGastrofoodPixOrder({ tenantId, conversationId, storeId, phone: '11979580806' }), null);

    // Must have patched FormaPagto -> Pix, patched BnPedido Status -> 2, notified socket, and hit EnviarMensagemAtendente
    assert.ok(httpCalls.some((c) => c.method === 'PATCH' && c.url.includes('BnPedidoPagamento(') && c.body.includes('"Pix"')));
    assert.ok(httpCalls.some((c) => c.method === 'PATCH' && c.url.includes(`BnPedido(${pedidoId})`) && c.body.includes('"Status":2')));
    assert.ok(httpCalls.some((c) => c.method === 'POST' && c.url.includes('/PedidoService/EnviarPedidoParaSocket')));
    assert.ok(httpCalls.some((c) => c.method === 'GET' && c.url.includes('/GestorPedidosService/EnviarMensagemAtendente') && /CONFIRMAR\+PIX|CONFIRMAR%20PIX/i.test(c.url)));
});
