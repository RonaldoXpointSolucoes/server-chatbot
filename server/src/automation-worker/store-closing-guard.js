/**
 * Proteção Multi-Tenant de Pré-Fechamento de Cozinha/Turno (Camada 1 Prompt + Camada 2 Last-Call Nudge)
 * (`store-closing-guard.js`)
 *
 * Responsabilidades:
 * 1. `resolveTenantShiftClosingStatus`:
 *    - Exclui tenants B2B 24/7 (`domainCaps?.is24x7SelfServiceAi && companySettings?.closing_soon_alert_enabled !== true`)
 *      e lojas já fechadas (`gastrofoodLiveStoreStatus?.open === false`).
 *    - Consulta e cacheia por 10 min (non-throwing) os turnos reais em `America/Sao_Paulo`:
 *      • Primário (lojas GastroFood com `gfood_store_id`):
 *        `GET ${origin}/v6/usuario_2.0/BnuHorarioAtendimento?$filter=FkUsuario eq <storeId>&$expand=FkDiaAtendimento`
 *      • Fallback 1: `companySettings.horarios_estrutura` (`aberto === true`, `periodos: [{ inicio, fim }]`)
 *      • Fallback 2: `companySettings.openTime` / `companySettings.closeTime`
 *    - Suporta múltiplos turnos no mesmo dia (`nextShiftTodayStartHHMM`, ex: Churras Juarez almoço + jantar),
 *      fechamento à meia-noite (`fim: "00:00"` -> `1440 min`, ex: Osivaldo Lanches Sáb `18:00–00:00`) e
 *      turnos que viram a madrugada (`18:00–02:00`, avaliando hoje e o spillover de ontem).
 * 2. Camada 1 (`buildClosingSoonPromptDirective`):
 *    - Injetada em `storeStatusText` para TODOS os robôs (`Luna Recepção`, `Luna Menu`, `Luna Pedido`, `Unified`)
 *      quando `isClosingSoon === true` (`<= 30 min`) e o cliente ainda não fez pedido no turno atual.
 * 3. Camada 2 (`ClosingSoonNudgeManager`):
 *    - Monitor orientado a eventos (sem polling amplo de banco) com sweep a cada 45s (suspenso automaticamente
 *      em `IS_LOCAL_DEV === 'true'` ou `DISABLE_AUTO_START_SESSIONS === 'true'`).
 *    - Aplica rigorosamente os 8 Portões de Segurança antes de enviar 1 único lembrete gentil de última chamada
 *      quando restam `7..11 min` para encerrar a cozinha e há `>= 4 min` de silêncio.
 */

import {
    cleanGastrofoodUuid,
    normalizeGastrofoodPhone,
    checkGastrofoodStoreOpen,
    hasRecentSubmittedOrInFlightGastrofoodOrder,
    parseGastrofoodBrtDateMs
} from './gastrofood-order-firewall.js';
import { resolveBotDomainCapabilities } from './domain-capabilities.js';
import { extractSameDayOrdersFromMessages } from './same-day-order-context.js';
import { evaluateAiPeriodNotice } from './ai-period-notice.js';

const DEFAULT_GASTROFOOD_TOKEN =
    'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpYXQiOjE1OTgyNzA4NTksImV4cCI6MTg5MzQxMzI1OX0.mhHkRKeJgvfHmKDe4cZFKLAJKUBVplIlB5GJVBMkjQw';
const DEFAULT_GASTROFOOD_ORIGIN = 'https://service.xpointsolucoes.com.br:8443';
const SAO_PAULO_TZ = 'America/Sao_Paulo';

export const SCHEDULE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 min
export const CANDIDATE_REGISTRATION_WINDOW_MINUTES = 45;
export const LAST_CALL_MIN_REMAINING_MINUTES = 7;
export const LAST_CALL_MAX_REMAINING_MINUTES = 11;
export const LAST_CALL_MIN_SILENCE_MS = 4 * 60 * 1000; // 4 min
export const LAST_CALL_MAX_CLIENT_IDLE_MS = 35 * 60 * 1000; // 35 min
export const NUDGE_SWEEP_INTERVAL_MS = 45 * 1000; // 45s

const xdataStoreShiftsCache = new Map(); // storeId -> { fetchedAt, shiftsByIsoDay, totalShifts }

function buildAuthHeader(token) {
    const t = String(token || DEFAULT_GASTROFOOD_TOKEN).trim();
    return t.toLowerCase().startsWith('bearer ') ? t : `Bearer ${t}`;
}

export function parseHHMMToMinutes(rawHHMM = '') {
    const m = String(rawHHMM || '').trim().match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 24 || min < 0 || min > 59) {
        return null;
    }
    if (h === 24 && min > 0) return null;
    return h * 60 + min;
}

function normalizeHHMMString(rawHHMM = '') {
    const m = String(rawHHMM || '').trim().match(/^(\d{1,2}):(\d{2})/);
    if (!m) return '';
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 24 || min < 0 || min > 59) {
        return '';
    }
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function getSaoPauloWallClock(nowInput = new Date()) {
    const d = nowInput instanceof Date ? nowInput : new Date(nowInput);
    const safeDate = Number.isNaN(d.getTime()) ? new Date() : d;

    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: SAO_PAULO_TZ,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    }).formatToParts(safeDate);

    const map = {};
    for (const p of parts) map[p.type] = p.value;

    const wdMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
    const isoWeekday = wdMap[map.weekday] || 1;
    const yesterdayIsoWeekday = isoWeekday === 1 ? 7 : isoWeekday - 1;
    const hour = Number(map.hour === '24' ? 0 : (map.hour || 0));
    const minute = Number(map.minute || 0);
    const second = Number(map.second || 0);
    const dateKey = `${map.year}-${map.month}-${map.day}`;

    // Próximo dia civil em America/Sao_Paulo (usado para chave determinística de turno que cruza 00:00 -> 02:00)
    const nextDayDate = new Date(`${dateKey}T12:00:00-03:00`);
    nextDayDate.setUTCDate(nextDayDate.getUTCDate() + 1);
    const tomorrowDateKey = new Intl.DateTimeFormat('en-CA', {
        timeZone: SAO_PAULO_TZ,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(nextDayDate);

    return {
        epochMs: safeDate.getTime(),
        isoWeekday,
        yesterdayIsoWeekday,
        minutesOfDay: hour * 60 + minute,
        hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
        isoLocalNoTz: `${dateKey}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`,
        dateKey,
        tomorrowDateKey
    };
}

export function formatSaoPauloLocalIso(epochMs) {
    return getSaoPauloWallClock(new Date(epochMs)).isoLocalNoTz;
}

function mapPtBrDayNameToIsoWeekday(rawDay = '') {
    const norm = String(rawDay || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
    if (!norm || norm.includes('feriado')) return null;
    if (norm.startsWith('seg')) return 1;
    if (norm.startsWith('ter')) return 2;
    if (norm.startsWith('qua')) return 3;
    if (norm.startsWith('qui')) return 4;
    if (norm.startsWith('sex')) return 5;
    if (norm.startsWith('sab')) return 6;
    if (norm.startsWith('dom')) return 7;
    return null;
}

function deriveGastrofoodOrigin(companySettings = {}) {
    const candidates = [
        companySettings?.horario_json_url,
        companySettings?.cardapio_json_url,
        companySettings?.pedido_json_url,
        companySettings?.cliente_json_url
    ].filter(Boolean);

    for (const raw of candidates) {
        try {
            const parsed = new URL(String(raw));
            if (parsed.origin && parsed.origin !== 'null') {
                return parsed.origin;
            }
        } catch {}
    }
    return DEFAULT_GASTROFOOD_ORIGIN;
}

function createEmptyWeekMap() {
    const map = new Map();
    for (let d = 1; d <= 7; d++) map.set(d, []);
    return map;
}

function addShiftToDayMap(weekMap, isoDay, rawStart, rawEnd) {
    if (!Number.isInteger(isoDay) || isoDay < 1 || isoDay > 7) return false;
    const startHHMM = normalizeHHMMString(rawStart);
    const endHHMM = normalizeHHMMString(rawEnd);
    const startMin = parseHHMMToMinutes(startHHMM);
    const rawEndMin = parseHHMMToMinutes(endHHMM);
    if (!startHHMM || !endHHMM || startMin === null || rawEndMin === null) return false;
    if (startMin === rawEndMin && startMin === 0 && endHHMM === '00:00') return false;

    const list = weekMap.get(isoDay) || [];
    if (!list.some((s) => s.startHHMM === startHHMM && s.endHHMM === endHHMM)) {
        list.push({
            startHHMM,
            endHHMM,
            startMin,
            rawEndMin
        });
        list.sort((a, b) => a.startMin - b.startMin);
        weekMap.set(isoDay, list);
    }
    return true;
}

async function fetchGastrofoodStoreShiftsCached({
    storeId,
    companySettings = {},
    token = '',
    cacheTtlMs = SCHEDULE_CACHE_TTL_MS,
    forceRefresh = false,
    fetchImpl = fetch
} = {}) {
    const cleanStoreId = cleanGastrofoodUuid(storeId || companySettings?.gfood_store_id);
    if (!cleanStoreId) return null;

    if (!forceRefresh && cacheTtlMs > 0) {
        const cached = xdataStoreShiftsCache.get(cleanStoreId);
        if (cached && (Date.now() - cached.fetchedAt) < cacheTtlMs) {
            return cached;
        }
    }

    const effectiveToken =
        token ||
        companySettings?.horario_json_token ||
        companySettings?.cardapio_json_token ||
        companySettings?.pedido_json_token ||
        DEFAULT_GASTROFOOD_TOKEN;

    const origin = deriveGastrofoodOrigin(companySettings);
    const url =
        `${origin}/v6/usuario_2.0/BnuHorarioAtendimento` +
        `?$filter=${encodeURIComponent(`FkUsuario eq ${cleanStoreId}`)}` +
        `&$expand=FkDiaAtendimento`;

    try {
        const res = await fetchImpl(url, {
            method: 'GET',
            headers: {
                Authorization: buildAuthHeader(effectiveToken),
                Accept: 'application/json'
            },
            signal: AbortSignal.timeout(6500)
        });

        if (!res || !res.ok) {
            return xdataStoreShiftsCache.get(cleanStoreId) || null;
        }

        const json = await res.json().catch(() => null);
        const rows = Array.isArray(json?.value)
            ? json.value
            : (Array.isArray(json) ? json : []);

        const shiftsByIsoDay = createEmptyWeekMap();
        let totalShifts = 0;

        for (const row of rows) {
            if (!row || typeof row !== 'object') continue;
            if (row.Ativo === false || row.ativo === false) continue;

            const fkDia = (row.FkDiaAtendimento && typeof row.FkDiaAtendimento === 'object')
                ? row.FkDiaAtendimento
                : null;
            const rawIdDia = Number(fkDia?.IdDiaAtendimento ?? row.IdDiaAtendimento ?? 0);

            // Ignora IdDiaAtendimento === 8 (FERIADO) em dias regulares; mapeia 1..7 = Seg..Dom
            if (rawIdDia === 8) continue;

            let isoDay = (Number.isInteger(rawIdDia) && rawIdDia >= 1 && rawIdDia <= 7)
                ? rawIdDia
                : null;
            if (!isoDay && fkDia) {
                isoDay = mapPtBrDayNameToIsoWeekday(fkDia.DescricaoDia || fkDia.Dia || '');
            }
            if (!isoDay) continue;

            const inicio = row.Inicio ?? row.HoraInicio ?? row.inicio ?? '';
            const fim = row.Fim ?? row.HoraFim ?? row.fim ?? '';
            if (addShiftToDayMap(shiftsByIsoDay, isoDay, inicio, fim)) {
                totalShifts += 1;
            }
        }

        const entry = {
            fetchedAt: Date.now(),
            shiftsByIsoDay,
            totalShifts
        };
        xdataStoreShiftsCache.set(cleanStoreId, entry);
        return entry;
    } catch {
        return xdataStoreShiftsCache.get(cleanStoreId) || null;
    }
}

function parseHorariosEstruturaWeekMap(horariosEstrutura) {
    if (!Array.isArray(horariosEstrutura) || horariosEstrutura.length === 0) {
        return null;
    }
    const shiftsByIsoDay = createEmptyWeekMap();
    let recognizedDays = 0;
    let totalShifts = 0;

    for (const dayEntry of horariosEstrutura) {
        if (!dayEntry || typeof dayEntry !== 'object') continue;
        const isoDay = mapPtBrDayNameToIsoWeekday(dayEntry.dia || dayEntry.day || '');
        if (!isoDay) continue;
        recognizedDays += 1;
        if (dayEntry.aberto !== true) continue;

        const periodos = Array.isArray(dayEntry.periodos) ? dayEntry.periodos : [];
        for (const p of periodos) {
            if (!p || typeof p !== 'object') continue;
            if (addShiftToDayMap(shiftsByIsoDay, isoDay, p.inicio, p.fim)) {
                totalShifts += 1;
            }
        }
    }

    if (recognizedDays === 0) return null;
    return { shiftsByIsoDay, totalShifts };
}

function parseOpenCloseTimeWeekMap(companySettings = {}) {
    const openStr = companySettings?.openTime || companySettings?.horario_abertura || '';
    const closeStr = companySettings?.closeTime || companySettings?.horario_fechamento || '';
    if (!openStr || !closeStr) return null;

    const shiftsByIsoDay = createEmptyWeekMap();
    let totalShifts = 0;
    for (let d = 1; d <= 7; d++) {
        if (addShiftToDayMap(shiftsByIsoDay, d, openStr, closeStr)) {
            totalShifts += 1;
        }
    }
    return totalShifts > 0 ? { shiftsByIsoDay, totalShifts } : null;
}

/**
 * Resolve o turno atual e a proximidade de fechamento (`America/Sao_Paulo`) de forma 100% multi-tenant.
 */
export async function resolveTenantShiftClosingStatus({
    tenantId = '',
    storeId = '',
    companySettings = {},
    domainCaps = null,
    gastrofoodLiveStoreStatus = null,
    now = new Date(),
    token = '',
    cacheTtlMs = SCHEDULE_CACHE_TTL_MS,
    forceRefresh = false,
    fetchImpl = fetch
} = {}) {
    const cs = (companySettings && typeof companySettings === 'object') ? companySettings : {};
    const warningThresholdMinutes = Math.max(1, Number(cs.closing_soon_warning_minutes) || 30);
    const clock = getSaoPauloWallClock(now);

    const buildExcluded = (source) => ({
        applicable: false,
        inActiveShift: false,
        shiftStartHHMM: null,
        shiftEndHHMM: null,
        minutesRemaining: null,
        isClosingSoon: false,
        warningThresholdMinutes,
        nextShiftTodayStartHHMM: null,
        dateKey: clock.dateKey,
        currentTimeHHMM: clock.hhmm,
        source
    });

    if (evaluateAiPeriodNotice(cs?.ai_period_notice, now).isActive) {
        return buildExcluded('period_notice_active');
    }

    if (cs.closing_soon_alert_enabled === false) {
        return buildExcluded('disabled_by_tenant');
    }

    const effectiveDomainCaps = domainCaps || resolveBotDomainCapabilities({ companySettings: cs });
    if (effectiveDomainCaps?.is24x7SelfServiceAi && cs.closing_soon_alert_enabled !== true) {
        return buildExcluded('excluded_24x7_b2b');
    }

    if (gastrofoodLiveStoreStatus?.open === false) {
        return buildExcluded('store_closed');
    }

    const cleanStoreId = cleanGastrofoodUuid(storeId || cs.gfood_store_id || '');
    let shiftsByIsoDay = null;
    let source = 'none';

    // 1. Primário: GastroFood XData BnuHorarioAtendimento
    if (cleanStoreId) {
        const xdataSchedule = await fetchGastrofoodStoreShiftsCached({
            storeId: cleanStoreId,
            companySettings: cs,
            token,
            cacheTtlMs,
            forceRefresh,
            fetchImpl
        });
        if (xdataSchedule && xdataSchedule.totalShifts > 0) {
            shiftsByIsoDay = xdataSchedule.shiftsByIsoDay;
            source = 'gastrofood_xdata';
        }
    }

    // 2. Fallback 1: companySettings.horarios_estrutura
    if (!shiftsByIsoDay) {
        const estrutura = parseHorariosEstruturaWeekMap(cs.horarios_estrutura);
        if (estrutura) {
            shiftsByIsoDay = estrutura.shiftsByIsoDay;
            source = 'horarios_estrutura';
        }
    }

    // 3. Fallback 2: companySettings.openTime / closeTime
    if (!shiftsByIsoDay) {
        const openClose = parseOpenCloseTimeWeekMap(cs);
        if (openClose) {
            shiftsByIsoDay = openClose.shiftsByIsoDay;
            source = 'open_close_time';
        }
    }

    if (!shiftsByIsoDay) {
        return buildExcluded('no_schedule_configured');
    }

    const nowMin = clock.minutesOfDay;
    const todayShifts = shiftsByIsoDay.get(clock.isoWeekday) || [];
    const yesterdayShifts = shiftsByIsoDay.get(clock.yesterdayIsoWeekday) || [];

    let activeMatch = null;

    // A. Verifica spillover de turno que iniciou ontem e vira a madrugada para hoje (ex: 18:00–02:00 às 01:45)
    for (const yShift of yesterdayShifts) {
        const isMidnightEnd = (yShift.endHHMM === '00:00' || yShift.endHHMM === '24:00' || yShift.rawEndMin === 0) && yShift.startMin > 0;
        if (!isMidnightEnd && yShift.rawEndMin < yShift.startMin) {
            if (nowMin < yShift.rawEndMin) {
                activeMatch = {
                    shiftStartHHMM: yShift.startHHMM,
                    shiftEndHHMM: yShift.endHHMM,
                    minutesRemaining: yShift.rawEndMin - nowMin,
                    effectiveEndMinToday: yShift.rawEndMin,
                    closingDateKey: clock.dateKey
                };
                break;
            }
        }
    }

    // B. Verifica turnos de hoje (incluindo fim "00:00" -> 1440 min e turnos que viram para amanhã)
    if (!activeMatch) {
        for (const tShift of todayShifts) {
            const isMidnightEnd = (tShift.endHHMM === '00:00' || tShift.endHHMM === '24:00' || tShift.rawEndMin === 0) && tShift.startMin > 0;
            const effectiveEndMin = isMidnightEnd ? 1440 : tShift.rawEndMin;

            if (effectiveEndMin > tShift.startMin) {
                if (nowMin >= tShift.startMin && nowMin < effectiveEndMin) {
                    activeMatch = {
                        shiftStartHHMM: tShift.startHHMM,
                        shiftEndHHMM: tShift.endHHMM === '24:00' ? '00:00' : tShift.endHHMM,
                        minutesRemaining: effectiveEndMin - nowMin,
                        effectiveEndMinToday: effectiveEndMin,
                        closingDateKey: clock.dateKey
                    };
                    break;
                }
            } else if (effectiveEndMin < tShift.startMin) {
                // Turno inicia hoje à noite e encerra na madrugada de amanhã (ex: 18:00–02:00 às 23:50)
                if (nowMin >= tShift.startMin) {
                    activeMatch = {
                        shiftStartHHMM: tShift.startHHMM,
                        shiftEndHHMM: tShift.endHHMM,
                        minutesRemaining: (1440 - nowMin) + effectiveEndMin,
                        effectiveEndMinToday: 1440,
                        closingDateKey: clock.tomorrowDateKey
                    };
                    break;
                }
            }
        }
    }

    let nextShiftTodayStartHHMM = null;
    if (activeMatch) {
        const nextToday = todayShifts.find((s) => s.startMin >= activeMatch.effectiveEndMinToday && s.startMin > nowMin);
        if (nextToday) {
            nextShiftTodayStartHHMM = nextToday.startHHMM;
        }

        const isClosingSoon = activeMatch.minutesRemaining > 0 && activeMatch.minutesRemaining <= warningThresholdMinutes;

        return {
            applicable: true,
            inActiveShift: true,
            shiftStartHHMM: activeMatch.shiftStartHHMM,
            shiftEndHHMM: activeMatch.shiftEndHHMM,
            minutesRemaining: activeMatch.minutesRemaining,
            isClosingSoon,
            warningThresholdMinutes,
            nextShiftTodayStartHHMM,
            dateKey: activeMatch.closingDateKey,
            currentTimeHHMM: clock.hhmm,
            source
        };
    }

    const upcomingToday = todayShifts.find((s) => s.startMin > nowMin);
    if (upcomingToday) {
        nextShiftTodayStartHHMM = upcomingToday.startHHMM;
    }

    return {
        applicable: true,
        inActiveShift: false,
        shiftStartHHMM: null,
        shiftEndHHMM: null,
        minutesRemaining: null,
        isClosingSoon: false,
        warningThresholdMinutes,
        nextShiftTodayStartHHMM,
        dateKey: clock.dateKey,
        currentTimeHHMM: clock.hhmm,
        source
    };
}

export function hasOrderInCurrentShift(sameDayOrders = [], closingStatus = null) {
    if (!Array.isArray(sameDayOrders) || sameDayOrders.length === 0) return false;
    const shiftStartMin = parseHHMMToMinutes(closingStatus?.shiftStartHHMM || '');
    const shiftEndMin = parseHHMMToMinutes(closingStatus?.shiftEndHHMM || '');
    const isCrossMidnight = shiftStartMin !== null && shiftEndMin !== null && shiftEndMin < shiftStartMin && closingStatus?.shiftEndHHMM !== '00:00';

    for (const ord of sameDayOrders) {
        if (!ord || String(ord.statusLabel || '').toUpperCase() === 'CANCELADO') continue;
        const ordMin = parseHHMMToMinutes(ord.timeHHMM || '');
        if (ordMin === null || shiftStartMin === null) {
            return true;
        }
        // Margem de 30 min antes do início do turno atual para pedidos antecipados do turno
        if (isCrossMidnight) {
            if (ordMin >= Math.max(0, shiftStartMin - 30) || ordMin <= shiftEndMin) {
                return true;
            }
        } else if (ordMin >= Math.max(0, shiftStartMin - 30)) {
            return true;
        }
    }
    return false;
}

export function hasCustomerWarnedAboutClosingRecently(
    activeSessionMsgs = [],
    closingStatus = null,
    { nowMs = Date.now(), windowMinutes = 25 } = {}
) {
    if (!Array.isArray(activeSessionMsgs) || activeSessionMsgs.length === 0) return false;
    const cutoffMs = nowMs - windowMinutes * 60 * 1000;
    const shiftEnd = String(closingStatus?.shiftEndHHMM || '').trim();
    const shiftEndAlt = shiftEnd ? shiftEnd.replace(':', 'h') : '';
    const escapedEnd = shiftEnd ? shiftEnd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
    const escapedEndAlt = shiftEndAlt ? shiftEndAlt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';

    const dynamicTimeParts = [escapedEnd, escapedEndAlt].filter(Boolean);
    const closingRegex = new RegExp(
        `(?:\\b(?:encerra\\w*|fecha\\w*|[uú]ltimos?\\s+minutos?|perto\\s+de\\s+fechar|prestes\\s+a\\s+fechar)\\b` +
        `${dynamicTimeParts.length > 0 ? `|${dynamicTimeParts.join('|')}` : ''})`,
        'i'
    );

    for (const m of activeSessionMsgs) {
        if (!m) continue;
        const sender = String(m.sender_type || '').toLowerCase();
        const isStore =
            sender === 'bot' ||
            sender === 'human' ||
            sender === 'agent' ||
            sender === 'automation' ||
            m.direction === 'outbound' ||
            m.direction === 'outgoing';
        if (!isStore) continue;

        if (m.timestamp) {
            const tsMs = new Date(m.timestamp).getTime();
            if (Number.isFinite(tsMs) && tsMs < cutoffMs) continue;
        }

        if (m.raw_payload?.closing_soon_nudge_key) return true;

        const text = String(m.text_content || m.transcription || '').trim();
        if (text && closingRegex.test(text)) {
            return true;
        }
    }

    return false;
}

/**
 * Camada 1 — Diretriz injetada em `storeStatusText` (afeta `Luna Recepção`, `Luna Menu`, `Luna Pedido` e `Unified`)
 * quando faltam `<= 30 min` para o encerramento do turno atual e o cliente ainda não concluiu pedido.
 */
export function buildClosingSoonPromptDirective({
    closingStatus,
    activeSessionMsgs = [],
    sameDayOrders = [],
    sessionOrderContext = null,
    pendingPixOrder = null,
    hasInMemoryOrder = false,
    nowMs = Date.now()
} = {}) {
    if (!closingStatus?.applicable || !closingStatus?.inActiveShift || !closingStatus?.isClosingSoon) {
        return { injected: false, mode: 'none', reason: 'not_closing_soon', promptText: '' };
    }

    if (sessionOrderContext?.lastCreatedOrderId || sessionOrderContext?.lastCreatedOrderNumber) {
        return { injected: false, mode: 'none', reason: 'order_already_created_in_session', promptText: '' };
    }

    if (pendingPixOrder || hasInMemoryOrder) {
        return { injected: false, mode: 'none', reason: 'pending_or_recent_order_in_memory', promptText: '' };
    }

    if (hasOrderInCurrentShift(sameDayOrders, closingStatus)) {
        return { injected: false, mode: 'none', reason: 'same_day_order_in_current_shift', promptText: '' };
    }

    const { shiftEndHHMM, minutesRemaining, nextShiftTodayStartHHMM } = closingStatus;
    const alreadyWarned = hasCustomerWarnedAboutClosingRecently(activeSessionMsgs, closingStatus, {
        nowMs,
        windowMinutes: 25
    });

    if (alreadyWarned) {
        const agilityPrompt =
            `\n### [MODO AGILIDADE PRÉ-FECHAMENTO: faltam ${minutesRemaining} min até ${shiftEndHHMM} — conduza o fechamento com agilidade sem repetir o aviso completo] ###\n` +
            `- O cliente JÁ FOI AVISADO recentemente que os pedidos deste turno encerram às ${shiftEndHHMM} (faltam ${minutesRemaining} min).\n` +
            `- Conduza a escolha dos itens, endereço/retirada e pagamento de forma objetiva, calorosa e ágil para concluir antes das ${shiftEndHHMM}, SEM repetir novamente o discurso completo de aviso de fechamento.\n`;

        return {
            injected: true,
            mode: 'agility_mode',
            reason: 'already_warned_recently',
            promptText: agilityPrompt
        };
    }

    const reopenClause = nextShiftTodayStartHHMM
        ? ` (após esse horário, nossa cozinha reabre hoje às ${nextShiftTodayStartHHMM})`
        : '';

    const firstWarningPrompt =
        `\n### [🚨 ALERTA DE FECHAMENTO PRÓXIMO DA COZINHA/LOJA — AVISO OBRIGATÓRIO NESTA RESPOSTA] ###\n` +
        `- ATENÇÃO MÁXIMA: Os pedidos deste turno da cozinha encerram hoje às **${shiftEndHHMM}** — faltam apenas **${minutesRemaining} min**${reopenClause}!\n` +
        `- **PRECEDÊNCIA SOBERANA (INCLUSIVE PARA LUNA RECEPÇÃO / SAUDAÇÃO INICIAL "OLÁ")**:\n` +
        `  1. Mesmo que esta seja a primeira mensagem ("Olá", "Boa noite", pedido de cardápio ou dúvida rápida) e mesmo que seu papel seja Recepção/Acolhimento, você **DEVE OBRIGATORIAMENTE avisar o cliente JÁ NESTA RESPOSTA**, de forma muito simpática, acolhedora e natural, que nossa cozinha encerra os pedidos às **${shiftEndHHMM}** (faltam cerca de ${minutesRemaining} minutinhos)${reopenClause}.\n` +
        `  2. Tranquilize o cliente imediatamente dizendo que **ainda dá tempo de fazer o pedido agora** (tanto pelo cardápio digital [LINK_CARDAPIO] quanto diretamente por aqui no WhatsApp com você) e coloque-se à disposição para agilizar!\n` +
        `  3. Continue proibida de pedir CEP, endereço ou CPF precocemente na recepção — apenas cumprimente com simpatia, envie [LINK_CARDAPIO] quando aplicável e inclua o aviso gentil do horário de encerramento às ${shiftEndHHMM}.\n`;

    return {
        injected: true,
        mode: 'first_warning',
        reason: 'closing_soon_unwarned',
        promptText: firstWarningPrompt
    };
}

export function buildClosingSoonNudgeKey({ tenantId, conversationId, dateKey, shiftEndHHMM }) {
    return `last_call:${String(tenantId || '').trim()}:${String(conversationId || '').trim()}:${String(dateKey || '').trim()}:${String(shiftEndHHMM || '').trim()}`;
}

export function isCustomerDeclineOrFarewellMessage(rawText = '') {
    const text = String(rawText || '').trim();
    if (!text) return false;
    const norm = text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();

    const explicitDeclineRegex =
        /\b(deixa\s+pra|fica\s+pra|outro\s+dia|amanha\s+eu\s+peco|nao\s+quero|nao\s+vou\s+querer|desisti|so\s+queria\s+saber|so\s+estava\s+olhando|encerrar|pode\s+encerrar|tchau|ate\s+mais|ate\s+logo)\b/i;
    if (explicitDeclineRegex.test(norm)) return true;

    const thanksOrByeRegex = /\b(obrigad[oa]|agradeco|valeu)\b/i;
    if (thanksOrByeRegex.test(norm) && !norm.includes('?')) {
        return true;
    }

    return false;
}

export function buildClosingSoonLastCallMessage({
    contactName = '',
    minutesRemaining = 10,
    shiftEndHHMM = '22:45',
    nextShiftTodayStartHHMM = null
} = {}) {
    const rawName = String(contactName || '').trim();
    const isGeneric =
        !rawName ||
        /^(cliente|cliente\s+simulador|visitante|usuario|usuário|\d+)$/i.test(rawName);
    const firstName = !isGeneric ? rawName.split(/\s+/)[0] : '';
    const greeting = firstName ? `Oi, ${firstName}!` : 'Oi!';
    const mins = Math.max(1, Math.round(Number(minutesRemaining) || 10));
    const reopenNote = nextShiftTodayStartHHMM
        ? ` — depois reabrimos às ${nextShiftTodayStartHHMM}`
        : '';

    return (
        `${greeting} Passando rapidinho só para te avisar que nossa cozinha encerra os pedidos às *${shiftEndHHMM}* ` +
        `(faltam *${mins} minutinhos*${reopenNote}). Se quiser pedir agora, ainda dá tempo de anotar seu pedido por aqui! 😊`
    );
}

/**
 * Camada 2 — Gerenciador One-Shot de Última Chamada Pré-Fechamento (`ClosingSoonNudgeManager`)
 */
export class ClosingSoonNudgeManager {
    constructor(deps = {}) {
        this.candidates = new Map(); // `${tenantId}:${conversationId}` -> candidate
        this.sentNudgeKeys = new Set(); // `last_call:${tenantId}:${conversationId}:${dateKey}:${shiftEndHHMM}`
        this.intervalId = null;
        this.sweepInFlight = false;
        this.configure(deps);
    }

    configure(deps = {}) {
        if (deps.supabase !== undefined) this.supabase = deps.supabase;
        if (deps.nodeId !== undefined) this.nodeId = deps.nodeId;
        if (deps.env !== undefined) this.env = deps.env;
        if (deps.fetchImpl !== undefined) this.fetchImpl = deps.fetchImpl;
        if (deps.isInstanceAllowedForNodeFn !== undefined) this.isInstanceAllowedForNodeFn = deps.isInstanceAllowedForNodeFn;
        if (deps.hasActiveSessionLeaseFn !== undefined) this.hasActiveSessionLeaseFn = deps.hasActiveSessionLeaseFn;
        if (deps.checkGastrofoodStoreOpenFn !== undefined) this.checkGastrofoodStoreOpenFn = deps.checkGastrofoodStoreOpenFn;
        if (deps.checkCanSendAiResponseFn !== undefined) this.checkCanSendAiResponseFn = deps.checkCanSendAiResponseFn;
        if (deps.hasInMemoryOrderFn !== undefined) this.hasInMemoryOrderFn = deps.hasInMemoryOrderFn;
        if (deps.sendNudgeFn !== undefined) this.sendNudgeFn = deps.sendNudgeFn;
        if (deps.sweepIntervalMs !== undefined) this.sweepIntervalMs = deps.sweepIntervalMs;
    }

    isSuspendedByLocalDevEnv() {
        const envObj = this.env || process.env || {};
        return (
            String(envObj.IS_LOCAL_DEV || '').toLowerCase() === 'true' ||
            String(envObj.DISABLE_AUTO_START_SESSIONS || '').toLowerCase() === 'true'
        );
    }

    start() {
        if (this.isSuspendedByLocalDevEnv()) {
            console.log('[ClosingSoonNudgeManager] Suspenso automaticamente em ambiente local (IS_LOCAL_DEV / DISABLE_AUTO_START_SESSIONS).');
            return false;
        }
        if (this.intervalId) return true;
        const intervalMs = Number(this.sweepIntervalMs) > 0 ? Number(this.sweepIntervalMs) : NUDGE_SWEEP_INTERVAL_MS;
        console.log(`[ClosingSoonNudgeManager] Inicializando monitor proativo de pré-fechamento de cozinha (sweep=${Math.round(intervalMs / 1000)}s)...`);
        this.intervalId = setInterval(() => {
            this.runSweep().catch((err) => {
                console.warn('[ClosingSoonNudgeManager] Aviso no sweep de pré-fechamento:', err?.message || err);
            });
        }, intervalMs);
        this.intervalId.unref?.();
        return true;
    }

    stop() {
        if (this.intervalId) {
            clearInterval(this.intervalId);
            this.intervalId = null;
        }
    }

    resetForTests() {
        this.stop();
        this.candidates.clear();
        this.sentNudgeKeys.clear();
        this.sweepInFlight = false;
    }

    _buildCandidateMapKey(tenantId, conversationId) {
        return `${String(tenantId || '').trim()}:${String(conversationId || '').trim()}`;
    }

    registerCandidate({
        tenantId,
        instanceId,
        conversationId,
        contactId = null,
        jid = '',
        phone = '',
        contactName = '',
        gastrofoodCustomerId = '',
        companySettings = {},
        botSettings = null,
        domainCaps = null,
        closingStatus = null,
        lastClientText = '',
        lastClientAtMs = Date.now(),
        lastStoreAtMs = 0
    } = {}) {
        if (!tenantId || !conversationId || !instanceId || !jid) {
            return { registered: false, reason: 'missing_identifiers' };
        }
        if (!closingStatus?.applicable || !closingStatus?.inActiveShift) {
            return { registered: false, reason: 'not_in_active_shift' };
        }
        const rem = Number(closingStatus.minutesRemaining);
        if (!Number.isFinite(rem) || rem <= 0 || rem > CANDIDATE_REGISTRATION_WINDOW_MINUTES) {
            return { registered: false, reason: 'outside_45m_registration_window' };
        }

        const nudgeKey = buildClosingSoonNudgeKey({
            tenantId,
            conversationId,
            dateKey: closingStatus.dateKey,
            shiftEndHHMM: closingStatus.shiftEndHHMM
        });
        if (this.sentNudgeKeys.has(nudgeKey)) {
            return { registered: false, reason: 'already_nudged_for_shift' };
        }

        if (isCustomerDeclineOrFarewellMessage(lastClientText)) {
            this.clearCandidate({ tenantId, conversationId });
            return { registered: false, reason: 'customer_declined_or_farewell' };
        }

        const mapKey = this._buildCandidateMapKey(tenantId, conversationId);
        const prev = this.candidates.get(mapKey);
        const candidate = {
            tenantId,
            instanceId,
            conversationId,
            contactId: contactId || prev?.contactId || null,
            jid,
            phone: normalizeGastrofoodPhone(phone || prev?.phone || jid),
            contactName: String(contactName || prev?.contactName || '').trim(),
            gastrofoodCustomerId: cleanGastrofoodUuid(gastrofoodCustomerId || prev?.gastrofoodCustomerId || ''),
            companySettings: companySettings || prev?.companySettings || {},
            botSettings: botSettings || prev?.botSettings || null,
            domainCaps: domainCaps || prev?.domainCaps || null,
            shiftStartHHMM: closingStatus.shiftStartHHMM,
            shiftEndHHMM: closingStatus.shiftEndHHMM,
            dateKey: closingStatus.dateKey,
            nextShiftTodayStartHHMM: closingStatus.nextShiftTodayStartHHMM || null,
            lastClientText: String(lastClientText || prev?.lastClientText || '').trim(),
            lastClientAtMs: Number(lastClientAtMs || prev?.lastClientAtMs || Date.now()),
            lastStoreAtMs: Math.max(Number(lastStoreAtMs || 0), Number(prev?.lastStoreAtMs || 0)),
            registeredAtMs: prev?.registeredAtMs || Date.now()
        };

        this.candidates.set(mapKey, candidate);
        return { registered: true, nudgeKey, candidate };
    }

    touchStoreReply({ tenantId, conversationId, atMs = Date.now() } = {}) {
        if (!tenantId || !conversationId) return;
        const entry = this.candidates.get(this._buildCandidateMapKey(tenantId, conversationId));
        if (entry) {
            entry.lastStoreAtMs = Math.max(Number(entry.lastStoreAtMs || 0), Number(atMs || Date.now()));
        }
    }

    clearCandidate({ tenantId, conversationId } = {}) {
        if (tenantId && conversationId) {
            return this.candidates.delete(this._buildCandidateMapKey(tenantId, conversationId));
        }
        if (conversationId) {
            return this.clearCandidateByConversationId(conversationId);
        }
        return false;
    }

    clearCandidateByConversationId(conversationId) {
        const target = String(conversationId || '').trim();
        if (!target) return false;
        let removed = false;
        for (const [k, v] of this.candidates.entries()) {
            if (v?.conversationId === target || k.endsWith(`:${target}`)) {
                this.candidates.delete(k);
                removed = true;
            }
        }
        return removed;
    }

    async _checkLiveGastrofoodRecentOrder(candidate, nowMs) {
        const cs = candidate.companySettings || {};
        const cleanStoreId = cleanGastrofoodUuid(cs.gfood_store_id || '');
        if (!cleanStoreId) return false;

        const fetchFn = this.fetchImpl || fetch;
        if (typeof fetchFn !== 'function') return false;

        const token =
            cs.status_pedido_json_token ||
            cs.pedido_json_token ||
            cs.cliente_json_token ||
            DEFAULT_GASTROFOOD_TOKEN;
        const authHeader = buildAuthHeader(token);
        const origin = deriveGastrofoodOrigin(cs);

        // DataHora em BnPedido é gravada em horário local BRT (America/Sao_Paulo) sem sufixo de timezone
        const cutoffBrtIso = formatSaoPauloLocalIso(nowMs - 45 * 60 * 1000);
        const filterExpr = `FkUsuarioEstab eq ${cleanStoreId} and DataHora ge ${cutoffBrtIso}`;
        const bnUrl =
            `${origin}/v6/server/nuvem/BnPedido?$filter=${encodeURIComponent(filterExpr)}` +
            `&$orderby=${encodeURIComponent('DataHora desc')}&$top=25`;

        try {
            const res = await fetchFn(bnUrl, {
                method: 'GET',
                headers: { Authorization: authHeader, Accept: 'application/json' },
                signal: AbortSignal.timeout(6500)
            });
            if (!res || !res.ok) return false;

            const json = await res.json().catch(() => ({}));
            const rows = (Array.isArray(json?.value) ? json.value : (Array.isArray(json) ? json : []))
                .filter((r) => r && Number(r.Status) !== 9);
            if (rows.length === 0) return false;

            const normPhone = normalizeGastrofoodPhone(candidate.phone || candidate.jid || '');
            const knownUserUuids = new Set();
            if (candidate.gastrofoodCustomerId) {
                knownUserUuids.add(cleanGastrofoodUuid(candidate.gastrofoodCustomerId));
            }

            const rowMatchesKnownUuidOrInlinePhone = (ord) => {
                const rowCustId = cleanGastrofoodUuid(
                    typeof ord.FkUsuarioCliente === 'object'
                        ? (ord.FkUsuarioCliente?.IdUsuario || ord.FkUsuarioCliente?.id)
                        : ord.FkUsuarioCliente
                );
                if (rowCustId && knownUserUuids.has(rowCustId)) return true;

                if (normPhone) {
                    const inlineTel = normalizeGastrofoodPhone(ord.Telefone || ord.telefone || '');
                    if (inlineTel && inlineTel === normPhone) return true;

                    if (ord.ClienteJson && typeof ord.ClienteJson === 'object') {
                        const cjTel = normalizeGastrofoodPhone(ord.ClienteJson.telefone || ord.ClienteJson.Telefone || '');
                        if (cjTel && cjTel === normPhone) return true;
                    } else if (typeof ord.ClienteJson === 'string' && ord.ClienteJson.includes(normPhone)) {
                        return true;
                    }
                }
                return false;
            };

            if (rows.some(rowMatchesKnownUuidOrInlinePhone)) {
                return true;
            }

            // Caso o cliente tenha acabado de pedir no Cardápio Digital Web (Origem=2) criando/usando outra BnuUsuario para o mesmo telefone
            if (normPhone.length >= 10) {
                const telUrl =
                    `${origin}/v6/usuario_2.0/BnuUsuarioTelefone` +
                    `?$filter=${encodeURIComponent(`Telefone eq '${normPhone}'`)}&$expand=FkUsuario`;
                const telRes = await fetchFn(telUrl, {
                    method: 'GET',
                    headers: { Authorization: authHeader, Accept: 'application/json' },
                    signal: AbortSignal.timeout(5000)
                }).catch(() => null);

                if (telRes?.ok) {
                    const telJson = await telRes.json().catch(() => ({}));
                    const telRows = Array.isArray(telJson?.value) ? telJson.value : [];
                    for (const tr of telRows) {
                        const uid = cleanGastrofoodUuid(tr?.FkUsuario?.IdUsuario || tr?.FkUsuario || tr?.IdUsuario || '');
                        if (uid) knownUserUuids.add(uid);
                    }
                    if (knownUserUuids.size > 0 && rows.some(rowMatchesKnownUuidOrInlinePhone)) {
                        return true;
                    }
                }
            }
        } catch {
            // Non-throwing por design
        }

        return false;
    }

    /**
     * Avalia os 8 Portões de Segurança para um candidato e dispara no máximo 1 lembrete one-shot por turno.
     */
    async evaluateAndDispatchCandidate(candidate, { now = new Date() } = {}) {
        if (!candidate) return { sent: false, reason: 'empty_candidate' };
        if (this.isSuspendedByLocalDevEnv()) {
            return { sent: false, reason: 'suspended_local_dev' };
        }

        const nowDate = now instanceof Date ? now : new Date(now);
        const nowMs = nowDate.getTime();
        const mapKey = this._buildCandidateMapKey(candidate.tenantId, candidate.conversationId);

        // PORTÃO 1 — Node & Lease Ownership
        const allowedForNode = typeof this.isInstanceAllowedForNodeFn === 'function'
            ? Boolean(this.isInstanceAllowedForNodeFn(candidate.instanceId, candidate.tenantId))
            : true;
        if (!allowedForNode) {
            this.candidates.delete(mapKey);
            return { sent: false, reason: 'gate1_node_disallowed' };
        }

        if (typeof this.hasActiveSessionLeaseFn === 'function') {
            const hasLease = await this.hasActiveSessionLeaseFn({
                instanceId: candidate.instanceId,
                tenantId: candidate.tenantId,
                supabase: this.supabase,
                nodeId: this.nodeId
            });
            if (!hasLease) {
                this.candidates.delete(mapKey);
                return { sent: false, reason: 'gate1_no_session_lease' };
            }
        }

        // PORTÃO 2 — Janela Estrita de Última Chamada (7 <= minutesRemaining <= 11)
        let effectiveCompanySettings = candidate.companySettings;
        if (this.supabase?.from && candidate.tenantId) {
            try {
                const compQuery = this.supabase
                    .from('companies')
                    .select('settings')
                    .eq('id', candidate.tenantId);
                const compRes = typeof compQuery?.maybeSingle === 'function'
                    ? await compQuery.maybeSingle()
                    : await compQuery;
                if (compRes?.data?.settings && typeof compRes.data.settings === 'object') {
                    effectiveCompanySettings = compRes.data.settings;
                }
            } catch {
                // Mantém candidate.companySettings se mock ou leitura transitória falhar
            }
        }

        const liveClosing = await resolveTenantShiftClosingStatus({
            tenantId: candidate.tenantId,
            storeId: effectiveCompanySettings?.gfood_store_id,
            companySettings: effectiveCompanySettings,
            domainCaps: candidate.domainCaps,
            now: nowDate,
            fetchImpl: this.fetchImpl || fetch
        });

        if (!liveClosing.applicable || !liveClosing.inActiveShift || liveClosing.minutesRemaining === null) {
            this.candidates.delete(mapKey);
            return { sent: false, reason: 'gate2_shift_inactive' };
        }
        if (liveClosing.minutesRemaining < LAST_CALL_MIN_REMAINING_MINUTES) {
            this.candidates.delete(mapKey);
            return { sent: false, reason: 'gate2_window_expired_too_close' };
        }
        if (liveClosing.minutesRemaining > LAST_CALL_MAX_REMAINING_MINUTES) {
            return { sent: false, reason: 'gate2_outside_window_too_early', minutesRemaining: liveClosing.minutesRemaining };
        }

        const nudgeKey = buildClosingSoonNudgeKey({
            tenantId: candidate.tenantId,
            conversationId: candidate.conversationId,
            dateKey: liveClosing.dateKey,
            shiftEndHHMM: liveClosing.shiftEndHHMM
        });

        // Checagem rápida em memória antes de I/O (Portão 8 antecipado)
        if (this.sentNudgeKeys.has(nudgeKey)) {
            this.candidates.delete(mapKey);
            return { sent: false, reason: 'gate8_already_nudged_memory', nudgeKey };
        }

        // PORTÃO 3 — Silêncio Mínimo (>= 4 min sem mensagem de nenhum lado) e conversa não obsoleta (<= 35 min)
        const lastActivityMs = Math.max(Number(candidate.lastClientAtMs || 0), Number(candidate.lastStoreAtMs || 0));
        if (lastActivityMs > 0 && (nowMs - lastActivityMs) < LAST_CALL_MIN_SILENCE_MS) {
            return { sent: false, reason: 'gate3_insufficient_silence' };
        }
        if (candidate.lastClientAtMs > 0 && (nowMs - Number(candidate.lastClientAtMs)) > LAST_CALL_MAX_CLIENT_IDLE_MS) {
            this.candidates.delete(mapKey);
            return { sent: false, reason: 'gate3_client_idle_too_long' };
        }

        // PORTÃO 4 — Revalidação ao Vivo de Loja Aberta no GastroFood (aborta se fechou mais cedo)
        const cleanStoreId = cleanGastrofoodUuid(candidate.companySettings?.gfood_store_id || '');
        if (cleanStoreId) {
            const checkOpenFn = this.checkGastrofoodStoreOpenFn || checkGastrofoodStoreOpen;
            const liveOpen = await checkOpenFn({
                storeId: cleanStoreId,
                companySettings: candidate.companySettings,
                forceRefresh: true,
                fetchImpl: this.fetchImpl || fetch
            }).catch(() => ({ ok: false, open: null }));
            if (liveOpen?.ok && liveOpen.open === false) {
                this.candidates.delete(mapKey);
                return { sent: false, reason: 'gate4_store_closed_early' };
            }
        }

        // PORTÃO 5 — Permissão da IA & Guarda Humana (pausada, assumida por humano, snoozed ou resolvida)
        if (typeof this.checkCanSendAiResponseFn === 'function') {
            const perm = await this.checkCanSendAiResponseFn(
                candidate.conversationId,
                candidate.contactId,
                candidate.jid,
                this.supabase,
                candidate.instanceId
            );
            if (!perm?.allowed) {
                this.candidates.delete(mapKey);
                return { sent: false, reason: 'gate5_ai_not_allowed', detail: perm?.reason || '' };
            }
        }

        // PORTÃO 6a — Nenhum Pedido em Memória (locks em voo, PIX aguardando Status=1 ou pedido recém-submetido)
        const checkMemOrderFn = this.hasInMemoryOrderFn || hasRecentSubmittedOrInFlightGastrofoodOrder;
        if (checkMemOrderFn({
            tenantId: candidate.tenantId,
            conversationId: candidate.conversationId,
            storeId: cleanStoreId,
            phone: candidate.phone
        })) {
            this.candidates.delete(mapKey);
            return { sent: false, reason: 'gate6_order_in_memory' };
        }

        // PORTÃO 6b, 7 & 8 (DB) — Reconsulta últimas 15 mensagens no Supabase (pedido no chat, silêncio real, recusa/despedida e idempotência DB)
        let latestDbMsgs = [];
        if (this.supabase && candidate.conversationId) {
            try {
                const { data: rows } = await this.supabase
                    .from('messages')
                    .select('id, sender_type, direction, timestamp, text_content, raw_payload')
                    .eq('conversation_id', candidate.conversationId)
                    .order('timestamp', { ascending: false })
                    .limit(15);
                if (Array.isArray(rows)) {
                    latestDbMsgs = rows;
                }
            } catch {}
        }

        // Portão 8 (DB): verifica se alguma mensagem já possui closing_soon_nudge_key === nudgeKey
        if (latestDbMsgs.some((m) => m?.raw_payload?.closing_soon_nudge_key === nudgeKey)) {
            this.sentNudgeKeys.add(nudgeKey);
            this.candidates.delete(mapKey);
            return { sent: false, reason: 'gate8_already_nudged_db', nudgeKey };
        }

        // Revalida silêncio real pelo timestamp mais recente do banco
        if (latestDbMsgs.length > 0 && latestDbMsgs[0]?.timestamp) {
            const newestMsgMs = new Date(latestDbMsgs[0].timestamp).getTime();
            if (Number.isFinite(newestMsgMs) && (nowMs - newestMsgMs) < LAST_CALL_MIN_SILENCE_MS) {
                return { sent: false, reason: 'gate3_insufficient_silence_db' };
            }
        }

        // Portão 6b: verifica pedido registrado nas mensagens da conversa
        if (latestDbMsgs.length > 0) {
            const detectedOrders = extractSameDayOrdersFromMessages(latestDbMsgs, { now: nowDate });
            if (hasOrderInCurrentShift(detectedOrders, liveClosing)) {
                this.candidates.delete(mapKey);
                return { sent: false, reason: 'gate6_order_in_messages' };
            }
            const hasOrderConfirmationText = latestDbMsgs.some((m) => {
                const sender = String(m?.sender_type || '').toLowerCase();
                const isStore = sender !== 'client' || m?.direction === 'outbound' || m?.direction === 'outgoing';
                if (!isStore) return false;
                const txt = String(m?.text_content || '');
                return /Segue\s+seu\s+pedido|Pedido\s+registrado|pedido\s+confirmado\s+e\s+enviado|SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO/i.test(txt);
            });
            if (hasOrderConfirmationText) {
                this.candidates.delete(mapKey);
                return { sent: false, reason: 'gate6_order_confirmation_in_messages' };
            }
        }

        // PORTÃO 7 — Nenhuma Intenção de Recusa / Despedida na última mensagem do cliente
        const latestClientMsg = latestDbMsgs.find(
            (m) => String(m?.sender_type || '').toLowerCase() === 'client' || m?.direction === 'inbound'
        );
        const clientTextToInspect = latestClientMsg?.text_content ?? candidate.lastClientText ?? '';
        if (isCustomerDeclineOrFarewellMessage(clientTextToInspect)) {
            this.candidates.delete(mapKey);
            return { sent: false, reason: 'gate7_customer_declined_or_farewell' };
        }

        // PORTÃO 6c — Nenhum Pedido Recente no GastroFood BnPedido (últimos 45 min, inclusive Cardápio Digital Web Origem=2!)
        if (cleanStoreId) {
            const orderedInGastrofood = await this._checkLiveGastrofoodRecentOrder(candidate, nowMs);
            if (orderedInGastrofood) {
                this.candidates.delete(mapKey);
                return { sent: false, reason: 'gate6_order_in_gastrofood_bnpedido' };
            }
        }

        // PORTÃO 8 — Trava One-Shot Atômica (Memória + raw_payload.closing_soon_nudge_key no Banco)
        if (this.sentNudgeKeys.has(nudgeKey)) {
            this.candidates.delete(mapKey);
            return { sent: false, reason: 'gate8_already_nudged_memory', nudgeKey };
        }
        this.sentNudgeKeys.add(nudgeKey);
        this.candidates.delete(mapKey);

        const messageText = buildClosingSoonLastCallMessage({
            contactName: candidate.contactName,
            minutesRemaining: liveClosing.minutesRemaining,
            shiftEndHHMM: liveClosing.shiftEndHHMM,
            nextShiftTodayStartHHMM: liveClosing.nextShiftTodayStartHHMM
        });

        if (typeof this.sendNudgeFn !== 'function') {
            this.sentNudgeKeys.delete(nudgeKey);
            return { sent: false, reason: 'missing_send_nudge_fn' };
        }

        const sendResult = await this.sendNudgeFn({
            candidate,
            messageText,
            nudgeKey,
            closingStatus: liveClosing
        });

        if (!sendResult?.sent) {
            // Se falhou por bloqueio transitório/socket antes de enviar, mantém fora de candidatos atuais mas libera chave apenas se explícito
            if (sendResult?.retryable === true) {
                this.sentNudgeKeys.delete(nudgeKey);
            }
            return {
                sent: false,
                reason: sendResult?.reason || 'send_aborted',
                nudgeKey
            };
        }

        return {
            sent: true,
            reason: null,
            nudgeKey,
            messageText,
            minutesRemaining: liveClosing.minutesRemaining,
            shiftEndHHMM: liveClosing.shiftEndHHMM
        };
    }

    async runSweep(now = new Date()) {
        if (this.isSuspendedByLocalDevEnv()) {
            return { swept: 0, sent: 0, results: [], suspended: true };
        }
        if (this.sweepInFlight) {
            return { swept: 0, sent: 0, results: [], skippedInFlight: true };
        }
        this.sweepInFlight = true;
        try {
            const snapshot = [...this.candidates.values()];
            const results = [];
            let sentCount = 0;

            for (const candidate of snapshot) {
                const outcome = await this.evaluateAndDispatchCandidate(candidate, { now });
                results.push({ conversationId: candidate.conversationId, ...outcome });
                if (outcome.sent) sentCount += 1;
            }

            return {
                swept: snapshot.length,
                sent: sentCount,
                results
            };
        } finally {
            this.sweepInFlight = false;
        }
    }
}

export const closingSoonNudgeManager = new ClosingSoonNudgeManager();

export function resetStoreClosingGuardStateForTests() {
    xdataStoreShiftsCache.clear();
    closingSoonNudgeManager.resetForTests();
}
