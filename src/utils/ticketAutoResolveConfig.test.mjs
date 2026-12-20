import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');

import {
  QUICK_INACTIVITY_MINUTE_CHIPS,
  clampAutoResolveMinutes,
  inferDefaultPresetForCompany,
  buildPresetTicketAutoResolveConfig,
  normalizeTicketAutoResolveConfig,
  applyTicketAutoResolvePatch,
  resolveEffectiveInboxAutoResolveConfig,
  mergeTicketAutoResolveIntoCompanySettings,
  formatTicketAutoResolveStatusBadge,
  shouldAutoAdvanceResolvedActiveChat
} from './ticketAutoResolveConfig.ts';

test('QUICK_INACTIVITY_MINUTE_CHIPS exposes standard SaaS minute pills and clampAutoResolveMinutes enforces 1..1440', () => {
  assert.deepEqual([...QUICK_INACTIVITY_MINUTE_CHIPS], [5, 10, 15, 30, 60, 120]);
  assert.equal(clampAutoResolveMinutes(0, 15), 1);
  assert.equal(clampAutoResolveMinutes(-20, 15), 1);
  assert.equal(clampAutoResolveMinutes(5000, 15), 1440);
  assert.equal(clampAutoResolveMinutes('30', 15), 30);
  assert.equal(clampAutoResolveMinutes('invalid', 45), 45);
});

test('inferDefaultPresetForCompany selects fast_food (15m) for food/delivery tenants and b2b_commercial (60m) for B2B tenants', () => {
  assert.equal(inferDefaultPresetForCompany({ name: 'Burguer Plus' }), 'fast_food');
  assert.equal(inferDefaultPresetForCompany({ name: 'Hayashi Sushi' }), 'fast_food');
  assert.equal(inferDefaultPresetForCompany({ name: 'X-Point Soluções' }), 'b2b_commercial');
  assert.equal(
    inferDefaultPresetForCompany({ name: 'Acme Corp', category: 'Software B2B' }),
    'b2b_commercial'
  );

  // Domain-capabilities parity: settings.selectedCategory, totem_pro_enabled, siteUrl/documentationLink/totem_site_url, link_cardapio/cardapio_json_url
  assert.equal(
    inferDefaultPresetForCompany({
      name: 'Alfa Geral Ltda',
      settings: { selectedCategory: 'tecnologia' }
    }),
    'b2b_commercial'
  );
  assert.equal(
    inferDefaultPresetForCompany({
      name: 'Clínica São Lucas',
      settings: { selectedCategory: 'clinica' }
    }),
    'b2b_commercial'
  );
  assert.equal(
    inferDefaultPresetForCompany({
      name: 'Mega Store',
      settings: { selectedCategory: 'varejo' }
    }),
    'b2b_commercial'
  );
  assert.equal(
    inferDefaultPresetForCompany({
      name: 'Operação Totem',
      settings: { totem_pro_enabled: true }
    }),
    'b2b_commercial'
  );
  assert.equal(
    inferDefaultPresetForCompany({
      name: 'Portal Institucional',
      settings: { siteUrl: 'https://xpointsolucoes.com.br' }
    }),
    'b2b_commercial'
  );
  assert.equal(
    inferDefaultPresetForCompany({
      name: 'Totem Landing',
      settings: { totem_site_url: 'https://totem.xpointsolucoes.com.br/' }
    }),
    'b2b_commercial'
  );
  assert.equal(
    inferDefaultPresetForCompany({
      name: 'Casa Nova',
      settings: { selectedCategory: 'gastronomia' }
    }),
    'fast_food'
  );
  assert.equal(
    inferDefaultPresetForCompany({
      name: 'Cantina Sem Keyword',
      settings: { link_cardapio: 'https://menu.exemplo.com.br' }
    }),
    'fast_food'
  );
  // Explicit non-food selectedCategory takes precedence over stale link_cardapio
  assert.equal(
    inferDefaultPresetForCompany({
      name: 'Servicos Gerais',
      settings: { selectedCategory: 'servicos', link_cardapio: 'https://menu.exemplo.com.br' }
    }),
    'b2b_commercial'
  );

  const burguerDefault = normalizeTicketAutoResolveConfig(undefined, { name: 'Burguer Plus' });
  assert.equal(burguerDefault.enabled, true);
  assert.equal(burguerDefault.preset, 'fast_food');
  assert.equal(burguerDefault.inactivity_minutes, 15);
  assert.equal(burguerDefault.topic_completion_enabled, true);
  assert.equal(burguerDefault.resolve_on_pdv_order_completed, true);
  assert.equal(burguerDefault.apply_inactivity_to_human_replies, false);
  assert.equal(burguerDefault.human_inactivity_minutes, 45);
  assert.equal(burguerDefault.pix_grace_minutes, 35);

  const xpointDefault = normalizeTicketAutoResolveConfig(null, { name: 'X-Point Soluções' });
  assert.equal(xpointDefault.enabled, true);
  assert.equal(xpointDefault.preset, 'b2b_commercial');
  assert.equal(xpointDefault.inactivity_minutes, 60);
  assert.equal(xpointDefault.resolve_on_pdv_order_completed, false);
});

test('buildPresetTicketAutoResolveConfig builds fast_food, b2b_commercial, topic_only, and custom presets accurately', () => {
  const fastFood = buildPresetTicketAutoResolveConfig('fast_food');
  assert.equal(fastFood.preset, 'fast_food');
  assert.equal(fastFood.inactivity_enabled, true);
  assert.equal(fastFood.inactivity_minutes, 15);
  assert.equal(fastFood.topic_completion_enabled, true);
  assert.equal(fastFood.resolve_closed_store_ack, true);
  assert.equal(fastFood.resolve_farewell_and_thanks, true);
  assert.equal(fastFood.resolve_on_pdv_order_completed, true);

  const b2b = buildPresetTicketAutoResolveConfig('b2b_commercial', fastFood);
  assert.equal(b2b.preset, 'b2b_commercial');
  assert.equal(b2b.inactivity_enabled, true);
  assert.equal(b2b.inactivity_minutes, 60);
  assert.equal(b2b.topic_completion_enabled, true);
  assert.equal(b2b.resolve_on_pdv_order_completed, false);

  const topicOnly = buildPresetTicketAutoResolveConfig('topic_only', b2b);
  assert.equal(topicOnly.preset, 'topic_only');
  assert.equal(topicOnly.topic_completion_enabled, true);
  assert.equal(topicOnly.inactivity_enabled, false);
  assert.equal(topicOnly.inactivity_minutes, 60);

  const edited = applyTicketAutoResolvePatch(fastFood, { inactivity_minutes: 25 });
  assert.equal(edited.preset, 'custom');
  assert.equal(edited.inactivity_minutes, 25);
});

test('mergeTicketAutoResolveIntoCompanySettings preserves all unknown keys in companies.settings without mutation', () => {
  const existingSettings = Object.freeze({
    inbox_ai_overrides: {
      'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa': true,
      '70be6e2e-1111-2222-3333-444444444444': false
    },
    contactGroups: [{ id: 'vip', name: 'Clientes VIP' }],
    remote_access_enabled: true,
    gastrofood_webhook_secret: 'sec_12345'
  });

  const cfg = applyTicketAutoResolvePatch(buildPresetTicketAutoResolveConfig('fast_food'), {
    inbox_overrides: {
      'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa': { mode: 'inherit' },
      '70be6e2e-1111-2222-3333-444444444444': {
        mode: 'custom',
        inactivity_enabled: true,
        inactivity_minutes: 30,
        topic_completion_enabled: true
      },
      '5c78d358-d449-41c4-b396-a04ab20a39e4': { mode: 'disabled' }
    }
  });

  const merged = mergeTicketAutoResolveIntoCompanySettings(existingSettings, cfg, {
    name: 'Burguer Plus'
  });

  // Unknown keys remain 100% intact
  assert.deepEqual(merged.inbox_ai_overrides, existingSettings.inbox_ai_overrides);
  assert.deepEqual(merged.contactGroups, existingSettings.contactGroups);
  assert.equal(merged.remote_access_enabled, true);
  assert.equal(merged.gastrofood_webhook_secret, 'sec_12345');

  // Redundant 'inherit' override is compacted while 'custom' and 'disabled' are preserved
  const savedTicketCfg = merged.ticket_auto_resolve;
  assert.ok(savedTicketCfg);
  assert.equal(savedTicketCfg.inactivity_minutes, 15);
  assert.equal(
    savedTicketCfg.inbox_overrides['bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa'],
    undefined
  );
  assert.equal(
    savedTicketCfg.inbox_overrides['70be6e2e-1111-2222-3333-444444444444'].mode,
    'custom'
  );
  assert.equal(
    savedTicketCfg.inbox_overrides['70be6e2e-1111-2222-3333-444444444444'].inactivity_minutes,
    30
  );
  assert.equal(
    savedTicketCfg.inbox_overrides['5c78d358-d449-41c4-b396-a04ab20a39e4'].mode,
    'disabled'
  );
});

test('resolveEffectiveInboxAutoResolveConfig resolves inherit, custom, and disabled per-inbox modes', () => {
  const base = normalizeTicketAutoResolveConfig({
    ...buildPresetTicketAutoResolveConfig('fast_food'),
    inbox_overrides: {
      'inst-custom': {
        mode: 'custom',
        inactivity_enabled: true,
        inactivity_minutes: 90,
        topic_completion_enabled: false,
        apply_inactivity_to_human_replies: true,
        human_inactivity_minutes: 120
      },
      'inst-disabled': {
        mode: 'disabled'
      }
    }
  });

  const inherited = resolveEffectiveInboxAutoResolveConfig(base, 'inst-inherit');
  assert.equal(inherited.enabled, true);
  assert.equal(inherited.inactivity_minutes, 15);
  assert.equal(inherited.topic_completion_enabled, true);

  const customized = resolveEffectiveInboxAutoResolveConfig(base, 'inst-custom');
  assert.equal(customized.enabled, true);
  assert.equal(customized.inactivity_minutes, 90);
  assert.equal(customized.topic_completion_enabled, false);
  assert.equal(customized.apply_inactivity_to_human_replies, true);
  assert.equal(customized.human_inactivity_minutes, 120);

  const disabled = resolveEffectiveInboxAutoResolveConfig(base, 'inst-disabled');
  assert.equal(disabled.enabled, false);

  // Raw unnormalized override object with string numbers & null/undefined handling
  const rawOverrideCfg = {
    ...base,
    inbox_overrides: {
      'inst-raw-str': {
        mode: 'custom',
        inactivity_minutes: '40',
        human_inactivity_minutes: '75',
        apply_inactivity_to_human_replies: 'true'
      },
      'inst-raw-null': {
        mode: 'custom',
        inactivity_minutes: null,
        human_inactivity_minutes: undefined
      }
    }
  };
  const resolvedStr = resolveEffectiveInboxAutoResolveConfig(rawOverrideCfg, 'inst-raw-str');
  assert.equal(resolvedStr.inactivity_minutes, 40);
  assert.equal(resolvedStr.human_inactivity_minutes, 75);
  assert.equal(resolvedStr.apply_inactivity_to_human_replies, true);

  const resolvedNull = resolveEffectiveInboxAutoResolveConfig(rawOverrideCfg, 'inst-raw-null');
  assert.equal(resolvedNull.inactivity_minutes, 15);
  assert.equal(resolvedNull.human_inactivity_minutes, 45);
});

test('formatTicketAutoResolveStatusBadge generates clear live status labels in full and compact modes', () => {
  const fastFood = buildPresetTicketAutoResolveConfig('fast_food');
  assert.equal(
    formatTicketAutoResolveStatusBadge(fastFood, false),
    'Ativo • 15 min + Fim de Assunto'
  );
  assert.equal(formatTicketAutoResolveStatusBadge(fastFood, true), 'Ativo • 15m');

  const topicOnly = buildPresetTicketAutoResolveConfig('topic_only');
  assert.equal(
    formatTicketAutoResolveStatusBadge(topicOnly, false),
    'Ativo • Fim de Assunto (IA)'
  );
  assert.equal(formatTicketAutoResolveStatusBadge(topicOnly, true), 'Ativo • IA');

  const disabled = applyTicketAutoResolvePatch(fastFood, { enabled: false });
  assert.equal(formatTicketAutoResolveStatusBadge(disabled, false), 'Desativado');
  assert.equal(formatTicketAutoResolveStatusBadge(disabled, true), 'Desativado');
});

test('shouldAutoAdvanceResolvedActiveChat clears/advances passive monitor in Ticket Mode while protecting drafts and search pins', () => {
  // 1. Passive monitor in Ticket Mode: Terezinha transitions from 'bot' -> 'resolved' => TRUE (Clean Screen!)
  assert.equal(
    shouldAutoAdvanceResolvedActiveChat({
      ticketMode: true,
      prevChatKey: '28824f57_bbf0e8d4',
      currentChatKey: '28824f57_bbf0e8d4',
      prevStatus: 'bot',
      currentStatus: 'resolved',
      hasDraftInput: false,
      isPinnedFromSearch: false,
      hasActiveSearchTerm: false,
      isClosedTicketsView: false
    }),
    true
  );

  // 2. Operator actively typing a draft => FALSE (never interrupt typing!)
  assert.equal(
    shouldAutoAdvanceResolvedActiveChat({
      ticketMode: true,
      prevChatKey: '28824f57_bbf0e8d4',
      currentChatKey: '28824f57_bbf0e8d4',
      prevStatus: 'open',
      currentStatus: 'resolved',
      hasDraftInput: true,
      isPinnedFromSearch: false
    }),
    false
  );

  // 3. Pinned from historical search => FALSE
  assert.equal(
    shouldAutoAdvanceResolvedActiveChat({
      ticketMode: true,
      prevChatKey: '28824f57_bbf0e8d4',
      currentChatKey: '28824f57_bbf0e8d4',
      prevStatus: 'open',
      currentStatus: 'resolved',
      hasDraftInput: false,
      isPinnedFromSearch: true
    }),
    false
  );

  // 4. Operator just clicked an already-resolved chat (different prevChatKey) => FALSE
  assert.equal(
    shouldAutoAdvanceResolvedActiveChat({
      ticketMode: true,
      prevChatKey: 'other_chat_id',
      currentChatKey: '28824f57_bbf0e8d4',
      prevStatus: 'open',
      currentStatus: 'resolved',
      hasDraftInput: false,
      isPinnedFromSearch: false
    }),
    false
  );

  // 5. Ticket Mode OFF => FALSE
  assert.equal(
    shouldAutoAdvanceResolvedActiveChat({
      ticketMode: false,
      prevChatKey: '28824f57_bbf0e8d4',
      currentChatKey: '28824f57_bbf0e8d4',
      prevStatus: 'bot',
      currentStatus: 'resolved',
      hasDraftInput: false,
      isPinnedFromSearch: false
    }),
    false
  );
});

test('frontend integration wiring: Realtime conversation.resolved, right-pane auto-clear, dual navigation entry points, and settings route', () => {
  const chatStoreSrc = fs.readFileSync(path.join(repoRoot, 'src/store/chatStore.ts'), 'utf8');
  assert.ok(
    chatStoreSrc.includes("event: 'conversation.resolved'"),
    'chatStore must listen to conversation.resolved broadcast on inboxBroadcastChannel'
  );

  const chatDashboardSrc = fs.readFileSync(
    path.join(repoRoot, 'src/pages/ChatDashboard.tsx'),
    'utf8'
  );
  assert.ok(
    chatDashboardSrc.includes('shouldAutoAdvanceResolvedActiveChat('),
    'ChatDashboard must auto-advance/clear right pane when passive monitor ticket resolves'
  );
  assert.ok(
    chatDashboardSrc.includes('Auto-Resolução Inteligente (IA)'),
    'ChatDashboard ticket-menu must expose Auto-Resolução Inteligente (IA) entry point'
  );
  assert.ok(
    chatDashboardSrc.includes('<TicketAutoResolveModal'),
    'ChatDashboard must render TicketAutoResolveModal'
  );

  const appSrc = fs.readFileSync(path.join(repoRoot, 'src/App.tsx'), 'utf8');
  assert.ok(
    appSrc.includes('path="/settings/ticket-auto-resolve"'),
    'App.tsx must register /settings/ticket-auto-resolve'
  );

  const sidebarSrc = fs.readFileSync(
    path.join(repoRoot, 'src/components/MainSidebar.tsx'),
    'utf8'
  );
  assert.ok(
    sidebarSrc.includes('title="Auto-Resolução (Tickets)"') &&
      sidebarSrc.includes("navigate('/settings/ticket-auto-resolve')"),
    'MainSidebar must include Auto-Resolução (Tickets) under Configurações'
  );

  const serviceSrc = fs.readFileSync(
    path.join(repoRoot, 'src/services/ticketAutoResolveService.ts'),
    'utf8'
  );
  assert.ok(
    serviceSrc.includes("headers['x-api-key']") &&
      serviceSrc.includes('global_api_key'),
    'ticketAutoResolveService must attach x-api-key fallback from global_api_key when Supabase Auth JWT is absent'
  );
});

