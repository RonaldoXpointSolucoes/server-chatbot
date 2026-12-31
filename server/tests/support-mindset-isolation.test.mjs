import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveBotDomainCapabilities,
  isTechnicalSupportContext,
  isInternalSystemNotificationMessage,
  resolveRagExcludedSources,
  build24x7SelfServiceStatusPrompt
} from '../src/automation-worker/domain-capabilities.js';
import {
  createTotemVerificationLedger,
  validateTotemResponseAgainstLedger,
  buildFailClosedTotemFallback
} from '../src/automation-worker/totem-price-firewall.js';
import {
  buildAssistantIdentityPrompt
} from '../src/automation-worker/turn-coordinator.js';
import AutomationWorker, {
  blacklistGeminiKey,
  isGeminiKeyBlacklisted,
  clearGeminiKeyBlacklist,
  GEMINI_KEY_BLACKLIST_TTL_MS,
  DAILY_QUOTA_MODEL_COOLDOWN_MS,
  executeGenerateContentWithModelFallback
} from '../src/automation-worker/agent.js';

const XPOINT_COMPANY_SETTINGS = {
  selectedCategory: 'software',
  nome_ia: 'X-Point Soluções',
  siteUrl: 'https://xpointsolucoes.com.br',
  documentationLink: 'https://xpointsolucoes.com.br',
  totem_site_url: 'https://totem.xpointsolucoes.com.br',
  totem_pro_enabled: true,
  ai_24_7_self_service: true,
  horario_funcionamento: 'Segunda a Sexta: das 08h00 às 19h00. Sábado e Domingo: Fechado.',
  pricingPlans: 'Planos de Software com ERP DataDivas Completo: Básico a partir de R$ 99,00/mês'
};

const SUPPORT_BOT_SETTINGS = {
  id: '3b8ad6b3-6386-4703-bf52-76b87afd9e7b',
  name: 'Suporte Técnico X-Point (Autoatendimento & Triagem N1/N2)',
  description: 'Agente oficial de Autoatendimento Técnico N1 (RAG-First) e Triagem N2 (RustDesk, Áudio & Visão IA) exclusivo da caixa Suporte X-Point.',
  enabled_endpoints: ['cep']
};

test('resolveBotDomainCapabilities isolates Technical Support bots from Totem Pro sales while preserving all Commercial X-Point bots', () => {
  const supportCaps = resolveBotDomainCapabilities({
    botSettings: SUPPORT_BOT_SETTINGS,
    companySettings: XPOINT_COMPANY_SETTINGS
  });

  assert.equal(supportCaps.isTechnicalSupportBot, true);
  assert.equal(supportCaps.allowTotemProTools, false);
  assert.equal(supportCaps.is24x7SelfServiceAi, true);
  assert.equal(supportCaps.isExplicitNonFoodCategory, true);
  assert.equal(supportCaps.allowFoodMenuPrompt, false);

  const ragExcludedSupport = resolveRagExcludedSources(supportCaps);
  assert.ok(ragExcludedSupport.includes('gastrofood_auto_heal'));
  assert.ok(ragExcludedSupport.includes('xpoint_official_website_rag'));
  assert.ok(ragExcludedSupport.includes('totem_pro_catalog_sync'));

  // Non-regression: all 6 Commercial X-Point bots keep allowTotemProTools === true
  const commercialBots = [
    { name: 'Qualificador de Leads / SDR', enabled_endpoints: ['cep'] },
    { name: 'Qualificador de Leads / SDR', enabled_endpoints: ['totem_pro', 'cep', 'cliente', 'cadastro', 'status'] },
    { name: 'Closer de Vendas', enabled_endpoints: ['totem_pro', 'cep', 'cliente', 'cadastro', 'status'] },
    { name: 'Recuperador de Propostas Comerciais', enabled_endpoints: ['totem_pro', 'cep', 'cliente', 'cadastro', 'status'] },
    { name: 'Agendador de Reuniões Comerciais', enabled_endpoints: ['totem_pro', 'cep', 'cliente', 'cadastro', 'status'] },
    { name: 'Encantador de Clientes (Pós-Venda)', enabled_endpoints: ['totem_pro', 'cep', 'cliente', 'cadastro', 'status'] },
    { name: 'Comercial Core (Orquestrador)', enabled_endpoints: ['totem_pro', 'cep', 'cliente', 'cadastro', 'status'] }
  ];

  for (const bot of commercialBots) {
    const caps = resolveBotDomainCapabilities({
      botSettings: bot,
      companySettings: XPOINT_COMPANY_SETTINGS
    });
    assert.equal(caps.isTechnicalSupportBot, false, `Commercial bot "${bot.name}" must not be flagged as technical support`);
    assert.equal(caps.allowTotemProTools, true, `Commercial bot "${bot.name}" must retain allowTotemProTools`);
    const excluded = resolveRagExcludedSources(caps);
    assert.equal(excluded.includes('xpoint_official_website_rag'), false);
    assert.equal(excluded.includes('totem_pro_catalog_sync'), false);
  }
});

test('buildAssistantIdentityPrompt and build24x7SelfServiceStatusPrompt use Technical Support framing instead of commercial sales framing', () => {
  const supportCaps = resolveBotDomainCapabilities({
    botSettings: SUPPORT_BOT_SETTINGS,
    companySettings: XPOINT_COMPANY_SETTINGS
  });

  const supportIdentity = buildAssistantIdentityPrompt({
    domainCaps: supportCaps,
    companyName: 'X-Point Soluções',
    assistantName: 'Luna'
  });
  assert.ok(supportIdentity.includes('Suporte Técnico'));
  assert.equal(/equipe comercial/i.test(supportIdentity), false);

  const supportStatus = build24x7SelfServiceStatusPrompt({
    domainCaps: supportCaps,
    currentTimeStr: '11:02',
    nomeDiaAtual: 'Quinta-feira',
    horarioFuncionamento: XPOINT_COMPANY_SETTINGS.horario_funcionamento,
    isClosed: false
  });
  assert.ok(supportStatus.includes('SUPORTE TÉCNICO'));
  assert.equal(/modelos\/cores\/kits|pedidos com PIX ou Cartão|interromper uma venda/i.test(supportStatus), false);

  // Commercial non-regression
  const commercialCaps = resolveBotDomainCapabilities({
    botSettings: { name: 'Closer de Vendas', enabled_endpoints: ['totem_pro', 'cep'] },
    companySettings: XPOINT_COMPANY_SETTINGS
  });
  const commercialIdentity = buildAssistantIdentityPrompt({
    domainCaps: commercialCaps,
    companyName: 'X-Point Soluções',
    assistantName: 'Luna'
  });
  assert.ok(/equipe comercial/i.test(commercialIdentity));
});

test('isInternalSystemNotificationMessage detects FoodNext and ConnectionNotifier automated alerts without false positives', () => {
  const foodNextAlert =
    '🟢 *[X-Point Notificações]*\n*WhatsApp Conectado com Sucesso!*\n\n📱 *Instância:* FoodNext\n🆔 *ID:* `cc4efe36-f391-4b3d-a24c-ddcd8a293cf6`\n📞 *Número Conectado:* +5511947758860\n⏰ *Data/Hora:* 31/12/2026, 11:02:35\n🚀 *Status:* Online & Sincronizado no Servidor';
  const errorAlert =
    '🔴 *[X-Point Alerta de Falha]*\n*Falha na Conexão de WhatsApp*\n\n📱 *Instância:* Loja X';

  assert.equal(isInternalSystemNotificationMessage(foodNextAlert), true);
  assert.equal(isInternalSystemNotificationMessage(errorAlert), true);
  assert.equal(isInternalSystemNotificationMessage('Bom dia, preciso de suporte no DataDivas'), false);
  assert.equal(isInternalSystemNotificationMessage('O WhatsApp do nosso robô desconectou hoje'), false);
});

test('generateContingencyResponse never sends commercial Totem pitch on Technical Support bot even when mentioning totem', async () => {
  const mockDb = {
    from() {
      return {
        select() {
          return {
            eq() {
              return {
                maybeSingle: async () => ({ data: null }),
                eq() {
                  return {
                    limit: () => ({ maybeSingle: async () => ({ data: null }) }),
                    order: () => ({ limit: async () => ({ data: [] }) })
                  };
                }
              };
            }
          };
        },
        update() {
          return { eq: async () => ({ error: null }) };
        }
      };
    }
  };

  const firstReply = await AutomationWorker.generateContingencyResponse({
    textMessage: 'Bom dia',
    botSettings: SUPPORT_BOT_SETTINGS,
    companySettings: XPOINT_COMPANY_SETTINGS,
    companyName: 'X-Point Soluções',
    hasActiveSession: false,
    hasGreetingInCurrentSession: false,
    supabaseClient: mockDb
  });

  assert.equal(/Parede.*Balc[aã]o.*Piso|or[cç]amento/i.test(firstReply), false, `Unexpected Totem sales pitch: ${firstReply}`);
  assert.ok(/Suporte T[eé]cnico/i.test(firstReply));
  assert.ok(/problema t[eé]cnico|d[uú]vida/i.test(firstReply));

  // Even if client says "Mesmo problema no totem" during contingency, must NOT quote Totem cabinets!
  const totemSupportReply = await AutomationWorker.generateContingencyResponse({
    textMessage: 'Estou com problema na tela do totem',
    botSettings: SUPPORT_BOT_SETTINGS,
    companySettings: XPOINT_COMPANY_SETTINGS,
    companyName: 'X-Point Soluções',
    hasActiveSession: false,
    hasGreetingInCurrentSession: false,
    supabaseClient: mockDb
  });
  assert.equal(/Parede.*Balc[aã]o.*Piso|or[cç]amento|PIX|10x/i.test(totemSupportReply), false);

  // Commercial bot contingency non-regression
  const commercialReply = await AutomationWorker.generateContingencyResponse({
    textMessage: 'Bom dia',
    botSettings: { name: 'Closer de Vendas', enabled_endpoints: ['totem_pro', 'cep'] },
    companySettings: XPOINT_COMPANY_SETTINGS,
    companyName: 'X-Point Soluções',
    hasActiveSession: false,
    hasGreetingInCurrentSession: false,
    supabaseClient: mockDb
  });
  assert.ok(/Totem de Autoatendimento/i.test(commercialReply));
});

test('blacklistGeminiKey enforces TTL expiration and ignores transient 503/429 errors', () => {
  clearGeminiKeyBlacklist();
  const fakeKey = 'AQ.Ab8RN6I_unit_test_shared_key_1234567890';
  const t0 = 1_700_000_000_000;

  // Transient 503 / 429 must never blacklist the key
  blacklistGeminiKey(fakeKey, '503 UNAVAILABLE: model overloaded', { nowMs: t0 });
  assert.equal(isGeminiKeyBlacklisted(fakeKey, { nowMs: t0 + 1000 }), false);

  // Real 401/403 blacklists temporarily, then auto-recovers after TTL
  blacklistGeminiKey(fakeKey, '403 PERMISSION_DENIED: API key invalid', { nowMs: t0 });
  assert.equal(isGeminiKeyBlacklisted(fakeKey, { nowMs: t0 + 60_000 }), true);
  assert.equal(isGeminiKeyBlacklisted(fakeKey, { nowMs: t0 + GEMINI_KEY_BLACKLIST_TTL_MS + 1000 }), false);
  clearGeminiKeyBlacklist();
});

test('executeGenerateContentWithModelFallback automatically falls back from gemini-3.8-flash 503 to gemini-2.5-flash', async () => {
  const attemptedModels = [];
  const fakeGenAI = {
    getGenerativeModel(cfg) {
      return {
        async generateContent() {
          attemptedModels.push(cfg.model);
          if (cfg.model === 'gemini-3.8-flash') {
            throw new Error('[503 Service Unavailable] The model gemini-3.8-flash is currently overloaded / UNAVAILABLE');
          }
          return {
            response: {
              text: () => 'Olá! Aqui é o Suporte Técnico da X-Point. De qual loja você fala e como posso te ajudar agora?',
              functionCalls: () => [],
              candidates: [{ content: { parts: [{ text: 'ok' }] } }]
            }
          };
        }
      };
    }
  };

  const out = await executeGenerateContentWithModelFallback({
    genAI: fakeGenAI,
    modelConfig: {
      model: 'gemini-3.8-flash',
      systemInstruction: { parts: [{ text: 'Suporte' }] }
    },
    contents: [{ role: 'user', parts: [{ text: 'Bom dia' }] }],
    primaryMaxRetries: 1,
    fallbackMaxRetries: 1
  });

  assert.deepEqual(attemptedModels, ['gemini-3.8-flash', 'gemini-2.5-flash']);
  assert.equal(out.usedModel, 'gemini-2.5-flash');
  assert.ok(out.result.response.text().includes('Suporte Técnico'));
});

test('Katia Galvao Chiappetta (O VELHO CASARAO) exact 12:14h scenario: resume-ai + 2-message burst NEVER emits buildFailClosedTotemFallback or PDF/PIX/10x sales text on Suporte X-Point', async () => {
  const katiaBurstMessages = [
    {
      id: 'ee7ff0e6-19c9-4da7-aeb2-ea6fe48f0be8',
      sender_type: 'client',
      direction: 'inbound',
      text_content: 'Olá Suporte bom dia tudo bem',
      timestamp: '2026-12-31T15:13:51+00:00'
    },
    {
      id: '8e1db124-96e9-4a87-a991-aeede49e0ae2',
      sender_type: 'client',
      direction: 'inbound',
      text_content: 'Preciso de um auxílio de vocês',
      timestamp: '2026-12-31T15:13:58+00:00'
    }
  ];

  const mockKatiaDb = {
    from(table) {
      if (table === 'messages') {
        return {
          select() {
            return {
              eq() {
                return {
                  eq() {
                    return {
                      order() {
                        return {
                          limit: async () => ({ data: [...katiaBurstMessages].reverse() })
                        };
                      }
                    };
                  }
                };
              }
            };
          }
        };
      }
      if (table === 'whatsapp_instances') {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle: async () => ({
                    data: {
                      display_name: 'Suporte X-Point',
                      settings: { bot_active: true, chat_enabled: true }
                    }
                  })
                };
              }
            };
          }
        };
      }
      return {
        select() {
          return {
            eq() {
              return {
                maybeSingle: async () => ({ data: null }),
                then: (resolve) => resolve({ data: null })
              };
            }
          };
        },
        update() {
          return { eq: async () => ({ error: null }) };
        }
      };
    }
  };

  // Case A: Exact resume-ai call with SUPPORT_BOT_SETTINGS + 2 unread client burst messages
  const replyWithBot = await AutomationWorker.generateContingencyResponse({
    textMessage: 'Olá Suporte bom dia tudo bem\nPreciso de um auxílio de vocês',
    botSettings: SUPPORT_BOT_SETTINGS,
    instanceId: 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d',
    companySettings: XPOINT_COMPANY_SETTINGS,
    companyName: 'X-Point Soluções',
    conversationId: '00000000-0000-4000-8000-000000004e3a',
    tenantId: '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21',
    supabaseClient: mockKatiaDb
  });

  assert.equal(replyWithBot.includes('Estou validando os detalhes exatos da sua configuração'), false);
  assert.equal(/or[cç]amento em PDF|link de carrinho pronto|PIX \/ Cart[aã]o em at[eé] 10x|Parede.*Balc[aã]o.*Piso/i.test(replyWithBot), false);
  assert.ok(/Suporte T[eé]cnico/i.test(replyWithBot));

  // Case B: Even if botSettings is null AND bots table lookup fails during an outage, inbox "Suporte X-Point" fallback STILL isolates 100%!
  const replyInboxFallback = await AutomationWorker.generateContingencyResponse({
    textMessage: 'Preciso de um auxílio de vocês',
    botSettings: null,
    instanceId: 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d',
    companySettings: XPOINT_COMPANY_SETTINGS,
    companyName: 'X-Point Soluções',
    conversationId: '00000000-0000-4000-8000-000000004e3b',
    tenantId: '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21',
    hasActiveSession: true,
    supabaseClient: mockKatiaDb
  });

  assert.equal(replyInboxFallback.includes('Estou validando os detalhes exatos da sua configuração'), false);
  assert.equal(/or[cç]amento em PDF|link de carrinho pronto|PIX \/ Cart[aã]o em at[eé] 10x|Parede.*Balc[aã]o.*Piso/i.test(replyInboxFallback), false);
  assert.ok(/suporte|RustDesk|detalhes do erro/i.test(replyInboxFallback));
});

test('Defense-in-Depth: buildFailClosedTotemFallback & validateTotemResponseAgainstLedger block commercial Totem output on Technical Support while preserving Commercial X-Point', () => {
  const supportCaps = resolveBotDomainCapabilities({
    botSettings: SUPPORT_BOT_SETTINGS,
    companySettings: XPOINT_COMPANY_SETTINGS
  });

  // Even if someone accidentally added totem_pro to enabled_endpoints on a bot named "Suporte Técnico...", isTechnicalSupportContext stays true
  assert.equal(
    isTechnicalSupportContext({
      botSettings: {
        name: 'Suporte Técnico X-Point (Autoatendimento & Triagem N1/N2)',
        enabled_endpoints: ['totem_pro', 'cep']
      }
    }),
    true
  );
  assert.equal(
    isTechnicalSupportContext({
      botSettings: null,
      instanceName: 'Suporte X-Point'
    }),
    true
  );

  // Direct call to buildFailClosedTotemFallback with Technical Support bot/caps/inbox NEVER emits commercial fallback
  for (const ctx of [
    { domainCaps: supportCaps },
    { botSettings: SUPPORT_BOT_SETTINGS },
    { instanceName: 'Suporte X-Point' },
    { isTechnicalSupportBot: true }
  ]) {
    const fbActive = buildFailClosedTotemFallback({
      userMessage: 'Preciso de um auxílio de vocês',
      hasActiveSession: true,
      companyName: 'X-Point Soluções',
      ...ctx
    });
    const fbInitial = buildFailClosedTotemFallback({
      userMessage: 'Olá Suporte bom dia tudo bem',
      hasActiveSession: false,
      companyName: 'X-Point Soluções',
      ...ctx
    });
    for (const txt of [fbActive, fbInitial]) {
      assert.equal(txt.includes('Estou validando os detalhes exatos da sua configuração'), false);
      assert.equal(/or[cç]amento em PDF|link de carrinho pronto|PIX \/ Cart[aã]o em at[eé] 10x|Parede.*Balc[aã]o.*Piso/i.test(txt), false);
    }
  }

  // Direct call to validateTotemResponseAgainstLedger on Technical Support never blocks technical amounts (e.g., NF-e R$ 50,00 error)
  const emptyLedger = createTotemVerificationLedger();
  const supportFwCheck = validateTotemResponseAgainstLedger({
    text: 'Para corrigir a rejeição da NFC-e de R$ 50,00 no DataDivas, ajuste o código CEST do produto e retransmita a nota.',
    ledger: emptyLedger,
    domainCaps: supportCaps,
    botSettings: SUPPORT_BOT_SETTINGS
  });
  assert.equal(supportFwCheck.ok, true);
  assert.equal(supportFwCheck.skipped, true);
  assert.equal(supportFwCheck.skippedReason, 'technical_support_bot');

  // Commercial X-Point non-regression: unverified price is still fail-closed blocked and returns Totem commercial fallback
  const commercialBot = {
    name: 'Closer de Vendas',
    enabled_endpoints: ['totem_pro', 'cep', 'cliente', 'cadastro', 'status']
  };
  const commercialCaps = resolveBotDomainCapabilities({
    botSettings: commercialBot,
    companySettings: XPOINT_COMPANY_SETTINGS
  });
  const commercialFwCheck = validateTotemResponseAgainstLedger({
    text: 'O gabinete de piso custa R$ 1.790,00 no PIX.',
    ledger: emptyLedger,
    domainCaps: commercialCaps,
    botSettings: commercialBot
  });
  assert.equal(commercialFwCheck.ok, false);

  const commercialFallback = buildFailClosedTotemFallback({
    userMessage: 'Preciso fechar agora',
    hasActiveSession: true,
    domainCaps: commercialCaps,
    botSettings: commercialBot
  });
  assert.ok(commercialFallback.includes('Estou validando os detalhes exatos da sua configuração'));
  assert.ok(commercialFallback.includes('orçamento em PDF'));
});

test('Daily quota exhaustion (GenerateRequestsPerDay) on gemini-3.8-flash fast-fails into gemini-2.5-flash and caches cooldown without blacklisting API key', async () => {
  clearGeminiKeyBlacklist();
  const t0 = 1_700_100_000_000;
  const fakeKey = 'AQ.Ab8RN6I_shared_global_key_1234567890123456';
  const quotaErrMsg =
    '[429 Too Many Requests] Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-3.8-flash, quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier';

  // Must NEVER blacklist valid key on 429 daily quota or ENCv1 ciphertext
  blacklistGeminiKey(fakeKey, quotaErrMsg, { nowMs: t0 });
  blacklistGeminiKey('ENCv1:iv:tag:ciphertext', '401 API_KEY_INVALID', { nowMs: t0 });
  assert.equal(isGeminiKeyBlacklisted(fakeKey, { nowMs: t0 + 100 }), false);
  assert.equal(isGeminiKeyBlacklisted('ENCv1:iv:tag:ciphertext', { nowMs: t0 + 100 }), false);

  const calls = [];
  const fakeGenAI = {
    getGenerativeModel(cfg) {
      return {
        async generateContent() {
          calls.push(cfg.model);
          if (cfg.model === 'gemini-3.8-flash') {
            throw new Error(quotaErrMsg);
          }
          return {
            response: {
              text: () => 'Oi, Katia! Aqui é a Luna do Suporte Técnico da X-Point. Qual auxílio você precisa no sistema agora?',
              functionCalls: () => [],
              candidates: [{ content: { parts: [{ text: 'ok' }] } }]
            }
          };
        }
      };
    }
  };

  // Turn 1: hits gemini-3.8-flash once (no retry sleep on daily quota!), immediately falls back to gemini-2.5-flash
  const turn1 = await executeGenerateContentWithModelFallback({
    genAI: fakeGenAI,
    modelConfig: { model: 'gemini-3.8-flash' },
    contents: [{ role: 'user', parts: [{ text: 'Olá Suporte bom dia tudo bem\nPreciso de um auxílio de vocês' }] }],
    primaryMaxRetries: 3,
    fallbackMaxRetries: 2,
    nowMs: t0
  });
  assert.deepEqual(calls, ['gemini-3.8-flash', 'gemini-2.5-flash']);
  assert.equal(turn1.usedModel, 'gemini-2.5-flash');

  // Turn 2 (within 15-min cooldown): skips gemini-3.8-flash completely, 0 wasted HTTP roundtrips!
  calls.length = 0;
  const turn2 = await executeGenerateContentWithModelFallback({
    genAI: fakeGenAI,
    modelConfig: { model: 'gemini-3.8-flash' },
    contents: [{ role: 'user', parts: [{ text: 'Estou com dúvida no fechamento de caixa' }] }],
    nowMs: t0 + 60_000
  });
  assert.deepEqual(calls, ['gemini-2.5-flash']);
  assert.equal(turn2.usedModel, 'gemini-2.5-flash');

  // Turn 3 (after cooldown expires): probes gemini-3.8-flash again cleanly
  calls.length = 0;
  await executeGenerateContentWithModelFallback({
    genAI: fakeGenAI,
    modelConfig: { model: 'gemini-3.8-flash' },
    contents: [{ role: 'user', parts: [{ text: 'Novo dia' }] }],
    nowMs: t0 + DAILY_QUOTA_MODEL_COOLDOWN_MS + 1000
  });
  assert.deepEqual(calls, ['gemini-3.8-flash', 'gemini-2.5-flash']);
  clearGeminiKeyBlacklist();
});
