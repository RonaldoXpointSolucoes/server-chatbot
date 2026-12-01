import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
    isValidBrDdd,
    normalizeBrDigits,
    parseBrPhone,
    getBrPhoneVariants,
    selectBestOnWhatsAppResult
} from '../src/utils/brPhone.js';
import { resolveTargetJid, clearResolvedJidCache } from '../src/supabase.js';
import { matchesInstanceIdentifier } from '../src/api-gateway/public-rest-helpers.js';
import { createPublicRestRouter } from '../src/api-gateway/public-rest.js';

async function startServer(t, app) {
    const server = http.createServer(app);
    server.keepAliveTimeout = 1;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await new Promise((resolve) => setTimeout(resolve, 50));
    });
    return `http://127.0.0.1:${server.address().port}`;
}

test('isValidBrDdd cobre todas as faixas brasileiras válidas (11..99) e rejeita inválidos', () => {
    for (const ddd of [11, 19, 21, 27, 28, 31, 34, 38, 41, 47, 51, 55, 61, 62, 69, 71, 79, 81, 85, 91, 92, 99]) {
        assert.equal(isValidBrDdd(ddd), true, `DDD ${ddd} deveria ser válido`);
    }
    for (const bad of [0, 5, 10, 20, 30, 50, 90, 100]) {
        assert.equal(isValidBrDdd(bad), false, `DDD ${bad} deveria ser inválido`);
    }
});

test('normalizeBrDigits normaliza prefixos 0055, 055, 550, 0+CSP+DDD, 0+DDD, 9 duplicado, device :id e DDD 55 (RS)', () => {
    assert.equal(normalizeBrDigits('(34) 9 9668-8865'), '5534996688865');
    assert.equal(normalizeBrDigits('+55 (11) 97596-0999'), '5511975960999');
    assert.equal(normalizeBrDigits('5511975960999:12@s.whatsapp.net'), '5511975960999');
    assert.equal(normalizeBrDigits('5534996688865@c.us'), '5534996688865');
    assert.equal(normalizeBrDigits('00553496688865'), '553496688865');
    assert.equal(normalizeBrDigits('05534996688865'), '5534996688865');
    assert.equal(normalizeBrDigits('5503496688865'), '553496688865');
    assert.equal(normalizeBrDigits('01534996688865'), '5534996688865');
    assert.equal(normalizeBrDigits('02111975960999'), '5511975960999');
    assert.equal(normalizeBrDigits('03496688865'), '553496688865');
    assert.equal(normalizeBrDigits('349946928878'), '5534946928878');
    assert.equal(normalizeBrDigits('55349946928878'), '5534946928878');
    // DDD 55 (Santa Maria / RS) sem DDI 55 não pode ser confundido com DDI 55 já aplicado
    assert.equal(normalizeBrDigits('55991234567'), '5555991234567');
    assert.equal(normalizeBrDigits('5591234567'), '555591234567');
    assert.equal(normalizeBrDigits('5532221100'), '555532221100');
});

test('parseBrPhone protege fixos e celulares estritamente 9 dígitos (91xxx..95xxx) contra colisão com fixo', () => {
    const fixed = parseBrPhone('551141351987');
    assert.equal(fixed.isLandline, true);
    assert.deepEqual(fixed.candidates, ['551141351987']);

    const strictly9 = parseBrPhone('5511947758860'); // FoodNext (94xxx nunca teve móvel 8 dígitos)
    assert.equal(strictly9.isLandline, false);
    assert.equal(strictly9.hasEquivalent8And9, false);
    assert.deepEqual(strictly9.candidates, ['5511947758860']);

    const spLegacy = parseBrPhone('5511975960999');
    assert.equal(spLegacy.hasEquivalent8And9, true);
    assert.deepEqual(spLegacy.candidates, ['5511975960999', '551175960999']);

    const mgMobile = parseBrPhone('5534992621732');
    assert.equal(mgMobile.hasEquivalent8And9, true);
    assert.deepEqual(mgMobile.candidates, ['553492621732', '5534992621732']);
});

test('resolveTargetJid resolve contas de 8 dígitos mesmo em DDD < 31 (SP/RJ/ES) via onWhatsApp', async () => {
    clearResolvedJidCache();
    const queried = [];
    const sock = {
        async onWhatsApp(...nums) {
            queried.push(nums);
            return [
                { jid: '5511975960999@s.whatsapp.net', exists: false },
                { jid: '551175960999@s.whatsapp.net', exists: true }
            ];
        }
    };

    const resolved = await resolveTargetJid(sock, '5511975960999', 'tenant-sp-1');
    assert.equal(resolved, '551175960999@s.whatsapp.net');
    assert.deepEqual(queried[0], ['5511975960999', '551175960999']);
});

test('resolveTargetJid suporta 8 e 9 dígitos em todos os DDDs brasileiros (34, 41, 55, 62, 71, 81, 92)', async () => {
    clearResolvedJidCache();

    // Caso 1: DDD 34 onde WhatsApp ativo é 9 dígitos apesar da heurística regional de 8
    const sock9 = {
        async onWhatsApp(...nums) {
            assert.deepEqual(nums, ['553492621732', '5534992621732']);
            return [{ jid: '5534992621732@s.whatsapp.net', exists: true }];
        }
    };
    assert.equal(await resolveTargetJid(sock9, '3492621732', 'tenant-mg'), '5534992621732@s.whatsapp.net');

    // Caso 2: DDD 55 (RS) sem DDI 55 e WhatsApp ativo em 8 dígitos
    const sock55 = {
        async onWhatsApp(...nums) {
            assert.deepEqual(nums, ['555591234567', '5555991234567']);
            return [{ jid: '555591234567@s.whatsapp.net', exists: true }];
        }
    };
    assert.equal(await resolveTargetJid(sock55, '55991234567', 'tenant-rs'), '555591234567@s.whatsapp.net');

    // Caso 3: Demais DDDs (62, 71, 81, 92) com onWhatsApp retornando 8 dígitos mesmo recebendo 13 dígitos da API
    for (const ddd of [41, 62, 71, 81, 92]) {
        const input = `55${ddd}988887777`;
        const expected = `55${ddd}88887777@s.whatsapp.net`;
        const sockRegional = {
            async onWhatsApp() {
                return [{ jid: expected, exists: true }];
            }
        };
        assert.equal(await resolveTargetJid(sockRegional, input, `tenant-${ddd}`), expected);
    }
});

test('resolveTargetJid não deixa fallback offline/timeout envenenar resolução futura via onWhatsApp e sobrepõe cache antigo de contacts', async () => {
    clearResolvedJidCache();

    // Primeiro disparo com socket indisponível -> fallback heurístico DDD 34 (8 dígitos: 553499112233) sem gravar cache definitivo
    const offlineJid = await resolveTargetJid(null, '5534999112233', null);
    assert.equal(offlineJid, '553499112233@s.whatsapp.net');

    // Agora com socket conectado e conta real sendo 9 dígitos -> onWhatsApp deve ser consultado e vencer
    const sockOnline = {
        async onWhatsApp() {
            return [{ jid: '5534999112233@s.whatsapp.net', exists: true }];
        }
    };
    const onlineJid = await resolveTargetJid(sockOnline, '5534999112233', null);
    assert.equal(onlineJid, '5534999112233@s.whatsapp.net');

    // Se onWhatsApp informar conta de 8 dígitos para outro DDD (<31 ex: 21), deve sobrescrever qualquer heurística
    const sockRj = {
        async onWhatsApp() {
            return [{ jid: '552187654321@s.whatsapp.net', exists: true }];
        }
    };
    const rjJid = await resolveTargetJid(sockRj, '21987654321', 'tenant-rj-override');
    assert.equal(rjJid, '552187654321@s.whatsapp.net');
});

test('selectBestOnWhatsAppResult prioriza @s.whatsapp.net na ordem dos candidatos ignorando ordem aleatória do USync', () => {
    const out = selectBestOnWhatsAppResult([
        { jid: '12345678901234@lid', exists: true },
        { jid: '5534996688865@s.whatsapp.net', exists: true },
        { jid: '553496688865@s.whatsapp.net', exists: true }
    ], ['553496688865', '5534996688865']);
    assert.equal(out, '553496688865@s.whatsapp.net');
});

test('matchesInstanceIdentifier e API Gateway aceitam telefone com variação 8/9 dígitos e apelido renomeado autenticado por apikey única', async (t) => {
    clearResolvedJidCache();
    const HBI_ID = '711165fe-16c5-477e-b2e0-29048e336c73';
    const inst = {
        id: HBI_ID,
        tenant_id: '00000000-0000-0000-0000-000000000000',
        display_name: 'hbipizza2',
        phone_number: '553496688865',
        status: 'connected',
        api_key: 'sk_hbi_unique_key'
    };

    assert.equal(matchesInstanceIdentifier(inst, '5534996688865'), true);
    assert.equal(matchesInstanceIdentifier(inst, '34996688865'), true);
    assert.equal(matchesInstanceIdentifier(inst, '3496688865'), true);
    assert.ok(getBrPhoneVariants('553496688865').includes('5534996688865'));

    const sentCalls = [];
    const sessionManager = {
        sessions: new Map([
            [HBI_ID, {
                sock: {
                    user: { id: '553496688865:1@s.whatsapp.net' },
                    async onWhatsApp() {
                        return [{ jid: '553492621732@s.whatsapp.net', exists: true }];
                    },
                    async sendMessage(jid, content, opts) {
                        sentCalls.push({ jid, content, opts });
                        return { key: { id: 'HBI_TEST_1' }, message: content, messageTimestamp: 1730000000 };
                    }
                }
            }]
        ])
    };

    const supabase = {
        from() {
            let filters = [];
            const chain = {
                select() { return chain; },
                eq(col, val) { filters.push(['eq', col, val]); return chain; },
                ilike(col, val) { filters.push(['ilike', col, val]); return chain; },
                in() { return chain; },
                or() { return chain; },
                limit() { return chain; },
                async maybeSingle() {
                    const hit = filters.every(([op, col, val]) =>
                        op === 'eq'
                            ? inst[col] === val
                            : String(inst[col] || '').toLowerCase() === String(val || '').toLowerCase()
                    );
                    return { data: hit ? inst : null, error: null };
                }
            };
            return chain;
        }
    };

    const app = express();
    app.use(express.json());
    app.use('/', createPublicRestRouter({
        supabase,
        sessionManager,
        isInstanceAllowed: () => true,
        isSocketOpenFn: () => true,
        persistSystemLog: async () => {}
    }));

    const baseUrl = await startServer(t, app);

    // 1) Slug legado "hbipizza" (após renomeação para "hbipizza2") autenticado pela chave única deve funcionar
    const res = await fetch(`${baseUrl}/message/sendText/hbipizza`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'sk_hbi_unique_key' },
        body: JSON.stringify({ number: '34992621732', text: 'Pedido #123 saiu para entrega' })
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.key.id, 'HBI_TEST_1');
    assert.equal(sentCalls.length, 1);
    assert.equal(sentCalls[0].jid, '553492621732@s.whatsapp.net');
    assert.equal(sentCalls[0].opts.skipResolveJid, true);
    assert.equal(sentCalls[0].opts.maxAttempts, 1);
    assert.equal(sentCalls[0].opts.sendTimeoutMs, 10000);

    // 2) UUID incorreto explícito continua retornando 404 (sem falsos positivos)
    const badUuidRes = await fetch(`${baseUrl}/message/sendText/99999999-9999-4999-8999-999999999999`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'sk_hbi_unique_key' },
        body: JSON.stringify({ number: '34992621732', text: 'teste' })
    });
    assert.equal(badUuidRes.status, 404);
});
