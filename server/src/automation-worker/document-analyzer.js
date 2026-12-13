import zlib from 'node:zlib';
import { PDFParse } from 'pdf-parse';
import { GoogleGenerativeAI } from '@google/generative-ai';
import {
    checkConversationAiActiveForAutoVision
} from './image-analyzer.js';
import { resolveServerOrTenantGeminiKey } from '../utils/geminiVault.js';
import { resolveSpeakerRoleFromMessageRow } from './audio-transcriber.js';

export const DEFAULT_PRIMARY_DOCUMENT_MODEL = 'gemini-3.8-flash';
export const DEFAULT_FALLBACK_DOCUMENT_MODEL = 'gemini-2.5-flash';
const MAX_DOCUMENT_DOWNLOAD_BYTES = 18 * 1024 * 1024;
const MAX_GEMINI_PDF_INLINE_BYTES = 8 * 1024 * 1024;
const MAX_EXTRACTED_TEXT_CHARS = 18000;
const DOCUMENT_FETCH_TIMEOUT_MS = 20000;
const GEMINI_DOCUMENT_TIMEOUT_MS = 32000;
const MODEL_NOT_FOUND_COOLDOWN_MS = 12 * 60 * 60 * 1000;
const MODEL_DEGRADED_COOLDOWN_MS = 45 * 1000;
const documentModelNotFoundUntil = new Map();
const documentModelDegradedUntil = new Map();

export function resetDocumentAnalyzerModelState() {
    documentModelNotFoundUntil.clear();
    documentModelDegradedUntil.clear();
}

function resolveOrderedDocumentModels(candidates = []) {
    const now = Date.now();
    const available = candidates.filter((m) => (documentModelNotFoundUntil.get(m) || 0) <= now);
    const pool = available.length > 0 ? available : [...candidates];
    const healthy = [];
    const degraded = [];
    for (const modelName of pool) {
        if ((documentModelDegradedUntil.get(modelName) || 0) > now) {
            degraded.push(modelName);
        } else {
            healthy.push(modelName);
        }
    }
    return [...healthy, ...degraded];
}

/**
 * Normaliza o input para `model.generateContent(...)` do SDK `@google/generative-ai`.
 * Quando o chamador monta `[{ role: 'user', parts: [...] }]` (Content[]), o SDK legado interpreta
 * qualquer `Array` cru como `Part[]`, gerando `contents[0].parts[0] = { role, parts }` e HTTP 400.
 * Encapsular sempre em `{ contents: [...] }` garante contrato estrito com o endpoint v1beta.
 */
export function normalizeGeminiGenerateContentRequest(input) {
    if (!input) return input;
    if (!Array.isArray(input) && typeof input === 'object' && Array.isArray(input.contents)) {
        return input;
    }
    if (Array.isArray(input)) {
        const isContentArray = input.some(
            (item) => item && typeof item === 'object' && ('role' in item || Array.isArray(item.parts))
        );
        if (isContentArray) {
            return { contents: input };
        }
        return {
            contents: [{ role: 'user', parts: input }]
        };
    }
    if (typeof input === 'string') {
        return {
            contents: [{ role: 'user', parts: [{ text: input }] }]
        };
    }
    return input;
}

const TEXT_EXTENSIONS = new Set(['txt', 'csv', 'tsv', 'json', 'xml', 'md', 'markdown', 'log', 'vcf', 'yaml', 'yml', 'html', 'htm']);
const OFFICE_XML_EXTENSIONS = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods']);

const DOCUMENT_EXTRACTION_PROMPT = [
    'Você é o motor de leitura técnica e comercial de documentos do CRM WhatsApp.',
    'Extraia o conteúdo REAL deste documento de forma objetiva, completa e estruturada em Português (PT-BR), para que o atendente virtual dê continuidade exata à venda ou atendimento sem nunca inventar ou chutar valores.',
    'Regras estritas:',
    '1. TIPO DE DOCUMENTO: identifique exatamente (ex: Ficha Técnica / Datasheet de Monitor ou Hardware, Cotação de Frete/Transportadora, Cartão CNPJ / Ficha Cadastral, Orçamento, Nota Fiscal / Pedido, Contrato, Planilha ou Outro).',
    '2. DADOS CADASTRAIS / COMERCIAIS (se houver): liste Razão Social, Nome Fantasia, CNPJ/CPF, E-mail, Telefone/WhatsApp, Endereço completo, CEP, Cidade/UF, transportadora, prazos e valores monetários exatos visíveis.',
    '3. DADOS TÉCNICOS (se houver ficha de monitor/equipamento/gabinete): cite Marca, Modelo exato, Tamanho em polegadas, Furação VESA (ex: 75x75, 100x100), dimensões LxAxP em mm/cm, peso, entradas/interfaces, especificações elétricas ou requisitos de corte CNC.',
    '4. SÍNTESE PRÁTICA PARA O ATENDIMENTO: em 2 a 4 linhas diretas, resuma o que o cliente está enviando e o que deve ser usado na conversa.',
    'Nunca invente dados não presentes no documento. Se algum trecho estiver ilegível, informe apenas "ilegível". Responda em texto puro.'
].join('\n');

export function isDocumentPlaceholderText(text = '', fileName = '') {
    const clean = String(text || '').trim();
    if (!clean) return true;
    if (/^(?:📄|📎|🗂️)?\s*(?:documento|arquivo|pdf)$/i.test(clean)) return true;
    const cleanFile = String(fileName || '').trim();
    if (cleanFile && clean.toLowerCase() === cleanFile.toLowerCase()) return true;
    return false;
}

export function formatDocumentAnalysisForAi(analysis, { fileName = '', caption = '', speakerRole = 'client' } = {}) {
    const cleanAnalysis = String(analysis || '').trim();
    const cleanCaption = String(caption || '').trim();
    const cleanFile = String(fileName || '').trim();
    const speakerLabel = speakerRole === 'human'
        ? 'pelo Atendente Humano'
        : speakerRole === 'bot'
        ? 'por Luna IA'
        : 'pelo Cliente';
    const fileLabel = cleanFile ? ` "${cleanFile}"` : '';

    if (!cleanAnalysis) {
        const base = `[Documento${fileLabel} enviado ${speakerLabel}]`;
        return cleanCaption ? `[Legenda do documento]: "${cleanCaption}"\n${base}` : base;
    }

    const header = `[Documento${fileLabel} enviado ${speakerLabel} — Análise de Conteúdo]: ${cleanAnalysis}`;
    return cleanCaption ? `[Legenda do documento]: "${cleanCaption}"\n${header}` : header;
}

export function buildDocumentUnderstandingPrompt() {
    return `\n### LEITURA DE DOCUMENTOS E PDFs ANEXADOS NO CHAT ###\n` +
        `- Quando o cliente enviar um PDF, planilha, TXT, XML ou documento do Word, o sistema entrega o conteúdo lido em \`[Documento "..." enviado pelo Cliente — Análise de Conteúdo]: ...\`.\n` +
        `- USE imediatamente os dados extraídos do documento na conversa, sem jamais responder saudações genéricas ("Seja bem-vindo") ou ignorar o arquivo:\n` +
        `  1. Se o PDF for ficha técnica de monitor ou equipamento (polegadas, modelo, VESA, dimensões), use essas medidas para orientar o corte CNC sob medida gratuito ou indicar o modelo de totem compatível.\n` +
        `  2. Se o documento trouxer dados cadastrais (CNPJ/CPF, Razão Social, e-mail, endereço completo, CEP), capture e utilize esses dados para pré-cadastrar o cliente (\`Pre_cadastrar_cliente_totem\`), calcular o frete real pelo CEP (\`Calcular_frete_totem\`) e montar o carrinho pronto (\`Criar_carrinho_pronto_totem\`) sem pedir para o cliente redigitar dados que já estão no PDF!\n` +
        `  3. Se o PDF for cotação antiga/transportadora ou outro documento comercial, analise exatamente os dados contidos ali e siga a negociação de forma objetiva — lembrando sempre que qualquer preço Totem Pro citado por você deve vir ao vivo das ferramentas oficiais.\n`;
}

function getFileExtension(fileName = '', mimeType = '') {
    const extMatch = String(fileName || '').toLowerCase().match(/\.([a-z0-9]{1,10})(?:$|\?)/i);
    if (extMatch) return extMatch[1].toLowerCase();
    const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
    if (mime === 'application/pdf') return 'pdf';
    if (mime === 'text/csv') return 'csv';
    if (mime === 'application/json') return 'json';
    if (mime === 'application/xml' || mime === 'text/xml') return 'xml';
    if (mime === 'text/plain') return 'txt';
    if (mime.includes('wordprocessingml')) return 'docx';
    if (mime.includes('spreadsheetml')) return 'xlsx';
    if (mime.includes('presentationml')) return 'pptx';
    return '';
}

function normalizeTextPayload(raw = '') {
    return String(raw || '')
        .replace(/^\uFEFF/, '')
        .replace(/\0/g, '')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{4,}/g, '\n\n')
        .trim();
}

/**
 * Leitor ZIP minimalista sem dependências externas para extrair XMLs internos de .docx/.xlsx/.pptx/.odt.
 */
export function extractTextFromOfficeZipBuffer(buffer, ext = '') {
    if (!Buffer.isBuffer(buffer) || buffer.length < 30) return '';
    try {
        const xmlTexts = [];
        let offset = 0;
        let entriesScanned = 0;
        while (offset + 30 <= buffer.length && entriesScanned < 200) {
            const sig = buffer.readUInt32LE(offset);
            if (sig !== 0x04034b50) break;
            entriesScanned++;
            const compression = buffer.readUInt16LE(offset + 8);
            const compressedSize = buffer.readUInt32LE(offset + 18);
            const nameLen = buffer.readUInt16LE(offset + 26);
            const extraLen = buffer.readUInt16LE(offset + 28);
            const nameStart = offset + 30;
            const dataStart = nameStart + nameLen + extraLen;
            if (dataStart > buffer.length) break;
            const entryName = buffer.toString('utf-8', nameStart, nameStart + nameLen);

            let dataEnd = dataStart + compressedSize;
            if (compressedSize === 0 && (buffer.readUInt16LE(offset + 6) & 0x08) !== 0) {
                const nextSigIdx = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), dataStart);
                const cdSigIdx = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), dataStart);
                const candidates = [nextSigIdx, cdSigIdx].filter((v) => v > dataStart);
                if (candidates.length === 0) break;
                dataEnd = Math.min(...candidates);
            }
            if (dataEnd > buffer.length) break;

            const isTargetXml =
                entryName === 'word/document.xml' ||
                entryName === 'word/header1.xml' ||
                entryName === 'word/footer1.xml' ||
                entryName === 'xl/sharedStrings.xml' ||
                /^xl\/worksheets\/sheet\d+\.xml$/i.test(entryName) ||
                /^ppt\/slides\/slide\d+\.xml$/i.test(entryName) ||
                entryName === 'content.xml';

            if (isTargetXml && dataEnd > dataStart) {
                const compressedSlice = buffer.subarray(dataStart, dataEnd);
                let rawXml = '';
                try {
                    const inflated = compression === 0
                        ? compressedSlice
                        : compression === 8
                        ? zlib.inflateRawSync(compressedSlice)
                        : null;
                    if (inflated) {
                        rawXml = inflated.toString('utf-8');
                    }
                } catch (_) {}

                if (rawXml) {
                    const readable = rawXml
                        .replace(/<\/(?:w:p|w:tr|text:p|row|p:sp)>/gi, '\n')
                        .replace(/<(?:w:tab|tab)[^>]*\/>/gi, '\t')
                        .replace(/<[^>]+>/g, ' ')
                        .replace(/&amp;/g, '&')
                        .replace(/&lt;/g, '<')
                        .replace(/&gt;/g, '>')
                        .replace(/&quot;/g, '"')
                        .replace(/&apos;/g, "'")
                        .replace(/[ \t]{2,}/g, ' ');
                    const clean = normalizeTextPayload(readable);
                    if (clean) {
                        xmlTexts.push(ext === 'xlsx' ? `[${entryName}]\n${clean}` : clean);
                    }
                }
            }
            offset = dataEnd;
        }
        return normalizeTextPayload(xmlTexts.join('\n\n'));
    } catch (_) {
        return '';
    }
}

export async function loadDocumentBuffer({ documentBuffer = null, mediaUrl = '', fetchFn = fetch }) {
    if (Buffer.isBuffer(documentBuffer) && documentBuffer.length > 0) {
        if (documentBuffer.length > MAX_DOCUMENT_DOWNLOAD_BYTES) {
            throw new Error(`DOCUMENT_TOO_LARGE:${documentBuffer.length}`);
        }
        return documentBuffer;
    }

    if (!mediaUrl) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOCUMENT_FETCH_TIMEOUT_MS);
    try {
        const response = await fetchFn(mediaUrl, { signal: controller.signal });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} ao baixar documento para leitura`);
        }
        const arrayBuf = await response.arrayBuffer();
        if (arrayBuf.byteLength > MAX_DOCUMENT_DOWNLOAD_BYTES) {
            throw new Error(`DOCUMENT_TOO_LARGE:${arrayBuf.byteLength}`);
        }
        return Buffer.from(arrayBuf);
    } finally {
        clearTimeout(timer);
    }
}

export async function extractDocumentTextLocally(buffer, { fileName = '', mimeType = '' } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        return { text: '', pageCount: null, kind: 'unknown' };
    }
    const ext = getFileExtension(fileName, mimeType);
    const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();

    if (ext === 'pdf' || mime === 'application/pdf') {
        const parser = new PDFParse({ data: buffer });
        try {
            const data = await parser.getText();
            return {
                text: normalizeTextPayload(data?.text || '').slice(0, MAX_EXTRACTED_TEXT_CHARS),
                pageCount: Number.isFinite(Number(data?.total)) ? Number(data.total) : null,
                kind: 'pdf'
            };
        } catch (_) {
            return { text: '', pageCount: null, kind: 'pdf' };
        } finally {
            await parser.destroy().catch(() => {});
        }
    }

    if (OFFICE_XML_EXTENSIONS.has(ext) || mime.includes('officedocument') || mime.includes('oasis.opendocument')) {
        return {
            text: extractTextFromOfficeZipBuffer(buffer, ext).slice(0, MAX_EXTRACTED_TEXT_CHARS),
            pageCount: null,
            kind: ext || 'office'
        };
    }

    if (TEXT_EXTENSIONS.has(ext) || mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') {
        const rawText = normalizeTextPayload(buffer.toString('utf-8')).slice(0, MAX_EXTRACTED_TEXT_CHARS);
        return { text: rawText, pageCount: null, kind: ext || 'text' };
    }

    // Fallback heurístico: se pareça texto ASCII/UTF-8 legível, aproveita
    const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
    const hasNullBytes = sample.includes(0);
    if (!hasNullBytes) {
        const heuristicText = normalizeTextPayload(buffer.toString('utf-8')).slice(0, MAX_EXTRACTED_TEXT_CHARS);
        if (heuristicText.length >= 20) {
            return { text: heuristicText, pageCount: null, kind: 'text' };
        }
    }

    return { text: '', pageCount: null, kind: ext || 'binary' };
}

async function generateDocumentAnalysisWithFallback({
    geminiKey,
    modelCandidates,
    contents,
    mimeType,
    fileName,
    generateContentFn,
    genAiFactory = null
}) {
    const isMockFn = typeof generateContentFn === 'function';
    const genAI = isMockFn
        ? null
        : (typeof genAiFactory === 'function' ? genAiFactory(geminiKey) : new GoogleGenerativeAI(geminiKey));
    const rawCandidates = isMockFn
        ? modelCandidates
        : Array.from(new Set([...modelCandidates, 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.0-flash']));
    const effectiveCandidates = isMockFn ? rawCandidates : resolveOrderedDocumentModels(rawCandidates);
    const sdkRequest = normalizeGeminiGenerateContentRequest(contents);
    let lastErr = null;

    for (const modelName of effectiveCandidates) {
        const abortController = new AbortController();
        let timeoutHandle;
        try {
            const rawResult = await Promise.race([
                isMockFn
                    ? generateContentFn({ contents, mimeType, fileName, model: modelName, modelName })
                    : genAI.getGenerativeModel({ model: modelName }).generateContent(sdkRequest, { signal: abortController.signal }),
                new Promise((_, reject) => {
                    timeoutHandle = setTimeout(() => {
                        try { abortController.abort(); } catch (_) {}
                        reject(new Error('GEMINI_DOCUMENT_TIMEOUT'));
                    }, GEMINI_DOCUMENT_TIMEOUT_MS);
                })
            ]);
            const rawText = String(
                typeof rawResult === 'string'
                    ? rawResult
                    : (rawResult?.response?.text?.() || rawResult?.text || '')
            ).trim();
            if (rawText) {
                documentModelDegradedUntil.delete(modelName);
                return { text: rawText, modelUsed: modelName };
            }
        } catch (err) {
            lastErr = err;
            const msg = String(err?.message || err || '');
            const isAuth = /401|403|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg);
            if (isAuth) throw err;
            if (/Invalid JSON payload received|Unknown name/i.test(msg)) {
                throw err;
            }
            if (!isMockFn && /404|NOT_FOUND|is not found/i.test(msg)) {
                documentModelNotFoundUntil.set(modelName, Date.now() + MODEL_NOT_FOUND_COOLDOWN_MS);
                continue;
            }
            if (!isMockFn && /503|429|500|502|504|UNAVAILABLE|high demand|RESOURCE_EXHAUSTED|GEMINI_DOCUMENT_TIMEOUT|fetch failed|ETIMEDOUT|ECONNRESET/i.test(msg)) {
                documentModelDegradedUntil.set(modelName, Date.now() + MODEL_DEGRADED_COOLDOWN_MS);
            }
        } finally {
            clearTimeout(timeoutHandle);
        }
    }

    if (lastErr) throw lastErr;
    return { text: '', modelUsed: null };
}

/**
 * Lê e interpreta documentos enviados no chat (PDF nativo ou escaneado, TXT/CSV/JSON/XML, DOCX/XLSX),
 * combinando extração local (`pdf-parse`) + entendimento multimodal Gemini para tabelas/fichas técnicas/cadastros.
 */
export async function analyzeDocumentWithGemini({
    geminiKey = null,
    documentBuffer = null,
    mediaUrl = '',
    mimeType = '',
    fileName = '',
    caption = '',
    fetchFn = fetch,
    generateContentFn = null,
    genAiFactory = null,
    logger = console
}) {
    if (!documentBuffer && !mediaUrl) return null;

    try {
        const buffer = await loadDocumentBuffer({ documentBuffer, mediaUrl, fetchFn });
        if (!buffer || buffer.length === 0) return null;

        const cleanMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
        const ext = getFileExtension(fileName, cleanMime);
        const effectiveMime = cleanMime || (ext === 'pdf' ? 'application/pdf' : 'application/octet-stream');

        const localExtraction = await extractDocumentTextLocally(buffer, { fileName, mimeType: effectiveMime });
        const extractedText = localExtraction.text || '';

        const isPdf = effectiveMime === 'application/pdf' || ext === 'pdf';
        const isImageLikeDoc = effectiveMime.startsWith('image/');
        const canSendPdfInline = isPdf && buffer.length <= MAX_GEMINI_PDF_INLINE_BYTES;
        const canSendInlineBinary = canSendPdfInline || (isImageLikeDoc && buffer.length <= MAX_GEMINI_PDF_INLINE_BYTES);

        const cleanCaption = String(caption || '').trim();
        const headerContext = [
            DOCUMENT_EXTRACTION_PROMPT,
            fileName ? `Nome do arquivo: "${fileName}"` : '',
            localExtraction.pageCount ? `Total de páginas: ${localExtraction.pageCount}` : '',
            cleanCaption && !isDocumentPlaceholderText(cleanCaption, fileName)
                ? `Legenda enviada junto ao documento: "${cleanCaption}"`
                : '',
            extractedText
                ? `\nConteúdo textual extraído do arquivo:\n"""\n${extractedText.slice(0, 12000)}\n"""`
                : '\nObservação: Pouco ou nenhum texto selecionável foi extraído diretamente; leia visualmente o arquivo anexo.'
        ].filter(Boolean).join('\n');

        const canUseGemini = Boolean(geminiKey || generateContentFn || genAiFactory) && (Boolean(extractedText) || canSendInlineBinary);
        if (canUseGemini) {
            const parts = [{ text: headerContext }];
            if (canSendInlineBinary) {
                parts.push({
                    inlineData: {
                        mimeType: isPdf ? 'application/pdf' : effectiveMime,
                        data: buffer.toString('base64')
                    }
                });
            }

            try {
                const { text, modelUsed } = await generateDocumentAnalysisWithFallback({
                    geminiKey,
                    modelCandidates: [DEFAULT_PRIMARY_DOCUMENT_MODEL, DEFAULT_FALLBACK_DOCUMENT_MODEL],
                    contents: [{ role: 'user', parts }],
                    mimeType: effectiveMime,
                    fileName,
                    generateContentFn,
                    genAiFactory
                });
                if (text) {
                    return {
                        analysis: text,
                        extractedText: extractedText.slice(0, 4000),
                        modelUsed,
                        mimeType: effectiveMime
                    };
                }
            } catch (geminiErr) {
                logger?.warn?.(`[DocumentAnalyzer] Aviso ao interpretar documento via Gemini ("${fileName || effectiveMime}"):`, geminiErr?.message || geminiErr);
            }
        }

        if (extractedText) {
            const compactFallback = extractedText.slice(0, 2200);
            return {
                analysis: `Conteúdo extraído de ${fileName || 'documento'}:\n${compactFallback}`,
                extractedText: extractedText.slice(0, 4000),
                modelUsed: 'local-text-extractor',
                mimeType: effectiveMime
            };
        }

        return null;
    } catch (err) {
        logger?.warn?.(`[DocumentAnalyzer] Falha ao processar documento (${fileName || 'sem_nome'}):`, err?.message || err);
        return null;
    }
}

async function fetchExistingDocumentMetadata({ supabase, messageId, whatsappMessageId, instanceId }) {
    if (!supabase) return null;
    try {
        if (messageId) {
            const { data } = await supabase
                .from('messages')
                .select('id, media_url, media_metadata, text_content')
                .eq('id', messageId)
                .maybeSingle();
            if (data) return data;
        }
        if (whatsappMessageId) {
            let query = supabase
                .from('messages')
                .select('id, media_url, media_metadata, text_content')
                .eq('whatsapp_message_id', whatsappMessageId);
            if (instanceId) query = query.eq('instance_id', instanceId);
            const { data } = await query.limit(1).maybeSingle();
            if (data) return data;
        }
    } catch (_) {}
    return null;
}

async function persistDocumentAnalysisMetadata({
    supabase,
    realtime = null,
    tenantId,
    instanceId = null,
    conversationId = null,
    messageId = null,
    whatsappMessageId = null,
    mergedMetadata
}) {
    if (!supabase || !mergedMetadata) return null;
    try {
        let updatedRow = null;
        if (messageId) {
            const { data } = await supabase
                .from('messages')
                .update({ media_metadata: mergedMetadata })
                .eq('id', messageId)
                .select('*')
                .maybeSingle();
            updatedRow = data || null;
        } else if (whatsappMessageId) {
            let query = supabase
                .from('messages')
                .update({ media_metadata: mergedMetadata })
                .eq('whatsapp_message_id', whatsappMessageId);
            if (instanceId) query = query.eq('instance_id', instanceId);
            const { data } = await query.select('*').maybeSingle();
            updatedRow = data || null;
        }

        if (realtime?.publishInboxEvent && tenantId) {
            await realtime.publishInboxEvent(tenantId, 'message.update', {
                ...(updatedRow || {}),
                id: updatedRow?.id || messageId || undefined,
                whatsapp_message_id: updatedRow?.whatsapp_message_id || whatsappMessageId || undefined,
                conversation_id: updatedRow?.conversation_id || conversationId || undefined,
                media_metadata: updatedRow?.media_metadata || mergedMetadata
            }).catch(() => {});
        }
        return updatedRow;
    } catch (_) {
        return null;
    }
}

/**
 * Analisa automaticamente um documento (PDF/TXT/CSV/JSON/XML/DOCX/XLSX) enviado no chat,
 * respeitando estritamente o switch `IA ON` da caixa + status ativo da conversa (salvo `manualOverride: true`).
 */
export async function analyzeAndPersistDocumentMessage({
    supabase = null,
    realtime = null,
    tenantId,
    instanceId = null,
    conversationId = null,
    contactId = null,
    phone = null,
    jid = null,
    messageId = null,
    whatsappMessageId = null,
    mediaUrl = '',
    documentBuffer = null,
    mimeType = '',
    fileName = '',
    messageType = 'document',
    textMessage = '',
    mediaMetadata = null,
    caption = '',
    speakerRole = 'client',
    manualOverride = false,
    companyData = null,
    instanceConfig = null,
    conversationData = null,
    contactData = null,
    isMemHumanPaused = false,
    isDbHumanGuarded = false,
    hasHumanOutboundInBatch = false,
    fetchFn = fetch,
    generateContentFn = null,
    resolveKeyFn = resolveServerOrTenantGeminiKey,
    logger = console
}) {
    if (messageType !== 'document' && !documentBuffer) {
        return {
            analysis: null,
            aiText: String(textMessage || ''),
            reusedExisting: false
        };
    }

    const effectiveFileName = String(fileName || mediaMetadata?.file_name || '').trim();
    const rawCaption = caption || textMessage || '';
    const effectiveCaption = isDocumentPlaceholderText(rawCaption, effectiveFileName) ? '' : String(rawCaption).trim();

    const cachedAnalysis = String(mediaMetadata?.document_analysis || '').trim();
    if (cachedAnalysis) {
        return {
            analysis: cachedAnalysis,
            extractedText: mediaMetadata?.document_extracted_text || '',
            modelUsed: mediaMetadata?.document_analysis_model || null,
            aiText: formatDocumentAnalysisForAi(cachedAnalysis, {
                fileName: effectiveFileName,
                caption: effectiveCaption,
                speakerRole
            }),
            reusedExisting: true
        };
    }

    if (!manualOverride) {
        const visionAccess = await checkConversationAiActiveForAutoVision({
            supabase,
            tenantId,
            instanceId,
            conversationId,
            contactId,
            phone,
            jid,
            companyData,
            instanceConfig,
            conversationData,
            contactData,
            isMemHumanPaused,
            isDbHumanGuarded,
            hasHumanOutboundInBatch,
            requireConversationRecord: true,
            logger
        });
        if (!visionAccess.active) {
            const skippedReason = visionAccess.reason || 'conversation_ai_paused';
            logger?.info?.(`[DocumentAnalyzer] Leitura automática de documento ignorada (${skippedReason}) — caixa ${instanceId || 'desconhecida'} / conversa ${conversationId || 'desconhecida'}.`);
            return {
                analysis: null,
                aiText: formatDocumentAnalysisForAi('', {
                    fileName: effectiveFileName,
                    caption: effectiveCaption,
                    speakerRole
                }),
                reusedExisting: false,
                skippedReason
            };
        }
    }

    let resolvedMediaUrl = mediaUrl;
    let resolvedMime = mimeType || mediaMetadata?.mime_type || '';
    let resolvedFileName = effectiveFileName;
    let existingMetaObj = (mediaMetadata && typeof mediaMetadata === 'object') ? { ...mediaMetadata } : {};

    if (supabase && (messageId || whatsappMessageId)) {
        const existingRow = await fetchExistingDocumentMetadata({ supabase, messageId, whatsappMessageId, instanceId });
        if (existingRow?.media_metadata && typeof existingRow.media_metadata === 'object') {
            existingMetaObj = { ...existingRow.media_metadata, ...existingMetaObj };
            const existingAnalysis = String(existingRow.media_metadata.document_analysis || '').trim();
            if (existingAnalysis) {
                return {
                    analysis: existingAnalysis,
                    extractedText: existingRow.media_metadata.document_extracted_text || '',
                    modelUsed: existingRow.media_metadata.document_analysis_model || null,
                    aiText: formatDocumentAnalysisForAi(existingAnalysis, {
                        fileName: existingMetaObj.file_name || resolvedFileName,
                        caption: effectiveCaption,
                        speakerRole
                    }),
                    reusedExisting: true
                };
            }
        }
        if (!resolvedMediaUrl && existingRow?.media_url) resolvedMediaUrl = existingRow.media_url;
        if (!resolvedMime && existingMetaObj.mime_type) resolvedMime = existingMetaObj.mime_type;
        if (!resolvedFileName && existingMetaObj.file_name) resolvedFileName = existingMetaObj.file_name;
    }

    const geminiKey = await resolveKeyFn(supabase, tenantId).catch(() => null);
    const result = await analyzeDocumentWithGemini({
        geminiKey,
        documentBuffer,
        mediaUrl: resolvedMediaUrl,
        mimeType: resolvedMime,
        fileName: resolvedFileName,
        caption: effectiveCaption,
        fetchFn,
        generateContentFn,
        logger
    });

    if (!result?.analysis) {
        return {
            analysis: null,
            aiText: formatDocumentAnalysisForAi('', {
                fileName: resolvedFileName,
                caption: effectiveCaption,
                speakerRole
            }),
            reusedExisting: false
        };
    }

    const mergedMetadata = {
        ...existingMetaObj,
        ...(resolvedMime && !existingMetaObj.mime_type ? { mime_type: resolvedMime } : {}),
        ...(resolvedFileName && !existingMetaObj.file_name ? { file_name: resolvedFileName } : {}),
        document_analysis: result.analysis,
        ...(result.extractedText ? { document_extracted_text: result.extractedText } : {}),
        document_analysis_model: result.modelUsed || DEFAULT_PRIMARY_DOCUMENT_MODEL,
        document_analyzed_at: new Date().toISOString()
    };

    await persistDocumentAnalysisMetadata({
        supabase,
        realtime,
        tenantId,
        instanceId,
        conversationId,
        messageId,
        whatsappMessageId,
        mergedMetadata
    });

    return {
        analysis: result.analysis,
        extractedText: result.extractedText || '',
        modelUsed: result.modelUsed || DEFAULT_PRIMARY_DOCUMENT_MODEL,
        mimeType: result.mimeType || resolvedMime,
        fileName: resolvedFileName,
        mediaMetadata: mergedMetadata,
        aiText: formatDocumentAnalysisForAi(result.analysis, {
            fileName: resolvedFileName,
            caption: effectiveCaption,
            speakerRole
        }),
        reusedExisting: false
    };
}
