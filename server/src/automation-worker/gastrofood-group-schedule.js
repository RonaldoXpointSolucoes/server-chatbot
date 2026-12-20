/**
 * Inteligência Multi-Tenant de Turnos, Horários e Disponibilidade ao Vivo por Categoria do GastroFood
 * (`gastrofood-group-schedule.js`)
 *
 * Responsabilidades (100% SaaS Multi-Tenant — zero hardcoding por restaurante):
 * 1. Consultar e cachear por `storeId` os grupos `BnGrupo` com `$expand=ListaDisponibilidade/FkDiaSemana`
 *    no GastroFood XData, extraindo os turnos reais de cada categoria (ex: "Refeições: Seg a Sáb das 08:00 às 22:00",
 *    "Café da Manhã: Seg a Sex das 08:00 às 16:00", ou "SempreDisponivel: true").
 * 2. Consultar `ValidateGroupsByDisponibility` (cache curto de 45s) para detectar em tempo real tanto
 *    encerramentos programados de turno quanto pausas manuais emergenciais na cozinha.
 * 3. Injetar no prompt da IA e no retorno de `Consultar_produtos_cardapio` quais categorias estão
 *    DISPONÍVEIS AGORA vs ENCERRADAS/PAUSADAS AGORA, impedindo que a IA ofereça ou monte pedidos de
 *    categorias já encerradas (ex: Refeições após 22:00) e orientando-a a sugerir proativamente as categorias abertas.
 */

import { cleanGastrofoodUuid } from './gastrofood-order-firewall.js';
import { shouldKeepCatalogGroup } from './gastrofood-menu-helper.js';
import { resolveGastrofoodApiOrigin } from './gastrofood-promotions.js';

const DEFAULT_GASTROFOOD_TOKEN =
  'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpYXQiOjE1OTgyNzA4NTksImV4cCI6MTg5MzQxMzI1OX0.mhHkRKeJgvfHmKDe4cZFKLAJKUBVplIlB5GJVBMkjQw';
const BASE_NUVEM_URL = 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem';

export function resolveGastrofoodNuvemBaseUrl(companySettings = {}) {
  const cs = companySettings && typeof companySettings === 'object' ? companySettings : {};
  const originFromPromos = resolveGastrofoodApiOrigin(cs);
  if (originFromPromos && originFromPromos !== 'https://service.xpointsolucoes.com.br:8443') {
    return `${originFromPromos.replace(/\/+$/, '')}/v6/server/nuvem`;
  }
  for (const candidate of [cs.pedido_json_url, cs.status_pedido_json_url, cs.horario_json_url]) {
    const raw = String(candidate || '').trim();
    if (raw && raw.includes('/v6/')) {
      try {
        const parsed = new URL(raw);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          return `${parsed.origin}/v6/server/nuvem`;
        }
      } catch (_) {}
    }
  }
  return originFromPromos
    ? `${originFromPromos.replace(/\/+$/, '')}/v6/server/nuvem`
    : BASE_NUVEM_URL;
}

const groupScheduleMetaCache = new Map(); // storeId -> { groups, fetchedAt }
const liveGroupAvailabilityCache = new Map(); // storeId -> { availableSet, fetchedAt }

const GROUP_META_TTL_MS = 10 * 60 * 1000; // 10 minutes
const LIVE_AVAILABILITY_TTL_MS = 45 * 1000; // 45 seconds

// GastroFood IdDiaSemana: 1 = Segunda, 2 = Terça, 3 = Quarta, 4 = Quinta, 5 = Sexta, 6 = Sábado, 7 = Domingo
// (também suporta Dia por texto: DOMINGO, SEGUNDA-FEIRA, etc.)
const DAY_SHORT_NAMES = {
  1: 'Seg',
  2: 'Ter',
  3: 'Qua',
  4: 'Qui',
  5: 'Sex',
  6: 'Sáb',
  7: 'Dom'
};

function buildAuthHeader(token) {
  const t = String(token || DEFAULT_GASTROFOOD_TOKEN).trim();
  return t.toLowerCase().startsWith('bearer ') ? t : `Bearer ${t}`;
}

/**
 * Converte registro `FkDiaSemana` do GastroFood para índice canônico ISO `1..7` (1=Seg .. 7=Dom).
 */
export function resolveGastrofoodWeekdayNumber(fkDia = null) {
  if (!fkDia || typeof fkDia !== 'object') return null;
  const diaText = String(fkDia.Dia || fkDia.dia || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();

  if (diaText.startsWith('SEG')) return 1;
  if (diaText.startsWith('TER')) return 2;
  if (diaText.startsWith('QUA')) return 3;
  if (diaText.startsWith('QUI')) return 4;
  if (diaText.startsWith('SEX')) return 5;
  if (diaText.startsWith('SAB')) return 6;
  if (diaText.startsWith('DOM')) return 7;

  const num = Number(fkDia.IdDiaSemana ?? fkDia.idDiaSemana);
  if (Number.isInteger(num) && num >= 1 && num <= 7) return num;
  return null;
}

function formatDayNumbersRangePtBr(dayNums = []) {
  const sorted = Array.from(new Set(dayNums.filter(n => n >= 1 && n <= 7))).sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  if (sorted.length === 7) return 'Todos os dias';

  // Verifica se forma intervalo contínuo (ex: 1..6 = Seg a Sáb, 1..5 = Seg a Sex)
  let isContiguous = sorted.length >= 3;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) {
      isContiguous = false;
      break;
    }
  }
  if (isContiguous) {
    return `${DAY_SHORT_NAMES[sorted[0]]} a ${DAY_SHORT_NAMES[sorted[sorted.length - 1]]}`;
  }

  return sorted.map(d => DAY_SHORT_NAMES[d]).join(', ');
}

function parseHhMmToMinutes(hhmm = '') {
  const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
  return h * 60 + min;
}

function getBrazilWallClock(nowDate = new Date()) {
  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(d);

  const map = {};
  for (const p of parts) map[p.type] = p.value;

  const wdMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  const isoDay = wdMap[map.weekday] || 1;
  const hour = Number(map.hour === '24' ? 0 : map.hour || 0);
  const minute = Number(map.minute || 0);
  return {
    isoDay,
    minutesOfDay: hour * 60 + minute,
    hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  };
}

/**
 * Formata um resumo humano conciso em PT-BR dos horários configurados em `BnGrupo.ListaDisponibilidade`.
 * Ex: "Seg a Sáb das 08:00 às 22:00" ou "Durante todo o horário da loja".
 */
export function formatGroupScheduleHumanSummary(group = {}) {
  if (!group || typeof group !== 'object') return '';
  const sempreDisp = group.SempreDisponivel ?? group.sempre_disponivel;
  const rawList = Array.isArray(group.ListaDisponibilidade) ? group.ListaDisponibilidade : [];

  if (sempreDisp === true || rawList.length === 0) {
    return sempreDisp === false && rawList.length === 0
      ? 'Sem turnos ativos cadastrados'
      : 'Durante todo o horário da loja';
  }

  // Agrupa dias que possuem exatamente as mesmas janelas de horário (ex: "08:00 às 22:00")
  const windowsByDay = new Map(); // dayNum -> Set("08:00 às 22:00")
  for (const item of rawList) {
    const start = String(item?.Inicio || item?.inicio || '').trim().slice(0, 5);
    const end = String(item?.Fim || item?.fim || '').trim().slice(0, 5);
    if (!start || !end) continue;
    const dayObj = item?.FkDiaSemana || item?.Dia || item?.fkDiaSemana || null;
    const dayNum = resolveGastrofoodWeekdayNumber(dayObj);
    const winLabel = `${start} às ${end}`;
    if (dayNum) {
      if (!windowsByDay.has(dayNum)) windowsByDay.set(dayNum, new Set());
      windowsByDay.get(dayNum).add(winLabel);
    }
  }

  if (windowsByDay.size === 0) {
    const first = rawList[0];
    const start = String(first?.Inicio || '').trim().slice(0, 5);
    const end = String(first?.Fim || '').trim().slice(0, 5);
    return start && end ? `Das ${start} às ${end}` : 'Horário específico da categoria';
  }

  const daysBySignature = new Map(); // "08:00 às 22:00" -> [1,2,3,4,5,6]
  for (const [dayNum, winSet] of windowsByDay.entries()) {
    const sig = Array.from(winSet).sort().join(' e ');
    if (!daysBySignature.has(sig)) daysBySignature.set(sig, []);
    daysBySignature.get(sig).push(dayNum);
  }

  const parts = [];
  for (const [sig, days] of daysBySignature.entries()) {
    const dayRange = formatDayNumbersRangePtBr(days);
    parts.push(`${dayRange} das ${sig}`);
  }
  return parts.join(' | ');
}

/**
 * Avalia se um grupo está dentro de sua janela programada de horário em `nowDate` (fuso `America/Sao_Paulo`).
 */
export function evaluateGroupScheduledWindow(group = {}, nowDate = new Date()) {
  const sempreDisp = group.SempreDisponivel ?? group.sempre_disponivel;
  const rawList = Array.isArray(group.ListaDisponibilidade) ? group.ListaDisponibilidade : [];

  if (sempreDisp === true) {
    return { withinSchedule: true, todayClosingTime: null, hasTodayShift: true };
  }
  if (sempreDisp === false && rawList.length === 0) {
    return { withinSchedule: false, todayClosingTime: null, hasTodayShift: false };
  }
  if (rawList.length === 0) {
    return { withinSchedule: true, todayClosingTime: null, hasTodayShift: true };
  }

  const clock = getBrazilWallClock(nowDate);
  const yesterdayIsoDay = clock.isoDay === 1 ? 7 : clock.isoDay - 1;
  const todayShifts = [];
  const yesterdaySpilloverShifts = [];

  for (const item of rawList) {
    const dayObj = item?.FkDiaSemana || item?.Dia || item?.fkDiaSemana || null;
    const dayNum = resolveGastrofoodWeekdayNumber(dayObj);

    const startStr = String(item?.Inicio || item?.inicio || '').trim().slice(0, 5);
    const endStr = String(item?.Fim || item?.fim || '').trim().slice(0, 5);
    const startMin = parseHhMmToMinutes(startStr);
    const endMin = parseHhMmToMinutes(endStr);
    if (startMin === null || endMin === null) continue;

    const isMidnightEnd = (endStr === '00:00' || endStr === '24:00' || endMin === 0) && startMin > 0;
    const isCrossMidnightSpillover = !isMidnightEnd && endMin < startMin;

    // 1. Spillover da noite anterior invadindo a madrugada de hoje (ex: 18:00–02:00 avaliado às 00:30)
    if (isCrossMidnightSpillover && (!dayNum || dayNum === yesterdayIsoDay)) {
      yesterdaySpilloverShifts.push({ startStr, endStr, startMin, endMin });
    }

    // 2. Turnos que iniciam no dia civil atual
    if (!dayNum || dayNum === clock.isoDay) {
      todayShifts.push({
        startStr,
        endStr,
        startMin,
        endMin,
        effectiveEndMin: isMidnightEnd ? 1440 : endMin,
        isCrossMidnightSpillover
      });
    }
  }

  for (const yShift of yesterdaySpilloverShifts) {
    if (clock.minutesOfDay <= yShift.endMin) {
      return {
        withinSchedule: true,
        todayClosingTime: yShift.endStr,
        hasTodayShift: true
      };
    }
  }

  for (const shift of todayShifts) {
    const inRange = shift.isCrossMidnightSpillover
      ? clock.minutesOfDay >= shift.startMin
      : clock.minutesOfDay >= shift.startMin && clock.minutesOfDay <= shift.effectiveEndMin;
    if (inRange) {
      return {
        withinSchedule: true,
        todayClosingTime: shift.endStr,
        hasTodayShift: true
      };
    }
  }

  if (todayShifts.length === 0 && yesterdaySpilloverShifts.length === 0) {
    return { withinSchedule: false, todayClosingTime: null, hasTodayShift: false };
  }

  if (todayShifts.length === 0 && yesterdaySpilloverShifts.length > 0) {
    const latestSpilloverEnd =
      yesterdaySpilloverShifts.sort((a, b) => b.endMin - a.endMin)[0]?.endStr || null;
    return {
      withinSchedule: false,
      todayClosingTime: latestSpilloverEnd,
      hasTodayShift: true
    };
  }

  const latestEnd =
    todayShifts.sort((a, b) => b.effectiveEndMin - a.effectiveEndMin)[0]?.endStr || null;
  return {
    withinSchedule: false,
    todayClosingTime: latestEnd,
    hasTodayShift: true
  };
}

/**
 * Cruza os grupos e seus turnos (`ListaDisponibilidade`) com o retorno em tempo real de
 * `ValidateGroupsByDisponibility` (`liveAvailableGroupIds`), produzindo diagnóstico completo.
 */
export function evaluateGastrofoodGroupAvailability({
  groups = [],
  liveAvailableGroupIds = null,
  nowDate = new Date()
} = {}) {
  const hasLiveSet = liveAvailableGroupIds instanceof Set && liveAvailableGroupIds.size >= 0 && liveAvailableGroupIds !== null;
  const availableNow = [];
  const unavailableNow = [];
  const byGroupId = new Map();

  for (const g of (Array.isArray(groups) ? groups : [])) {
    if (!g || !shouldKeepCatalogGroup(g)) continue;
    const rawId = cleanGastrofoodUuid(g.IdGrupo || g.id || '');
    if (!rawId) continue;
    const lowerId = rawId.toLowerCase();
    const name = String(g.Descricao || g.descricao || g.description || g.name || '').trim();
    if (!name) continue;

    const scheduleSummary = formatGroupScheduleHumanSummary(g);
    const schedEval = evaluateGroupScheduledWindow(g, nowDate);
    const liveOk = hasLiveSet ? liveAvailableGroupIds.has(lowerId) : schedEval.withinSchedule;
    const isAvailable = Boolean(liveOk && schedEval.withinSchedule);

    let reason = '';
    if (!isAvailable) {
      if (!schedEval.hasTodayShift) {
        reason = `Categoria indisponível hoje (${scheduleSummary}).`;
      } else if (!schedEval.withinSchedule && schedEval.todayClosingTime) {
        reason = `Horário desta categoria encerrado às ${schedEval.todayClosingTime} (atende ${scheduleSummary}).`;
      } else if (!schedEval.withinSchedule) {
        reason = `Fora do horário de atendimento desta categoria (${scheduleSummary}).`;
      } else {
        reason = `Categoria temporariamente pausada na cozinha no GastroFood neste momento (horário habitual: ${scheduleSummary}).`;
      }
    }

    const entry = {
      id: rawId,
      lowerId,
      name,
      availableNow: isAvailable,
      withinSchedule: schedEval.withinSchedule,
      todayClosingTime: schedEval.todayClosingTime,
      scheduleSummary,
      reason
    };

    byGroupId.set(lowerId, entry);
    if (isAvailable) availableNow.push(entry);
    else unavailableNow.push(entry);
  }

  return {
    availableNow,
    unavailableNow,
    byGroupId
  };
}

/**
 * Monta o bloco de prompt multi-tenant injetado na IA Luna sempre que houver categorias no GastroFood.
 */
export function buildGastrofoodCategorySchedulePromptSection(evaluation = null) {
  if (!evaluation || (!evaluation.availableNow?.length && !evaluation.unavailableNow?.length)) {
    return '';
  }

  const lines = [
    `\n### DISPONIBILIDADE E HORÁRIOS POR CATEGORIA NO GASTROFOOD (TEMPO REAL) ###`
  ];

  if (evaluation.availableNow.length > 0) {
    const openSummary = evaluation.availableNow
      .map((g) => g.scheduleSummary && g.scheduleSummary !== 'Durante todo o horário da loja'
        ? `${g.name} (${g.scheduleSummary})`
        : g.name)
      .join(', ');
    lines.push(`- ✅ Categorias DISPONÍVEIS AGORA para pedido: ${openSummary}.`);
  }

  if (evaluation.unavailableNow.length > 0) {
    lines.push(
      `- ⛔ Categorias ENCERRADAS OU PAUSADAS NESTE MOMENTO (BLOQUEADAS NO GASTROFOOD — NÃO OFEREÇA NEM MONTE PEDIDO):`
    );
    for (const u of evaluation.unavailableNow) {
      lines.push(`  • "${u.name}": ${u.reason}`);
    }
    const openNames = evaluation.availableNow.map((g) => g.name).join(', ');
    lines.push(
      `- 🚨 REGRA DE OURO DE ATENDIMENTO POR TURNO: Se o cliente perguntar por itens de uma categoria encerrada/pausada acima, ` +
      `avise IMEDIATAMENTE já na primeira resposta que o horário dessa categoria específica já encerrou (ou está pausada na cozinha hoje), ` +
      `informe o horário habitual dela e ofereça proativamente as opções das categorias que ESTÃO DISPONÍVEIS AGORA` +
      `${openNames ? ` (${openNames})` : ''}! JAMAIS monte resumo de pedido com itens de categoria encerrada/pausada.`
    );
  }

  return lines.join('\n') + '\n';
}

/**
 * Consulta no GastroFood XData os turnos de todas as categorias (`BnGrupo` + `ListaDisponibilidade/FkDiaSemana`)
 * e cruza com `ValidateGroupsByDisponibility` ao vivo, com cache multi-tenant inteligente.
 */
export async function fetchTenantGastrofoodGroupAvailability({
  storeId = '',
  companySettings = {},
  token = '',
  nowDate = new Date(),
  forceRefresh = false,
  fetchImpl = fetch
} = {}) {
  const cleanStoreId = cleanGastrofoodUuid(storeId || companySettings?.gfood_store_id || '');
  if (!cleanStoreId) return null;

  const effectiveToken =
    token ||
    companySettings?.cardapio_json_token ||
    companySettings?.pedido_json_token ||
    DEFAULT_GASTROFOOD_TOKEN;

  const headers = {
    Authorization: buildAuthHeader(effectiveToken),
    Accept: 'application/json',
    'Content-Type': 'application/json'
  };

  const nuvemBaseUrl = resolveGastrofoodNuvemBaseUrl(companySettings);
  const cacheScopeKey = `${nuvemBaseUrl}::${cleanStoreId}`;
  const nowMs = Date.now();
  let groups = null;
  const cachedMeta = groupScheduleMetaCache.get(cacheScopeKey);
  if (!forceRefresh && cachedMeta && (nowMs - cachedMeta.fetchedAt) < GROUP_META_TTL_MS) {
    groups = cachedMeta.groups;
  } else {
    try {
      const filterExpr = `FkUsuario eq ${cleanStoreId} and TipoGrupo eq 1 and Status eq 1`;
      const url =
        `${nuvemBaseUrl}/BnGrupo?$filter=${encodeURIComponent(filterExpr)}` +
        `&$expand=${encodeURIComponent('ListaDisponibilidade/FkDiaSemana')}`;
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: { Authorization: headers.Authorization, Accept: 'application/json' },
        signal: AbortSignal.timeout(7000)
      });
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json?.value)) {
          groups = json.value;
          groupScheduleMetaCache.set(cacheScopeKey, { groups, fetchedAt: nowMs });
        }
      }
    } catch (err) {
      console.warn('[GastrofoodGroupSchedule] Aviso ao consultar BnGrupo ListaDisponibilidade:', err?.message || err);
      if (cachedMeta?.groups) groups = cachedMeta.groups;
    }
  }

  if (!Array.isArray(groups) || groups.length === 0) {
    return null;
  }

  const activeGroups = groups.filter(shouldKeepCatalogGroup);
  const groupPayloads = activeGroups
    .map(g => cleanGastrofoodUuid(g.IdGrupo || g.id || ''))
    .filter(Boolean)
    .map(id => `{${id}}`);

  let liveAvailableSet = null;
  const cachedLive = liveGroupAvailabilityCache.get(cacheScopeKey);
  if (!forceRefresh && cachedLive && (nowMs - cachedLive.fetchedAt) < LIVE_AVAILABILITY_TTL_MS) {
    liveAvailableSet = cachedLive.availableSet;
  } else if (groupPayloads.length > 0) {
    try {
      const liveRes = await fetchImpl(`${nuvemBaseUrl}/PedidoCardapioService/ValidateGroupsByDisponibility`, {
        method: 'POST',
        headers,
        body: JSON.stringify(groupPayloads),
        signal: AbortSignal.timeout(6000)
      });
      if (liveRes.ok) {
        const liveJson = await liveRes.json();
        const rawIds = Array.isArray(liveJson?.value) ? liveJson.value : (Array.isArray(liveJson) ? liveJson : []);
        liveAvailableSet = new Set(
          rawIds.map(id => String(id || '').replace(/[{}]/g, '').trim().toLowerCase()).filter(Boolean)
        );
        liveGroupAvailabilityCache.set(cacheScopeKey, { availableSet: liveAvailableSet, fetchedAt: nowMs });
      }
    } catch (err) {
      console.warn('[GastrofoodGroupSchedule] Aviso ao consultar ValidateGroupsByDisponibility:', err?.message || err);
      if (cachedLive?.availableSet) liveAvailableSet = cachedLive.availableSet;
    }
  }

  return evaluateGastrofoodGroupAvailability({
    groups: activeGroups,
    liveAvailableGroupIds: liveAvailableSet,
    nowDate
  });
}
