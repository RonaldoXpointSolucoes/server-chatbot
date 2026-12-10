import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTransactionCapability } from '../../baileys-core/lib/Utils/auth-utils.js';

const logger = { trace() {}, warn() {}, error() {} };
function makeStore() {
    const values = {};
    const writes = [];
    const state = {
        async get(type, ids) {
            return Object.fromEntries(ids.filter(id => values[type]?.[id] != null).map(id => [id, values[type][id]]));
        },
        async set(data) {
            writes.push(data);
            for (const [type, entries] of Object.entries(data)) {
                values[type] ||= {};
                Object.assign(values[type], entries);
            }
        }
    };
    const store = addTransactionCapability(state, logger, { maxCommitRetries: 1, delayBetweenTriesMs: 0 });
    return { store, values, writes };
}

test('nested transactions on separate sockets commit only their own keys', async () => {
    const a = makeStore();
    const b = makeStore();
    await a.store.transaction(async () => {
        await a.store.set({ session: { a: Uint8Array.of(1) } });
        assert.equal(b.store.isInTransaction(), false);
        await b.store.transaction(async () => {
            await b.store.set({ session: { b: Uint8Array.of(2) } });
            assert.equal(a.store.isInTransaction(), true);
            assert.deepEqual(await b.store.get('session', ['a']), {});
        }, 'recipient');
        assert.equal(b.writes.length, 1);
        assert.equal(a.writes.length, 0);
    }, 'recipient');
    assert.deepEqual(Object.keys(a.values.session), ['a']);
    assert.deepEqual(Object.keys(b.values.session), ['b']);
    assert.equal(a.store.isInTransaction(), false);
    assert.equal(b.store.isInTransaction(), false);
});

test('same-socket nested work reuses its transaction and rolls back on error', async () => {
    const { store, writes } = makeStore();
    await assert.rejects(store.transaction(async () => {
        await store.set({ session: { a: Uint8Array.of(1) } });
        await store.transaction(async () => {
            assert.deepEqual(await store.get('session', ['a']), { a: Uint8Array.of(1) });
        }, 'other-key');
        throw new Error('rollback');
    }, 'recipient'), /rollback/);
    assert.equal(writes.length, 0);
    assert.equal(store.isInTransaction(), false);
    await store.transaction(async () => store.set({ session: { b: Uint8Array.of(2) } }), 'recipient');
    assert.equal(writes.length, 1);
});

test('parallel transactions on separate sockets keep caches isolated', async () => {
    const a = makeStore();
    const b = makeStore();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await Promise.all([a, b].map(async ({ store }, index) => store.transaction(async () => {
        await store.set({ session: { same: Uint8Array.of(index) } });
        if (index === 1) release();
        await gate;
        assert.deepEqual(await store.get('session', ['same']), { same: Uint8Array.of(index) });
    }, 'same-recipient')));
    assert.deepEqual(a.values.session.same, Uint8Array.of(0));
    assert.deepEqual(b.values.session.same, Uint8Array.of(1));
});

test('recreating 200 sockets does not add 200 Node 20 async hooks', async () => {
    const countContexts = () => Object.getOwnPropertySymbols(Promise.resolve()).filter(s => s.description === 'kResourceStore').length;
    const before = countContexts();
    for (let i = 0; i < 200; i++) {
        const { store } = makeStore();
        await store.transaction(async () => store.set({ session: { key: Uint8Array.of(i % 256) } }), 'recipient');
    }
    assert.ok(countContexts() <= before + 1, 'AsyncLocalStorage hooks accumulated after socket recreation');
});

test('decryptGroupMessage resolve SenderKey via participantAlt/lidMapping (PN <-> LID) e nao emite falso erro de rollback em miss de sessao', async () => {
    const { makeLibSignalRepository } = await import('../../baileys-core/lib/Signal/libsignal.js');
    const { DECRYPTION_RETRY_CONFIG } = await import('../../baileys-core/lib/Utils/decode-wa-message.js');
    const { initAuthCreds } = await import('../../baileys-core/lib/Utils/auth-utils.js');

    // 1. DECRYPTION_RETRY_CONFIG deve reconhecer erros de SenderKey de grupo como sessionRecordErrors
    assert.ok(
        DECRYPTION_RETRY_CONFIG.sessionRecordErrors.includes('No session found to decrypt message'),
        'DECRYPTION_RETRY_CONFIG.sessionRecordErrors deve incluir "No session found to decrypt message"'
    );

    const errorLogs = [];
    const debugLogs = [];
    const trackedLogger = {
        trace() {},
        debug(obj, msg) { debugLogs.push({ obj, msg }); },
        info() {},
        warn() {},
        error(obj, msg) { errorLogs.push({ obj, msg }); }
    };

    // Cria repositorio do remetente (Alice) e do receptor (Nosso Bot)
    const makeRepo = () => {
        const values = {};
        const rawKeys = {
            async get(type, ids) {
                return Object.fromEntries(ids.filter(id => values[type]?.[id] != null).map(id => [id, values[type][id]]));
            },
            async set(data) {
                for (const [type, entries] of Object.entries(data)) {
                    values[type] ||= {};
                    for (const [k, v] of Object.entries(entries)) {
                        if (v === null) delete values[type][k];
                        else values[type][k] = v;
                    }
                }
            }
        };
        const keys = addTransactionCapability(rawKeys, trackedLogger, { maxCommitRetries: 1, delayBetweenTriesMs: 0 });
        const creds = initAuthCreds();
        const repo = makeLibSignalRepository({ creds, keys }, trackedLogger);
        return { repo, values, keys };
    };

    const groupJid = '120363025831001595@g.us';
    const alicePn = '5519971070904@s.whatsapp.net';
    const aliceLid = '235119981912156@lid';

    const alice = makeRepo();
    const bot = makeRepo();

    // Alice cria grupo + skdm usando seu PN antes da migracao LID do grupo
    const plaintext = Buffer.from('Mensagem importante no grupo comercial', 'utf-8');
    const { ciphertext, senderKeyDistributionMessage } = await alice.repo.encryptGroupMessage({
        group: groupJid,
        meId: alicePn,
        data: plaintext
    });

    // Bot processou anteriormente a SenderKeyDistributionMessage de Alice sob o PN dela
    await bot.repo.processSenderKeyDistributionMessage({
        authorJid: alicePn,
        item: {
            groupId: groupJid,
            axolotlSenderKeyDistributionMessage: senderKeyDistributionMessage
        }
    });

    // Agora o WhatsApp entrega a mensagem skmsg enderecada por LID com participantAlt = PN
    const decrypted = await bot.repo.decryptGroupMessage({
        group: groupJid,
        authorJid: aliceLid,
        authorAltJid: alicePn,
        msg: ciphertext
    });

    assert.equal(Buffer.from(decrypted).toString('utf-8'), 'Mensagem importante no grupo comercial');
    assert.equal(errorLogs.length, 0, 'Nao deve emitir nenhum logger.error quando fallback PN<->LID recupera SenderKey');

    // Mensagem seguinte de Alice enviada apenas com LID (sem participantAlt) tambem deve descriptografar pois a SenderKey foi migrada/persistida para o LID
    const { ciphertext: ciphertext2 } = await alice.repo.encryptGroupMessage({
        group: groupJid,
        meId: alicePn,
        data: Buffer.from('Segunda mensagem em LID puro', 'utf-8')
    });
    const decrypted2 = await bot.repo.decryptGroupMessage({
        group: groupJid,
        authorJid: aliceLid,
        msg: ciphertext2
    });
    assert.equal(Buffer.from(decrypted2).toString('utf-8'), 'Segunda mensagem em LID puro');

    // 2. Quando um participante inédito realmente ainda não enviou skdm (miss legítimo de SenderKey antes do retry receipt):
    // deve rejeitar para acionar sendRetryRequest, MAS NÃO deve logar logger.error('transaction failed, rolling back')
    errorLogs.length = 0;
    await assert.rejects(
        bot.repo.decryptGroupMessage({
            group: groupJid,
            authorJid: '999888777666555@lid',
            authorAltJid: '5511988887777@s.whatsapp.net',
            msg: ciphertext
        }),
        /No session found to decrypt message/
    );
    assert.equal(
        errorLogs.filter(e => String(e.msg || '').includes('transaction failed, rolling back')).length,
        0,
        'Miss somente-leitura de SenderKey nao deve gerar falso [ERROR] transaction failed, rolling back'
    );
});
