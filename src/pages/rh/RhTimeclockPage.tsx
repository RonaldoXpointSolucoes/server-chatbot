import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  useNavigate,
  useSearchParams,
  useOutletContext
} from 'react-router-dom';
import {
  Clock,
  AlertTriangle,
  CheckCircle2,
  Wifi,
  Key,
  MapPin,
  Camera,
  Smartphone,
  Server,
  Link2,
  Activity,
  BadgeCheck,
  RefreshCw,
  Plus,
  Trash2,
  Save,
  ArrowUpRight,
  Search,
  X,
  Menu,
  Edit3,
  Users
} from 'lucide-react';
import { useChatStore } from '../../store/chatStore';
import { RhModuleHeaderNav } from '../../components/rh/RhModuleHeaderNav';
import type {
  HrAttendanceEvent,
  HrAttendanceEventSource,
  HrAttendanceEventStatus,
  HrAttendanceEventType,
  HrCollaborator360,
  HrTimeclockConfig,
  TimeclockProviderKey
} from '../../types/hrModule360';
import { getVacationEntitledDaysByAbsences } from '../../utils/hrCltCalculations.mjs';
import {
  deleteAttendanceEvent,
  fetchAttendanceEvents,
  fetchHrModule360Overview,
  fetchTimeclockConfig,
  upsertAttendanceEvent,
  upsertTimeclockConfig,
  type HrModule360OverviewData
} from '../../services/hrModule360Service';

interface ToastBanner {
  id: number;
  type: 'success' | 'error' | 'info';
  message: string;
}

interface ProviderSpec {
  key: TimeclockProviderKey;
  title: string;
  badge: string;
  description: string;
  identifierRequired: 'pis_or_cpf' | 'totem_pin' | 'api_id';
}

const PROVIDER_CATALOG: ProviderSpec[] = [
  {
    key: 'afd_rep',
    title: 'REP-P / AFD Portaria 671',
    badge: 'MTE Portaria 671/2021',
    description:
      'Relógios biométricos homologados e importação nativa de Arquivo Fonte de Dados (AFD / NSR) com conciliação via PIS/CPF.',
    identifierRequired: 'pis_or_cpf'
  },
  {
    key: 'control_id',
    title: 'Control iD (iDClass / RHiD)',
    badge: 'Cloud & REP-C',
    description:
      'Sincronização de batidas em tempo real via API REST RHiD Cloud ou push direto dos coletores Control iD.',
    identifierRequired: 'pis_or_cpf'
  },
  {
    key: 'secullum',
    title: 'Secullum Ponto Web',
    badge: 'API Oficial',
    description:
      'Conector bidirecional para espelho de ponto, banco de horas e batidas do Secullum Ponto Web / Offline.',
    identifierRequired: 'pis_or_cpf'
  },
  {
    key: 'tangerino',
    title: 'Tangerino / Sólides Ponto',
    badge: 'Mobile & Facial',
    description:
      'Integração REST com Sólides/Tangerino para coleta de marcações web, app mobile e reconhecimento facial.',
    identifierRequired: 'api_id'
  },
  {
    key: 'pontomais',
    title: 'Pontomais (VR Ponto)',
    badge: 'REST v2',
    description:
      'Recebimento contínuo de marcações, jornadas diárias e saldos de banco de horas via API Token Pontomais.',
    identifierRequired: 'api_id'
  },
  {
    key: 'totem_pin',
    title: 'Totem PIN + Geolocalização',
    badge: 'Nativo Ecossistema',
    description:
      'Aproveita o mesmo PIN de 5 dígitos dos Checklists Operacionais e o raio GPS da Unidade para registro rápido em tablet.',
    identifierRequired: 'totem_pin'
  },
  {
    key: 'custom_webhook',
    title: 'API REST / Webhook Customizado',
    badge: 'JSON / Topdata / ERP',
    description:
      'Endpoint universal HTTP/JSON para softwares próprios de ponto, coletores Topdata Inner Rep ou middleware contábil.',
    identifierRequired: 'api_id'
  }
];

const EVENT_TYPE_OPTIONS: Array<{
  value: HrAttendanceEventType;
  label: string;
  shortBadge: string;
  badgeClasses: string;
  needsClockTime: boolean;
}> = [
  {
    value: 'absence_unjustified',
    label: 'Falta Injustificada (Impacta Férias Art. 130 & DSR)',
    shortBadge: 'Falta Injustificada',
    badgeClasses:
      'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
    needsClockTime: false
  },
  {
    value: 'absence_medical',
    label: 'Atestado Médico (Abonado)',
    shortBadge: 'Atestado Médico',
    badgeClasses:
      'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
    needsClockTime: false
  },
  {
    value: 'absence_justified',
    label: 'Falta Justificada / Abonada (Art. 473 CLT)',
    shortBadge: 'Falta Justificada',
    badgeClasses:
      'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35',
    needsClockTime: false
  },
  {
    value: 'manual_adjustment',
    label: 'Atraso / Ajuste Manual de Jornada',
    shortBadge: 'Atraso / Ajuste',
    badgeClasses:
      'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
    needsClockTime: true
  },
  {
    value: 'clock_in',
    label: 'Batida Manual — Entrada de Turno',
    shortBadge: 'Batida Entrada',
    badgeClasses:
      'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/35',
    needsClockTime: true
  },
  {
    value: 'break_start',
    label: 'Batida Manual — Início Intrajornada (Almoço)',
    shortBadge: 'Início Intervalo',
    badgeClasses:
      'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
    needsClockTime: true
  },
  {
    value: 'break_end',
    label: 'Batida Manual — Retorno Intrajornada',
    shortBadge: 'Fim Intervalo',
    badgeClasses:
      'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
    needsClockTime: true
  },
  {
    value: 'clock_out',
    label: 'Batida Manual — Saída / Encerramento',
    shortBadge: 'Batida Saída',
    badgeClasses:
      'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/35',
    needsClockTime: true
  }
];

const SOURCE_LABELS: Record<HrAttendanceEventSource, string> = {
  manual: 'Lançamento Manual RH',
  totem_pin: 'Totem PIN',
  mobile_web: 'Mobile / Web GPS',
  afd_import: 'Arquivo AFD / REP',
  csv_xlsx_import: 'Planilha Importada',
  api_rep: 'API Ponto Realtime'
};

function todayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function monthStartIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
}

function formatDateBr(isoDate: string | null | undefined): string {
  const clean = String(isoDate || '').trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '—';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatClockTimeFromIso(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return '';
  const dt = new Date(isoTimestamp);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function maskCpf(raw: string | null | undefined): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length !== 11) return 'Pendente';
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

function isTerminatedCollaborator(c: HrCollaborator360): boolean {
  return c.lifecycleStatus === 'terminated' || c.isActive === false;
}

export default function RhTimeclockPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const outletCtx =
    (useOutletContext() as
      | { showMainSidebar?: boolean; setShowMainSidebar?: (v: boolean) => void }
      | null) || null;

  const tenantInfo = useChatStore((state) => state.tenantInfo);
  const activeTenantId =
    tenantInfo?.id ||
    (typeof window !== 'undefined'
      ? localStorage.getItem('current_tenant_id') ||
        sessionStorage.getItem('current_tenant_id') ||
        ''
      : '');

  const queryProfileId = searchParams.get('profileId') || '';

  // Core Remote States
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [overview, setOverview] = useState<HrModule360OverviewData | null>(null);
  const [events, setEvents] = useState<HrAttendanceEvent[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [savingEvent, setSavingEvent] = useState<boolean>(false);
  const [savingConfig, setSavingConfig] = useState<boolean>(false);
  const [showTerminated, setShowTerminated] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastBanner | null>(null);

  // =========================================================================
  // Section 1 States — Lançamento Operacional de Ocorrências & Frequência
  // =========================================================================
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [formProfileId, setFormProfileId] = useState<string>(queryProfileId);
  const [formWorkDate, setFormWorkDate] = useState<string>(todayIsoLocal);
  const [formEventType, setFormEventType] =
    useState<HrAttendanceEventType>('absence_unjustified');
  const [formClockTime, setFormClockTime] = useState<string>('08:00');
  const [formMinutesDelta, setFormMinutesDelta] = useState<number>(0);
  const [formJustification, setFormJustification] = useState<string>('');
  const [formAttachmentUrl, setFormAttachmentUrl] = useState<string>('');
  const [formStatus, setFormStatus] = useState<HrAttendanceEventStatus>('valid');

  // Event Filter States
  const [filterProfileId, setFilterProfileId] = useState<string>(queryProfileId || 'all');
  const [filterEventType, setFilterEventType] = useState<string>('all');
  const [filterStartDate, setFilterStartDate] = useState<string>(monthStartIsoLocal);
  const [filterEndDate, setFilterEndDate] = useState<string>(todayIsoLocal);

  // =========================================================================
  // Section 2 States — Hub de Integração API de Ponto em Tempo Real
  // =========================================================================
  const [cfgProvider, setCfgProvider] = useState<TimeclockProviderKey>('afd_rep');
  const [cfgEnabled, setCfgEnabled] = useState<boolean>(true);
  const [cfgAllowTotemPin, setCfgAllowTotemPin] = useState<boolean>(true);
  const [cfgAllowMobileWeb, setCfgAllowMobileWeb] = useState<boolean>(false);
  const [cfgRequireGeo, setCfgRequireGeo] = useState<boolean>(false);
  const [cfgRequireSelfie, setCfgRequireSelfie] = useState<boolean>(false);
  const [cfgTolerancePunch, setCfgTolerancePunch] = useState<number>(5);
  const [cfgToleranceDaily, setCfgToleranceDaily] = useState<number>(10);
  const [cfgOvertimeBank, setCfgOvertimeBank] = useState<boolean>(false);
  const [cfgApiBaseUrl, setCfgApiBaseUrl] = useState<string>('');
  const [cfgApiTokenHint, setCfgApiTokenHint] = useState<string>('');
  const [cfgDeviceSerialsText, setCfgDeviceSerialsText] = useState<string>('');
  const [cfgLastSyncAt, setCfgLastSyncAt] = useState<string | null>(null);
  const [readinessSearch, setReadinessSearch] = useState<string>('');

  const showToast = useCallback(
    (type: ToastBanner['type'], message: string) => {
      const id = Date.now();
      setToast({ id, type, message });
      window.setTimeout(() => {
        setToast((prev) => (prev?.id === id ? null : prev));
      }, 5000);
    },
    []
  );

  const tenantName = useMemo(
    () => overview?.companyName || tenantInfo?.name || 'Estabelecimento SaaS',
    [overview?.companyName, tenantInfo?.name]
  );

  const pendingReadinessCount = useMemo(() => {
    if (!overview?.readiness) return 0;
    return (
      overview.readiness.missingEstablishmentItems.length +
      overview.readiness.missingCollaboratorItems.length
    );
  }, [overview?.readiness]);

  const allCollaborators = useMemo<HrCollaborator360[]>(
    () => overview?.collaborators || [],
    [overview?.collaborators]
  );

  const collaboratorsById = useMemo(() => {
    const map = new Map<string, HrCollaborator360>();
    for (const c of allCollaborators) map.set(c.id, c);
    return map;
  }, [allCollaborators]);

  const activeCollaborators = useMemo<HrCollaborator360[]>(
    () => allCollaborators.filter((c) => !isTerminatedCollaborator(c)),
    [allCollaborators]
  );

  const terminatedCollaborators = useMemo<HrCollaborator360[]>(
    () => allCollaborators.filter(isTerminatedCollaborator),
    [allCollaborators]
  );

  const terminatedProfileIds = useMemo(
    () => new Set(terminatedCollaborators.map((c) => c.id)),
    [terminatedCollaborators]
  );

  const targetedTerminatedCollab = useMemo(
    () =>
      queryProfileId
        ? terminatedCollaborators.find((c) => c.id === queryProfileId) || null
        : null,
    [queryProfileId, terminatedCollaborators]
  );

  const visibleCollaborators = useMemo<HrCollaborator360[]>(() => {
    return allCollaborators.filter((c) => {
      if (!isTerminatedCollaborator(c)) return true;
      if (showTerminated) return true;
      if (queryProfileId && c.id === queryProfileId) return true;
      return false;
    });
  }, [allCollaborators, showTerminated, queryProfileId]);

  const hydrateConfigForm = useCallback((cfg: HrTimeclockConfig) => {
    setCfgProvider(cfg.provider || 'totem_pin');
    setCfgEnabled(cfg.isEnabled !== false);
    setCfgAllowTotemPin(cfg.allowTotemPinClock !== false);
    setCfgAllowMobileWeb(Boolean(cfg.allowMobileWebClock));
    setCfgRequireGeo(Boolean(cfg.requireGeolocation));
    setCfgRequireSelfie(Boolean(cfg.requirePhotoSelfie));
    setCfgTolerancePunch(
      Number.isFinite(Number(cfg.tolerancePunchMinutes))
        ? Number(cfg.tolerancePunchMinutes)
        : 5
    );
    setCfgToleranceDaily(
      Number.isFinite(Number(cfg.toleranceDailyMinutes))
        ? Number(cfg.toleranceDailyMinutes)
        : 10
    );
    setCfgOvertimeBank(Boolean(cfg.overtimeBankEnabled));
    setCfgApiBaseUrl(cfg.apiBaseUrl || '');
    setCfgApiTokenHint(cfg.apiTokenHint || '');
    setCfgDeviceSerialsText((cfg.deviceSerials || []).join(', '));
    setCfgLastSyncAt(cfg.lastSyncAt || null);
  }, []);

  const loadTimeclockData = useCallback(
    async (unitOverride?: string | null) => {
      if (!activeTenantId) {
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const effUnit = unitOverride ?? selectedUnitId;
        const [ov, cfg, evList] = await Promise.all([
          fetchHrModule360Overview(activeTenantId, effUnit),
          fetchTimeclockConfig(activeTenantId, effUnit),
          fetchAttendanceEvents(activeTenantId, {
            startDate: filterStartDate || undefined,
            endDate: filterEndDate || undefined,
            limit: 300
          })
        ]);

        setOverview(ov);
        hydrateConfigForm(cfg);
        setEvents(evList);

        if (!selectedUnitId && ov.activeUnitId) {
          setSelectedUnitId(ov.activeUnitId);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('error', `Erro ao carregar Ponto & Frequência: ${msg}`);
      } finally {
        setLoading(false);
      }
    },
    [
      activeTenantId,
      selectedUnitId,
      filterStartDate,
      filterEndDate,
      hydrateConfigForm,
      showToast
    ]
  );

  useEffect(() => {
    void loadTimeclockData();
  }, [loadTimeclockData]);

  useEffect(() => {
    if (!formProfileId && visibleCollaborators.length > 0) {
      const target =
        (queryProfileId && visibleCollaborators.find((c) => c.id === queryProfileId)) ||
        activeCollaborators[0] ||
        visibleCollaborators[0];
      if (target) setFormProfileId(target.id);
    }
  }, [visibleCollaborators, activeCollaborators, formProfileId, queryProfileId]);

  const selectedEventSpec = useMemo(
    () =>
      EVENT_TYPE_OPTIONS.find((o) => o.value === formEventType) ||
      EVENT_TYPE_OPTIONS[0],
    [formEventType]
  );

  // Legal impact simulation when recording an unjustified absence for formProfileId
  const unjustifiedImpactPreview = useMemo(() => {
    if (formEventType !== 'absence_unjustified' || !formProfileId) return null;
    const collab = collaboratorsById.get(formProfileId);
    const existingCount = events.filter(
      (ev) =>
        ev.profileId === formProfileId &&
        ev.eventType === 'absence_unjustified' &&
        ev.status !== 'rejected' &&
        ev.id !== editingEventId
    ).length;
    const nextCount = existingCount + 1;
    const daysBefore = getVacationEntitledDaysByAbsences(existingCount);
    const daysAfter = getVacationEntitledDaysByAbsences(nextCount);
    return {
      collaboratorName: collab?.name || 'Colaborador',
      existingCount,
      nextCount,
      daysBefore,
      daysAfter,
      reducesVacationTier: daysAfter < daysBefore
    };
  }, [formEventType, formProfileId, collaboratorsById, events, editingEventId]);

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (
        ev.profileId &&
        terminatedProfileIds.has(ev.profileId) &&
        !showTerminated &&
        !(queryProfileId && ev.profileId === queryProfileId) &&
        filterProfileId !== ev.profileId
      ) {
        return false;
      }
      if (filterProfileId !== 'all' && ev.profileId !== filterProfileId) {
        return false;
      }
      if (filterEventType !== 'all' && ev.eventType !== filterEventType) {
        return false;
      }
      const d = String(ev.workDate || '').slice(0, 10);
      if (filterStartDate && d < filterStartDate) return false;
      if (filterEndDate && d > filterEndDate) return false;
      return true;
    });
  }, [
    events,
    terminatedProfileIds,
    showTerminated,
    queryProfileId,
    filterProfileId,
    filterEventType,
    filterStartDate,
    filterEndDate
  ]);

  const eventSummaryCounts = useMemo(() => {
    const kpiEvents =
      showTerminated || filterProfileId !== 'all'
        ? filteredEvents
        : filteredEvents.filter(
            (ev) => !ev.profileId || !terminatedProfileIds.has(ev.profileId)
          );
    let unjustified = 0;
    let medicalAndJustified = 0;
    let adjustmentsAndPunches = 0;
    for (const ev of kpiEvents) {
      if (ev.status === 'rejected') continue;
      if (ev.eventType === 'absence_unjustified') unjustified += 1;
      else if (
        ev.eventType === 'absence_medical' ||
        ev.eventType === 'absence_justified'
      ) {
        medicalAndJustified += 1;
      } else {
        adjustmentsAndPunches += 1;
      }
    }
    return {
      total: kpiEvents.length,
      unjustified,
      medicalAndJustified,
      adjustmentsAndPunches
    };
  }, [filteredEvents, showTerminated, filterProfileId, terminatedProfileIds]);

  // Collaborator Timeclock Identifier Readiness
  const collaboratorReadinessRows = useMemo(() => {
    const q = readinessSearch.trim().toLowerCase();
    return visibleCollaborators
      .filter((c) => {
        if (!q) return true;
        return `${c.name} ${c.cargoName || c.role || ''} ${c.pisPasep || ''} ${c.timeclockEmployeeId || ''}`
          .toLowerCase()
          .includes(q);
      })
      .map((c) => {
        const hasCpf = String(c.cpf || '').replace(/\D/g, '').length === 11;
        const hasPis = String(c.pisPasep || '').replace(/\D/g, '').length >= 11;
        const hasTimeclockId = Boolean(
          (c.timeclockEmployeeId && c.timeclockEmployeeId.trim()) ||
            (c.esocialMatricula && c.esocialMatricula.trim())
        );
        const hasTotemPin = Boolean((c.totemPin || c.pin || '').trim());

        const isReadyForAfdOrApi = hasPis || hasTimeclockId;
        const isReadyForTotem = hasTotemPin;
        const isReady =
          cfgProvider === 'totem_pin'
            ? isReadyForTotem
            : isReadyForAfdOrApi || (hasCpf && hasTotemPin);

        return {
          collaborator: c,
          isTerminated: isTerminatedCollaborator(c),
          hasCpf,
          hasPis,
          hasTimeclockId,
          hasTotemPin,
          isReadyForAfdOrApi,
          isReady
        };
      });
  }, [visibleCollaborators, readinessSearch, cfgProvider]);

  const readinessKpiPool = useMemo(
    () =>
      showTerminated
        ? collaboratorReadinessRows
        : collaboratorReadinessRows.filter((r) => !r.isTerminated),
    [collaboratorReadinessRows, showTerminated]
  );

  const mappedIdentifiersCount = useMemo(
    () => readinessKpiPool.filter((r) => r.isReadyForAfdOrApi).length,
    [readinessKpiPool]
  );

  const resetEventForm = () => {
    setEditingEventId(null);
    setFormWorkDate(todayIsoLocal());
    setFormEventType('absence_unjustified');
    setFormClockTime('08:00');
    setFormMinutesDelta(0);
    setFormJustification('');
    setFormAttachmentUrl('');
    setFormStatus('valid');
  };

  const handleSaveAttendanceEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTenantId) return;
    if (!formProfileId) {
      showToast('error', 'Selecione o colaborador da ocorrência.');
      return;
    }
    if (!formWorkDate) {
      showToast('error', 'Informe a data da ocorrência.');
      return;
    }

    setSavingEvent(true);
    try {
      const collab = collaboratorsById.get(formProfileId);
      const punchedAtIso =
        selectedEventSpec.needsClockTime && formClockTime
          ? new Date(`${formWorkDate}T${formClockTime}:00`).toISOString()
          : null;

      await upsertAttendanceEvent(activeTenantId, {
        id: editingEventId || undefined,
        unitId: selectedUnitId || overview?.activeUnitId || null,
        profileId: formProfileId,
        slotId: collab?.workforceSlotId || null,
        workDate: formWorkDate,
        eventType: formEventType,
        punchedAt: punchedAtIso,
        source: 'manual',
        justification: formJustification.trim() || null,
        attachmentUrl: formAttachmentUrl.trim() || null,
        status: formStatus,
        metadata:
          formEventType === 'manual_adjustment' && formMinutesDelta !== 0
            ? { minutesDelta: formMinutesDelta }
            : {}
      });

      const refreshed = await fetchAttendanceEvents(activeTenantId, {
        startDate: filterStartDate || undefined,
        endDate: filterEndDate || undefined,
        limit: 300
      });
      setEvents(refreshed);
      resetEventForm();
      showToast(
        'success',
        `${selectedEventSpec.shortBadge} registrada para ${collab?.name || 'colaborador'} em ${formatDateBr(formWorkDate)}!`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Falha ao registrar ocorrência de ponto: ${msg}`);
    } finally {
      setSavingEvent(false);
    }
  };

  const handleEditEvent = (ev: HrAttendanceEvent) => {
    setEditingEventId(ev.id);
    setFormProfileId(ev.profileId);
    setFormWorkDate(String(ev.workDate || '').slice(0, 10));
    setFormEventType(ev.eventType);
    const t = formatClockTimeFromIso(ev.punchedAt);
    if (t) setFormClockTime(t);
    setFormMinutesDelta(Number(ev.metadata?.minutesDelta) || 0);
    setFormJustification(ev.justification || '');
    setFormAttachmentUrl(ev.attachmentUrl || '');
    setFormStatus(ev.status);
  };

  const handleDeleteEvent = async (ev: HrAttendanceEvent) => {
    if (!activeTenantId) return;
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        `Excluir lançamento de ${formatDateBr(ev.workDate)}?`
      )
    ) {
      return;
    }
    setSavingEvent(true);
    try {
      await deleteAttendanceEvent(activeTenantId, ev.id);
      setEvents((prev) => prev.filter((item) => item.id !== ev.id));
      if (editingEventId === ev.id) resetEventForm();
      showToast('info', 'Ocorrência removida.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao remover ocorrência: ${msg}`);
    } finally {
      setSavingEvent(false);
    }
  };

  const handleSaveTimeclockConfig = async () => {
    if (!activeTenantId) return;
    setSavingConfig(true);
    try {
      const serials = cfgDeviceSerialsText
        .split(/[,\n;]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const saved = await upsertTimeclockConfig(
        activeTenantId,
        selectedUnitId || overview?.activeUnitId || null,
        {
          provider: cfgProvider,
          isEnabled: cfgEnabled,
          allowTotemPinClock: cfgAllowTotemPin,
          allowMobileWebClock: cfgAllowMobileWeb,
          requireGeolocation: cfgRequireGeo,
          requirePhotoSelfie: cfgRequireSelfie,
          tolerancePunchMinutes: Math.max(0, Math.trunc(cfgTolerancePunch || 0)),
          toleranceDailyMinutes: Math.max(0, Math.trunc(cfgToleranceDaily || 0)),
          overtimeBankEnabled: cfgOvertimeBank,
          apiBaseUrl: cfgApiBaseUrl.trim() || null,
          apiTokenHint: cfgApiTokenHint.trim() || null,
          deviceSerials: serials
        }
      );

      hydrateConfigForm(saved);
      showToast(
        'success',
        `Configuração do Hub de Ponto (${PROVIDER_CATALOG.find((p) => p.key === saved.provider)?.title || saved.provider}) salva!`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao salvar configuração de ponto: ${msg}`);
    } finally {
      setSavingConfig(false);
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-slate-50 dark:bg-[#0b141a] text-slate-900 dark:text-white">
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Toast Feedback */}
        {toast && (
          <div
            className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md flex items-center gap-3 text-xs font-bold transition-all ${
              toast.type === 'error'
                ? 'bg-rose-950/90 border-rose-500/50 text-rose-200'
                : toast.type === 'info'
                  ? 'bg-slate-900/90 border-indigo-500/50 text-indigo-200'
                  : 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200'
            }`}
          >
            {toast.type === 'error' ? (
              <AlertTriangle size={16} className="text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
            )}
            <span className="flex-1 leading-relaxed">{toast.message}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="opacity-70 hover:opacity-100"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Shared Standalone RH Header Navigation */}
        <RhModuleHeaderNav
          active="ponto"
          tenantName={tenantName}
          readinessScorePercent={overview?.readiness?.scorePercent ?? null}
          pendingCount={pendingReadinessCount}
          onOpenParameterization={() => navigate('/rh/configuracoes')}
        />

        {/* Hero Banner */}
        <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            {outletCtx?.setShowMainSidebar && (
              <button
                type="button"
                onClick={() =>
                  outletCtx.setShowMainSidebar!(!outletCtx.showMainSidebar)
                }
                className="lg:hidden p-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-slate-600 dark:text-slate-300"
              >
                <Menu size={18} />
              </button>
            )}

            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-600 via-sky-600 to-emerald-500 flex items-center justify-center text-white shadow-lg shadow-indigo-600/20 shrink-0">
              <Clock size={24} />
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">
                  Ponto & Frequência • Ocorrências & Hub API em Tempo Real
                </h1>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                  Art. 58 §1º CLT • Portaria 671
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-3xl">
                Registre faltas, atestados médicos e ajustes operacionais hoje mesmo (alimentando automaticamente Férias Art. 130, 13º e TRCT) e deixe pré-configurado o conector de ponto eletrônico em tempo real.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowTerminated((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition ${
                showTerminated
                  ? 'bg-amber-500/15 border-amber-500/50 text-amber-700 dark:text-amber-300 shadow-sm'
                  : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-amber-500/40'
              }`}
              title="Exibir ou ocultar colaboradores desligados nas tabelas, seletores e histórico"
            >
              <Users
                size={14}
                className={showTerminated ? 'text-amber-500' : 'text-slate-400'}
              />
              <span>
                Mostrar Desligados / Histórico ({terminatedCollaborators.length})
              </span>
              {showTerminated && (
                <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-[10px] font-extrabold">
                  Ativo
                </span>
              )}
            </button>

            {!showTerminated && targetedTerminatedCollab && (
              <span className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                Dossiê Histórico: {targetedTerminatedCollab.name} (Desligado)
              </span>
            )}

            {overview?.units && overview.units.length > 1 && (
              <select
                value={selectedUnitId || ''}
                onChange={(e) => {
                  const nextUnit = e.target.value || null;
                  setSelectedUnitId(nextUnit);
                  void loadTimeclockData(nextUnit);
                }}
                className="px-3 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
              >
                <option value="">Todas as Unidades</option>
                {overview.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => void loadTimeclockData()}
              disabled={loading}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] hover:bg-slate-100 dark:hover:bg-white/10 transition"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              Atualizar
            </button>
          </div>
        </div>

        {/* ===================================================================
            SECTION 1 — LANÇAMENTO OPERACIONAL DE OCORRÊNCIAS, FALTAS & ATESTADOS
           =================================================================== */}
        <section className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                  Operacional • Ativo Hoje
                </span>
              </div>
              <h2 className="text-lg font-extrabold mt-1">
                1. Lançamento de Ocorrências, Faltas, Justificativas & Atestados
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Toda falta injustificada lançada aqui reflete automaticamente na contagem de direito de Férias (Art. 130 CLT), avos de 13º e Simulador TRCT.
              </p>
            </div>

            {/* Compact KPI Strip */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="px-3.5 py-2 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 text-xs">
                <span className="text-slate-400 font-semibold">No Período: </span>
                <strong className="font-black">{eventSummaryCounts.total}</strong>
              </div>
              <div className="px-3.5 py-2 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-300">
                <span className="font-semibold">Faltas Injustificadas: </span>
                <strong className="font-black">{eventSummaryCounts.unjustified}</strong>
              </div>
              <div className="px-3.5 py-2 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300">
                <span className="font-semibold">Atestados / Abonos: </span>
                <strong className="font-black">{eventSummaryCounts.medicalAndJustified}</strong>
              </div>
              <div className="px-3.5 py-2 rounded-2xl bg-indigo-500/10 border border-indigo-500/25 text-xs text-indigo-700 dark:text-indigo-300">
                <span className="font-semibold">Batidas / Ajustes: </span>
                <strong className="font-black">{eventSummaryCounts.adjustmentsAndPunches}</strong>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            {/* Left Form: Record Attendance Event */}
            <form
              onSubmit={(e) => void handleSaveAttendanceEvent(e)}
              className="xl:col-span-5 p-4 sm:p-5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 space-y-3.5"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold flex items-center gap-2">
                  <Plus size={16} className="text-emerald-500" />
                  {editingEventId ? 'Editar Ocorrência de Ponto' : 'Registrar Nova Ocorrência'}
                </h3>
                {editingEventId && (
                  <button
                    type="button"
                    onClick={resetEventForm}
                    className="text-[11px] font-bold text-slate-500 hover:text-slate-800 dark:hover:text-white"
                  >
                    Cancelar edição
                  </button>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                  Colaborador
                </label>
                <select
                  value={formProfileId}
                  onChange={(e) => setFormProfileId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                >
                  <option value="">Selecione o colaborador...</option>
                  {visibleCollaborators.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.cargoName ? `(${c.cargoName})` : ''}{' '}
                      {c.slotCode ? `• Posto #${c.slotCode}` : ''}
                      {isTerminatedCollaborator(c) ? ' [Desligado]' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                    Data da Ocorrência
                  </label>
                  <input
                    type="date"
                    value={formWorkDate}
                    onChange={(e) => setFormWorkDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                    Status de Validação
                  </label>
                  <select
                    value={formStatus}
                    onChange={(e) =>
                      setFormStatus(e.target.value as HrAttendanceEventStatus)
                    }
                    className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                  >
                    <option value="valid">Validado / Homologado</option>
                    <option value="pending_approval">Pendente de Aprovação</option>
                    <option value="adjusted">Ajustado pelo RH</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                  Tipo de Ocorrência / Evento
                </label>
                <select
                  value={formEventType}
                  onChange={(e) =>
                    setFormEventType(e.target.value as HrAttendanceEventType)
                  }
                  className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                >
                  {EVENT_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Automatic Art. 130 & DSR Warning on Unjustified Absence */}
              {unjustifiedImpactPreview && (
                <div
                  className={`p-3 rounded-xl border text-[11px] leading-relaxed ${
                    unjustifiedImpactPreview.reducesVacationTier
                      ? 'bg-rose-500/15 border-rose-500/40 text-rose-800 dark:text-rose-200'
                      : 'bg-amber-500/15 border-amber-500/35 text-amber-800 dark:text-amber-200'
                  }`}
                >
                  <div className="font-extrabold flex items-center gap-1.5">
                    <AlertTriangle size={14} className="shrink-0" />
                    <span>
                      Alerta Trabalhista Automático (Art. 130 CLT & Lei 605/49):
                    </span>
                  </div>
                  <p className="mt-1">
                    Esta será a <strong>{unjustifiedImpactPreview.nextCount}ª falta injustificada</strong>{' '}
                    registrada para <strong>{unjustifiedImpactPreview.collaboratorName}</strong>.
                    {unjustifiedImpactPreview.reducesVacationTier ? (
                      <>
                        {' '}
                        <strong>ATENÇÃO:</strong> este lançamento reduz o direito de férias de{' '}
                        <strong>{unjustifiedImpactPreview.daysBefore} dias</strong> para{' '}
                        <strong>{unjustifiedImpactPreview.daysAfter} dias</strong>!
                      </>
                    ) : (
                      <>
                        {' '}
                        Direito atual de férias permanece em{' '}
                        <strong>{unjustifiedImpactPreview.daysAfter} dias</strong> (acima de 5 faltas reduz para 24d).
                      </>
                    )}{' '}
                    Além do dia não trabalhado, autoriza o desconto do DSR da semana seguinte.
                  </p>
                </div>
              )}

              {selectedEventSpec.needsClockTime && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Horário da Marcação
                    </label>
                    <input
                      type="time"
                      value={formClockTime}
                      onChange={(e) => setFormClockTime(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                    />
                  </div>
                  {formEventType === 'manual_adjustment' && (
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                        Variação / Atraso (min)
                      </label>
                      <input
                        type="number"
                        step="1"
                        value={formMinutesDelta}
                        onChange={(e) =>
                          setFormMinutesDelta(Number(e.target.value) || 0)
                        }
                        placeholder="Ex.: -25 ou +30"
                        className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                  Justificativa / CID / Observação Operacional
                </label>
                <input
                  type="text"
                  value={formJustification}
                  onChange={(e) => setFormJustification(e.target.value)}
                  placeholder="Ex.: Atestado 2 dias UPA / Falta sem aviso prévio / Esquecimento batida..."
                  className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                  Link ou Protocolo do Atestado / Comprovante (opcional)
                </label>
                <input
                  type="text"
                  value={formAttachmentUrl}
                  onChange={(e) => setFormAttachmentUrl(e.target.value)}
                  placeholder="URL ou código interno do documento arquivado..."
                  className="w-full px-3 py-2 rounded-xl text-xs bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                />
              </div>

              <button
                type="submit"
                disabled={savingEvent || !formProfileId}
                className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold shadow-md flex items-center justify-center gap-2 transition"
              >
                <Save size={15} />
                {savingEvent
                  ? 'Gravando...'
                  : editingEventId
                    ? 'Salvar Alterações da Ocorrência'
                    : 'Registrar Ocorrência no Espelho'}
              </button>
            </form>

            {/* Right Table: Filterable Attendance Events Log */}
            <div className="xl:col-span-7 space-y-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={filterProfileId}
                  onChange={(e) => setFilterProfileId(e.target.value)}
                  className="px-3 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                >
                  <option value="all">Todos os Colaboradores</option>
                  {visibleCollaborators.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {isTerminatedCollaborator(c) ? ' [Desligado]' : ''}
                    </option>
                  ))}
                </select>

                <select
                  value={filterEventType}
                  onChange={(e) => setFilterEventType(e.target.value)}
                  className="px-3 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                >
                  <option value="all">Todos os Tipos</option>
                  {EVENT_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.shortBadge}
                    </option>
                  ))}
                </select>

                <div className="flex items-center gap-1.5 text-xs">
                  <input
                    type="date"
                    value={filterStartDate}
                    onChange={(e) => setFilterStartDate(e.target.value)}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                  />
                  <span className="text-slate-400">até</span>
                  <input
                    type="date"
                    value={filterEndDate}
                    onChange={(e) => setFilterEndDate(e.target.value)}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                  />
                </div>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#182229] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/10">
                      <th className="py-3 px-3.5 font-bold">Data</th>
                      <th className="py-3 px-3.5 font-bold">Colaborador</th>
                      <th className="py-3 px-3.5 font-bold">Ocorrência</th>
                      <th className="py-3 px-3.5 font-bold">Justificativa / Origem</th>
                      <th className="py-3 px-3.5 font-bold text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-white/5">
                    {filteredEvents.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="py-10 text-center text-slate-400 font-medium"
                        >
                          Nenhuma ocorrência registrada para o período e filtros selecionados.
                        </td>
                      </tr>
                    ) : (
                      filteredEvents.map((ev) => {
                        const spec =
                          EVENT_TYPE_OPTIONS.find((o) => o.value === ev.eventType) ||
                          EVENT_TYPE_OPTIONS[0];
                        const evCollab = ev.profileId
                          ? collaboratorsById.get(ev.profileId)
                          : undefined;
                        const collabName =
                          ev.collaboratorName ||
                          evCollab?.name ||
                          'Colaborador';
                        const isEvTerminated = Boolean(
                          evCollab && isTerminatedCollaborator(evCollab)
                        );
                        const timeLabel = formatClockTimeFromIso(ev.punchedAt);

                        return (
                          <tr
                            key={ev.id}
                            className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]"
                          >
                            <td className="py-3 px-3.5 whitespace-nowrap">
                              <div className="font-bold">{formatDateBr(ev.workDate)}</div>
                              {timeLabel && (
                                <div className="text-[11px] text-slate-400 font-mono">
                                  {timeLabel}
                                </div>
                              )}
                            </td>

                            <td className="py-3 px-3.5">
                              <div className="flex flex-wrap items-center gap-1.5 font-bold">
                                <span>{collabName}</span>
                                {isEvTerminated && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                                    Desligado
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="py-3 px-3.5">
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border ${spec.badgeClasses}`}
                              >
                                {spec.shortBadge}
                              </span>
                              {ev.status === 'pending_approval' && (
                                <span className="ml-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-600">
                                  Pendente
                                </span>
                              )}
                            </td>

                            <td className="py-3 px-3.5">
                              <div className="text-slate-700 dark:text-slate-200 line-clamp-1">
                                {ev.justification || '—'}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                {SOURCE_LABELS[ev.source] || ev.source}
                                {ev.attachmentUrl ? ` • Doc: ${ev.attachmentUrl}` : ''}
                              </div>
                            </td>

                            <td className="py-3 px-3.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleEditEvent(ev)}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-500 hover:bg-indigo-500/10"
                                  title="Editar ocorrência"
                                >
                                  <Edit3 size={14} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteEvent(ev)}
                                  disabled={savingEvent}
                                  className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10"
                                  title="Excluir ocorrência"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>

        {/* ===================================================================
            SECTION 2 — HUB DE INTEGRAÇÃO API DE PONTO ELETRÔNICO EM TEMPO REAL
           =================================================================== */}
        <section className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-6">
          {/* Architectural Readiness Banner */}
          <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-indigo-600/15 via-sky-600/10 to-emerald-500/10 border border-indigo-500/30 flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5 max-w-4xl">
              <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 mt-0.5">
                <Activity size={20} />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base sm:text-lg font-extrabold">
                    2. Hub de Integração API de Ponto Eletrônico em Tempo Real
                  </h2>
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 border border-indigo-500/40">
                    Arquitetura Pronta & Pré-Cabeada
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  A camada de telemetria de ponto em tempo real (<strong>Pontualidade, Atrasos, Horas Extras Reais vs. Contratuais 42h/5x2, Banco de Horas, Faltas e Atestados</strong>) já está estruturada no banco (<code className="font-mono text-[11px]">hr_timeclock_configs</code> + <code className="font-mono text-[11px]">hr_attendance_events</code>). Assim que as credenciais da API ou coletor REP-P/AFD forem conectadas abaixo, as batidas fluem diretamente para a Folha 42h e para a Escala 5x2.
                </p>
              </div>
            </div>

            <div className="text-right text-xs">
              <div className="font-bold text-slate-500 dark:text-slate-400">
                Última Sincronização API
              </div>
              <div className="font-extrabold text-indigo-600 dark:text-indigo-300 mt-0.5">
                {cfgLastSyncAt
                  ? new Date(cfgLastSyncAt).toLocaleString('pt-BR')
                  : 'Aguardando credenciais API'}
              </div>
            </div>
          </div>

          {/* Provider Cards Grid */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Selecione o Provedor / Coletor de Ponto do Estabelecimento
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {PROVIDER_CATALOG.map((prov) => {
                const isSelected = cfgProvider === prov.key;
                return (
                  <button
                    key={prov.key}
                    type="button"
                    onClick={() => setCfgProvider(prov.key)}
                    className={`p-4 rounded-2xl border text-left transition-all flex flex-col justify-between gap-2.5 ${
                      isSelected
                        ? 'bg-indigo-600/10 border-indigo-500 ring-1 ring-indigo-500/40 shadow-sm'
                        : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 hover:border-indigo-500/40'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200/80 dark:bg-white/10 text-slate-700 dark:text-slate-200">
                          {prov.badge}
                        </span>
                        {isSelected && (
                          <BadgeCheck size={16} className="text-indigo-500 shrink-0" />
                        )}
                      </div>
                      <div className="text-sm font-extrabold mt-2">{prov.title}</div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                        {prov.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Configuration Parameters & Collaborator Readiness Grid */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            {/* Left: Tolerance Art. 58 §1º, Banco de Horas & API Credentials */}
            <div className="xl:col-span-5 p-4 sm:p-5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 space-y-4">
              <div>
                <h3 className="text-sm font-extrabold">
                  Parâmetros CLT (Art. 58 §1º), Banco de Horas & Credenciais
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Art. 58 §1º CLT: variações de horário no registro de ponto não excedentes de 5 minutos, observado o limite máximo de 10 minutos diários, não são descontadas nem computadas como jornada extraordinária.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                    Tolerância por Batida (min)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="30"
                    value={cfgTolerancePunch}
                    onChange={(e) => setCfgTolerancePunch(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                    Limite Diário Art. 58 §1º (min)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="60"
                    value={cfgToleranceDaily}
                    onChange={(e) => setCfgToleranceDaily(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                  />
                </div>
              </div>

              {/* Toggles */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <label className="p-2.5 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 flex items-center gap-2 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={cfgEnabled}
                    onChange={(e) => setCfgEnabled(e.target.checked)}
                  />
                  <Wifi size={14} className="text-emerald-500 shrink-0" />
                  <span>Conector de Ponto Ativo</span>
                </label>

                <label className="p-2.5 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 flex items-center gap-2 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={cfgOvertimeBank}
                    onChange={(e) => setCfgOvertimeBank(e.target.checked)}
                  />
                  <Clock size={14} className="text-indigo-500 shrink-0" />
                  <span>Banco de Horas (Art. 59)</span>
                </label>

                <label className="p-2.5 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 flex items-center gap-2 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={cfgAllowTotemPin}
                    onChange={(e) => setCfgAllowTotemPin(e.target.checked)}
                  />
                  <Key size={14} className="text-amber-500 shrink-0" />
                  <span>Batida via PIN no Totem</span>
                </label>

                <label className="p-2.5 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 flex items-center gap-2 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={cfgAllowMobileWeb}
                    onChange={(e) => setCfgAllowMobileWeb(e.target.checked)}
                  />
                  <Smartphone size={14} className="text-sky-500 shrink-0" />
                  <span>Ponto Web / Mobile</span>
                </label>

                <label className="p-2.5 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 flex items-center gap-2 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={cfgRequireGeo}
                    onChange={(e) => setCfgRequireGeo(e.target.checked)}
                  />
                  <MapPin size={14} className="text-rose-500 shrink-0" />
                  <span>Exigir Raio GPS da Unidade</span>
                </label>

                <label className="p-2.5 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 flex items-center gap-2 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={cfgRequireSelfie}
                    onChange={(e) => setCfgRequireSelfie(e.target.checked)}
                  />
                  <Camera size={14} className="text-purple-500 shrink-0" />
                  <span>Exigir Foto Selfie</span>
                </label>
              </div>

              {/* API Endpoint, Token & Device Serials */}
              <div className="space-y-3 pt-1">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                    URL Base da API / Endpoint Webhook do Provedor
                  </label>
                  <div className="relative">
                    <Link2
                      size={14}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      type="text"
                      value={cfgApiBaseUrl}
                      onChange={(e) => setCfgApiBaseUrl(e.target.value)}
                      placeholder="https://api.provedorponto.com.br/v2/punches"
                      className="w-full pl-8 pr-3 py-2 rounded-xl text-xs bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                    Identificador / Hint de Token API
                  </label>
                  <div className="relative">
                    <Key
                      size={14}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      type="password"
                      value={cfgApiTokenHint}
                      onChange={(e) => setCfgApiTokenHint(e.target.value)}
                      placeholder="Bearer / API Key do sistema de ponto..."
                      className="w-full pl-8 pr-3 py-2 rounded-xl text-xs bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                    Seriais dos Relógios REP / Coletores (separados por vírgula)
                  </label>
                  <div className="relative">
                    <Server
                      size={14}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      type="text"
                      value={cfgDeviceSerialsText}
                      onChange={(e) => setCfgDeviceSerialsText(e.target.value)}
                      placeholder="Ex.: 00014003750012345, REP-SALAO-01"
                      className="w-full pl-8 pr-3 py-2 rounded-xl text-xs bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                    />
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleSaveTimeclockConfig()}
                disabled={savingConfig}
                className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold shadow-md flex items-center justify-center gap-2 transition"
              >
                <Save size={15} />
                {savingConfig
                  ? 'Salvando Configuração...'
                  : 'Salvar Parâmetros & Conector de Ponto'}
              </button>
            </div>

            {/* Right: Collaborator PIS / Matrícula / ID Ponto Readiness Table */}
            <div className="xl:col-span-7 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-extrabold">
                    Prontidão de Identificadores de Ponto por Colaborador (PIS / Matrícula / ID Ponto)
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {mappedIdentifiersCount} de{' '}
                    {showTerminated ? visibleCollaborators.length : activeCollaborators.length}{' '}
                    colaborador(es) já possuem PIS/PASEP ou ID de Ponto mapeado para conciliação automática AFD/API.
                  </p>
                </div>

                <div className="relative min-w-[210px]">
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                  />
                  <input
                    type="text"
                    value={readinessSearch}
                    onChange={(e) => setReadinessSearch(e.target.value)}
                    placeholder="Buscar colaborador ou PIS..."
                    className="w-full pl-8 pr-3 py-1.5 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                  />
                </div>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#182229] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/10">
                      <th className="py-3 px-3.5 font-bold">Colaborador</th>
                      <th className="py-3 px-3.5 font-bold">CPF</th>
                      <th className="py-3 px-3.5 font-bold">PIS / PASEP</th>
                      <th className="py-3 px-3.5 font-bold">ID Ponto / eSocial</th>
                      <th className="py-3 px-3.5 font-bold">PIN Totem</th>
                      <th className="py-3 px-3.5 font-bold text-right">Status Vínculo</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-white/5">
                    {collaboratorReadinessRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="py-8 text-center text-slate-400 font-medium"
                        >
                          Nenhum colaborador ativo listado.
                        </td>
                      </tr>
                    ) : (
                      collaboratorReadinessRows.map((row) => {
                        const c = row.collaborator;
                        return (
                          <tr
                            key={c.id}
                            className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]"
                          >
                            <td className="py-2.5 px-3.5">
                              <div className="flex flex-wrap items-center gap-1.5 font-bold">
                                <span>{c.name}</span>
                                {row.isTerminated && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                                    Desligado
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {c.cargoName || c.role || 'Colaborador'}
                                {c.slotCode ? ` • Posto #${c.slotCode}` : ''}
                              </div>
                            </td>

                            <td className="py-2.5 px-3.5 font-mono text-[11px]">
                              {row.hasCpf ? (
                                maskCpf(c.cpf)
                              ) : (
                                <span className="text-amber-500 font-sans font-semibold">
                                  Pendente
                                </span>
                              )}
                            </td>

                            <td className="py-2.5 px-3.5 font-mono text-[11px]">
                              {c.pisPasep ? (
                                c.pisPasep
                              ) : (
                                <span className="text-amber-500 font-sans font-semibold">
                                  Não informado
                                </span>
                              )}
                            </td>

                            <td className="py-2.5 px-3.5 font-mono text-[11px]">
                              {c.timeclockEmployeeId || c.esocialMatricula || (
                                <span className="text-slate-400 font-sans">—</span>
                              )}
                            </td>

                            <td className="py-2.5 px-3.5 font-mono text-[11px]">
                              {row.hasTotemPin ? (
                                <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold">
                                  ••••• Ativo
                                </span>
                              ) : (
                                <span className="text-slate-400 font-sans">Sem PIN</span>
                              )}
                            </td>

                            <td className="py-2.5 px-3.5 text-right">
                              {row.isReadyForAfdOrApi ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                                  <CheckCircle2 size={12} />
                                  Mapeado p/ API
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigate(
                                      `/rh/colaboradores?profileId=${encodeURIComponent(c.id)}`
                                    )
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 transition"
                                >
                                  Mapear PIS/ID em 360º
                                  <ArrowUpRight size={12} />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
