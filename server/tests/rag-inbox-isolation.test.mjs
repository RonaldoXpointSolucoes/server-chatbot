import test from 'node:test';
import assert from 'node:assert/strict';
import { hybridRetrieveKnowledge } from '../src/api-gateway/knowledge-curator.js';

const TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
const INBOX_COMERCIAL = 'f695a096-cb11-48aa-b603-27f0d41ae97d';

test('hybridRetrieveKnowledge excludes global auto-rag-trainer noise and gastrofood auto-heal when inbox has dedicated Playbook', async () => {
  const embedding = [1, 0, 0];

  const playbookDoc = {
    id: 'doc-playbook-comercial',
    tenant_id: TENANT_ID,
    instance_id: INBOX_COMERCIAL,
    name: 'Playbook & Conhecimento — Caixa Comercial X-Point',
    status: 'ready',
    metadata: { source: 'inbox_deep_analyzer' }
  };

  const rows = [
    {
      id: 'chunk-poison-burguer',
      document_id: 'doc-auto-rag-1',
      tenant_id: TENANT_ID,
      instance_id: null,
      document_name: 'Auto-Aprendizado Dinâmico (Conversas)',
      content: 'O cardápio da Burguer Plus está em www.burguerplus.com.br.',
      embedding: [1, 0, 0],
      metadata: { source: 'auto-rag-trainer' },
      vector_similarity: 0.95,
      lexical_score: 0.9,
      rrf_score: 0.09
    },
    {
      id: 'chunk-poison-cardapio-heal',
      document_id: 'doc-heal',
      tenant_id: TENANT_ID,
      instance_id: null,
      document_name: 'cardapio_digital_auto_healed.txt',
      content: 'COMBO PLUS ITALIANO X-Point Cardápio R$ 58,00',
      embedding: [0.92, 0.1, 0],
      metadata: { source: 'gastrofood_auto_heal' },
      vector_similarity: 0.92,
      lexical_score: 0.8,
      rrf_score: 0.08
    },
    {
      id: 'chunk-playbook-xpoint',
      document_id: playbookDoc.id,
      tenant_id: TENANT_ID,
      instance_id: INBOX_COMERCIAL,
      document_name: playbookDoc.name,
      content: 'Os totens X-Point completos partem de R$ 6.300,00 à vista (Aitek 24) com atendimento comercial de segunda a sexta das 08h00 às 19h00.',
      embedding: [0.9, 0.2, 0],
      metadata: { source: 'inbox_deep_analyzer', instance_id: INBOX_COMERCIAL, section_title: 'Totens' },
      vector_similarity: 0.88,
      lexical_score: 0.7,
      rrf_score: 0.07
    },
    {
      id: 'chunk-manual-xpoint',
      document_id: 'doc-manual',
      tenant_id: TENANT_ID,
      instance_id: null,
      document_name: 'Manual.pdf',
      content: 'Manual técnico de instalação do Totem X-Point em MDF 15mm.',
      embedding: [0.85, 0.2, 0],
      metadata: { source: 'manual_upload' },
      vector_similarity: 0.85,
      lexical_score: 0.5,
      rrf_score: 0.06
    }
  ];

  const supabaseMock = {
    async rpc() {
      return { data: rows, error: null };
    },
    from(table) {
      const filters = [];
      const builder = {
        select() { return builder; },
        eq(c, v) { filters.push(['eq', c, v]); return builder; },
        in(c, v) { filters.push(['in', c, v]); return builder; },
        is(c, v) { filters.push(['is', c, v]); return builder; },
        ilike() { return builder; },
        or() { return builder; },
        limit() { return builder; },
        maybeSingle() {
          if (table === 'knowledge_documents') {
            return Promise.resolve({ data: playbookDoc, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
        then(resolve, reject) {
          let result = [];
          if (table === 'knowledge_chunks') {
            const instFilter = filters.find(([k, c]) => k === 'eq' && c === 'instance_id')?.[2];
            result = instFilter ? rows.filter(r => r.instance_id === instFilter) : rows;
          }
          return Promise.resolve({ data: result, error: null }).then(resolve, reject);
        }
      };
      return builder;
    }
  };

  const hits = await hybridRetrieveKnowledge({
    supabase: supabaseMock,
    queryEmbedding: embedding,
    queryText: 'totem xpoint horario',
    tenantId: TENANT_ID,
    instanceId: INBOX_COMERCIAL,
    topK: 5,
    vectorThreshold: 0.24,
    excludeSources: ['gastrofood_auto_heal']
  });

  const ids = hits.map(h => h.id);
  assert.equal(ids.includes('chunk-poison-burguer'), false);
  assert.equal(ids.includes('chunk-poison-cardapio-heal'), false);
  assert.equal(ids.includes('chunk-playbook-xpoint'), true);
  assert.equal(ids.includes('chunk-manual-xpoint'), true);
});
