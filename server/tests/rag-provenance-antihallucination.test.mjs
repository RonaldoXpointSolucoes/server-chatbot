import test from 'node:test';
import assert from 'node:assert/strict';

import {
  matchChunkToConversationOrigins,
  auditRagGroundingAndHallucination,
  resolveChunkProvenanceLive
} from '../src/api-gateway/rag-provenance.js';
import { evaluateResponseAttribution } from '../src/automation-worker/turn-coordinator.js';

test('matchChunkToConversationOrigins links synthesized RAG chunk back to exact human conversation and message_id', () => {
  const conversations = [
    {
      conversation_id: '11111111-1111-4111-8111-111111111111',
      instance_id: 'f695a096-cb11-48aa-b603-27f0d41ae97d',
      contact_id: 'aaaaaaaa-1111-4111-8111-111111111111',
      contact_name: 'Carlos Mendes',
      contact_phone: '5511988887777',
      hasHumanOverride: true,
      turns: [
        {
          id: 'c1000000-0000-4000-8000-000000000001',
          role: 'client',
          authority: 'client',
          text: 'Vocês parcelam o totem em quantas vezes no cartão de crédito?',
          timestamp: '2026-12-10T14:20:00.000Z'
        },
        {
          id: 'b1000000-0000-4000-8000-000000000002',
          role: 'ai_context',
          authority: 'ai_subordinate',
          text: 'Consulte as opções de parcelamento no checkout.',
          timestamp: '2026-12-10T14:20:05.000Z'
        },
        {
          id: 'd1000000-0000-4000-8000-000000000003',
          role: 'human',
          authority: 'human_sovereign',
          operatorName: 'Ronaldo Clemente',
          text: 'Olha Carlos, parcelamos em até 12 vezes no cartão de crédito pelo link oficial, ou com desconto à vista no PIX.',
          timestamp: '2026-12-10T14:22:10.000Z'
        }
      ]
    },
    {
      conversation_id: '22222222-2222-4222-8222-222222222222',
      instance_id: 'f695a096-cb11-48aa-b603-27f0d41ae97d',
      contact_id: 'bbbbbbbb-2222-4222-8222-222222222222',
      contact_name: 'Marina Costa',
      contact_phone: '5511977776666',
      hasHumanOverride: false,
      turns: [
        {
          id: 'c2000000-0000-4000-8000-000000000001',
          role: 'client',
          authority: 'client',
          text: 'Qual a espessura da madeira do gabinete?',
          timestamp: '2026-12-11T10:00:00.000Z'
        },
        {
          id: 'd2000000-0000-4000-8000-000000000002',
          role: 'human',
          authority: 'human_sovereign',
          operatorName: 'Daniela Clemente',
          text: 'Trabalhamos com MaDeFibra BP de 15mm com usinagem CNC de alta precisão.',
          timestamp: '2026-12-11T10:03:00.000Z'
        }
      ]
    }
  ];

  const ragChunkText =
    '[Playbook & Conhecimento — Caixa Comercial X-Point > Pagamentos e Parcelamento]\n- Parcelamento comercial: parcelamos em até 12 vezes no cartão de crédito pelo link oficial ou à vista no PIX.';

  const origins = matchChunkToConversationOrigins(ragChunkText, conversations);
  assert.equal(origins.length, 1);
  assert.equal(origins[0].conversation_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(origins[0].message_id, 'd1000000-0000-4000-8000-000000000003');
  assert.equal(origins[0].client_message_id, 'c1000000-0000-4000-8000-000000000001');
  assert.equal(origins[0].operator_name, 'Ronaldo Clemente');
  assert.equal(origins[0].contact_name, 'Carlos Mendes');
  assert.match(origins[0].human_answer_excerpt, /12 vezes/i);
  assert.match(origins[0].client_question_excerpt, /quantas vezes/i);
});

test('auditRagGroundingAndHallucination blocks hallucinated installments (12x when RAG says 10x) and passes grounded claims', () => {
  const ragMatches = [
    {
      id: '99999999-1111-4111-8111-111111111111',
      document_id: 'f98fcf4e-937b-4837-8e6a-a5295060cb79',
      document_name: 'Playbook & Conhecimento — Caixa Comercial X-Point',
      section: 'Condições de Pagamento',
      content: 'Parcelamos em até 10x no cartão de crédito ou pagamento via PIX à vista com despacho rápido.',
      vector_similarity: 0.71,
      lexical_score: 0.35
    }
  ];

  const hallucinated = auditRagGroundingAndHallucination({
    semanticMatches: ragMatches,
    queryText: 'Em quantas vezes vocês parcelam?',
    responseText: 'Olá! Nosso parcelamento é em até 12 vezes no cartão de crédito e temos frete grátis para todo o Brasil!'
  });

  assert.equal(hallucinated.hasContradiction, true);
  assert.equal(hallucinated.isGrounded, false);
  assert.ok(hallucinated.violations.some((v) => v.type === 'installment_mismatch'));
  assert.ok(hallucinated.violations.some((v) => v.type === 'ungrounded_free_shipping'));
  assert.match(hallucinated.correctionDirective, /10x/i);

  const grounded = auditRagGroundingAndHallucination({
    semanticMatches: ragMatches,
    queryText: 'Em quantas vezes vocês parcelam?',
    responseText: 'Olá! Parcelamos em até 10x no cartão de crédito ou via PIX à vista.'
  });

  assert.equal(grounded.hasContradiction, false);
  assert.equal(grounded.isGrounded, true);
  assert.equal(grounded.violations.length, 0);
});

test('evaluateResponseAttribution embeds chunk_id, chunk_excerpt, matched_terms, origin_references, and grounding_audit', () => {
  const originRef = {
    conversation_id: '11111111-1111-4111-8111-111111111111',
    message_id: 'd1000000-0000-4000-8000-000000000003',
    operator_name: 'Ronaldo Clemente',
    contact_name: 'Carlos Mendes',
    timestamp: '2026-12-10T14:22:10.000Z',
    client_question_excerpt: 'Vocês parcelam em quantas vezes?',
    human_answer_excerpt: 'Parcelamos em até 10x no cartão.'
  };

  const attr = evaluateResponseAttribution({
    semanticMatches: [
      {
        id: '99999999-1111-4111-8111-111111111111',
        document_id: 'f98fcf4e-937b-4837-8e6a-a5295060cb79',
        instance_id: 'f695a096-cb11-48aa-b603-27f0d41ae97d',
        document_name: 'Playbook & Conhecimento — Caixa Comercial X-Point',
        section: 'Pagamentos',
        content: '[Playbook & Conhecimento — Caixa Comercial X-Point > Pagamentos]\nParcelamos em até 10x no cartão de crédito.',
        vector_similarity: 0.74,
        lexical_score: 0.4,
        metadata: {
          source: 'inbox_deep_analyzer',
          origin_references: [originRef]
        }
      }
    ],
    queryText: 'Qual o parcelamento no cartão?',
    responseText: 'Parcelamos em até 10x no cartão de crédito!'
  });

  assert.equal(attr.response_source, 'RAG');
  assert.equal(attr.rag_sources.length, 1);
  assert.equal(attr.rag_sources[0].chunk_id, '99999999-1111-4111-8111-111111111111');
  assert.equal(attr.rag_sources[0].document_id, 'f98fcf4e-937b-4837-8e6a-a5295060cb79');
  assert.match(attr.rag_sources[0].chunk_excerpt, /Parcelamos em até 10x/i);
  assert.ok(Array.isArray(attr.rag_sources[0].matched_terms));
  assert.equal(attr.rag_sources[0].origin_references.length, 1);
  assert.equal(attr.rag_sources[0].origin_references[0].message_id, 'd1000000-0000-4000-8000-000000000003');
  assert.equal(attr.grounding_audit.hasContradiction, false);
});

test('resolveChunkProvenanceLive retroactively discovers real human conversation for pre-existing RAG chunk and caches it', async () => {
  let cachedMetadata = null;
  const tenantId = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
  const instanceId = 'f695a096-cb11-48aa-b603-27f0d41ae97d';
  const chunkId = '77777777-1111-4111-8111-111111111111';
  const docId = 'f98fcf4e-937b-4837-8e6a-a5295060cb79';
  const convId = '33333333-1111-4111-8111-111111111111';
  const humanMsgId = '44444444-1111-4111-8111-111111111111';

  const mockSupabase = {
    from(table) {
      if (table === 'knowledge_chunks') {
        return {
          select() {
            return {
              eq() {
                return {
                  eq() {
                    return {
                      maybeSingle: async () => ({
                        data: {
                          id: chunkId,
                          document_id: docId,
                          tenant_id: tenantId,
                          instance_id: instanceId,
                          content: '[Playbook > Despacho]\nPagamentos via PIX confirmados até 09h30 seguem com despacho no mesmo dia útil.',
                          metadata: {
                            document_name: 'Playbook & Conhecimento — Caixa Comercial X-Point',
                            section_title: 'Despacho',
                            source: 'inbox_deep_analyzer'
                          }
                        },
                        error: null
                      })
                    };
                  }
                };
              }
            };
          },
          update(payload) {
            cachedMetadata = payload.metadata;
            return {
              eq() {
                return {
                  eq: async () => ({ error: null })
                };
              }
            };
          }
        };
      }
      if (table === 'knowledge_documents') {
        return {
          select() {
            return {
              eq() {
                return {
                  eq() {
                    return {
                      maybeSingle: async () => ({
                        data: {
                          id: docId,
                          name: 'Playbook & Conhecimento — Caixa Comercial X-Point',
                          instance_id: instanceId,
                          status: 'ready',
                          created_at: '2026-12-17T17:00:00.000Z',
                          metadata: { source: 'inbox_deep_analyzer' }
                        },
                        error: null
                      })
                    };
                  }
                };
              }
            };
          }
        };
      }
      if (table === 'messages') {
        const chain = {
          select() { return chain; },
          eq() { return chain; },
          in() { return chain; },
          or() { return chain; },
          lte() { return chain; },
          order() { return chain; },
          limit: async (n) => {
            if (n === 4) {
              return {
                data: [
                  {
                    id: '55555555-1111-4111-8111-111111111111',
                    conversation_id: convId,
                    sender_type: 'client',
                    text_content: 'Se eu pagar no PIX agora sai hoje mesmo?',
                    timestamp: '2026-12-15T09:10:00.000Z'
                  }
                ],
                error: null
              };
            }
            return {
              data: [
                {
                  id: humanMsgId,
                  conversation_id: convId,
                  instance_id: instanceId,
                  sender_type: 'human',
                  text_content: '*Ronaldo Clemente:*\n\nSim! Pagamentos no PIX confirmados até 09h30 têm despacho no mesmo dia útil.',
                  transcription: null,
                  media_metadata: null,
                  raw_payload: { operator_name: 'Ronaldo Clemente' },
                  timestamp: '2026-12-15T09:12:00.000Z'
                }
              ],
              error: null
            };
          }
        };
        return chain;
      }
      if (table === 'conversations') {
        return {
          select() {
            return {
              eq() {
                return {
                  in: async () => ({
                    data: [
                      {
                        id: convId,
                        instance_id: instanceId,
                        contact_id: '66666666-1111-4111-8111-111111111111',
                        contact: {
                          id: '66666666-1111-4111-8111-111111111111',
                          name: 'Padaria Estrela',
                          phone: '5511966665555'
                        }
                      }
                    ],
                    error: null
                  })
                };
              }
            };
          }
        };
      }
      throw new Error(`Unexpected table ${table}`);
    }
  };

  const resolved = await resolveChunkProvenanceLive({
    supabase: mockSupabase,
    tenantId,
    instanceId,
    chunkId
  });

  assert.equal(resolved.found, true);
  assert.equal(resolved.chunk.chunk_id, chunkId);
  assert.match(resolved.chunk.content, /09h30/);
  assert.equal(resolved.origin_references.length, 1);
  assert.equal(resolved.origin_references[0].conversation_id, convId);
  assert.equal(resolved.origin_references[0].message_id, humanMsgId);
  assert.equal(resolved.origin_references[0].contact_name, 'Padaria Estrela');
  assert.equal(resolved.origin_references[0].operator_name, 'Ronaldo Clemente');
  assert.ok(cachedMetadata && Array.isArray(cachedMetadata.origin_references));
});

test('commitCuratedDocument stores origin_references via chunkMetadataBuilder so every RAG 3.0 chunk carries conversation lineage', async () => {
  const { commitCuratedDocument } = await import('../src/api-gateway/knowledge-curator.js');
  const insertedChunks = [];
  const tenantId = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
  const instanceId = 'f695a096-cb11-48aa-b603-27f0d41ae97d';

  const mockSupabase = {
    from(table) {
      if (table === 'knowledge_documents') {
        return {
          select() {
            return {
              eq() {
                return {
                  eq() {
                    return {
                      order() {
                        return { limit: async () => ({ data: [], error: null }) };
                      }
                    };
                  }
                };
              }
            };
          },
          insert(rows) {
            return {
              select() {
                return {
                  single: async () => ({
                    data: { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', ...rows[0] },
                    error: null
                  })
                };
              }
            };
          },
          update(patch) {
            const chain = {
              eq: () => chain,
              select: () => ({
                single: async () => ({
                  data: { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', ...patch },
                  error: null
                })
              })
            };
            return chain;
          }
        };
      }
      if (table === 'knowledge_chunks') {
        return {
          insert: async (batch) => {
            insertedChunks.push(...batch);
            return { error: null };
          }
        };
      }
      throw new Error(`Unexpected table ${table}`);
    }
  };

  const fakeTransformer = async () => ({ data: new Float32Array(384).fill(0.05) });
  const conversations = [
    {
      conversation_id: '11111111-1111-4111-8111-111111111111',
      instance_id: instanceId,
      contact_name: 'Cliente Exemplo',
      turns: [
        { id: 'msg-client-1', role: 'client', authority: 'client', text: 'Vocês parcelam em até 10x?', timestamp: '2026-12-10T10:00:00.000Z' },
        { id: 'msg-human-1', role: 'human', authority: 'human_sovereign', operatorName: 'Daniela', text: 'Sim, parcelamos em até 10x no cartão pelo link oficial.', timestamp: '2026-12-10T10:01:00.000Z' }
      ]
    }
  ];

  await commitCuratedDocument({
    supabase: mockSupabase,
    transformer: fakeTransformer,
    tenantId,
    instanceId,
    mode: 'create',
    title: 'Playbook Comercial',
    content: '# Playbook\n\n## Pagamentos\n\nParcelamos em até 10x no cartão pelo link oficial com liberação imediata.',
    source: 'inbox_deep_analyzer',
    existingChunks: [],
    yieldMs: 0,
    chunkMetadataBuilder: (ch) => {
      const origins = matchChunkToConversationOrigins(ch.content, conversations);
      return origins.length > 0 ? { origin_references: origins } : {};
    }
  });

  assert.equal(insertedChunks.length, 1);
  assert.equal(insertedChunks[0].metadata.rag_version, '3.0');
  assert.ok(Array.isArray(insertedChunks[0].metadata.origin_references));
  assert.equal(insertedChunks[0].metadata.origin_references[0].conversation_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(insertedChunks[0].metadata.origin_references[0].message_id, 'msg-human-1');
  assert.equal(insertedChunks[0].metadata.origin_references[0].operator_name, 'Daniela');
});

