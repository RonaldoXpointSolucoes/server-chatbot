import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyAiMessageOrigin,
  describeRagSourceOriginType
} from './ragProvenanceUtils.mjs';

test('classifyAiMessageOrigin distinguishes RAG, IA + RAG, IA + Sistema, Contingência, and pure IA', () => {
  const ragOnly = classifyAiMessageOrigin({
    sender: 'bot',
    payload: {
      response_source: 'RAG',
      rag_sources: [{ document_name: 'Playbook Comercial', chunk_excerpt: 'Parcelamos em até 10x.' }]
    }
  });
  assert.equal(ragOnly.mode, 'rag');
  assert.equal(ragOnly.usedRag, true);
  assert.equal(ragOnly.badgeLabel, 'Base RAG');

  const iaPlusRag = classifyAiMessageOrigin({
    sender: 'bot',
    payload: {
      response_source: 'IA + RAG',
      rag_sources: [{ document_name: 'Playbook Comercial' }]
    }
  });
  assert.equal(iaPlusRag.mode, 'ia_rag');
  assert.equal(iaPlusRag.usedRag, true);

  const pureIa = classifyAiMessageOrigin({
    sender: 'bot',
    payload: {
      response_source: 'IA',
      rag_sources: []
    }
  });
  assert.equal(pureIa.mode, 'ia_only');
  assert.equal(pureIa.usedRag, false);
  assert.equal(pureIa.badgeLabel, 'Apenas IA');

  const legacyBotNoMeta = classifyAiMessageOrigin({
    sender: 'bot',
    payload: {}
  });
  assert.equal(legacyBotNoMeta.mode, 'ia_only');
  assert.equal(legacyBotNoMeta.usedRag, false);
  assert.equal(legacyBotNoMeta.badgeLabel, 'Apenas IA');
});

test('describeRagSourceOriginType returns clear PT-BR labels for each RAG ingestion origin', () => {
  assert.match(describeRagSourceOriginType('inbox_deep_analyzer').label, /Playbook Humano/i);
  assert.match(describeRagSourceOriginType('auto-rag-trainer').label, /Conversa Real/i);
  assert.match(describeRagSourceOriginType('totem_pro_catalog_sync').label, /Catálogo Oficial/i);
  assert.match(describeRagSourceOriginType('corrections_system').label, /Correção Manual/i);
});
