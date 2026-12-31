import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPORTE_XPOINT_INSTANCE_ID,
  isSuporteXPointHoliday,
  classifySupportEmergency,
  resolveNextSupportOpeningInfo,
  evaluateSuporteXPointSchedulePolicy,
  buildSuporteXPointSchedulePromptBlock,
  enforceSuporteXPointTransferGuardrail
} from './support-schedule-policy.js';
import AutomationWorker from './agent.js';
import { resetCrmNoteDedupCacheForTests } from './crm-internal-note-helper.js';

const COMERCIAL_XPOINT_INSTANCE_ID = 'f695a096-cb11-48aa-b603-27f0d41ae97d';
const FOODNEXT_INSTANCE_ID = 'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6';

test('Scope Isolation — evaluateSuporteXPointSchedulePolicy returns enabled: false for every inbox except Suporte X-Point', () => {
  assert.equal(SUPORTE_XPOINT_INSTANCE_ID, 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d');

  for (const otherInstanceId of [
    COMERCIAL_XPOINT_INSTANCE_ID,
    FOODNEXT_INSTANCE_ID,
    '00000000-0000-4000-8000-000000000001',
    'simulador',
    '',
    null,
    undefined
  ]) {
    const res = evaluateSuporteXPointSchedulePolicy({
      instanceId: otherInstanceId,
      now: new Date('2026-12-27T14:00:00-03:00'),
      inboundText: 'Quero falar com um atendente agora'
    });
    assert.equal(res.enabled, false, `Expected enabled=false for instanceId=${otherInstanceId}`);
    assert.equal(buildSuporteXPointSchedulePromptBlock(res), '');

    const guard = enforceSuporteXPointTransferGuardrail({
      responseText: 'Com certeza! Vou te transferir agora para um consultor.',
      policyEvaluation: res,
      requestedHumanTransfer: true
    });
    assert.equal(guard.blockedTransfer, false);
    assert.equal(guard.effectiveHumanTransfer, true);
    assert.equal(guard.wasRewritten, false);
    assert.equal(guard.shouldRecordScheduledCallbackNote, false);
    assert.equal(guard.responseText, 'Com certeza! Vou te transferir agora para um consultor.');
  }
});

test('isSuporteXPointHoliday — detects National, SP State/Capital fixed holidays, Easter movable holidays across years, and customHolidays', () => {
  // Fixed National + SP Capital + SP State holidays
  const fixedHolidays2027 = [
    '2027-01-01', // Confraternização Universal
    '2027-01-25', // Aniversário de São Paulo
    '2027-04-21', // Tiradentes
    '2027-05-01', // Dia do Trabalho
    '2027-07-09', // Revolução Constitucionalista SP
    '2027-09-07', // Independência do Brasil
    '2027-10-12', // Nossa Senhora Aparecida
    '2027-11-02', // Finados
    '2027-11-15', // Proclamação da República
    '2027-11-20', // Consciência Negra
    '2027-12-25'  // Natal
  ];

  for (const dateStr of fixedHolidays2027) {
    assert.equal(
      isSuporteXPointHoliday(new Date(`${dateStr}T12:00:00-03:00`)),
      true,
      `Expected fixed holiday ${dateStr} to be detected`
    );
  }

  // Easter movable holidays for 2026 (Easter = 2026-04-05)
  assert.equal(isSuporteXPointHoliday('2026-02-16'), true, 'Carnaval Monday 2026');
  assert.equal(isSuporteXPointHoliday('2026-02-17'), true, 'Carnaval Tuesday 2026');
  assert.equal(isSuporteXPointHoliday('2026-04-03'), true, 'Sexta-Feira Santa 2026');
  assert.equal(isSuporteXPointHoliday('2026-06-04'), true, 'Corpus Christi 2026');

  // Easter movable holidays for 2027 (Easter = 2027-03-28)
  assert.equal(isSuporteXPointHoliday('2027-02-08'), true, 'Carnaval Monday 2027');
  assert.equal(isSuporteXPointHoliday('2027-02-09'), true, 'Carnaval Tuesday 2027');
  assert.equal(isSuporteXPointHoliday('2027-03-26'), true, 'Sexta-Feira Santa 2027');
  assert.equal(isSuporteXPointHoliday('2027-05-27'), true, 'Corpus Christi 2027');

  // Easter movable holidays for 2028 (Easter = 2028-04-16)
  assert.equal(isSuporteXPointHoliday({ year: 2028, month: 2, day: 28 }), true, 'Carnaval Monday 2028');
  assert.equal(isSuporteXPointHoliday({ year: 2028, month: 2, day: 29 }), true, 'Carnaval Tuesday 2028');
  assert.equal(isSuporteXPointHoliday({ year: 2028, month: 4, day: 14 }), true, 'Sexta-Feira Santa 2028');
  assert.equal(isSuporteXPointHoliday({ year: 2028, month: 6, day: 15 }), true, 'Corpus Christi 2028');

  // Regular business days must return false
  assert.equal(isSuporteXPointHoliday('2027-01-04'), false);
  assert.equal(isSuporteXPointHoliday('2027-03-10'), false);
  assert.equal(isSuporteXPointHoliday('2026-12-30'), false);

  // Custom holidays (YYYY-MM-DD, DD/MM/YYYY, object with date)
  const custom = ['2026-12-31', '19/02/2027', { date: '2027-08-15', name: 'Feriado Municipal Especial' }];
  assert.equal(isSuporteXPointHoliday('2026-12-31', custom), true);
  assert.equal(isSuporteXPointHoliday('2027-02-19', custom), true);
  assert.equal(isSuporteXPointHoliday('2027-08-15', custom), true);
});

test('classifySupportEmergency — distinguishes real store-stopping outages from routine questions and generic human requests', () => {
  const criticalSamples = [
    'Socorro, meu PDV travou geral e a loja inteira está parada com fila no caixa!',
    'O servidor principal não liga após queda de energia e nenhum caixa abre o DataDivas',
    'Erro de banco Firebird unavailable database, restaurante parado sem conseguir vender nada',
    'Não consigo emitir nenhuma NFC-e / cupom fiscal e o frente de caixa bloqueou todas as vendas',
    'O TEF caiu em todos os caixas, nenhum cartão passa e o salão está lotado',
    'Nosso único totem de autoatendimento travou na tela preta e os clientes não conseguem fazer pedido'
  ];

  for (const sample of criticalSamples) {
    const res = classifySupportEmergency({ inboundText: sample });
    assert.equal(res.isCriticalEmergency, true, `Expected critical emergency for: "${sample}"`);
  }

  // Multi-turn persistence: client reported critical outage in previous message and now sends RustDesk ID
  const followUpRes = classifySupportEmergency({
    inboundText: 'Já reiniciei e continua igual. Loja Burger Center, ID RustDesk 845 291 003',
    recentMessages: [
      { sender_type: 'client', text_content: 'Nosso caixa travou tudo e estamos sem conseguir vender nada na loja!' },
      { sender_type: 'bot', text_content: 'Tente reiniciar o serviço Firebird. Se persistir, envie Loja e RustDesk.' }
    ]
  });
  assert.equal(followUpRes.isCriticalEmergency, true);

  const routineSamples = [
    'Preciso da segunda via do boleto da mensalidade deste mês',
    'Como faço para enviar os arquivos XML das notas fiscais do caixa para o contador?',
    'Quero cadastrar um produto novo e alterar o preço de uma bebida no cardápio digital',
    'Quero falar com um atendente humano por favor',
    'Tem algum técnico disponível aí?',
    'Gostaria de agendar um treinamento do financeiro para minha gerente',
    'Como tiro o relatório de vendas do mês passado no DataDivas?',
    'Boa noite, tudo bem? Só uma dúvida simples sobre cadastro de garçom'
  ];

  for (const sample of routineSamples) {
    const res = classifySupportEmergency({ inboundText: sample });
    assert.equal(res.isCriticalEmergency, false, `Expected NON-emergency for: "${sample}"`);
  }
});

test('resolveNextSupportOpeningInfo — computes exact Portuguese opening labels across weekday nights, Friday vs Saturday nights, Sundays, and holidays', () => {
  // 1. Tuesday madrugada 04:00 -> opens today at 09:00
  const tueEarly = resolveNextSupportOpeningInfo(new Date('2027-01-05T04:00:00-03:00'));
  assert.match(tueEarly.label, /hoje.*primeiro hor[aá]rio.*09:00/i);

  // 2. Tuesday night 22:15 -> opens tomorrow (Wednesday) at 09:00
  const tueNight = resolveNextSupportOpeningInfo(new Date('2027-01-05T22:15:00-03:00'));
  assert.match(tueNight.label, /amanh[aã].*primeiro hor[aá]rio.*09:00/i);

  // 3. Friday night 22:00 (2027-01-08) -> Saturday plantão opens tomorrow at 09:00; full team opens Monday at 09:00
  const friNight = resolveNextSupportOpeningInfo(new Date('2027-01-08T22:00:00-03:00'));
  assert.equal(friNight.dateKey, '2027-01-09');
  assert.match(friNight.label, /amanh[aã].*primeiro hor[aá]rio.*09:00/i);
  const friNightFullTeam = resolveNextSupportOpeningInfo(new Date('2027-01-08T22:00:00-03:00'), [], {
    requireFullTeam: true
  });
  assert.equal(friNightFullTeam.dateKey, '2027-01-11');
  assert.match(friNightFullTeam.label, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);

  // 4. Saturday night 20:05 and 22:00 (2027-01-09) -> skips Sunday (closed) -> Monday 09:00!
  for (const satTime of ['20:05:00', '22:00:00']) {
    const satNight = resolveNextSupportOpeningInfo(new Date(`2027-01-09T${satTime}-03:00`));
    assert.equal(satNight.dateKey, '2027-01-11');
    assert.match(satNight.label, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);
  }

  // 5. Sunday any time (02:30, 14:00, 22:00 on 2027-01-10) -> Monday 09:00!
  for (const sunTime of ['02:30:00', '14:00:00', '22:00:00']) {
    const sunInfo = resolveNextSupportOpeningInfo(new Date(`2027-01-10T${sunTime}-03:00`));
    assert.equal(sunInfo.dateKey, '2027-01-11');
    assert.match(sunInfo.label, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);
  }

  // 6. Pre-holiday night 31/12/2026 22:00 (Thursday) -> 01/01/2027 09:00 holiday plantão; full team -> Monday 04/01/2027 09:00
  const preNewYear = resolveNextSupportOpeningInfo(new Date('2026-12-31T22:00:00-03:00'));
  assert.equal(preNewYear.dateKey, '2027-01-01');
  assert.equal(preNewYear.isHoliday, true);
  assert.match(preNewYear.label, /amanh[aã].*primeiro hor[aá]rio.*09:00/i);

  const preNewYearFullTeam = resolveNextSupportOpeningInfo(new Date('2026-12-31T22:00:00-03:00'), [], {
    requireFullTeam: true
  });
  assert.equal(preNewYearFullTeam.dateKey, '2027-01-04');
  assert.match(preNewYearFullTeam.label, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);
});

test('Business Rules Matrix — Weekday (09:00-17:30, 17:30-18:00, 18:00-21:30, 21:30-09:00) in America/Sao_Paulo', () => {
  // 1. Weekday 09:00 to 17:29 -> WEEKDAY_FULL_TEAM (standard transfer allowed even for routine requests)
  const weekdayMorning = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-05T09:00:00-03:00'),
    inboundText: 'Quero falar com um técnico para configurar minha impressora'
  });
  assert.equal(weekdayMorning.enabled, true);
  assert.equal(weekdayMorning.shiftMode, 'WEEKDAY_FULL_TEAM');
  assert.equal(weekdayMorning.transferPolicy, 'STANDARD');
  assert.equal(weekdayMorning.allowHumanTransfer, true);

  const weekday1729 = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-05T17:29:00-03:00'),
    inboundText: 'Preciso de suporte técnico humano'
  });
  assert.equal(weekday1729.shiftMode, 'WEEKDAY_FULL_TEAM');
  assert.equal(weekday1729.allowHumanTransfer, true);

  // 2. Shift Transition 17:30 to 17:59 -> SHIFT_TRANSITION (blocked)
  const transition1730 = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-05T17:30:00-03:00'),
    inboundText: 'Meu caixa travou geral e a loja está parada'
  });
  assert.equal(transition1730.shiftMode, 'SHIFT_TRANSITION');
  assert.equal(transition1730.transferPolicy, 'BLOCKED_TRANSITION');
  assert.equal(transition1730.allowHumanTransfer, false);

  // 3. Night shift 18:00 to 21:29 -> NIGHT_SINGLE_TECH_EMERGENCY_ONLY
  const nightRoutine = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-05T19:15:00-03:00'),
    inboundText: 'Quero falar com atendente para pegar os XMLs do contador'
  });
  assert.equal(nightRoutine.shiftMode, 'NIGHT_SINGLE_TECH_EMERGENCY_ONLY');
  assert.equal(nightRoutine.transferPolicy, 'EMERGENCY_ONLY');
  assert.equal(nightRoutine.isCriticalEmergency, false);
  assert.equal(nightRoutine.allowHumanTransfer, false);

  const nightEmergency = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-05T21:29:00-03:00'),
    inboundText: 'Servidor Firebird caiu e todos os caixas do restaurante pararam sem emitir NFC-e!'
  });
  assert.equal(nightEmergency.shiftMode, 'NIGHT_SINGLE_TECH_EMERGENCY_ONLY');
  assert.equal(nightEmergency.transferPolicy, 'EMERGENCY_ONLY');
  assert.equal(nightEmergency.isCriticalEmergency, true);
  assert.equal(nightEmergency.allowHumanTransfer, true);

  // 4. Off-hours >= 21:30 and < 09:00 -> OFF_HOURS_NO_HUMAN (blocked even for critical emergencies!)
  const lateNight2130 = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-05T21:30:00-03:00'),
    inboundText: 'Servidor Firebird caiu e todos os caixas do restaurante pararam!'
  });
  assert.equal(lateNight2130.shiftMode, 'OFF_HOURS_NO_HUMAN');
  assert.equal(lateNight2130.transferPolicy, 'BLOCKED_NO_HUMAN');
  assert.equal(lateNight2130.allowHumanTransfer, false);
  assert.match(lateNight2130.nextOpeningLabel, /amanh[aã].*primeiro hor[aá]rio.*09:00/i);

  const earlyMorning0859 = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-05T08:59:00-03:00'),
    inboundText: 'Caixa parado desde cedo!'
  });
  assert.equal(earlyMorning0859.shiftMode, 'OFF_HOURS_NO_HUMAN');
  assert.equal(earlyMorning0859.allowHumanTransfer, false);
  assert.match(earlyMorning0859.nextOpeningLabel, /hoje.*primeiro hor[aá]rio.*09:00/i);
});

test('Business Rules Matrix — Saturday (09:00-20:00 single-tech emergency-only, >= 20:00 Monday 09:00), Sunday (closed all day), and Holidays (09:00-20:00 emergency-only, >= 20:00 blocked)', () => {
  // Saturday 14:00 routine vs critical emergency
  const satRoutine = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-09T14:00:00-03:00'),
    inboundText: 'Quero falar com atendente para cadastrar novos produtos no cardápio'
  });
  assert.equal(satRoutine.shiftMode, 'SATURDAY_SINGLE_TECH_EMERGENCY_ONLY');
  assert.equal(satRoutine.transferPolicy, 'EMERGENCY_ONLY');
  assert.equal(satRoutine.allowHumanTransfer, false);
  assert.match(satRoutine.callbackOpeningLabel, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);

  const satEmergency = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-09T19:45:00-03:00'),
    inboundText: 'Loja lotada e o PDV travou geral sem fechar venda nem passar TEF!'
  });
  assert.equal(satEmergency.shiftMode, 'SATURDAY_SINGLE_TECH_EMERGENCY_ONLY');
  assert.equal(satEmergency.allowHumanTransfer, true);

  // Saturday 20:00 and 22:00 -> OFF_HOURS_NO_HUMAN, next opening Monday 09:00
  const sat2200 = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-09T22:00:00-03:00'),
    inboundText: 'PDV travou tudo aqui no restaurante!'
  });
  assert.equal(sat2200.shiftMode, 'OFF_HOURS_NO_HUMAN');
  assert.equal(sat2200.allowHumanTransfer, false);
  assert.match(sat2200.nextOpeningLabel, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);

  // Sunday full day (even critical emergency at 13:00!) -> SUNDAY_CLOSED_NO_HUMAN
  const sundayEmergency = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-10T13:00:00-03:00'),
    inboundText: 'Emergência total, servidor não liga e todos os caixas estão parados!'
  });
  assert.equal(sundayEmergency.shiftMode, 'SUNDAY_CLOSED_NO_HUMAN');
  assert.equal(sundayEmergency.transferPolicy, 'BLOCKED_SUNDAY');
  assert.equal(sundayEmergency.allowHumanTransfer, false);
  assert.match(sundayEmergency.nextOpeningLabel, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);

  // Holiday 2027-01-01 at 15:00: emergency -> ALLOWED, routine -> BLOCKED
  const holiday1500Emergency = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: '2027-01-01 15:00',
    inboundText: 'Restaurante aberto no feriado e caixa principal travado sem emitir cupom fiscal!'
  });
  assert.equal(holiday1500Emergency.isHoliday, true);
  assert.equal(holiday1500Emergency.shiftMode, 'HOLIDAY_SINGLE_TECH_EMERGENCY_ONLY');
  assert.equal(holiday1500Emergency.transferPolicy, 'EMERGENCY_ONLY');
  assert.equal(holiday1500Emergency.allowHumanTransfer, true);

  const holiday1500Routine = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: '2027-01-01 15:00',
    inboundText: 'Preciso da segunda via do boleto e falar com atendente'
  });
  assert.equal(holiday1500Routine.shiftMode, 'HOLIDAY_SINGLE_TECH_EMERGENCY_ONLY');
  assert.equal(holiday1500Routine.allowHumanTransfer, false);

  // Holiday 2027-01-01 at 20:05 -> HOLIDAY_OFF_HOURS_NO_HUMAN (strictly blocked even for critical emergency!)
  const holiday2005 = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: '2027-01-01 20:05',
    inboundText: 'Servidor caiu geral e loja toda parada!'
  });
  assert.equal(holiday2005.isHoliday, true);
  assert.equal(holiday2005.shiftMode, 'HOLIDAY_OFF_HOURS_NO_HUMAN');
  assert.equal(holiday2005.transferPolicy, 'BLOCKED_NO_HUMAN');
  assert.equal(holiday2005.allowHumanTransfer, false);
});

test('buildSuporteXPointSchedulePromptBlock & enforceSuporteXPointTransferGuardrail — rewrites hallucinated transfer promises and flags scheduled CRM callback notes', () => {
  const sundayEval = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-10T16:20:00-03:00'),
    inboundText: 'Preciso que um técnico acesse meu RustDesk 123456789 agora'
  });

  const promptBlock = buildSuporteXPointSchedulePromptBlock(sundayEval);
  assert.ok(promptBlock.includes('SUNDAY_CLOSED_NO_HUMAN'));
  assert.ok(promptBlock.includes('09:00 às 17:30'));
  assert.ok(promptBlock.includes('18:00 às 21:30'));
  assert.ok(promptBlock.includes('09:00 às 20:00'));
  assert.equal(/08h00?\s*[àa]s\s*19h00?|08:00\s*[àa]s\s*19:00|8h\s*[àa]s\s*18h/i.test(promptBlock), false);

  // Hallucinated immediate transfer on Sunday gets rewritten into truthful Monday 09:00 ticket commitment!
  const rewritten = enforceSuporteXPointTransferGuardrail({
    responseText:
      'Tente reiniciar o serviço Firebird em services.msc.\n\n[TRANSFERIR_HUMANO] Vou te transferir agora para um técnico da nossa equipe acessar seu RustDesk em instantes!',
    policyEvaluation: sundayEval,
    requestedHumanTransfer: true,
    inboundText: 'Preciso que um técnico acesse meu RustDesk 123456789 agora'
  });

  assert.equal(rewritten.allowHumanTransfer, false);
  assert.equal(rewritten.effectiveHumanTransfer, false);
  assert.equal(rewritten.blockedTransfer, true);
  assert.equal(rewritten.wasRewritten, true);
  assert.equal(rewritten.shouldRecordScheduledCallbackNote, true);
  assert.ok(rewritten.responseText.includes('services.msc'), 'Must preserve valid N1 technical guidance');
  assert.equal(/vou te transferir|em instantes|\[TRANSFERIR/i.test(rewritten.responseText), false);
  assert.match(rewritten.responseText, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);
  assert.ok(rewritten.scheduledCallbackNote?.title);

  // External vendor PayGo ticket mention ("abrimos o chamado técnico lá na Pay-Go") must NOT be misclassified as human chat transfer!
  const paygoGuard = enforceSuporteXPointTransferGuardrail({
    responseText:
      'Só para te atualizar: já abrimos o chamado técnico lá na PayGo sobre aquela queda de conexão do TEF. Assim que nos derem retorno por e-mail, te aviso por aqui!',
    policyEvaluation: sundayEval,
    requestedHumanTransfer: false,
    inboundText: 'Alguma novidade do erro TEF?'
  });
  assert.equal(paygoGuard.wasRewritten, false);
  assert.equal(paygoGuard.blockedTransfer, false);
  assert.equal(paygoGuard.effectiveHumanTransfer, false);
});

const XPOINT_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';

const XPOINT_COMPANY_SETTINGS = {
  selectedCategory: 'software',
  nome_ia: 'X-Point Soluções',
  siteUrl: 'https://xpointsolucoes.com.br',
  documentationLink: 'https://xpointsolucoes.com.br',
  totem_site_url: 'https://totem.xpointsolucoes.com.br',
  totem_pro_enabled: true,
  ai_24_7_self_service: true,
  horario_funcionamento: 'Segunda a Sexta: das 08h00 às 19h00. Sábado e Domingo: Fechado.'
};

const SUPPORT_BOT_SETTINGS = {
  id: '3b8ad6b3-6386-4703-bf52-76b87afd9e7b',
  name: 'Suporte Técnico X-Point (Autoatendimento & Triagem N1/N2)',
  description:
    'Agente oficial de Autoatendimento Técnico N1 (RAG-First) e Triagem N2 (RustDesk, Áudio & Visão IA) exclusivo da caixa Suporte X-Point.',
  enabled_endpoints: ['cep']
};

function createTestSupabase(initialState = {}) {
  const tables = {
    companies: [
      {
        id: XPOINT_TENANT_ID,
        name: 'X-Point Soluções',
        global_ai_enabled: true,
        settings: XPOINT_COMPANY_SETTINGS
      },
      ...(initialState.companies || [])
    ],
    contacts: [...(initialState.contacts || [])],
    conversations: [...(initialState.conversations || [])],
    messages: [...(initialState.messages || [])],
    contact_notes: [...(initialState.contact_notes || [])],
    bots: [...(initialState.bots || [])],
    whatsapp_instances: [...(initialState.whatsapp_instances || [])]
  };
  let seq = 1;

  function applyFilters(rows, filters) {
    return rows.filter((row) =>
      filters.every((f) => {
        if (f.type === 'eq') return row?.[f.col] === f.val;
        if (f.type === 'neq') return row?.[f.col] !== f.val;
        if (f.type === 'is') return (row?.[f.col] ?? null) === f.val;
        if (f.type === 'in') return Array.isArray(f.val) && f.val.includes(row?.[f.col]);
        if (f.type === 'gte') return (row?.[f.col] ?? '') >= f.val;
        if (f.type === 'lte') return (row?.[f.col] ?? '') <= f.val;
        return true;
      })
    );
  }

  function buildQuery(tableName) {
    if (!tables[tableName]) tables[tableName] = [];
    const ctx = { op: 'select', payload: null, filters: [], orderBy: null, limitCount: null };

    const execute = () => {
      const store = tables[tableName];
      if (ctx.op === 'insert') {
        const items = Array.isArray(ctx.payload) ? ctx.payload : [ctx.payload];
        const inserted = items.map((item) => {
          const row = {
            id: item?.id || `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
            created_at: item?.created_at || new Date().toISOString(),
            ...item
          };
          store.push(row);
          return row;
        });
        return { data: inserted, error: null };
      }
      if (ctx.op === 'update') {
        const matched = applyFilters(store, ctx.filters);
        for (const row of matched) Object.assign(row, ctx.payload);
        return { data: matched, error: null };
      }
      let result = [...applyFilters(store, ctx.filters)];
      if (ctx.orderBy) {
        const { col, ascending } = ctx.orderBy;
        result.sort((a, b) =>
          (a?.[col] ?? '') < (b?.[col] ?? '')
            ? ascending
              ? -1
              : 1
            : (a?.[col] ?? '') > (b?.[col] ?? '')
              ? ascending
                ? 1
                : -1
              : 0
        );
      }
      if (typeof ctx.limitCount === 'number') {
        result = result.slice(0, ctx.limitCount);
      }
      return { data: result, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      insert(payload) {
        ctx.op = 'insert';
        ctx.payload = payload;
        return builder;
      },
      update(payload) {
        ctx.op = 'update';
        ctx.payload = payload;
        return builder;
      },
      eq(col, val) {
        ctx.filters.push({ type: 'eq', col, val });
        return builder;
      },
      neq(col, val) {
        ctx.filters.push({ type: 'neq', col, val });
        return builder;
      },
      is(col, val) {
        ctx.filters.push({ type: 'is', col, val });
        return builder;
      },
      in(col, val) {
        ctx.filters.push({ type: 'in', col, val });
        return builder;
      },
      gte(col, val) {
        ctx.filters.push({ type: 'gte', col, val });
        return builder;
      },
      lte(col, val) {
        ctx.filters.push({ type: 'lte', col, val });
        return builder;
      },
      or() {
        return builder;
      },
      order(col, { ascending = true } = {}) {
        ctx.orderBy = { col, ascending };
        return builder;
      },
      limit(n) {
        ctx.limitCount = n;
        return builder;
      },
      async maybeSingle() {
        const { data, error } = execute();
        return { data: data?.[0] || null, error };
      },
      async single() {
        const { data, error } = execute();
        return { data: data?.[0] || null, error };
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(execute()).then(onFulfilled, onRejected);
      }
    };
    return builder;
  }

  return {
    tables,
    from(name) {
      return buildQuery(name);
    }
  };
}

test('AutomationWorker Integration — Sunday blocks Escalar_humano tool, prevents ai_paused, rewrites hallucinated transfer promise, and logs scheduled CRM ticket note', async () => {
  resetCrmNoteDedupCacheForTests();
  const convId = '00000000-0000-4000-8000-00000000a101';
  const contactId = '00000000-0000-4000-8000-00000000c101';

  const db = createTestSupabase({
    contacts: [
      {
        id: contactId,
        tenant_id: XPOINT_TENANT_ID,
        name: 'Carlos',
        phone: '5511988887777',
        whatsapp_jid: '5511988887777@s.whatsapp.net',
        bot_status: 'active'
      }
    ],
    conversations: [
      {
        id: convId,
        tenant_id: XPOINT_TENANT_ID,
        contact_id: contactId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        status: 'bot',
        ai_paused: false
      }
    ]
  });

  const origGetGenAI = AutomationWorker.getGenAI.bind(AutomationWorker);
  const capturedSystemPrompts = [];
  const capturedToolResponses = [];
  let turnCall = 0;

  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const sysText = cfg?.systemInstruction?.parts?.[0]?.text || '';
      capturedSystemPrompts.push(sysText);
      return {
        async generateContent(req) {
          turnCall += 1;
          const contents = req?.contents || req || [];
          const lastTurn = Array.isArray(contents) ? contents[contents.length - 1] : null;
          if (lastTurn?.parts) {
            for (const p of lastTurn.parts) {
              if (p?.functionResponse) capturedToolResponses.push(p.functionResponse);
            }
          }
          if (turnCall === 1) {
            const fc = {
              name: 'Escalar_humano',
              args: {
                motivo: 'Acesso remoto domingo',
                dificuldade_detalhada: 'Cliente pediu acesso RustDesk para impressora no domingo'
              }
            };
            return {
              response: {
                text: () => '',
                functionCalls: () => [fc],
                candidates: [{ content: { parts: [{ functionCall: fc }] } }]
              }
            };
          }
          const stubbornReply =
            'Reinicie o Spooler de Impressão em services.msc.\n\nVou te transferir agora para um técnico acessar o seu RustDesk em instantes!';
          return {
            response: {
              text: () => stubbornReply,
              functionCalls: () => [],
              candidates: [{ content: { parts: [{ text: stubbornReply }] } }]
            }
          };
        }
      };
    }
  });

  try {
    AutomationWorker.pendingHandoffConvs?.delete(convId);
    const reply = await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      contactId,
      jid: '5511988887777@s.whatsapp.net',
      textMessage: 'Preciso que um técnico acesse meu RustDesk 998877665 para ver minha impressora',
      messageType: 'text',
      botId: SUPPORT_BOT_SETTINGS.id,
      botSettings: {
        ...SUPPORT_BOT_SETTINGS,
        _testNow: '2027-01-10T14:30:00-03:00' // Sunday 14:30 BRT
      },
      supabaseClient: db
    });

    // 1. System prompt injected authoritative Suporte X-Point schedule and suppressed old "08h00 às 19h00"
    assert.ok(capturedSystemPrompts[0].includes('POLÍTICA SOBERANA DE HORÁRIO, PLANTÃO E TRANSFERÊNCIA HUMANA — SUPORTE X-POINT'));
    assert.equal(/08h00\s*às\s*19h00/i.test(capturedSystemPrompts[0]), false);

    // 2. Escalar_humano tool call was deterministically blocked
    assert.equal(capturedToolResponses.length, 1);
    assert.equal(capturedToolResponses[0].response.transferencia_humana_bloqueada_por_horario, true);

    // 3. Conversation is NOT marked for human handoff / NOT paused
    assert.equal(AutomationWorker.pendingHandoffConvs?.has(convId), false);
    assert.equal(db.tables.conversations[0].ai_paused, false);
    assert.equal(db.tables.conversations[0].status, 'bot');

    // 4. Stubborn hallucinated transfer text was rewritten to Monday 09:00 while preserving Spooler N1 instruction
    assert.ok(reply.includes('services.msc'));
    assert.equal(/vou te transferir|em instantes/i.test(reply), false);
    assert.match(reply, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);

    // 5. Internal CRM scheduled callback note recorded (and zero 'human_handoff' notes)
    assert.equal(db.tables.contact_notes.length, 1);
    assert.equal(db.tables.contact_notes[0].media_metadata?.category, 'support_scheduled_callback');
    assert.match(db.tables.contact_notes[0].content, /segunda-feira.*09:00/i);
  } finally {
    AutomationWorker.getGenAI = origGetGenAI;
  }
});

test('AutomationWorker Integration — Night Shift (19:30 BRT) blocks routine XML transfer but allows real critical PDV/Firebird outage transfer', async () => {
  resetCrmNoteDedupCacheForTests();
  const origGetGenAI = AutomationWorker.getGenAI.bind(AutomationWorker);

  try {
    // Part A: Routine XML request at 19:30 BRT -> Escalar_humano BLOCKED
    const convRoutine = '00000000-0000-4000-8000-00000000a201';
    const contactRoutine = '00000000-0000-4000-8000-00000000c201';
    const dbRoutine = createTestSupabase({
      contacts: [{ id: contactRoutine, tenant_id: XPOINT_TENANT_ID, name: 'Ana', phone: '5511977771111' }],
      conversations: [
        {
          id: convRoutine,
          tenant_id: XPOINT_TENANT_ID,
          contact_id: contactRoutine,
          instance_id: SUPORTE_XPOINT_INSTANCE_ID,
          status: 'bot',
          ai_paused: false
        }
      ]
    });

    let callA = 0;
    AutomationWorker.getGenAI = () => ({
      getGenerativeModel() {
        return {
          async generateContent() {
            callA += 1;
            if (callA === 1) {
              const fc = { name: 'Escalar_humano', args: { motivo: 'Cliente pediu atendente para XML' } };
              return {
                response: {
                  text: () => '',
                  functionCalls: () => [fc],
                  candidates: [{ content: { parts: [{ functionCall: fc }] } }]
                }
              };
            }
            const txt =
              'Você pode baixar os XMLs direto em https://service.xpointsolucoes.com.br:8443/painel/. Caso ainda precise de auxílio humano, registrei seu chamado técnico para retorno amanhã, no primeiro horário (às 09:00).';
            return {
              response: {
                text: () => txt,
                functionCalls: () => [],
                candidates: [{ content: { parts: [{ text: txt }] } }]
              }
            };
          }
        };
      }
    });

    AutomationWorker.pendingHandoffConvs?.delete(convRoutine);
    const replyRoutine = await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convRoutine,
      contactId: contactRoutine,
      jid: '5511977771111@s.whatsapp.net',
      textMessage: 'Quero falar com um atendente para pegar os XMLs fiscais para o contador',
      messageType: 'text',
      botId: SUPPORT_BOT_SETTINGS.id,
      botSettings: {
        ...SUPPORT_BOT_SETTINGS,
        _testNow: '2027-01-05T19:30:00-03:00' // Tuesday 19:30 BRT
      },
      supabaseClient: dbRoutine
    });

    assert.equal(AutomationWorker.pendingHandoffConvs?.has(convRoutine), false);
    assert.ok(replyRoutine.includes('8443/painel'));
    assert.equal(dbRoutine.tables.contact_notes.length, 1);
    assert.equal(dbRoutine.tables.contact_notes[0].media_metadata?.category, 'support_scheduled_callback');

    // Part B: Critical store-stopping outage at 19:30 BRT -> Escalar_humano ALLOWED!
    resetCrmNoteDedupCacheForTests();
    const convCrit = '00000000-0000-4000-8000-00000000a202';
    const contactCrit = '00000000-0000-4000-8000-00000000c202';
    const dbCrit = createTestSupabase({
      contacts: [{ id: contactCrit, tenant_id: XPOINT_TENANT_ID, name: 'Marcos', phone: '5511977772222' }],
      conversations: [
        {
          id: convCrit,
          tenant_id: XPOINT_TENANT_ID,
          contact_id: contactCrit,
          instance_id: SUPORTE_XPOINT_INSTANCE_ID,
          status: 'bot',
          ai_paused: false
        }
      ]
    });

    let callB = 0;
    AutomationWorker.getGenAI = () => ({
      getGenerativeModel() {
        return {
          async generateContent() {
            callB += 1;
            if (callB === 1) {
              const fc = {
                name: 'Escalar_humano',
                args: {
                  motivo: 'Emergência crítica: servidor Firebird inoperante com loja parada',
                  dificuldade_detalhada: 'Loja Sabor Real (CNPJ 12.345.678/0001-99), RustDesk 441229881'
                }
              };
              return {
                response: {
                  text: () => '',
                  functionCalls: () => [fc],
                  candidates: [{ content: { parts: [{ functionCall: fc }] } }]
                }
              };
            }
            const txt =
              'Já acionei nosso técnico do plantão noturno com prioridade máxima para acessar o RustDesk 441229881 da sua loja agora!';
            return {
              response: {
                text: () => txt,
                functionCalls: () => [],
                candidates: [{ content: { parts: [{ text: txt }] } }]
              }
            };
          }
        };
      }
    });

    AutomationWorker.pendingHandoffConvs?.delete(convCrit);
    const replyCrit = await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convCrit,
      contactId: contactCrit,
      jid: '5511977772222@s.whatsapp.net',
      textMessage:
        'Socorro! Nosso servidor Firebird caiu, todos os caixas estão parados sem conseguir vender nada e o salão está lotado! Loja Sabor Real, RustDesk 441229881',
      messageType: 'text',
      botId: SUPPORT_BOT_SETTINGS.id,
      botSettings: {
        ...SUPPORT_BOT_SETTINGS,
        _testNow: '2027-01-05T19:30:00-03:00' // Tuesday 19:30 BRT
      },
      supabaseClient: dbCrit
    });

    assert.equal(AutomationWorker.pendingHandoffConvs?.has(convCrit), true);
    assert.ok(replyCrit.includes('plantão noturno'));
    assert.equal(dbCrit.tables.contact_notes.length, 1);
    assert.equal(dbCrit.tables.contact_notes[0].media_metadata?.category, 'human_handoff');
    AutomationWorker.pendingHandoffConvs?.delete(convCrit);
  } finally {
    AutomationWorker.getGenAI = origGetGenAI;
  }
});

test('AutomationWorker Integration — Contingency mode on Suporte X-Point blocks Sunday/Off-hours human pause and reports official support schedule', async () => {
  resetCrmNoteDedupCacheForTests();
  const convId = '00000000-0000-4000-8000-00000000a301';
  const contactId = '00000000-0000-4000-8000-00000000c301';
  const db = createTestSupabase({
    contacts: [{ id: contactId, tenant_id: XPOINT_TENANT_ID, name: 'Paulo', phone: '5511966665555' }],
    conversations: [
      {
        id: convId,
        tenant_id: XPOINT_TENANT_ID,
        contact_id: contactId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        status: 'bot',
        ai_paused: false
      }
    ]
  });

  const sundayHumanReply = await AutomationWorker.generateContingencyResponse({
    textMessage: 'Quero falar com um técnico humano agora',
    botSettings: {
      ...SUPPORT_BOT_SETTINGS,
      _testNow: '2027-01-10T16:00:00-03:00' // Sunday 16:00 BRT
    },
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    companySettings: XPOINT_COMPANY_SETTINGS,
    companyName: 'X-Point Soluções',
    conversationId: convId,
    contactInfo: { id: contactId, name: 'Paulo' },
    tenantId: XPOINT_TENANT_ID,
    supabaseClient: db
  });

  assert.equal(db.tables.conversations[0].ai_paused, false, 'Must NOT pause AI on Sunday in contingency mode');
  assert.equal(/j[aá] transferi|em instantes/i.test(sundayHumanReply), false);
  assert.match(sundayHumanReply, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);

  const scheduleReply = await AutomationWorker.generateContingencyResponse({
    textMessage: 'Qual o horário de funcionamento do suporte?',
    botSettings: {
      ...SUPPORT_BOT_SETTINGS,
      _testNow: '2027-01-05T11:00:00-03:00'
    },
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    companySettings: XPOINT_COMPANY_SETTINGS,
    companyName: 'X-Point Soluções',
    conversationId: convId,
    contactInfo: { id: contactId, name: 'Paulo' },
    tenantId: XPOINT_TENANT_ID,
    supabaseClient: db
  });

  assert.equal(/08h00\s*às\s*19h00/i.test(scheduleReply), false);
  assert.ok(scheduleReply.includes('09:00 às 17:30'));
  assert.ok(scheduleReply.includes('18:00 às 21:30'));
  assert.ok(scheduleReply.includes('09:00 às 20:00'));
});

test('AutomationWorker Integration — Comercial X-Point (f695a096-cb11-48aa-b603-27f0d41ae97d) is 100% unaffected even on Sunday at 22:30 BRT', async () => {
  resetCrmNoteDedupCacheForTests();
  const convId = '00000000-0000-4000-8000-00000000a401';
  const contactId = '00000000-0000-4000-8000-00000000c401';
  const commercialBot = {
    id: '00000000-0000-4000-8000-00000000b401',
    name: 'Closer de Vendas',
    enabled_endpoints: ['totem_pro', 'cep'],
    _testNow: '2027-01-10T22:30:00-03:00' // Sunday 22:30 BRT
  };

  const db = createTestSupabase({
    contacts: [{ id: contactId, tenant_id: XPOINT_TENANT_ID, name: 'Lead', phone: '5511955554444' }],
    conversations: [
      {
        id: convId,
        tenant_id: XPOINT_TENANT_ID,
        contact_id: contactId,
        instance_id: COMERCIAL_XPOINT_INSTANCE_ID,
        status: 'bot',
        ai_paused: false
      }
    ]
  });

  const origGetGenAI = AutomationWorker.getGenAI.bind(AutomationWorker);
  const capturedPrompts = [];
  let call = 0;

  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      capturedPrompts.push(cfg?.systemInstruction?.parts?.[0]?.text || '');
      return {
        async generateContent() {
          call += 1;
          if (call === 1) {
            const fc = { name: 'Escalar_humano', args: { motivo: 'Lead B2B pediu consultor humano' } };
            return {
              response: {
                text: () => '',
                functionCalls: () => [fc],
                candidates: [{ content: { parts: [{ functionCall: fc }] } }]
              }
            };
          }
          const txt = 'Perfeito! Vou transferir seu atendimento para um consultor comercial agora.';
          return {
            response: {
              text: () => txt,
              functionCalls: () => [],
              candidates: [{ content: { parts: [{ text: txt }] } }]
            }
          };
        }
      };
    }
  });

  try {
    AutomationWorker.pendingHandoffConvs?.delete(convId);
    const reply = await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: COMERCIAL_XPOINT_INSTANCE_ID,
      conversationId: convId,
      contactId,
      jid: '5511955554444@s.whatsapp.net',
      textMessage: 'Quero falar com um consultor humano',
      messageType: 'text',
      botId: commercialBot.id,
      botSettings: commercialBot,
      supabaseClient: db
    });

    assert.equal(
      capturedPrompts[0].includes('POLÍTICA SOBERANA DE HORÁRIO, PLANTÃO E TRANSFERÊNCIA HUMANA — SUPORTE X-POINT'),
      false
    );
    assert.equal(AutomationWorker.pendingHandoffConvs?.has(convId), true);
    assert.match(reply, /Vou transferir seu atendimento para um consultor comercial agora\./);
    AutomationWorker.pendingHandoffConvs?.delete(convId);
  } finally {
    AutomationWorker.getGenAI = origGetGenAI;
  }
});

test('Edge-case Triage & Guardrail — multi-register outages, delivery integration stops, and subtle transfer phrasings', () => {
  // Subtle critical emergencies
  for (const crit of [
    'O caixa 1 e o caixa 2 travaram ao mesmo tempo e estamos com fila na porta!',
    'O sistema deu erro de conexão com o banco de dados e ninguém consegue lançar pedido no salão',
    'O Gestor de Pedidos e iFood pararam de integrar no meio do jantar e a cozinha está parada!',
    'A impressora do único caixa parou e não fecha nenhuma venda no PDV'
  ]) {
    assert.equal(
      classifySupportEmergency({ inboundText: crit }).isCriticalEmergency,
      true,
      `Expected critical emergency for: "${crit}"`
    );
  }

  // Subtle non-emergencies mentioning technical keywords without live store-stopping outage
  for (const nonCrit of [
    'Como configuro uma impressora nova que comprei para instalar semana que vem?',
    'Quero saber como funciona a integração do TEF PayGo no sistema',
    'Podem me ajudar a alterar o horário da loja no cardápio digital?',
    'Preciso trocar o e-mail do contador no painel fiscal'
  ]) {
    assert.equal(
      classifySupportEmergency({ inboundText: nonCrit }).isCriticalEmergency,
      false,
      `Expected non-emergency for: "${nonCrit}"`
    );
  }

  // Subtle hallucinated immediate-transfer promises off-hours
  const offHoursEval = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-05T23:10:00-03:00'),
    inboundText: 'Preciso de suporte'
  });

  for (const hallucinated of [
    'Perfeito! Já registrei os detalhes técnicos do seu chamado e acionei nossa equipe de suporte para assumir seu atendimento.',
    'Aguarde um momento que um técnico já vai entrar na conversa para te ajudar.',
    'Vou pedir para um técnico assumir o seu atendimento agora mesmo.',
    'Estou passando seu caso para o suporte N2 acessar seu computador em alguns minutos.'
  ]) {
    const res = enforceSuporteXPointTransferGuardrail({
      responseText: hallucinated,
      policyEvaluation: offHoursEval,
      requestedHumanTransfer: false,
      inboundText: 'Preciso de suporte'
    });
    assert.equal(res.blockedTransfer, true, `Must detect & block hallucinated promise: "${hallucinated}"`);
    assert.equal(res.wasRewritten, true, `Must rewrite hallucinated promise: "${hallucinated}"`);
    assert.equal(res.shouldRecordScheduledCallbackNote, true);
    assert.match(res.responseText, /amanh[aã].*primeiro hor[aá]rio.*09:00/i);
  }
});

test('QA Regression #104 — Bug 1 (bare caixa outages), Bug 2 (chamei/pessoa responsável/alguém da equipe promises vs future scheduled callbacks), and Bug 3 (Registrar_anotacao_crm_interna after blocked Escalar_humano)', async () => {
  // Bug 1: Bare "caixa" / "o caixa" / "os caixas" outage phrasings must classify as critical emergency
  for (const bareCaixaCrit of [
    'Caixa travado geral!',
    'O caixa travou!',
    'O caixa parou e tem fila!',
    'Caixa não abre!',
    'Os caixas travaram'
  ]) {
    const res = classifySupportEmergency({ inboundText: bareCaixaCrit });
    assert.equal(res.isCriticalEmergency, true, `Expected critical emergency for bare caixa outage: "${bareCaixaCrit}"`);
  }

  // Routine "caixa" mentions without outage predicates must stay false
  for (const routineCaixa of [
    'Como reimprimir fita de caixa de ontem?',
    'Dúvida sobre fechamento de caixa do mês passado'
  ]) {
    const res = classifySupportEmergency({ inboundText: routineCaixa });
    assert.equal(res.isCriticalEmergency, false, `Expected NON-emergency for routine caixa query: "${routineCaixa}"`);
  }

  // Bug 2: All 5 past/present transfer hallucination phrasings must be caught and rewritten off-hours
  const sundayPolicy = evaluateSuporteXPointSchedulePolicy({
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    now: new Date('2027-01-10T15:00:00-03:00'),
    inboundText: 'Preciso de suporte'
  });

  for (const hallucinatedPromise of [
    'Já chamei um técnico da nossa equipe para assumir seu atendimento.',
    'Chamei uma pessoa responsável do suporte para te atender agora.',
    'Acabei de chamar um técnico para acessar seu RustDesk.',
    'Vou chamar alguém da equipe técnica para olhar isso agora.',
    'Um técnico da nossa equipe vai entrar em contato agora mesmo por aqui para assumir.'
  ]) {
    const guard = enforceSuporteXPointTransferGuardrail({
      responseText: hallucinatedPromise,
      policyEvaluation: sundayPolicy,
      requestedHumanTransfer: false,
      inboundText: 'Preciso de suporte'
    });
    assert.equal(guard.blockedTransfer, true, `Must detect & block: "${hallucinatedPromise}"`);
    assert.equal(guard.wasRewritten, true, `Must rewrite: "${hallucinatedPromise}"`);
    assert.match(guard.responseText, /segunda-feira.*primeiro hor[aá]rio.*09:00/i);
  }

  // Truthful future scheduled callback commitment must NEVER be misclassified as immediate transfer promise
  const truthfulScheduledMsg =
    'Aos domingos não temos expediente humano, mas já registrei seu chamado técnico e um técnico da nossa equipe vai entrar em contato na segunda-feira, no primeiro horário (às 09:00).';
  const truthfulGuard = enforceSuporteXPointTransferGuardrail({
    responseText: truthfulScheduledMsg,
    policyEvaluation: sundayPolicy,
    requestedHumanTransfer: false,
    inboundText: 'Preciso de suporte'
  });
  assert.equal(truthfulGuard.blockedTransfer, false);
  assert.equal(truthfulGuard.wasRewritten, false);
  assert.equal(truthfulGuard.responseText, truthfulScheduledMsg);
  assert.equal(truthfulGuard.shouldRecordScheduledCallbackNote, true);

  // Bug 3: Registrar_anotacao_crm_interna called in same turn (or Loop 2) after blocked Escalar_humano must NEVER instruct LLM to confirm human handoff
  resetCrmNoteDedupCacheForTests();
  const convId = '00000000-0000-4000-8000-00000000a501';
  const contactId = '00000000-0000-4000-8000-00000000c501';
  const db = createTestSupabase({
    contacts: [{ id: contactId, tenant_id: XPOINT_TENANT_ID, name: 'Renato', phone: '5511944443333' }],
    conversations: [
      {
        id: convId,
        tenant_id: XPOINT_TENANT_ID,
        contact_id: contactId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        status: 'bot',
        ai_paused: false
      }
    ]
  });

  const origGetGenAI = AutomationWorker.getGenAI.bind(AutomationWorker);
  const capturedFunctionResponses = [];
  let turn = 0;

  AutomationWorker.getGenAI = () => ({
    getGenerativeModel() {
      return {
        async generateContent(req) {
          turn += 1;
          const contents = req?.contents || req || [];
          const last = Array.isArray(contents) ? contents[contents.length - 1] : null;
          if (last?.parts) {
            for (const p of last.parts) {
              if (p?.functionResponse) capturedFunctionResponses.push(p.functionResponse);
            }
          }
          if (turn === 1) {
            const fc1 = { name: 'Escalar_humano', args: { motivo: 'Suporte domingo' } };
            const fc2 = {
              name: 'Registrar_anotacao_crm_interna',
              args: {
                titulo: 'Chamado agendado domingo',
                dificuldade_encontrada: 'Cliente precisa de suporte remoto fora de horário'
              }
            };
            return {
              response: {
                text: () => '',
                functionCalls: () => [fc1, fc2],
                candidates: [{ content: { parts: [{ functionCall: fc1 }, { functionCall: fc2 }] } }]
              }
            };
          }
          const finalTxt =
            'Aos domingos não temos suporte técnico humano, mas já registrei seu chamado técnico para retorno na segunda-feira, no primeiro horário (às 09:00).';
          return {
            response: {
              text: () => finalTxt,
              functionCalls: () => [],
              candidates: [{ content: { parts: [{ text: finalTxt }] } }]
            }
          };
        }
      };
    }
  });

  try {
    await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      contactId,
      jid: '5511944443333@s.whatsapp.net',
      textMessage: 'Preciso de um técnico para configurar impressora hoje',
      messageType: 'text',
      botId: SUPPORT_BOT_SETTINGS.id,
      botSettings: {
        ...SUPPORT_BOT_SETTINGS,
        _testNow: '2027-01-10T15:00:00-03:00' // Sunday 15:00 BRT
      },
      supabaseClient: db
    });

    const noteToolResp = capturedFunctionResponses.find((r) => r.name === 'Registrar_anotacao_crm_interna');
    assert.ok(noteToolResp, 'Expected Registrar_anotacao_crm_interna functionResponse');
    assert.equal(noteToolResp.response.consolidada_com_escalonamento_humano, undefined);
    assert.equal(
      /chamou uma pessoa respons[aá]vel/i.test(String(noteToolResp.response.orientacao || '')),
      false,
      `Registrar_anotacao_crm_interna must NOT tell LLM to confirm human handoff when Escalar_humano was blocked! Got: ${noteToolResp.response.orientacao}`
    );
  } finally {
    AutomationWorker.getGenAI = origGetGenAI;
  }
});
