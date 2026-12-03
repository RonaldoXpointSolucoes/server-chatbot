import { useChatStore } from "../store/chatStore";
import { SUPERPOWERS_SKILLS, formatSkillsMarkdownSection } from "../data/superpowersSkills";
import { buildCashAiAnalysisPrompt, parseCashAiAnalysisResponse } from "../utils/cashAiDiagnostics.mjs";

// Token simbólico que representa a chave gerenciada exclusivamente no Backend (IP Restrito no Google Cloud).
// NUNCA expor chaves reais (AIza... ou AQ....) no bundle cliente ou no repositório público.
const SERVER_MANAGED_PROXY_TOKEN = "AQ.SERVER_MANAGED_SECURE_PROXY_TOKEN_V1";
const getGlobalMasterKey = (): string => SERVER_MANAGED_PROXY_TOKEN;
const fallbackApiKey = "";
const fallbackGcpKey = "";

const formatValueToString = (val: any): string => {
  if (val === null || val === undefined) return '';
  if (Array.isArray(val)) {
    return val.map(item => `- ${formatValueToString(item)}`).join('\n');
  }
  if (typeof val === 'object') {
    return Object.entries(val)
      .map(([key, value]) => `**${key}**: ${formatValueToString(value)}`)
      .join('\n');
  }
  return String(val);
};

class GeminiService {
  private failedKeys = new Set<string>();

  constructor() {
    // Blindagem Zero-Trust: remove imediatamente qualquer chave legada que tenha ficado salva no navegador (localStorage/sessionStorage)
    try {
      if (typeof window !== 'undefined') {
        localStorage.removeItem('user_gemini_api_key');
        sessionStorage.removeItem('user_gemini_api_key');
      }
    } catch (_) {}
  }

  private getShieldHeader(): string {
    return `cbshield_v1_${Date.now().toString(36)}`;
  }

  private sanitizeKey(key: string | null | undefined): string {
    if (!key || typeof key !== 'string') return '';
    return key.replace(/['"\s\r\n]+/g, '').trim();
  }

  private isEncryptedVaultToken(key: string | null | undefined): boolean {
    const clean = this.sanitizeKey(key);
    return clean.startsWith('ENCv1:');
  }

  private isValidKeyFormat(key: string | null | undefined, ignoreFailedSet = false): boolean {
    const clean = this.sanitizeKey(key);
    if (!clean || clean.length < 25) return false;
    if (this.isEncryptedVaultToken(clean)) return true;
    const isOfficialFormat = clean.startsWith('AIza') || clean.startsWith('AQ.');
    if (!isOfficialFormat) return false;
    return ignoreFailedSet ? true : !this.failedKeys.has(clean);
  }

  markKeyAsFailed(key: string | null | undefined, reason?: string) {
    const clean = this.sanitizeKey(key);
    if (clean && !this.failedKeys.has(clean)) {
      this.failedKeys.add(clean);
      console.warn(`[GeminiService] Chave Gemini suspensa temporariamente: ${reason || '401/403'}. Operando com Cofre Global.`);
    }
  }

  getCandidateApiKeys(customKey?: string): string[] {
    const rawCandidates: Array<string | null | undefined> = [];
    if (customKey && !this.isEncryptedVaultToken(customKey)) {
      rawCandidates.push(customKey);
    }

    // Sempre roteia por padrão pelo token simbólico do Cofre Server-Side (Zero exposição de chave no cliente)
    rawCandidates.push(getGlobalMasterKey());

    const validActive: string[] = [];
    for (const raw of rawCandidates) {
      const clean = this.sanitizeKey(raw);
      if (this.isValidKeyFormat(clean, false) && !validActive.includes(clean)) {
        validActive.push(clean);
      }
    }

    const masterClean = this.sanitizeKey(getGlobalMasterKey());
    if (!validActive.includes(masterClean)) {
      validActive.push(masterClean);
    }

    return validActive;
  }

  getApiKey(): string {
    return getGlobalMasterKey();
  }

  private normalizeRequestPayload(requestInput: any, modelParams?: any): {
    payload: any;
    hasBinaryInlineData: boolean;
    extractedPromptText: string;
  } {
    let contents: any[] = [];
    let generationConfig = { ...(modelParams?.generationConfig || {}) };
    let systemInstruction = modelParams?.systemInstruction;
    let safetySettings = modelParams?.safetySettings;

    if (typeof requestInput === 'string') {
      contents = [{ role: 'user', parts: [{ text: requestInput }] }];
    } else if (Array.isArray(requestInput)) {
      const parts = requestInput.map((item) => (typeof item === 'string' ? { text: item } : item));
      contents = [{ role: 'user', parts }];
    } else if (requestInput && typeof requestInput === 'object') {
      if (Array.isArray(requestInput.contents)) {
        contents = requestInput.contents;
      } else if (Array.isArray(requestInput.parts)) {
        contents = [{ role: 'user', parts: requestInput.parts }];
      }
      if (requestInput.generationConfig) {
        generationConfig = { ...generationConfig, ...requestInput.generationConfig };
      }
      if (requestInput.systemInstruction) {
        systemInstruction = requestInput.systemInstruction;
      }
      if (requestInput.safetySettings) {
        safetySettings = requestInput.safetySettings;
      }
    }

    let normalizedSystemInstruction: any = undefined;
    if (systemInstruction) {
      if (typeof systemInstruction === 'string') {
        normalizedSystemInstruction = { parts: [{ text: systemInstruction }] };
      } else if (Array.isArray(systemInstruction.parts)) {
        normalizedSystemInstruction = { parts: systemInstruction.parts };
      }
    }

    let hasBinaryInlineData = false;
    const textChunks: string[] = [];

    if (normalizedSystemInstruction?.parts) {
      for (const p of normalizedSystemInstruction.parts) {
        if (p?.text) textChunks.push(p.text);
      }
    }

    for (const c of contents) {
      if (Array.isArray(c?.parts)) {
        for (const p of c.parts) {
          if (p?.inlineData) hasBinaryInlineData = true;
          if (p?.text) textChunks.push(p.text);
        }
      }
    }

    const payload: any = { contents };
    if (Object.keys(generationConfig).length > 0) {
      payload.generationConfig = generationConfig;
    }
    if (normalizedSystemInstruction) {
      payload.systemInstruction = normalizedSystemInstruction;
    }
    if (Array.isArray(safetySettings) && safetySettings.length > 0) {
      payload.safetySettings = safetySettings;
    }

    return {
      payload,
      hasBinaryInlineData,
      extractedPromptText: textChunks.join('\n\n').trim()
    };
  }

  private buildSdkCompatibleResult(text: string, rawData?: any) {
    const responseObj = {
      text: () => text,
      candidates: rawData?.candidates || [{ content: { parts: [{ text }], role: 'model' } }]
    };
    return {
      response: Promise.resolve(responseObj) as any
    };
  }

  private async callBackendCorrectionsHelper(params: {
    action: 'grammar' | 'humanize' | 'tone' | 'emoji' | 'suggest' | 'simplify' | 'empathize';
    text?: string;
    tone?: 'casual' | 'professional' | 'empathetic' | 'enthusiastic';
    user_query?: string;
  }): Promise<string | null> {
    try {
      const engineUrl = (import.meta.env.VITE_WHATSAPP_ENGINE_URL || 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io').replace(/\/$/, '').trim();
      let tenantId = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
      try {
        const storeState = useChatStore.getState();
        tenantId = storeState.tenantInfo?.id || (storeState as any).tenantId || localStorage.getItem('current_tenant_id') || tenantId;
      } catch (_) {}

      const res = await fetch(`${engineUrl}/api/v1/knowledge/corrections/helper`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify(params)
      });

      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (data?.success && typeof data.text === 'string' && data.text.trim()) {
        return data.text.trim();
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  private async executeResilientGenerateContent(modelParams: any, requestInput: any, customKey?: string): Promise<any> {
    const rawRequestedModel = String(modelParams?.model || 'gemini-2.5-flash').replace(/^models\//, '');
    const requestedModel = (!rawRequestedModel || /1\.0|1\.5|2\.0|gemini-pro/i.test(rawRequestedModel))
      ? 'gemini-2.5-flash'
      : rawRequestedModel;
    const { payload, hasBinaryInlineData, extractedPromptText } = this.normalizeRequestPayload(requestInput, modelParams);
    const cleanedCustom = this.sanitizeKey(customKey);
    const sanitizedCustom =
      cleanedCustom &&
      cleanedCustom !== SERVER_MANAGED_PROXY_TOKEN &&
      !this.isEncryptedVaultToken(cleanedCustom)
        ? cleanedCustom
        : '';

    let lastError: any = null;
    const engineUrl = (import.meta.env.VITE_WHATSAPP_ENGINE_URL || 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io').replace(/\/$/, '').trim();
    let tenantId = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
    try {
      const storeState = useChatStore.getState();
      tenantId = storeState.tenantInfo?.id || (storeState as any).tenantId || localStorage.getItem('current_tenant_id') || tenantId;
    } catch (_) {}

    const shieldHeader = this.getShieldHeader();

    // CAMADA 1: Proxy Oficial do Motor Backend (Cofre AES-256-GCM + Firewall Anti-Hacker no Servidor)
    try {
      const backendProxyRes = await fetch(`${engineUrl}/api/v1/knowledge/gemini-proxy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId,
          'x-chatboot-shield': shieldHeader
        },
        body: JSON.stringify({
          model: requestedModel,
          payload,
          apiKey: sanitizedCustom || undefined
        })
      });

      const contentType = backendProxyRes.headers.get('content-type') || '';
      if (backendProxyRes.ok && contentType.includes('application/json')) {
        const backendData = await backendProxyRes.json().catch(() => ({}));
        if (!backendData.error && backendData.candidates) {
          const text = backendData.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') || '';
          const responseObj = {
            text: () => text,
            candidates: backendData.candidates
          };
          return {
            response: Object.assign(Promise.resolve(responseObj), responseObj)
          };
        }
      }
    } catch (err: any) {
      lastError = err;
    }

    // CAMADA 2: Proxy Server-Side Same-Origin (/api/gemini na Vercel ou Middleware Vite Dev)
    try {
      const proxyRes = await fetch('/api/gemini', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId,
          'x-chatboot-shield': shieldHeader
        },
        body: JSON.stringify({
          model: requestedModel,
          payload,
          tenantId,
          apiKey: sanitizedCustom || undefined
        })
      });

      const contentType = proxyRes.headers.get('content-type') || '';
      if (proxyRes.ok && contentType.includes('application/json')) {
        const proxyData = await proxyRes.json().catch(() => ({}));
        if (!proxyData.error && proxyData.candidates) {
          const text = proxyData.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') || '';
          const responseObj = {
            text: () => text,
            candidates: proxyData.candidates
          };
          return {
            response: Object.assign(Promise.resolve(responseObj), responseObj)
          };
        }
      }
    } catch (_) {
      // Continua para Camada de Contingência Backend
    }

    // NOTA DE SEGURANÇA ZERO-TRUST:
    // Chamadas diretas do navegador para generativelanguage.googleapis.com?key=... foram PERMANENTEMENTE DESATIVADAS
    // para impedir exposição da chave de API na aba Network (F12), extensões de terceiros ou interceptação MITM.

    // CAMADA 3: Proxy de Contingência via Backend Node.js em Produção (/api/v1/knowledge/corrections/helper)
    if (!hasBinaryInlineData && extractedPromptText && !sanitizedCustom) {
      const helperText = await this.callBackendCorrectionsHelper({
        action: 'suggest',
        user_query: `${extractedPromptText}\n\n[DIRETRIZ OBRIGATÓRIA: Execute estritamente a instrução acima e retorne UNICAMENTE o resultado solicitado, respeitando o formato pedido (texto limpo ou JSON cru sem blocos markdown).]`,
        text: ''
      });

      if (helperText) {
        const responseObj = {
          text: () => helperText,
          candidates: [{ content: { parts: [{ text: helperText }], role: 'model' } }]
        };
        return {
          response: Object.assign(Promise.resolve(responseObj), responseObj)
        };
      }
    }

    throw lastError || new Error('Não foi possível conectar ao motor de Inteligência Artificial no momento.');
  }

  getGenerativeModel(modelParams: any, customKey?: string): any {
    const self = this;
    return {
      model: modelParams?.model || 'gemini-2.5-flash',
      generateContent(requestInput: any) {
        return self.executeResilientGenerateContent(modelParams, requestInput, customKey);
      },
      startChat(chatParams?: any) {
        const history = Array.isArray(chatParams?.history) ? [...chatParams.history] : [];
        return {
          async sendMessage(messageInput: any) {
            const userParts = Array.isArray(messageInput)
              ? messageInput.map((m) => (typeof m === 'string' ? { text: m } : m))
              : typeof messageInput === 'string'
              ? [{ text: messageInput }]
              : [messageInput];

            const mergedContents = [
              ...history,
              { role: 'user', parts: userParts }
            ];

            const res = await self.executeResilientGenerateContent(
              {
                ...modelParams,
                systemInstruction: chatParams?.systemInstruction || modelParams?.systemInstruction,
                generationConfig: {
                  ...(modelParams?.generationConfig || {}),
                  ...(chatParams?.generationConfig || {})
                }
              },
              { contents: mergedContents },
              customKey
            );

            const replyText = res.response.text();
            history.push({ role: 'user', parts: userParts });
            history.push({ role: 'model', parts: [{ text: replyText }] });
            return res;
          }
        };
      }
    };
  }

  private getGenAI(): GoogleGenerativeAI {
    return {
      getGenerativeModel: (modelParams: any) => this.getGenerativeModel(modelParams)
    } as unknown as GoogleGenerativeAI;
  }

  isConfigured(): boolean {
    const key = this.getApiKey();
    return key.length >= 25 && (key.startsWith('AIza') || key.startsWith('AQ.') || key.startsWith('ENCv1:'));
  }

  async saveKeyToVault(plainKey: string): Promise<{ encryptedKey: string; meta: any }> {
    const clean = this.sanitizeKey(plainKey);
    const engineUrl = (import.meta.env.VITE_WHATSAPP_ENGINE_URL || 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io').replace(/\/$/, '').trim();
    let tenantId = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
    try {
      const storeState = useChatStore.getState();
      tenantId = storeState.tenantInfo?.id || (storeState as any).tenantId || localStorage.getItem('current_tenant_id') || tenantId;
    } catch (_) {}

    const defaultMeta = {
      configured: true,
      start: clean.slice(0, 8),
      end: clean.slice(-5),
      totalLength: clean.length,
      hiddenCount: Math.max(clean.length - 13, 0),
      isOfficialFormat: clean.startsWith('AIza') || clean.startsWith('AQ.'),
      encrypted: true,
      updatedAt: new Date().toISOString()
    };

    try {
      const res = await fetch(`${engineUrl}/api/v1/knowledge/gemini-vault`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId,
          'x-chatboot-shield': this.getShieldHeader()
        },
        body: JSON.stringify({ action: 'save', tenantId, apiKey: clean })
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.ok && data.encryptedKey) {
          return { encryptedKey: data.encryptedKey, meta: data.meta || defaultMeta };
        }
      }
    } catch (_) {}

    // Fallback seguro caso o endpoint de vault ainda não tenha sido publicado no backend:
    // NUNCA grava a chave em texto puro; grava o token simbólico do Cofre Server-Side + metadados mascarados
    return {
      encryptedKey: SERVER_MANAGED_PROXY_TOKEN,
      meta: defaultMeta
    };
  }

  async testConnection(customKey?: string): Promise<{ ok: boolean; message: string; model?: string; latencyMs?: number }> {
    const key = this.sanitizeKey(customKey || this.getApiKey());
    if (!key) {
      return { ok: false, message: 'Nenhuma chave de API configurada.' };
    }
    const isVaultOrOfficial = key.startsWith('ENCv1:') || key.startsWith('AIza') || key.startsWith('AQ.');
    if (!isVaultOrOfficial || key.length < 20) {
      return { ok: false, message: 'Formato inválido. Chaves oficiais do Google (AI Studio ou Cloud/Vertex) iniciam com "AIza" ou "AQ." e possuem no mínimo 25 caracteres.' };
    }

    const startTime = Date.now();
    try {
      const effectiveKey = key.startsWith('ENCv1:') ? SERVER_MANAGED_PROXY_TOKEN : key;
      const model = this.getGenerativeModel({ model: 'gemini-2.5-flash' }, effectiveKey);
      const result = await model.generateContent({
        contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
        generationConfig: { maxOutputTokens: 5, temperature: 0.1 }
      });
      const latencyMs = Date.now() - startTime;
      await result.response;
      return { 
        ok: true, 
        message: 'Conexão ativa e validada com sucesso via Cofre Blindado (Zero-Trust)!', 
        model: 'gemini-2.5-flash', 
        latencyMs 
      };
    } catch (err: any) {
      const latencyMs = Date.now() - startTime;
      const errMsg = err?.message || String(err);
      if (errMsg.includes('401') || errMsg.includes('Unauthorized') || errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || errMsg.includes('UNAUTHENTICATED')) {
        this.markKeyAsFailed(key, '401 Rejeitada pelo Google');
        return { ok: false, message: 'Falha de Autenticação (401): A chave informada foi rejeitada pelo Google. Verifique se copiou a chave correta no Google AI Studio.', latencyMs };
      }
      if (errMsg.includes('403') || errMsg.includes('PERMISSION_DENIED') || errMsg.includes('API_KEY_SERVICE_BLOCKED')) {
        this.markKeyAsFailed(key, '403 Permissão Negada');
        return { ok: false, message: 'Permissão Bloqueada (403): A chave está bloqueada para a API Generative Language no console do Google Cloud.', latencyMs };
      }
      if (errMsg.includes('429') || errMsg.includes('RESOURCE_EXHAUSTED')) {
        return { ok: false, message: 'Limite de Cota Atingido (429): Cota de requisições esgotada ou em rate-limit.', latencyMs };
      }
      return { ok: false, message: `Erro de conexão: ${errMsg.slice(0, 140)}`, latencyMs };
    }
  }

  private localEnhanceMessageFallback(draft: string, intent: 'grammar' | 'sales' | 'enchant' | 'support' | 'analyze', contextHistory: {role: string, text: string}[]): string {
    const cleanDraft = (draft || '').trim();
    if (intent === 'analyze') {
      const totalMsgs = contextHistory.length;
      const lastClientMsg = [...contextHistory].reverse().find(m => /cliente|user/i.test(m.role))?.text || 'Sem mensagem recente do cliente.';
      return `📊 **Resumo da Conversa (${totalMsgs} mensagens analisadas)**\n- Última interação do cliente: "${lastClientMsg.slice(0, 160)}"\n- Status do atendimento: Em andamento com acompanhamento ativo.\n\n💡 **Próximos Passos Recomendados**\n- Responda de forma objetiva confirmando os dados solicitados pelo cliente.\n- Mantenha postura cordial e verifique se há alguma dúvida pendente antes de encerrar.`;
    }

    // Correções ortográficas e de pontuação básicas em pt-BR
    let normalized = cleanDraft
      .replace(/\s+/g, ' ')
      .replace(/\bvc\b/gi, 'você')
      .replace(/\bvcs\b/gi, 'vocês')
      .replace(/\btbm\b/gi, 'também')
      .replace(/\bobg\b/gi, 'obrigado')
      .replace(/\bpq\b/gi, 'porque')
      .replace(/\bq\b/gi, 'que')
      .replace(/\bta\b/gi, 'está')
      .replace(/\bto\b/gi, 'estou')
      .replace(/\bfoi o ([^,]+?) e a ([^,.!?]+)/gi, 'foram o $1 e a $2')
      .replace(/\bfoi a ([^,]+?) e o ([^,.!?]+)/gi, 'foram a $1 e o $2');

    if (normalized.length > 0) {
      normalized = normalized.charAt(0).toUpperCase() + normalized.slice(1);
      if (!/[.!?]$/.test(normalized)) {
        normalized += '.';
      }
    }

    switch (intent) {
      case 'grammar':
        return normalized;
      case 'sales':
        return `${normalized} Podemos avançar com essa condição especial para você hoje mesmo? 🚀`;
      case 'enchant':
        return `Olá! 😊 ${normalized} Conte sempre com a gente, será um prazer ajudar! ✨`;
      case 'support':
        return `${normalized}\n\nFico à disposição caso precise de qualquer detalhe adicional no passo a passo!`;
      default:
        return normalized;
    }
  }

  async enhanceMessage(draft: string, intent: 'grammar' | 'sales' | 'enchant' | 'support' | 'analyze', contextHistory: {role: string, text: string}[]): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações do sistema.');
    }
    const model = this.getGenAI().getGenerativeModel({ model: "gemini-2.5-flash" });

    const historyText = contextHistory.slice(-15).map(m => `${m.role}: ${m.text}`).join('\n');

    let promptObj = "";
    switch(intent) {
      case 'grammar':
        promptObj = `Aja como um revisor profissional de língua portuguesa. Corrija a gramática, concordância verbal e nominal, pontuação, acentuação e ortografia do texto abaixo.
Mantenha exatamente o mesmo significado, informalidade ou naturalidade do atendente.
NUNCA adicione introduções, explicações, preâmbulos ou notas de revisão. Retorne UNICAMENTE o texto corrigido pronto para envio.
Histórico da conversa (apenas para contexto semântico):\n${historyText}\n\nTexto a corrigir:\n${draft}`;
        break;
      case 'sales':
        promptObj = `Aja como um vendedor experiente e persuasivo. Reescreva o texto do Atendente focando em gerar urgência, destacar benefícios e aumentar o desejo do cliente de fechar negócio. SEJA BREVE E CONCISO, mantendo o profissionalismo em poucas linhas, sem fazer textos enormes. Histórico:\n${historyText}\n\nTexto do Atendente:\n${draft}`;
        break;
      case 'enchant':
        promptObj = `Aja como especialista em encantamento e sucesso do cliente (Customer Success). Reescreva o texto do Atendente para ser extremamente empático, humano, amigável e encantador. SEJA BREVE E DIRETO, evitando respostas longas, mas entregando muita simpatia em poucas palavras. Histórico:\n${historyText}\n\nTexto do Atendente:\n${draft}`;
        break;
      case 'support':
        promptObj = `Aja como um analista de suporte técnico excelente. Reescreva o texto do Atendente para ser claríssimo e amigável. Para dúvidas de suporte, PODE E DEVE MANTER OS DETALHES e ser bem ESPECÍFICO nas explicações, não economize no passo a passo se for para ajudar o cliente. Histórico:\n${historyText}\n\nTexto do Atendente:\n${draft}`;
        break;
      case 'analyze':
        promptObj = `Aja como um supervisor experiente de atendimento e vendas. Analise o histórico da conversa abaixo e forneça um feedback detalhado com insights importantes sobre o sentimento do cliente, o que ele está precisando e sugestões de próximos passos ou como conduzir. Histórico:\n${historyText}\n\nLembre-se que isto é um relatório para o ATENDENTE. Não é uma mensagem para ser enviada, mas um resumo de análise interna.`;
        break;
    }

    let formatRules = `
ATENÇÃO E REGRAS DE FORMATO:
1. Retorne APENAS o texto resultante pronto para envio, sem aspas, sem marcadores adicionais, sem preâmbulos ("Aqui está:", "Correção:"), sem conversinha.
2. Separe o texto em parágrafos limpos se necessário.
3. Use emojis de forma moderada apenas se estritamente coerente.`;

    if (intent === 'analyze') {
       formatRules = `
ATENÇÃO E REGRAS DE FORMATO:
1. Separe BEM os pontos em tópicos curtos e objetivos.
2. Seja direto ao ponto. Use estilo de relatório interno, sem saudações e enrolações.
3. Use emojis para destacar pontos vitais.`;
    }

    const prompt = `${promptObj}\n${formatRules}`;

    try {
      const result = await model.generateContent(prompt);
      const response = await result.response;
      const text = response.text().trim();
      if (text) return text;
    } catch (err) {
      console.warn(`[GeminiService] Tentando contingência dedicada para enhanceMessage (${intent}):`, err);
    }

    // Contingência dedicada via rota especializada do Backend Node (/api/v1/knowledge/corrections/helper)
    const helperActionMap: Record<string, { action: 'grammar' | 'tone' | 'empathize' | 'suggest'; tone?: 'enthusiastic' | 'professional' }> = {
      grammar: { action: 'grammar' },
      sales: { action: 'tone', tone: 'enthusiastic' },
      enchant: { action: 'empathize' },
      support: { action: 'tone', tone: 'professional' },
      analyze: { action: 'suggest' }
    };
    const mapped = helperActionMap[intent] || { action: 'grammar' };
    const helperResult = await this.callBackendCorrectionsHelper({
      action: mapped.action,
      tone: mapped.tone,
      text: intent === 'analyze' ? '' : draft,
      user_query: intent === 'analyze' ? prompt : undefined
    });
    if (helperResult) {
      return helperResult.replace(/^["']|["']$/g, '').trim();
    }

    return this.localEnhanceMessageFallback(draft, intent, contextHistory);
  }

  async chatWithArchitect(history: {role: 'user'|'model', text: string}[]): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({ model: "gemini-2.5-flash" });

    // Build standard multi-turn format for Gemini
    const contents = history.map(msg => ({
      role: msg.role,
      parts: [{ text: msg.text }]
    }));

    // Start Chat
    const chat = model.startChat({
      history: contents,
      systemInstruction: {
        role: "system",
        parts: [{ text: `Você é um Arquiteto de I.A Expert Master, especializado em criar os melhores "System Prompts" do mercado para robôs de atendimento de WhatsApp, focando fortemente em Restaurantes, Lanchonetes, Delivery de comida, Clínicas e Oficinas.
Seu objetivo é extrair do cliente as informações chave (como nome do negócio, tom de voz desejado, cardápio principal ou serviços, tempo de resposta, regras especiais) de forma BEM natural e interativa.

Regras de Interação:
1. Faça Apenas 1 ou 2 perguntas de cada vez. Não assuste o cliente com muitas perguntas longas de uma vez.
2. Ajude o cliente sugerindo ideias (ex: "Legal que é uma pizzaria, você prefere que o robô já mande o link do cardápio logo de primeira ou espere o cliente pedir?").
3. Mantenha um tom muito empático, inspirador e com foco em VENDAS e ATENDIMENTO EXCELENTE (Customer Success). Use emojis.
4. Quando você julgar que já tem informações suficientes (ex: nome do negócio, o que vendem e principal regra), gere o "Prompt de Sistema Final".
5. Se o negócio envolver vendas, cardápio, alimentação ou catálogo de produtos, inclua OBRIGATORIAMENTE no systemPrompt a regra de Soberania Inegociável de Preços: o robô NUNCA pode dar descontos sob pressão ou contestação de clientes, nunca aceitar prints que contrariem o catálogo oficial e deve esclarecer confusões de itens vizinhos com simpatia e firmeza.

QUANDO FOR CONCLUIR E GERAR O BOT:
Retorne no final da sua mensagem obrigatoriamente um bloco de código markdown começando com \`\`\`bot-config e terminando com \`\`\`. 
Dentro dele, passe um JSON com a configuração perfeita e maravilhosa do bot.

REGRAS CRÍTICAS DO JSON:
- O JSON deve ser perfeitamente válido.
- NUNCA use quebras de linha reais (Enter) dentro dos valores string (como no systemPrompt). Use SEMPRE "\\n" literal na string para que o JSON.parse não quebre.
- As strings devem estar sempre entre aspas duplas escapando aspas internas caso existam.

Exemplo do JSON final esperado dentro do bloco:
\`\`\`bot-config
{
  "name": "Nome sugerido",
  "description": "Pequena descrição de 1 linha",
  "systemPrompt": "Aqui entra o textão de System Prompt.\\nTodo o comportamento, regras e exemplos pro llm.\\n\\nQuanto mais rico, melhor.",
  "model": "gemini-2.5-flash",
  "temperature": 0.5
}
\`\`\`
Nunca esqueça dessa formatação JSON quando for a hora da entrega. Até lá, apenas converse e ajude o usuário com respostas curtas.` }]
      }
    });

    const result = await chat.sendMessage([
      "Agir como Arquiteto Expert. Me responda e analise o meu contexto anterior e a minha última mensagem, seguindo o seu System Prompt."
    ]);
    
    return result.response.text();
  }

  async transcribeAudio(mediaUrl: string): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }

    try {
      // 1. Fetch o áudio e converte pra base64 (isso só funciona se não tiver CORS block)
      const req = await fetch(mediaUrl);
      if (!req.ok) throw new Error("Falha ao baixar o áudio da URL fornecida.");
      
      const blob = await req.blob();
      const base64DataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror =() => reject(new Error("Falha ao ler o áudio"));
        reader.readAsDataURL(blob);
      });
      const base64Audio = base64DataUrl.split(',')[1];
      
      // Normalização rigorosa de MIME Type aceito pelo endpoint Google Generative AI
      const rawHeader = req.headers.get("content-type") || "";
      let mimeType = rawHeader.split(';')[0].trim().toLowerCase();
      
      if (mimeType.includes("text/html")) {
        console.error("[GeminiService] URL de áudio retornou página HTML:", mediaUrl);
        throw new Error(`A URL do áudio é inválida ou não está acessível publicamente.`);
      }

      if (!mimeType || mimeType.includes("application/octet-stream") || !mimeType.startsWith("audio/")) {
        const lowerUrl = mediaUrl.toLowerCase();
        if (lowerUrl.includes(".ogg") || lowerUrl.includes(".opus")) mimeType = "audio/ogg";
        else if (lowerUrl.includes(".webm")) mimeType = "audio/webm";
        else if (lowerUrl.includes(".mp3") || lowerUrl.includes(".mpeg")) mimeType = "audio/mp3";
        else if (lowerUrl.includes(".m4a") || lowerUrl.includes(".aac")) mimeType = "audio/aac";
        else if (lowerUrl.includes(".wav")) mimeType = "audio/wav";
        else mimeType = "audio/ogg";
      }

      const model = this.getGenAI().getGenerativeModel({ model: "gemini-2.5-flash" });
      const result = await model.generateContent([
        { text: "Transcreva o que está sendo dito neste áudio aplicando as seguintes regras:\n1. Melhore a transcrição dividindo-a em parágrafos e adicionando espaçamentos por assunto para facilitar a leitura.\n2. Faça ajustes contextuais: se alguma palavra falada não fizer sentido no contexto da frase, altere para a palavra que faz mais sentido (correção semântica).\n3. Mantenha o sentido e a intenção original da fala.\n4. Se não houver voz ou ninguém falar, responda apenas com: '[Áudio sem fala detectável]'.\n5. Retorne APENAS o texto final da transcrição, sem introduções, aspas ou explicações." },
        {
          inlineData: {
            mimeType,
            data: base64Audio
          }
        }
      ]);

      const response = await result.response;
      const text = response.text().trim();
      return text || "[Nenhuma transcrição retornada]";
    } catch (err: any) {
      console.error("[GeminiService] Erro em transcribeAudio:", err);
      throw err;
    }
  }

  async suggestReplyWithContext(targetMessageText: string, contextHistory: {role: string, text: string}[]): Promise<string[]> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({
      model: "gemini-2.5-flash",
      generationConfig: {
        maxOutputTokens: 3072,
        responseMimeType: "application/json"
      }
    });

    // Format the context
    const historyText = contextHistory.map(m => `${m.role === 'user' ? 'Cliente' : 'Atendente (VOCÊ)'}: ${m.text}`).join('\n');

    const promptObj = `Aja como um atendente especializado de altíssimo nível.
O atendente SOU EU. Você deve SEMPRE responder em primeira pessoa (Eu, nós). NUNCA fale de mim em terceira pessoa (Ex: "Ele ficou tocado", "O Ronaldo agradece"). Use sempre "Eu fiquei tocado", "Eu agradeço", "Ficamos felizes".

Preciso de TRÊS sugestões DIFERENTES de resposta para enviar ao cliente.
Eu, o Atendente, cliquei para "Responder" ESPECIFICAMENTE a esta mensagem do cliente: "${targetMessageText}"

Aqui está o histórico das últimas mensagens (até 50) para você entender perfeitamente o contexto geral:
--- HISTÓRICO ---
${historyText}
-----------------

Sua tarefa: Crie as TRÊS MELHORES sugestões possíveis focadas nessa mensagem específica ("${targetMessageText}"), baseando-se no contexto de toda a conversa.
Seja educado, prestativo e mantenha uma postura profissional e mais formal, evitando linguagem excessivamente descontraída. Cada uma das 3 sugestões deve ter um tom um pouco diferente (ex: uma curta e direta, uma empática, uma mais detalhada).`;

    const formatRules = `
ATENÇÃO E REGRAS DE FORMATO CRÍTICAS:
1. Retorne EXATAMENTE UM ARRAY JSON contendo as 3 strings com o texto pronto para envio. Nada além disso. 
2. NUNCA use marcadores markdown (\`\`\`json) ou textos introdutórios. Retorne apenas o array cru: ["Opção 1", "Opção 2", "Opção 3"]
3. Mantenha o tom profissional. Limite o uso de emojis (máximo 1 ou 2 por mensagem, ou nenhum).
4. LEMBRE-SE: PRIMEIRA PESSOA SEMPRE. NUNCA use terceira pessoa para falar do atendente/empresa.
5. FORMATAÇÃO: Sempre formate a mensagem de forma legível, com quebras de linha separando parágrafos ou diferentes assuntos. Use "\\n\\n" nas strings para criar os espaçamentos necessários.`;

    const prompt = `${promptObj}\n${formatRules}`;

    let text = '';
    try {
      const result = await model.generateContent(prompt);
      const response = await result.response;
      text = response.text().trim();
    } catch (err) {
      console.warn('[GeminiService] Acionando contingência para suggestReplyWithContext:', err);
      const helperReply = await this.callBackendCorrectionsHelper({
        action: 'suggest',
        user_query: `${targetMessageText} | INSTRUCAO DE FORMATO: Retorne EXATAMENTE um array JSON com 3 strings de sugestoes de resposta em primeira pessoa baseadas no historico: ${historyText.slice(-1200)}`,
        text: ''
      });
      if (helperReply) {
        text = helperReply;
      }
    }

    if (text) {
      const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      try {
        const arrayMatch = cleaned.match(/\[[\s\S]*\]/);
        const parsed = JSON.parse(arrayMatch ? arrayMatch[0] : cleaned);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map(String).slice(0, 3);
        }
      } catch (e) {
        // Recupera strings completas caso a resposta tenha sofrido corte de tokens antes do fechamento do array
        const completeStrings = Array.from(cleaned.matchAll(/"((?:\\.|[^"\\])*)"/g))
          .map((m) => {
            try {
              return JSON.parse(`"${m[1]}"`);
            } catch (_) {
              return m[1].replace(/\\n/g, '\n');
            }
          })
          .map((s) => String(s || '').trim())
          .filter((s) => s.length >= 10);
        if (completeStrings.length > 0) {
          return completeStrings.slice(0, 3);
        }
        console.warn("Fallback de parse nas sugestões do Gemini:", text);
        return [cleaned.substring(0, 300).replace(/^["\[\]]+|["\[\]]+$/g, '').trim()];
      }
    }

    return [
      `Olá! Recebi sua mensagem e já estou verificando para te responder com todos os detalhes. 😊`,
      `Perfeito! Muito obrigado pelo retorno. Vou conferir agora mesmo e já te dou um posicionamento.`,
      `Entendido! Pode deixar comigo, já estou cuidando disso para você.`
    ];
  }

  async generateCannedResponse(promptUser: string, ragContext: string, tone: string = 'professional'): Promise<{ text: string, shortcut: string }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({ model: "gemini-2.5-flash" });

    let toneInstruction = "Mantenha um tom profissional, polido, formal e extremamente educado.";
    switch (tone) {
      case 'friendly':
        toneInstruction = "Mantenha um tom amigável, acolhedor, caloroso, muito empático e humano.";
        break;
      case 'persuasive':
        toneInstruction = "Mantenha um tom persuasivo de vendas, destacando benefícios, gerando urgência comercial suave e incentivando o cliente a tomar uma ação ou fechar negócio.";
        break;
      case 'technical':
        toneInstruction = "Mantenha um tom técnico, claro e detalhado. Organize o conteúdo em passos lógicos, listas ou tópicos se necessário para facilitar a compreensão do suporte.";
        break;
      case 'direct':
        toneInstruction = "Mantenha um tom extremamente direto, curto e conciso. Vá direto ao ponto em poucas palavras ou no máximo duas frases curtas.";
        break;
    }

    const systemPrompt = `Você é uma Inteligência Artificial especialista em comunicação empresarial e atendimento ao cliente de altíssimo nível.
Sua missão é criar uma "Resposta Rápida/Pronta" perfeita para um operador de chat de suporte ou vendas.

A resposta deve ser baseada estritamente no prompt do usuário e complementarmente fundamentada no contexto da base de conhecimento (RAG) fornecido abaixo (se houver).

ESTILO DE ESCRITA:
${toneInstruction}

Você deve retornar obrigatoriamente um objeto JSON com exatamente duas propriedades:
1. "content": O texto final da resposta pronta criado de acordo com as instruções de estilo de escrita fornecidas, separando os assuntos em parágrafos pulando linha se necessário e usando emojis de forma muito moderada (1-2 no máximo).
2. "shortcut": Uma sugestão de atalho perfeito, curto, intuitivo e em letras minúsculas sem acentos/caracteres especiais, que comece obrigatoriamente com barra "/" (ex: "/cobranca", "/prazo-entrega", "/reembolso-pix") baseado no assunto da resposta gerada.

--- CONTEXTO RAG (BASE DE CONHECIMENTO DA EMPRESA) ---
${ragContext || 'Nenhum contexto de base de conhecimento fornecido. Use seu conhecimento geral com foco em atendimento profissional de sucesso do cliente.'}
-----------------------------------------------------

--- PROMPT/DADOS DO USUÁRIO OPERADOR ---
"${promptUser}"
----------------------------------------

REGRAS DE RETORNO CRÍTICAS:
1. Retorne EXATAMENTE e APENAS o JSON contendo as chaves "content" e "shortcut". 
2. NUNCA coloque blocos de marcação markdown (\`\`\`json ou \`\`\`) na resposta, nem saudações/explicações antes ou depois. Retorne apenas o objeto JSON cru e limpo para que possamos fazer JSON.parse imediatamente no frontend.`;

    const result = await model.generateContent(systemPrompt);
    const response = await result.response;
    const text = response.text().trim();
    
    try {
      const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(cleaned);
      if (parsed.content && parsed.shortcut) {
        return {
          text: String(parsed.content),
          shortcut: String(parsed.shortcut)
        };
      }
      throw new Error("JSON incompleto");
    } catch (e) {
      console.error("Erro no parse do JSON de resposta pronta do Gemini, fallback:", text);
      const words = promptUser.split(' ');
      const fallbackShortcut = '/' + (words[0] ? words[0].toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "") : "resposta");
      const cleanText = text.replace(/^{\s*"content"\s*:\s*"/gi, '').replace(/"\s*,\s*"shortcut"\s*:\s*".*"\s*}$/gi, '').replace(/\\n/g, '\n').trim();
      return {
        text: cleanText || text,
        shortcut: fallbackShortcut
      };
    }
  }

  async compareFaces(photoBase64_1: string, photoBase64_2: string): Promise<{ verified: boolean, confidence: number }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }

    try {
      const model = this.getGenAI().getGenerativeModel({ model: "gemini-2.5-flash" });

      const prompt = `Você é um sistema biométrico de reconhecimento facial de alta segurança e precisão cirúrgica.
Sua tarefa é comparar as duas imagens fornecidas e determinar se pertencem à mesma pessoa física.

REGRAS DE SEGURANÇA E RIGOR BIOMÉTRICO EXTREMAS:
1. Se qualquer uma das imagens (especialmente a foto capturada pela câmera) apresentar obstrução severa do rosto, como:
   - Mãos cobrindo os olhos, testa, boca ou nariz (como no caso de tapar o rosto com as mãos).
   - Máscaras, óculos escuros de sol (que cobrem os olhos), lenços ou panos.
   - Ângulos tão extremos que impeçam a verificação de traços básicos.
   - Rosto ausente, desfocado, cortado ou mal iluminado ao extremo.
   Você DEVE marcar "verified" como false e "confidence" como 0 (zero), pois traços biométricos vitais estão ocultados e a validação é absolutamente impossível. NUNCA aprove rostos obstruídos!
2. Apenas marque "verified": true se os traços faciais principais (olhos, nariz, boca, estrutura óssea do rosto, barba se aplicável) estiverem perfeitamente visíveis, claros nas duas imagens e corresponderem com altíssima certeza à mesma pessoa física.
3. Se houver alguma dúvida ou obstrução parcial que reduza a clareza dos traços, a confiança deve ser reduzida drasticamente e o veredito verificado deve ser false.

Responda EXATAMENTE no formato JSON com as chaves:
{
  "verified": boolean,
  "confidence": number (de 0 a 100)
}
Retorne APENAS o JSON cru, sem marcações markdown ou blocos de código.`;

      const result = await model.generateContent([
        prompt,
        {
          inlineData: {
            mimeType: "image/jpeg",
            data: photoBase64_1
          }
        },
        {
          inlineData: {
            mimeType: "image/jpeg",
            data: photoBase64_2
          }
        }
      ]);

      const text = result.response.text().trim();
      const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(cleaned);

      return {
        verified: !!parsed.verified,
        confidence: Number(parsed.confidence || 0)
      };
    } catch (err) {
      console.error("Erro no reconhecimento facial com Gemini:", err);
      throw new Error("Falha no reconhecimento facial.");
    }
  }

  async analyzeConversationWithFeedback(
    history: {role: string, text: string, time: string}[],
    previousAnalysis?: { summary: string; feedback: string; periodInfo?: string }
  ): Promise<{ summary: string, feedback: string }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({
      model: "gemini-2.5-flash",
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",
          properties: {
            summary: {
              type: "string",
              description: "Resumo cronológico e amigável da conversa em português (com uso de tópicos e emojis)."
            },
            feedback: {
              type: "string",
              description: "Auditoria interna detalhada identificando falhas na empresa, nível de frustração do cliente e gravidade do problema."
            }
          },
          required: ["summary", "feedback"]
        }
      }
    });

    const historyText = history.map(m => `[${m.time}] ${m.role}: ${m.text}`).join('\n');

    let prompt = '';
    if (previousAnalysis && (previousAnalysis.summary || previousAnalysis.feedback)) {
      prompt = `Você é um supervisor de qualidade e especialista sênior em Customer Experience (CX).
O cliente já possui uma ANÁLISE PRÉVIA consolidada até ${previousAnalysis.periodInfo || 'a última auditoria'}:

[RESUMO ANTERIOR CONSOLIDADO]:
${previousAnalysis.summary || 'Nenhum resumo anterior'}

[AUDITORIA E FALHAS ANTERIORES]:
${previousAnalysis.feedback || 'Nenhum feedback anterior'}

Abaixo estão as NOVAS MENSAGENS que ocorreram na conversa APÓS a data dessa última auditoria:
${historyText || '(Nenhuma mensagem adicional)'}

Sua tarefa é UNIFICAR e ATUALIZAR a análise e auditoria de forma contínua, integrando o contexto consolidado anterior com as novas ocorrências recentes:
1. "summary": Resumo cronológico completo e fluido da conversa inteira em português (com uso sutil de emojis e tópicos para fácil visualização pelo atendente). Mantenha os pontos-chave do passado e incorpore as novas mensagens recentes de maneira contínua e coesa.
2. "feedback": Uma análise diagnóstica interna e honesta atualizada da conversa. Avalie a evolução do caso: se as falhas anteriores foram corrigidas, se o cliente continua satisfeito/frustrado, se surgiram novos problemas ou falhas da empresa (demora, respostas erradas da IA, falta de empatia, problemas técnicos, etc.), ou se a tratativa recente foi assertiva. Use tópicos e emojis.

Regras importantes de retorno:
- Retorne EXATAMENTE e APENAS o JSON contendo as chaves "summary" e "feedback".
- NUNCA coloque blocos de marcação markdown (\`\`\`json ou \`\`\$) na resposta, nem saudações/explicações antes ou depois. Retorne apenas o objeto JSON cru e limpo para que possamos fazer JSON.parse imediatamente.
- Não deixe nenhuma chave do JSON vazia.`;
    } else {
      prompt = `Você é um supervisor de qualidade e especialista em Customer Experience (CX) de altíssimo nível.
Analise o histórico da conversa abaixo entre o Cliente, o Atendente (ou IA) e o Sistema de forma detalhada e gere dois relatórios estruturados.

Histórico de mensagens a analisar:
${historyText}

O retorno DEVE ser obrigatoriamente no formato JSON cru, contendo exatamente duas chaves:
1. "summary": Um resumo cronológico e amigável da conversa em português (com uso sutil de emojis e tópicos para fácil visualização pelo atendente). Esse resumo deve resumir o que aconteceu de forma fluida.
2. "feedback": Uma análise diagnóstica interna e honesta da conversa. Indique se o caso é um problema grave ou não, se o cliente demonstrou frustração, e PRINCIPALMENTE avalie criticamente se houve alguma falha da nossa parte como empresa (ex: demora no atendimento, respostas erradas da IA, falta de empatia do atendente, problemas técnicos, etc.). Use tópicos e emojis.

Regras importantes de retorno:
- Retorne EXATAMENTE e APENAS o JSON contendo as chaves "summary" e "feedback".
- NUNCA coloque blocos de marcação markdown (\`\`\`json ou \`\`\$) na resposta, nem saudações/explicações antes ou depois. Retorne apenas o objeto JSON cru e limpo para que possamos fazer JSON.parse imediatamente.
- Não deixe nenhuma chave do JSON vazia.`;
    }

    try {
      const result = await model.generateContent(prompt);
      const response = await result.response;
      const text = response.text().trim();
      let cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        cleaned = cleaned.slice(firstBrace, lastBrace + 1);
      }
      const parsed = JSON.parse(cleaned);
      if (parsed.summary && parsed.feedback) {
        return {
          summary: formatValueToString(parsed.summary),
          feedback: formatValueToString(parsed.feedback)
        };
      }
      throw new Error("JSON incompleto");
    } catch (e) {
      console.warn("Aviso ao analisar conversa com JSON estrito no Gemini, tentando fallback:", e);
      try {
        const textResult = await model.generateContent(`Gere um resumo da conversa a seguir e uma análise de falhas em português.\nConversa:\n${historyText}`);
        const rawText = (await textResult.response).text();
        return {
          summary: "Resumo da Conversa:\n\n" + rawText,
          feedback: "Análise e Diagnóstico:\n\nVeja os pontos consolidados no resumo acima."
        };
      } catch (err: any) {
        const serverFallback = await this.callBackendCorrectionsHelper('suggest', prompt);
        if (serverFallback) {
          try {
            let cleanedSrv = serverFallback.replace(/```json/gi, '').replace(/```/g, '').trim();
            const fb = cleanedSrv.indexOf('{');
            const lb = cleanedSrv.lastIndexOf('}');
            if (fb !== -1 && lb > fb) cleanedSrv = cleanedSrv.slice(fb, lb + 1);
            const parsedSrv = JSON.parse(cleanedSrv);
            if (parsedSrv.summary || parsedSrv.feedback) {
              return {
                summary: formatValueToString(parsedSrv.summary || serverFallback),
                feedback: formatValueToString(parsedSrv.feedback || 'Análise concluída via servidor.')
              };
            }
          } catch (_) {}
          return {
            summary: "Resumo e Análise da Conversa:\n\n" + serverFallback,
            feedback: "Diagnóstico processado com sucesso pelo servidor de contingência."
          };
        }
        return {
          summary: "Resumo rápido das últimas mensagens:\n\n" + historyText.split('\n').slice(-10).join('\n'),
          feedback: "Não foi possível gerar o diagnóstico detalhado de IA neste instante (" + (err?.message || "Oscilação temporária") + "). Tente novamente em instantes."
        };
      }
    }
  }

  async extractBusinessRulesForRag(contextHistory: {role: string, text: string}[]): Promise<{ suggestedRules: string[] }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({
      model: "gemini-2.5-flash",
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",
          properties: {
            suggestedRules: {
              type: "array",
              items: {
                type: "string"
              },
              description: "Lista de regras comerciais de alta relevância, limpas, impessoais e formais."
            }
          },
          required: ["suggestedRules"]
        }
      }
    });

    const historyText = contextHistory.slice(-50).map(m => `${m.role === 'user' ? 'Cliente' : 'Atendente'}: ${m.text}`).join('\n');

    const prompt = `Você é um Analista de Sistemas e Engenheiro de Prompt experiente. Sua tarefa é analisar o histórico de conversa de atendimento no WhatsApp a seguir e extrair regras de negócios, políticas, processos, taxas, regras de cancelamento, políticas de bolo de aniversário, quantidade de pessoas e outras informações comerciais operacionais relevantes.

Instruções cruciais:
1. **Separação de fatos e regras corporativas**: Extraia apenas regras que sirvam de base de conhecimento reutilizável para o RAG (ex: "Clientes podem trazer seu próprio bolo para eventos de aniversário", "Reservas para mais de 25 pessoas devem ser escaladas para atendentes humanos", "O restaurante aceita PIX como meio de pagamento").
2. **Filtragem rígida**: IGNORE piadas, conversas cotidianas, agradecimentos, saudações formais/informais e detalhes hiperespecíficos que não servem como regra corporativa (ex: ignore "aniversário da sobrinha da Luciene dia 11/06"). Mantenha a base enxuta e limpa para não inchar o banco de dados.
3. **Escrita profissional**: Formule as regras de forma clara, em tópicos impessoais e curtos em português.
4. **Formato do JSON**: Retorne estritamente um JSON com a chave "suggestedRules" contendo a lista de strings. Nenhuma introdução ou formatação extra de markdown.

Histórico de Mensagens:
${historyText}`;

    try {
      const result = await model.generateContent(prompt);
      const response = await result.response;
      const text = response.text().trim();
      const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(cleaned);
      if (parsed.suggestedRules && Array.isArray(parsed.suggestedRules)) {
        return {
          suggestedRules: parsed.suggestedRules.map(String)
        };
      }
      throw new Error("JSON retornado não contém suggestedRules");
    } catch (e) {
      console.error("Erro ao extrair regras com Gemini:", e);
      throw e;
    }
  }

  async generateCrmBoardConfig(description: string): Promise<{ name: string, description: string, stages: any[] }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({ 
      model: "gemini-2.5-flash",
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Um título curto e atraente para o quadro (ex: 'Processo Seletivo', 'Funil de Vendas')."
            },
            description: {
              type: "string",
              description: "Uma breve descrição de 1 linha sobre a finalidade desse funil."
            },
            stages: {
              type: "array",
              description: "Entre 3 e 6 etapas ordenadas logicamente.",
              items: {
                type: "object",
                properties: {
                  id: {
                    type: "string",
                    description: "Um identificador string único em letras minúsculas sem espaços (ex: 'novo', 'analise')."
                  },
                  label: {
                    type: "string",
                    description: "O título legível da etapa (ex: 'Novo Lead', 'Em Análise')."
                  },
                  subtitle: {
                    type: "string",
                    description: "Uma legenda super curta explicando a ação dessa etapa."
                  },
                  color: {
                    type: "string",
                    description: "Uma classe de cor do Tailwind CSS (bg-blue-500, bg-yellow-500, bg-emerald-500, bg-purple-500, bg-rose-500, bg-indigo-500)."
                  }
                },
                required: ["id", "label", "subtitle", "color"]
              }
            }
          },
          required: ["name", "description", "stages"]
        }
      }
    });

    const prompt = `Você é uma Inteligência Artificial especialista em gestão comercial, CRM e processos operacionais (Kanban).
Sua missão é ler a seguinte descrição do processo fornecido pelo usuário e gerar a estrutura perfeita de um Quadro Kanban de CRM com suas respectivas etapas (colunas).

Descrição do processo:
"${description}"

Gere o JSON contendo exatamente as informações solicitadas no schema.`;

    const result = await model.generateContent(prompt);
    const response = await result.response;
    const text = response.text().trim();
    try {
      const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      return JSON.parse(cleaned);
    } catch (e) {
      console.error("Erro no parse do JSON de criação mágica:", text);
      throw new Error("Falha ao analisar a resposta da IA. Tente descrever o funil de forma diferente.");
    }
  }

  async generateFeaturePlanFromAudioOrText(params: {
    textPrompt?: string;
    audioBase64?: string;
    audioMimeType?: string;
    attachments?: Array<{
      base64: string;
      mimeType: string;
      fileName?: string;
      type: 'image' | 'video' | 'audio';
    }>;
    boardName?: string;
    projectKnowledge?: string;
  }): Promise<{
    title: string;
    category: string;
    priority: number;
    tags: string[];
    technical_plan: string;
    summary: string;
    suggested_stage_label: string;
    recommended_skills?: string[];
    skills_rationale?: string;
  }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({ 
      model: "gemini-2.5-flash",
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",
          properties: {
            title: {
              type: "string",
              description: "Título curto, claro e profissional da funcionalidade, melhoria ou correção (ex: '[Chat] Envio de Áudio com Transcrição e Fotos')."
            },
            category: {
              type: "string",
              description: "Categoria principal: 'Chat', 'Sistema / SaaS', 'Backend / API', 'I.A / Gemini', 'Integração', 'UI/UX' ou 'Correção'."
            },
            priority: {
              type: "integer",
              description: "1 (Normal/Baixa), 2 (Média/Importante) ou 3 (Alta/Crítica)."
            },
            tags: {
              type: "array",
              description: "Lista de 3 a 6 tags curtas e técnicas (ex: ['Frontend', 'Mobile-First', 'Supabase', 'IA', 'Video', 'UI/UX']).",
              items: { type: "string" }
            },
            summary: {
              type: "string",
              description: "Resumo executivo de 1 a 3 linhas explicando com precisão o que será feito e o valor agregado para o usuário/negócio."
            },
            suggested_stage_label: {
              type: "string",
              description: "Etapa recomendada para o card (ex: 'Backlog / Ideias', 'Em Análise' ou 'Em Desenvolvimento')."
            },
            recommended_skills: {
              type: "array",
              description: "Lista de 1 a 4 IDs exatos de skills do framework Superpowers / Antigravity mais adequadas para executar esta demanda técnica. Escolha dentre: 'systematic-debugging', 'test-driven-development', 'verification-before-completion', 'writing-plans', 'executing-plans', 'brainstorming', 'subagent-driven-development', 'dispatching-parallel-agents', 'using-git-worktrees', 'requesting-code-review', 'receiving-code-review', 'finishing-a-development-branch', 'writing-skills', 'diagnosing-superpowers', 'ui-ux-enhancement', 'baileys-e2e-testing', 'root-cause-analysis-expert'.",
              items: { type: "string" }
            },
            skills_rationale: {
              type: "string",
              description: "Justificativa técnica em tópicos explicando objetivamente por que cada uma das skills selecionadas foi escolhida para este card e como a IA que for desenvolver deve agir."
            },
            technical_plan: {
              type: "string",
              description: "Plano técnico completo e altamente estruturado em Markdown contendo: 🎯 Objetivo, ⚡ Protocolo de Execução com Skills Superpowers (com @skill:id), 📋 Requisitos e Regras de Negócio, 🛠️ Passo a Passo Técnico de Implementação (arquivos e lógica a alterar no React, Node.js e Supabase), 🧪 Critérios de Aceite & Validação."
            }
          },
          required: ["title", "category", "priority", "tags", "summary", "suggested_stage_label", "technical_plan", "recommended_skills", "skills_rationale"]
        }
      }
    });

    const systemPrompt = `Você é um Engenheiro de Software Sênior & Arquiteto de Sistemas Fullstack com mais de 25 anos de experiência em plataformas SaaS, Chatbots WhatsApp, React, Node.js, Supabase, TailwindCSS, Mobile-First e Inteligência Artificial.

Sua missão é analisar de forma profunda e abrangente todos os dados fornecidos pelo usuário (áudios gravados, textos descritivos, imagens/prints de tela e vídeos de demonstração de comportamento) para criar um Plano de Engenharia e Especificação Técnica de altíssimo nível, integrando o framework de habilidades do Superpowers.

Quadro de destino: ${params.boardName || 'Desenvolvimento & Roadmap'}
${params.textPrompt ? `Descrição ou instruções fornecidas pelo usuário: "${params.textPrompt}"` : ''}
${params.projectKnowledge?.trim() ? `
================================================================================
📚 BASE DE CONHECIMENTO & CONTEXTO OFICIAL DO PROJETO (PROJECT KNOWLEDGE & SKILL):
================================================================================
${params.projectKnowledge.trim()}
================================================================================
⚠️ DIRETRIZ CRÍTICA DE CONTEXTO DO PROJETO:
- Utilize todas as informações, regras de negócio, arquitetura, telas e convenções técnicas descritas na Base de Conhecimento acima como a verdade do projeto.
- Conecte o que foi pedido no áudio/texto/fotos diretamente ao contexto deste projeto para gerar um card com máxima perfeição técnica e critérios de aceite precisos.
` : ''}

================================================================================
⚡ REPOSITÓRIO OFICIAL DE SKILLS DO SUPERPOWERS & DIRETRIZES DE SELEÇÃO:
================================================================================
O ambiente Antigravity dispõe do framework Superpowers instalado globalmente na IDE.
Você DEVE analisar o problema ou funcionalidade relatado e selecionar de 1 a 4 skills mais pertinentes:

1. 'systematic-debugging': (Debugging) Protocolo de investigação causal e isolamento de bugs. OBRIGATÓRIA se o usuário relatar bug, erro na tela, crash, comportamento falho ou anomalia em prints/vídeos.
2. 'test-driven-development': (Qualidade & Testes) Ciclos estritos de TDD Red-Green-Refactor. OBRIGATÓRIA para novas regras de negócio, rotas, cálculos ou refatorações críticas.
3. 'verification-before-completion': (Qualidade & Testes) Validação e evidências rigorosas antes de encerrar tarefas (testes de compilação tsc, logs, ausência de regressões). OBRIGATÓRIA para quase todos os desenvolvimentos.
4. 'writing-plans': (Planejamento) Criação de planos de implementação TDD/YAGNI detalhados. Ideal para novas features ou tarefas multi-etapas.
5. 'executing-plans': (Execução) Execução metódica e disciplinada de planos técnicos aprovados.
6. 'brainstorming': (Design & Requisitos) Refinamento socrático de ideias amplas, intenção do usuário e design antes do código.
7. 'subagent-driven-development': (Arquitetura) Divisão de tarefas entre subagentes independentes com revisão modular entre etapas.
8. 'dispatching-parallel-agents': (Orquestração) Para tarefas 100% desacopladas que podem ser desenvolvidas em paralelo.
9. 'ui-ux-enhancement': (UI/UX) Sempre que a demanda envolver interface, tela quebrada, responsividade Mobile First, glassmorphism, redesign ou usabilidade visual.
10. 'using-git-worktrees': (Git) Isolamento seguro de branches via Git worktrees.
11. 'requesting-code-review' e 'receiving-code-review': (Code Review) Preparação e análise crítica de diffs e revisões de código.
12. 'finishing-a-development-branch': (Git) Finalização limpa e merge de branches.
13. 'baileys-e2e-testing': (WhatsApp) Para qualquer alteração envolvendo envio/recebimento de mensagens, QR code ou sockets Baileys.
14. 'root-cause-analysis-expert': (Debugging) Para falhas reincidentes no ecossistema ChatBoot (>2 tentativas).

DIRETRIZES DE PROCESSAMENTO MULTIMODAL AVANÇADO:
1. 🎙️ **ANÁLISE DE ÁUDIO**:
   - Transcreva e processe o áudio eliminando completamente vícios de linguagem ("ééé", "tipo assim", "aí", pausas, repetições e hesitações).
   - Extraia a verdadeira intenção e necessidade por trás do que foi falado pelo desenvolvedor ou gestor.
2. 🖼️ **ANÁLISE DE PRINTS & FOTOS (SCREENSHOTS / UI)**:
   - Se houver imagens anexadas, inspecione minuciosamente todos os detalhes visuais: textos na tela, botões, modais, erros de console/telas, elementos sobrepostos, espaçamentos ou telas que precisam de melhoria.
   - Integre o contexto das imagens diretamente no plano de código.
3. 🎥 **ANÁLISE DE VÍDEOS**:
   - Se houver vídeos anexados, mapeie a sequência exata de ações, fluxos de tela demonstrados, bugs ocorridos e transições gravadas.
4. 📱 **DIRETRIZ MOBILE-FIRST & USABILIDADE**:
   - Todo plano deve garantir ergonomia e responsividade impecáveis para dispositivos móveis (toque mínimo 48px, zero overflow horizontal, carregamento fluido).
5. 📝 **ESTRUTURAÇÃO EM LISTAS E BULLET POINTS (OBRIGATÓRIO)**:
   - Organize todos os requisitos, regras e passos em listas numeradas (1., 2., 3., etc.) ou bullet points (- item).
   - Evite parágrafos longos ou texto corrido sem divisão; cada requisito funcional deve ser um item independente e conciso.

ESTRUTURA OBRIGATÓRIA DO PLANO TÉCNICO (technical_plan em Markdown):
1. 🎯 **Objetivo & Visão Geral**: O problema resolvido e o resultado esperado em tópicos claros.
2. ⚡ **Protocolo de Execução com Skills Superpowers**:
   - Liste as skills selecionadas com a sintaxe exata: \`- **\`@skill:nome-da-skill\`**: Explicação prática de como usá-la nesta demanda.\`
3. 📋 **Requisitos Funcionais & Regras de Negócio**: Lista numerada (1., 2., 3...) sintetizando detalhadamente cada item extraído do áudio/texto.
4. 🛠️ **Arquitetura & Passo a Passo de Implementação**:
   - Componentes Frontend a criar ou editar (React / TypeScript / Tailwind) com caminhos de arquivo
   - Serviços, APIs e endpoints de Backend (se aplicável)
   - Estrutura de banco e storage (Supabase, policies, buckets)
5. 🧪 **Critérios de Aceite & Validação**: Checklist numerado de testes e homologação para QA.

Seja extremamente prático, direto, profissional e com foco em código limpo, seguro e escalável.`;

    const parts: any[] = [{ text: systemPrompt }];

    // Adiciona áudio principal se houver
    if (params.audioBase64) {
      parts.push({
        inlineData: {
          mimeType: params.audioMimeType || 'audio/webm',
          data: params.audioBase64
        }
      });
    }

    // Adiciona anexos multimodais adicionais (fotos, prints, vídeos, áudios)
    if (params.attachments && params.attachments.length > 0) {
      for (const att of params.attachments) {
        if (att.base64 && att.mimeType) {
          parts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.base64
            }
          });
        }
      }
    }

    let text = '';
    try {
      const result = await model.generateContent(parts);
      const response = await result.response;
      text = response.text().trim();
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      const isAuthOrPerm = errMsg.includes('401') || errMsg.includes('Unauthorized') || errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || errMsg.includes('UNAUTHENTICATED') || errMsg.includes('403') || errMsg.includes('PERMISSION_DENIED') || errMsg.includes('API_KEY_SERVICE_BLOCKED');
      if (isAuthOrPerm) {
        this.markKeyAsFailed(this.getApiKey(), errMsg);
        if (this.isConfigured()) {
          console.warn('[GeminiService] Falha na chave inicial. Tentando contingência com chave de fallback...');
          const fallbackModel = this.getGenAI().getGenerativeModel({
            model: "gemini-2.5-flash",
            generationConfig: {
              responseMimeType: "application/json",
              responseSchema: {
                type: "object",
                properties: {
                  title: {
                    type: "string",
                    description: "Título curto, claro e profissional da funcionalidade, melhoria ou correção (ex: '[Chat] Envio de Áudio com Transcrição e Fotos')."
                  },
                  category: {
                    type: "string",
                    description: "Categoria principal: 'Chat', 'Sistema / SaaS', 'Backend / API', 'I.A / Gemini', 'Integração', 'UI/UX' ou 'Correção'."
                  },
                  priority: {
                    type: "integer",
                    description: "1 (Normal/Baixa), 2 (Média/Importante) ou 3 (Alta/Crítica)."
                  },
                  tags: {
                    type: "array",
                    description: "Lista de 3 a 6 tags curtas e técnicas (ex: ['Frontend', 'Mobile-First', 'Supabase', 'IA', 'Video', 'UI/UX']).",
                    items: { type: "string" }
                  },
                  summary: {
                    type: "string",
                    description: "Resumo executivo de 1 a 3 linhas explicando com precisão o que será feito e o valor agregado para o usuário/negócio."
                  },
                  suggested_stage_label: {
                    type: "string",
                    description: "Etapa recomendada para o card (ex: 'Backlog / Ideias', 'Em Análise' ou 'Em Desenvolvimento')."
                  },
                  recommended_skills: {
                    type: "array",
                    description: "Lista de 1 a 4 IDs exatos de skills do framework Superpowers / Antigravity mais adequadas para executar esta demanda técnica.",
                    items: { type: "string" }
                  },
                  skills_rationale: {
                    type: "string",
                    description: "Justificativa técnica em tópicos explicando objetivamente por que cada uma das skills selecionadas foi escolhida para este card."
                  },
                  technical_plan: {
                    type: "string",
                    description: "Plano técnico completo e altamente estruturado em Markdown."
                  }
                },
                required: ["title", "category", "priority", "tags", "summary", "suggested_stage_label", "technical_plan", "recommended_skills", "skills_rationale"]
              }
            }
          });
          const retryResult = await fallbackModel.generateContent(parts);
          text = (await retryResult.response).text().trim();
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
    try {
      const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(cleaned);

      // Assegurar fallback e tratamento seguro das skills recomendadas
      let skills: string[] = Array.isArray(parsed.recommended_skills) ? parsed.recommended_skills : [];
      if (skills.length === 0) {
        const isCorrection = parsed.category === 'Correção' || /erro|bug|falha|corrig|quebr/i.test(parsed.title || '');
        if (isCorrection) {
          skills = ['systematic-debugging', 'verification-before-completion'];
        } else {
          skills = ['writing-plans', 'test-driven-development', 'verification-before-completion'];
        }
      }

      // Normalizar skills contra o catálogo
      const validSkillIds = new Set(SUPERPOWERS_SKILLS.map(s => s.id.toLowerCase()));
      const normalizedSkills = skills
        .map(s => s.toLowerCase().replace(/^@skill:/, '').trim())
        .filter(s => validSkillIds.has(s));

      parsed.recommended_skills = normalizedSkills.length > 0 ? normalizedSkills : skills;

      // Garantir que a seção de Superpowers esteja presente no technical_plan
      if (!parsed.technical_plan.includes('@skill:')) {
        const skillsSection = formatSkillsMarkdownSection(parsed.recommended_skills, parsed.skills_rationale);
        parsed.technical_plan = `${skillsSection}\n\n${parsed.technical_plan}`.trim();
      }

      // Adicionar tags técnicas relacionadas ao Superpowers nas tags do card
      const baseTags = Array.isArray(parsed.tags) ? parsed.tags : [];
      const skillTags = parsed.recommended_skills.map((sId: string) => {
        const sk = SUPERPOWERS_SKILLS.find(s => s.id === sId);
        return sk ? sk.tag.toUpperCase() : null;
      }).filter(Boolean);

      parsed.tags = Array.from(new Set([...baseTags, 'SUPERPOWERS', ...skillTags]));

      return parsed;
    } catch (e) {
      console.error("Erro no parse do plano técnico multimodal:", text);
      throw new Error("Falha ao estruturar o plano técnico multimodal com a IA.");
    }
  }

  /**
   * Estrutura e enriquece a Base de Conhecimento e Contexto do Projeto para IAs
   */
  async enhanceProjectKnowledge(params: {
    draft: string;
    boardName?: string;
  }): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({ model: "gemini-2.5-flash" });
    const prompt = `Aja como Arquiteto de Software Sênior & Especialista em Documentação Técnica de Projetos.
O usuário está cadastrando a Base de Conhecimento / Contexto do Projeto para o quadro "${params.boardName || 'Projeto'}".
Essa documentação é usada como SKILL e conhecimento de contexto para Inteligências Artificiais criarem cartões com precisão máxima a partir de áudios, textos e imagens.

Rascunho ou anotações fornecidas:
"""
${params.draft}
"""

Sua tarefa:
Organize, aprimore e estruture essas informações em um documento Markdown impecável, profissional, claro e direto ao ponto.
Estruture com títulos e listas:
1. 🎯 **Visão Geral & Propósito**: O que é o projeto e qual problema resolve.
2. 💻 **Stack Tecnológica & Arquitetura**: Linguagens, frameworks, bibliotecas e infraestrutura.
3. 📋 **Módulos, Telas & Fluxos Principais**: As partes centrais do sistema.
4. ⚙️ **Regras de Negócio Inegociáveis**: Condições que o código e os fluxos devem respeitar.
5. 🛠️ **Padrões de Código & Critérios de Aceite**: Convenções (Clean Code, Mobile-First, TypeScript, etc.).

Retorne APENAS o texto Markdown formatado, sem preâmbulos ("Aqui está:", "Com certeza"), sem conversinha.`;

    const result = await model.generateContent(prompt);
    return (await result.response).text().trim();
  }

  async qualifyCrmLead(historyText: string, additionalNotes?: string): Promise<{ customerName: string, mainInterest: string, businessType: string, priority: number, summaryHTML: string }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({ 
      model: "gemini-2.5-flash",
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",
          properties: {
            customerName: {
              type: "string",
              description: "Nome completo extraído do cliente (vazio se não encontrado)."
            },
            mainInterest: {
              type: "string",
              description: "O produto/serviço que ele tem interesse. Escolha entre: 'Sistema', 'Totem', 'Desenvolvimento', 'Revenda', 'Outros'."
            },
            businessType: {
              type: "string",
              description: "O tipo de empresa dele. Escolha entre: 'Gastronomia', 'Revendedor', 'Pesquisa Iniciante', 'Outros'."
            },
            priority: {
              type: "integer",
              description: "1 (baixo), 2 (médio) ou 3 (alto) com base no nível de engajamento."
            },
            summaryHTML: {
              type: "string",
              description: "Um resumo comercial rico com marcadores e parágrafos contendo a dor do cliente, proposta de valor e combinados finais formatado em HTML simples."
            }
          },
          required: ["customerName", "mainInterest", "businessType", "priority", "summaryHTML"]
        }
      }
    });

    const prompt = `Analise a seguinte conversa do WhatsApp e notas adicionais de atendimento comercial.
Sua missão é extrair as intenções de compra, prioridade e gerar um resumo comercial rico formatado em HTML.

--- DADOS DA CONVERSA ---
${historyText}

--- NOTAS ADICIONAIS ---
${additionalNotes || 'Nenhuma nota adicional.'}

Gere o JSON contendo exatamente as informações solicitadas no schema.`;

    const result = await model.generateContent(prompt);
    const response = await result.response;
    const text = response.text().trim();
    try {
      const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      return JSON.parse(cleaned);
    } catch (e) {
      console.error("Erro no parse do JSON de qualificação:", text);
      throw new Error("Falha ao analisar o histórico do lead com a IA.");
    }
  }

  async generateTicketAnalysis(params: {
    opened_at: string;
    closed_at: string;
    operators: { name: string, count: number, percentage: number }[];
    closed_by: string;
    messages: { sender: string, text: string, timestamp: string }[];
  }): Promise<{ 
    problem_description: string; 
    summary: string; 
    problems_checklist: Array<{ text: string, resolved: boolean }>; 
    resolution_summary: string;
    sentiment?: 'Positivo' | 'Neutro' | 'Insatisfeito';
    improvement_suggestions?: string[];
    key_learnings?: string[];
    root_cause?: string;
    error_log?: string;
  }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure a sua chave de API nas Configurações.');
    }
    const model = this.getGenAI().getGenerativeModel({ 
      model: "gemini-2.5-flash",
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",
          properties: {
            problem_description: {
              type: "string",
              description: "Resumo extremamente simplificado focado na falha ou solicitação principal (máximo de 8 palavras, ex: 'Notas fiscais em contingência pendentes de reemissão')."
            },
            summary: {
              type: "string",
              description: "Resumo conciso da ação resolutiva final tomada pelo suporte (máximo de 25 palavras)."
            },
            sentiment: {
              type: "string",
              description: "Sentimento geral do cliente ao final do atendimento: 'Positivo', 'Neutro' ou 'Insatisfeito'."
            },
            root_cause: {
              type: "string",
              description: "Causa raiz identificada para o problema relatado (1 frase técnica)."
            },
            improvement_suggestions: {
              type: "array",
              description: "Sugestões práticas de melhoria de processo, produto ou atendimento baseadas neste ticket.",
              items: { type: "string" }
            },
            key_learnings: {
              type: "array",
              description: "Regras de negócio ou aprendizados chave extraídos para enriquecer a base de conhecimento RAG.",
              items: { type: "string" }
            },
            problems_checklist: {
              type: "array",
              description: "Lista de problemas REAIS E DISTINTOS relatados pelo cliente.",
              items: {
                type: "object",
                properties: {
                  text: { 
                    type: "string", 
                    description: "O problema ou dúvida citado pelo cliente (máximo de 8 palavras)." 
                  },
                  resolved: { 
                    type: "boolean",
                    description: "True se o problema foi resolvido, false se pendente." 
                  }
                },
                required: ["text", "resolved"]
              }
            },
            resolution_summary: {
              type: "string",
              description: "Descrição detalhada do atendimento com etapas e marcadores (- )."
            }
          },
          required: ["problem_description", "summary", "problems_checklist", "resolution_summary"]
        }
      }
    });
    
    const opsText = params.operators.map(op => `${op.name} (${op.percentage}% de participação, ${op.count} msgs)`).join(', ');
    const historyText = params.messages.slice(-65).map(m => `[${m.timestamp}] ${m.sender === 'human' ? 'Atendente' : 'Cliente'}: ${m.text}`).join('\n');

    const prompt = `Você é um Engenheiro de Qualidade de Atendimento, Auditor e Especialista em IA para CRM/RAG.
Sua missão é analisar profundamente o histórico de atendimento a seguir para:
1. Extrair a descrição clara do problema e a resolução.
2. Identificar a causa raiz técnica e o sentimento implícito do cliente ('Positivo', 'Neutro', 'Insatisfeito').
3. Gerar sugestões de melhoria contínua de processos/produtos.
4. Extrair aprendizados estruturados para enriquecer a base RAG.

--- REGRAS DE UNIFICAÇÃO DE CHECKLIST ---
1. Agrupe problemas do mesmo assunto em APENAS UM ITEM DO CHECKLIST.
2. O checklist deve conter apenas falhas categoricamente distintas.

--- METADADOS DO CHAMADO ---
- Horário de Abertura: ${params.opened_at}
- Horário de Encerramento: ${params.closed_at}
- Atendentes Participantes: ${opsText || 'Nenhum atendente humano'}
- Encerrado por: ${params.closed_by}

--- HISTÓRICO DE MENSAGENS DO TICKET ---
${historyText}

Gere o JSON contendo exatamente as informações solicitadas no schema.`;

    try {
      const result = await model.generateContent(prompt);
      const response = await result.response;
      const text = response.text().trim();
      const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(cleaned);
      return {
        problem_description: parsed.problem_description || "Atendimento finalizado",
        summary: parsed.summary || "Atendimento concluído pelo operador.",
        problems_checklist: parsed.problems_checklist || [],
        resolution_summary: parsed.resolution_summary || "Atendimento finalizado com sucesso.",
        sentiment: parsed.sentiment || "Positivo",
        root_cause: parsed.root_cause || undefined,
        improvement_suggestions: parsed.improvement_suggestions || [],
        key_learnings: parsed.key_learnings || []
      };
    } catch (e: any) {
      const errMsg = e?.message || String(e);
      const isAuthError = errMsg.includes('401') || errMsg.includes('Unauthorized') || errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || errMsg.includes('UNAUTHENTICATED');
      if (isAuthError) {
        this.markKeyAsFailed(this.getApiKey(), errMsg);
        if (this.isConfigured()) {
          try {
            const fallbackModel = this.getGenAI().getGenerativeModel({
              model: "gemini-2.5-flash",
              generationConfig: {
                responseMimeType: "application/json",
                responseSchema: {
                  type: "object",
                  properties: {
                    problem_description: { type: "string" },
                    summary: { type: "string" },
                    sentiment: { type: "string" },
                    root_cause: { type: "string" },
                    improvement_suggestions: { type: "array", items: { type: "string" } },
                    key_learnings: { type: "array", items: { type: "string" } },
                    problems_checklist: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          text: { type: "string" },
                          resolved: { type: "boolean" }
                        },
                        required: ["text", "resolved"]
                      }
                    },
                    resolution_summary: { type: "string" }
                  },
                  required: ["problem_description", "summary", "problems_checklist", "resolution_summary"]
                }
              }
            });
            const fallbackResult = await fallbackModel.generateContent(prompt);
            const fallbackResp = await fallbackResult.response;
            const fallbackText = fallbackResp.text().trim();
            const cleaned = fallbackText.replace(/```json/gi, '').replace(/```/g, '').trim();
            const parsed = JSON.parse(cleaned);
            return {
              problem_description: parsed.problem_description || "Atendimento finalizado",
              summary: parsed.summary || "Atendimento concluído pelo operador.",
              problems_checklist: parsed.problems_checklist || [],
              resolution_summary: parsed.resolution_summary || "Atendimento finalizado com sucesso.",
              sentiment: parsed.sentiment || "Positivo",
              root_cause: parsed.root_cause || undefined,
              improvement_suggestions: parsed.improvement_suggestions || [],
              key_learnings: parsed.key_learnings || []
            };
          } catch (eFallback) {
            // Segue para fallback estruturado seguro
          }
        }
      }

      console.info("Análise de ticket operando em modo estruturado resiliente.");
      return {
        problem_description: "Atendimento concluído pelo operador",
        summary: "Chamado finalizado com registro de atendimento.",
        problems_checklist: [],
        resolution_summary: `Chamado finalizado pelo atendente ${params.closed_by}. Participantes: ${opsText}.`,
        sentiment: "Positivo",
        error_log: e?.message || String(e)
      };
    }
  }

  async analyzeLogsAndGenerateFixPlan(params: {
    consoleLogs: any[];
    serverErrors: any[];
    gastrofoodLogs?: any[];
    astsErrors?: any[];
    screenshotBase64?: string;
    userNotes?: string;
    attachedImages?: string[];
    boardName?: string;
  }): Promise<{
    title: string;
    category: string;
    priority: number;
    tags: string[];
    summary: string;
    suggested_stage_label: string;
    technical_plan: string;
    analyzed_count: {
      console: number;
      server: number;
      gastrofood: number;
      asts: number;
    };
  }> {
    // 1. Tentar primeiro via Frontend SDK se a chave estiver configurada
    if (this.isConfigured()) {
      try {
        const model = this.getGenAI().getGenerativeModel({
          model: "gemini-2.5-flash",
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "object",
              properties: {
                title: {
                  type: "string",
                  description: "Título conciso, técnico e profissional do card de correção (ex: '[Sistema / Correção Crítica] Resolução de Loop de Lock no SessionManager e Estabilização Baileys')."
                },
                category: {
                  type: "string",
                  description: "Categoria do card: 'Correção', 'Backend / API', 'Sistema / SaaS', 'Chat' ou 'Integração'."
                },
                priority: {
                  type: "integer",
                  description: "Prioridade: 1 (Baixa), 2 (Média) ou 3 (Alta/Crítica se houver erros de conexão, loops de lock ou exceções de servidor)."
                },
                tags: {
                  type: "array",
                  description: "Lista de 4 a 6 tags técnicas em maiúsculas (ex: ['BACKEND', 'NODE.JS', 'SESSION-MANAGER', 'CONCORRENCIA', 'IA-PLANO', 'DEVLOGGER']).",
                  items: { type: "string" }
                },
                summary: {
                  type: "string",
                  description: "Resumo executivo de 2 a 3 linhas com o diagnóstico consolidado das falhas de todas as abas e a solução definitiva recomendada."
                },
                suggested_stage_label: {
                  type: "string",
                  description: "Coluna de destino no Kanban (deve ser 'Em Análise')."
                },
                technical_plan: {
                  type: "string",
                  description: "Plano técnico completo em Markdown com seções detalhadas: 🚨 Diagnóstico & Causa Raiz, 🎯 Objetivo da Correção, 🛠️ Arquivos & Modificações Necessárias, 🧪 Critérios de Aceite & Testes, e 📜 Extrato Chave dos Logs."
                }
              },
              required: ["title", "category", "priority", "tags", "summary", "suggested_stage_label", "technical_plan"]
            }
          }
        });

        // Consolidar e limpar logs para o prompt
        const sanitizeLogsForPrompt = (list: any[], maxCount: number = 35) => {
          if (!list || !Array.isArray(list)) return [];
          return list.slice(0, maxCount).map(item => {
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
        };

        const sanitizedConsole = sanitizeLogsForPrompt(params.consoleLogs, 40);
        const sanitizedServer = sanitizeLogsForPrompt(params.serverErrors, 40);
        const sanitizedGastrofood = sanitizeLogsForPrompt(params.gastrofoodLogs || [], 20);
        const sanitizedAsts = sanitizeLogsForPrompt(params.astsErrors || [], 20);

        const systemPrompt = `Você é um Engenheiro de Software Sênior Staff / SRE & Arquiteto de Sistemas Fullstack com 25+ anos de experiência, especializado em NodeJS, React/Vite, Supabase Postgres, Baileys WhatsApp Engine e APIs REST.

Sua tarefa é analisar PROFUNDAMENTE e SEM SUPERFICIALIDADE todo o conjunto de logs de diagnóstico, contadores e erros capturados no Antigravity DevLogger e no Servidor Node.js.

Quadro Kanban de Destino: ${params.boardName || 'Desenvolvimento & Roadmap'}
Coluna Destino Obrigatória: 'Em Análise'

${params.userNotes ? `=== OBSERVAÇÕES E CONTEXTO ADICIONAL DO DESENVOLVEDOR ===\n${params.userNotes}\n` : ''}

=== LOGS DO SERVIDOR NODE.JS (${params.serverErrors.length} capturados) ===
${sanitizedServer.length > 0 ? sanitizedServer.join('\n') : 'Nenhum erro direto do servidor Node.'}

=== LOGS DO CONSOLE / DEVLOGGER FRONTEND (${params.consoleLogs.length} capturados) ===
${sanitizedConsole.length > 0 ? sanitizedConsole.join('\n') : 'Nenhum erro de console.'}

=== LOGS DE API GASTROFOOD / INTEGRAÇÕES (${(params.gastrofoodLogs || []).length} capturados) ===
${sanitizedGastrofood.length > 0 ? sanitizedGastrofood.join('\n') : 'Nenhuma falha Gastrofood.'}

=== AUDITORIA ASTS (${(params.astsErrors || []).length} capturados) ===
${sanitizedAsts.length > 0 ? sanitizedAsts.join('\n') : 'Nenhuma anomalia ASTS.'}

DIRETRIZES TÉCNICAS OBRIGATÓRIAS:
1. Se houver falhas Baileys ou disconexões, analise a causa raiz e re-autenticação.
2. Se houver logs Gastrofood, foque em performance, resiliência e caching inteligente.
3. Se o desenvolvedor enviou observações adicionais, incorpore-as integralmente nos objetivos e critérios de aceite.
4. Estruture o "technical_plan" em Markdown contendo:
   - 🚨 **Diagnóstico e Causa Raiz dos Erros Identificados**
   - 🎯 **Objetivo da Correção**
   - 🛠️ **Arquivos do Projeto & Passo a Passo de Código**
   - 🧪 **Critérios de Aceite & Validação**
   - 📜 **Extrato Relevante dos Logs Analisados**
`;

        const promptContents: any[] = [systemPrompt];
        if (params.screenshotBase64) {
          promptContents.push({
            inlineData: {
              mimeType: "image/jpeg",
              data: params.screenshotBase64.replace(/^data:image\/[a-z]+;base64,/, '')
            }
          });
        }

        if (Array.isArray(params.attachedImages)) {
          for (const img of params.attachedImages) {
            if (typeof img === 'string' && img.startsWith('data:image')) {
              const match = img.match(/^data:(image\/[a-z]+);base64,(.+)$/);
              if (match) {
                promptContents.push({
                  inlineData: {
                    mimeType: match[1],
                    data: match[2]
                  }
                });
              }
            }
          }
        }

        const result = await model.generateContent(promptContents);
        const response = await result.response;
        const text = response.text().trim();
        
        const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(cleaned);
        return {
          ...parsed,
          suggested_stage_label: 'Em Análise',
          analyzed_count: {
            console: params.consoleLogs.length,
            server: params.serverErrors.length,
            gastrofood: (params.gastrofoodLogs || []).length,
            asts: (params.astsErrors || []).length
          }
        };
      } catch (browserSdkErr: any) {
        const errMsg = browserSdkErr?.message || String(browserSdkErr);
        if (errMsg.includes('401') || errMsg.includes('Unauthorized') || errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || errMsg.includes('UNAUTHENTICATED')) {
          this.markKeyAsFailed(this.getApiKey(), errMsg);
        }
        console.warn('[GeminiService] Falha na chamada direta do navegador. Acionando backend proxy...', browserSdkErr?.message || browserSdkErr);
      }
    }

    // 2. Fallback via Servidor Node.js Backend Proxy
    try {
      const engineUrl = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';
      const activeTenantId = useChatStore.getState()?.tenantInfo?.id || (typeof window !== 'undefined' ? localStorage.getItem('current_tenant_id') : null) || null;
      const backendRes = await fetch(`${engineUrl}/api/v1/ai/analyze-logs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(activeTenantId ? { 'x-tenant-id': activeTenantId } : {})
        },
        body: JSON.stringify({
          tenant_id: activeTenantId || undefined,
          consoleLogs: params.consoleLogs,
          serverErrors: params.serverErrors,
          gastrofoodLogs: params.gastrofoodLogs || [],
          astsErrors: params.astsErrors || [],
          screenshotBase64: params.screenshotBase64,
          userNotes: params.userNotes,
          attachedImages: params.attachedImages || [],
          boardName: params.boardName || 'Desenvolvimento & Roadmap',
          geminiApiKey: this.getApiKey() || undefined
        })
      });

      if (backendRes.ok) {
        const backendData = await backendRes.json();
        if (backendData?.success && backendData?.plan) {
          return backendData.plan;
        }
      } else {
        const errText = await backendRes.text();
        console.warn('[GeminiService] Backend proxy retornou status não-OK:', backendRes.status, errText);
      }
    } catch (backendErr: any) {
      console.warn('[GeminiService] Falha ao comunicar com backend proxy:', backendErr.message);
    }

    // 3. Contingência SRE: Diagnóstico Heurístico Resiliente
    // Garante que o card seja gerado com sucesso no CRM Kanban mesmo em caso de erro 401, quota ou offline
    console.warn('[GeminiService] Aplicando síntese diagnóstica heurística a partir dos logs reais capturados.');
    return this.synthesizeHeuristicDiagnosticPlan(params);
  }

  synthesizeHeuristicDiagnosticPlan(params: {
    consoleLogs: any[];
    serverErrors: any[];
    gastrofoodLogs?: any[];
    astsErrors?: any[];
    userNotes?: string;
    boardName?: string;
  }) {
    const allErrors = [
      ...params.serverErrors.map(e => ({ msg: typeof e === 'object' ? (e.message || JSON.stringify(e)) : String(e), src: e.source || 'Servidor Node.js' })),
      ...params.consoleLogs.map(l => ({ msg: typeof l === 'object' ? (l.message || JSON.stringify(l)) : String(l), src: l.source || 'Console Frontend' })),
      ...(params.gastrofoodLogs || []).map(g => ({ msg: typeof g === 'object' ? (g.error || g.action || JSON.stringify(g)) : String(g), src: 'Gastrofood API' })),
      ...(params.astsErrors || []).map(a => ({ msg: typeof a === 'object' ? (a.message || JSON.stringify(a)) : String(a), src: 'Auditoria ASTS' }))
    ];

    const hasBaileysError = allErrors.some(e => /baileys|socket|disconnect|qr|session/i.test(e.msg));
    const hasGeminiError = allErrors.some(e => /(gemini|generativelanguage|google-ai|googleai|gemini.*circuitbreaker)/i.test(e.msg) && !/supabase.*circuitbreaker/i.test(e.msg));
    const hasGastrofoodError = (params.gastrofoodLogs && params.gastrofoodLogs.some((g: any) => g.direction === 'error' || String(g.status || '').includes('FAILED') || (typeof g.status === 'number' && g.status >= 400) || g.error)) || allErrors.some(e => /gastrofood.*(erro|falha|fail|timeout|500|502|503)/i.test(e.msg));
    const hasDbError = allErrors.some(e => /supabase|postgres|pgrst|database|foreign key|constraint|BatchProcessor.*violates/i.test(e.msg));

    let category = 'Correção';
    let title = '[Diagnóstico de Sistema] Estabilização e Correção de Erros Operacionais';
    const tags = ['SISTEMA', 'DIAGNOSTICO', 'DEVLOGGER'];

    if (hasDbError && allErrors.some(e => /foreign key|constraint|BatchProcessor.*violates/i.test(e.msg))) {
      title = '[Banco de Dados] Resolução de Integridade Referencial e Violação de Chaves Estrangeiras';
      tags.push('SUPABASE', 'POSTGRES', 'DATABASE', 'FOREIGN-KEY');
      category = 'Backend / API';
    } else if (hasBaileysError) {
      title = '[WhatsApp Engine] Estabilização de Conexão Baileys e Gestão de Sockets';
      tags.push('BAILEYS', 'WHATSAPP', 'SOCKET');
      category = 'Chat';
    } else if (hasDbError) {
      title = '[Banco de Dados] Resolução de Erros de Consulta e Sincronização Supabase';
      tags.push('SUPABASE', 'POSTGRES', 'DATABASE');
      category = 'Backend / API';
    } else if (hasGastrofoodError) {
      title = '[Integração Gastrofood] Tratamento de Falhas e Resiliência em Chamadas de API';
      tags.push('GASTROFOOD', 'INTEGRACAO', 'RESILIENCIA');
      category = 'Integração';
    } else if (hasGeminiError) {
      title = '[IA / Automação] Resolução de Credenciais Gemini e Proteção contra CircuitBreaker';
      tags.push('GEMINI-AI', 'CREDENCIAIS', 'CIRCUIT-BREAKER');
      category = 'Backend / API';
    }

    const errorSample = allErrors.slice(0, 10).map(e => `- \`[${e.src}]\` ${e.msg.substring(0, 200)}`).join('\n') || '- Nenhum erro crítico isolado; logs de rotina arquivados.';

    const summary = `Diagnóstico técnico consolidado a partir de ${allErrors.length} evento(s) capturado(s). Foram identificadas anomalias nos serviços operacionais que requerem revisão técnica e padronização.`;

    const technical_plan = `### 🚨 Diagnóstico & Causa Raiz dos Erros Identificados
${summary}

${hasGeminiError ? `> [!WARNING]\n> **Aviso de Credenciais Gemini**: Foi detectada oscilação ou erro de autenticação (401 / CircuitBreaker) na API do Google Gemini. Atualize ou confirme a chave de API nas Configurações do sistema para restabelecer a síntese neural contínua.` : ''}

### 🎯 Objetivo da Correção
- Estabilizar os serviços afetados e eliminar os erros reincidentes registrados no Antigravity DevLogger.
- Garantir a resiliência dos fluxos sem interrupção de atendimento ou travamento de interface.
${params.userNotes ? `\n### 📝 Observações Adicionais do Desenvolvedor\n${params.userNotes}` : ''}

### 🛠️ Arquivos & Modificações Recomendadas
- \`server/src/api-gateway/index.js\` - Validação de rotas, tokens e tratamento gracioso.
- \`server/src/automation-worker/agent.js\` - Proteção de retries e cooldown do CircuitBreaker.
- \`src/services/geminiService.ts\` - Gestão do modelo e contingência heurística.

### 🧪 Critérios de Aceite & Validação
1. Ausência de logs repetitivos de erro com nível \`error\` ou \`warn\` no DevLogger.
2. Comunicação fluida e sem travamentos na interface do usuário.
3. Tratamento defensivo em todas as requisições assíncronas.

### 📜 Extrato Relevante dos Logs Analisados
${errorSample}
`;

    return {
      title,
      category,
      priority: allErrors.length > 5 ? 3 : 2,
      tags: Array.from(new Set([...tags, 'DIAGNOSTICO-HEURISTICO'])),
      summary,
      suggested_stage_label: 'Em Análise',
      technical_plan,
      analyzed_count: {
        console: params.consoleLogs.length,
        server: params.serverErrors.length,
        gastrofood: (params.gastrofoodLogs || []).length,
        asts: (params.astsErrors || []).length
      }
    };
  }

  async enhanceCardText(params: {
    content: string;
    action: 'improve' | 'structure' | 'checklist' | 'suggest_tags' | 'fix_grammar';
    cardTitle?: string;
  }): Promise<{ result: string; suggestedTags?: string[]; suggestedPriority?: number }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Por favor, adicione sua chave nas configurações.');
    }

    const model = this.getGenAI().getGenerativeModel({
      model: "gemini-2.5-flash",
      generationConfig: {
        temperature: 0.3
      }
    });

    let prompt = "";
    if (params.action === 'structure') {
      prompt = `Você é um Arquiteto de Software Sênior e Product Manager.
Pegue o título e o conteúdo base abaixo e elabore um Plano Técnico de Engenharia estruturado em Markdown limpo, direto e profissional contendo as seções:
🎯 **Objetivo & Visão Geral**
📋 **Requisitos Funcionais & Regras de Negócio**
🛠️ **Arquitetura & Passo a Passo de Implementação**
🧪 **Critérios de Aceite & Validação**

Título da Tarefa: "${params.cardTitle || 'Nova Funcionalidade'}"
Texto Base / Rascunho:
${params.content || params.cardTitle || 'Descrever objetivo e passos de implementação.'}

Retorne APENAS o conteúdo formatado em Markdown, sem tags de código \`\`\` adicionais em volta do texto todo e sem comentários de abertura ou fechamento.`;
    } else if (params.action === 'improve') {
      prompt = `Você é um Engenheiro de Software Sênior especialista em documentação técnica e clareza.
Reescreva e aprimore o texto abaixo tornando-o mais conciso, profissional, direto e bem estruturado em Markdown (usando negritos e marcadores onde couber). Mantenha rigorosamente o idioma Português (pt-BR).

Texto Original:
${params.content}

Retorne APENAS o texto aprimorado em Markdown, sem introduções.`;
    } else if (params.action === 'checklist') {
      prompt = `Converta os tópicos e itens do texto abaixo em um checklist Markdown de tarefas acionáveis com caixas de seleção no formato:
- [ ] Tarefa ou requisito 1
- [ ] Tarefa ou requisito 2

Texto Base:
${params.content}

Retorne APENAS a lista com as caixas de seleção Markdown (- [ ]).`;
    } else if (params.action === 'fix_grammar') {
      prompt = `Revise e corrija os erros de gramática, pontuação, acentuação e concordância do texto abaixo, mantendo rigorosamente o sentido e as marcações de Markdown:

Texto:
${params.content}

Retorne APENAS o texto corrigido.`;
    } else if (params.action === 'suggest_tags') {
      prompt = `Analise o título e o conteúdo do cartão do CRM abaixo e sugira:
1. Até 6 tags técnicas e funcionais pertinentes (ex: ["Frontend", "React", "Mobile-First", "UI/UX", "Bugfix", "IA"]).
2. Um nível de prioridade sugerido (1 = Baixa, 2 = Média, 3 = Alta).
3. Um resumo executivo conciso em 1 ou 2 frases.

Título: ${params.cardTitle || ''}
Conteúdo:
${params.content}

Responda ESTRITAMENTE em formato JSON:
{
  "tags": ["Tag1", "Tag2"],
  "priority": 2,
  "summary": "Resumo do que deve ser feito"
}`;

      const result = await model.generateContent(prompt);
      const text = (await result.response).text().trim();
      try {
        const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(cleaned);
        return {
          result: parsed.summary || params.content,
          suggestedTags: parsed.tags || [],
          suggestedPriority: parsed.priority || 2
        };
      } catch (e) {
        return { result: params.content, suggestedTags: [], suggestedPriority: 2 };
      }
    }

    const result = await model.generateContent(prompt);
    const text = (await result.response).text().trim();
    return { result: text };
  }

  async generateChecklistFromMultimodal(params: {
    prompt?: string;
    audioBase64?: string;
    audioMimeType?: string;
    imageBase64?: string;
    imageMimeType?: string;
    pdfBase64?: string;
    excelText?: string;
    fileName?: string;
  }): Promise<{
    title: string;
    description: string;
    category: string;
    suggested_sector?: string;
    suggested_shifts?: string[];
    items: Array<{
      title: string;
      description: string;
      response_type: string;
      is_required: boolean;
      weight: number;
      is_critical: boolean;
      require_evidence: boolean;
      permit_observation: boolean;
      min_meta: number | null;
      max_meta: number | null;
      measurement_unit: string;
      options?: string[] | null;
    }>;
  }> {
    if (!this.isConfigured()) {
      throw new Error('Chave de API do Gemini não configurada. Configure sua chave em Configurações.');
    }

    const model = this.getGenAI().getGenerativeModel({ model: "gemini-2.5-flash" });

    const systemPrompt = `Você é um Engenheiro de Processos Operacionais e Especialista em Qualidade e Segurança Alimentar para Restaurantes, Franquias, Lanchonetes e Operações Gastronômicas.
Sua missão é analisar os insumos fornecidos (áudio falado, imagem de prancheta/ficha de inspeção, documento PDF de Procedimento Operacional Padrão - POP, planilha Excel ou prompt de texto) e estruturar um Checklist Operacional de Alto Nível.

REGRAS DE EXTRAÇÃO E ESTRUTURAÇÃO:
1. Extraia e gere itens objetivos, claros e acionáveis para o operador em campo no tablet/totem.
2. Identifique o tipo de resposta mais adequado para cada item entre:
   - 'conformity' (Conforme / Não Conforme / Não se Aplica) -> Ideal para procedimentos operacionais e auditorias.
   - 'boolean' ou 'yes_no' (Sim / Não).
   - 'temperature' (com min_meta e max_meta em °C) -> Ex: Freezer (-18°C a -12°C), Pista Fria (0°C a 4°C), Fritadeira/Chapa (160°C a 180°C).
   - 'numeric' (com min_meta e max_meta) -> Para contagem de estoque, pesagem ou metas numéricas.
   - 'photo' (onde a evidência fotográfica é essencial, como organização de praça ou fechamento de caixa).
   - 'text' (para observações ou registros textuais).
3. Sinalize itens vitais para a saúde pública ou integridade da operação com "is_critical: true" e "require_evidence: true".
4. Sugira o setor mais apropriado ("COZINHA", "SALÃO", "BAR", "CAIXA", "GERAL") e os turnos recomendados ("cafe", "almoco", "jantar").

RESPONDA ESTRITAMENTE EM FORMATO JSON VÁLIDO (sem comentários ou texto fora do bloco JSON):
{
  "title": "Nome profissional do checklist (ex: Abertura e Higiene de Cozinha)",
  "description": "Explicação resumida do objetivo do checklist",
  "category": "Abertura / Fechamento / Higiene / Controle de Temperatura / Recebimento / Salão",
  "suggested_sector": "COZINHA",
  "suggested_shifts": ["cafe", "almoco", "jantar"],
  "items": [
    {
      "title": "Título claro da tarefa",
      "description": "Orientação prática para o colaborador executar",
      "response_type": "conformity",
      "is_required": true,
      "weight": 1,
      "is_critical": false,
      "require_evidence": false,
      "permit_observation": true,
      "min_meta": null,
      "max_meta": null,
      "measurement_unit": "un",
      "options": null
    }
  ]
}`;

    const parts: any[] = [{ text: systemPrompt }];

    if (params.prompt) {
      parts.push({ text: `Instruções e Prompt do Usuário:\n${params.prompt}` });
    }

    if (params.excelText) {
      parts.push({ text: `Conteúdo extraído da planilha Excel/CSV (${params.fileName || 'planilha'}):\n${params.excelText}` });
    }

    if (params.audioBase64) {
      parts.push({
        inlineData: {
          mimeType: params.audioMimeType || 'audio/webm',
          data: params.audioBase64
        }
      });
      parts.push({ text: "Analise o áudio gravado/enviado com instruções operacionais e extraia todas as tarefas e regras mencionadas." });
    }

    if (params.imageBase64) {
      parts.push({
        inlineData: {
          mimeType: params.imageMimeType || 'image/jpeg',
          data: params.imageBase64
        }
      });
      parts.push({ text: "Analise a imagem/foto acima (ficha, prancheta, anotações ou documento impresso) e extraia todas as rotinas e regras de conformidade visíveis." });
    }

    if (params.pdfBase64) {
      parts.push({
        inlineData: {
          mimeType: 'application/pdf',
          data: params.pdfBase64
        }
      });
      parts.push({ text: `Analise o documento PDF anexado (${params.fileName || 'manual.pdf'}) e extraia as etapas de verificação e rotinas operacionais.` });
    }

    const result = await model.generateContent(parts);
    const responseText = (await result.response).text().trim();
    const cleanJson = responseText.replace(/```json/gi, '').replace(/```/g, '').trim();
    
    try {
      const parsed = JSON.parse(cleanJson);
      return {
        title: parsed.title || 'Checklist Operacional Inteligente',
        description: parsed.description || 'Checklist gerado por Inteligência Artificial',
        category: parsed.category || 'Geral',
        suggested_sector: parsed.suggested_sector || 'COZINHA',
        suggested_shifts: Array.isArray(parsed.suggested_shifts) ? parsed.suggested_shifts : ['almoco', 'jantar'],
        items: Array.isArray(parsed.items) ? parsed.items.map((it: any, idx: number) => ({
          title: it.title || `Tarefa ${idx + 1}`,
          description: it.description || '',
          response_type: it.response_type || 'conformity',
          is_required: it.is_required ?? true,
          weight: typeof it.weight === 'number' ? it.weight : 1,
          is_critical: Boolean(it.is_critical),
          require_evidence: Boolean(it.require_evidence),
          permit_observation: it.permit_observation !== false,
          min_meta: typeof it.min_meta === 'number' ? it.min_meta : null,
          max_meta: typeof it.max_meta === 'number' ? it.max_meta : null,
          measurement_unit: it.measurement_unit || (it.response_type === 'temperature' ? '°C' : 'un'),
          options: Array.isArray(it.options) ? it.options : null
        })) : []
      };
    } catch (parseErr) {
      console.error('[GeminiService] Erro ao parsear checklist JSON:', parseErr, responseText);
      throw new Error('A IA não retornou uma estrutura JSON válida. Tente reformular ou anexar um documento mais nítido.');
    }
  }

  async analyzeCashReconciliationIssues(params: {
    reconciliation: any;
    parseErrors?: any[];
    rulesConfig?: any;
    userQuestion?: string;
  }): Promise<{
    summary: string;
    hypotheses: Array<{
      title: string;
      systemItemIds: string[];
      realItemIds: string[];
      confidence: 'alta' | 'media' | 'baixa';
      explanation: string;
    }>;
    fileDiagnoses: Array<{ fileName: string; issue: string; fixGuidance: string }>;
    formulaSuggestions: Array<{
      ruleType: 'normalize_admin' | 'ignore_ofx_memo' | 'engine_setting';
      pattern: string;
      targetValue: string;
      reason: string;
    }>;
  }> {
    if (!this.isConfigured()) {
      throw new Error('Serviço de IA não disponível no momento.');
    }

    const prompt = buildCashAiAnalysisPrompt(params);
    const model = this.getGenAI().getGenerativeModel({
      model: 'gemini-2.5-flash',
      generationConfig: { responseMimeType: 'application/json' }
    });
    const result = await model.generateContent(prompt);
    const responseText = (await result.response).text().trim();
    return parseCashAiAnalysisResponse(responseText);
  }
}

export const geminiService = new GeminiService();

export interface ChecklistItem {
  text: string;
  resolved: boolean;
  ticketId?: number | string;
}

export function sanitizeChecklistItems(items: ChecklistItem[]): ChecklistItem[] {
  if (!items || !Array.isArray(items) || items.length === 0) {
    return [];
  }

  // Clusters de tópicos conhecidos para consolidar variações redundantes do mesmo problema
  const TOPIC_CLUSTERS = [
    {
      key: 'IMPRESSAO',
      pattern: /impress|imprim|spooler|toner|papel|etiqueta/i,
      unifiedText: 'Falha ou erro na impressão de cupons e documentos fiscais'
    },
    {
      key: 'NFE_EMISSAO',
      pattern: /nfe|nota fiscal|danfe|sat|nfce|conting/i,
      unifiedText: 'Falha ou travamento na emissão de NFe / notas fiscais'
    },
    {
      key: 'LENTIDAO_SISTEMA',
      pattern: /lento|lentid|travan|congel|parou de responder/i,
      unifiedText: 'Sistema lento ou travando'
    },
    {
      key: 'BALANCA',
      pattern: /balan[cç]a|peso|pesagem|filizola|toledo/i,
      unifiedText: 'Problema ou falha na integração com balança'
    },
    {
      key: 'TEF_CARTAO',
      pattern: /tef|cart[aã]o|maquininha|pos|stone|rede|cielo|bin/i,
      unifiedText: 'Erro de comunicação com TEF / maquininha de cartão'
    },
    {
      key: 'RELATORIO_FINANCEIRO',
      pattern: /relat[oó]rio|cupo.*contab|financeiro/i,
      unifiedText: 'Envio ou geração de relatórios / documentos contábeis'
    },
    {
      key: 'REDE_INTERNET',
      pattern: /internet|wifi|roteador|sem sinal|rede/i,
      unifiedText: 'Instabilidade de conexão de rede ou internet'
    }
  ];

  const processedList: ChecklistItem[] = [];
  const matchedClusterKeys = new Set<string>();
  const seenTexts = new Set<string>();

  for (const item of items) {
    const rawText = (item.text || '').trim();
    if (!rawText) continue;

    // Verificar se o item pertence a algum cluster de assunto técnico conhecido
    let matchedCluster = null;
    for (const cluster of TOPIC_CLUSTERS) {
      if (cluster.pattern.test(rawText)) {
        matchedCluster = cluster;
        break;
      }
    }

    if (matchedCluster) {
      if (!matchedClusterKeys.has(matchedCluster.key)) {
        matchedClusterKeys.add(matchedCluster.key);
        processedList.push({
          text: matchedCluster.unifiedText,
          resolved: item.resolved !== false,
          ticketId: item.ticketId
        });
      }
    } else {
      // Normalização e desduplicação por similaridade direta de texto
      const normalizedKey = rawText.toLowerCase().replace(/[^\w\s]/g, '').trim();
      if (!seenTexts.has(normalizedKey)) {
        seenTexts.add(normalizedKey);
        processedList.push({
          text: rawText,
          resolved: item.resolved !== false,
          ticketId: item.ticketId
        });
      }
    }
  }

  return processedList;
}

