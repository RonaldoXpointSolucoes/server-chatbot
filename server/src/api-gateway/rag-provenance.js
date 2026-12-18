/**
 * RAG 3.0 End-to-End Provenance, Conversation Lineage & Anti-Hallucination Auditor.
 *
 * Responsabilidades:
 * 1. Vincular cada chunk sintetizado/curado no banco RAG de volta à(s) conversa(s) real(is)
 *    e ao(s) message_id(s) exato(s) em que um Atendente Humano forneceu aquela informação;
 * 2. Resolver retroativamente (e cachear em knowledge_chunks.metadata.origin_references)
 *    a conversa de origem para chunks pré-existentes ou re-indexados em atualizações semanais;
 * 3. Auditar respostas geradas pela IA contra os chunks RAG e ferramentas ao vivo para bloquear
 *    extrapolações numéricas/comerciais (ex.: prometer "12 vezes" quando o RAG diz "10x", ou "frete grátis" não autorizado).
 */

const PT_PROVENANCE_STOPWORDS = new Set([
    'a', 'o', 'e', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
    'por', 'para', 'com', 'sem', 'sob', 'que', 'qual', 'quais', 'como', 'onde',
    'quando', 'porque', 'uma', 'um', 'uns', 'umas', 'ele', 'ela', 'eles', 'elas',
    'voce', 'voces', 'seu', 'sua', 'seus', 'suas', 'meu', 'minha', 'meus', 'minhas',
    'nosso', 'nossa', 'nossos', 'nossas', 'este', 'esta', 'esse', 'essa', 'isso',
    'isto', 'aqui', 'ali', 'mais', 'menos', 'muito', 'muita', 'tem', 'ter', 'ser',
    'estar', 'fazer', 'pode', 'posso', 'quero', 'bom', 'dia', 'boa', 'tarde', 'noite',
    'ola', 'oi', 'tudo', 'bem', 'sim', 'nao', 'sobre', 'pelo', 'pela', 'pelos',
    'pelas', 'ate', 'ainda', 'ja', 'foi', 'sao', 'era', 'vai', 'vou', 'olha',
    'claro', 'perfeito', 'certo', 'entao', 'assim', 'tambem', 'caso', 'seja',
    'atendimento', 'cliente', 'clientes', 'empresa', 'equipe', 'resposta', 'regra'
]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidProvenanceUuid(v) {
    return typeof v === 'string' && UUID_REGEX.test(v.trim());
}

export function stripChunkHeaderPrefix(text = '') {
    return String(text || '')
        .replace(/^\[[^\]]+\]\s*/g, '')
        .trim();
}

export function cleanOperatorSignaturePrefix(text = '') {
    return String(text || '')
        .replace(/^\*[^*\n:]{2,45}:?\*\s*\n+/g, '')
        .trim();
}

export function extractOperatorNameFromRow(row = {}) {
    const payloadName =
        row?.raw_payload?.operator_name ||
        row?.payload?.operator_name ||
        row?.operatorName ||
        '';
    if (typeof payloadName === 'string' && payloadName.trim()) {
        return payloadName.trim();
    }
    const rawText = String(row?.text_content || row?.text || '');
    const sigMatch = rawText.match(/^\*([^*\n:]{2,45}):?\*\s*\n+/);
    return sigMatch ? sigMatch[1].trim() : '';
}

/**
 * Normaliza expressões numéricas equivalentes (ex.: "12 vezes" -> "12x", "09:30" -> "09h30")
 * e tokeniza preservando especificações técnicas e condições comerciais.
 */
export function tokenizeProvenanceText(text = '') {
    const normalized = String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\b(\d{1,2})\s*vezes\b/g, '$1x')
        .replace(/\b(\d{1,2}):(\d{2})h?\b/g, '$1h$2')
        .replace(/\b(\d+)\s*(mm|cm|pol|polegadas|dias|meses|anos)\b/g, '$1$2')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

    if (!normalized) return [];
    return normalized
        .split(/\s+/)
        .filter((tok) => {
            if (!tok) return false;
            if (PT_PROVENANCE_STOPWORDS.has(tok)) return false;
            if (/\d/.test(tok)) return true;
            return tok.length >= 3;
        });
}

function isHighSpecificityToken(token = '') {
    if (!token) return false;
    if (/\d/.test(token)) return true; // ex: 10x, 12x, 15mm, 09h30, 80mm, q4, t20
    return token.length >= 6;
}

/**
 * Vincula um fragmento (chunk) do RAG às conversas e mensagens exatas de atendentes humanos
 * que originaram aquele conhecimento.
 */
export function matchChunkToConversationOrigins(chunkText = '', conversations = [], options = {}) {
    const maxOrigins = Number.isFinite(options.maxOrigins) && options.maxOrigins > 0 ? options.maxOrigins : 3;
    const body = stripChunkHeaderPrefix(chunkText);
    const chunkTokens = tokenizeProvenanceText(body);
    if (chunkTokens.length === 0) return [];

    const chunkTokenSet = new Set(chunkTokens);
    const chunkSpecificTokens = chunkTokens.filter(isHighSpecificityToken);
    const chunkNumericTokens = chunkTokens.filter((t) => /\d/.test(t));

    const bestByConversation = new Map();

    for (const conv of (Array.isArray(conversations) ? conversations : [])) {
        if (!conv || !Array.isArray(conv.turns) || conv.turns.length === 0) continue;
        const convId = conv.conversation_id || conv.id || null;
        if (!convId) continue;

        let lastClientTurn = null;
        for (let i = 0; i < conv.turns.length; i++) {
            const turn = conv.turns[i];
            if (!turn) continue;

            const isClient = turn.role === 'client' || turn.authority === 'client' || turn.sender_type === 'client';
            if (isClient) {
                lastClientTurn = turn;
                continue;
            }

            const isHuman =
                turn.authority === 'human_sovereign' ||
                turn.role === 'human' ||
                turn.role === 'agent' ||
                turn.sender_type === 'human' ||
                turn.sender_type === 'agent';

            if (!isHuman) continue;

            const humanText = cleanOperatorSignaturePrefix(turn.text || turn.text_content || turn.transcription || '');
            if (!humanText || humanText.length < 10) continue;

            const clientText = lastClientTurn
                ? String(lastClientTurn.text || lastClientTurn.text_content || lastClientTurn.transcription || '').trim()
                : '';

            const humanTokens = tokenizeProvenanceText(humanText);
            if (humanTokens.length === 0) continue;

            const humanSet = new Set(humanTokens);
            const combinedSet = new Set([...humanTokens, ...tokenizeProvenanceText(clientText)]);

            const matchedHumanTerms = [];
            const matchedCombinedTerms = [];
            for (const tk of chunkTokenSet) {
                if (humanSet.has(tk)) matchedHumanTerms.push(tk);
                if (combinedSet.has(tk)) matchedCombinedTerms.push(tk);
            }

            if (matchedHumanTerms.length === 0) continue;

            // Se o chunk possui tokens numéricos específicos (ex.: "12x", "09h30", "15mm"),
            // descartamos turnos humanos que tenham número conflitante da mesma família (ex.: outro assunto sem match).
            const matchedNumeric = chunkNumericTokens.filter((nt) => humanSet.has(nt));
            const matchedSpecific = chunkSpecificTokens.filter((st) => combinedSet.has(st));

            if (matchedHumanTerms.length < 2 && matchedNumeric.length === 0) {
                continue;
            }

            const chunkCoverage = matchedCombinedTerms.length / Math.max(chunkTokenSet.size, 1);
            const humanPrecision = matchedHumanTerms.length / Math.max(Math.min(humanSet.size, 18), 1);
            const numericBonus = matchedNumeric.length > 0 ? Math.min(0.35, matchedNumeric.length * 0.22) : 0;
            const specificBonus = matchedSpecific.length > 0 ? Math.min(0.18, matchedSpecific.length * 0.05) : 0;
            const overrideBonus = conv.hasHumanOverride ? 0.08 : 0;

            const rawScore = chunkCoverage * 0.52 + humanPrecision * 0.28 + numericBonus + specificBonus + overrideBonus;
            if (rawScore < 0.22) continue;

            const confidence = Number(Math.min(0.99, rawScore).toFixed(2));
            const candidateRef = {
                conversation_id: convId,
                message_id: turn.id || null,
                client_message_id: lastClientTurn?.id || null,
                instance_id: conv.instance_id || turn.instance_id || null,
                contact_id: conv.contact_id || null,
                contact_name: conv.contact_name || null,
                contact_phone: conv.contact_phone || null,
                operator_name: turn.operatorName || extractOperatorNameFromRow(turn) || 'Atendente Humano',
                timestamp: turn.timestamp || conv.lastTimestamp || null,
                client_question_excerpt: clientText ? clientText.slice(0, 220) : '',
                human_answer_excerpt: humanText.slice(0, 320),
                matched_terms: matchedCombinedTerms.slice(0, 8),
                match_confidence: confidence
            };

            const prevBest = bestByConversation.get(convId);
            if (!prevBest || candidateRef.match_confidence > prevBest.match_confidence) {
                bestByConversation.set(convId, candidateRef);
            }
        }
    }

    // Preserva linhagem histórica de execuções incrementais anteriores quando o chunk permaneceu equivalente
    const existingChunks = Array.isArray(options.existingChunks) ? options.existingChunks : [];
    for (const oldChunk of existingChunks) {
        const oldRefs = oldChunk?.metadata?.origin_references;
        if (!Array.isArray(oldRefs) || oldRefs.length === 0) continue;
        const oldTokens = new Set(tokenizeProvenanceText(stripChunkHeaderPrefix(oldChunk.content || '')));
        if (oldTokens.size === 0) continue;
        let overlap = 0;
        for (const tk of chunkTokenSet) {
            if (oldTokens.has(tk)) overlap++;
        }
        const similarityWithOld = overlap / Math.max(Math.min(chunkTokenSet.size, oldTokens.size), 1);
        if (similarityWithOld < 0.48) continue;

        for (const ref of oldRefs) {
            if (!ref?.conversation_id || bestByConversation.has(ref.conversation_id)) continue;
            bestByConversation.set(ref.conversation_id, {
                ...ref,
                match_confidence: Number(Math.min(0.95, (ref.match_confidence || 0.5) * 0.95).toFixed(2))
            });
        }
    }

    return Array.from(bestByConversation.values())
        .sort((a, b) => (b.match_confidence || 0) - (a.match_confidence || 0))
        .slice(0, maxOrigins);
}

function extractInstallmentCounts(text = '') {
    const counts = new Set();
    const normalized = String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();

    const patterns = [
        /(?:em\s+)?ate\s+(\d{1,2})\s*(?:x|vezes)\b/g,
        /\bparcela[a-z]*\s+(?:em\s+)?(?:ate\s+)?(\d{1,2})\s*(?:x|vezes)\b/g,
        /\b(\d{1,2})x\s+(?:no\s+cartao|sem\s+juros|de\s+r\$|iguais)\b/g
    ];

    for (const regex of patterns) {
        let m;
        while ((m = regex.exec(normalized)) !== null) {
            const n = Number(m[1]);
            if (Number.isInteger(n) && n >= 2 && n <= 36) {
                counts.add(n);
            }
        }
    }
    return Array.from(counts).sort((a, b) => a - b);
}

function extractWarrantyClaims(text = '') {
    const claims = [];
    const normalized = String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    const regex = /\bgarantia\s+(?:total\s+|de\s+fabrica\s+|oficial\s+)?de\s+(\d{1,2})\s*(dia|dias|mes|meses|ano|anos)\b/g;
    let m;
    while ((m = regex.exec(normalized)) !== null) {
        const num = Number(m[1]);
        const rawUnit = m[2];
        const unit = rawUnit.startsWith('ano') ? 'anos' : rawUnit.startsWith('mes') ? 'meses' : 'dias';
        claims.push(`${num}_${unit}`);
    }
    return claims;
}

function hasAffirmativeFreeShippingClaim(text = '') {
    const normalized = String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    if (!/\b(frete|entrega)\s+gratis\b|\bsem\s+(?:custo|taxa)\s+de\s+(?:frete|entrega)\b/.test(normalized)) {
        return false;
    }
    if (/\b(?:nao|sem\s+ter|exceto)\s+(?:temos\s+|possuimos\s+|ha\s+|trabalhamos\s+com\s+)?(?:frete|entrega)\s+gratis\b/.test(normalized)) {
        return false;
    }
    return true;
}

/**
 * Audita afirmações numéricas e comerciais sensíveis na resposta da IA contra os chunks RAG,
 * ferramentas executadas no turno e configurações oficiais da empresa.
 */
export function auditRagGroundingAndHallucination({
    semanticMatches = [],
    responseText = '',
    queryText = '',
    toolExecutionHistory = [],
    companySettings = {},
    systemAuthorizedInstallments = []
} = {}) {
    const reply = String(responseText || '').trim();
    if (!reply) {
        return {
            isGrounded: true,
            hasContradiction: false,
            confidence: 'ai_only',
            violations: [],
            correctionDirective: ''
        };
    }

    const ragCorpus = (Array.isArray(semanticMatches) ? semanticMatches : [])
        .map((m) => `${m?.document_name || ''} ${m?.section || ''} ${m?.content || ''}`)
        .join('\n');
    const toolsCorpus = (Array.isArray(toolExecutionHistory) ? toolExecutionHistory : [])
        .map((t) => JSON.stringify(t?.result || t?.output || t || ''))
        .join('\n');
    const settingsCorpus = companySettings && typeof companySettings === 'object'
        ? JSON.stringify(companySettings)
        : '';

    const fullEvidenceCorpus = `${ragCorpus}\n${toolsCorpus}\n${settingsCorpus}\n${String(queryText || '')}`;
    const authoritativeOnlyCorpus = `${ragCorpus}\n${toolsCorpus}\n${settingsCorpus}`;

    const violations = [];

    // 1. Auditoria de Parcelamento (ex.: IA promete 12x quando o RAG diz 10x ou não autoriza 12x)
    const claimedInstallments = extractInstallmentCounts(reply);
    if (claimedInstallments.length > 0) {
        const implicitToolInstallments = [];
        for (const mKey of toolsCorpus.matchAll(/(?:card|cartao|parcela)[_a-z]*?(\d{1,2})x/gi)) {
            const n = Number(mKey[1]);
            if (Number.isFinite(n) && n >= 2 && n <= 36) implicitToolInstallments.push(n);
        }
        const authorizedInstallments = Array.from(new Set([
            ...extractInstallmentCounts(authoritativeOnlyCorpus),
            ...implicitToolInstallments,
            ...(Array.isArray(systemAuthorizedInstallments) ? systemAuthorizedInstallments.map(Number).filter(n => n >= 2 && n <= 36) : [])
        ]));
        for (const claimedN of claimedInstallments) {
            if (authorizedInstallments.length > 0) {
                const maxAuth = Math.max(...authorizedInstallments);
                if (!authorizedInstallments.includes(claimedN) && claimedN > maxAuth) {
                    violations.push({
                        type: 'installment_mismatch',
                        claimed: `${claimedN}x`,
                        authorized: authorizedInstallments.map((n) => `${n}x`),
                        description: `A resposta afirmou parcelamento em até ${claimedN}x, mas a base RAG/sistema autoriza apenas ${authorizedInstallments.map((n) => `${n}x`).join(', ')}.`
                    });
                }
            } else if (semanticMatches.length > 0 || toolExecutionHistory.length === 0) {
                // Nenhum chunk RAG nem ferramenta mencionou parcelamento em Nx -> IA inventou número de parcelas
                violations.push({
                    type: 'ungrounded_installment',
                    claimed: `${claimedN}x`,
                    authorized: [],
                    description: `A resposta afirmou parcelamento em ${claimedN}x sem nenhum respaldo nos chunks RAG ou ferramentas executadas.`
                });
            }
        }
    }

    // 2. Auditoria de Frete Grátis não respaldado
    if (hasAffirmativeFreeShippingClaim(reply) && !hasAffirmativeFreeShippingClaim(fullEvidenceCorpus)) {
        violations.push({
            type: 'ungrounded_free_shipping',
            claimed: 'frete grátis',
            authorized: [],
            description: 'A resposta prometeu frete/entrega grátis sem respaldo na base RAG, ferramentas de frete ou configurações da empresa.'
        });
    }

    // 3. Auditoria de Prazo de Garantia contraditório
    const claimedWarranties = extractWarrantyClaims(reply);
    if (claimedWarranties.length > 0) {
        const authorizedWarranties = extractWarrantyClaims(authoritativeOnlyCorpus);
        for (const cw of claimedWarranties) {
            if (authorizedWarranties.length > 0 && !authorizedWarranties.includes(cw)) {
                violations.push({
                    type: 'warranty_mismatch',
                    claimed: cw.replace('_', ' '),
                    authorized: authorizedWarranties.map((w) => w.replace('_', ' ')),
                    description: `A resposta mencionou garantia de ${cw.replace('_', ' ')}, divergindo da base oficial (${authorizedWarranties.map((w) => w.replace('_', ' ')).join(', ')}).`
                });
            }
        }
    }

    const hasContradiction = violations.length > 0;
    const hasRagEvidence = Array.isArray(semanticMatches) && semanticMatches.length > 0;
    const hasToolsEvidence = Array.isArray(toolExecutionHistory) && toolExecutionHistory.length > 0;

    let confidence = 'ai_only';
    if (hasContradiction) {
        confidence = 'warning';
    } else if (hasRagEvidence || hasToolsEvidence) {
        confidence = 'high';
    }

    const correctionDirective = hasContradiction
        ? [
            'ALERTA CRÍTICO ANTI-ALUCINAÇÃO (CORREÇÃO OBRIGATÓRIA ANTES DO ENVIO):',
            ...violations.map((v, idx) => `${idx + 1}. ${v.description}`),
            'Reescreva IMEDIATAMENTE sua resposta ao cliente removendo qualquer número de parcelas, prazo de garantia ou promessa de frete grátis que não esteja EXPLICITAMENTE escrito nas Fontes RAG fornecidas ou no retorno das ferramentas executadas.',
            'Se uma condição específica não constar nas fontes oficiais, não invente: informe apenas os dados confirmados na base oficial.'
        ].join('\n')
        : '';

    return {
        isGrounded: !hasContradiction,
        hasContradiction,
        confidence,
        violations,
        correctionDirective
    };
}

/**
 * Resolve ao vivo o conteúdo salvo no banco RAG (Nível 1) e a conversa/mensagem humana real
 * de onde o RAG extraiu aquela informação (Nível 2), funcionando inclusive retroativamente
 * para chunks antigos ou re-indexados em sincronizações semanais.
 */
export async function resolveChunkProvenanceLive({
    supabase,
    tenantId,
    instanceId = null,
    chunkId = null,
    documentId = null,
    documentName = '',
    section = '',
    chunkExcerpt = '',
    messageText = ''
} = {}) {
    if (!supabase || !isValidProvenanceUuid(tenantId)) {
        return { found: false, chunk: null, document: null, origin_references: [], correction_reference: null };
    }

    let resolvedChunk = null;

    // 1. Tenta busca direta por chunkId
    if (isValidProvenanceUuid(chunkId)) {
        const { data } = await supabase
            .from('knowledge_chunks')
            .select('id, document_id, tenant_id, instance_id, content, metadata')
            .eq('id', chunkId)
            .eq('tenant_id', tenantId)
            .maybeSingle();
        if (data) {
            resolvedChunk = data;
        }
    }

    // 2. Fallback resiliente (mensagens antigas sem chunkId ou após re-indexação semanal do Playbook)
    if (!resolvedChunk) {
        let candidateDocs = [];
        if (isValidProvenanceUuid(documentId)) {
            const { data: d } = await supabase
                .from('knowledge_documents')
                .select('id, name, instance_id, status, created_at, metadata')
                .eq('id', documentId)
                .eq('tenant_id', tenantId)
                .maybeSingle();
            if (d) candidateDocs = [d];
        } else if (documentName && String(documentName).trim()) {
            let dq = supabase
                .from('knowledge_documents')
                .select('id, name, instance_id, status, created_at, metadata')
                .eq('tenant_id', tenantId)
                .eq('status', 'ready')
                .ilike('name', `%${String(documentName).trim().slice(0, 80)}%`);
            if (typeof dq.limit === 'function') dq = dq.limit(10);
            const { data: dList } = await dq;
            if (Array.isArray(dList)) candidateDocs = dList;
        } else {
            let dq = supabase
                .from('knowledge_documents')
                .select('id, name, instance_id, status, created_at, metadata')
                .eq('tenant_id', tenantId)
                .eq('status', 'ready');
            if (typeof dq.limit === 'function') dq = dq.limit(20);
            const { data: dList } = await dq;
            if (Array.isArray(dList)) candidateDocs = dList;
        }

        if (candidateDocs.length > 0) {
            const docIds = candidateDocs.map((d) => d.id);
            let cq = supabase
                .from('knowledge_chunks')
                .select('id, document_id, tenant_id, instance_id, content, metadata')
                .eq('tenant_id', tenantId)
                .in('document_id', docIds);
            if (typeof cq.limit === 'function') cq = cq.limit(250);
            const { data: docChunks } = await cq;

            const refTokens = new Set(tokenizeProvenanceText(`${section || ''} ${chunkExcerpt || ''} ${messageText || ''}`));
            const normSection = String(section || '').trim().toLowerCase();
            let bestChunk = null;
            let bestScore = -1;

            for (const ch of (docChunks || [])) {
                const chSection = String(ch.metadata?.section_title || '').trim().toLowerCase();
                const chTokens = tokenizeProvenanceText(stripChunkHeaderPrefix(ch.content || ''));
                let shared = 0;
                for (const tk of chTokens) {
                    if (refTokens.has(tk)) shared++;
                }
                const sectionBonus = normSection && chSection && chSection.includes(normSection) ? 3 : 0;
                const score = shared + sectionBonus;
                if (score > bestScore && (score >= 2 || (docChunks || []).length === 1)) {
                    bestScore = score;
                    bestChunk = ch;
                }
            }
            resolvedChunk = bestChunk;
        }
    }

    if (!resolvedChunk) {
        return { found: false, chunk: null, document: null, origin_references: [], correction_reference: null };
    }

    // Carrega documento pai
    let parentDoc = null;
    if (isValidProvenanceUuid(resolvedChunk.document_id)) {
        const { data: d } = await supabase
            .from('knowledge_documents')
            .select('id, name, instance_id, status, created_at, metadata')
            .eq('id', resolvedChunk.document_id)
            .eq('tenant_id', tenantId)
            .maybeSingle();
        parentDoc = d || null;
    }

    const chunkMeta = resolvedChunk.metadata && typeof resolvedChunk.metadata === 'object'
        ? resolvedChunk.metadata
        : {};
    const chunkSource = String(chunkMeta.source || parentDoc?.metadata?.source || 'rag').trim();
    const effectiveInstanceId =
        resolvedChunk.instance_id ||
        chunkMeta.instance_id ||
        parentDoc?.instance_id ||
        parentDoc?.metadata?.source_instance_id ||
        instanceId ||
        null;

    let originReferences = Array.isArray(chunkMeta.origin_references)
        ? chunkMeta.origin_references.filter((r) => r && r.conversation_id)
        : [];

    // 3. Descoberta Retroativa de Conversa Real de Origem (com cache automático no metadata do chunk)
    const isConversationalSource =
        chunkSource === 'inbox_deep_analyzer' ||
        chunkSource === 'auto-rag-trainer' ||
        Boolean(chunkMeta.conversation_id) ||
        Boolean(effectiveInstanceId);

    if (originReferences.length === 0 && isConversationalSource) {
        try {
            const chunkBody = stripChunkHeaderPrefix(resolvedChunk.content || '');
            const allTokens = tokenizeProvenanceText(chunkBody);
            // Escolhe os termos mais específicos do chunk para filtrar mensagens humanas no banco
            const searchTokens = [...allTokens]
                .sort((a, b) => {
                    const aNum = /\d/.test(a) ? 10 : 0;
                    const bNum = /\d/.test(b) ? 10 : 0;
                    return (bNum + b.length) - (aNum + a.length);
                })
                .map((t) => t.replace(/[^a-z0-9]/gi, ''))
                .filter((t) => t.length >= 3)
                .slice(0, 5);

            let msgQuery = supabase
                .from('messages')
                .select('id, conversation_id, instance_id, sender_type, text_content, transcription, media_metadata, raw_payload, timestamp')
                .eq('tenant_id', tenantId)
                .in('sender_type', ['human', 'agent']);

            if (isValidProvenanceUuid(chunkMeta.conversation_id)) {
                msgQuery = msgQuery.eq('conversation_id', chunkMeta.conversation_id);
            } else if (isValidProvenanceUuid(effectiveInstanceId)) {
                msgQuery = msgQuery.eq('instance_id', effectiveInstanceId);
            }

            if (!isValidProvenanceUuid(chunkMeta.conversation_id) && searchTokens.length > 0 && typeof msgQuery.or === 'function') {
                const orClauses = [];
                for (const tk of searchTokens) {
                    orClauses.push(`text_content.ilike.%${tk}%`);
                    orClauses.push(`transcription.ilike.%${tk}%`);
                    // Para números de parcelas (ex.: "12x" -> também busca "12 vezes")
                    const instMatch = tk.match(/^(\d{1,2})x$/);
                    if (instMatch) {
                        orClauses.push(`text_content.ilike.%${instMatch[1]} vezes%`);
                    }
                    // Para horários (ex.: "09h30" -> também busca "09:30" e "9h30")
                    const hourMatch = tk.match(/^0?(\d{1,2})h(\d{2})$/);
                    if (hourMatch) {
                        orClauses.push(`text_content.ilike.%${hourMatch[1]}:${hourMatch[2]}%`);
                        orClauses.push(`text_content.ilike.%${hourMatch[1]}h${hourMatch[2]}%`);
                    }
                }
                msgQuery = msgQuery.or(orClauses.slice(0, 12).join(','));
            }

            const { data: humanRows } = await msgQuery
                .order('timestamp', { ascending: false })
                .limit(80);

            if (Array.isArray(humanRows) && humanRows.length > 0) {
                // Agrupa por conversa e busca pergunta imediatamente anterior do cliente para as melhores conversas
                const candidateConvsMap = new Map();
                for (const hr of humanRows) {
                    if (!hr?.conversation_id) continue;
                    if (!candidateConvsMap.has(hr.conversation_id)) {
                        candidateConvsMap.set(hr.conversation_id, {
                            conversation_id: hr.conversation_id,
                            instance_id: hr.instance_id || effectiveInstanceId,
                            turns: []
                        });
                    }
                    const text = cleanOperatorSignaturePrefix(
                        hr.text_content || hr.transcription || hr.media_metadata?.document_analysis || ''
                    );
                    candidateConvsMap.get(hr.conversation_id).turns.push({
                        id: hr.id,
                        role: 'human',
                        authority: 'human_sovereign',
                        operatorName: extractOperatorNameFromRow(hr),
                        text,
                        timestamp: hr.timestamp
                    });
                }

                // Ordena turnos cronologicamente dentro de cada conversa candidata
                for (const cObj of candidateConvsMap.values()) {
                    cObj.turns.sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));
                }

                const preMatched = matchChunkToConversationOrigins(
                    resolvedChunk.content,
                    Array.from(candidateConvsMap.values()),
                    { maxOrigins: 3 }
                );

                if (preMatched.length > 0) {
                    const topConvIds = preMatched.map((p) => p.conversation_id).filter(isValidProvenanceUuid);
                    const convMetaMap = new Map();

                    if (topConvIds.length > 0) {
                        try {
                            const { data: convRows } = await supabase
                                .from('conversations')
                                .select('id, instance_id, contact_id, contact:contacts(id, name, custom_name, push_name, phone)')
                                .eq('tenant_id', tenantId)
                                .in('id', topConvIds);
                            for (const cr of (convRows || [])) {
                                const ct = Array.isArray(cr.contact) ? cr.contact[0] : cr.contact;
                                convMetaMap.set(cr.id, {
                                    instance_id: cr.instance_id || effectiveInstanceId,
                                    contact_id: cr.contact_id || ct?.id || null,
                                    contact_name: ct?.custom_name || ct?.name || ct?.push_name || ct?.phone || 'Cliente',
                                    contact_phone: ct?.phone || null
                                });
                            }
                        } catch (_) {}
                    }

                    // Busca a pergunta do cliente imediatamente anterior ao message_id humano vencedor
                    for (const ref of preMatched) {
                        const cMeta = convMetaMap.get(ref.conversation_id);
                        if (cMeta) {
                            ref.instance_id = cMeta.instance_id || ref.instance_id;
                            ref.contact_id = cMeta.contact_id || ref.contact_id;
                            ref.contact_name = cMeta.contact_name || ref.contact_name;
                            ref.contact_phone = cMeta.contact_phone || ref.contact_phone;
                        }
                        if (!ref.client_question_excerpt && ref.timestamp && isValidProvenanceUuid(ref.conversation_id)) {
                            try {
                                const { data: prevClientMsgs } = await supabase
                                    .from('messages')
                                    .select('id, sender_type, text_content, transcription, timestamp')
                                    .eq('tenant_id', tenantId)
                                    .eq('conversation_id', ref.conversation_id)
                                    .eq('sender_type', 'client')
                                    .lte('timestamp', ref.timestamp)
                                    .order('timestamp', { ascending: false })
                                    .limit(4);
                                if (Array.isArray(prevClientMsgs) && prevClientMsgs.length > 0) {
                                    const bestClient = prevClientMsgs.find((m) => String(m.text_content || m.transcription || '').trim().length > 2) || prevClientMsgs[0];
                                    ref.client_message_id = bestClient.id;
                                    ref.client_question_excerpt = String(bestClient.text_content || bestClient.transcription || '').trim().slice(0, 220);
                                }
                            } catch (_) {}
                        }
                    }

                    originReferences = preMatched;

                    // Persiste cache no metadata do chunk para futuras consultas instantâneas
                    try {
                        await supabase
                            .from('knowledge_chunks')
                            .update({
                                metadata: {
                                    ...chunkMeta,
                                    origin_references: originReferences
                                }
                            })
                            .eq('id', resolvedChunk.id)
                            .eq('tenant_id', tenantId);
                    } catch (_) {}
                }
            }
        } catch (errRetro) {
            console.warn('[RagProvenance] Aviso na descoberta retroativa de conversa de origem:', errRetro?.message || errRetro);
        }
    }

    // 4. Se a fonte for Manual de Raciocínio e Ajustes da IA, anexa o registro original da correção manual
    let correctionReference = null;
    if (chunkSource === 'corrections_system') {
        try {
            const { data: adjustments } = await supabase
                .from('ai_reasoning_adjustments')
                .select('id, user_query, original_response, corrected_response, context_summary, created_at')
                .eq('tenant_id', tenantId)
                .order('created_at', { ascending: false })
                .limit(25);
            if (Array.isArray(adjustments) && adjustments.length > 0) {
                const chTokens = new Set(tokenizeProvenanceText(stripChunkHeaderPrefix(resolvedChunk.content || '')));
                let bestAdj = null;
                let bestOverlap = 0;
                for (const adj of adjustments) {
                    const adjTokens = tokenizeProvenanceText(`${adj.user_query || ''} ${adj.corrected_response || ''}`);
                    const shared = adjTokens.filter((t) => chTokens.has(t)).length;
                    if (shared > bestOverlap) {
                        bestOverlap = shared;
                        bestAdj = adj;
                    }
                }
                if (bestAdj && bestOverlap >= 2) {
                    correctionReference = bestAdj;
                }
            }
        } catch (_) {}
    }

    return {
        found: true,
        chunk: {
            chunk_id: resolvedChunk.id,
            document_id: resolvedChunk.document_id,
            instance_id: effectiveInstanceId,
            document_name: parentDoc?.name || chunkMeta.document_name || 'Base de Conhecimento RAG',
            section: chunkMeta.section_title || section || '',
            source: chunkSource,
            content: stripChunkHeaderPrefix(resolvedChunk.content || ''),
            raw_content: resolvedChunk.content || '',
            updated_at: parentDoc?.metadata?.last_update || parentDoc?.created_at || chunkMeta.trained_at || null
        },
        document: parentDoc
            ? {
                id: parentDoc.id,
                name: parentDoc.name,
                instance_id: parentDoc.instance_id,
                source: parentDoc.metadata?.source || chunkSource,
                scope: parentDoc.instance_id ? 'inbox' : 'global',
                last_update: parentDoc.metadata?.last_update || parentDoc.created_at || null
            }
            : null,
        origin_references: originReferences,
        correction_reference: correctionReference
    };
}
