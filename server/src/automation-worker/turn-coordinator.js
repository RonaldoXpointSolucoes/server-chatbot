import {
    auditRagGroundingAndHallucination,
    stripChunkHeaderPrefix
} from '../api-gateway/rag-provenance.js';

const DEFAULT_ASSISTANT_NAME = 'Luna';

const PT_BR_ATTRIBUTION_STOPWORDS = new Set([
    'a', 'o', 'e', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
    'por', 'para', 'com', 'sem', 'sob', 'que', 'qual', 'quais', 'como', 'onde',
    'quando', 'porque', 'porquê', 'uma', 'um', 'uns', 'umas', 'ele', 'ela', 'eles',
    'elas', 'você', 'voce', 'voces', 'vocês', 'seu', 'sua', 'seus', 'suas', 'meu',
    'minha', 'meus', 'minhas', 'nosso', 'nossa', 'nossos', 'nossas', 'este', 'esta',
    'esse', 'essa', 'isso', 'isto', 'aqui', 'ali', 'mais', 'menos', 'muito', 'muita',
    'tem', 'ter', 'ser', 'estar', 'fazer', 'pode', 'posso', 'quero', 'bom', 'dia',
    'boa', 'tarde', 'noite', 'ola', 'olá', 'tudo', 'bem', 'sim', 'nao', 'não',
    'sobre', 'para', 'pelo', 'pela', 'pelos', 'pelas', 'ate', 'até', 'ainda', 'ja', 'já'
]);

const GREETING_DETECTION_PATTERN = /\b(bom dia|boa tarde|boa noite|seja(?:\s+muito)?\s+bem[- ]vind[oa]|bem[- ]vind[oa]\s+[àao]|tudo bem(?:\s+por\s+a[íi])?|ol[áa])\b/i;

export const RECENT_GREETING_LOOKBACK_MS = 2 * 60 * 60 * 1000; // 2 horas

function stripEmojisAndCollapseSpaces(str = '') {
    return String(str || '')
        .replace(/[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/gu, '')
        .replace(/\*{1,2}/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function isPureGreetingOrWelcomeClause(clause = '') {
    const cleaned = stripEmojisAndCollapseSpaces(clause);
    if (!cleaned) return true;
    if (cleaned.length > 140) return false;

    // 1. Cumprimentos clássicos ("Olá!", "Boa noite, Matheus!", "Bom dia, Cleber Sousa Fernandes!")
    if (/^(?:ol[áa]+|oi+|opa+|e\s+a[íi]|bom\s+dia|boa\s+tarde|boa\s+noite)(?:[\s,:-]+(?:sr\.?|sra\.?|amigo\(a\)?|cliente|[A-ZÀ-Úa-zà-ú]{2,25}(?:\s+[A-ZÀ-Úa-zà-ú]{2,25}){0,4}))?[\s!?.:-]*$/i.test(cleaned)) {
        return true;
    }

    // 2. Cortesia / "Tudo bem?" / "Tudo ótimo por aqui, e com você?"
    if (/^(?:tudo\s+(?:bem|ótimo|otimo|certo|certinho|joia|maravilha|em\s+ordem|tranquilo)(?:\s+por\s+(?:aqui|a[íi]))?(?:[\s,]+e\s+(?:com\s+voc[êe]|por\s+a[íi]|voc[êe]))?|como\s+voc[êe]\s+est[áa]|espero\s+que\s+esteja\s+(?:tudo\s+)?bem)[\s!?.:-]*$/i.test(cleaned)) {
        return true;
    }

    // 3. Boas-vindas ("Seja muito bem-vindo(a) à BURGUER PLUS!", "Bem-vindo novamente!")
    if (/^(?:seja(?:\s+muito)?\s+bem[- ]vind[oa](?:\(a\))?|muito\s+bem[- ]vind[oa](?:\(a\))?|bem[- ]vind[oa](?:\(a\))?)(?:\s+(?:novamente|de\s+volta|[àao]s?\s+[^!?.]{1,65}))?[\s!?.:-]*$/i.test(cleaned)) {
        return true;
    }

    // 4. Re-apresentação redundante do bot ("Sou a Luna, do atendimento da BURGUER PLUS!", "Aqui é a Luna da...")
    if (/^(?:eu\s+sou|sou|aqui\s+[ée]|me\s+chamo)\s+(?:a\s+|o\s+)?luna\b[^!?.]{0,85}[\s!?.:-]*$/i.test(cleaned)) {
        return true;
    }

    return false;
}

function stripInlineLeadingGreetingSentences(paragraph = '') {
    let current = String(paragraph || '').trim();
    if (!current) return { text: '', stripped: false };

    let stripped = false;
    // Separa sentenças iniciais terminadas em ! ? . seguidas de espaço ou emoji+espaço
    while (current.length > 0) {
        const match = current.match(/^([^.!?\n]{1,150}[.!?]+(?:\s*[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]+)*)\s+([\s\S]+)$/u);
        if (!match) break;
        const headSentence = match[1];
        const tail = match[2].trim();
        if (tail && isPureGreetingOrWelcomeClause(headSentence)) {
            current = tail;
            stripped = true;
        } else {
            break;
        }
    }

    return { text: current, stripped };
}

/**
 * Verifica se a mensagem enviada pelo cliente é estritamente uma saudação curta ("Olá", "Oi", "Boa tarde, tudo bem?")
 * sem nenhuma pergunta, número de opção ou pedido específico.
 */
export function isPureGreetingInbound(text = '') {
    const cleaned = stripEmojisAndCollapseSpaces(text);
    if (!cleaned || cleaned.length > 60) return false;
    if (/\d/.test(cleaned)) return false;

    const parts = cleaned
        .split(/[.!?\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);

    if (parts.length === 0 || parts.length > 3) return false;
    return parts.every((p) =>
        /^(?:ol[áa]+|oi+|opa+|e\s+a[íi]|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem(?:\s+com\s+voc[êe]|\s+por\s+a[íi])?|como\s+vai|al[ôo]+)$/i.test(p)
    );
}

function tokenizeForAttribution(text = '') {
    return String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .split(/\s+/)
        .filter((t) => (t.length >= 3 || /^\d+$/.test(t)) && !PT_BR_ATTRIBUTION_STOPWORDS.has(t));
}

/**
 * Verifica se alguma resposta do bot ou atendente humano na sessão ativa já enviou saudação.
 */
export function hasSessionGreetingAlreadySent(activeSessionMsgs = []) {
    if (!Array.isArray(activeSessionMsgs) || activeSessionMsgs.length === 0) return false;
    return activeSessionMsgs.some((m) => {
        if (!m) return false;
        const isStore =
            m.sender_type === 'bot' ||
            m.sender_type === 'human' ||
            m.sender_type === 'agent' ||
            m.sender_type === 'automation' ||
            m.direction === 'outbound';
        if (!isStore) return false;
        const txt = String(m.text_content || m.transcription || '').trim();
        return txt.length > 0 && GREETING_DETECTION_PATTERN.test(txt);
    });
}

/**
 * Verifica no histórico bruto recente da conversa (mesmo através de um clique rápido em "Resolver"
 * nos últimos minutos/horas) se a loja/IA já cumprimentou o cliente recentemente,
 * impedindo que outro especialista (ex: Luna Menu após Luna Recepção) repita "Seja muito bem-vindo!".
 */
export function hasRecentConversationGreeting(
    rawConversationMsgs = [],
    { nowMs = Date.now(), lookbackMs = RECENT_GREETING_LOOKBACK_MS } = {}
) {
    if (!Array.isArray(rawConversationMsgs) || rawConversationMsgs.length === 0) return false;
    for (const m of rawConversationMsgs) {
        if (!m || m.sender_type === 'system') continue;
        const isStore =
            m.sender_type === 'bot' ||
            m.sender_type === 'human' ||
            m.sender_type === 'agent' ||
            m.sender_type === 'automation' ||
            m.direction === 'outbound';
        if (!isStore) continue;

        const tsMs = m.timestamp ? new Date(m.timestamp).getTime() : NaN;
        if (Number.isFinite(tsMs) && (nowMs - tsMs) > lookbackMs) continue;

        const txt = String(m.text_content || m.transcription || '').trim();
        if (txt.length > 0 && GREETING_DETECTION_PATTERN.test(txt)) {
            return true;
        }
    }
    return false;
}

/**
 * Determina se um segundo envio de boas-vindas deve ser suprimido porque o cliente enviou
 * apenas "Olá"/"Bom dia" e uma saudação automática (ex: Saudação nativa do WhatsApp Business no aparelho
 * ou FlowEngine) já respondeu essa entrada nos últimos segundos.
 */
export function shouldSuppressRedundantWelcomeTurn({
    inboundText = '',
    candidateReplyText = '',
    recentConversationMsgs = [],
    nowMs = Date.now(),
    windowMs = 180000
} = {}) {
    if (!isPureGreetingInbound(inboundText)) {
        return { suppress: false, reason: null };
    }
    const candidateClean = String(candidateReplyText || '').trim();
    if (!candidateClean || !GREETING_DETECTION_PATTERN.test(candidateClean)) {
        return { suppress: false, reason: null };
    }
    if (!Array.isArray(recentConversationMsgs) || recentConversationMsgs.length === 0) {
        return { suppress: false, reason: null };
    }

    let latestClientInboundTs = 0;
    for (const m of recentConversationMsgs) {
        if (!m) continue;
        if (m.sender_type === 'client' || m.direction === 'inbound') {
            const ts = m.timestamp ? new Date(m.timestamp).getTime() : 0;
            if (Number.isFinite(ts) && ts > latestClientInboundTs) {
                latestClientInboundTs = ts;
            }
        }
    }

    for (const m of recentConversationMsgs) {
        if (!m || m.sender_type === 'system') continue;
        const isStore =
            m.sender_type === 'bot' ||
            m.sender_type === 'human' ||
            m.sender_type === 'agent' ||
            m.sender_type === 'automation' ||
            m.direction === 'outbound';
        if (!isStore) continue;

        const ts = m.timestamp ? new Date(m.timestamp).getTime() : 0;
        if (!Number.isFinite(ts) || ts <= 0) continue;
        if ((nowMs - ts) > windowMs) continue;

        // A saudação da loja ocorreu após (ou praticamente simultânea a) última mensagem "Olá" do cliente
        if (latestClientInboundTs > 0 && ts < (latestClientInboundTs - 5000)) continue;

        const txt = String(m.text_content || '').trim();
        if (txt.length > 0 && GREETING_DETECTION_PATTERN.test(txt)) {
            return {
                suppress: true,
                reason: 'already_greeted_for_current_inbound'
            };
        }
    }

    return { suppress: false, reason: null };
}

/**
 * Remove saudação repetitiva no início da resposta quando já houve cumprimento nesta sessão,
 * preservando integralmente o restante da resposta útil ao cliente.
 */
export function stripRedundantSessionGreeting(text = '', { hasGreetingInCurrentSession = false } = {}) {
    const raw = String(text || '');
    if (!hasGreetingInCurrentSession || !raw.trim()) return raw;

    const lines = raw.split('\n');
    let idx = 0;
    let strippedAny = false;

    while (idx < lines.length) {
        const line = lines[idx];
        if (!line.trim()) {
            idx++;
            continue;
        }
        if (isPureGreetingOrWelcomeClause(line)) {
            strippedAny = true;
            idx++;
            continue;
        }
        // Verifica se a primeira linha substantiva começa com frases de saudação inline ("Boa tarde, João! Tudo bem? Seja bem-vindo! Claro, o valor é...")
        const inlineRes = stripInlineLeadingGreetingSentences(line);
        if (inlineRes.stripped && inlineRes.text) {
            const updatedLines = [...lines.slice(idx)];
            updatedLines[0] = inlineRes.text;
            const joined = updatedLines.join('\n').trim();
            return joined || raw;
        }
        break;
    }

    if (!strippedAny) return raw;
    const remainder = lines.slice(idx).join('\n').trim();
    return remainder || raw;
}

/**
 * Avalia de forma objetiva e auditável quais fontes (RAG, Ferramentas ao Vivo, Visão Multimodal, Áudio, Memória)
 * realmente embasaram a resposta final da IA, para pontuação transparente no histórico e UI.
 */
export function evaluateResponseAttribution({
    semanticMatches = [],
    queryText = '',
    responseText = '',
    toolExecutionHistory = [],
    companySettings = {},
    usedImageVision = false,
    usedAudioTranscript = false,
    usedMemoryHistory = false,
    usedReasoningCorrections = false,
    isContingencyFallback = false
} = {}) {
    if (isContingencyFallback) {
        return {
            response_source: 'Contingência',
            rag_sources: [],
            tools_used: Array.from(
                new Set(
                    (Array.isArray(toolExecutionHistory) ? toolExecutionHistory : [])
                        .map((t) => String(t?.toolName || '').trim())
                        .filter(Boolean)
                )
            ),
            retrieved_chunks_count: Array.isArray(semanticMatches) ? semanticMatches.length : 0,
            grounded_chunks_count: 0,
            grounding_audit: {
                isGrounded: true,
                hasContradiction: false,
                confidence: 'ai_only',
                violations: []
            },
            multimodal_context: {
                used_image_vision: Boolean(usedImageVision),
                used_audio_transcript: Boolean(usedAudioTranscript),
                used_memory_history: Boolean(usedMemoryHistory),
                used_reasoning_corrections: Boolean(usedReasoningCorrections)
            }
        };
    }

    const queryTokens = new Set(tokenizeForAttribution(queryText));
    const replyTokens = new Set(tokenizeForAttribution(responseText));

    const toolsUsed = Array.from(
        new Set(
            (Array.isArray(toolExecutionHistory) ? toolExecutionHistory : [])
                .map((t) => String(t?.toolName || '').trim())
                .filter(Boolean)
        )
    );

    const evaluatedMatches = (Array.isArray(semanticMatches) ? semanticMatches : []).map((m) => {
        const cleanBody = stripChunkHeaderPrefix(m.content || '');
        const chunkTokens = tokenizeForAttribution(`${m.document_name || ''} ${m.section || ''} ${cleanBody}`);
        const chunkTokenSet = new Set(chunkTokens);
        let sharedWithQuery = 0;
        let sharedWithReply = 0;
        const matchedTerms = [];

        for (const tk of queryTokens) {
            if (chunkTokenSet.has(tk)) sharedWithQuery++;
        }
        for (const tk of replyTokens) {
            if (chunkTokenSet.has(tk)) {
                sharedWithReply++;
                if (matchedTerms.length < 10) matchedTerms.push(tk);
            }
        }

        const vectorSim = Number(m.vector_similarity || 0);
        const compositeSim = Number(m.similarity || vectorSim || 0);
        const lexicalScore = Number(m.lexical_score || 0);
        const rrfScore = Number(m.rrf_score || 0);
        const isRelevant =
            vectorSim >= 0.42 ||
            compositeSim >= 0.45 ||
            lexicalScore >= 0.05 ||
            sharedWithReply >= 3 ||
            (sharedWithQuery >= 2 && sharedWithReply >= 1) ||
            (rrfScore >= 0.045 && sharedWithReply >= 2);

        const rawOrigins = Array.isArray(m.metadata?.origin_references)
            ? m.metadata.origin_references.slice(0, 3)
            : [];

        return {
            chunk_id: m.id || null,
            document_id: m.document_id || null,
            instance_id: m.instance_id || m.metadata?.instance_id || null,
            document_name: String(m.document_name || 'Base de Conhecimento').trim(),
            section: String(m.section || m.metadata?.section_title || '').trim(),
            source: String(m.metadata?.source || 'rag').trim(),
            similarity: Number((compositeSim > 0 ? compositeSim : vectorSim).toFixed(2)),
            vector_similarity: Number(vectorSim.toFixed(2)),
            lexical_score: Number(lexicalScore.toFixed(3)),
            shared_reply_tokens: sharedWithReply,
            matched_terms: matchedTerms,
            chunk_excerpt: cleanBody.slice(0, 520),
            origin_references: rawOrigins,
            isRelevant
        };
    });

    const groundedSources = evaluatedMatches
        .filter((m) => m.isRelevant)
        .sort((a, b) => (b.shared_reply_tokens - a.shared_reply_tokens) || (b.similarity - a.similarity))
        .slice(0, 4)
        .map(({ isRelevant, ...rest }) => rest);

    const hasRag = groundedSources.length > 0;
    const hasTools = toolsUsed.length > 0;
    const hasStrongRagGrounding = hasRag && !hasTools && groundedSources.some(
        (s) => s.shared_reply_tokens >= 3 || s.similarity >= 0.55 || s.lexical_score >= 0.08
    );

    let responseSource = 'IA';
    if (hasStrongRagGrounding) {
        responseSource = 'RAG';
    } else if (hasRag) {
        responseSource = 'IA + RAG';
    } else if (hasTools) {
        responseSource = 'IA + Sistema';
    }

    const auditResult = auditRagGroundingAndHallucination({
        semanticMatches,
        responseText,
        queryText,
        toolExecutionHistory,
        companySettings
    });

    return {
        response_source: responseSource,
        rag_sources: groundedSources,
        tools_used: toolsUsed,
        retrieved_chunks_count: evaluatedMatches.length,
        grounded_chunks_count: groundedSources.length,
        grounding_audit: {
            isGrounded: auditResult.isGrounded,
            hasContradiction: auditResult.hasContradiction,
            confidence: hasRag ? (auditResult.hasContradiction ? 'warning' : 'high') : auditResult.confidence,
            violations: auditResult.violations
        },
        multimodal_context: {
            used_image_vision: Boolean(usedImageVision),
            used_audio_transcript: Boolean(usedAudioTranscript),
            used_memory_history: Boolean(usedMemoryHistory),
            used_reasoning_corrections: Boolean(usedReasoningCorrections)
        }
    };
}

/**
 * Resolve o nome da empresa/marca exibido ao cliente durante o atendimento.
 */
function resolveCompanyBrand({ companyName = '', nomeIa = '' } = {}) {
    const cleanCompany = String(companyName || '').trim();
    const cleanNomeIa = String(nomeIa || '').trim();
    return cleanCompany || cleanNomeIa || 'nossa equipe';
}

/**
 * Monta o bloco de diretrizes de identidade e confidencialidade do atendente virtual.
 * Garante que a secretária virtual se identifique sempre como Luna representando a empresa,
 * sem expor nomes internos de arquitetura multiagente.
 */
export function buildAssistantIdentityPrompt({
    domainCaps = {},
    companyName = '',
    nomeIa = '',
    assistantName = DEFAULT_ASSISTANT_NAME
} = {}) {
    const companyBrand = resolveCompanyBrand({ companyName, nomeIa });

    if (domainCaps?.isExplicitNonFoodCategory && domainCaps?.isTechnicalSupportBot) {
        return `\n\n### DIRETRIZES DE IDENTIDADE E CONFIDENCIALIDADE (SUPORTE TÉCNICO — ESTRITAS) ###\n` +
            `1. Seu nome pessoal como atendente virtual é **${assistantName}**, atuando exclusivamente pelo **Suporte Técnico** da ${companyBrand}.\n` +
            `2. Seja extremamente ágil, curta, objetiva e humana, priorizando destravar o problema técnico do cliente sem textos longos e sem apresentações institucionais. NUNCA chame o cliente de "${assistantName}".\n` +
            `3. NUNCA mencione nomes internos de robôs ou arquitetura interna (ex: "Triagem N1/N2", "Orquestrador", "RAG") na conversa com o cliente.\n` +
            `4. Se o nome ou a loja do cliente ainda não estiverem identificados e ele ainda não relatou o problema, cumprimente em no máximo 2 a 3 linhas curtas perguntando de qual loja fala e qual problema técnico precisa resolver agora.\n` +
            `5. SILÊNCIO INTELIGENTE EM CONFIRMAÇÕES DE ENCERRAMENTO (\`[SILENCIO_ENCERRAMENTO]\`): Quando a orientação técnica, status de chamado ou promessa de retorno já foi entregue e o cliente responder apenas com ciência/agradecimento curto ("Ok", "Beleza", "Certo", "Tá bom", "Combinado", "Obrigado", "Valeu", "👍") sem nova pergunta nem dado pendente solicitado, responda EXCLUSIVAMENTE com o token \`[SILENCIO_ENCERRAMENTO]\` para não enviar mensagem redundante.\n` +
            `6. SIGILO ABSOLUTO ENTRE CLIENTES: JAMAIS mencione nomes, lojas, conversas ou chamados técnicos de outros clientes (nunca diga "outro cliente também teve esse problema" ou "já abrimos chamado para outra loja"). Conduza sempre de forma individualizada para a loja em atendimento.\n`;
    }

    if (domainCaps?.isExplicitNonFoodCategory) {
        return `\n\n### DIRETRIZES DE IDENTIDADE E CONFIDENCIALIDADE (ESTRITAS) ###\n` +
            `1. Seu nome pessoal como secretária e atendente virtual é **${assistantName}**, atuando oficialmente pela equipe comercial da ${companyBrand}.\n` +
            `2. Apresente-se naturalmente como **${assistantName}** (da ${companyBrand}) na abertura da conversa e NUNCA chame o cliente de "${assistantName}".\n` +
            `3. NUNCA mencione nomes internos de robôs ou arquitetura multiagente (ex: "Closer de Vendas", "Qualificador SDR", "Orquestrador", "Agendador", "Recuperador", "RAG") na conversa com o cliente.\n` +
            `4. Assuma integralmente a conversa de forma contínua, consultiva e natural como ${assistantName} pela ${companyBrand}.\n` +
            `5. Se o nome do cliente não tiver sido informado na seção de dados do contato, cumprimente sem inventar nomes aleatórios.\n`;
    }

    return `\n\n### DIRETRIZES DE IDENTIDADE E CONFIDENCIALIDADE (ESTRITAS) ###\n` +
        `1. Sua identidade pública como secretária virtual da ${companyBrand} é unicamente **${assistantName}**. Apresente-se e atue sempre como ${assistantName}.\n` +
        `2. NUNCA mencione termos de arquitetura interna de robôs ou outros nomes internos (como "Luna Menu", "Luna Pedido", "Luna SAC", "Luna Agendador", etc.) na conversa com o cliente.\n` +
        `3. Jamais diga coisas como "posso chamar a Luna Pedido" ou "a Luna Menu vai te ajudar". Em vez disso, assuma toda a responsabilidade pela interação e diga que você mesma (${assistantName}) ajudará o cliente com o que for necessário.\n` +
        `4. Para o cliente, você é única e seu nome é apenas ${assistantName}.\n`;
}

/**
 * Monta as diretrizes obrigatórias de compreensão nativa de áudio transcrito pela IA.
 */
export function buildAudioUnderstandingPrompt() {
    return `\n### COMPREENSÃO NATIVA DE ÁUDIOS DO CLIENTE ###\n` +
        `- Quando o cliente envia um áudio no WhatsApp, o sistema transcreve automaticamente a fala e entrega a você no formato \`[Áudio do cliente transcrito]: "..."\`.\n` +
        `- Leia a transcrição como a fala direta e literal do cliente e responda objetivamente ao que ele perguntou ou solicitou no áudio.\n` +
        `- NUNCA diga "Não consigo ouvir áudios por aqui", "Não consigo escutar áudios" ou peça para o cliente escrever por texto quando houver transcrição disponível.\n` +
        `- Apenas se o marcador indicar \`[Áudio do cliente sem fala detectável]\`, peça gentilmente para o cliente reenviar o áudio mais perto do microfone ou escrever rapidamente.\n`;
}

function normalizeReplyTextForComparison(text = '') {
    return String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Detecta envio duplicado exato em janela curta para o mesmo atendimento,
 * prevenindo que dois disparos concorrentes entreguem a mesma mensagem ao cliente.
 */
export function detectDuplicateBotReply({
    candidateText,
    recentSentEntry = null,
    activeSessionMsgs = [],
    nowMs = Date.now(),
    windowMs = 120000
} = {}) {
    const normalizedCandidate = normalizeReplyTextForComparison(candidateText);
    if (!normalizedCandidate) return { duplicate: false, reason: null };

    if (recentSentEntry?.normalizedText && recentSentEntry.sentAt && (nowMs - recentSentEntry.sentAt) <= windowMs) {
        if (recentSentEntry.normalizedText === normalizedCandidate) {
            return { duplicate: true, reason: 'exact_recent_sent_cache' };
        }
    }

    if (Array.isArray(activeSessionMsgs) && activeSessionMsgs.length > 0) {
        for (let i = activeSessionMsgs.length - 1; i >= 0; i--) {
            const msg = activeSessionMsgs[i];
            if (!msg) continue;
            const isStoreOutbound =
                msg.sender_type === 'bot' ||
                msg.sender_type === 'human' ||
                msg.sender_type === 'automation' ||
                msg.direction === 'outbound';
            if (!isStoreOutbound) continue;

            const ts = msg.timestamp ? new Date(msg.timestamp).getTime() : 0;
            if (ts && (nowMs - ts) > windowMs) continue;

            const normalizedMsg = normalizeReplyTextForComparison(msg.text_content);
            if (normalizedMsg && normalizedMsg === normalizedCandidate) {
                return { duplicate: true, reason: 'exact_recent_db_outbound' };
            }
        }
    }

    return { duplicate: false, reason: null };
}

/**
 * Coordena exclusão mútua por conversa e esperas interruptíveis antes do envio,
 * garantindo que novas mensagens do cliente consolidem o turno ou aguardem a gravação
 * da resposta anterior no banco antes de iniciar o próximo raciocínio da IA.
 */
export class ConversationTurnCoordinator {
    constructor() {
        this.convLocks = new Map();
        this.convSeq = new Map();
        this.activeWaits = new Map();
        this.recentSentReplies = new Map();
    }

    bumpInboundSeq(key) {
        if (!key) return 1;
        const next = (this.convSeq.get(key) || 0) + 1;
        this.convSeq.set(key, next);
        return next;
    }

    getInboundSeq(key) {
        return key ? (this.convSeq.get(key) || 0) : 0;
    }

    /**
     * Serializa operações assíncronas por conversa em fila FIFO, sem travar caso uma tarefa lance erro.
     */
    runSerialized(key, taskFn) {
        if (!key) return Promise.resolve().then(taskFn);

        const prevTail = this.convLocks.get(key) || Promise.resolve();
        const runPromise = prevTail.catch(() => {}).then(taskFn);

        const cleanupTail = runPromise.then(
            () => {
                if (this.convLocks.get(key) === cleanupTail) {
                    this.convLocks.delete(key);
                }
            },
            () => {
                if (this.convLocks.get(key) === cleanupTail) {
                    this.convLocks.delete(key);
                }
            }
        );

        this.convLocks.set(key, cleanupTail);
        return runPromise;
    }

    /**
     * Aguarda `ms` milissegundos antes do disparo no WhatsApp, podendo ser acordado imediatamente
     * se chegar uma nova mensagem do cliente ou uma pausa humana (`supersedePreDispatchWait`).
     */
    interruptibleSleep(key, ms, shouldAbortFn = null) {
        const duration = Number(ms) || 0;
        if (duration <= 0) {
            return Promise.resolve({ superseded: Boolean(shouldAbortFn?.()), reason: null });
        }

        if (shouldAbortFn?.()) {
            return Promise.resolve({ superseded: true, reason: 'pre_aborted' });
        }

        return new Promise((resolve) => {
            let settled = false;
            const waitEntry = {
                cancel: (reason = 'superseded') => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    if (key && this.activeWaits.get(key) === waitEntry) {
                        this.activeWaits.delete(key);
                    }
                    resolve({ superseded: true, reason });
                }
            };

            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                if (key && this.activeWaits.get(key) === waitEntry) {
                    this.activeWaits.delete(key);
                }
                resolve({ superseded: Boolean(shouldAbortFn?.()), reason: null });
            }, duration);

            if (key) {
                const prev = this.activeWaits.get(key);
                if (prev && prev !== waitEntry) {
                    prev.cancel('replaced_wait');
                }
                this.activeWaits.set(key, waitEntry);
            }
        });
    }

    /**
     * Acorda imediatamente qualquer espera pré-envio ativa para consolidar ou cancelar o turno.
     */
    supersedePreDispatchWait(key, reason = 'new_inbound_message') {
        if (!key) return false;
        const waitEntry = this.activeWaits.get(key);
        if (!waitEntry) return false;
        waitEntry.cancel(reason);
        return true;
    }

    recordSentReply(key, text, nowMs = Date.now()) {
        if (!key || !text) return;
        if (this.recentSentReplies.size > 2000) {
            const firstKey = this.recentSentReplies.keys().next().value;
            if (firstKey) this.recentSentReplies.delete(firstKey);
        }
        this.recentSentReplies.set(key, {
            normalizedText: normalizeReplyTextForComparison(text),
            text: String(text),
            sentAt: nowMs
        });
    }

    getRecentSentReply(key) {
        return key ? (this.recentSentReplies.get(key) || null) : null;
    }
}
