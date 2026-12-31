import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import ffmpeg from 'fluent-ffmpeg';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { supabase as defaultSupabase } from '../supabase.js';
import { pipeline } from '../embeddings/pipeline.js';
import { resolveServerOrTenantGeminiKey, decryptGeminiKey } from '../utils/geminiVault.js';
import {
  sanitizeRagText,
  computeNormalizedHash,
  normalizeForComparison,
  isValidUuid
} from '../api-gateway/knowledge-curator.js';
import { isTechnicalSupportContext } from './domain-capabilities.js';
import { isImagePlaceholderText } from './image-analyzer.js';
import { EMPTY_AUDIO_PLACEHOLDER } from './audio-transcriber.js';
import { buildWhatsAppMessage, unwrapAndParseMediaInput } from '../session-manager/message-builder.js';
import {
  generateSafeMessageId,
  registerDispatchCacheEntry
} from '../session-manager/outbound-dispatch-registry.js';

export const STRUCTURED_RAG_DOC_TITLE = 'Base Estruturada Problema ➔ Solução (RAG Multimodal)';
export const REUSABLE_AUDIO_STORAGE_PREFIX = 'rag-reusable-media';
export const REUSABLE_AUDIO_TAG_NAME = 'ENVIAR_AUDIO_TECNICO_RAG';
export const REUSABLE_AUDIO_TAG_REGEX = /\[ENVIAR_AUDIO_TECNICO_RAG:\s*([^\]]+?)\s*\]/gi;

export const MIN_REUSABLE_AUDIO_DURATION_SECONDS = 5;
export const MAX_REUSABLE_AUDIO_DURATION_SECONDS = 180;
export const DEFAULT_COPILOT_MIN_PROBLEM_SOLUTION_SCORE = 72;
export const DEFAULT_COPILOT_REUSABLE_AUDIO_MIN_QUALITY_SCORE = 85;
export const DEFAULT_COPILOT_REUSABLE_AUDIO_MIN_PS_SCORE = 85;
export const DEFAULT_HUMAN_CHAT_MIN_PROBLEM_SOLUTION_SCORE = 82;
export const DEFAULT_HUMAN_CHAT_REUSABLE_AUDIO_MIN_QUALITY_SCORE = 88;
export const STRICT_VECTOR_SIMILARITY_THRESHOLD = 0.82;
export const STRICT_COMPOSITE_SIMILARITY_WITH_EXACT_SYMPTOM_THRESHOLD = 0.88;

const PROTECTED_TECH_TOKENS = new Set([
  'paygo',
  'pay',
  'destaxa',
  'datadivas',
  'data',
  'divas',
  'gastrofood',
  'gastro',
  'food',
  'xpoint',
  'point',
  'totem',
  'totens',
  'rustdesk',
  'anydesk',
  'stone',
  'rede',
  'cielo',
  'getnet',
  'pagseguro',
  'sitef',
  'tef',
  'pdv',
  'kds',
  'erp',
  'crm',
  'rag',
  'sefaz',
  'nfce',
  'nfe',
  'sat',
  'windows',
  'android',
  'spooler',
  'pinpad',
  'usb',
  'com',
  'dpi',
  'ifood',
  'pix',
  'whatsapp',
  'suporte',
  'tecnico',
  'chamado',
  'conexao',
  'queda',
  'pagamento',
  'erro',
  'falha',
  'sistema',
  'cliente',
  'clientes',
  'loja',
  'lojas',
  'caixa',
  'servidor',
  'impressora',
  'escala',
  'exibicao',
  'computador',
  'cabo',
  'internet'
]);

const PRIVACY_STOPWORDS = new Set([
  'para',
  'como',
  'pelo',
  'pela',
  'este',
  'esta',
  'esse',
  'essa',
  'mais',
  'menos',
  'quando',
  'sempre',
  'sobre',
  'entre',
  'apos',
  'antes',
  'fazer',
  'abrir',
  'avisar',
  'contato',
  'usuario',
  'atendimento',
  'comercial',
  'empresa'
]);

const STORE_SEGMENT_TERMS = [
  'peixaria',
  'pizzaria',
  'hamburgueria',
  'churrascaria',
  'lanchonete',
  'padaria',
  'cafeteria',
  'acaiteria',
  'açaíteria',
  'restaurante',
  'mercado',
  'pastelaria',
  'esfiharia',
  'sorveteria'
];

class ReusableRagEmbeddingsPipeline {
  static task = 'feature-extraction';
  static model = 'Xenova/all-MiniLM-L6-v2';
  static instance = null;

  static async getInstance() {
    if (this.instance === null) {
      this.instance = await pipeline(this.task, this.model, { quantized: true });
    }
    return this.instance;
  }
}

function escapeRegex(str = '') {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function foldAccentsLower(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Remove datas efêmeras ("hoje dia 31", "no dia 31/12/2026", "hoje", "ontem"),
 * vocativos internos de comando à IA ("Ô Luna,", "Explica pro cliente que") e saudações nominais ("Oi João, tudo bem?"),
 * preservando números técnicos como Windows 10/11, 100%, 80mm, porta 3306, etc.
 */
export function stripEphemeralTemporalAndInternalCommandFraming(rawText = '') {
  let text = String(rawText || '').trim();
  if (!text) return '';

  // 1. Remove saudações iniciais direcionadas à IA ou a um cliente específico
  text = text
    .replace(
      /^(?:[oôeê]\s+|oi\s+|ol[aá]\s+|fala\s+|ei\s+)?(?:luna|ia|copiloto|chat|rob[oô])\s*[,:;-]*\s*/gi,
      ''
    )
    .replace(
      /^(?:oi|ol[aá]|fala|bom\s+dia|boa\s+tarde|boa\s+noite)\s+[A-ZÀ-Ú][a-zà-ú]{2,}(?:\s*,\s*tudo\s+(?:bem|bom|certo)\??)?\s*[,.:;!-]*\s*/g,
      ''
    )
    .replace(/^(?:tudo\s+(?:bem|bom|certo)\??\s*[,.:;!-]*\s*)/i, '');

  // 2. Remove prefixos de comando de encaminhamento ("explica pro Emanuel que...", "fala para o cliente que...")
  text = text.replace(
    /^(?:por\s+favor\s*,?\s*)?(?:expliqu[ea](?:r)?|fal[ea](?:r)?|dig[aa](?:r)?|avis[ea](?:r)?|inform[ea](?:r)?|orient[ea](?:r)?|respond[aa](?:r)?)\s+(?:a\s+|ao\s+|para\s+o\s+|para\s+a\s+|pro\s+|pra\s+)?(?:cliente(?:\s+[^\s,;:]+)?|[A-ZÀ-Ú][a-zà-ú]+(?:\s+(?:da|do)\s+[^\s,;:]+)?|el[ea])\s+(?:que\s+|sobre\s+)?/i,
    ''
  );

  // 3. Remove datas efêmeras explícitas sem afetar Windows 10/11, 100%, 80mm, etc.
  text = text
    .replace(
      /\b(?:hoje|ontem|amanh[aã])\s*,?\s*dia\s+\d{1,2}(?:\s*\/\s*\d{1,2}(?:\s*\/\s*\d{2,4})?|\s+de\s+[a-zç]+)?\b/gi,
      ''
    )
    .replace(
      /\b(?:no\s+|neste\s+|nesse\s+)?dia\s+\d{1,2}(?:\s*\/\s*\d{1,2}(?:\s*\/\s*\d{2,4})?|\s+de\s+(?:janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro))\b/gi,
      ''
    )
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, '')
    .replace(/\b(?:nesta|nessa)\s+(?:segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo)(?:-feira)?\b/gi, '')
    .replace(/\b(?:agora\s+h[aá]\s+pouco|agora\s+[aà]\s+(?:tarde|noite)|hoje\s+cedo|hoje|ontem)\b/gi, '');

  // 4. Limpa espaços/pontuações residuais
  text = text
    .replace(/\bque\s+que\b/gi, 'que')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/^[,.;:\-\s]+/, '')
    .trim();

  if (text.length > 1) {
    text = text.charAt(0).toUpperCase() + text.slice(1);
  }
  return text;
}

/**
 * Anonimiza integralmente textos técnicos/operacionais para a Base RAG:
 * remove nomes de clientes, nomes de lojas/segmentos do contato, telefones, JIDs, CPFs,
 * vocativos à IA ("Ô Luna") e datas efêmeras ("hoje dia 31").
 */
export function anonymizeTechnicalKnowledgeText(
  rawInput = '',
  {
    contact = null,
    contactName = '',
    storeName = '',
    contactPhone = '',
    contactJid = '',
    isTechnicalSupport = true,
    appendPrivacyGuardrail = false
  } = {}
) {
  const contactObj = contact && typeof contact === 'object' ? contact : {};
  let text = stripEphemeralTemporalAndInternalCommandFraming(rawInput);
  if (!text) return '';

  // 1. Remove JIDs, CPFs e senhas explícitas
  text = text
    .replace(/\b\d{8,16}@(?:s\.whatsapp\.net|lid|c\.us|g\.us)\b/gi, '')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[documento omitido]')
    .replace(/\b(senha(?:\s+do\s+\w+|\s+de\s+acesso)?\s*(?:[eé:]|=)\s*)([^\s,;]+)/gi, '$1[credencial omitida]');

  // 2. Remove telefones
  const rawPhones = [contactPhone, contactJid, contactObj.phone, contactObj.whatsapp_jid]
    .map((p) => String(p || '').split('@')[0].replace(/\D/g, ''))
    .filter((d) => d.length >= 8);

  for (const digits of rawPhones) {
    const last8 = digits.slice(-8);
    if (last8.length === 8) {
      const p1 = escapeRegex(last8.slice(0, 4));
      const p2 = escapeRegex(last8.slice(4));
      text = text.replace(
        new RegExp(`(?:\\+?55[\\s.-]*)?(?:\\(?\\d{2}\\)?[\\s.-]*)?9?${p1}[\\s.-]?${p2}`, 'g'),
        ''
      );
    }
  }
  text = text
    .replace(/(?:\+55[\s.-]*)?\(\d{2}\)\s*9?\d{4}[-\s]\d{4}/g, '')
    .replace(/\b(?:55)?\d{2}\s+9\d{4}[-\s]\d{4}\b/g, '');

  // 3. Coleta nomes de loja e tokens do nome do contato
  const storeCandidates = [
    storeName,
    contactObj.store_name,
    contactObj.company_name,
    contactObj.customer_profile?.store_name
  ]
    .map((s) => String(s || '').trim())
    .filter((s) => s.length >= 3);

  const nameCandidates = [
    contactName,
    contactObj.name,
    contactObj.custom_name,
    contactObj.push_name
  ]
    .map((n) => String(n || '').trim())
    .filter(Boolean);

  for (const full of nameCandidates) {
    const parts = full
      .split(/\s*[-|/()]\s*/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 3);
    if (parts.length > 1) {
      for (const seg of parts.slice(1)) {
        storeCandidates.push(seg);
      }
    }
  }

  for (const st of Array.from(new Set(storeCandidates)).sort((a, b) => b.length - a.length)) {
    const normSt = foldAccentsLower(st);
    if (PROTECTED_TECH_TOKENS.has(normSt)) continue;
    text = text.replace(new RegExp(`\\b${escapeRegex(st)}\\b`, 'gi'), 'a loja');
  }

  const personTokens = new Set();
  for (const rawName of nameCandidates) {
    const tokens = rawName
      .replace(/[^\p{L}\s-]/gu, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);
    for (const tk of tokens) {
      const normTk = foldAccentsLower(tk);
      if (
        !PROTECTED_TECH_TOKENS.has(normTk) &&
        !PRIVACY_STOPWORDS.has(normTk) &&
        !STORE_SEGMENT_TERMS.includes(normTk)
      ) {
        personTokens.add(tk);
      }
    }
  }

  for (const tk of Array.from(personTokens).sort((a, b) => b.length - a.length)) {
    const esc = escapeRegex(tk);
    text = text
      .replace(new RegExp(`\\b(?:pro|para\\s+o|ao)\\s+${esc}\\b`, 'gi'), 'ao cliente')
      .replace(new RegExp(`\\b(?:pra|para\\s+a|à)\\s+${esc}\\b`, 'gi'), 'ao cliente')
      .replace(new RegExp(`\\b(?:do|da)\\s+${esc}\\b`, 'gi'), 'do cliente')
      .replace(new RegExp(`\\b${esc}\\b`, 'gi'), 'o cliente');
  }

  if (
    isTechnicalSupport ||
    /\b(pay-?go|destaxa|tef|totem|datadivas|pdv|sefaz|nfc-?e|nf-?e|rustdesk|spooler|pinpad|windows)\b/i.test(text)
  ) {
    for (const seg of STORE_SEGMENT_TERMS) {
      const escSeg = escapeRegex(seg);
      text = text
        .replace(new RegExp(`\\bda\\s+${escSeg}\\b`, 'gi'), 'da loja')
        .replace(new RegExp(`\\bna\\s+${escSeg}\\b`, 'gi'), 'na loja')
        .replace(new RegExp(`\\b${escSeg}\\b`, 'gi'), 'loja');
    }
  }

  // Remove vocativos residuais à Luna / IA no meio da frase
  text = text
    .replace(/\b[oô]?\s*luna\b[:,]*/gi, '')
    .replace(/\bo\s+cliente\s+da\s+loja\b/gi, 'o cliente')
    .replace(/\bo\s+cliente\s+o\s+cliente\b/gi, 'o cliente')
    .replace(/\ba\s+a\s+loja\b/gi, 'a loja')
    .replace(/\bda\s+a\s+loja\b/gi, 'da loja')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/^[,.;:\-\s]+/, '')
    .trim();

  if (appendPrivacyGuardrail && !/Diretriz Obrigat[óo]ria de Sigilo Entre Clientes/i.test(text)) {
    text +=
      '\n- **Diretriz Obrigatória de Sigilo Entre Clientes**: Aplique sempre este procedimento de forma individualizada para o cliente e a loja em atendimento, sem jamais mencionar outros clientes, outras lojas ou chamados anteriores.';
  }

  return text;
}

/**
 * Detecta PII bruto, credenciais, CPFs ou senhas em transcrição de áudio que NUNCA podem ser enviados a outros clientes
 * (mesmo sob `audioReusePolicy = 'force_approve'`).
 */
export function detectRawPiiOrSecretsInAudioTranscript(transcript = '') {
  const raw = String(transcript || '').trim();
  if (!raw) return { hasPii: false, reasons: [] };

  const reasons = [];

  if (/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/.test(raw) || /\bcpf\s*[:eé]?\s*(?:\d[\s.-]*){9,11}\b/i.test(raw)) {
    reasons.push('CPF detectado no áudio');
  }
  if (/\bcnpj\s*[:eé]?\s*(?:\d[\s./-]*){12,14}\b/i.test(raw) || /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/.test(raw)) {
    reasons.push('CNPJ específico detectado no áudio');
  }
  if (
    /\b(?:a\s+)?senha(?:\s+do\s+\w+|\s+de\s+acesso|\s+dele|\s+dela|\s+é)?\s*(?:[eé:]|=)\s*[^\s,.]{3,}/i.test(raw) ||
    /\b(?:senha\s+(?:do\s+)?(?:servidor|painel|admin|administrador|sistema|wi-?fi|banco|tef))\s+[^\s,.]{4,}/i.test(raw) ||
    /\b(?:api[\s_-]?key|token\s+de\s+acesso|chave\s+privada)\s*[:eé]?\s*[A-Za-z0-9_\-.]{6,}/i.test(raw)
  ) {
    reasons.push('Senha ou credencial sensível detectada no áudio');
  }
  if (
    /(?:\+?55[\s.-]*)?\(?\d{2}\)?[\s.-]*9\d{4}[\s.-]?\d{4}\b/.test(raw) ||
    /\b(?:celular|telefone|whatsapp)\s*(?:[eé:]|dele|dela)?\s*(?:\d[\s.-]*){8,13}\b/i.test(raw)
  ) {
    reasons.push('Número de telefone/WhatsApp pessoal detectado no áudio');
  }

  return {
    hasPii: reasons.length > 0,
    reasons
  };
}

/**
 * Avalia se um áudio gravado por um técnico (no Copiloto CRM ou diretamente no chat com um cliente)
 * é 100% autossuficiente, didático, atemporal e seguro para ser reenviado no futuro a outros clientes com o mesmo problema.
 */
export async function evaluateTechnicianAudioReusability({
  transcript = '',
  durationSeconds = null,
  audioByteLength = null,
  problemSolutionScore = 0,
  audioReusePolicy = 'auto',
  minAudioQualityScore = DEFAULT_COPILOT_REUSABLE_AUDIO_MIN_QUALITY_SCORE,
  minProblemSolutionScore = DEFAULT_COPILOT_REUSABLE_AUDIO_MIN_PS_SCORE,
  contact = null,
  contactName = '',
  storeName = '',
  contactPhone = '',
  genAI = null
} = {}) {
  const cleanTranscript = String(transcript || '').trim();
  const normalizedPolicy = ['auto', 'text_only', 'force_approve'].includes(String(audioReusePolicy || '').trim())
    ? String(audioReusePolicy).trim()
    : 'auto';

  if (!cleanTranscript || cleanTranscript === EMPTY_AUDIO_PLACEHOLDER) {
    return {
      approvedForClientAudioReuse: false,
      audioQualityScore: 0,
      blockedByPii: false,
      isInternalAiDirected: false,
      mentionsClientOrStore: false,
      hasEphemeralDate: false,
      durationOutOfBounds: true,
      policyApplied: normalizedPolicy,
      reason: 'Áudio vazio ou sem fala compreensível detectada.'
    };
  }

  // 1. Gate Inviolável Anti-PII / Senha / CPF (bloqueia SEMPRE, inclusive em force_approve!)
  const piiCheck = detectRawPiiOrSecretsInAudioTranscript(cleanTranscript);
  if (piiCheck.hasPii) {
    return {
      approvedForClientAudioReuse: false,
      audioQualityScore: 15,
      blockedByPii: true,
      isInternalAiDirected: false,
      mentionsClientOrStore: false,
      hasEphemeralDate: false,
      durationOutOfBounds: false,
      policyApplied: normalizedPolicy,
      reason: `Bloqueio de segurança LGPD/Credenciais (${piiCheck.reasons.join('; ')}); áudio jamais pode ser compartilhado com outros clientes.`
    };
  }

  const folded = foldAccentsLower(cleanTranscript);
  const words = cleanTranscript.split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  // 2. Detecção de áudio interno direcionado à IA / CRM ("Ô Luna", "explica pro...", "avisa o cliente...")
  const isInternalAiDirected =
    /\b(?:[oôe]\s+luna|oi\s+luna|fala\s+luna|luna\s*,|copiloto|anota\s+no\s+rag|salva\s+na\s+base|grava\s+no\s+rag)\b/i.test(
      cleanTranscript
    ) ||
    /\b(?:expliqu[ea](?:r)?|fal[ea](?:r)?|dig[aa](?:r)?|avis[ea](?:r)?|inform[ea](?:r)?|respond[aa](?:r)?|orient[ea](?:r)?|pede|pe[cç]a)\s+(?:pro|pra|para\s+o|para\s+a|ao|a\s+ele|a\s+ela|o\s+cliente)\b/i.test(
      cleanTranscript
    ) ||
    /\b(?:ia\s*,|ô\s+ia\b|rob[oô]\s*,)/i.test(cleanTranscript);

  // 3. Detecção de nome de cliente, saudação nominal ("Oi João") ou nome de loja específica
  const contactObj = contact && typeof contact === 'object' ? contact : {};
  const candidateEntities = [
    contactName,
    storeName,
    contactObj.name,
    contactObj.custom_name,
    contactObj.store_name,
    contactObj.company_name
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean);

  const entityTokens = new Set();
  for (const cand of candidateEntities) {
    for (const part of cand.replace(/[^\p{L}\s-]/gu, ' ').split(/\s+/)) {
      const normPart = foldAccentsLower(part.trim());
      if (
        normPart.length >= 3 &&
        !PROTECTED_TECH_TOKENS.has(normPart) &&
        !PRIVACY_STOPWORDS.has(normPart)
      ) {
        entityTokens.add(normPart);
      }
    }
  }

  let matchedEntityToken = null;
  for (const tok of entityTokens) {
    if (new RegExp(`\\b${escapeRegex(tok)}\\b`, 'i').test(folded)) {
      matchedEntityToken = tok;
      break;
    }
  }

  const hasPersonalGreeting =
    /^(?:[Oo]i|[Oo]l[aá]|[Ff]ala|[Ee]\s+a[ií]|[Bb]om\s+dia|[Bb]oa\s+tarde|[Bb]oa\s+noite)\s+[A-ZÀ-Ú][a-zà-ú]{2,}/.test(
      cleanTranscript
    ) ||
    /\b(?:[Oo]i|[Oo]l[aá]|[Ff]ala|[Cc]aro|[Pp]rezado|[Aa]migo|[Aa]miga|[Ss]eu|[Dd]ona)\s+[A-ZÀ-Ú][a-zà-ú]{2,}\s*,/.test(
      cleanTranscript
    ) ||
    /\boutro(?:s)?\s+cliente(?:s)?\b/i.test(cleanTranscript);

  const mentionsStoreSegmentContext = STORE_SEGMENT_TERMS.some((seg) =>
    new RegExp(`\\b(?:da|na|pela|do)\\s+${escapeRegex(foldAccentsLower(seg))}\\b`, 'i').test(folded)
  );

  const mentionsClientOrStore = Boolean(
    matchedEntityToken || hasPersonalGreeting || mentionsStoreSegmentContext
  );

  // 4. Detecção de datas efêmeras ou incidentes momentâneos ("hoje dia 31", "ontem", "caiu agora")
  const hasEphemeralDate =
    /\b(?:hoje|ontem|amanh[aã])\b/i.test(cleanTranscript) ||
    /\bdia\s+\d{1,2}(?:\s*\/\s*\d{1,2}|\s+de\s+[a-zç]+|\b)/i.test(cleanTranscript) ||
    /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/.test(cleanTranscript) ||
    /\b(?:nesta|nessa)\s+(?:segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo)\b/i.test(cleanTranscript) ||
    /\bagora\s+h[aá]\s+pouco\b/i.test(cleanTranscript);

  // 5. Validação de duração (5s..180s)
  const effectiveDuration =
    typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0
      ? durationSeconds
      : Math.round(wordCount / 2.4);

  const isTooShort =
    (typeof durationSeconds === 'number' && durationSeconds > 0 && durationSeconds < MIN_REUSABLE_AUDIO_DURATION_SECONDS) ||
    wordCount < 10;
  const isTooLong =
    (typeof durationSeconds === 'number' && durationSeconds > MAX_REUSABLE_AUDIO_DURATION_SECONDS) ||
    effectiveDuration > MAX_REUSABLE_AUDIO_DURATION_SECONDS;
  const durationOutOfBounds = isTooShort || isTooLong;

  // 6. Cálculo de audioQualityScore (0..100): clareza didática, verbos de ação técnica, estrutura causa->solução e ausência de ruídos internos
  let score = 62;

  const didacticMarkers =
    cleanTranscript.match(
      /\b(quando|sempre\s+que|para\s+(?:corrigir|resolver|ajustar|configurar|destravar|liberar)|o\s+ajuste\s+[eé]|clique|acesse|abra|altere|selecione|digite|pressione|localize|reinicie|reabra|verifique|confirme|desconecte|reconecte|salve)\b/gi
    ) || [];
  score += Math.min(26, didacticMarkers.length * 5);

  if (wordCount >= 18 && wordCount <= 180) score += 8;
  else if (wordCount >= 12) score += 4;

  if (/\b(windows|datadivas|totem|impressora|spooler|tef|paygo|pinpad|pdv|sistema|configura[cç][oõ]es|escala|100%|services\.msc|usb|rede)\b/i.test(cleanTranscript)) {
    score += 6;
  }

  if (isInternalAiDirected) score -= 42;
  if (mentionsClientOrStore) score -= 36;
  if (hasEphemeralDate) score -= 28;
  if (isTooShort) score -= 30;
  if (isTooLong) score -= 25;
  if (/\b(tipo\s+assim|eh+|hum+|sei\s+l[aá]|acho\s+que\s+talvez)\b/i.test(cleanTranscript)) {
    score -= 12;
  }

  // Calibração opcional assistida por Gemini apenas quando elegível e se retornar JSON específico de avaliação de áudio
  if (
    genAI &&
    !isInternalAiDirected &&
    !mentionsClientOrStore &&
    !hasEphemeralDate &&
    !durationOutOfBounds &&
    typeof genAI.getGenerativeModel === 'function'
  ) {
    try {
      const model = genAI.getGenerativeModel({
        model: 'gemini-2.5-flash',
        generationConfig: { temperature: 0, responseMimeType: 'application/json' }
      });
      const aiCheck = await model.generateContent(
        `Avalie em JSON {"selfContainedAudio": boolean, "aiAudioQualityScore": 0-100} se esta transcrição de áudio técnico em pt-BR é 100% genérica, didática, atemporal e segura para ser enviada a qualquer cliente futuro com o mesmo problema (sem nomes, sem datas de hoje e sem comandos para robô):\n"${cleanTranscript}"`
      );
      const rawJson = String(aiCheck?.response?.text?.() || '').trim();
      const parsed = JSON.parse(rawJson.replace(/^```json\s*|\s*```$/g, ''));
      if (parsed && typeof parsed.selfContainedAudio === 'boolean' && typeof parsed.aiAudioQualityScore === 'number') {
        if (parsed.selfContainedAudio === false) {
          score = Math.min(score, 68);
        } else {
          score = Math.round(score * 0.6 + Math.max(0, Math.min(100, parsed.aiAudioQualityScore)) * 0.4);
        }
      }
    } catch {
      // Mantém pontuação determinística auditável
    }
  }

  const audioQualityScore = Math.max(0, Math.min(100, Math.round(score)));

  if (normalizedPolicy === 'text_only') {
    return {
      approvedForClientAudioReuse: false,
      audioQualityScore,
      blockedByPii: false,
      isInternalAiDirected,
      mentionsClientOrStore,
      hasEphemeralDate,
      durationOutOfBounds,
      policyApplied: normalizedPolicy,
      reason: 'Política definida como somente texto (text_only); apenas o passo a passo anonimizado foi salvo no RAG.'
    };
  }

  if (normalizedPolicy === 'force_approve') {
    if (wordCount < 5) {
      return {
        approvedForClientAudioReuse: false,
        audioQualityScore,
        blockedByPii: false,
        isInternalAiDirected,
        mentionsClientOrStore,
        hasEphemeralDate,
        durationOutOfBounds: true,
        policyApplied: normalizedPolicy,
        reason: 'Áudio curto demais (< 5 palavras) mesmo para aprovação forçada.'
      };
    }
    return {
      approvedForClientAudioReuse: true,
      audioQualityScore: Math.max(audioQualityScore, 85),
      blockedByPii: false,
      isInternalAiDirected,
      mentionsClientOrStore,
      hasEphemeralDate,
      durationOutOfBounds,
      policyApplied: normalizedPolicy,
      reason: 'Áudio aprovado manualmente pelo operador (force_approve) após verificação anti-PII.'
    };
  }

  // Política 'auto'
  const rejectionReasons = [];
  if (isInternalAiDirected) {
    rejectionReasons.push('áudio interno direcionado à IA/Luna');
  }
  if (mentionsClientOrStore) {
    rejectionReasons.push('menciona cliente, saudação nominal ou loja específica');
  }
  if (hasEphemeralDate) {
    rejectionReasons.push('contém data ou referência temporal efêmera');
  }
  if (isTooShort) {
    rejectionReasons.push(`duração muito curta (< ${MIN_REUSABLE_AUDIO_DURATION_SECONDS}s)`);
  }
  if (isTooLong) {
    rejectionReasons.push(`duração acima do limite (> ${MAX_REUSABLE_AUDIO_DURATION_SECONDS}s)`);
  }
  if (problemSolutionScore < minProblemSolutionScore) {
    rejectionReasons.push(`score Problema➔Solução (${problemSolutionScore}) abaixo do mínimo (${minProblemSolutionScore})`);
  }
  if (audioQualityScore < minAudioQualityScore) {
    rejectionReasons.push(`score de qualidade didática do áudio (${audioQualityScore}) abaixo do mínimo (${minAudioQualityScore})`);
  }

  const approved = rejectionReasons.length === 0;

  return {
    approvedForClientAudioReuse: approved,
    audioQualityScore,
    blockedByPii: false,
    isInternalAiDirected,
    mentionsClientOrStore,
    hasEphemeralDate,
    durationOutOfBounds,
    policyApplied: normalizedPolicy,
    reason: approved
      ? `Áudio técnico autossuficiente, genérico e didático aprovado para reuso seguro (Qualidade: ${audioQualityScore}/100 | Alinhamento: ${problemSolutionScore}/100).`
      : `Áudio interno/contextualizado (${rejectionReasons.join('; ')}); salvo apenas o texto Passo a Passo anonimizado no RAG.`
  };
}

function extractVisionFromMsg(msg = {}) {
  if (!msg || typeof msg !== 'object') return '';
  const cands = [
    msg.vision_analysis,
    msg.media_metadata?.image_analysis,
    msg.media_metadata?.vision_analysis,
    msg.media_metadata?.document_analysis,
    msg.raw_payload?.vision_analysis,
    msg.raw_payload?.media_metadata?.image_analysis
  ];
  for (const c of cands) {
    const clean = String(c || '').trim();
    if (clean) return clean;
  }
  return '';
}

/**
 * Identifica se a orientação do operador é apenas bate-papo trivial, saudação,
 * pedido rápido de espera, pergunta interna ao Copiloto ou falta pontual do cardápio do dia.
 */
export function isTrivialOrEphemeralSteeringInput(
  rawInput = '',
  { isTechnicalSupport = false, hasExplicitRagIntent = false } = {}
) {
  const clean = String(rawInput || '').trim();
  if (!clean || clean.length < 10) return true;

  const folded = foldAccentsLower(clean);

  // Perguntas internas puras para o Copiloto
  if (
    /^(?:(?:chat|luna|copiloto|ia)[\s,:-]+)?(?:qual|quais|quem|quanto|mostr[ea]|resum[aa]|me\s+dig[aa])\b/.test(folded) &&
    !hasExplicitRagIntent
  ) {
    return true;
  }

  // Comandos puros de retomada / pausa
  if (
    /^(?:(?:chat|luna|copiloto|ia)[\s,:-]+)?(?:por\s+favor[\s,]+)?(?:continu[ea](?:r)?\s+(?:o\s+)?atendimento|retom[ea](?:r)?\s+(?:o\s+)?atendimento|despaus[ea](?:r)?(?:\s+a\s+ia)?)[.!\s]*$/.test(
      folded
    )
  ) {
    return true;
  }

  // Saudações e avisos triviais de espera ("diga bom dia", "fale que já volto em 5 min")
  const hasTechnicalOrProceduralSubstance =
    /\b(pay-?go|tef|datadivas|totem|windows|escala|exibicao|impressora|impressao|spooler|services\.msc|pinpad|usb|porta|sefaz|nfce|nfe|sat|rustdesk|anydesk|configur|procedimento|passo|reinici|cabo|rede|servidor|sistema|erro|falha|queda\s+de\s+conexao|chamado\s+tecnico|driver|certificado)\b/.test(
      folded
    );

  if (!hasTechnicalOrProceduralSubstance && !hasExplicitRagIntent) {
    const isTrivialChitChat =
      /\b(dig[aa]\s+(?:bom\s+dia|boa\s+tarde|boa\s+noite|oi|ola)|j[aá]\s+volto(?:\s+em\s+\d+\s*min)?|aguard[ea](?:r)?\s+(?:um\s+)?(?:pouco|instante|momento|\d+\s*min)|estou\s+a\s+caminho|um\s+minuto)\b/.test(
        folded
      );
    if (isTrivialChitChat) return true;

    // Falta temporária de item do cardápio de restaurante no dia ("não temos arroz com brócolis hoje / acabou agora há pouco")
    if (
      !isTechnicalSupport &&
      /\b(acab(?:ou|aram)\s+agora|nao\s+tem(?:os)?\s+[\p{L}\s]{2,30}\s+hoje|esgot(?:ou|aram)\s+agora|encerramos\s+[aà]s\s+\d{1,2}[:h]\d{0,2})\b/u.test(
        folded
      )
    ) {
      return true;
    }

    if (clean.split(/\s+/).length < 9) {
      return true;
    }
  }

  return false;
}

function splitTechnicalSolutionIntoSteps(anonymizedSolution = '', anonymizedProblem = '') {
  const cleanSol = String(anonymizedSolution || '')
    .replace(/\[(?:Transcri[cç][aã]o[^\]]*|An[áa]lise[^\]]*|Conte[úu]do[^\]]*|Resumo[^\]]*)\]\s*:\s*/gi, '')
    .trim();

  if (!cleanSol) return [];

  // Se já vier numerado ou com Passo 1 / Passo 2, extrai diretamente
  const explicitStepMatches = cleanSol
    .split(/\n+/)
    .map((l) => l.replace(/^[-*•\s]*(?:Passo\s*\d+\s*[:.-]|\d+\s*[.)-])\s*/i, '').trim())
    .filter((l) => l.length >= 8);

  if (explicitStepMatches.length >= 2 && /(?:Passo\s*1|\b1[.)]\s)/i.test(cleanSol)) {
    return explicitStepMatches.slice(0, 6).map((s, idx) => `Passo ${idx + 1}: ${ensureSentenceEnd(s)}`);
  }

  // Separa cláusulas sequenciais de ação técnica ("clique..., abra..., altere... e reabra...")
  let bodyToSplit = cleanSol;
  const colonIdx = cleanSol.indexOf(':');
  if (colonIdx > 12 && colonIdx < 140) {
    bodyToSplit = cleanSol.slice(colonIdx + 1).trim();
  } else {
    bodyToSplit = cleanSol
      .replace(
        /^(?:quando|sempre\s+que|se|caso)\s+[^,.]{10,120},\s*(?:o\s+ajuste\s+[eé][^:,]*[:,-]\s*)?/i,
        ''
      )
      .trim();
  }

  const rawClauses = bodyToSplit
    .split(
      /(?:;\s*|\.\s+|\n+|,\s*(?=(?:clique|abra|acesse|altere|ajuste|selecione|digite|pressione|localize|reinicie|reabra|feche|desconecte|reconecte|verifique|confirme|aguarde|tente|registre|solicite|envie|orient[ea]|inform[ea]|pe[cç]a)\b)|\s+e\s+(?=(?:clique|abra|acesse|altere|ajuste|selecione|digite|pressione|localize|reinicie|reabra|feche|desconecte|reconecte|verifique|confirme|envie|tente|abrir|tentar)\b))/i
    )
    .map((c) => c.replace(/^[-*•,\s]+/, '').trim())
    .filter((c) => c.length >= 6);

  const uniqueClauses = [];
  const seenNorm = new Set();
  for (const cl of rawClauses) {
    const n = normalizeForComparison(cl);
    if (!n || seenNorm.has(n)) continue;
    seenNorm.add(n);
    uniqueClauses.push(cl);
  }

  if (uniqueClauses.length >= 2) {
    const steps = uniqueClauses.slice(0, 6).map((cl, idx) => {
      const capitalized = cl.charAt(0).toUpperCase() + cl.slice(1);
      return `Passo ${idx + 1}: ${ensureSentenceEnd(capitalized)}`;
    });
    if (steps.length === 2 && anonymizedProblem) {
      steps.push(
        `Passo 3: Validar junto ao cliente se o procedimento normalizou a operação no sistema.`
      );
    }
    return steps;
  }

  // Estrutura em 3 passos claros (Identificação -> Ação Principal -> Validação/Escalonamento)
  const mainAction = ensureSentenceEnd(
    (bodyToSplit || cleanSol).charAt(0).toUpperCase() + (bodyToSplit || cleanSol).slice(1)
  );
  const steps = [];
  if (anonymizedProblem) {
    steps.push(`Passo 1: Identificar o sintoma relatado (${ensureNoTrailingPeriod(anonymizedProblem).slice(0, 180)}).`);
    steps.push(`Passo 2: ${mainAction}`);
    steps.push(`Passo 3: Confirmar a normalização da operação ou acompanhar o chamado técnico até a conclusão.`);
  } else {
    steps.push(`Passo 1: Verificar o cenário técnico/operacional relatado pelo cliente.`);
    steps.push(`Passo 2: ${mainAction}`);
    steps.push(`Passo 3: Validar se a operação voltou a funcionar normalmente.`);
  }
  return steps;
}

function ensureSentenceEnd(str = '') {
  const s = String(str || '').trim();
  if (!s) return '';
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

function ensureNoTrailingPeriod(str = '') {
  return String(str || '').trim().replace(/[.!?\s]+$/, '');
}

function matchCanonicalTopicTitle(text = '') {
  if (!text) return null;
  if (/pinpad/i.test(text) && /usb|porta\s+com|gerenciador\s+de\s+dispositivos/i.test(text)) {
    return 'Destravamento e Reconhecimento de PinPad USB no PDV / TEF';
  }
  if (/impress[aã]o\s+(?:saindo\s+|muito\s+)?pequena|escala\s+do\s+windows|100%/i.test(text) && /datadivas|impress|exibi[cç][aã]o/i.test(text)) {
    return 'Impressão Saindo Pequena no DataDivas Após Troca de Computador (Escala do Windows 100%)';
  }
  if (/spooler|services\.msc|fila\s+de\s+impress[aã]o|fila\s+da\s+impressora/i.test(text)) {
    return 'Fila de Impressão Travada no Windows (Reinício do Spooler de Impressão)';
  }
  if (/pay-?go/i.test(text) && /queda\s+de\s+conex[aã]o|lenta|oscila|pagamento\s+n[aã]o\s+realizado/i.test(text)) {
    return 'Instabilidade ou Queda de Conexão em Transações TEF PayGo';
  }
  return null;
}

function synthesizeProblemTitle({ anonymizedProblem = '', anonymizedSolution = '' } = {}) {
  // Prioriza o tópico técnico da própria solução do técnico para que mensagens anteriores de outro assunto na conversa não contaminem o título
  const fromSolution = matchCanonicalTopicTitle(anonymizedSolution);
  if (fromSolution) return fromSolution;

  const combined = `${anonymizedProblem} ${anonymizedSolution}`;
  const fromCombined = matchCanonicalTopicTitle(combined);
  if (fromCombined) return fromCombined;

  const baseSource = anonymizedProblem || anonymizedSolution;
  const firstClause = baseSource
    .replace(/\[(?:Transcri[cç][aã]o[^\]]*|An[áa]lise[^\]]*|Conte[úu]do[^\]]*|Resumo[^\]]*)\]\s*:\s*/gi, '')
    .split(/[.!?\n:;]/)[0]
    .trim();

  if (firstClause.length >= 12) {
    return firstClause.length > 92 ? `${firstClause.slice(0, 89).trim()}...` : firstClause;
  }
  return 'Procedimento Técnico e Solução Operacional Padronizada';
}

/**
 * Extrai e pontua (0..100) um Par estruturado `Problema ➔ Solução Organizada (Passo 1, Passo 2, Passo 3)`
 * 100% desacoplado e anonimizado a partir das mensagens recentes do cliente + orientação multimodal do técnico.
 */
export async function extractStructuredProblemSolutionKnowledge({
  genAI = null,
  operatorInstruction = '',
  multimodalParts = {},
  recentMessages = [],
  contact = null,
  isTechnicalSupport = false,
  hasExplicitRagIntent = false,
  sanitizeFn = null
} = {}) {
  const rawOperatorText = [
    String(operatorInstruction || '').trim(),
    multimodalParts?.transcript ? String(multimodalParts.transcript).trim() : '',
    multimodalParts?.visionSummary ? String(multimodalParts.visionSummary).trim() : '',
    multimodalParts?.videoSummary ? String(multimodalParts.videoSummary).trim() : '',
    multimodalParts?.documentSummary ? String(multimodalParts.documentSummary).trim() : ''
  ]
    .filter(Boolean)
    .join('\n')
    .trim();

  if (
    isTrivialOrEphemeralSteeringInput(rawOperatorText, {
      isTechnicalSupport,
      hasExplicitRagIntent
    })
  ) {
    return {
      shouldLearn: false,
      isTrivial: true,
      reason: 'Orientação conversacional trivial ou aviso efêmero de turno ignorado para a Base RAG.',
      problemTitle: null,
      problemSignature: null,
      steps: [],
      stepByStepPreview: null,
      formattedMarkdown: '',
      problemSolutionScore: 18
    };
  }

  const runSanitize = (txt, withGuardrail = false) => {
    const step1 = anonymizeTechnicalKnowledgeText(txt, {
      contact,
      isTechnicalSupport,
      appendPrivacyGuardrail: false
    });
    if (typeof sanitizeFn === 'function') {
      return sanitizeFn(step1, {
        contact,
        isTechnicalSupport,
        appendCrossClientGuardrail: withGuardrail
      });
    }
    return withGuardrail
      ? anonymizeTechnicalKnowledgeText(step1, {
          contact,
          isTechnicalSupport,
          appendPrivacyGuardrail: true
        })
      : step1;
  };

  // Coleta sintomas recentes do cliente (texto, transcrições de áudio e OCR [Visão IA])
  const clientProblemSnippets = [];
  for (const m of (Array.isArray(recentMessages) ? recentMessages : []).slice(-10)) {
    if (!m) continue;
    const isClient = m.sender_type === 'client' || m.direction === 'inbound';
    const vision = extractVisionFromMsg(m);
    if (vision) {
      clientProblemSnippets.push(vision);
    }
    if (isClient) {
      const tr = String(m.transcription || '').trim();
      const txt = String(m.text_content || '').trim();
      if (tr && tr !== EMPTY_AUDIO_PLACEHOLDER) {
        clientProblemSnippets.push(tr);
      } else if (txt && !isImagePlaceholderText(txt) && txt !== '🎵 Áudio') {
        clientProblemSnippets.push(txt);
      }
    }
  }

  const rawClientProblemBlob = clientProblemSnippets.slice(-3).join(' | ');
  let anonymizedProblem = runSanitize(rawClientProblemBlob, false);
  const anonymizedSolution = runSanitize(rawOperatorText, false);

  if (!anonymizedProblem && /^(?:quando|sempre\s+que|se|caso)\s+([^,:]{10,130})/i.test(anonymizedSolution)) {
    const condMatch = anonymizedSolution.match(/^(?:quando|sempre\s+que|se|caso)\s+([^,:]{10,130})/i);
    if (condMatch?.[1]) {
      anonymizedProblem = condMatch[1].trim();
    }
  }

  let aiExtracted = null;
  if (genAI && typeof genAI.getGenerativeModel === 'function') {
    try {
      const model = genAI.getGenerativeModel({
        model: 'gemini-2.5-flash',
        generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
      });
      const prompt = `Transforme o relato técnico abaixo em um Par Problema ➔ Solução 100% ANÔNIMO (ZERO nomes de clientes, lojas, telefones, "Ô Luna" ou datas como "hoje dia 31") em JSON válido:
{
  "isReusableTechnicalOrOperationalKnowledge": true,
  "problemTitle": "Título técnico curto e claro do problema",
  "problemSignature": "Assinatura dos sintomas e mensagens de erro exibidas na tela",
  "steps": ["Passo 1: ...", "Passo 2: ...", "Passo 3: ..."],
  "problemSolutionScore": 0-100
}
SINTOMAS DO CLIENTE: ${anonymizedProblem || '(Extraia da orientação abaixo)'}
ORIENTAÇÃO DO TÉCNICO: ${anonymizedSolution}`;

      const res = await model.generateContent(prompt);
      const rawJson = String(res?.response?.text?.() || '').trim();
      const parsed = JSON.parse(rawJson.replace(/^```json\s*|\s*```$/g, ''));
      if (
        parsed &&
        typeof parsed.problemTitle === 'string' &&
        Array.isArray(parsed.steps) &&
        parsed.steps.length >= 2
      ) {
        aiExtracted = parsed;
      }
    } catch {
      // Fallback determinístico resiliente (ou mock de teste do planejador)
    }
  }

  if (aiExtracted?.isReusableTechnicalOrOperationalKnowledge === false && !hasExplicitRagIntent) {
    return {
      shouldLearn: false,
      isTrivial: true,
      reason: 'Conteúdo avaliado como específico/efêmero sem regra reutilizável.',
      problemTitle: null,
      problemSignature: null,
      steps: [],
      stepByStepPreview: null,
      formattedMarkdown: '',
      problemSolutionScore: Number(aiExtracted.problemSolutionScore || 30)
    };
  }

  const rawTitle = aiExtracted?.problemTitle || synthesizeProblemTitle({ anonymizedProblem, anonymizedSolution });
  const problemTitle = ensureNoTrailingPeriod(runSanitize(rawTitle, false));

  const rawSignature =
    aiExtracted?.problemSignature ||
    anonymizedProblem ||
    `Ocorrência relacionada a: ${problemTitle}`;
  const problemSignature = ensureSentenceEnd(runSanitize(rawSignature, false));

  const rawSteps = Array.isArray(aiExtracted?.steps) && aiExtracted.steps.length >= 2
    ? aiExtracted.steps.map((s, idx) => {
        const cleaned = runSanitize(String(s || '').replace(/^Passo\s*\d+\s*[:.-]\s*/i, ''), false);
        return `Passo ${idx + 1}: ${ensureSentenceEnd(cleaned)}`;
      })
    : splitTechnicalSolutionIntoSteps(anonymizedSolution, anonymizedProblem);

  const steps = rawSteps.filter((s) => s.length >= 12);

  // Ranking heurístico + IA (0..100) medindo clareza, completude passo a passo e alinhamento Problema <-> Solução
  let heuristicScore = 58;
  if (problemTitle.length >= 18) heuristicScore += 8;
  if (anonymizedProblem.length >= 15) heuristicScore += 10;
  if (steps.length >= 3) heuristicScore += 12;
  else if (steps.length === 2) heuristicScore += 7;

  const combinedText = `${problemTitle} ${problemSignature} ${steps.join(' ')}`;
  const actionMatches =
    combinedText.match(
      /\b(clique|abra|acesse|altere|ajuste|configur|reinicie|reabra|digite|pressione|localize|desconecte|reconecte|verifique|aguarde|chamado|escala|100%|services\.msc|spooler|paygo|datadivas|windows|pinpad|tef)\b/gi
    ) || [];
  heuristicScore += Math.min(14, actionMatches.length * 2);

  if (multimodalParts?.visionSummary || multimodalParts?.videoSummary || multimodalParts?.documentSummary) {
    heuristicScore += 4;
  }

  const finalScore = Math.max(
    0,
    Math.min(
      100,
      aiExtracted && typeof aiExtracted.problemSolutionScore === 'number'
        ? Math.round(heuristicScore * 0.55 + aiExtracted.problemSolutionScore * 0.45)
        : Math.round(heuristicScore)
    )
  );

  const stepByStepPreview = steps.join(' | ');
  const rawMarkdown = [
    `## Problema: ${problemTitle}`,
    `- **Sintomas e Assinatura do Problema**: ${problemSignature}`,
    `- **Solução Estruturada Passo a Passo**:`,
    ...steps.map((st) => `  - **${st.split(':')[0]}**: ${st.split(':').slice(1).join(':').trim()}`)
  ].join('\n');

  const formattedMarkdown = runSanitize(rawMarkdown, true);

  return {
    shouldLearn: finalScore >= DEFAULT_COPILOT_MIN_PROBLEM_SOLUTION_SCORE,
    isTrivial: false,
    reason:
      finalScore >= DEFAULT_COPILOT_MIN_PROBLEM_SOLUTION_SCORE
        ? `Conhecimento estruturado Problema ➔ Solução validado (Score: ${finalScore}/100).`
        : `Score Problema ➔ Solução (${finalScore}/100) abaixo do limiar mínimo de indexação (${DEFAULT_COPILOT_MIN_PROBLEM_SOLUTION_SCORE}).`,
    problemTitle,
    problemSignature,
    steps,
    stepByStepPreview,
    formattedMarkdown,
    problemSolutionScore: finalScore
  };
}

function resolveReusableAudioExtensionAndMime(rawMime = '', mediaUrl = '', fileName = '') {
  const cleanMime = String(rawMime || '').split(';')[0].trim().toLowerCase();
  const lowerHint = `${String(fileName || '').toLowerCase()} ${String(mediaUrl || '').split('?')[0].toLowerCase()}`;

  if (cleanMime === 'audio/ogg' || cleanMime === 'audio/opus' || /\.(ogg|opus)\b/.test(lowerHint)) {
    return { ext: 'ogg', contentType: 'audio/ogg; codecs=opus' };
  }
  if (cleanMime === 'audio/mp4' || cleanMime === 'audio/aac' || cleanMime === 'audio/x-m4a' || /\.(m4a|mp4|aac)\b/.test(lowerHint)) {
    return { ext: 'm4a', contentType: 'audio/mp4' };
  }
  if (cleanMime === 'audio/mpeg' || cleanMime === 'audio/mp3' || /\.mp3\b/.test(lowerHint)) {
    return { ext: 'mp3', contentType: 'audio/mpeg' };
  }
  if (cleanMime === 'audio/wav' || cleanMime === 'audio/x-wav' || /\.wav\b/.test(lowerHint)) {
    return { ext: 'wav', contentType: 'audio/wav' };
  }
  if (cleanMime === 'audio/webm' || cleanMime === 'video/webm' || /\.webm\b/.test(lowerHint)) {
    return { ext: 'webm', contentType: 'audio/webm' };
  }
  return { ext: 'ogg', contentType: 'audio/ogg; codecs=opus' };
}

/**
 * Persiste uma cópia permanente do áudio técnico aprovado no bucket `chat_media` do Supabase Storage
 * sob `rag-reusable-media/<tenantId>/<instanceId || 'global'>/<timestamp>_<hash>.<ext>`,
 * impedindo que URLs temporárias do CDN do WhatsApp expirem.
 */
export async function persistReusableAudioToStorage({
  supabase = defaultSupabase,
  tenantId,
  instanceId = null,
  audioBuffer = null,
  mediaBase64 = null,
  mediaUrl = null,
  mimeType = '',
  fileName = '',
  fetchFn = globalThis.fetch
} = {}) {
  if (!supabase?.storage || !tenantId) {
    return { ok: false, reason: 'Supabase Storage ou tenantId indisponível.' };
  }

  let resolvedBuffer = Buffer.isBuffer(audioBuffer) && audioBuffer.length > 0 ? audioBuffer : null;
  let detectedMime = mimeType;

  if (!resolvedBuffer && mediaBase64) {
    const str = String(mediaBase64).trim();
    if (str.startsWith('data:')) {
      const parsed = unwrapAndParseMediaInput(str);
      resolvedBuffer = parsed.buffer;
      detectedMime = detectedMime || parsed.inferredMime || '';
    } else {
      resolvedBuffer = Buffer.from(str.replace(/\s+/g, ''), 'base64');
    }
  }

  if (!resolvedBuffer && typeof mediaUrl === 'string' && mediaUrl.trim()) {
    const trimmedUrl = mediaUrl.trim();
    if (trimmedUrl.startsWith('data:')) {
      const parsed = unwrapAndParseMediaInput(trimmedUrl);
      resolvedBuffer = parsed.buffer;
      detectedMime = detectedMime || parsed.inferredMime || '';
    } else if (/^https?:\/\//i.test(trimmedUrl) && typeof fetchFn === 'function') {
      const res = await fetchFn(trimmedUrl, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) {
        return { ok: false, reason: `Falha HTTP ${res.status} ao baixar áudio para armazenamento permanente.` };
      }
      detectedMime = detectedMime || res.headers?.get?.('content-type') || '';
      resolvedBuffer = Buffer.from(await res.arrayBuffer());
    }
  }

  if (!resolvedBuffer || resolvedBuffer.length === 0) {
    return { ok: false, reason: 'Buffer de áudio ausente ou vazio para persistência.' };
  }

  const { ext, contentType } = resolveReusableAudioExtensionAndMime(detectedMime, mediaUrl, fileName);
  const safeScope = isValidUuid(instanceId) ? instanceId.trim() : 'global';
  const hash = crypto.createHash('sha256').update(resolvedBuffer).digest('hex').slice(0, 12);
  const storagePath = `${REUSABLE_AUDIO_STORAGE_PREFIX}/${tenantId}/${safeScope}/${Date.now()}_${hash}.${ext}`;

  const { error: uploadErr } = await supabase.storage
    .from('chat_media')
    .upload(storagePath, resolvedBuffer, {
      contentType,
      upsert: true
    });

  if (uploadErr) {
    return {
      ok: false,
      reason: `Erro ao gravar áudio permanente no Storage: ${uploadErr.message || uploadErr}`
    };
  }

  const { data: pubData } = supabase.storage.from('chat_media').getPublicUrl(storagePath);
  const publicUrl = pubData?.publicUrl || null;

  return {
    ok: Boolean(publicUrl),
    publicUrl,
    storagePath,
    mimeType: contentType,
    byteLength: resolvedBuffer.length,
    hash
  };
}

/**
 * Indexa um chunk atômico `Problema ➔ Solução` em `knowledge_chunks` (vinculado a documento `status: 'ready'`
 * escopado a `instance_id` quando aplicável, como `Suporte X-Point`), preservando `chunkId` individual
 * e metadados `has_reusable_audio`, `reusable_audio_url`, `problem_title` e scores.
 */
export async function indexStructuredProblemSolutionChunk({
  supabase = defaultSupabase,
  tenantId,
  instanceId = null,
  problemTitle,
  formattedMarkdown,
  problemSolutionScore = 85,
  audioQualityScore = null,
  hasReusableAudio = false,
  reusableAudioUrl = null,
  reusableAudioMime = null,
  reusableAudioTranscript = null,
  source = 'crm_copilot_problem_solution',
  operatorName = 'Técnico',
  conversationId = null,
  embedder = null
} = {}) {
  const safeInstanceId = isValidUuid(instanceId) ? instanceId.trim() : null;
  const cleanMarkdown = sanitizeRagText(formattedMarkdown);
  if (!cleanMarkdown || cleanMarkdown.length < 15) {
    return { ok: false, reason: 'Conteúdo Markdown insuficiente para indexação RAG.' };
  }

  // 1. Localiza ou cria o documento pai estruturado (status = 'ready') no escopo exato (tenant + instance)
  let docQuery = supabase
    .from('knowledge_documents')
    .select('id, name, instance_id, metadata')
    .eq('tenant_id', tenantId)
    .eq('name', STRUCTURED_RAG_DOC_TITLE);

  docQuery = safeInstanceId
    ? docQuery.eq('instance_id', safeInstanceId)
    : docQuery.is('instance_id', null);

  let { data: parentDoc } = await docQuery.order('created_at', { ascending: true }).limit(1).maybeSingle();

  if (!parentDoc?.id) {
    const { data: createdDoc, error: createErr } = await supabase
      .from('knowledge_documents')
      .insert({
        tenant_id: tenantId,
        instance_id: safeInstanceId,
        name: STRUCTURED_RAG_DOC_TITLE,
        type: 'text/markdown',
        status: 'ready',
        content_hash: computeNormalizedHash(cleanMarkdown),
        metadata: {
          source,
          category: 'Suporte Técnico & Procedimentos',
          instance_id: safeInstanceId,
          chunks_total: 0,
          chunks_processed: 0,
          rag_version: '3.0'
        }
      })
      .select('id, name, instance_id, metadata')
      .single();

    if (createErr || !createdDoc) {
      throw new Error(`Falha ao criar documento RAG estruturado: ${createErr?.message || 'erro_desconhecido'}`);
    }
    parentDoc = createdDoc;
  }

  const chunkHash = computeNormalizedHash(cleanMarkdown);
  const { data: existingDocChunks } = await supabase
    .from('knowledge_chunks')
    .select('id, chunk_index, content, metadata')
    .eq('tenant_id', tenantId)
    .eq('document_id', parentDoc.id);

  const existingList = Array.isArray(existingDocChunks) ? existingDocChunks : [];
  const duplicateChunk = existingList.find(
    (c) =>
      c?.metadata?.chunk_hash === chunkHash ||
      (problemTitle &&
        foldAccentsLower(c?.metadata?.problem_title || '') === foldAccentsLower(problemTitle))
  );

  const fullChunkContent = `[${STRUCTURED_RAG_DOC_TITLE} > ${problemTitle}]\n${cleanMarkdown}`;
  const transformer = embedder || (await ReusableRagEmbeddingsPipeline.getInstance());
  const embOut = await transformer(`${problemTitle}: ${cleanMarkdown}`, {
    pooling: 'mean',
    normalize: true
  });
  const embeddingVector = Array.from(embOut?.data || embOut);

  const chunkMetadata = {
    document_name: STRUCTURED_RAG_DOC_TITLE,
    section_title: problemTitle,
    category: 'Suporte Técnico & Procedimentos',
    problem_title: problemTitle,
    problem_solution_score: problemSolutionScore,
    audio_quality_score: audioQualityScore,
    has_reusable_audio: Boolean(hasReusableAudio && reusableAudioUrl),
    reusable_audio_url: hasReusableAudio && reusableAudioUrl ? reusableAudioUrl : null,
    reusable_audio_mime: hasReusableAudio && reusableAudioUrl ? reusableAudioMime : null,
    reusable_audio_transcript: hasReusableAudio && reusableAudioUrl ? reusableAudioTranscript : null,
    chunk_hash: chunkHash,
    instance_id: safeInstanceId,
    source,
    updated_by: operatorName || 'Técnico',
    ...(conversationId ? { origin_conversation_id: conversationId } : {}),
    updated_at: new Date().toISOString(),
    rag_version: '3.0'
  };

  let savedChunkId = null;
  if (duplicateChunk?.id) {
    // Preserva áudio reutilizável anterior caso a atualização atual seja apenas textual
    if (!chunkMetadata.has_reusable_audio && duplicateChunk.metadata?.has_reusable_audio && duplicateChunk.metadata?.reusable_audio_url) {
      chunkMetadata.has_reusable_audio = true;
      chunkMetadata.reusable_audio_url = duplicateChunk.metadata.reusable_audio_url;
      chunkMetadata.reusable_audio_mime = duplicateChunk.metadata.reusable_audio_mime || null;
      chunkMetadata.reusable_audio_transcript = duplicateChunk.metadata.reusable_audio_transcript || null;
      chunkMetadata.audio_quality_score = duplicateChunk.metadata.audio_quality_score ?? audioQualityScore;
    }
    await supabase
      .from('knowledge_chunks')
      .update({
        content: fullChunkContent,
        embedding: embeddingVector,
        metadata: chunkMetadata
      })
      .eq('id', duplicateChunk.id)
      .eq('tenant_id', tenantId);
    savedChunkId = duplicateChunk.id;
  } else {
    const { data: insertedChunk, error: insErr } = await supabase
      .from('knowledge_chunks')
      .insert({
        document_id: parentDoc.id,
        tenant_id: tenantId,
        instance_id: safeInstanceId,
        chunk_index: existingList.length,
        content: fullChunkContent,
        embedding: embeddingVector,
        metadata: chunkMetadata
      })
      .select('id')
      .single();

    if (insErr || !insertedChunk?.id) {
      throw new Error(`Falha ao inserir chunk Problema➔Solução: ${insErr?.message || 'erro_desconhecido'}`);
    }
    savedChunkId = insertedChunk.id;
  }

  const totalChunksNow = duplicateChunk?.id ? existingList.length : existingList.length + 1;
  await supabase
    .from('knowledge_documents')
    .update({
      status: 'ready',
      metadata: {
        ...(parentDoc.metadata || {}),
        chunks_total: totalChunksNow,
        chunks_processed: totalChunksNow,
        last_update: new Date().toISOString()
      }
    })
    .eq('id', parentDoc.id)
    .eq('tenant_id', tenantId);

  return {
    ok: true,
    documentId: parentDoc.id,
    chunkId: savedChunkId,
    instanceId: safeInstanceId,
    metadata: chunkMetadata
  };
}

/**
 * Pipeline completo de aprendizado contínuo + avaliação de áudio reutilizável para o Copiloto CRM (`Conversar com IA`).
 */
export async function processTechnicianKnowledgeAndAudioForRag({
  supabase = defaultSupabase,
  genAI = null,
  tenantId,
  instanceId = null,
  isTechnicalSupport = false,
  conversationId = null,
  contact = null,
  operatorName = 'Técnico',
  instructionText = '',
  multimodalExtracted = {},
  primaryAudioAttachment = null,
  recentMessages = [],
  autoLearnRag = true,
  audioReusePolicy = 'auto',
  hasExplicitRagIntent = false,
  minProblemSolutionScore = DEFAULT_COPILOT_MIN_PROBLEM_SOLUTION_SCORE,
  minAudioQualityScore = DEFAULT_COPILOT_REUSABLE_AUDIO_MIN_QUALITY_SCORE,
  minAudioProblemSolutionScore = DEFAULT_COPILOT_REUSABLE_AUDIO_MIN_PS_SCORE,
  source = 'crm_copilot_conversation_steering',
  sanitizeFn = null,
  embedder = null,
  fetchFn = globalThis.fetch
} = {}) {
  if (autoLearnRag === false) {
    return {
      learned: false,
      problemTitle: null,
      stepByStepPreview: null,
      problemSolutionScore: 0,
      audioQualityScore: null,
      audioReusableApproved: false,
      audioStatusReason: 'Aprendizado automático na Base RAG desativado neste envio (autoLearnRag = false).',
      chunkId: null,
      documentId: null,
      reusableAudioUrl: null
    };
  }

  const extractedKnowledge = await extractStructuredProblemSolutionKnowledge({
    genAI,
    operatorInstruction: instructionText,
    multimodalParts: multimodalExtracted,
    recentMessages,
    contact,
    isTechnicalSupport,
    hasExplicitRagIntent,
    sanitizeFn
  });

  if (!extractedKnowledge.shouldLearn || extractedKnowledge.problemSolutionScore < minProblemSolutionScore) {
    return {
      learned: false,
      problemTitle: extractedKnowledge.problemTitle || null,
      stepByStepPreview: extractedKnowledge.stepByStepPreview || null,
      problemSolutionScore: extractedKnowledge.problemSolutionScore || 0,
      audioQualityScore: null,
      audioReusableApproved: false,
      audioStatusReason: extractedKnowledge.reason,
      chunkId: null,
      documentId: null,
      reusableAudioUrl: null
    };
  }

  let audioQualityScore = null;
  let audioReusableApproved = false;
  let audioStatusReason = 'Nenhum áudio anexado pelo operador (conhecimento salvo em texto estruturado).';
  let reusableAudioUrl = null;
  let reusableAudioMime = null;
  let reusableAudioTranscript = null;

  const audioTranscript = String(
    primaryAudioAttachment?.transcript || multimodalExtracted?.transcript || ''
  ).trim();

  if (primaryAudioAttachment && audioTranscript) {
    const audioEval = await evaluateTechnicianAudioReusability({
      transcript: audioTranscript,
      durationSeconds: primaryAudioAttachment.durationSeconds ?? null,
      problemSolutionScore: extractedKnowledge.problemSolutionScore,
      audioReusePolicy,
      minAudioQualityScore,
      minProblemSolutionScore: minAudioProblemSolutionScore,
      contact,
      genAI
    });

    audioQualityScore = audioEval.audioQualityScore;
    audioStatusReason = audioEval.reason;

    if (audioEval.approvedForClientAudioReuse) {
      const storageRes = await persistReusableAudioToStorage({
        supabase,
        tenantId,
        instanceId,
        audioBuffer: primaryAudioAttachment.audioBuffer || null,
        mediaBase64: primaryAudioAttachment.mediaBase64 || null,
        mediaUrl: primaryAudioAttachment.mediaUrl || null,
        mimeType: primaryAudioAttachment.mediaMimeType || '',
        fileName: primaryAudioAttachment.fileName || '',
        fetchFn
      });

      if (storageRes.ok && storageRes.publicUrl) {
        audioReusableApproved = true;
        reusableAudioUrl = storageRes.publicUrl;
        reusableAudioMime = storageRes.mimeType;
        reusableAudioTranscript = audioTranscript;
      } else {
        audioReusableApproved = false;
        audioStatusReason = `Áudio aprovado no mérito, porém não pôde ser copiado ao Storage permanente (${storageRes.reason}); salvo apenas texto no RAG.`;
      }
    }
  }

  const indexed = await indexStructuredProblemSolutionChunk({
    supabase,
    tenantId,
    instanceId,
    problemTitle: extractedKnowledge.problemTitle,
    formattedMarkdown: extractedKnowledge.formattedMarkdown,
    problemSolutionScore: extractedKnowledge.problemSolutionScore,
    audioQualityScore,
    hasReusableAudio: audioReusableApproved,
    reusableAudioUrl,
    reusableAudioMime,
    reusableAudioTranscript,
    source,
    operatorName,
    conversationId,
    embedder
  });

  return {
    learned: Boolean(indexed?.ok),
    problemTitle: extractedKnowledge.problemTitle,
    stepByStepPreview: extractedKnowledge.stepByStepPreview,
    problemSolutionScore: extractedKnowledge.problemSolutionScore,
    audioQualityScore,
    audioReusableApproved,
    audioStatusReason,
    chunkId: indexed?.chunkId || null,
    documentId: indexed?.documentId || null,
    reusableAudioUrl
  };
}

/**
 * Captura assíncrona em background de áudios enviados diretamente por técnicos humanos no chat do WhatsApp (`fromMe` `audioMessage`).
 * Se resolver um problema claro das mensagens recentes (`problemSolutionScore >= 82`), indexa o Passo a Passo anonimizado no RAG;
 * e se o áudio for 100% genérico, didático e sem saudações nominais como "Oi João" (`audioQualityScore >= 88`),
 * salva o buffer permanentemente em `chat_media` e vincula `reusable_audio_url` ao chunk!
 */
export async function learnFromHumanTechnicianChatAudio({
  supabase = defaultSupabase,
  tenantId,
  instanceId = null,
  conversationId,
  messageId = null,
  transcription = '',
  audioBuffer = null,
  mediaUrl = '',
  mimeType = '',
  durationSeconds = null,
  genAI = undefined,
  embedder = null,
  fetchFn = globalThis.fetch
} = {}) {
  const cleanTranscript = String(transcription || '').trim();
  if (!tenantId || !conversationId || !cleanTranscript || cleanTranscript === EMPTY_AUDIO_PLACEHOLDER) {
    return { learned: false, reason: 'missing_context_or_empty_transcript' };
  }

  // Carrega conversa, contato, instância, bots e mensagens recentes para contextualizar o problema
  const [convRes, instRes, botsRes, msgsRes] = await Promise.all([
    supabase
      .from('conversations')
      .select('id, instance_id, contact_id')
      .eq('id', conversationId)
      .eq('tenant_id', tenantId)
      .maybeSingle(),
    instanceId && isValidUuid(instanceId)
      ? supabase
          .from('whatsapp_instances')
          .select('id, name, display_name, settings')
          .eq('id', instanceId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from('bots')
      .select('id, name, role, category, description, status, channels, settings')
      .eq('tenant_id', tenantId),
    supabase
      .from('messages')
      .select('id, sender_type, direction, message_type, text_content, transcription, media_url, media_metadata, metadata, raw_payload, timestamp')
      .eq('tenant_id', tenantId)
      .eq('conversation_id', conversationId)
      .neq('sender_type', 'system')
      .order('timestamp', { ascending: false })
      .limit(16)
  ]);

  const recentDesc = Array.isArray(msgsRes?.data) ? msgsRes.data : [];
  // Proteção contra loop: jamais reaprender um áudio que já veio do próprio despacho automático de áudio RAG!
  const selfRow = messageId ? recentDesc.find((m) => m.id === messageId) : null;
  if (
    selfRow &&
    (selfRow.sender_type === 'bot' ||
      selfRow.metadata?.source === 'rag_reusable_technician_audio' ||
      selfRow.media_metadata?.source === 'rag_reusable_technician_audio' ||
      selfRow.raw_payload?.metadata?.source === 'rag_reusable_technician_audio')
  ) {
    return { learned: false, reason: 'already_reusable_rag_bot_audio' };
  }

  const contactId = convRes?.data?.contact_id || null;
  const contactRes = contactId
    ? await supabase
        .from('contacts')
        .select('*')
        .eq('id', contactId)
        .eq('tenant_id', tenantId)
        .maybeSingle()
    : { data: null };

  const effectiveInstanceId = convRes?.data?.instance_id || instanceId || null;
  const boundBots = (Array.isArray(botsRes?.data) ? botsRes.data : []).filter(
    (b) => b && b.status !== 'inactive' && Array.isArray(b.channels) && b.channels.includes(effectiveInstanceId)
  );
  const isTechSupport = isTechnicalSupportContext({
    botSettings: boundBots[0] || null,
    instanceConfig: instRes?.data || null,
    instanceId: effectiveInstanceId || '',
    instanceName: instRes?.data?.display_name || instRes?.data?.name || ''
  });
  const isolateInboxRag = Boolean(
    isTechSupport || instRes?.data?.settings?.isolate_inbox_rag === true
  );
  const targetRagInstanceId =
    isolateInboxRag && isValidUuid(effectiveInstanceId) ? effectiveInstanceId : null;

  let resolvedGenAI = genAI;
  if (resolvedGenAI === undefined && !embedder) {
    try {
      const key = await resolveServerOrTenantGeminiKey(supabase, tenantId);
      const cleanKey = decryptGeminiKey(typeof key === 'string' ? key : key?.apiKey || '');
      if (cleanKey && cleanKey.length >= 25 && (cleanKey.startsWith('AIza') || cleanKey.startsWith('AQ.'))) {
        resolvedGenAI = new GoogleGenerativeAI(cleanKey);
      }
    } catch {
      resolvedGenAI = null;
    }
  }

  const recentChronological = [...recentDesc]
    .filter((m) => !messageId || m.id !== messageId)
    .reverse();

  return await processTechnicianKnowledgeAndAudioForRag({
    supabase,
    genAI: resolvedGenAI || null,
    tenantId,
    instanceId: targetRagInstanceId,
    isTechnicalSupport: isTechSupport,
    conversationId,
    contact: contactRes?.data || null,
    operatorName: 'Técnico Humano (Chat)',
    instructionText: '',
    multimodalExtracted: { transcript: cleanTranscript },
    primaryAudioAttachment: {
      transcript: cleanTranscript,
      audioBuffer,
      mediaUrl,
      mediaMimeType: mimeType,
      durationSeconds
    },
    recentMessages: recentChronological,
    autoLearnRag: true,
    audioReusePolicy: 'auto',
    minProblemSolutionScore: DEFAULT_HUMAN_CHAT_MIN_PROBLEM_SOLUTION_SCORE,
    minAudioQualityScore: DEFAULT_HUMAN_CHAT_REUSABLE_AUDIO_MIN_QUALITY_SCORE,
    minAudioProblemSolutionScore: DEFAULT_HUMAN_CHAT_MIN_PROBLEM_SOLUTION_SCORE,
    source: 'human_technician_chat_audio',
    embedder,
    fetchFn
  });
}

function hasExactSymptomKeywordOverlap(queryText = '', problemTitle = '', chunkContent = '') {
  const queryNorm = normalizeForComparison(queryText);
  if (!queryNorm) return false;

  const stop = new Set([
    'para', 'como', 'onde', 'qual', 'quais', 'quando', 'estou', 'esta', 'estao',
    'problema', 'erro', 'sistema', 'cliente', 'loja', 'ajuda', 'favor', 'muito',
    'depois', 'apos', 'fazer', 'troquei', 'trocamos', 'nosso', 'nossa', 'caixa'
  ]);
  const titleTokens = normalizeForComparison(`${problemTitle} ${chunkContent.slice(0, 220)}`)
    .split(' ')
    .filter((t) => t.length >= 4 && !stop.has(t));

  if (titleTokens.length === 0) return false;
  const uniqueTitleTokens = Array.from(new Set(titleTokens));
  const matched = uniqueTitleTokens.filter((tk) => queryNorm.includes(tk));
  return matched.length >= 2 && matched.length / Math.min(uniqueTitleTokens.length, 5) >= 0.4;
}

/**
 * Filtra com rigor máximo os candidatos de áudio técnico reutilizável recuperados no RAG:
 * 1) `vector_similarity >= 0.82` (ou overlap exato de palavras-chave do sintoma + `similarity >= 0.88`);
 * 2) Verifica o histórico recente de mensagens da conversa para JAMAIS reenviar um áudio/chunk já enviado!
 */
export function selectEligibleReusableRagAudioCandidates({
  semanticMatches = [],
  queryText = '',
  recentMessages = [],
  maxCandidates = 2
} = {}) {
  if (!Array.isArray(semanticMatches) || semanticMatches.length === 0) {
    return [];
  }

  const alreadySentChunkIds = new Set();
  const alreadySentAudioUrls = new Set();

  for (const m of Array.isArray(recentMessages) ? recentMessages : []) {
    if (!m) continue;
    const isOutbound =
      m.direction === 'outbound' ||
      m.sender_type === 'bot' ||
      m.sender_type === 'human' ||
      m.sender_type === 'automation';
    if (!isOutbound) continue;

    if (m.media_url) {
      alreadySentAudioUrls.add(String(m.media_url).trim());
    }
    const sentChunkId =
      m.metadata?.rag_audio_chunk_id ||
      m.media_metadata?.rag_audio_chunk_id ||
      m.raw_payload?.metadata?.rag_audio_chunk_id ||
      m.raw_payload?.rag_audio_chunk_id ||
      null;
    if (sentChunkId) {
      alreadySentChunkIds.add(String(sentChunkId).trim());
    }
  }

  const eligible = [];
  const seenUrls = new Set();

  for (const chunk of semanticMatches) {
    if (!chunk || typeof chunk !== 'object') continue;
    const meta = chunk.metadata && typeof chunk.metadata === 'object' ? chunk.metadata : {};
    const hasAudio = meta.has_reusable_audio === true;
    const audioUrl = typeof meta.reusable_audio_url === 'string' ? meta.reusable_audio_url.trim() : '';
    const chunkId = String(chunk.id || '').trim();

    if (!hasAudio || !audioUrl || !chunkId) continue;
    if (alreadySentChunkIds.has(chunkId) || alreadySentAudioUrls.has(audioUrl) || seenUrls.has(audioUrl)) {
      continue;
    }

    const vectorSim = Number(chunk.vector_similarity || 0);
    const compositeSim = Number(chunk.similarity || vectorSim || 0);
    const problemTitle = String(meta.problem_title || chunk.section || 'Procedimento Técnico').trim();
    const hasSymptomMatch = hasExactSymptomKeywordOverlap(queryText, problemTitle, chunk.content || '');

    const passesStrictSimilarity =
      vectorSim >= STRICT_VECTOR_SIMILARITY_THRESHOLD ||
      (hasSymptomMatch && compositeSim >= STRICT_COMPOSITE_SIMILARITY_WITH_EXACT_SYMPTOM_THRESHOLD);

    if (!passesStrictSimilarity) continue;

    seenUrls.add(audioUrl);
    eligible.push({
      chunkId,
      audioUrl,
      mimeType: String(meta.reusable_audio_mime || 'audio/ogg; codecs=opus').trim(),
      transcript: String(meta.reusable_audio_transcript || '').trim(),
      problemTitle,
      vectorSimilarity: vectorSim,
      similarity: compositeSim
    });

    if (eligible.length >= maxCandidates) break;
  }

  return eligible;
}

/**
 * Constrói o bloco de instrução ultra-estrita injetado no turno do LLM quando há candidato(s)
 * de áudio técnico gravado pelo time que passaram no gate `vector_similarity >= 0.82`.
 */
export function buildReusableRagAudioPromptDirective(candidates = []) {
  if (!Array.isArray(candidates) || candidates.length === 0) return '';

  const candidateLines = candidates
    .map(
      (c, i) =>
        `  ${i + 1}. Tag de Disparo: \`[${REUSABLE_AUDIO_TAG_NAME}:${c.chunkId}]\` | Problema Exato: "${c.problemTitle}" (Similaridade Vetorial: ${c.vectorSimilarity.toFixed(2)})${
          c.transcript ? `\n     Resumo falado no áudio: "${c.transcript.slice(0, 260)}"` : ''
        }`
    )
    .join('\n');

  return (
    `\n\n### ÁUDIO TÉCNICO EXPLICATIVO GRAVADO PELO TIME (GATE ULTRA-ESTRITO DE SIMILARIDADE) ###\n` +
    `Existe(m) áudio(s) técnico(s) oficial(is) gravado(s) pela nossa equipe técnica que atingiram alta similaridade com esta conversa:\n` +
    `${candidateLines}\n\n` +
    `REGRAS INVIOLÁVEIS PARA DECIDIR SE ENVIA O ÁUDIO:\n` +
    `1. **SOMENTE SE** o problema relatado pelo cliente agora for genuinamente **EXATAMENTE O MESMO problema técnico** descrito em "Problema Exato" acima (mesma causa e mesmo procedimento — se houver qualquer dúvida ou se for apenas parecido/outro contexto, NÃO envie o áudio!).\n` +
    `2. Quando for exatamente o mesmo problema técnico:\n` +
    `   - Resuma os passos principais de forma clara, acolhedora e objetiva no texto;\n` +
    `   - Inclua ao final uma transição natural e cordial, como: *"Vou te enviar logo abaixo também um áudio rápido gravado pelo nosso time técnico explicando esse procedimento na prática para facilitar aí para você:"* (JAMAIS mencione outros clientes ou outras lojas!);\n` +
    `   - E anexe EXATAMENTE a tag correspondente (ex.: \`[${REUSABLE_AUDIO_TAG_NAME}:${candidates[0].chunkId}]\`) no finalzinho da sua resposta (ela será removida do texto visível e disparará o áudio automaticamente logo após sua mensagem).\n`
  );
}

/**
 * Intercepta e remove a tag `[ENVIAR_AUDIO_TECNICO_RAG:<chunk_id>]` do texto de saída da IA,
 * validando o `<chunk_id>` contra os candidatos elegíveis aprovados pelo gate estrito.
 */
export function resolveReusableRagAudioDirective(rawResponseText = '', eligibleCandidates = []) {
  const original = String(rawResponseText || '');
  let matchedChunkId = null;

  const cleanText = original
    .replace(REUSABLE_AUDIO_TAG_REGEX, (_full, capturedId) => {
      if (!matchedChunkId && capturedId) {
        matchedChunkId = String(capturedId).trim().replace(/^['"`<>]+|['"`<>]+$/g, '');
      }
      return '';
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!matchedChunkId) {
    return {
      cleanText,
      tagFound: false,
      chunkId: null,
      reusableRagAudio: null
    };
  }

  const candidateList = Array.isArray(eligibleCandidates) ? eligibleCandidates : [];
  const matched = candidateList.find((c) => String(c?.chunkId || '').trim() === matchedChunkId) || null;

  return {
    cleanText,
    tagFound: true,
    chunkId: matchedChunkId,
    reusableRagAudio: matched
      ? {
          chunkId: matched.chunkId,
          audioUrl: matched.audioUrl,
          mimeType: matched.mimeType || 'audio/ogg; codecs=opus',
          transcript: matched.transcript || '',
          problemTitle: matched.problemTitle || null
        }
      : null
  };
}

function normalizeWhatsAppOutboundAudioMime(mimeType = '', audioUrl = '') {
  const lowerMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
  const lowerUrl = String(audioUrl || '').split('?')[0].toLowerCase();

  if (lowerMime === 'audio/mp4' || lowerMime === 'audio/aac' || lowerMime === 'audio/x-m4a' || /\.(m4a|mp4|aac)$/.test(lowerUrl)) {
    return 'audio/mp4';
  }
  if (lowerMime === 'audio/mpeg' || lowerMime === 'audio/mp3' || /\.mp3$/.test(lowerUrl)) {
    return 'audio/mpeg';
  }
  if (lowerMime === 'audio/wav' || /\.wav$/.test(lowerUrl)) {
    return 'audio/wav';
  }
  return 'audio/ogg; codecs=opus';
}

async function tryConvertWebmBufferToOggOpus(webmBuffer) {
  const stamp = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const tempIn = path.join(os.tmpdir(), `rag_in_${stamp}.webm`);
  const tempOut = path.join(os.tmpdir(), `rag_out_${stamp}.ogg`);
  try {
    fs.writeFileSync(tempIn, webmBuffer);
    await new Promise((resolve, reject) => {
      ffmpeg(tempIn)
        .audioCodec('libopus')
        .audioChannels(1)
        .audioFrequency(16000)
        .outputOptions([
          '-avoid_negative_ts make_zero',
          '-map_metadata -1',
          '-b:a 24k',
          '-vbr on',
          '-compression_level 10',
          '-application voip'
        ])
        .format('ogg')
        .on('end', resolve)
        .on('error', reject)
        .save(tempOut);
    });
    if (fs.existsSync(tempOut)) {
      const oggBuf = fs.readFileSync(tempOut);
      if (oggBuf.length > 0) return oggBuf;
    }
  } catch {
    // Caso ffmpeg não esteja disponível no host local/teste, mantém fallback seguro
  } finally {
    try { if (fs.existsSync(tempIn)) fs.unlinkSync(tempIn); } catch {}
    try { if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut); } catch {}
  }
  return null;
}

/**
 * Envia o áudio técnico reutilizável aprovado logo após a mensagem de texto da IA via Baileys / SessionManager
 * (convertendo `.webm` para `.ogg` Opus quando possível para reprodução PTT nativa no WhatsApp Android/iOS/Web)
 * e grava o registro outbound em `messages` com `metadata: { source: 'rag_reusable_technician_audio', rag_audio_chunk_id: chunkId }`.
 */
export async function dispatchReusableRagAudioToCustomer({
  supabase = defaultSupabase,
  isCustomDb = false,
  skipLiveRealtime = false,
  tenantId,
  instanceId,
  conversationId,
  jid,
  botSettings = null,
  sock = null,
  isSocketReady = false,
  reusableRagAudio,
  fetchFn = globalThis.fetch
} = {}) {
  if (!reusableRagAudio?.audioUrl || !reusableRagAudio?.chunkId || !jid) {
    return { sent: false, reason: 'missing_audio_or_jid' };
  }

  const { chunkId, audioUrl, mimeType, transcript, problemTitle } = reusableRagAudio;
  let effectiveMime = normalizeWhatsAppOutboundAudioMime(mimeType, audioUrl);
  let audioBuffer = null;

  try {
    if (audioUrl.startsWith('data:')) {
      const parsed = unwrapAndParseMediaInput(audioUrl);
      audioBuffer = parsed.buffer;
    } else if (/^https?:\/\//i.test(audioUrl) && typeof fetchFn === 'function') {
      const resp = await fetchFn(audioUrl, { signal: AbortSignal.timeout(12000) });
      if (resp.ok) {
        audioBuffer = Buffer.from(await resp.arrayBuffer());
      }
    }
  } catch {
    audioBuffer = null;
  }

  const isWebmSource =
    String(mimeType || '').toLowerCase().includes('webm') ||
    /\.webm(?:\?|$)/i.test(audioUrl);

  if (audioBuffer && audioBuffer.length > 0 && isWebmSource) {
    const convertedOgg = await tryConvertWebmBufferToOggOpus(audioBuffer);
    if (convertedOgg) {
      audioBuffer = convertedOgg;
      effectiveMime = 'audio/ogg; codecs=opus';
    }
  }

  const baileysPayload =
    audioBuffer && audioBuffer.length > 0
      ? {
          audio: audioBuffer,
          mimetype: effectiveMime,
          ptt: true
        }
      : buildWhatsAppMessage({
          messageType: 'audio',
          mediaUrl: audioUrl,
          mimetype: effectiveMime,
          ptt: true
        });

  const audioOutboundId = generateSafeMessageId(sock);
  const ragAudioMeta = {
    source: 'rag_reusable_technician_audio',
    rag_audio_chunk_id: chunkId,
    ...(problemTitle ? { problem_title: problemTitle } : {})
  };

  if (!isCustomDb && instanceId) {
    try {
      const { EventProcessor } = await import('../event-processor/index.js');
      registerDispatchCacheEntry({
        instanceId,
        whatsappMessageId: audioOutboundId,
        classification: {
          isBot: true,
          botName: botSettings?.name || 'Luna IA',
          botId: botSettings?.id || null
        },
        EventProcessor
      });
    } catch {}
  }

  let msgResult = null;
  let queuedToOutbox = false;

  const enqueueAudioFallback = async () => {
    queuedToOutbox = true;
    try {
      const { default: sManager } = !isCustomDb
        ? await import('../session-manager/index.js')
        : { default: null };
      if (!isCustomDb && sManager && typeof sManager.enqueueMessage === 'function') {
        await sManager.enqueueMessage(instanceId, {
          targetJid: jid,
          type: 'media',
          mediaUrl: audioUrl,
          options: {
            messageId: audioOutboundId,
            isBot: true,
            isAutomation: true,
            senderType: 'bot',
            botName: botSettings?.name || 'Luna IA',
            botId: botSettings?.id || null,
            messageType: 'audio',
            mimetype: effectiveMime,
            ptt: true,
            metadata: ragAudioMeta
          }
        });
      } else {
        await supabase.from('wa_outgoing_messages').insert({
          tenant_id: tenantId,
          instance_id: instanceId,
          chat_jid: jid,
          message_type: 'media',
          body: '',
          media_url: audioUrl,
          status: 'pending',
          priority: 1,
          options: {
            messageId: audioOutboundId,
            isBot: true,
            isAutomation: true,
            senderType: 'bot',
            botName: botSettings?.name || 'Luna IA',
            botId: botSettings?.id || null,
            messageType: 'audio',
            mimetype: effectiveMime,
            ptt: true,
            metadata: ragAudioMeta
          }
        });
      }
    } catch (enqErr) {
      console.warn('[ReusableRagMedia] Aviso ao enfileirar áudio técnico no outbox:', enqErr?.message || enqErr);
    }
  };

  const sendFn = sock?.sendMessage || sock?.originalSendMessage;
  if (isSocketReady && typeof sendFn === 'function') {
    try {
      await sock.sendPresenceUpdate?.('recording', jid).catch?.(() => {});
      msgResult = await sendFn(jid, baileysPayload, {
        messageId: audioOutboundId,
        isBot: true,
        botName: botSettings?.name || 'Luna IA',
        botId: botSettings?.id || null
      });
      await sock.sendPresenceUpdate?.('paused', jid).catch?.(() => {});
    } catch (err) {
      console.warn('[ReusableRagMedia] Oscilação ao enviar áudio técnico direto no socket, acionando fallback outbox:', err?.message || err);
      await enqueueAudioFallback();
    }
  } else {
    await enqueueAudioFallback();
  }

  const finalWaId = msgResult?.key?.id || audioOutboundId;
  const baseAudioRow = {
    tenant_id: tenantId,
    instance_id: instanceId,
    conversation_id: conversationId,
    direction: 'outbound',
    message_type: 'audio',
    status: msgResult?.key?.id && !queuedToOutbox ? 'sent' : 'pending',
    text_content: '🎵 Áudio',
    media_url: audioUrl,
    transcription: transcript || null,
    whatsapp_message_id: finalWaId,
    sender_type: 'bot',
    media_metadata: {
      mime_type: effectiveMime,
      is_voice_note: true,
      ...ragAudioMeta
    },
    raw_payload: {
      ...(msgResult && typeof msgResult === 'object' ? msgResult : { fallback: queuedToOutbox }),
      bot_name: botSettings?.name || 'Luna IA',
      bot_id: botSettings?.id || null,
      metadata: ragAudioMeta
    }
  };

  let savedAudioMsg = null;
  const firstInsert = await supabase
    .from('messages')
    .insert({
      ...baseAudioRow,
      metadata: ragAudioMeta
    })
    .select('*')
    .maybeSingle();

  if (
    firstInsert?.error &&
    (firstInsert.error.code === 'PGRST204' ||
      /column\s+"?metadata"?|'metadata'/i.test(String(firstInsert.error.message || '')))
  ) {
    const retryInsert = await supabase
      .from('messages')
      .insert(baseAudioRow)
      .select('*')
      .maybeSingle();
    savedAudioMsg = retryInsert?.data || null;
  } else {
    savedAudioMsg = firstInsert?.data || null;
  }

  if (conversationId) {
    await supabase
      .from('conversations')
      .update({
        updated_at: new Date().toISOString(),
        last_message_at: new Date().toISOString(),
        last_message_preview: '🎵 Áudio explicativo técnico'
      })
      .eq('id', conversationId);
  }

  if (savedAudioMsg && !isCustomDb && !skipLiveRealtime) {
    try {
      const { default: realtime } = await import('../realtime-publisher/index.js');
      await realtime.publishInboxEvent(tenantId, 'message.new', {
        message: savedAudioMsg,
        contact_phone: String(jid).split('@')[0],
        conversation_id: conversationId
      });
    } catch {}
  }

  return {
    sent: Boolean(msgResult?.key?.id || queuedToOutbox),
    queued: queuedToOutbox,
    messageId: finalWaId,
    savedMessage: savedAudioMsg
  };
}
