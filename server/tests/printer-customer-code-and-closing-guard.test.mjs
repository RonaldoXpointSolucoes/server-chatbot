import test from 'node:test';
import assert from 'node:assert/strict';

import {
    recordVerifiedGastrofoodCustomer,
    getVerifiedGastrofoodCustomer,
    fetchGastrofoodCustomerWithAddresses,
    enforceGastrofoodPreOrderFirewall,
    parseGastrofoodFinalizeOrderIds,
    resolveGastrofoodOrderNumberFromUuid,
    recordSubmittedGastrofoodOrder,
    getPendingGastrofoodPixOrder,
    resetGastrofoodFirewallStateForTests
} from '../src/automation-worker/gastrofood-order-firewall.js';

import {
    buildOfficialCustumerObject,
    buildOfficialGastrofoodFinalizePayload,
    sanitizeOfficialGastrofoodFinalizePayload,
    compactGastrofoodPayloadForVarcharRetry
} from '../src/automation-worker/gastrofood-menu-helper.js';

import {
    extractGastrofoodOrderMeta,
    buildOrderReviewPrinterMessage
} from '../src/automation-worker/aviso-impressao-helper.js';

import {
    buildCustomerProfileFromSources,
    syncAndPersistContactProfile,
    recordOrderInCustomerProfile
} from '../src/automation-worker/contact-profile-memory.js';

import {
    resolveTenantShiftClosingStatus,
    buildClosingSoonPromptDirective,
    buildClosingSoonNudgeKey,
    ClosingSoonNudgeManager,
    resetStoreClosingGuardStateForTests
} from '../src/automation-worker/store-closing-guard.js';

const BURGUER_PLUS_TENANT_ID = '9057ca36-0b29-4fe5-89fb-be5e13387030';
const BURGUER_PLUS_STORE_ID = '6D0187D9-E905-4479-AB15-B908F0222607';
const BURGUER_PLUS_GROUP_GUID = '1C4945F9-28A2-43AB-AC88-FFB1C366A0E8';

const MARIA_PDV_ORPHAN_UUID = '49F7A394-E421-46BE-884F-F23582683328';
const MARIA_WEB_ACTIVE_UUID = '4BB51C40-DC7E-4161-9964-C6C08CBEF372';
const MARIA_DEMO_UUID = '8C68EC7D-65F0-499F-9A48-0FDD0565B542';
const MARIA_VALMIR_UUID = '3308729B-6B2C-4FE9-9C78-8BA22B1DECF9';
const MARIA_ORDER_14453_UUID = 'CBDBC361-7BD1-4248-91EA-30C084D2F0F7';

test('Item #2.1 — Preserves Codigo ("5012" Maria / "13685" Rose) across firewall, menu-helper, sanitizer & compact retry while respecting Zero-CPF LGPD', async () => {
    resetGastrofoodFirewallStateForTests();

    // 1. recordVerifiedGastrofoodCustomer preserves Codigo and GastroFood's own CpfCnpj
    recordVerifiedGastrofoodCustomer({
        tenantId: BURGUER_PLUS_TENANT_ID,
        conversationId: 'conv-maria-codigo',
        customer: {
            IdUsuario: MARIA_WEB_ACTIVE_UUID,
            Codigo: '  5012  ',
            NomeRazao: 'Maria Aparecida Souza',
            Telefone: '5511981471016',
            CpfCnpj: '',
            ListaEndereco: [{
                IdEndereco: '82DA9287-310C-4812-8728-49B8F585B97B',
                Cep: '06754160',
                Logradouro: 'Rua das Acácias',
                Numero: '120',
                Bairro: 'Parque Assunção',
                Cidade: 'Taboão da Serra',
                Uf: 'SP',
                Latitude: '-23.604715',
                Longitude: '-46.763451'
            }]
        }
    });

    const verified = getVerifiedGastrofoodCustomer({
        tenantId: BURGUER_PLUS_TENANT_ID,
        conversationId: 'conv-maria-codigo'
    });
    assert.equal(verified.Codigo, '5012');
    assert.equal(verified.IdUsuario, MARIA_WEB_ACTIVE_UUID);

    // 2. enforceGastrofoodPreOrderFirewall carries Codigo: "5012" and NEVER pulls contactInfo.document_number (Zero-CPF LGPD!)
    const firewallOutcome = await enforceGastrofoodPreOrderFirewall({
        tenantId: BURGUER_PLUS_TENANT_ID,
        conversationId: 'conv-maria-codigo',
        finalPayload: {
            jsOrder: {
                module: 1,
                fkStore: BURGUER_PLUS_STORE_ID,
                subTotal: 131,
                txDelivery: 5,
                discount: 0,
                received: 136,
                pagto: 'Pix Online',
                address: {
                    Cep: '06754160',
                    Logradouro: 'Rua das Acácias',
                    Numero: '120',
                    Bairro: 'Parque Assunção',
                    Cidade: 'Taboão da Serra',
                    Uf: 'SP'
                },
                items: [{ code: '101', name: 'Combo Artesanal', amount: 1, price: 131 }]
            }
        },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: {
            id: 'contact-maria',
            name: 'Maria Aparecida',
            phone: '5511981471016',
            document_number: '17804487835' // Must NOT be pulled into jsOrder.custumer.CpfCnpj or jsOrder.cpf!
        },
        skipStoreOpenCheck: true,
        skipAvailabilityCheck: true,
        fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('/UsuarioService/GetTaxaEntrega')) {
                return new Response(JSON.stringify({
                    result: true,
                    ATaxa: 5,
                    AGuidLoja: `{${BURGUER_PLUS_STORE_ID}}`,
                    ADistancia: '1,420',
                    ATempo: '5 mins',
                    ATempoPreparoEEntrega: '20 mins'
                }), { status: 200 });
            }
            if (u.includes('BnuUsuario(')) {
                return new Response(JSON.stringify({ value: [{ Km: 3, Valor: 5 }], ValorMinimoPedido: 20 }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        }
    });

    assert.equal(firewallOutcome.action, 'allow');
    assert.equal(firewallOutcome.payload.jsOrder.fkCustomer, MARIA_WEB_ACTIVE_UUID);
    assert.equal(firewallOutcome.payload.jsOrder.custumer.Codigo, '5012');
    assert.equal(firewallOutcome.payload.jsOrder.custumer.CpfCnpj, '');
    assert.equal(firewallOutcome.payload.jsOrder.cpf || '', '');

    // 3. buildOfficialGastrofoodFinalizePayload -> sanitizeOfficialGastrofoodFinalizePayload -> compactGastrofoodPayloadForVarcharRetry
    const built = buildOfficialGastrofoodFinalizePayload(firewallOutcome.payload, {
        defaultStoreId: BURGUER_PLUS_STORE_ID,
        isPixOnline: true
    });
    assert.equal(built.payload.jsOrder.custumer.Codigo, '5012');

    const sanitized = sanitizeOfficialGastrofoodFinalizePayload(built.payload, {
        defaultStoreId: BURGUER_PLUS_STORE_ID,
        isPixOnline: true
    });
    assert.equal(sanitized.jsOrder.custumer.Codigo, '5012');

    const compacted = compactGastrofoodPayloadForVarcharRetry(sanitized, {
        defaultStoreId: BURGUER_PLUS_STORE_ID,
        isPixOnline: true
    });
    assert.equal(compacted.jsOrder.custumer.Codigo, '5012');

    // 4. Rose Cruz ("13685") with GastroFood's own BnuUsuario.CpfCnpj already registered + >20 char clamping
    const roseCust = buildOfficialCustumerObject({
        custumer: {
            IdUsuario: '8724FEBF-B98C-48AC-AC92-DB3BCE879F2F',
            codigo: '13685-DATADIVAS-EXTRA-OVERFLOW-999',
            NomeRazao: 'ROSE CRUZ',
            CpfCnpj: '123.456.789-01',
            Telefone: '5511979580806'
        }
    });
    assert.equal(roseCust.Codigo.length, 20);
    assert.equal(roseCust.Codigo, '13685-DATADIVAS-EXTR');
    assert.equal(roseCust.CpfCnpj, '12345678901');
});

test('Item #2.2 — Multi-BnuUsuario deduplication merges Codigo ("5012") + ListaEndereco, selects store-active UUID, and falls back safely to ValidaTelefone', async () => {
    resetGastrofoodFirewallStateForTests();

    const mariaFourAccounts = [
        {
            IdTelefone: 'TEL-1',
            Telefone: '11981471016',
            Identificador: 3,
            Verificado: false,
            FkUsuario: {
                IdUsuario: MARIA_PDV_ORPHAN_UUID,
                Codigo: '5012',
                NomeRazao: 'MARIA APARECIDA',
                CpfCnpj: '',
                QtdPedidos: 10,
                FkGrupoEstabelecimento: {
                    IdGrupoEstabelecimento: 'B163286F-AAAB-4557-81F6-0E1B18541C0D',
                    Descricao: 'Grupo BURGUER PLUS LEGADO'
                },
                ListaEndereco: [
                    {
                        IdEndereco: '52BA140E-6064-40AA-B0AD-9BBF97A5F288',
                        Cep: '06754160',
                        Logradouro: 'RUA DAS ACACIAS',
                        Numero: '120',
                        Bairro: 'PARQUE ASSUNCAO',
                        Cidade: 'TABOAO DA SERRA',
                        Uf: 'SP',
                        Complemento: 'Casa 2'
                    },
                    {
                        IdEndereco: '99AA11BB-6064-40AA-B0AD-9BBF97A5F999',
                        Cep: '06754000',
                        Logradouro: 'Av. Aprígio Bezerra da Silva',
                        Numero: '1500',
                        Bairro: 'Centro',
                        Cidade: 'Taboão da Serra',
                        Uf: 'SP',
                        Referencia: 'Trabalho'
                    }
                ]
            }
        },
        {
            IdTelefone: 'TEL-2',
            Telefone: '11981471016',
            Identificador: 2,
            Verificado: true,
            FkUsuario: {
                IdUsuario: MARIA_WEB_ACTIVE_UUID,
                Codigo: '',
                NomeRazao: 'Maria Aparecida Souza',
                CpfCnpj: '',
                QtdPedidos: 4,
                FkGrupoEstabelecimento: null,
                ListaEndereco: [
                    {
                        IdEndereco: '82DA9287-310C-4812-8728-49B8F585B97B',
                        Cep: '06754160',
                        Logradouro: 'Rua das Acácias',
                        Numero: '120',
                        Bairro: 'Parque Assunção',
                        Cidade: 'Taboão da Serra',
                        Uf: 'SP'
                    }
                ]
            }
        },
        {
            IdTelefone: 'TEL-3',
            Telefone: '11981471016',
            Identificador: 3,
            Verificado: false,
            FkUsuario: {
                IdUsuario: MARIA_DEMO_UUID,
                Codigo: '5012',
                NomeRazao: 'MARIA APARECIDA',
                QtdPedidos: 9,
                FkGrupoEstabelecimento: { IdGrupoEstabelecimento: 'DDDD0000-1111-2222-3333-444444444444' },
                ListaEndereco: []
            }
        },
        {
            IdTelefone: 'TEL-4',
            Telefone: '11981471016',
            Identificador: 3,
            Verificado: false,
            FkUsuario: {
                IdUsuario: MARIA_VALMIR_UUID,
                Codigo: '5012',
                NomeRazao: 'MARIA APARECIDA',
                QtdPedidos: 9,
                FkGrupoEstabelecimento: { IdGrupoEstabelecimento: 'EEEE0000-1111-2222-3333-555555555555' },
                ListaEndereco: []
            }
        }
    ];

    const mariaMockFetch = async (url) => {
        const u = decodeURIComponent(String(url));
        if (u.includes('/BnuUsuarioTelefone') && u.includes("Telefone eq '11981471016'")) {
            return new Response(JSON.stringify({ value: mariaFourAccounts }), { status: 200 });
        }
        if (u.includes(`BnuUsuario(${BURGUER_PLUS_STORE_ID})/FkGrupoEstabelecimento`)) {
            return new Response(JSON.stringify({ IdGrupoEstabelecimento: BURGUER_PLUS_GROUP_GUID }), { status: 200 });
        }
        if (u.includes(`BnuUsuario(${BURGUER_PLUS_STORE_ID})`)) {
            return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        if (u.includes('/v6/server/nuvem/BnPedido')) {
            return new Response(JSON.stringify({
                value: [
                    { PedidoId: '11111111-1111-4111-8111-000000011550', CdPedido: 11550, FkUsuarioCliente: MARIA_WEB_ACTIVE_UUID, Status: 13, Modulo: 1, SubTotal: 95, DataHora: '2026-03-20T20:23:56.143' },
                    { PedidoId: '11111111-1111-4111-8111-000000011397', CdPedido: 11397, FkUsuarioCliente: MARIA_WEB_ACTIVE_UUID, Status: 13, Modulo: 1, SubTotal: 88, DataHora: '2026-03-07T20:48:02.569' },
                    { PedidoId: '11111111-1111-4111-8111-000000011122', CdPedido: 11122, FkUsuarioCliente: MARIA_WEB_ACTIVE_UUID, Status: 13, Modulo: 1, SubTotal: 92, DataHora: '2026-02-06T20:33:14.779' },
                    { PedidoId: '11111111-1111-4111-8111-000000008100', CdPedido: 8100, FkUsuarioCliente: MARIA_WEB_ACTIVE_UUID, Status: 13, Modulo: 1, SubTotal: 79, DataHora: '2025-05-10T20:25:19.141' }
                ]
            }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
    };

    const dedupRes = await fetchGastrofoodCustomerWithAddresses({
        rawPhone: '5511981471016',
        storeId: BURGUER_PLUS_STORE_ID,
        fetchImpl: mariaMockFetch
    });

    assert.equal(dedupRes.cadastrado, true);
    assert.equal(dedupRes.idUsuario, MARIA_WEB_ACTIVE_UUID, 'Must select the UUID with 4 real BnPedido orders at Burguer Plus');
    assert.equal(dedupRes.dados_cadastro.Codigo, '5012', 'Must merge local DataDivas cdCliente = 5012 onto winning BnuUsuario');
    assert.equal(dedupRes.dados_cadastro.QtdPedidos, 10, 'Must preserve max QtdPedidos=10 without naively summing stale replicas');
    assert.equal(dedupRes.dados_cadastro.ListaEndereco.length, 2, 'Must deduplicate Rua das Acácias 120 and keep secondary Work address');
    assert.equal(dedupRes.dados_cadastro.ListaEndereco[0].IdEndereco, '82DA9287-310C-4812-8728-49B8F585B97B');
    assert.equal(dedupRes.dados_cadastro.ListaEndereco[0].Complemento, 'Casa 2', 'Must enrich missing Complemento from sibling address');

    // syncAndPersistContactProfile persists winning id_gastro_food + gastrofood_codigo="5012" + never persists document_number
    let updatedContactPayload = null;
    const mockSupabase = {
        from(table) {
            if (table === 'conversations') {
                return {
                    select: () => ({
                        eq: () => ({
                            eq: () => ({
                                order: () => ({
                                    limit: async () => ({ data: [] })
                                })
                            })
                        })
                    })
                };
            }
            if (table === 'contacts') {
                return {
                    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { tags: [] }, error: null }) }) }),
                    update: (payload) => {
                        updatedContactPayload = payload;
                        return { eq: async () => ({ data: null, error: null }) };
                    }
                };
            }
            return {
                select: () => ({
                    eq: () => ({
                        eq: () => ({ maybeSingle: async () => ({ data: null }) }),
                        maybeSingle: async () => ({ data: null }),
                        order: () => ({ data: [] })
                    })
                }),
                insert: async () => ({ data: null, error: null })
            };
        }
    };

    const syncedContact = await syncAndPersistContactProfile({
        supabase: mockSupabase,
        tenantId: BURGUER_PLUS_TENANT_ID,
        contactInfo: {
            id: 'contact-maria-sync',
            name: 'Maria Aparecida',
            phone: '5511981471016',
            addresses: []
        },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        forceGastrofoodFetch: true,
        fetchImpl: mariaMockFetch
    });

    assert.equal(syncedContact.id_gastro_food, MARIA_WEB_ACTIVE_UUID);
    assert.equal(syncedContact.customer_profile.gastrofood_codigo, '5012');
    assert.equal(syncedContact.customer_profile.total_orders_count, 10);
    assert.equal(syncedContact.customer_profile.recent_orders.length, 4);
    assert.equal('document_number' in (updatedContactPayload || {}), false);

    // Safe fallback to ValidaTelefone when BnuUsuarioTelefone fails (HTTP 500 or network error)
    let fallbackHitValidaTelefone = false;
    const fallbackRes = await fetchGastrofoodCustomerWithAddresses({
        rawPhone: '5511981471016',
        storeId: BURGUER_PLUS_STORE_ID,
        fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('/BnuUsuarioTelefone')) {
                throw new Error('ECONNRESET simulated XData hiccup');
            }
            if (u.includes('/LoginService/ValidaTelefone')) {
                fallbackHitValidaTelefone = true;
                return new Response(JSON.stringify({
                    IdUsuario: MARIA_PDV_ORPHAN_UUID,
                    Codigo: '5012',
                    NomeRazao: 'MARIA APARECIDA',
                    ListaEndereco: [{ IdEndereco: '52BA140E-6064-40AA-B0AD-9BBF97A5F288', Logradouro: 'Rua das Acácias', Numero: '120', Cep: '06754160' }]
                }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        }
    });

    assert.equal(fallbackHitValidaTelefone, true);
    assert.equal(fallbackRes.cadastrado, true);
    assert.equal(fallbackRes.dados_cadastro.Codigo, '5012');

    // Also prefers BnuUsuario belonging to store's FkGrupoEstabelecimento when 0 cloud BnPedido rows exist
    const groupMatchRes = await fetchGastrofoodCustomerWithAddresses({
        rawPhone: '5511977778888',
        storeId: BURGUER_PLUS_STORE_ID,
        fetchImpl: async (url) => {
            const u = decodeURIComponent(String(url));
            if (u.includes('/BnuUsuarioTelefone')) {
                return new Response(JSON.stringify({
                    value: [
                        {
                            Telefone: '11977778888',
                            FkUsuario: {
                                IdUsuario: '11111111-2222-4333-8444-AAAAAAAAAAAA',
                                Codigo: '30541',
                                NomeRazao: 'DINARTE LEGADO',
                                QtdPedidos: 6,
                                FkGrupoEstabelecimento: { IdGrupoEstabelecimento: 'EEEE0000-1111-2222-3333-555555555555' },
                                ListaEndereco: []
                            }
                        },
                        {
                            Telefone: '11977778888',
                            FkUsuario: {
                                IdUsuario: '22222222-2222-4333-8444-BBBBBBBBBBBB',
                                Codigo: '',
                                NomeRazao: 'Dinarte Carlos',
                                QtdPedidos: 1,
                                FkGrupoEstabelecimento: { IdGrupoEstabelecimento: BURGUER_PLUS_GROUP_GUID },
                                ListaEndereco: [{ IdEndereco: '33333333-2222-4333-8444-CCCCCCCCCCCC', Logradouro: 'Rua Central', Numero: '50', Cep: '06754000' }]
                            }
                        }
                    ]
                }), { status: 200 });
            }
            if (u.includes(`BnuUsuario(${BURGUER_PLUS_STORE_ID})/FkGrupoEstabelecimento`)) {
                return new Response(JSON.stringify({ IdGrupoEstabelecimento: BURGUER_PLUS_GROUP_GUID }), { status: 200 });
            }
            return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
    });
    assert.equal(groupMatchRes.idUsuario, '22222222-2222-4333-8444-BBBBBBBBBBBB');
    assert.equal(groupMatchRes.dados_cadastro.Codigo, '30541');
});

test('Item #2.3 — FinalizeOrder ACdPedido UUID ("{CBDBC361-...}") resolves to integer CdPedido (14453) for printer slip, PIX store & customer_profile without duplicate UUID entries', async () => {
    resetGastrofoodFirewallStateForTests();

    const rawFinalizeResponse = {
        result: true,
        ARetorno: 'OK',
        ACdPedido: `{${MARIA_ORDER_14453_UUID}}`,
        AQlubRedirectUrl: ''
    };

    // 1. Synchronous parser recognizes ACdPedido UUID as pedidoId, NOT cdPedido
    const syncParsed = parseGastrofoodFinalizeOrderIds(rawFinalizeResponse);
    assert.equal(syncParsed.pedidoId, MARIA_ORDER_14453_UUID);
    assert.equal(syncParsed.cdPedido, '');

    // 2. Async resolver queries GET /v6/server/nuvem/BnPedido(<uuid>)?$select=CdPedido -> 14453
    let queriedSelectUrl = '';
    const resolved = await resolveGastrofoodOrderNumberFromUuid({
        resData: rawFinalizeResponse,
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        fetchImpl: async (url) => {
            queriedSelectUrl = String(url);
            return new Response(JSON.stringify({ $id: 1, CdPedido: 14453 }), { status: 200 });
        }
    });

    assert.match(queriedSelectUrl, /\/v6\/server\/nuvem\/BnPedido\(CBDBC361-7BD1-4248-91EA-30C084D2F0F7\)\?\$select=CdPedido/);
    assert.equal(resolved.pedidoId, MARIA_ORDER_14453_UUID);
    assert.equal(resolved.cdPedido, '14453');
    assert.equal(resolved.enrichedResData.CdPedido, 14453);
    assert.equal(resolved.enrichedResData.PedidoId, MARIA_ORDER_14453_UUID);

    // 3. Printer message gets real order number #14453 instead of missing number or raw UUID
    const finalPayload = {
        jsOrder: {
            module: 1,
            subTotal: 131,
            txDelivery: 5,
            discount: 0,
            received: 136,
            pagto: 'Pix Online',
            custumer: { NomeRazao: 'MARIA APARECIDA', Codigo: '5012' },
            address: { Logradouro: 'Rua das Acácias', Numero: '120', Bairro: 'Parque Assunção' },
            items: [{ name: 'Combo Plus', amount: 1, price: 131, itemsCuston: [] }]
        }
    };
    const meta = extractGastrofoodOrderMeta(resolved.enrichedResData, finalPayload, { name: 'Maria Aparecida' });
    assert.equal(meta.orderId, MARIA_ORDER_14453_UUID);
    assert.equal(meta.orderNumber, '14453');
    assert.equal(meta.total, 136);

    const printerSlip = buildOrderReviewPrinterMessage({
        resData: resolved.enrichedResData,
        finalPayload,
        contactInfo: { name: 'Maria Aparecida' }
    });
    assert.match(printerSlip, /ATENCAO: REVISAR PEDIDO #14453/);
    assert.doesNotMatch(printerSlip, /CBDBC361/i);

    // 4. recordSubmittedGastrofoodOrder stores both cdPedido="14453" and pedidoId=UUID in pendingPixOrdersStore
    recordSubmittedGastrofoodOrder({
        tenantId: BURGUER_PLUS_TENANT_ID,
        conversationId: 'conv-maria-14453',
        storeId: BURGUER_PLUS_STORE_ID,
        phone: '5511981471016',
        fingerprint: 'fp-14453',
        pagto: 'Pix Online',
        status: 1,
        total: 136,
        response: resolved.enrichedResData
    });
    const pendingPix = getPendingGastrofoodPixOrder({
        tenantId: BURGUER_PLUS_TENANT_ID,
        conversationId: 'conv-maria-14453'
    });
    assert.equal(pendingPix.pedidoId, MARIA_ORDER_14453_UUID);
    assert.equal(pendingPix.cdPedido, '14453');

    // 5. recordOrderInCustomerProfile resolves rawFinalizeResponse directly AND self-heals historical UUID duplicate!
    const contactWithHistoricalUuidDup = {
        id: 'contact-maria-dup',
        customer_profile: {
            total_orders_count: 10,
            total_spent: 900,
            recent_orders: [
                {
                    order_number: MARIA_ORDER_14453_UUID, // Legacy buggy UUID entry
                    order_id: '',
                    date: '2026-12-20T00:39:42.000Z',
                    items_summary: '1x Combo Plus',
                    total: 136
                }
            ]
        }
    };

    const updatedProfile = await recordOrderInCustomerProfile({
        supabase: {
            from: () => ({
                update: () => ({ eq: async () => ({ error: null }) })
            })
        },
        contactInfo: contactWithHistoricalUuidDup,
        finalPayload,
        resData: rawFinalizeResponse, // Unenriched: tests that recordOrderInCustomerProfile resolves UUID -> 14453 itself!
        computedTotal: 136,
        fetchImpl: async () => new Response(JSON.stringify({ CdPedido: 14453 }), { status: 200 })
    });

    assert.equal(updatedProfile.recent_orders.length, 1, 'Must NOT keep duplicate UUID + integer 14453 entries');
    assert.equal(updatedProfile.recent_orders[0].order_number, '14453');
    assert.equal(updatedProfile.recent_orders[0].order_id, MARIA_ORDER_14453_UUID);
    assert.equal(updatedProfile.total_orders_count, 10, 'Already-listed order UUID replaced by 14453 must not double-increment count');

    // Also verify buildCustomerProfileFromSources deduplicates historical UUID entry when BnPedido #14453 arrives
    const rebuilt = buildCustomerProfileFromSources({
        existingProfile: {
            total_orders_count: 10,
            recent_orders: [{ order_number: MARIA_ORDER_14453_UUID, order_id: '', date: '2026-12-20T00:39:42Z', total: 136 }]
        },
        gastrofoodUser: { IdUsuario: MARIA_WEB_ACTIVE_UUID, Codigo: '5012', QtdPedidos: 10 },
        gastrofoodOrders: [
            { PedidoId: MARIA_ORDER_14453_UUID, CdPedido: 14453, Status: 13, Modulo: 1, SubTotal: 131, DataHora: '2026-12-19T21:39:42.055' }
        ]
    });
    assert.equal(rebuilt.recent_orders.length, 1);
    assert.equal(rebuilt.recent_orders[0].order_number, '14453');

    // 6. Timeout/error resilience on BnPedido($select=CdPedido) never throws and never leaks UUID into printer #number
    const degradedResolved = await resolveGastrofoodOrderNumberFromUuid({
        resData: rawFinalizeResponse,
        fetchImpl: async () => {
            throw new Error('AbortError: signal timed out');
        }
    });
    assert.equal(degradedResolved.pedidoId, MARIA_ORDER_14453_UUID);
    assert.equal(degradedResolved.cdPedido, '');
    const degradedSlip = buildOrderReviewPrinterMessage({
        resData: degradedResolved.enrichedResData,
        finalPayload,
        contactInfo: { name: 'Maria Aparecida' }
    });
    assert.doesNotMatch(degradedSlip, /CBDBC361/i);
});

test('Item #3.1 — resolveTenantShiftClosingStatus handles Burguer Plus, Churras Juarez multi-shift, Frigideira Grill fallback, Osivaldo 00:00, cross-midnight 02:00 & X-Point 24/7 B2B exclusion', async () => {
    resetStoreClosingGuardStateForTests();

    // 1. Burguer Plus: Saturday 22:31 BRT -> closes 22:45 -> 14 min remaining -> isClosingSoon: true
    const bpFetch = async (url) => {
        assert.match(String(url), /BnuHorarioAtendimento/);
        return new Response(JSON.stringify({
            value: [
                { Inicio: '07:30', Fim: '22:45', Turno: 1, FkDiaAtendimento: { IdDiaAtendimento: 5, DescricaoDia: 'SEXTA-FEIRA' } },
                { Inicio: '11:00', Fim: '22:45', Turno: 1, FkDiaAtendimento: { IdDiaAtendimento: 6, DescricaoDia: 'SABADO' } }
            ]
        }), { status: 200 });
    };

    const bpStatus = await resolveTenantShiftClosingStatus({
        tenantId: BURGUER_PLUS_TENANT_ID,
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        now: new Date('2026-12-19T22:31:00-03:00'), // Saturday
        fetchImpl: bpFetch
    });
    assert.equal(bpStatus.applicable, true);
    assert.equal(bpStatus.inActiveShift, true);
    assert.equal(bpStatus.shiftStartHHMM, '11:00');
    assert.equal(bpStatus.shiftEndHHMM, '22:45');
    assert.equal(bpStatus.minutesRemaining, 14);
    assert.equal(bpStatus.isClosingSoon, true);
    assert.equal(bpStatus.nextShiftTodayStartHHMM, null);
    assert.equal(bpStatus.source, 'gastrofood_xdata');

    // 2. Churras Juarez multi-shift: Saturday 15:25 BRT -> lunch 11:00–15:45 (20 min left) + dinner 18:00–22:00
    const juarezStoreId = 'EE02E0E3-1111-4222-8333-000000000002';
    const juarezStatus = await resolveTenantShiftClosingStatus({
        tenantId: 'tenant-juarez',
        companySettings: { gfood_store_id: juarezStoreId },
        now: new Date('2026-12-19T15:25:00-03:00'),
        fetchImpl: async () => new Response(JSON.stringify({
            value: [
                { Inicio: '11:00', Fim: '15:45', Turno: 1, FkDiaAtendimento: { IdDiaAtendimento: 6, DescricaoDia: 'SABADO' } },
                { Inicio: '18:00', Fim: '22:00', Turno: 2, FkDiaAtendimento: { IdDiaAtendimento: 6, DescricaoDia: 'SABADO' } }
            ]
        }), { status: 200 })
    });
    assert.equal(juarezStatus.inActiveShift, true);
    assert.equal(juarezStatus.shiftEndHHMM, '15:45');
    assert.equal(juarezStatus.minutesRemaining, 20);
    assert.equal(juarezStatus.isClosingSoon, true);
    assert.equal(juarezStatus.nextShiftTodayStartHHMM, '18:00');

    // 3. Frigideira Grill: gfood_store_id set, 0 rows in BnuHorarioAtendimento -> falls back to horarios_estrutura!
    const frigideiraStatus = await resolveTenantShiftClosingStatus({
        tenantId: 'tenant-frigideira',
        companySettings: {
            gfood_store_id: '956527CD-1111-4222-8333-000000000003',
            horarios_estrutura: [
                { dia: 'Sábado', aberto: true, periodos: [{ inicio: '11:00', fim: '15:00' }] }
            ]
        },
        now: new Date('2026-12-19T14:42:00-03:00'),
        fetchImpl: async () => new Response(JSON.stringify({ value: [] }), { status: 200 })
    });
    assert.equal(frigideiraStatus.source, 'horarios_estrutura');
    assert.equal(frigideiraStatus.shiftEndHHMM, '15:00');
    assert.equal(frigideiraStatus.minutesRemaining, 18);
    assert.equal(frigideiraStatus.isClosingSoon, true);

    // 4. Osivaldo Lanches (non-GastroFood): Saturday 23:40 BRT -> fim "00:00" = 1440 min -> 20 min remaining
    const osivaldoStatus = await resolveTenantShiftClosingStatus({
        tenantId: 'ee7dd113-0000-4000-8000-000000000004',
        companySettings: {
            gfood_store_id: null,
            horarios_estrutura: [
                { dia: 'Sexta-feira', aberto: true, periodos: [{ inicio: '18:00', fim: '23:00' }] },
                { dia: 'Sábado', aberto: true, periodos: [{ inicio: '18:00', fim: '00:00' }] }
            ]
        },
        now: new Date('2026-12-19T23:40:00-03:00')
    });
    assert.equal(osivaldoStatus.inActiveShift, true);
    assert.equal(osivaldoStatus.shiftEndHHMM, '00:00');
    assert.equal(osivaldoStatus.minutesRemaining, 20);
    assert.equal(osivaldoStatus.isClosingSoon, true);

    // 5. Cross-midnight shift (Saturday 18:00–02:00 evaluated on Sunday 01:45 BRT -> 15 min remaining)
    const crossMidnightSettings = {
        horarios_estrutura: [
            { dia: 'Sábado', aberto: true, periodos: [{ inicio: '18:00', fim: '02:00' }] },
            { dia: 'Domingo', aberto: true, periodos: [{ inicio: '18:00', fim: '23:00' }] }
        ]
    };
    const spilloverStatus = await resolveTenantShiftClosingStatus({
        tenantId: 'tenant-madrugada',
        companySettings: crossMidnightSettings,
        now: new Date('2026-12-20T01:45:00-03:00') // Sunday 01:45 AM BRT
    });
    assert.equal(spilloverStatus.inActiveShift, true);
    assert.equal(spilloverStatus.shiftStartHHMM, '18:00');
    assert.equal(spilloverStatus.shiftEndHHMM, '02:00');
    assert.equal(spilloverStatus.minutesRemaining, 15);
    assert.equal(spilloverStatus.isClosingSoon, true);

    const earlyNightCross = await resolveTenantShiftClosingStatus({
        tenantId: 'tenant-madrugada',
        companySettings: crossMidnightSettings,
        now: new Date('2026-12-19T23:50:00-03:00') // Saturday 23:50 -> 130 min left until 02:00
    });
    assert.equal(earlyNightCross.inActiveShift, true);
    assert.equal(earlyNightCross.minutesRemaining, 130);
    assert.equal(earlyNightCross.isClosingSoon, false);

    // 6. Fallback 2: openTime / closeTime
    const openCloseStatus = await resolveTenantShiftClosingStatus({
        tenantId: 'tenant-open-close',
        companySettings: { openTime: '18:00', closeTime: '23:00' },
        now: new Date('2026-12-19T22:35:00-03:00')
    });
    assert.equal(openCloseStatus.source, 'open_close_time');
    assert.equal(openCloseStatus.minutesRemaining, 25);
    assert.equal(openCloseStatus.isClosingSoon, true);

    // 7. X-Point Soluções 24/7 B2B exclusion + closed GastroFood store exclusion
    const xpointExcluded = await resolveTenantShiftClosingStatus({
        tenantId: '8b1e427b-0000-4000-8000-000000000005',
        companySettings: {
            selectedCategory: 'tecnologia',
            totem_pro_enabled: true,
            horarios_estrutura: [{ dia: 'Sábado', aberto: true, periodos: [{ inicio: '08:00', fim: '19:00' }] }]
        },
        domainCaps: { is24x7SelfServiceAi: true },
        now: new Date('2026-12-19T18:45:00-03:00')
    });
    assert.equal(xpointExcluded.applicable, false);
    assert.equal(xpointExcluded.isClosingSoon, false);
    assert.equal(xpointExcluded.source, 'excluded_24x7_b2b');

    const alreadyClosed = await resolveTenantShiftClosingStatus({
        tenantId: BURGUER_PLUS_TENANT_ID,
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        gastrofoodLiveStoreStatus: { ok: true, open: false },
        now: new Date('2026-12-19T22:31:00-03:00')
    });
    assert.equal(alreadyClosed.applicable, false);
    assert.equal(alreadyClosed.source, 'store_closed');
});

test('Item #3.1 LIVE (read-only) — BnuHorarioAtendimento smoke test for Burguer Plus (Sat 22:31 BRT -> closes 22:45, 14 min left)', async () => {
    resetStoreClosingGuardStateForTests();

    const liveBp = await resolveTenantShiftClosingStatus({
        tenantId: BURGUER_PLUS_TENANT_ID,
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        now: new Date('2026-12-19T22:31:00-03:00'), // Saturday 22:31 BRT
        forceRefresh: true
    });

    assert.equal(liveBp.applicable, true);
    assert.equal(liveBp.source, 'gastrofood_xdata');
    assert.equal(liveBp.inActiveShift, true);
    assert.equal(liveBp.shiftStartHHMM, '11:00');
    assert.equal(liveBp.shiftEndHHMM, '22:45');
    assert.equal(liveBp.minutesRemaining, 14);
    assert.equal(liveBp.isClosingSoon, true);
});

test('Item #3.2 — Layer 1 buildClosingSoonPromptDirective: first warning overrides Luna Recepção brevity, subsequent turn enters agility mode, and active order suppresses alert', () => {
    const closingStatus = {
        applicable: true,
        inActiveShift: true,
        shiftStartHHMM: '11:00',
        shiftEndHHMM: '22:45',
        minutesRemaining: 16,
        isClosingSoon: true,
        warningThresholdMinutes: 30,
        nextShiftTodayStartHHMM: null,
        dateKey: '2026-12-19'
    };
    const nowMs = Date.parse('2026-12-19T22:29:00-03:00');

    // 1. First message ("Olá") with no prior warning -> mandatory alert overriding Luna Recepção
    const firstTurn = buildClosingSoonPromptDirective({
        closingStatus,
        activeSessionMsgs: [
            { sender_type: 'client', text_content: 'Olá', timestamp: '2026-12-19T22:28:55-03:00' }
        ],
        sameDayOrders: [],
        nowMs
    });
    assert.equal(firstTurn.injected, true);
    assert.equal(firstTurn.mode, 'first_warning');
    assert.ok(firstTurn.promptText.includes('[🚨 ALERTA DE FECHAMENTO PRÓXIMO DA COZINHA/LOJA — AVISO OBRIGATÓRIO NESTA RESPOSTA]'));
    assert.ok(firstTurn.promptText.includes('22:45'));
    assert.ok(firstTurn.promptText.includes('16 min'));
    assert.match(firstTurn.promptText, /LUNA RECEPÇÃO/i);
    assert.ok(firstTurn.promptText.includes('[LINK_CARDAPIO]'));

    // 2. Subsequent turn after Luna already warned about 22:45 -> silent agility mode (no repeated full speech)
    const secondTurn = buildClosingSoonPromptDirective({
        closingStatus: { ...closingStatus, minutesRemaining: 14 },
        activeSessionMsgs: [
            { sender_type: 'client', text_content: 'Olá', timestamp: '2026-12-19T22:28:55-03:00' },
            {
                sender_type: 'bot',
                text_content: 'Boa noite, Ettore! Nossa cozinha encerra os pedidos às 22:45, mas ainda dá tempo! Segue nosso cardápio:',
                timestamp: '2026-12-19T22:29:10-03:00'
            },
            { sender_type: 'client', text_content: 'Quero um Plus Bacon', timestamp: '2026-12-19T22:31:00-03:00' }
        ],
        sameDayOrders: [],
        nowMs: Date.parse('2026-12-19T22:31:00-03:00')
    });
    assert.equal(secondTurn.injected, true);
    assert.equal(secondTurn.mode, 'agility_mode');
    assert.ok(
        secondTurn.promptText.includes('[MODO AGILIDADE PRÉ-FECHAMENTO: faltam 14 min até 22:45 — conduza o fechamento com agilidade sem repetir o aviso completo]')
    );

    // 3. Suppressed when customer already placed an order in the current shift
    const suppressedBySameDay = buildClosingSoonPromptDirective({
        closingStatus,
        activeSessionMsgs: [],
        sameDayOrders: [{ orderNumber: '14453', timeHHMM: '21:39', statusLabel: 'EM PREPARO' }],
        nowMs
    });
    assert.equal(suppressedBySameDay.injected, false);
    assert.equal(suppressedBySameDay.reason, 'same_day_order_in_current_shift');

    const suppressedBySessionOrder = buildClosingSoonPromptDirective({
        closingStatus,
        activeSessionMsgs: [],
        sameDayOrders: [],
        sessionOrderContext: { lastCreatedOrderId: MARIA_ORDER_14453_UUID },
        nowMs
    });
    assert.equal(suppressedBySessionOrder.injected, false);

    // Multi-shift nuance: lunch order at 12:30 does NOT suppress dinner closing warning at 21:40 (shiftStart 18:00)!
    const dinnerAfterLunchOrder = buildClosingSoonPromptDirective({
        closingStatus: {
            ...closingStatus,
            shiftStartHHMM: '18:00',
            shiftEndHHMM: '22:00',
            minutesRemaining: 20
        },
        activeSessionMsgs: [],
        sameDayOrders: [{ orderNumber: '14401', timeHHMM: '12:30', statusLabel: 'CONCLUÍDO / ENTREGUE' }],
        nowMs: Date.parse('2026-12-19T21:40:00-03:00')
    });
    assert.equal(dinnerAfterLunchOrder.injected, true);
    assert.equal(dinnerAfterLunchOrder.mode, 'first_warning');
});

test('Item #3.3 — Layer 2 ClosingSoonNudgeManager enforces local-dev suspension and all 8 safety gates (including Web BnPedido, decline, pause, and DB/memory one-shot idempotency)', async () => {
    resetGastrofoodFirewallStateForTests();
    resetStoreClosingGuardStateForTests();

    const bpScheduleFetch = async (url) => {
        const u = decodeURIComponent(String(url));
        if (u.includes('/BnuHorarioAtendimento')) {
            return new Response(JSON.stringify({
                value: [
                    { Inicio: '11:00', Fim: '22:45', Turno: 1, FkDiaAtendimento: { IdDiaAtendimento: 6, DescricaoDia: 'SABADO' } }
                ]
            }), { status: 200 });
        }
        if (u.includes('/UsuarioService/GetHorarioAtendimento')) {
            return new Response(JSON.stringify({ result: true }), { status: 200 });
        }
        if (u.includes('/v6/server/nuvem/BnPedido')) {
            return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
    };

    // 0. Local-dev suspension check (IS_LOCAL_DEV='true' and DISABLE_AUTO_START_SESSIONS='true')
    const localDevMgr = new ClosingSoonNudgeManager({ env: { IS_LOCAL_DEV: 'true' } });
    assert.equal(localDevMgr.start(), false);
    const sweepSuspended = await localDevMgr.runSweep();
    assert.equal(sweepSuspended.suspended, true);

    const baseClosingAt2229 = {
        applicable: true,
        inActiveShift: true,
        shiftStartHHMM: '11:00',
        shiftEndHHMM: '22:45',
        minutesRemaining: 16,
        isClosingSoon: true,
        dateKey: '2026-12-19'
    };

    const dbMessagesByConv = new Map();
    const dispatchedNudges = [];
    let allowNode = true;
    let hasLease = true;
    let storeStillOpen = true;
    let aiAllowed = true;
    let customFetch = bpScheduleFetch;

    const createMockDb = () => ({
        from(table) {
            if (table === 'messages') {
                return {
                    select: () => ({
                        eq: (_col, convId) => ({
                            order: () => ({
                                limit: async () => ({
                                    data: dbMessagesByConv.get(convId) || []
                                })
                            })
                        })
                    })
                };
            }
            return {};
        }
    });

    const mgr = new ClosingSoonNudgeManager({
        env: { IS_LOCAL_DEV: 'false', DISABLE_AUTO_START_SESSIONS: 'false' },
        supabase: createMockDb(),
        nodeId: 'production-worker',
        fetchImpl: (...args) => customFetch(...args),
        isInstanceAllowedForNodeFn: () => allowNode,
        hasActiveSessionLeaseFn: async () => hasLease,
        checkGastrofoodStoreOpenFn: async () => ({ ok: true, open: storeStillOpen }),
        checkCanSendAiResponseFn: async () => ({ allowed: aiAllowed, reason: aiAllowed ? null : 'ai_paused' }),
        sendNudgeFn: async (payload) => {
            dispatchedNudges.push(payload);
            const list = dbMessagesByConv.get(payload.candidate.conversationId) || [];
            list.unshift({
                id: `nudge-${dispatchedNudges.length}`,
                sender_type: 'bot',
                direction: 'outbound',
                timestamp: '2026-12-19T22:36:00-03:00',
                text_content: payload.messageText,
                raw_payload: { closing_soon_nudge_key: payload.nudgeKey }
            });
            dbMessagesByConv.set(payload.candidate.conversationId, list);
            return { sent: true };
        }
    });

    const t2229 = Date.parse('2026-12-19T22:29:26-03:00');
    const t2230 = Date.parse('2026-12-19T22:30:00-03:00');
    const t2232 = Date.parse('2026-12-19T22:32:00-03:00'); // 13 min left (outside 7..11 window)
    const t2236 = Date.parse('2026-12-19T22:36:00-03:00'); // 9 min left & 6 min silence -> SWEET SPOT!

    // Register Ettore's conversation at 22:29:26 BRT
    dbMessagesByConv.set('conv-ettore', [
        {
            id: 'm2',
            sender_type: 'bot',
            direction: 'outbound',
            timestamp: '2026-12-19T22:29:53-03:00',
            text_content: 'Boa noite, Ettore! Segue nosso cardápio: https://www.burguerplus.com.br',
            raw_payload: {}
        },
        {
            id: 'm1',
            sender_type: 'client',
            direction: 'inbound',
            timestamp: '2026-12-19T22:29:30-03:00',
            text_content: 'É da true burguer?',
            raw_payload: {}
        }
    ]);

    const reg = mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-ettore',
        contactId: 'contact-ettore',
        jid: '5511958363028@s.whatsapp.net',
        phone: '5511958363028',
        contactName: 'Ettore',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: baseClosingAt2229,
        lastClientText: 'É da true burguer?',
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    assert.equal(reg.registered, true);

    // Gate 2 (too early: 13 min remaining at 22:32 -> keeps candidate waiting)
    const earlySweep = await mgr.runSweep(new Date(t2232));
    assert.equal(earlySweep.sent, 0);
    assert.equal(earlySweep.results[0].reason, 'gate2_outside_window_too_early');
    assert.equal(mgr.candidates.size, 1);

    // Gate 3 (insufficient silence: store replied 2 min ago at 22:34:30 -> does not interrupt)
    mgr.touchStoreReply({
        tenantId: BURGUER_PLUS_TENANT_ID,
        conversationId: 'conv-ettore',
        atMs: Date.parse('2026-12-19T22:34:30-03:00')
    });
    const noisySweep = await mgr.runSweep(new Date(t2236));
    assert.equal(noisySweep.sent, 0);
    assert.equal(noisySweep.results[0].reason, 'gate3_insufficient_silence');

    // Restore store timestamp to 22:29:53 (6 min silence at 22:36, 9 min remaining) -> ALL 8 GATES PASS!
    mgr.candidates.get(`${BURGUER_PLUS_TENANT_ID}:conv-ettore`).lastStoreAtMs = t2230;
    const happySweep = await mgr.runSweep(new Date(t2236));
    assert.equal(happySweep.sent, 1);
    assert.equal(dispatchedNudges.length, 1);
    const expectedKey = buildClosingSoonNudgeKey({
        tenantId: BURGUER_PLUS_TENANT_ID,
        conversationId: 'conv-ettore',
        dateKey: '2026-12-19',
        shiftEndHHMM: '22:45'
    });
    assert.equal(dispatchedNudges[0].nudgeKey, expectedKey);
    assert.match(dispatchedNudges[0].messageText, /Oi, Ettore!/);
    assert.match(dispatchedNudges[0].messageText, /22:45/);
    assert.match(dispatchedNudges[0].messageText, /9 minutinhos/);

    // Gate 8 (Memory idempotency: re-registering same conversation in same shift is immediately rejected)
    const reRegSameShift = mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-ettore',
        jid: '5511958363028@s.whatsapp.net',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: { ...baseClosingAt2229, minutesRemaining: 9 },
        lastClientText: 'Qual o lanche mais vendido?',
        lastClientAtMs: t2229
    });
    assert.equal(reRegSameShift.registered, false);
    assert.equal(reRegSameShift.reason, 'already_nudged_for_shift');

    // Gate 8 (DB idempotency across simulated restart: new manager instance with empty memory checks raw_payload.closing_soon_nudge_key in DB!)
    const restartedMgr = new ClosingSoonNudgeManager({
        env: { IS_LOCAL_DEV: 'false' },
        supabase: createMockDb(),
        fetchImpl: bpScheduleFetch,
        checkGastrofoodStoreOpenFn: async () => ({ ok: true, open: true }),
        checkCanSendAiResponseFn: async () => ({ allowed: true }),
        sendNudgeFn: async () => {
            throw new Error('MUST NEVER SEND DUPLICATE NUDGE AFTER RESTART');
        }
    });
    restartedMgr.candidates.set(`${BURGUER_PLUS_TENANT_ID}:conv-ettore`, {
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-ettore',
        jid: '5511958363028@s.whatsapp.net',
        phone: '11958363028',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    // Ensure DB newest message timestamp is >4m old so it reaches Gate 8 DB check cleanly
    dbMessagesByConv.get('conv-ettore')[0].timestamp = '2026-12-19T22:30:00-03:00';
    const restartSweep = await restartedMgr.runSweep(new Date(t2236));
    assert.equal(restartSweep.sent, 0);
    assert.equal(restartSweep.results[0].reason, 'gate8_already_nudged_db');

    // Gate 6 (Web Order Origem=2 on www.burguerplus.com.br detected live in GastroFood BnPedido via phone -> BnuUsuarioTelefone!)
    dbMessagesByConv.set('conv-web-buyer', [
        { id: 'w1', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T22:29:00-03:00', text_content: 'Manda o link do cardápio' }
    ]);
    customFetch = async (url) => {
        const u = decodeURIComponent(String(url));
        if (u.includes('/BnuHorarioAtendimento')) {
            return new Response(JSON.stringify({
                value: [{ Inicio: '11:00', Fim: '22:45', Turno: 1, FkDiaAtendimento: { IdDiaAtendimento: 6 } }]
            }), { status: 200 });
        }
        if (u.includes('/v6/server/nuvem/BnPedido')) {
            return new Response(JSON.stringify({
                value: [{
                    PedidoId: 'AAAA1111-2222-4333-8444-555555555555',
                    CdPedido: 14460,
                    Origem: 2, // Cardápio Digital Web!
                    Status: 2,
                    FkUsuarioCliente: 'BBBB1111-2222-4333-8444-666666666666',
                    DataHora: '2026-12-19T22:33:10.000'
                }]
            }), { status: 200 });
        }
        if (u.includes('/BnuUsuarioTelefone') && u.includes("Telefone eq '11966667777'")) {
            return new Response(JSON.stringify({
                value: [{ Telefone: '11966667777', FkUsuario: { IdUsuario: 'BBBB1111-2222-4333-8444-666666666666' } }]
            }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
    };
    mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-web-buyer',
        jid: '5511966667777@s.whatsapp.net',
        phone: '5511966667777',
        contactName: 'Lucas',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: baseClosingAt2229,
        lastClientText: 'Manda o link do cardápio',
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    const webOrderSweep = await mgr.runSweep(new Date(t2236));
    assert.equal(webOrderSweep.sent, 0);
    assert.equal(webOrderSweep.results[0].reason, 'gate6_order_in_gastrofood_bnpedido');
    customFetch = bpScheduleFetch;

    // Gate 7 (Decline / Farewell message from customer blocks nudge)
    dbMessagesByConv.set('conv-declined', [
        { id: 'd1', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T22:30:00-03:00', text_content: 'Valeu, deixa pra outro dia!' }
    ]);
    mgr.candidates.set(`${BURGUER_PLUS_TENANT_ID}:conv-declined`, {
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-declined',
        jid: '5511944445555@s.whatsapp.net',
        phone: '11944445555',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    const declineSweep = await mgr.runSweep(new Date(t2236));
    assert.equal(declineSweep.sent, 0);
    assert.equal(declineSweep.results[0].reason, 'gate7_customer_declined_or_farewell');

    // Gate 5 (AI paused / human took over blocks nudge)
    aiAllowed = false;
    mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-paused',
        jid: '5511933334444@s.whatsapp.net',
        phone: '5511933334444',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: baseClosingAt2229,
        lastClientText: 'Quais hambúrgueres vocês têm?',
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    const pausedSweep = await mgr.runSweep(new Date(t2236));
    assert.equal(pausedSweep.sent, 0);
    assert.equal(pausedSweep.results[0].reason, 'gate5_ai_not_allowed');
    aiAllowed = true;

    // Gate 4 (Store closed early live in GastroFood blocks nudge)
    storeStillOpen = false;
    mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-early-close',
        jid: '5511922223333@s.whatsapp.net',
        phone: '5511922223333',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: baseClosingAt2229,
        lastClientText: 'Ainda estão abertos?',
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    const earlyCloseSweep = await mgr.runSweep(new Date(t2236));
    assert.equal(earlyCloseSweep.sent, 0);
    assert.equal(earlyCloseSweep.results[0].reason, 'gate4_store_closed_early');
    storeStillOpen = true;

    // Gate 1 (Node / Lease ownership check blocks nudge on non-owning replica)
    hasLease = false;
    mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-other-node',
        jid: '5511911112222@s.whatsapp.net',
        phone: '5511911112222',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: baseClosingAt2229,
        lastClientText: 'Oi, boa noite',
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    const noLeaseSweep = await mgr.runSweep(new Date(t2236));
    assert.equal(noLeaseSweep.sent, 0);
    assert.equal(noLeaseSweep.results[0].reason, 'gate1_no_session_lease');
    hasLease = true;
    allowNode = false;
    mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-disallowed-node',
        jid: '5511900001111@s.whatsapp.net',
        phone: '5511900001111',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: baseClosingAt2229,
        lastClientText: 'Oi, boa noite',
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    const disallowedSweep = await mgr.runSweep(new Date(t2236));
    assert.equal(disallowedSweep.sent, 0);
    assert.equal(disallowedSweep.results[0].reason, 'gate1_node_disallowed');
    allowNode = true;

    // Gate 2 (< 7 min left before close: expires candidate without nudging at 22:41 = 4 min remaining)
    mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-too-late',
        jid: '5511988880000@s.whatsapp.net',
        phone: '5511988880000',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: baseClosingAt2229,
        lastClientText: 'Oi',
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    const tooLateSweep = await mgr.runSweep(new Date('2026-12-19T22:41:00-03:00'));
    assert.equal(tooLateSweep.sent, 0);
    assert.equal(tooLateSweep.results[0].reason, 'gate2_window_expired_too_close');
    assert.equal(mgr.candidates.has(`${BURGUER_PLUS_TENANT_ID}:conv-too-late`), false);

    // Gate 6b (Order coupon already present in Supabase messages blocks nudge)
    dbMessagesByConv.set('conv-chat-ordered', [
        {
            id: 'ord1',
            sender_type: 'automation',
            direction: 'outbound',
            timestamp: '2026-12-19T22:31:00-03:00',
            text_content: '⭐ *Segue seu pedido* ⭐\n*Pedido Nº*: 14461\n1 Plus Bacon R$ 36,00\n*Total*: R$ 41,00'
        },
        {
            id: 'c1',
            sender_type: 'client',
            direction: 'inbound',
            timestamp: '2026-12-19T22:29:00-03:00',
            text_content: 'Quero um Plus Bacon'
        }
    ]);
    mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-chat-ordered',
        jid: '5511988881111@s.whatsapp.net',
        phone: '5511988881111',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: baseClosingAt2229,
        lastClientText: 'Quero um Plus Bacon',
        lastClientAtMs: t2229,
        lastStoreAtMs: t2230
    });
    const chatOrderedSweep = await mgr.runSweep(new Date(t2236));
    assert.equal(chatOrderedSweep.sent, 0);
    assert.equal(chatOrderedSweep.results[0].reason, 'gate6_order_in_messages');

    // Immediate candidate clear on order finalized / ticket resolved
    mgr.registerCandidate({
        tenantId: BURGUER_PLUS_TENANT_ID,
        instanceId: 'inst-bp',
        conversationId: 'conv-clear-test',
        jid: '5511988882222@s.whatsapp.net',
        phone: '5511988882222',
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        closingStatus: baseClosingAt2229,
        lastClientText: 'Boa noite',
        lastClientAtMs: t2229
    });
    assert.equal(mgr.candidates.has(`${BURGUER_PLUS_TENANT_ID}:conv-clear-test`), true);
    mgr.clearCandidate({ tenantId: BURGUER_PLUS_TENANT_ID, conversationId: 'conv-clear-test' });
    assert.equal(mgr.candidates.has(`${BURGUER_PLUS_TENANT_ID}:conv-clear-test`), false);
});
