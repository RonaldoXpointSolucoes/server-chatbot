import React, { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  X, BookOpen, Sparkles, UserCheck, MessageSquare, ExternalLink,
  ShieldCheck, AlertTriangle, Wrench, Loader2, Search, Lock, Globe,
  Calendar, ArrowRight, BrainCircuit, Copy, Check
} from 'lucide-react';
import { format } from 'date-fns';
import { supabase } from '../../services/supabase';
import {
  classifyAiMessageOrigin,
  describeRagSourceOriginType,
  type RagOriginConversationRef,
  type RagAttributedSource
} from '../../utils/ragProvenanceUtils.mjs';

const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';

interface ResolvedChunkProvenance {
  sourceIndex: number;
  loading: boolean;
  found: boolean;
  chunk: {
    chunk_id?: string | null;
    document_id?: string | null;
    instance_id?: string | null;
    document_name: string;
    section: string;
    source: string;
    content: string;
    updated_at?: string | null;
  } | null;
  document: {
    id: string;
    name: string;
    instance_id?: string | null;
    source?: string;
    scope: 'inbox' | 'global';
    last_update?: string | null;
  } | null;
  similarity?: number;
  matched_terms?: string[];
  origin_references: RagOriginConversationRef[];
  correction_reference?: {
    id: string;
    user_query?: string;
    original_response?: string;
    corrected_response?: string;
    created_at?: string;
  } | null;
}

interface RagReferenceInspectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  msg: any;
  tenantId: string | null | undefined;
  instanceId?: string | null;
  activeChat?: any;
  onJumpToOriginConversation: (origin: RagOriginConversationRef, auditedContext: {
    returnContactId?: string | null;
    returnConversationId?: string | null;
    returnInstanceId?: string | null;
    returnContactName?: string | null;
    returnMessageId?: string | null;
  }) => Promise<void> | void;
  onAlterarRaciocinio?: (msg: any) => void;
}

function formatSafeDateTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return format(d, 'dd/MM/yyyy HH:mm');
}

function tokenizeClientFallback(text = ''): string[] {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(\d{1,2})\s*vezes\b/g, '$1x')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((t) => (/\d/.test(t) || t.length >= 4));
}

export const RagReferenceInspectorModal: React.FC<RagReferenceInspectorModalProps> = ({
  isOpen,
  onClose,
  msg,
  tenantId,
  instanceId,
  activeChat,
  onJumpToOriginConversation,
  onAlterarRaciocinio
}) => {
  const [resolvedItems, setResolvedItems] = useState<ResolvedChunkProvenance[]>([]);
  const [confrontModeLoading, setConfrontModeLoading] = useState(false);
  const [confrontSearched, setConfrontSearched] = useState(false);
  const [jumpingKey, setJumpingKey] = useState<string | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const originSummary = classifyAiMessageOrigin(msg);

  const resolveSingleSourceFallbackSupabase = useCallback(
    async (src: RagAttributedSource, messageText: string) => {
      if (!tenantId) return null;
      let chunkRow: any = null;

      if (src.chunk_id) {
        const { data } = await supabase
          .from('knowledge_chunks')
          .select('id, document_id, instance_id, content, metadata')
          .eq('id', src.chunk_id)
          .eq('tenant_id', tenantId)
          .maybeSingle();
        if (data) chunkRow = data;
      }

      if (!chunkRow) {
        let docIds: string[] = [];
        if (src.document_id) {
          docIds = [src.document_id];
        } else if (src.document_name) {
          const { data: docs } = await supabase
            .from('knowledge_documents')
            .select('id, name, instance_id, metadata, created_at')
            .eq('tenant_id', tenantId)
            .eq('status', 'ready')
            .ilike('name', `%${src.document_name.slice(0, 60)}%`)
            .limit(8);
          docIds = (docs || []).map((d: any) => d.id);
        }

        if (docIds.length > 0) {
          const { data: chunks } = await supabase
            .from('knowledge_chunks')
            .select('id, document_id, instance_id, content, metadata')
            .eq('tenant_id', tenantId)
            .in('document_id', docIds)
            .limit(120);

          const targetTokens = new Set(
            tokenizeClientFallback(`${src.section || ''} ${src.chunk_excerpt || ''} ${messageText || ''}`)
          );
          let best: any = null;
          let bestScore = -1;
          for (const ch of chunks || []) {
            const cTokens = tokenizeClientFallback(ch.content || '');
            const shared = cTokens.filter((t) => targetTokens.has(t)).length;
            const secBonus =
              src.section &&
              String(ch.metadata?.section_title || '')
                .toLowerCase()
                .includes(src.section.toLowerCase())
                ? 3
                : 0;
            if (shared + secBonus > bestScore) {
              bestScore = shared + secBonus;
              best = ch;
            }
          }
          chunkRow = best;
        }
      }

      if (!chunkRow) return null;

      const cleanContent = String(chunkRow.content || '').replace(/^\[[^\]]+\]\s*/g, '').trim();
      let origins: RagOriginConversationRef[] = Array.isArray(chunkRow.metadata?.origin_references)
        ? chunkRow.metadata.origin_references
        : Array.isArray(src.origin_references)
        ? src.origin_references
        : [];

      if (origins.length === 0) {
        const tokens = tokenizeClientFallback(cleanContent)
          .sort((a, b) => (/\d/.test(b) ? 10 : 0) + b.length - ((/\d/.test(a) ? 10 : 0) + a.length))
          .slice(0, 4);
        if (tokens.length > 0) {
          let mq = supabase
            .from('messages')
            .select('id, conversation_id, instance_id, sender_type, text_content, transcription, raw_payload, timestamp')
            .eq('tenant_id', tenantId)
            .in('sender_type', ['human', 'agent']);
          const effInst = chunkRow.instance_id || instanceId;
          if (effInst) {
            mq = mq.eq('instance_id', effInst);
          }
          const orFilter = tokens.map((t) => `text_content.ilike.%${t}%`).join(',');
          const { data: humanMsgs } = await mq.or(orFilter).order('timestamp', { ascending: false }).limit(25);
          if (Array.isArray(humanMsgs) && humanMsgs.length > 0) {
            const chunkTokSet = new Set(tokenizeClientFallback(cleanContent));
            const scored = humanMsgs
              .map((hm: any) => {
                const rawTxt = String(hm.text_content || hm.transcription || '').replace(/^\*[^*\n:]{2,45}:?\*\s*\n+/g, '').trim();
                const hmToks = tokenizeClientFallback(rawTxt);
                const shared = hmToks.filter((t) => chunkTokSet.has(t));
                return { hm, rawTxt, sharedCount: new Set(shared).size, matched: Array.from(new Set(shared)).slice(0, 6) };
              })
              .filter((x) => x.sharedCount >= 2)
              .sort((a, b) => b.sharedCount - a.sharedCount)
              .slice(0, 2);

            if (scored.length > 0) {
              const convIds = Array.from(new Set(scored.map((s) => s.hm.conversation_id).filter(Boolean)));
              const { data: convRows } = await supabase
                .from('conversations')
                .select('id, instance_id, contact_id, contact:contacts(id, name, custom_name, push_name, phone)')
                .eq('tenant_id', tenantId)
                .in('id', convIds);
              const convMap = new Map<string, any>();
              for (const cr of convRows || []) {
                const ct = Array.isArray(cr.contact) ? cr.contact[0] : cr.contact;
                convMap.set(cr.id, {
                  instance_id: cr.instance_id,
                  contact_id: cr.contact_id || ct?.id || null,
                  contact_name: ct?.custom_name || ct?.name || ct?.push_name || ct?.phone || 'Cliente',
                  contact_phone: ct?.phone || null
                });
              }
              origins = scored.map(({ hm, rawTxt, matched }) => {
                const cm = convMap.get(hm.conversation_id) || {};
                const sigMatch = String(hm.text_content || '').match(/^\*([^*\n:]{2,45}):?\*\s*\n+/);
                const opName = hm.raw_payload?.operator_name || (sigMatch ? sigMatch[1].trim() : 'Atendente Humano');
                return {
                  conversation_id: hm.conversation_id,
                  message_id: hm.id,
                  instance_id: cm.instance_id || hm.instance_id || effInst || null,
                  contact_id: cm.contact_id || null,
                  contact_name: cm.contact_name || 'Cliente',
                  contact_phone: cm.contact_phone || null,
                  operator_name: opName,
                  timestamp: hm.timestamp,
                  human_answer_excerpt: rawTxt.slice(0, 320),
                  matched_terms: matched
                };
              });
            }
          }
        }
      }

      return {
        found: true,
        chunk: {
          chunk_id: chunkRow.id,
          document_id: chunkRow.document_id,
          instance_id: chunkRow.instance_id,
          document_name: chunkRow.metadata?.document_name || src.document_name || 'Base RAG',
          section: chunkRow.metadata?.section_title || src.section || '',
          source: chunkRow.metadata?.source || src.source || 'rag',
          content: cleanContent,
          updated_at: chunkRow.metadata?.trained_at || null
        },
        document: null,
        origin_references: origins,
        correction_reference: null
      };
    },
    [tenantId, instanceId]
  );

  const resolveSingleSource = useCallback(
    async (src: RagAttributedSource, idx: number): Promise<ResolvedChunkProvenance> => {
      const messageText = String(msg?.text || msg?.text_content || '').trim();
      try {
        if (tenantId) {
          const res = await fetch(`${ENGINE_URL}/api/v1/knowledge/provenance/resolve`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-tenant-id': tenantId
            },
            body: JSON.stringify({
              tenantId,
              instanceId: src.instance_id || instanceId || null,
              chunkId: src.chunk_id || null,
              documentId: src.document_id || null,
              documentName: src.document_name || '',
              section: src.section || '',
              chunkExcerpt: src.chunk_excerpt || '',
              messageText
            })
          });
          if (res.ok) {
            const data = await res.json();
            if (data?.found && data?.chunk) {
              return {
                sourceIndex: idx,
                loading: false,
                found: true,
                chunk: data.chunk,
                document: data.document || null,
                similarity: src.similarity,
                matched_terms: src.matched_terms || [],
                origin_references:
                  Array.isArray(data.origin_references) && data.origin_references.length > 0
                    ? data.origin_references
                    : Array.isArray(src.origin_references)
                    ? src.origin_references
                    : [],
                correction_reference: data.correction_reference || null
              };
            }
          }
        }
      } catch (_) {}

      const supaFallback = await resolveSingleSourceFallbackSupabase(src, messageText).catch(() => null);
      if (supaFallback?.found && supaFallback.chunk) {
        return {
          sourceIndex: idx,
          loading: false,
          found: true,
          chunk: supaFallback.chunk,
          document: supaFallback.document,
          similarity: src.similarity,
          matched_terms: src.matched_terms || [],
          origin_references: supaFallback.origin_references,
          correction_reference: null
        };
      }

      return {
        sourceIndex: idx,
        loading: false,
        found: Boolean(src.chunk_excerpt),
        chunk: {
          chunk_id: src.chunk_id || null,
          document_id: src.document_id || null,
          instance_id: src.instance_id || instanceId || null,
          document_name: src.document_name || 'Base de Conhecimento RAG',
          section: src.section || '',
          source: src.source || 'rag',
          content: src.chunk_excerpt || '(Trecho completo não localizado — documento pode ter sido removido ou substituído).'
        },
        document: null,
        similarity: src.similarity,
        matched_terms: src.matched_terms || [],
        origin_references: Array.isArray(src.origin_references) ? src.origin_references : [],
        correction_reference: null
      };
    },
    [tenantId, instanceId, msg, resolveSingleSourceFallbackSupabase]
  );

  useEffect(() => {
    if (!isOpen || !msg) return;
    let cancelled = false;
    setConfrontSearched(false);

    const sources = originSummary.ragSources;
    if (sources.length === 0) {
      setResolvedItems([]);
      return;
    }

    setResolvedItems(
      sources.map((src, idx) => ({
        sourceIndex: idx,
        loading: true,
        found: Boolean(src.chunk_excerpt),
        chunk: {
          chunk_id: src.chunk_id || null,
          document_id: src.document_id || null,
          instance_id: src.instance_id || instanceId || null,
          document_name: src.document_name || 'Base de Conhecimento RAG',
          section: src.section || '',
          source: src.source || 'rag',
          content: src.chunk_excerpt || 'Carregando trecho salvo no banco RAG...'
        },
        document: null,
        similarity: src.similarity,
        matched_terms: src.matched_terms || [],
        origin_references: Array.isArray(src.origin_references) ? src.origin_references : [],
        correction_reference: null
      }))
    );

    (async () => {
      const results = await Promise.all(sources.map((s, idx) => resolveSingleSource(s, idx)));
      if (!cancelled) {
        setResolvedItems(results);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, msg?.id]);

  const handleConfrontWithLiveRag = async () => {
    if (!tenantId || !msg) return;
    setConfrontModeLoading(true);
    setConfrontSearched(true);
    try {
      const queryText = String(msg.text || msg.text_content || '').trim().slice(0, 400);
      const matchRes = await fetch(`${ENGINE_URL}/api/v1/knowledge/match`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify({
          tenantId,
          instanceId: instanceId || null,
          query: queryText,
          limit: 3,
          threshold: 0.22
        })
      });
      if (matchRes.ok) {
        const matchData = await matchRes.json();
        const matches = Array.isArray(matchData?.matches)
          ? matchData.matches
          : Array.isArray(matchData)
          ? matchData
          : [];
        const syntheticSources: RagAttributedSource[] = matches.slice(0, 3).map((m: any) => ({
          chunk_id: m.id || null,
          document_id: m.document_id || null,
          instance_id: m.instance_id || instanceId || null,
          document_name: m.document_name || m.metadata?.document_name || 'Base RAG',
          section: m.section || m.metadata?.section_title || '',
          source: m.metadata?.source || 'rag',
          similarity: typeof m.similarity === 'number' ? m.similarity : m.vector_similarity || 0,
          chunk_excerpt: String(m.content || '').replace(/^\[[^\]]+\]\s*/g, '').slice(0, 520),
          origin_references: Array.isArray(m.metadata?.origin_references) ? m.metadata.origin_references : []
        }));
        const resolved = await Promise.all(syntheticSources.map((s, i) => resolveSingleSource(s, i)));
        setResolvedItems(resolved);
      }
    } catch (_) {
    } finally {
      setConfrontModeLoading(false);
    }
  };

  if (!isOpen || !msg) return null;

  const badgePalette =
    originSummary.mode === 'rag'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
      : originSummary.mode === 'ia_rag'
      ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35'
      : originSummary.mode === 'ia_sistema'
      ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
      : 'bg-purple-500/15 text-purple-300 border-purple-500/35';

  const hasAuditWarning = Boolean(originSummary.groundingAudit?.hasContradiction);

  return createPortal(
    <div
      className="fixed inset-0 z-[100020] flex items-center justify-center bg-black/70 backdrop-blur-sm p-3 md:p-6 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-700/80 bg-[#0f172a] text-slate-100 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-800 bg-slate-900/90">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <BookOpen size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base md:text-lg font-bold text-white truncate">
                  Auditoria de Referência RAG & Conversa de Origem
                </h2>
                <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase border ${badgePalette}`}>
                  {originSummary.usedRag ? <BookOpen size={11} /> : <Sparkles size={11} />}
                  {originSummary.badgeLabel}
                </span>
              </div>
              <p className="text-xs text-slate-400 truncate">
                {originSummary.shortExplanation}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            title="Fechar"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-5">
          {/* Bloco 0: Resposta enviada pela IA */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                <MessageSquare size={13} className="text-indigo-400" />
                <span>Resposta Enviada pela IA ao Cliente</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {hasAuditWarning ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                    <AlertTriangle size={12} /> Verificar afirmação numérica/comercial
                  </span>
                ) : originSummary.usedRag ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    <ShieldCheck size={12} /> Fundamentada na Base RAG
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-purple-500/15 text-purple-300 border border-purple-500/30">
                    <Sparkles size={12} /> Sem trecho RAG acionado (IA autônoma)
                  </span>
                )}

                {onAlterarRaciocinio && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onAlterarRaciocinio(msg);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/30 transition-colors"
                  >
                    <BrainCircuit size={12} /> Corrigir Raciocínio da IA
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-lg bg-slate-950/70 border border-slate-800/90 p-3 text-sm text-slate-200 whitespace-pre-wrap leading-relaxed max-h-40 overflow-y-auto">
              {msg.text || msg.text_content || '(Mensagem sem texto)'}
            </div>

            {originSummary.toolsUsed.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs text-amber-300">
                <Wrench size={12} />
                <span className="font-semibold">Ferramentas/APIs ao vivo consultadas:</span>
                {originSummary.toolsUsed.map((tool, i) => (
                  <span key={i} className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/25 text-[11px] font-mono">
                    {tool}
                  </span>
                ))}
              </div>
            )}

            {hasAuditWarning && Array.isArray(originSummary.groundingAudit?.violations) && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-xs text-amber-200 space-y-1">
                {originSummary.groundingAudit!.violations.map((v, idx) => (
                  <div key={idx}>• {v.description}</div>
                ))}
              </div>
            )}
          </div>

          {/* Caso Apenas IA (sem fontes RAG na mensagem) */}
          {!originSummary.usedRag && resolvedItems.length === 0 && (
            <div className="rounded-xl border border-purple-500/30 bg-purple-500/10 p-5 space-y-3">
              <div className="flex items-start gap-3">
                <Sparkles size={20} className="text-purple-300 shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <h3 className="text-sm font-bold text-purple-200">
                    Esta resposta foi definida apenas pela IA (sem trecho do banco RAG)
                  </h3>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Neste turno, a IA respondeu utilizando apenas o raciocínio geral / contexto da conversa{originSummary.usedTools ? ' e ferramentas ao vivo do sistema' : ''}, sem extrair uma regra específica da Base de Conhecimento RAG.
                    Se desejar confrontar se existe alguma regra salva hoje no banco RAG sobre este assunto, clique abaixo:
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={confrontModeLoading}
                  onClick={handleConfrontWithLiveRag}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-500 disabled:opacity-60 text-white shadow-sm transition-colors cursor-pointer"
                >
                  {confrontModeLoading ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
                  Confrontar com o Banco RAG Atual
                </button>
                {confrontSearched && !confrontModeLoading && resolvedItems.length === 0 && (
                  <span className="text-xs text-slate-400">
                    Nenhum fragmento correspondente foi encontrado na Base RAG para este assunto.
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Lista de Referências RAG (Nível 1: Banco RAG + Nível 2: Conversa Real de Origem) */}
          {resolvedItems.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-2">
                  <BookOpen size={14} />
                  {originSummary.usedRag
                    ? `Rastreamento Duplo das Referências RAG Utilizadas (${resolvedItems.length})`
                    : `Fragmentos Encontrados na Base RAG Atual para Confronto (${resolvedItems.length})`}
                </h3>
              </div>

              {resolvedItems.map((item, idx) => {
                const originType = describeRagSourceOriginType(item.chunk?.source);
                const isInboxScoped = Boolean(item.chunk?.instance_id || item.document?.scope === 'inbox');
                const simPct =
                  typeof item.similarity === 'number' && item.similarity > 0
                    ? Math.round(item.similarity * 100)
                    : null;

                return (
                  <div
                    key={idx}
                    className="rounded-2xl border border-slate-700/90 bg-slate-900/80 overflow-hidden shadow-md"
                  >
                    {/* NÍVEL 1: O QUE ESTÁ SALVO NO BANCO RAG */}
                    <div className="p-4 border-b border-slate-800 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                            1º Nível • Salvo no Banco RAG
                          </span>
                          <span className="text-sm font-bold text-white">
                            {item.chunk?.document_name || 'Base de Conhecimento'}
                          </span>
                          {item.chunk?.section && (
                            <span className="text-xs text-cyan-300 font-medium">
                              › {item.chunk.section}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold border ${
                              isInboxScoped
                                ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                                : 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                            }`}
                          >
                            {isInboxScoped ? <Lock size={10} /> : <Globe size={10} />}
                            {isInboxScoped ? 'RAG Exclusivo da Caixa' : 'RAG Global da Empresa'}
                          </span>
                          {simPct !== null && (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                              aderência {simPct}%
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              if (item.chunk?.content) {
                                navigator.clipboard?.writeText(item.chunk.content);
                                setCopiedIdx(idx);
                                setTimeout(() => setCopiedIdx(null), 1800);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-medium transition-colors"
                            title="Copiar texto salvo no RAG"
                          >
                            {copiedIdx === idx ? <Check size={10} className="text-emerald-400" /> : <Copy size={10} />}
                            {copiedIdx === idx ? 'Copiado' : 'Copiar'}
                          </button>
                        </div>
                      </div>

                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-3">
                        <span>Fonte do documento: <strong className="text-slate-200">{originType.label}</strong></span>
                        {item.chunk?.updated_at && (
                          <span>Atualizado em: {formatSafeDateTime(item.chunk.updated_at)}</span>
                        )}
                      </div>

                      <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3.5 text-xs md:text-[13px] text-slate-200 whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto">
                        {item.loading && !item.chunk?.content ? (
                          <span className="inline-flex items-center gap-2 text-slate-400">
                            <Loader2 size={14} className="animate-spin" /> Consultando registro exato no banco vetorial...
                          </span>
                        ) : (
                          item.chunk?.content
                        )}
                      </div>

                      {Array.isArray(item.matched_terms) && item.matched_terms.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10.5px] text-slate-400 font-medium">Termos utilizados na resposta:</span>
                          {item.matched_terms.map((term, tIdx) => (
                            <span
                              key={tIdx}
                              className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-[10.5px] font-mono"
                            >
                              {term}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* NÍVEL 2: DE ONDE O BANCO RAG COLETOU ESSE DADO (CONVERSA REAL) */}
                    <div className="p-4 bg-slate-950/50 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                          2º Nível • De Onde o RAG Coletou Esse Dado (Conversa Real)
                        </span>
                        {item.loading && (
                          <span className="inline-flex items-center gap-1.5 text-[11px] text-cyan-300">
                            <Loader2 size={12} className="animate-spin" /> Rastreando conversa original...
                          </span>
                        )}
                      </div>

                      {!item.loading && item.origin_references.length > 0 ? (
                        <div className="space-y-2.5">
                          {item.origin_references.map((orig, oIdx) => {
                            const jumpId = `${idx}-${oIdx}-${orig.conversation_id}`;
                            const isJumping = jumpingKey === jumpId;
                            const formattedTs = formatSafeDateTime(orig.timestamp);

                            return (
                              <div
                                key={jumpId}
                                className="rounded-xl border border-cyan-500/25 bg-slate-900/90 p-3.5 space-y-2.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-2 text-xs">
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold">
                                      <UserCheck size={12} /> {orig.operator_name || 'Atendente Humano'}
                                    </span>
                                    <span className="text-slate-300 font-semibold">
                                      em conversa com <strong className="text-white">{orig.contact_name || orig.contact_phone || 'Cliente'}</strong>
                                    </span>
                                    {formattedTs && (
                                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                                        <Calendar size={11} /> {formattedTs}
                                      </span>
                                    )}
                                  </div>

                                  <button
                                    type="button"
                                    disabled={isJumping}
                                    onClick={async () => {
                                      setJumpingKey(jumpId);
                                      try {
                                        await onJumpToOriginConversation(orig, {
                                          returnContactId: activeChat?.id || null,
                                          returnConversationId: activeChat?.conv_id || msg?.conversation_id || null,
                                          returnInstanceId: activeChat?.instance_id || instanceId || null,
                                          returnContactName:
                                            activeChat?.custom_name ||
                                            activeChat?.name ||
                                            activeChat?.push_name ||
                                            activeChat?.phone ||
                                            'Conversa Auditada',
                                          returnMessageId: msg?.id || null
                                        });
                                      } finally {
                                        setJumpingKey(null);
                                      }
                                    }}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-cyan-600 hover:bg-cyan-500 disabled:opacity-60 text-white shadow-sm transition-colors cursor-pointer"
                                  >
                                    {isJumping ? (
                                      <Loader2 size={13} className="animate-spin" />
                                    ) : (
                                      <ExternalLink size={13} />
                                    )}
                                    Posicionar na Conversa Exata
                                    <ArrowRight size={12} />
                                  </button>
                                </div>

                                {orig.client_question_excerpt && (
                                  <div className="rounded-lg bg-slate-950/80 border border-slate-800 px-3 py-2 text-xs text-slate-300">
                                    <span className="font-bold text-slate-400">Pergunta do Cliente: </span>
                                    “{orig.client_question_excerpt}”
                                  </div>
                                )}

                                {orig.human_answer_excerpt && (
                                  <div className="rounded-lg bg-emerald-950/35 border border-emerald-500/25 px-3 py-2 text-xs text-emerald-100">
                                    <span className="font-bold text-emerald-300">Resposta Real do Atendente Humano: </span>
                                    “{orig.human_answer_excerpt}”
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ) : !item.loading && item.correction_reference ? (
                        <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/25 p-3.5 text-xs space-y-1.5">
                          <div className="font-bold text-indigo-300">
                            Origem: Correção Manual de Raciocínio ensinada por Operador Humano
                          </div>
                          {item.correction_reference.user_query && (
                            <div className="text-slate-300">
                              <strong>Pergunta corrigida:</strong> “{item.correction_reference.user_query}”
                            </div>
                          )}
                          {item.correction_reference.corrected_response && (
                            <div className="text-emerald-200">
                              <strong>Regra ensinada ao RAG:</strong> “{item.correction_reference.corrected_response}”
                            </div>
                          )}
                        </div>
                      ) : !item.loading ? (
                        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-400">
                          {originType.isConversational
                            ? 'Este trecho foi consolidado a partir do histórico de conversas da caixa (síntese geral de múltiplos atendimentos ou conversa anterior à janela retida).'
                            : `Este dado não veio de uma conversa de WhatsApp — foi alimentado diretamente por: ${originType.label}.`}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
