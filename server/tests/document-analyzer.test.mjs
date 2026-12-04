import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import PDFDocument from 'pdfkit';
import {
    analyzeAndPersistDocumentMessage,
    analyzeDocumentWithGemini,
    extractDocumentTextLocally,
    extractTextFromOfficeZipBuffer,
    formatDocumentAnalysisForAi,
    isDocumentPlaceholderText
} from '../src/automation-worker/document-analyzer.js';
import { resolveMessageTextForAi } from '../src/automation-worker/audio-transcriber.js';

function createSimplePdfBuffer(lines = []) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A4', margin: 40 });
        const chunks = [];
        doc.on('data', (c) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        for (const line of lines) {
            doc.fontSize(12).text(line);
        }
        doc.end();
    });
}

function createSingleEntryZipBuffer(entryName, xmlContent) {
    const nameBuf = Buffer.from(entryName, 'utf-8');
    const compressed = zlib.deflateRawSync(Buffer.from(xmlContent, 'utf-8'));
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); // local file header signature
    header.writeUInt16LE(20, 4); // version needed
    header.writeUInt16LE(0, 6); // flags
    header.writeUInt16LE(8, 8); // deflate compression
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt32LE(0, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(Buffer.byteLength(xmlContent), 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);
    return Buffer.concat([header, nameBuf, compressed]);
}

function createMockSupabase({ inboxId = 'inst-ai-on', aiPaused = false, inboxOverride = true } = {}) {
    const updatedRows = [];
    const client = {
        from(table) {
            return {
                _filters: {},
                _updatePayload: null,
                select() { return this; },
                update(payload) {
                    this._updatePayload = payload;
                    return this;
                },
                eq(col, val) {
                    this._filters[col] = val;
                    return this;
                },
                limit() { return this; },
                async maybeSingle() {
                    if (table === 'companies') {
                        return {
                            data: {
                                id: 'tenant-1',
                                global_ai_enabled: true,
                                settings: {
                                    inbox_ai_overrides: { [inboxId]: inboxOverride }
                                }
                            },
                            error: null
                        };
                    }
                    if (table === 'conversations') {
                        return {
                            data: {
                                id: 'conv-1',
                                status: aiPaused ? 'open' : 'bot',
                                ai_paused: aiPaused,
                                snoozed_until: null
                            },
                            error: null
                        };
                    }
                    if (table === 'contacts') {
                        return {
                            data: { id: 'contact-1', bot_status: 'active', bot_paused_until: null },
                            error: null
                        };
                    }
                    if (table === 'messages' && this._updatePayload) {
                        const row = {
                            id: this._filters.id || 'msg-1',
                            conversation_id: 'conv-1',
                            whatsapp_message_id: this._filters.whatsapp_message_id || 'wa-doc-1',
                            media_metadata: this._updatePayload.media_metadata
                        };
                        updatedRows.push(row);
                        return { data: row, error: null };
                    }
                    if (table === 'messages') {
                        return {
                            data: {
                                id: 'msg-1',
                                media_url: 'https://example.test/doc.pdf',
                                media_metadata: { file_name: 'ficha.pdf', mime_type: 'application/pdf' }
                            },
                            error: null
                        };
                    }
                    return { data: null, error: null };
                }
            };
        }
    };
    return { client, updatedRows };
}

test('DocumentAnalyzer extracts PDF text locally via pdf-parse and DOCX/XLSX XML without external deps', async () => {
    const pdfBuf = await createSimplePdfBuffer([
        'Monitor Touch 21.5 Polegadas Modelo TM-215',
        'VESA 100x100mm Dimensoes: 512 x 315 x 44 mm',
        'CNPJ: 50.304.377/0001-02 CEP: 14505-133'
    ]);

    const pdfExtracted = await extractDocumentTextLocally(pdfBuf, {
        fileName: 'fichamonitor.pdf',
        mimeType: 'application/pdf'
    });
    assert.equal(pdfExtracted.kind, 'pdf');
    assert.ok(pdfExtracted.text.includes('TM-215'));
    assert.ok(pdfExtracted.text.includes('VESA 100x100mm'));
    assert.ok(pdfExtracted.text.includes('50.304.377/0001-02'));

    const docxXml = '<w:document><w:body><w:p><w:r><w:t>Razao Social: Empresa Alfa Ltda</w:t></w:r></w:p><w:p><w:r><w:t>CEP: 06754-160</w:t></w:r></w:p></w:body></w:document>';
    const docxBuf = createSingleEntryZipBuffer('word/document.xml', docxXml);
    const docxExtractedText = extractTextFromOfficeZipBuffer(docxBuf, 'docx');
    assert.ok(docxExtractedText.includes('Razao Social: Empresa Alfa Ltda'));
    assert.ok(docxExtractedText.includes('06754-160'));
});

test('analyzeDocumentWithGemini combines PDF text + inline PDF for Gemini and falls back locally if Gemini fails', async () => {
    const pdfBuf = await createSimplePdfBuffer([
        'Cotacao 33913 Fibrasil Logistica',
        'Origem: Taboao da Serra/SP CEP: 06754-160',
        'Destino: Ituverava/SP CEP: 14505-133'
    ]);

    let receivedInlinePdf = false;
    const aiResult = await analyzeDocumentWithGemini({
        geminiKey: 'fake-key',
        documentBuffer: pdfBuf,
        mimeType: 'application/pdf',
        fileName: '33913-ITUVERAVA-SP.pdf',
        caption: '*Milleni Fernandes:* Segue cotação conforme solicitado:',
        generateContentFn: async ({ contents }) => {
            const parts = contents?.[0]?.parts || [];
            receivedInlinePdf = parts.some((p) => p?.inlineData?.mimeType === 'application/pdf');
            return '1. TIPO DE DOCUMENTO: Cotação de Frete Fibrasil\n2. DADOS: Origem 06754-160 -> Destino 14505-133 Ituverava/SP.';
        }
    });

    assert.equal(receivedInlinePdf, true);
    assert.ok(aiResult.analysis.includes('Ituverava/SP'));
    assert.equal(aiResult.modelUsed, 'gemini-3.8-flash');

    const fallbackResult = await analyzeDocumentWithGemini({
        geminiKey: null,
        documentBuffer: pdfBuf,
        mimeType: 'application/pdf',
        fileName: '33913-ITUVERAVA-SP.pdf'
    });
    assert.equal(fallbackResult.modelUsed, 'local-text-extractor');
    assert.ok(fallbackResult.analysis.includes('14505-133'));
});

test('analyzeAndPersistDocumentMessage enforces IA ON + active conversation guard and persists realtime updates', async () => {
    const pdfBuf = await createSimplePdfBuffer(['Dados Cadastrais Cliente CNPJ 50.304.377/0001-02']);

    // 1. Bloqueado quando caixa está IA OFF
    const { client: offClient } = createMockSupabase({ inboxId: 'inst-off', inboxOverride: false });
    let geminiCalledWhenOff = false;
    const offRes = await analyzeAndPersistDocumentMessage({
        supabase: offClient,
        tenantId: 'tenant-1',
        instanceId: 'inst-off',
        conversationId: 'conv-1',
        messageId: 'msg-1',
        documentBuffer: pdfBuf,
        mimeType: 'application/pdf',
        fileName: 'cadastro.pdf',
        generateContentFn: async () => {
            geminiCalledWhenOff = true;
            return 'nao deveria rodar';
        }
    });
    assert.equal(geminiCalledWhenOff, false);
    assert.equal(offRes.analysis, null);
    assert.ok(offRes.skippedReason);

    // 2. Autorizado quando caixa IA ON e conversa ativa -> persiste metadata e publica realtime
    const { client: onClient, updatedRows } = createMockSupabase({ inboxId: 'inst-on', inboxOverride: true, aiPaused: false });
    const publishedEvents = [];
    const mockRealtime = {
        async publishInboxEvent(tenantId, event, payload) {
            publishedEvents.push({ tenantId, event, payload });
        }
    };
    const onRes = await analyzeAndPersistDocumentMessage({
        supabase: onClient,
        realtime: mockRealtime,
        tenantId: 'tenant-1',
        instanceId: 'inst-on',
        conversationId: 'conv-1',
        messageId: 'msg-1',
        documentBuffer: pdfBuf,
        mimeType: 'application/pdf',
        fileName: 'cadastro.pdf',
        generateContentFn: async () => 'CNPJ: 50.304.377/0001-02 confirmado no PDF.'
    });

    assert.equal(onRes.analysis, 'CNPJ: 50.304.377/0001-02 confirmado no PDF.');
    assert.equal(updatedRows.length, 1);
    assert.equal(updatedRows[0].media_metadata.document_analysis, 'CNPJ: 50.304.377/0001-02 confirmado no PDF.');
    assert.equal(publishedEvents.length, 1);
    assert.equal(publishedEvents[0].event, 'message.update');
});

test('resolveMessageTextForAi renders document_analysis cleanly and suppresses filename placeholders', () => {
    assert.equal(isDocumentPlaceholderText('', 'ficha.pdf'), true);
    assert.equal(isDocumentPlaceholderText('ficha.pdf', 'ficha.pdf'), true);
    assert.equal(isDocumentPlaceholderText('Segue cotação:', 'cotacao.pdf'), false);

    const aiFormatted = resolveMessageTextForAi({
        message_type: 'document',
        direction: 'inbound',
        sender_type: 'client',
        text_content: '',
        media_metadata: {
            file_name: '8japcf_fichamonitor.pdf',
            document_analysis: 'Monitor Touch 21.5" VESA 100x100'
        }
    });
    assert.ok(aiFormatted.includes('8japcf_fichamonitor.pdf'));
    assert.ok(aiFormatted.includes('VESA 100x100'));
    assert.equal(formatDocumentAnalysisForAi('', { fileName: 'x.pdf', speakerRole: 'client' }), '[Documento "x.pdf" enviado pelo Cliente]');
});
