import { GoogleGenerativeAI } from '@google/generative-ai';
import { supabase as defaultSupabase } from '../supabase.js';
import {
    resolveServerOrTenantGeminiKey as defaultResolveKey,
    decryptGeminiKey as defaultDecryptKey
} from '../utils/geminiVault.js';

const PLAN_RESPONSE_SCHEMA = {
    type: 'object',
    properties: {
        title: {
            type: 'string',
            description: "Título conciso, técnico e profissional do card de correção (ex: '[Sistema / Correção Crítica] Resolução de Loop de Lock no SessionManager e Estabilização Baileys')."
        },
        category: {
            type: 'string',
            description: "Categoria do card: 'Correção', 'Backend / API', 'Sistema / SaaS', 'Chat' ou 'Integração'."
        },
        priority: {
            type: 'integer',
            description: "Prioridade: 1 (Baixa), 2 (Média) ou 3 (Alta/Crítica se houver erros de conexão, loops de lock ou exceções de servidor)."
        },
        tags: {
            type: 'array',
            description: "Lista de 4 a 6 tags técnicas em maiúsculas (ex: ['BACKEND', 'NODE.JS', 'SESSION-MANAGER', 'CONCORRENCIA', 'IA-PLANO', 'DEVLOGGER']).",
            items: { type: 'string' }
        },
        summary: {
            type: 'string',
            description: "Resumo executivo de 2 a 3 linhas com o diagnóstico consolidado das falhas e a solução definitiva recomendada."
        },
        suggested_stage_label: {
            type: 'string',
            description: "Coluna de destino no Kanban (deve ser 'Em Análise')."
        },
        technical_plan: {
            type: 'string',
            description: "Plano técnico completo em Markdown com seções detalhadas: 🚨 Diagnóstico & Causa Raiz, 🎯 Objetivo da Correção, 🛠️ Arquivos & Modificações Necessárias, 🧪 Critérios de Aceite & Testes, e 📜 Extrato Chave dos Logs."
        }
    },
    required: ['title', 'category', 'priority', 'tags', 'summary', 'suggested_stage_label', 'technical_plan']
};

function sanitizeLogsForPrompt(list, maxCount = 40) {
    if (!list || !Array.isArray(list)) return [];
    return list.slice(0, maxCount).map((item) => {
        if (typeof item === 'string') return item;
        if (item.type === 'gastrofood_api') {
            const action = item.action || 'API Gastrofood';
            const method = item.method || 'POST';
            const url = item.url ? ` (${item.url})` : '';
            const status = item.status ? ` - Status: ${item.status}` : '';
            const dir = item.direction ? ` [${item.direction.toUpperCase()}]` : '';
            const err = item.error ? ` | Erro: ${typeof item.error === 'object' ? JSON.stringify(item.error).substring(0, 250) : item.error}` : '';
            const resp = item.response ? ` | Retorno: ${typeof item.response === 'object' ? JSON.stringify(item.response).substring(0, 250) : item.response}` : '';
            return `[GASTROFOOD_API]${dir} ${action} - ${method}${url}${status}${err}${resp}`;
        }
        const type = item.type || item.level || 'log';
        const src = item.source || item.type || 'App';
        const msg = item.message || item.error || '';
        const dt = item.details ? JSON.stringify(item.details).substring(0, 300) : '';
        return `[${type.toUpperCase()}] (${src}): ${msg}${dt ? ` | Detalhes: ${dt}` : ''}`;
    });
}

function buildHeuristicPlan({ consoleLogs = [], serverErrors = [], gastrofoodLogs = [], astsErrors = [], userNotes = '', warnMessage = '' }) {
    const allErrors = [
        ...serverErrors.map((e) => ({ msg: typeof e === 'object' ? (e.message || JSON.stringify(e)) : String(e), src: e.source || 'Servidor Node.js' })),
        ...consoleLogs.map((l) => ({ msg: typeof l === 'object' ? (l.message || JSON.stringify(l)) : String(l), src: l.source || 'Console Frontend' })),
        ...(gastrofoodLogs || []).map((g) => ({ msg: typeof g === 'object' ? (g.error || g.action || JSON.stringify(g)) : String(g), src: 'Gastrofood API' })),
        ...(astsErrors || []).map((a) => ({ msg: typeof a === 'object' ? (a.message || JSON.stringify(a)) : String(a), src: 'Auditoria ASTS' }))
    ];

    const hasBaileysError = allErrors.some((e) => /baileys|socket|disconnect|qr|session|connection lost|restart required/i.test(e.msg));
    const hasGeminiError = allErrors.some((e) => /(gemini|generativelanguage|google-ai|googleai|gemini.*circuitbreaker)/i.test(e.msg) && !/supabase.*circuitbreaker/i.test(e.msg));
    const hasGastrofoodError = (gastrofoodLogs && gastrofoodLogs.some((g) => g.direction === 'error' || String(g.status || '').includes('FAILED') || (typeof g.status === 'number' && g.status >= 400) || g.error)) || allErrors.some((e) => /gastrofood.*(erro|falha|error|fail|timeout|500|502|503)/i.test(e.msg));
    const hasDbError = allErrors.some((e) => /supabase|postgres|pgrst|database|foreign key|constraint|null value|BatchProcessor.*violates/i.test(e.msg));
    const hasNetworkError = allErrors.some((e) => /failed to fetch|econnreset|etimedout|networkerror/i.test(e.msg));

    let category = 'Correção';
    let priority = 2;
    let title = '[Diagnóstico de Sistema] Estabilização e Resiliência Operacional';
    const tags = ['SISTEMA', 'DEVLOGGER', 'DIAGNOSTICO-HEURISTICO', 'IA-PLANO'];

    if (hasDbError && allErrors.some((e) => /foreign key|constraint|BatchProcessor.*violates/i.test(e.msg))) {
        title = '[Banco de Dados] Resolução de Integridade Referencial e Violação de Chaves Estrangeiras';
        tags.push('SUPABASE', 'POSTGRES', 'DATABASE', 'FOREIGN-KEY');
        category = 'Backend / API';
        priority = 3;
    } else if (hasBaileysError) {
        title = '[WhatsApp Engine] Estabilização de Conexão Baileys e Gestão de Sockets';
        tags.push('BAILEYS', 'WHATSAPP', 'SOCKET');
        category = 'Chat';
        priority = 3;
    } else if (hasDbError) {
        title = '[Banco de Dados] Resolução de Erros de Consulta e Sincronização Supabase';
        tags.push('SUPABASE', 'POSTGRES', 'DATABASE');
        category = 'Backend / API';
        priority = 3;
    } else if (hasGastrofoodError) {
        title = '[Integração Gastrofood] Tratamento de Falhas e Resiliência em Chamadas de API';
        tags.push('GASTROFOOD', 'INTEGRACAO', 'RESILIENCIA');
        category = 'Integração';
        priority = 2;
    } else if (hasGeminiError) {
        title = '[IA / Automação] Resolução de Credenciais Gemini e Proteção contra CircuitBreaker';
        tags.push('GEMINI-AI', 'CREDENCIAIS', 'CIRCUIT-BREAKER');
        category = 'Backend / API';
        priority = 2;
    } else if (hasNetworkError) {
        title = '[Infraestrutura / Rede] Tratamento de Oscilação de Rede e Resiliência de Conexão';
        tags.push('REDE', 'RESILIENCIA', 'INFRA');
        category = 'Sistema / SaaS';
        priority = 1;
    }

    const sampleErrors = allErrors.slice(0, 8).map((e) => `- \`[${e.src}]\` ${e.msg.substring(0, 180)}`).join('\n') || '- Nenhum erro crítico isolado capturado; eventos de rotina arquivados.';
    const summaryText = `Diagnóstico técnico consolidado a partir de ${allErrors.length} evento(s) capturado(s). ${warnMessage || 'Plano de contingência SRE formulado com base nas assinaturas de log identificadas.'}`;

    return {
        title,
        category,
        priority,
        tags,
        summary: summaryText,
        suggested_stage_label: 'Em Análise',
        technical_plan: `### 🚨 Diagnóstico & Causa Raiz dos Erros Identificados
${summaryText}
${warnMessage ? `\n> [!NOTE]\n> **Status da Integração IA**: ${warnMessage}` : ''}

### 🎯 Objetivo da Correção
- Estabilizar os serviços operacionais e eliminar ruídos repetitivos no Antigravity DevLogger.
- Garantir a tolerância a falhas com fallbacks graciosos e preservação dos canais de atendimento.
${userNotes ? `\n### 📝 Observações Adicionais do Desenvolvedor\n${userNotes}` : ''}

### 🛠️ Arquivos & Modificações Recomendadas
- \`server/src/api-gateway/index.js\` - Resiliência de rotas, tokens e tratamento defensivo.
- \`server/src/automation-worker/agent.js\` - Proteção contra retries em cascata e rate-limit de alertas.
- \`src/services/geminiService.ts\` - Gestão do modelo e contingência de atendimento.

### 🧪 Critérios de Aceite & Validação
1. Ausência de logs repetitivos com nível error ou warn no DevLogger.
2. Tratamento defensivo em todas as requisições assíncronas e fallbacks graciosos.
3. Criação fluida de cards no CRM Kanban com categorização fiel aos logs.

### 📜 Extrato Relevante dos Logs Analisados
${sampleErrors}`,
        analyzed_count: {
            console: consoleLogs?.length || 0,
            server: serverErrors?.length || 0,
            gastrofood: gastrofoodLogs?.length || 0,
            asts: astsErrors?.length || 0
        }
    };
}

function buildPromptParts({ consoleLogs = [], serverErrors = [], gastrofoodLogs = [], astsErrors = [], screenshotBase64 = null, userNotes = '', attachedImages = [], boardName = 'Desenvolvimento & Roadmap' }) {
    const sanitizedConsole = sanitizeLogsForPrompt(consoleLogs, 40);
    const sanitizedServer = sanitizeLogsForPrompt(serverErrors, 40);
    const sanitizedGastrofood = sanitizeLogsForPrompt(gastrofoodLogs, 25);
    const sanitizedAsts = sanitizeLogsForPrompt(astsErrors, 25);

    const promptText = `Você é um Engenheiro de Software Sênior Staff / SRE & Arquiteto de Sistemas Fullstack com 25+ anos de experiência, especializado em NodeJS, React/Vite, Supabase Postgres, Baileys WhatsApp Engine e APIs REST.

Sua tarefa é analisar PROFUNDAMENTE e SEM SUPERFICIALIDADE todo o conjunto de logs de diagnóstico, contadores e erros capturados no Antigravity DevLogger e no Servidor Node.js.

Quadro Kanban de Destino: ${boardName}
Coluna Destino Obrigatória: 'Em Análise'

${userNotes ? `=== OBSERVAÇÕES E CONTEXTO ADICIONAL DO DESENVOLVEDOR ===\n${userNotes}\n` : ''}

=== LOGS DO SERVIDOR NODE.JS (${serverErrors.length} capturados) ===
${sanitizedServer.length > 0 ? sanitizedServer.join('\n') : 'Nenhum erro direto do servidor Node.'}

=== LOGS DO CONSOLE / DEVLOGGER FRONTEND (${consoleLogs.length} capturados) ===
${sanitizedConsole.length > 0 ? sanitizedConsole.join('\n') : 'Nenhum erro de console.'}

=== LOGS DE API GASTROFOOD / INTEGRAÇÕES (${gastrofoodLogs.length} capturados) ===
${sanitizedGastrofood.length > 0 ? sanitizedGastrofood.join('\n') : 'Nenhuma falha Gastrofood.'}

=== AUDITORIA ASTS (${astsErrors.length} capturados) ===
${sanitizedAsts.length > 0 ? sanitizedAsts.join('\n') : 'Nenhuma anomalia ASTS.'}

DIRETRIZES TÉCNICAS:
1. Se houver falhas de conexão Baileys, analise o estado do socket e re-autenticação.
2. Se houver logs Gastrofood, foque em performance, resiliência e caching inteligente.
3. Se houver observações adicionais fornecidas pelo desenvolvedor, incorpore-as integralmente nos objetivos e critérios de aceite.
4. Estruture o "technical_plan" em Markdown contendo:
   - 🚨 **Diagnóstico e Causa Raiz dos Erros Identificados**
   - 🎯 **Objetivo da Correção**
   - 🛠️ **Arquivos & Modificações Necessárias**
   - 🧪 **Critérios de Aceite & Validação**
   - 📜 **Extrato Relevante dos Logs Analisados**
`;

    const promptParts = [promptText];
    if (screenshotBase64) {
        promptParts.push({
            inlineData: {
                mimeType: 'image/jpeg',
                data: String(screenshotBase64).replace(/^data:image\/[a-z]+;base64,/, '')
            }
        });
    }

    if (Array.isArray(attachedImages)) {
        for (const img of attachedImages) {
            if (typeof img === 'string' && img.startsWith('data:image')) {
                const match = img.match(/^data:(image\/[a-z]+);base64,(.+)$/);
                if (match) {
                    promptParts.push({
                        inlineData: {
                            mimeType: match[1],
                            data: match[2]
                        }
                    });
                }
            }
        }
    }

    return promptParts;
}

async function generatePlanWithKey({ apiKey, promptParts }) {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
        model: 'gemini-2.5-flash',
        generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: PLAN_RESPONSE_SCHEMA
        }
    });
    const result = await model.generateContent(promptParts);
    const responseText = result.response.text().trim();
    const cleaned = responseText.replace(/```json/gi, '').replace(/```/g, '').trim();
    return JSON.parse(cleaned);
}

/**
 * Handler da rota `/v1/ai/analyze-logs`.
 * Resolve tenant_id de body/headers e mantém promptParts/apiKey no escopo externo ao catch.
 */
export function createAnalyzeLogsHandler({
    supabase = defaultSupabase,
    resolveKeyFn = defaultResolveKey,
    decryptKeyFn = defaultDecryptKey,
    generatePlanFn = null
} = {}) {
    const runGenerate = generatePlanFn || generatePlanWithKey;

    return async (req, res) => {
        const body = req.body || {};
        const {
            consoleLogs = [],
            serverErrors = [],
            gastrofoodLogs = [],
            astsErrors = [],
            screenshotBase64,
            userNotes,
            attachedImages = [],
            boardName = 'Desenvolvimento & Roadmap',
            geminiApiKey
        } = body;
        const tenantId = body.tenant_id || body.tenantId || req.headers?.['x-tenant-id'] || null;

        let resolvedApiKey = '';
        let promptParts = [];

        const buildSuccessResponse = (parsedPlan) => ({
            success: true,
            plan: {
                ...parsedPlan,
                suggested_stage_label: 'Em Análise',
                analyzed_count: {
                    console: consoleLogs.length,
                    server: serverErrors.length,
                    gastrofood: gastrofoodLogs.length,
                    asts: astsErrors.length
                }
            }
        });

        try {
            const rawKey = geminiApiKey || req.headers?.['x-gemini-api-key'];
            resolvedApiKey = await resolveKeyFn(supabase, tenantId, rawKey);

            if (!resolvedApiKey || resolvedApiKey.length < 20) {
                console.info('[API Gateway] Chave Gemini ausente ou muito curta. Utilizando síntese heurística especializada.');
                return res.json({
                    success: true,
                    isHeuristicFallback: true,
                    warning: 'Chave do Gemini ausente ou não configurada. Foi aplicado o diagnóstico heurístico resiliente.',
                    plan: buildHeuristicPlan({
                        consoleLogs,
                        serverErrors,
                        gastrofoodLogs,
                        astsErrors,
                        userNotes,
                        warnMessage: 'Para síntese neural completa, configure uma chave oficial no Google AI Studio (iniciada por AQ.... ou AIzaSy...). O card foi formulado com base nos logs reais capturados.'
                    })
                });
            }

            promptParts = buildPromptParts({
                consoleLogs,
                serverErrors,
                gastrofoodLogs,
                astsErrors,
                screenshotBase64,
                userNotes,
                attachedImages,
                boardName
            });

            const parsedPlan = await runGenerate({ apiKey: resolvedApiKey, promptParts });
            return res.json(buildSuccessResponse(parsedPlan));
        } catch (err) {
            console.error('[API Gateway] Erro na análise de logs com IA:', err?.message || err);
            const errMsg = err?.message || String(err);
            const isAuthError = errMsg.includes('401') || errMsg.includes('Unauthorized') || errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || errMsg.includes('UNAUTHENTICATED');
            const serverGlobalKey = decryptKeyFn(process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '');

            if (isAuthError && serverGlobalKey && serverGlobalKey !== resolvedApiKey && serverGlobalKey.length >= 20) {
                try {
                    console.info('[API Gateway] Chave informada falhou por autenticação (401). Tentando com a chave global oficial do servidor...');
                    if (promptParts.length === 0) {
                        promptParts = buildPromptParts({
                            consoleLogs,
                            serverErrors,
                            gastrofoodLogs,
                            astsErrors,
                            screenshotBase64,
                            userNotes,
                            attachedImages,
                            boardName
                        });
                    }
                    const parsedPlan = await runGenerate({ apiKey: serverGlobalKey, promptParts });
                    return res.json(buildSuccessResponse(parsedPlan));
                } catch (fallbackErr) {
                    console.warn('[API Gateway] Fallback da chave global também falhou. Acionando síntese heurística:', fallbackErr?.message);
                }
            }

            return res.json({
                success: true,
                isHeuristicFallback: true,
                plan: buildHeuristicPlan({
                    consoleLogs,
                    serverErrors,
                    gastrofoodLogs,
                    astsErrors,
                    userNotes,
                    warnMessage: `A API do Google Gemini retornou erro (${err?.message || 'Falha de comunicação'}). Card gerado com segurança.`
                })
            });
        }
    };
}
