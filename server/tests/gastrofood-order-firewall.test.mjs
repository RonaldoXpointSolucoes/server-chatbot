import test from 'node:test';
import assert from 'node:assert/strict';

import {
    normalizeGastrofoodPhone,
    parseGastrofoodDistanceKm,
    formatGastrofoodDistanceKm,
    evaluateGastrofoodDeliveryQuoteResponse,
    calculateGastrofoodDeliveryQuote,
    fetchGastrofoodCustomerWithAddresses,
    buildGastrofoodOrderFingerprint,
    enforceGastrofoodPreOrderFirewall,
    recordVerifiedGastrofoodCustomer,
    recordSubmittedGastrofoodOrder,
    withGastrofoodOrderLock,
    resetGastrofoodFirewallStateForTests,
    checkGastrofoodStoreOpen,
    validateGastrofoodCartAvailability,
    parseGastrofoodBrtDateMs,
    checkRecentGastrofoodOrderAfterTimeout,
    getGastrofoodCartState,
    clearGastrofoodCartProcessing,
    recordPendingGastrofoodPixOrder,
    getPendingGastrofoodPixOrder,
    clearPendingGastrofoodPixOrder
} from '../src/automation-worker/gastrofood-order-firewall.js';

const BURGUER_PLUS_STORE_ID = '6D0187D9-E905-4479-AB15-B908F0222607';
const TENANT_ID = '9057ca36-0b29-4fe5-89fb-be5e13387030';

test('normalizeGastrofoodPhone remove DDI 55 de números brasileiros de 12 e 13 dígitos para ValidaTelefone', () => {
    assert.equal(normalizeGastrofoodPhone('5511979580806'), '11979580806');
    assert.equal(normalizeGastrofoodPhone('+55 (11) 97958-0806'), '11979580806');
    assert.equal(normalizeGastrofoodPhone('551147871234'), '1147871234');
    assert.equal(normalizeGastrofoodPhone('11979580806'), '11979580806');
    assert.equal(normalizeGastrofoodPhone('(11) 97596-0999'), '11975960999');
});

test('parseGastrofoodDistanceKm e formatGastrofoodDistanceKm nunca geram "0" ou "0 km" para endereços vizinhos', () => {
    assert.equal(parseGastrofoodDistanceKm('0,266'), 0.266);
    assert.equal(parseGastrofoodDistanceKm('1,322'), 1.322);
    assert.equal(parseGastrofoodDistanceKm('0'), 0);
    assert.equal(parseGastrofoodDistanceKm(''), null);
    assert.equal(formatGastrofoodDistanceKm(0.266), '0,266');
    assert.equal(formatGastrofoodDistanceKm(1.3224), '1,322');
    assert.equal(formatGastrofoodDistanceKm(0.08), '0,08');
    const zeroFormatted = formatGastrofoodDistanceKm(0);
    assert.notEqual(zeroFormatted, '0');
    assert.notEqual(zeroFormatted, '');
    assert.ok(parseGastrofoodDistanceKm(zeroFormatted) > 0);
});

test('Spec #1: checkGastrofoodStoreOpen valida GetHorarioAtendimento ({ GuidEstab }) com fallback LojaAberta e bloqueia loja fechada', async () => {
    resetGastrofoodFirewallStateForTests();
    const requests = [];

    const closedFetch = async (url, opts = {}) => {
        requests.push({ url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
        if (String(url).includes('/UsuarioService/GetHorarioAtendimento')) {
            return new Response(JSON.stringify({
                result: false,
                AMsg: 'Loja fechada no momento!',
                ANextOpening: 'Abre hoje às 18:00'
            }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    const statusClosed = await checkGastrofoodStoreOpen({
        storeId: `{${BURGUER_PLUS_STORE_ID}}`,
        fetchImpl: closedFetch
    });

    assert.equal(requests[0].method, 'POST');
    assert.deepEqual(requests[0].body, { GuidEstab: BURGUER_PLUS_STORE_ID });
    assert.equal(statusClosed.ok, true);
    assert.equal(statusClosed.open, false);
    assert.equal(statusClosed.message, 'Loja fechada no momento!');
    assert.equal(statusClosed.nextOpening, 'Abre hoje às 18:00');

    // Fallback para GET /UsuarioService/LojaAberta?e=<slug> quando GetHorarioAtendimento falha HTTP 500
    const fallbackFetch = async (url) => {
        const u = String(url);
        if (u.includes('/UsuarioService/GetHorarioAtendimento')) {
            return new Response('Internal Error', { status: 500 });
        }
        if (u.includes('/UsuarioService/LojaAberta?e=burguerplus')) {
            return new Response(JSON.stringify({ value: false }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${u}`);
    };

    const fallbackClosed = await checkGastrofoodStoreOpen({
        storeId: BURGUER_PLUS_STORE_ID,
        slug: 'burguerplus',
        fetchImpl: fallbackFetch
    });
    assert.equal(fallbackClosed.ok, true);
    assert.equal(fallbackClosed.open, false);
    assert.equal(fallbackClosed.message, 'Fora do horário de atendimento!');

    // Firewall deve bloquear FinalizeOrder imediatamente quando loja está fechada
    const firewallBlocked = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-closed-store',
        finalPayload: {
            jsOrder: {
                module: 2,
                fkStore: BURGUER_PLUS_STORE_ID,
                subTotal: 35,
                txDelivery: 0,
                discount: 0,
                received: 35,
                pagto: 'Pix',
                items: [{ code: '1', name: 'Plus Bacon', amount: 1, price: 35 }]
            }
        },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511993788988', name: 'Cleber' },
        fetchImpl: closedFetch
    });

    assert.equal(firewallBlocked.action, 'block');
    assert.equal(firewallBlocked.reason, 'store_closed');
    assert.equal(firewallBlocked.toolResult.bloqueado_loja_fechada, true);
    assert.match(firewallBlocked.toolResult.orientacao, /18:00/);
});

test('Spec #2: evaluateGastrofoodDeliveryQuoteResponse trata bugs do Delphi (falso-positivo 0km vs AMsg residual na faixa grátis >0km)', () => {
    const brokenDelphiRes = evaluateGastrofoodDeliveryQuoteResponse({
        apiData: {
            result: true,
            ATaxa: 0,
            AGuidLoja: `{${BURGUER_PLUS_STORE_ID}}`,
            AMsg: 'Fora da area de atendimento!',
            ADistancia: '0',
            ATempo: '0 min',
            ATempoPreparoEEntrega: '15 mins'
        }
    });
    assert.equal(brokenDelphiRes.validApiQuote, false);
    assert.equal(brokenDelphiRes.dentroDoRaio, false);

    // Retorno real de GetTaxaEntrega para Cleber (Praça Miguel Ortega, 439 -> 0,222 km, faixa <= 0.4km grátis, ATempo "0 min", timeInMinutes: 1)
    const cleberLiveRes = evaluateGastrofoodDeliveryQuoteResponse({
        apiData: {
            result: true,
            ATaxa: 0,
            AGuidLoja: `{${BURGUER_PLUS_STORE_ID}}`,
            AMsg: 'Fora da area de atendimento!',
            ADistancia: '0,222',
            ATempo: '0 min',
            ATempoPreparoEEntrega: '16 mins',
            timeInMinutes: 1,
            timePrepareAndDeliverInMinutes: 16
        }
    });
    assert.equal(cleberLiveRes.validApiQuote, true);
    assert.equal(cleberLiveRes.dentroDoRaio, true);
    assert.equal(cleberLiveRes.taxaEntrega, 0);
    assert.equal(cleberLiveRes.distanciaKm, 0.222);
    assert.equal(cleberLiveRes.distanciaFormatted, '0,222');
    assert.equal(cleberLiveRes.tempoViagem, '1 min');
    assert.equal(cleberLiveRes.tempoPreparoEEntrega, '16 mins');

    // Rejeição explícita value:false ou result:false ou ATaxa < 0
    const outOfAreaValueFalse = evaluateGastrofoodDeliveryQuoteResponse({
        apiData: {
            value: false,
            ATaxa: -1,
            AMsg: 'Fora da area de atendimento!',
            ADistancia: ''
        }
    });
    assert.equal(outOfAreaValueFalse.dentroDoRaio, false);
});

test('Spec #2: calculateGastrofoodDeliveryQuote usa POST UsuarioService/GetTaxaEntrega com AOrigem = endereço do CLIENTE e GetLatLonEndereco', async () => {
    resetGastrofoodFirewallStateForTests();
    let capturedTaxaBody = null;
    let capturedGeoBody = null;

    const mockFetch = async (url, opts = {}) => {
        const u = String(url);
        if (u.includes('/UsuarioService/GetLatLonEndereco')) {
            capturedGeoBody = JSON.parse(opts.body);
            return new Response(JSON.stringify({ Latitude: -23.604715, Longitude: -46.7634516 }), { status: 200 });
        }
        if (u.includes('/UsuarioService/GetTaxaEntrega')) {
            capturedTaxaBody = JSON.parse(opts.body);
            return new Response(JSON.stringify({
                result: true,
                ATaxa: 0,
                AGuidLoja: `{${BURGUER_PLUS_STORE_ID}}`,
                AMsg: 'Fora da area de atendimento!',
                ADistancia: '0,222',
                ATempo: '0 min',
                ATempoPreparoEEntrega: '16 mins',
                timeInMinutes: 1,
                timePrepareAndDeliverInMinutes: 16
            }), { status: 200 });
        }
        if (u.includes('BnuUsuario(')) {
            return new Response(JSON.stringify({
                value: [{ Km: 0.4, Valor: 0 }, { Km: 3, Valor: 5 }],
                ValorMinimoPedido: 20,
                TempoPreparoEmMinutos: 15
            }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
    };

    const quote = await calculateGastrofoodDeliveryQuote({
        tenantId: TENANT_ID,
        conversationId: 'conv-cleber-quote',
        storeId: BURGUER_PLUS_STORE_ID,
        address: {
            Cep: '06754-160',
            Logradouro: 'Praça Miguel Ortega',
            Numero: '439',
            Bairro: 'Parque Assunção',
            Cidade: 'Taboão da Serra',
            Uf: 'SP'
        },
        fetchImpl: mockFetch
    });

    assert.ok(capturedGeoBody);
    assert.match(capturedGeoBody.AEnderecoCompleto, /Praça Miguel Ortega, 439/);
    assert.ok(capturedTaxaBody, 'Deve chamar POST UsuarioService/GetTaxaEntrega');
    assert.equal(capturedTaxaBody.GuidGrupo, '00000000-0000-0000-0000-000000000000');
    assert.equal(capturedTaxaBody.GuidEstab, BURGUER_PLUS_STORE_ID);
    assert.equal(
        capturedTaxaBody.AOrigem,
        'Praça Miguel Ortega, 439, Parque Assunção, Taboão da Serra - SP',
        'CRÍTICO: AOrigem DEVE ser o endereço completo do CLIENTE, NUNCA o da loja!'
    );
    assert.deepEqual(capturedTaxaBody.AEndereco, {
        IdEndereco: '00000000-0000-0000-0000-000000000000',
        Cep: '06754160',
        Logradouro: 'Praça Miguel Ortega',
        Numero: '439',
        Bairro: 'Parque Assunção',
        Cidade: 'Taboão da Serra',
        Uf: 'SP'
    });

    assert.equal(quote.ok, true);
    assert.equal(quote.dentroDoRaio, true);
    assert.equal(quote.taxaEntrega, 0);
    assert.equal(quote.distanciaFormatted, '0,222');
    assert.equal(quote.latitude, '-23.604715');
    assert.equal(quote.longitude, '-46.7634516');
});

test('Spec #2: Cleber #14351 endereço salvo sem CEP calcula distância/taxa reais via GetTaxaEntrega sem sobrescrever com endereço antigo diferente da ListaEndereco, e recupera IdEndereco/Cep quando rua+número batem', async () => {
    resetGastrofoodFirewallStateForTests();

    const mockCleberFetch = async (url, opts = {}) => {
        const u = String(url);
        if (u.includes('/UsuarioService/GetHorarioAtendimento')) {
            return new Response(JSON.stringify({ result: true, AMsg: '', ANextOpening: '' }), { status: 200 });
        }
        if (u.includes('ValidaTelefone')) {
            return new Response(JSON.stringify({
                IdUsuario: 'AEDB4F6F-7AD0-4E50-8C50-D84D9A2CDFFA',
                NomeRazao: 'Cleber Sousa Fernandes',
                CpfCnpj: ''
            }), { status: 200 });
        }
        if (u.includes('BnuUsuario(AEDB4F6F-7AD0-4E50-8C50-D84D9A2CDFFA)/ListaEndereco')) {
            // Caso real investigado pelo @forensics: ListaEndereco do Cleber tinha apenas um endereço antigo (Rua César Simões, 295)
            return new Response(JSON.stringify({
                value: [{
                    IdEndereco: '11111111-2222-3333-4444-555555555555',
                    Cep: '06764-480',
                    Logradouro: 'Rua César Simões',
                    Numero: '295',
                    Bairro: 'Jardim Bom Tempo',
                    Cidade: 'Taboão da Serra',
                    Uf: 'SP'
                }]
            }), { status: 200 });
        }
        if (u.includes('/UsuarioService/GetLatLonEndereco')) {
            return new Response(JSON.stringify({ Latitude: -23.604715, Longitude: -46.7634516 }), { status: 200 });
        }
        if (u.includes('/UsuarioService/GetTaxaEntrega')) {
            const body = JSON.parse(opts.body);
            assert.equal(body.AOrigem, 'Praca Miguel Ortega, 439, Parque Assuncao, Taboao Da Serra - SP');
            return new Response(JSON.stringify({
                result: true,
                ATaxa: 0,
                AGuidLoja: `{${BURGUER_PLUS_STORE_ID}}`,
                AMsg: 'Fora da area de atendimento!',
                ADistancia: '0,222',
                ATempo: '0 min',
                ATempoPreparoEEntrega: '16 mins',
                timeInMinutes: 1,
                timePrepareAndDeliverInMinutes: 16
            }), { status: 200 });
        }
        if (u.includes('BnuUsuario(')) {
            return new Response(JSON.stringify({
                value: [{ Km: 0.4, Valor: 0 }, { Km: 3, Valor: 5 }],
                ValorMinimoPedido: 20
            }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
    };

    const cleberOutcome = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-cleber-14351',
        finalPayload: {
            AGuidEstab: BURGUER_PLUS_STORE_ID,
            AIdEstab: BURGUER_PLUS_STORE_ID,
            jsOrder: {
                module: 1,
                fkStore: BURGUER_PLUS_STORE_ID,
                subTotal: 69,
                txDelivery: 5, // IA havia chutado R$ 5,00
                discount: 0,
                total: 74,
                troco: 0,
                received: 74,
                pagto: 'Debito com Maquininha',
                address: {
                    Cep: '', // Salvo sem CEP no Supabase contacts!
                    Logradouro: 'Praca Miguel Ortega',
                    Numero: '439',
                    Bairro: 'Parque Assuncao',
                    Cidade: 'Taboao Da Serra',
                    Uf: 'SP',
                    Distancia: '0',
                    Latitude: '-23.604002',
                    Longitude: '-46.763923'
                },
                items: [{ code: '1807', name: 'Combo Plus Burguer', amount: 1, price: 69 }]
            }
        },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511993788988', name: 'Cleber Sousa Fernandes' },
        fetchImpl: mockCleberFetch
    });

    assert.equal(cleberOutcome.action, 'allow');
    // Root limpo: APENAS { jsOrder } (sem AGuidEstab / AIdEstab)
    assert.deepEqual(Object.keys(cleberOutcome.payload), ['jsOrder']);
    const jsOrder = cleberOutcome.payload.jsOrder;
    assert.equal(jsOrder.origin, 13);
    assert.equal(jsOrder.txDelivery, 0);
    assert.equal(jsOrder.received, 69);
    assert.equal(cleberOutcome.computedTotal, 69);
    assert.equal(jsOrder.address.Logradouro, 'Praca Miguel Ortega');
    assert.equal(jsOrder.address.Numero, '439');
    assert.equal(jsOrder.address.Distancia, '0,222');
    assert.equal(jsOrder.address.Tempo, '1 min');
    assert.equal(jsOrder.address.Latitude, '-23.604715');
    assert.equal(jsOrder.address.Longitude, '-46.7634516');
    assert.equal(jsOrder.estimatedDeliveryInMinutes, '16 mins');
    assert.equal(jsOrder.fkCustomer, 'AEDB4F6F-7AD0-4E50-8C50-D84D9A2CDFFA');
    assert.equal(jsOrder.custumer.IdUsuario, 'AEDB4F6F-7AD0-4E50-8C50-D84D9A2CDFFA');
    assert.equal(jsOrder.custumer.Ddi, '55');
    assert.equal(jsOrder.custumer.Telefone, '11993788988');
    // Chaves proibidas removidas do jsOrder
    assert.equal('customer' in jsOrder, false);
    assert.equal('total' in jsOrder, false);
    assert.equal('troco' in jsOrder, false);

    // Agora testa quando ListaEndereco TEM o mesmo endereço salvo com IdEndereco e CEP -> deve recuperar ambos!
    resetGastrofoodFirewallStateForTests();
    recordVerifiedGastrofoodCustomer({
        tenantId: TENANT_ID,
        conversationId: 'conv-saved-match',
        customer: {
            IdUsuario: '84562312-CB5E-4B00-8C42-C20E7B99765F',
            NomeRazao: 'Ronaldo Clemente',
            Telefone: '11975960999',
            ListaEndereco: [{
                IdEndereco: 'ABCD1234-5555-4444-8888-999900001111',
                Cep: '06754-160',
                Logradouro: 'Praça Miguel Ortega',
                Numero: '380',
                Bairro: 'Parque Assunção',
                Cidade: 'Taboão da Serra',
                Uf: 'SP',
                Latitude: '-23.6036376',
                Longitude: '-46.7640677'
            }]
        }
    });

    const savedMatchRes = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-saved-match',
        finalPayload: {
            jsOrder: {
                module: 1,
                fkStore: BURGUER_PLUS_STORE_ID,
                subTotal: 45,
                txDelivery: 5,
                discount: 0,
                received: 50,
                pagto: 'Pix',
                address: {
                    Cep: '',
                    Logradouro: 'Praca Miguel Ortega',
                    Numero: '380'
                },
                items: [{ code: '1', name: 'Plus Bacon', amount: 1, price: 45 }]
            }
        },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511975960999', name: 'Ronaldo' },
        fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('/UsuarioService/GetHorarioAtendimento')) {
                return new Response(JSON.stringify({ result: true }), { status: 200 });
            }
            if (u.includes('/UsuarioService/GetTaxaEntrega')) {
                return new Response(JSON.stringify({
                    result: true,
                    ATaxa: 0,
                    AGuidLoja: `{${BURGUER_PLUS_STORE_ID}}`,
                    AMsg: '',
                    ADistancia: '0,080',
                    ATempo: '1 min',
                    ATempoPreparoEEntrega: '16 mins'
                }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        }
    });

    assert.equal(savedMatchRes.action, 'allow');
    assert.equal(savedMatchRes.payload.jsOrder.address.IdEndereco, 'ABCD1234-5555-4444-8888-999900001111');
    assert.equal(savedMatchRes.payload.jsOrder.address.Cep, '06754160');
    assert.equal(savedMatchRes.payload.jsOrder.address.Distancia, '0,08');
});

test('Spec #2: enforceGastrofoodPreOrderFirewall bloqueia endereço incompleto, fora do raio (Felipe #14327) e abaixo do pedido mínimo', async () => {
    resetGastrofoodFirewallStateForTests();

    const mockFetch = async (url) => {
        const u = String(url);
        if (u.includes('/UsuarioService/GetHorarioAtendimento')) {
            return new Response(JSON.stringify({ result: true }), { status: 200 });
        }
        if (u.includes('ValidaTelefone')) {
            return new Response(JSON.stringify({
                IdUsuario: '4A5307BC-9233-4CCD-8AF5-CBEC8E72CD02',
                NomeRazao: 'Felipe',
                CpfCnpj: ''
            }), { status: 200 });
        }
        if (u.includes('/ListaEndereco')) {
            return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        if (u.includes('GetLatLon')) {
            return new Response(JSON.stringify({ Latitude: -23.5865, Longitude: -46.7982 }), { status: 200 });
        }
        if (u.includes('BnuUsuario(')) {
            return new Response(JSON.stringify({
                value: [{ Km: 0.4, Valor: 0 }, { Km: 3, Valor: 5 }],
                ValorMinimoPedido: 30
            }), { status: 200 });
        }
        if (u.includes('/UsuarioService/GetTaxaEntrega')) {
            return new Response(JSON.stringify({
                result: false,
                ATaxa: -1,
                AGuidLoja: '',
                AMsg: 'Fora da area de atendimento!',
                ADistancia: ''
            }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
    };

    // 1. Endereço incompleto (sem CEP e sem Bairro/Cidade) -> bloqueia pedindo dados faltantes
    const incompleteRes = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-felipe',
        finalPayload: {
            jsOrder: {
                module: 1,
                fkStore: BURGUER_PLUS_STORE_ID,
                subTotal: 184,
                txDelivery: 5,
                received: 189,
                pagto: 'Cartao Credito',
                address: {
                    Cep: '',
                    Logradouro: 'R. Oscar Pedroso Horta',
                    Numero: '280',
                    Bairro: '',
                    Cidade: ''
                },
                items: [{ code: '10', name: 'Combo Artesanal', amount: 2, price: 92 }]
            }
        },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511968446165', name: 'Felipe' },
        fetchImpl: mockFetch
    });
    assert.equal(incompleteRes.action, 'block');
    assert.equal(incompleteRes.toolResult.bloqueado_endereco_incompleto, true);

    // 2. Endereço fora do raio (Jardim Arpoador 4.8 km -> GetTaxaEntrega retorna result:false, ATaxa:-1)
    const outRes = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-felipe',
        finalPayload: {
            jsOrder: {
                module: 1,
                fkStore: BURGUER_PLUS_STORE_ID,
                subTotal: 184,
                txDelivery: 5,
                received: 189,
                pagto: 'Cartao Credito',
                address: {
                    Cep: '05565050',
                    Logradouro: 'R. Oscar Pedroso Horta',
                    Numero: '280',
                    Bairro: 'Jardim Arpoador',
                    Cidade: 'São Paulo',
                    Uf: 'SP'
                },
                items: [{ code: '10', name: 'Combo Artesanal', amount: 2, price: 92 }]
            }
        },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511968446165', name: 'Felipe' },
        fetchImpl: mockFetch
    });
    assert.equal(outRes.action, 'block');
    assert.equal(outRes.toolResult.bloqueado_fora_do_raio, true);

    // 3. Abaixo do valor mínimo do pedido (subTotal 15 < ValorMinimoPedido 30)
    const minOrderRes = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-min-order',
        finalPayload: {
            jsOrder: {
                module: 1,
                fkStore: BURGUER_PLUS_STORE_ID,
                subTotal: 15,
                txDelivery: 5,
                received: 20,
                pagto: 'Pix',
                address: {
                    Cep: '06754160',
                    Logradouro: 'Praça Miguel Ortega',
                    Numero: '439',
                    Bairro: 'Parque Assunção',
                    Cidade: 'Taboão da Serra',
                    Uf: 'SP'
                },
                items: [{ code: '99', name: 'Refrigerante Lata', amount: 1, price: 15 }]
            }
        },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511975960999', name: 'Ronaldo' },
        fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('/UsuarioService/GetHorarioAtendimento')) {
                return new Response(JSON.stringify({ result: true }), { status: 200 });
            }
            if (u.includes('BnuUsuario(')) {
                return new Response(JSON.stringify({
                    value: [{ Km: 0.4, Valor: 0 }, { Km: 3, Valor: 5 }],
                    ValorMinimoPedido: 30
                }), { status: 200 });
            }
            if (u.includes('/UsuarioService/GetTaxaEntrega')) {
                return new Response(JSON.stringify({
                    result: true,
                    ATaxa: 0,
                    AGuidLoja: `{${BURGUER_PLUS_STORE_ID}}`,
                    ADistancia: '0,222',
                    ATempo: '1 min',
                    ATempoPreparoEEntrega: '16 mins'
                }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        }
    });
    assert.equal(minOrderRes.action, 'block');
    assert.equal(minOrderRes.toolResult.bloqueado_valor_minimo, true);
});

test('Spec #3: validateGastrofoodCartAvailability envia array raiz de UUIDs com chaves "{UUID}" e bloqueia produto/complemento pausado (Status=3 como Combo Plus Burguer)', async () => {
    resetGastrofoodFirewallStateForTests();
    const calls = [];

    const GROUP_COMBOS = 'A1B2C3D4-1111-4222-8333-000000000001';
    const PAUSED_COMBO_BURGUER = '162818EA-878A-4DAD-BC7D-19A6698955EA';
    const ACTIVE_NUGGETS = '6EA5E772-B084-4084-8FC5-3EBA0EF2A806';
    const ACTIVE_COCA = 'D6E86EF0-7A4B-4933-B9C4-772E4698E242';

    const mockAvailabilityFetch = async (url, opts = {}) => {
        const u = String(url);
        if (u.includes('/UsuarioService/GetHorarioAtendimento')) {
            return new Response(JSON.stringify({ result: true }), { status: 200 });
        }
        if (u.includes('/PedidoCardapioService/ValidateGroupsByDisponibility')) {
            const body = JSON.parse(opts.body);
            calls.push({ endpoint: 'groups', body });
            return new Response(JSON.stringify({ value: [`{${GROUP_COMBOS}}`] }), { status: 200 });
        }
        if (u.includes('/PedidoCardapioService/ValidateProductsByDisponibility')) {
            const body = JSON.parse(opts.body);
            calls.push({ endpoint: 'products', body });
            // Simula retorno real do XData: Combo Plus Burguer (Status: 3) omitido, complementos ativos presentes!
            return new Response(JSON.stringify({
                value: [`{${ACTIVE_NUGGETS}}`, `{${ACTIVE_COCA}}`]
            }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
    };

    const jsOrderWithPausedProduct = {
        module: 2,
        fkStore: BURGUER_PLUS_STORE_ID,
        subTotal: 69,
        txDelivery: 0,
        discount: 0,
        received: 69,
        pagto: 'Debito com Maquininha',
        items: [{
            id: PAUSED_COMBO_BURGUER,
            code: '1807',
            name: 'Combo Plus Burguer',
            amount: 1,
            price: 69,
            itemsCuston: [
                { id: ACTIVE_NUGGETS, code: '1825', name: 'Nuggets', amount: 1, price: 2 },
                { id: ACTIVE_COCA, code: '1827', name: 'Coca Cola', amount: 1, price: 0 }
            ]
        }]
    };

    const availCheck = await validateGastrofoodCartAvailability({
        jsOrder: jsOrderWithPausedProduct,
        availabilityTargets: {
            groupUuids: [{ id: GROUP_COMBOS, name: 'Combos' }]
        },
        fetchImpl: mockAvailabilityFetch
    });

    const groupCall = calls.find((c) => c.endpoint === 'groups');
    const prodCall = calls.find((c) => c.endpoint === 'products');
    assert.ok(Array.isArray(groupCall.body), 'XData exige JSON Array na raiz para ValidateGroupsByDisponibility');
    assert.deepEqual(groupCall.body, [`{${GROUP_COMBOS}}`]);
    assert.ok(Array.isArray(prodCall.body), 'XData exige JSON Array na raiz para ValidateProductsByDisponibility');
    assert.deepEqual(prodCall.body, [
        `{${PAUSED_COMBO_BURGUER}}`,
        `{${ACTIVE_NUGGETS}}`,
        `{${ACTIVE_COCA}}`
    ]);

    assert.equal(availCheck.ok, true);
    assert.equal(availCheck.available, false);
    assert.ok(availCheck.unavailableNames.some((n) => n.includes('Combo Plus Burguer')));

    // E dentro do enforceGastrofoodPreOrderFirewall deve bloquear com bloqueado_item_indisponivel: true
    const blockedFirewall = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-avail-block',
        finalPayload: { jsOrder: jsOrderWithPausedProduct },
        availabilityTargets: { groupUuids: [GROUP_COMBOS] },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511993788988', name: 'Cleber' },
        fetchImpl: mockAvailabilityFetch
    });

    assert.equal(blockedFirewall.action, 'block');
    assert.equal(blockedFirewall.reason, 'item_unavailable');
    assert.equal(blockedFirewall.toolResult.bloqueado_item_indisponivel, true);
    assert.ok(blockedFirewall.toolResult.itens_indisponiveis.some((n) => n.includes('Combo Plus Burguer')));

    // Também resolve UUID de complemento via catalog.passosByProduto quando itemsCuston veio apenas com code/name (sem id)
    const ACTIVE_PARENT = '193B800A-E0DF-49FE-B50C-67FF67F73580';
    const PAUSED_ADDON = '6EA5E772-B084-4084-8FC5-3EBA0EF2A806';
    const passosByProduto = new Map([
        [ACTIVE_PARENT, [{
            id: `STEP1_${ACTIVE_PARENT}`,
            ativo: true,
            opcoes: [{
                id: `${PAUSED_ADDON}_STEP1_${ACTIVE_PARENT}`,
                raw_opcao_id: PAUSED_ADDON,
                produto_opcao_id: PAUSED_ADDON,
                codigo: '1825',
                descricao: 'Nuggets',
                ativo: true
            }]
        }]]
    ]);

    const catalogResolvedAvail = await validateGastrofoodCartAvailability({
        jsOrder: {
            items: [{
                code: '1809',
                name: 'Combo Plus Ultra',
                amount: 1,
                price: 75,
                itemsCuston: [{ code: '1825', name: 'Nuggets', amount: 1, price: 2 }]
            }]
        },
        catalog: {
            produtos: [{ id: ACTIVE_PARENT, codigo: '1809', name: 'Combo Plus Ultra', grupo_id: GROUP_COMBOS }],
            grupos: [{ id: GROUP_COMBOS, descricao: 'Combos' }],
            passosByProduto
        },
        fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('ValidateGroupsByDisponibility')) {
                return new Response(JSON.stringify({ value: [`{${GROUP_COMBOS}}`] }), { status: 200 });
            }
            if (u.includes('ValidateProductsByDisponibility')) {
                // Produto pai ativo, mas complemento Nuggets pausado (omitido de value)
                return new Response(JSON.stringify({ value: [`{${ACTIVE_PARENT}}`] }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        }
    });

    assert.equal(catalogResolvedAvail.available, false);
    assert.ok(catalogResolvedAvail.unavailableNames.some((n) => n.includes('Nuggets')));
    assert.ok(recordPendingGastrofoodPixOrder);
    assert.ok(getPendingGastrofoodPixOrder);
});

test('Spec #5: withGastrofoodOrderLock serializa por (fkStore + telefone normalizado), máquina de estados EM_PROCESSAMENTO -> FINALIZADO e proteção Pix Online Status=1', async () => {
    resetGastrofoodFirewallStateForTests();
    const events = [];

    // Duas conversas/chamadas diferentes mas MESMA loja + MESMO telefone (+55 vs sem 55) devem compartilhar o mesmo mutex!
    const p1 = withGastrofoodOrderLock({
        tenantId: TENANT_ID,
        conversationId: 'conv-thread-A',
        storeId: BURGUER_PLUS_STORE_ID,
        phone: '+55 (11) 97958-0806'
    }, async () => {
        events.push('start-1');
        await new Promise((r) => setTimeout(r, 40));
        events.push('end-1');
        return 'ok-1';
    });

    const p2 = withGastrofoodOrderLock({
        tenantId: TENANT_ID,
        conversationId: 'conv-thread-B',
        storeId: `{${BURGUER_PLUS_STORE_ID}}`,
        phone: '11979580806'
    }, async () => {
        events.push('start-2');
        events.push('end-2');
        return 'ok-2';
    });

    await Promise.all([p1, p2]);
    assert.deepEqual(events, ['start-1', 'end-1', 'start-2', 'end-2']);

    // Máquina de Estados do Carrinho: EM_PROCESSAMENTO -> rejeita duplicata concorrente -> FINALIZADO -> deduplica + bloqueia novo FinalizeOrder com Pix Online aguardando pagamento
    const pixPayload = {
        jsOrder: {
            module: 2,
            fkStore: BURGUER_PLUS_STORE_ID,
            subTotal: 28,
            txDelivery: 0,
            discount: 0,
            received: 28,
            pagto: 'Pix Online',
            items: [{ code: '77', name: 'Omelete', amount: 1, price: 28 }]
        }
    };

    const firstAllow = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        finalPayload: pixPayload,
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511979580806', name: 'Rose Cruz' },
        fetchImpl: async () => new Response(JSON.stringify({ result: true }), { status: 200 })
    });
    assert.equal(firstAllow.action, 'allow');

    const processingState = getGastrofoodCartState({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        storeId: BURGUER_PLUS_STORE_ID,
        phone: '5511979580806',
        fingerprint: firstAllow.fingerprint
    });
    assert.equal(processingState?.state, 'EM_PROCESSAMENTO');

    // Chamada duplicada ENQUANTO está EM_PROCESSAMENTO deve ser rejeitada!
    const whileProcessing = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        finalPayload: pixPayload,
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511979580806', name: 'Rose Cruz' },
        fetchImpl: async () => new Response(JSON.stringify({ result: true }), { status: 200 })
    });
    assert.equal(whileProcessing.action, 'block');
    assert.equal(whileProcessing.toolResult.bloqueado_pedido_em_processamento, true);

    // Transição para FINALIZADO com ACdPedido='{14341}' e Status=1 (Pix Online aguardando pagamento)
    recordSubmittedGastrofoodOrder({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        fingerprint: firstAllow.fingerprint,
        response: { result: true, ACdPedido: '{14341}', AIdPedido: '{AAAA1111-2222-3333-4444-555566667777}', ARetorno: 'OK' }
    });

    const finalizedState = getGastrofoodCartState({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        storeId: BURGUER_PLUS_STORE_ID,
        phone: '11979580806',
        fingerprint: firstAllow.fingerprint
    });
    assert.equal(finalizedState?.state, 'FINALIZADO');
    assert.equal(finalizedState?.cdPedido, '14341');

    // Re-envio idêntico retorna deduplicated com ACdPedido
    const duplicateSameCart = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        finalPayload: pixPayload,
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511979580806', name: 'Rose Cruz' },
        fetchImpl: async () => new Response(JSON.stringify({ result: true }), { status: 200 })
    });
    assert.equal(duplicateSameCart.action, 'deduplicated');
    assert.equal(duplicateSameCart.toolResult.dados_resposta.ACdPedido, '{14341}');

    // Mesmo que a IA tente chamar Enviar_pedido_gastrofood alterando item/observação enquanto o Pix Online anterior ainda está aguardando pagamento (Status=1), deve bloquear!
    const alteredCartWhilePixPending = {
        jsOrder: {
            ...pixPayload.jsOrder,
            cpf: '12345678901',
            items: [{ code: '77', name: 'Omelete', amount: 1, price: 28 }, { code: '99', name: 'Coca', amount: 1, price: 7 }],
            subTotal: 35,
            received: 35
        }
    };
    const blockedByPendingPix = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        finalPayload: alteredCartWhilePixPending,
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511979580806', name: 'Rose Cruz' },
        fetchImpl: async () => new Response(JSON.stringify({ result: true }), { status: 200 })
    });
    assert.equal(blockedByPendingPix.action, 'block');
    assert.equal(blockedByPendingPix.toolResult.bloqueado_pix_aguardando_pagamento, true);

    // Após limpar o PIX pendente (ex: pago/cancelado), um pedido genuinamente diferente pode prosseguir; e clearGastrofoodCartProcessing libera EM_PROCESSAMENTO em erro HTTP
    clearPendingGastrofoodPixOrder({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        storeId: BURGUER_PLUS_STORE_ID,
        phone: '5511979580806'
    });
    const newCartAllow = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        finalPayload: alteredCartWhilePixPending,
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511979580806', name: 'Rose Cruz' },
        fetchImpl: async () => new Response(JSON.stringify({ result: true }), { status: 200 })
    });
    assert.equal(newCartAllow.action, 'allow');
    clearGastrofoodCartProcessing({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        fingerprint: newCartAllow.fingerprint
    });
    assert.equal(getGastrofoodCartState({
        tenantId: TENANT_ID,
        conversationId: 'conv-rose-pix',
        fingerprint: newCartAllow.fingerprint
    }), null);
});

test('Spec #5: checkRecentGastrofoodOrderAfterTimeout consulta BnPedido e trata DataHora BRT sem timezone ("-03:00") na janela de 120s', async () => {
    // DataHora real do XData em BRT sem sufixo: 16:08:43.592 BRT === 19:08:43.592Z UTC
    const parsedUtcMs = parseGastrofoodBrtDateMs('2026-12-10T16:08:43.592');
    assert.equal(parsedUtcMs, Date.parse('2026-12-10T19:08:43.592Z'));

    const CLEBER_UUID = 'AEDB4F6F-7AD0-4E50-8C50-D84D9A2CDFFA';
    let queriedUrl = '';

    const mockBnPedidoFetch = async (url) => {
        queriedUrl = String(url);
        return new Response(JSON.stringify({
            value: [{
                PedidoId: '54CEFE0F-FD24-4337-B448-CB2C22B3BECB',
                CdPedido: 14351,
                DataHora: '2026-12-10T16:08:43.592',
                SubTotal: 69,
                Status: 1
            }]
        }), { status: 200 });
    };

    // 45 segundos após 16:08:43.592 BRT (no container UTC: 19:09:28.592Z) -> DEVE recuperar!
    const recovered = await checkRecentGastrofoodOrderAfterTimeout({
        storeId: `{${BURGUER_PLUS_STORE_ID}}`,
        customerId: `{${CLEBER_UUID}}`,
        subTotal: 69,
        nowMs: Date.parse('2026-12-10T19:09:28.592Z'),
        fetchImpl: mockBnPedidoFetch
    });

    assert.match(decodeURIComponent(queriedUrl), /\/v6\/server\/nuvem\/BnPedido\?\$filter=FkUsuarioEstab eq 6D0187D9-E905-4479-AB15-B908F0222607 and FkUsuarioCliente eq AEDB4F6F-7AD0-4E50-8C50-D84D9A2CDFFA/);
    assert.match(decodeURIComponent(queriedUrl), /\$orderby=DataHora desc/);
    assert.match(decodeURIComponent(queriedUrl), /\$top=1/);
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.cdPedido, 14351);
    assert.equal(recovered.pedidoId, '54CEFE0F-FD24-4337-B448-CB2C22B3BECB');
    assert.equal(recovered.syntheticFinalizeResponse.result, true);
    assert.equal(recovered.syntheticFinalizeResponse.CdPedido, 14351);

    // 5 minutos depois (19:14:00Z -> > 120s) -> NÃO deve recuperar pedido antigo!
    const tooOld = await checkRecentGastrofoodOrderAfterTimeout({
        storeId: BURGUER_PLUS_STORE_ID,
        customerId: CLEBER_UUID,
        subTotal: 69,
        nowMs: Date.parse('2026-12-10T19:14:00.000Z'),
        fetchImpl: mockBnPedidoFetch
    });
    assert.equal(tooOld.recovered, false);
});

test('fetchGastrofoodCustomerWithAddresses remove prefixo 55 antes de chamar ValidaTelefone e expande ListaEndereco automaticamente', async () => {
    const calledPayloads = [];
    const mockFetch = async (url, opts) => {
        const u = String(url);
        if (u.includes('ValidaTelefone')) {
            const body = JSON.parse(opts.body);
            calledPayloads.push(body);
            if (body.ATelefone !== '11975960999') {
                return new Response(JSON.stringify({ error: { code: 'EntityNotFound' } }), { status: 404 });
            }
            return new Response(JSON.stringify({
                IdUsuario: '84562312-CB5E-4B00-8C42-C20E7B99765F',
                NomeRazao: 'RONALDO CLEMENTE',
                CpfCnpj: ''
            }), { status: 200 });
        }
        if (u.includes('BnuUsuario(84562312-CB5E-4B00-8C42-C20E7B99765F)/ListaEndereco')) {
            return new Response(JSON.stringify({
                value: [
                    { IdEndereco: 'END-1', Cep: '06754-160', Logradouro: 'Praça Miguel Ortega', Numero: '380', Bairro: 'Parque Assunção', Cidade: 'Taboão da Serra', Uf: 'SP' }
                ]
            }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${u}`);
    };

    const res = await fetchGastrofoodCustomerWithAddresses({
        rawPhone: '5511975960999',
        fetchImpl: mockFetch
    });

    assert.equal(calledPayloads[0].ATelefone, '11975960999');
    assert.equal(res.cadastrado, true);
    assert.equal(res.idUsuario, '84562312-CB5E-4B00-8C42-C20E7B99765F');
    assert.equal(res.dados_cadastro.ListaEndereco.length, 1);
    assert.equal(res.dados_cadastro.ListaEndereco[0].Logradouro, 'Praça Miguel Ortega');
});

test('enforceGastrofoodPreOrderFirewall preserva troco em Dinheiro quando received > novo total, remove address e zera frete em Retirada (module=2)', async () => {
    resetGastrofoodFirewallStateForTests();

    const pickupRes = await enforceGastrofoodPreOrderFirewall({
        tenantId: TENANT_ID,
        conversationId: 'conv-pickup',
        finalPayload: {
            jsOrder: {
                module: 2,
                fkStore: BURGUER_PLUS_STORE_ID,
                subTotal: 35,
                txDelivery: 5,
                discount: 0,
                received: 50,
                pagto: 'Dinheiro',
                address: { Logradouro: 'Should be omitted on module 2' },
                items: [{ code: '1', name: 'Plus Bacon', amount: 1, price: 35 }],
                custumer: { IdUsuario: '84562312-CB5E-4B00-8C42-C20E7B99765F', NomeRazao: 'Ronaldo', Telefone: '5511975960999' }
            }
        },
        companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
        contactInfo: { phone: '5511975960999', name: 'Ronaldo' },
        fetchImpl: async () => new Response('{}', { status: 404 })
    });

    assert.equal(pickupRes.action, 'allow');
    assert.equal(pickupRes.payload.jsOrder.txDelivery, 0);
    assert.equal(pickupRes.computedTotal, 35);
    assert.equal(pickupRes.payload.jsOrder.received, 50); // troco para R$ 50 preservado!
    assert.equal('address' in pickupRes.payload.jsOrder, false);
    assert.equal('customer' in pickupRes.payload.jsOrder, false);
    assert.equal('total' in pickupRes.payload.jsOrder, false);
});
