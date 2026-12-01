const DEFAULT_ASSISTANT_NAME = 'Luna';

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
            const isBot = msg.sender_type === 'bot' || msg.direction === 'outbound';
            if (!isBot) continue;

            const ts = msg.timestamp ? new Date(msg.timestamp).getTime() : 0;
            if (ts && (nowMs - ts) > windowMs) break;

            const normalizedMsg = normalizeReplyTextForComparison(msg.text_content);
            if (normalizedMsg && normalizedMsg === normalizedCandidate) {
                return { duplicate: true, reason: 'exact_recent_db_outbound' };
            }
            break;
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
