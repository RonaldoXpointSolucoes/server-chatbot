import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  useNavigate,
  useLocation,
  useSearchParams,
  useOutletContext
} from 'react-router-dom';
import {
  Users,
  GitBranch,
  Calendar,
  Building2,
  Settings,
  ScrollText,
  Sliders,
  RefreshCw,
  Download,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Clock,
  Menu,
  X,
  Check
} from 'lucide-react';
import { useChatStore } from '../../store/chatStore';
import type {
  ChecklistTemplateRef,
  MonthlyWorkforceSchedule,
  SectorOperatingWindow,
  WorkScaleRegime,
  WorkforceSlot
} from '../../types/hrWorkforce';
import {
  buildWorkforceRoadmapSummary,
  createEmptyMonthSchedule
} from '../../utils/hrWorkforceEngine.mjs';
import {
  createSectorForUnit,
  deleteWorkforceSlot,
  fetchMonthlySchedule,
  fetchTenantHrWorkspace,
  hireCollaboratorIntoVacancy,
  importExistingCollaboratorsToSlots,
  resetMonthlySchedule,
  saveMonthlySchedule,
  upsertSectorOperatingHours,
  upsertTenantHrSettings,
  upsertWorkforceSlot,
  type TenantHrWorkspaceData,
  type UpsertTenantHrSettingsPatch
} from '../../services/hrWorkforceService';
import {
  HrEstablishmentOnboardingModal,
  HrHireVacancyModal,
  HrMonthlyScheduleTab,
  HrRoadmapMindMapTab,
  HrSectorHoursModal,
  HrSlotEditorModal,
  HrWorkforceRosterTab,
  computeEstablishmentReadinessDiagnostics,
  type HrCreateSectorPayload,
  type HrHireVacancyPayload,
  type HrSectorOperatingHoursPatch,
  type HrSlotUpsertPayload
} from '../../components/checklist/hr';
import { RhModuleHeaderNav } from '../../components/rh/RhModuleHeaderNav';

type HrPlannerTabKey = 'quadro' | 'mapa' | 'escala';

interface ToastBanner {
  id: number;
  type: 'success' | 'error' | 'info';
  message: string;
}

const toEngineArray = <T extends object>(
  items: T[]
): Array<Partial<T> & Record<string, unknown>> =>
  items as unknown as Array<Partial<T> & Record<string, unknown>>;

function getCurrentYearMonthISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export default function ChecklistHrPlanner() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const outletCtx = (useOutletContext() as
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
  const tenantName = tenantInfo?.name || 'Operação SaaS';

  // Sync active tab with URL (?tab=quadro|mapa|escala or /checklist/escala legacy shortcut)
  const resolvedTabFromUrl = useMemo<HrPlannerTabKey>(() => {
    const raw = (searchParams.get('tab') || '').toLowerCase();
    if (raw === 'quadro' || raw === 'mapa' || raw === 'escala') {
      return raw;
    }
    if (location.pathname.endsWith('/checklist/escala')) {
      return 'escala';
    }
    return 'quadro';
  }, [searchParams, location.pathname]);

  const [activeTab, setActiveTab] = useState<HrPlannerTabKey>(resolvedTabFromUrl);

  useEffect(() => {
    setActiveTab(resolvedTabFromUrl);
  }, [resolvedTabFromUrl]);

  const handleSelectTab = (nextTab: HrPlannerTabKey) => {
    setActiveTab(nextTab);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', nextTab);
    setSearchParams(nextParams, { replace: true });
  };

  // Workspace & Schedule State
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<TenantHrWorkspaceData | null>(null);
  const [yearMonth, setYearMonth] = useState<string>(getCurrentYearMonthISO);
  const [schedule, setSchedule] = useState<MonthlyWorkforceSchedule>(() =>
    createEmptyMonthSchedule({
      tenantId: activeTenantId || 'tenant-default',
      yearMonth: getCurrentYearMonthISO(),
      slots: []
    })
  );
  const [hasUnsavedScheduleChanges, setHasUnsavedScheduleChanges] = useState(false);

  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [loadingSchedule, setLoadingSchedule] = useState(false);
  const [savingAction, setSavingAction] = useState(false);
  const [importingCollabs, setImportingCollabs] = useState(false);
  const [toast, setToast] = useState<ToastBanner | null>(null);

  // Modals & Popovers State
  const [slotModalOpen, setSlotModalOpen] = useState(false);
  const [editingSlot, setEditingSlot] = useState<Partial<WorkforceSlot> | null>(null);
  const [hireTargetSlot, setHireTargetSlot] = useState<WorkforceSlot | null>(null);
  const [sectorHoursModalOpen, setSectorHoursModalOpen] = useState(false);
  const [showDefaultsPopover, setShowDefaultsPopover] = useState(false);
  const [onboardingModalManualOpen, setOnboardingModalManualOpen] = useState(false);
  const [onboardingDismissedForTenant, setOnboardingDismissedForTenant] = useState<
    Record<string, boolean>
  >({});

  const isParametrizacaoRoute =
    location.pathname.startsWith('/rh/configuracoes') ||
    searchParams.get('tab') === 'configuracoes' ||
    searchParams.get('tab') === 'parametrizacao';

  // Tenant HR Defaults draft state (Dec/2026 EC 141/2026: 42h / 504m / div 210)
  const [draftDefaultRegime, setDraftDefaultRegime] = useState<WorkScaleRegime>('5x2');
  const [draftLegalWeeklyHours, setDraftLegalWeeklyHours] = useState<number>(42);
  const [draftMonthlyDivisor, setDraftMonthlyDivisor] = useState<number>(210);
  const [draftDefaultBreakMins, setDraftDefaultBreakMins] = useState<number>(60);

  const showToast = useCallback(
    (type: ToastBanner['type'], message: string) => {
      const id = Date.now();
      setToast({ id, type, message });
      setTimeout(() => {
        setToast((curr) => (curr?.id === id ? null : curr));
      }, 5500);
    },
    []
  );

  // Reset unit filter when active tenant switches
  useEffect(() => {
    setSelectedUnitId(null);
    setHasUnsavedScheduleChanges(false);
  }, [activeTenantId]);

  // Browser unload guard when monthly schedule has unsaved edits
  useEffect(() => {
    if (!hasUnsavedScheduleChanges) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedScheduleChanges]);

  const loadWorkspaceAndSchedule = useCallback(
    async (targetUnitOverride?: string | null, targetMonthOverride?: string) => {
      if (!activeTenantId) {
        setLoadingWorkspace(false);
        return;
      }
      setLoadingWorkspace(true);
      try {
        const unitToLoad =
          targetUnitOverride !== undefined ? targetUnitOverride : selectedUnitId;
        const ws = await fetchTenantHrWorkspace(activeTenantId, unitToLoad);
        setWorkspace(ws);
        if (ws.activeUnitId && unitToLoad === null) {
          setSelectedUnitId(ws.activeUnitId);
        }

        // Sync defaults popover values
        setDraftDefaultRegime(ws.settings.defaultScaleRegime || '5x2');
        setDraftLegalWeeklyHours(ws.settings.legalWeeklyHours || 42);
        setDraftMonthlyDivisor(ws.settings.monthlyDivisor || 210);
        setDraftDefaultBreakMins(ws.settings.defaultBreakMinutes ?? 60);

        const ym = targetMonthOverride || yearMonth;
        const sched = await fetchMonthlySchedule(
          activeTenantId,
          ws.activeUnitId,
          ym,
          ws.slots
        );
        setSchedule(sched);
        setHasUnsavedScheduleChanges(false);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('error', `Falha ao carregar ambiente de RH & Escala: ${msg}`);
      } finally {
        setLoadingWorkspace(false);
      }
    },
    [activeTenantId, selectedUnitId, yearMonth, showToast]
  );

  useEffect(() => {
    loadWorkspaceAndSchedule();
  }, [activeTenantId]); // eslint-disable-line react-hooks/exhaustive-deps

  const effectiveUnitId = workspace?.activeUnitId ?? selectedUnitId ?? null;
  const slots: WorkforceSlot[] = workspace?.slots || [];
  const sectorOperatingHours: SectorOperatingWindow[] =
    workspace?.sectorOperatingHours || [];
  const checklistTemplates: ChecklistTemplateRef[] =
    workspace?.checklistTemplates || [];

  const roadmapSummary = useMemo(
    () =>
      buildWorkforceRoadmapSummary({
        tenantId: activeTenantId || null,
        slots: toEngineArray(slots),
        sectorOperatingHours: toEngineArray(sectorOperatingHours),
        checklistTemplates: toEngineArray(checklistTemplates),
        closedWeekdays: workspace?.settings.closedWeekdays,
        fixedDsrWeekday: workspace?.settings.fixedDsrWeekday
      }),
    [
      activeTenantId,
      slots,
      sectorOperatingHours,
      checklistTemplates,
      workspace?.settings.closedWeekdays,
      workspace?.settings.fixedDsrWeekday
    ]
  );

  const readinessDiagnostics = useMemo(() => {
    if (!workspace) return null;
    return computeEstablishmentReadinessDiagnostics({
      settings: workspace.settings,
      sectors: workspace.sectors,
      slots: workspace.slots,
      collaborators: workspace.collaborators
    });
  }, [workspace]);

  const isOnboardingUnconfirmed = Boolean(
    !loadingWorkspace && workspace && !workspace.settings.onboardingCompleted
  );
  const isDismissedThisSession = Boolean(
    activeTenantId && onboardingDismissedForTenant[activeTenantId]
  );
  const shouldOpenOnboardingModal =
    !isParametrizacaoRoute &&
    Boolean(
      workspace &&
        (onboardingModalManualOpen || (isOnboardingUnconfirmed && !isDismissedThisSession))
    );

  const handleUnitChange = async (nextUnitId: string) => {
    if (
      hasUnsavedScheduleChanges &&
      !window.confirm(
        'Existem alterações não salvas na escala mensal atual. Deseja trocar de unidade e descartar o rascunho não salvo?'
      )
    ) {
      return;
    }
    const cleanUnit = nextUnitId || null;
    setSelectedUnitId(cleanUnit);
    await loadWorkspaceAndSchedule(cleanUnit, yearMonth);
  };

  const handleYearMonthChange = async (nextYM: string) => {
    if (!nextYM || nextYM === yearMonth) return;
    if (
      hasUnsavedScheduleChanges &&
      !window.confirm(
        'Existem alterações não salvas na escala deste mês. Deseja mudar de competência mesmo assim?'
      )
    ) {
      return;
    }
    setYearMonth(nextYM);
    if (!activeTenantId) return;
    setLoadingSchedule(true);
    try {
      const sched = await fetchMonthlySchedule(
        activeTenantId,
        effectiveUnitId,
        nextYM,
        slots
      );
      setSchedule(sched);
      setHasUnsavedScheduleChanges(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao carregar competência ${nextYM}: ${msg}`);
    } finally {
      setLoadingSchedule(false);
    }
  };

  // CRUD Handlers
  const handleSaveTenantDefaults = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTenantId) return;
    setSavingAction(true);
    try {
      const legalDailyMinutes =
        draftDefaultRegime === '5x2'
          ? Math.round((draftLegalWeeklyHours * 60) / 5)
          : draftDefaultRegime === '6x1'
            ? Math.round((draftLegalWeeklyHours * 60) / 6)
            : 660;
      await upsertTenantHrSettings(activeTenantId, effectiveUnitId, {
        defaultScaleRegime: draftDefaultRegime,
        legalWeeklyHours: draftLegalWeeklyHours,
        legalDailyMinutes,
        monthlyDivisor: draftMonthlyDivisor,
        defaultBreakMinutes: draftDefaultBreakMins
      });
      setShowDefaultsPopover(false);
      showToast('success', 'Parâmetros padrão CLT/Escala da empresa atualizados!');
      await loadWorkspaceAndSchedule(effectiveUnitId, yearMonth);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Falha ao salvar parâmetros padrão: ${msg}`);
    } finally {
      setSavingAction(false);
    }
  };

  const handleImportExistingCollaborators = async () => {
    if (!activeTenantId) return;
    setImportingCollabs(true);
    try {
      const res = await importExistingCollaboratorsToSlots(
        activeTenantId,
        effectiveUnitId
      );
      showToast(
        'success',
        res.importedCount > 0
          ? `${res.importedCount} colaborador(es) importado(s) para o quadro preservando PINs e acessos!`
          : 'Todos os colaboradores ativos já estão mapeados no quadro operacional.'
      );
      await loadWorkspaceAndSchedule(effectiveUnitId, yearMonth);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao importar colaboradores: ${msg}`);
    } finally {
      setImportingCollabs(false);
    }
  };

  const handleSaveAndConfirmOnboarding = async (
    patch: UpsertTenantHrSettingsPatch
  ) => {
    if (!activeTenantId) return;
    setSavingAction(true);
    try {
      await upsertTenantHrSettings(activeTenantId, effectiveUnitId, {
        ...patch,
        onboardingCompleted: true
      });
      setOnboardingModalManualOpen(false);
      setOnboardingDismissedForTenant((prev) => ({
        ...prev,
        [activeTenantId]: true
      }));
      showToast(
        'success',
        'Parametrização do estabelecimento confirmada e salva com sucesso!'
      );
      await loadWorkspaceAndSchedule(effectiveUnitId, yearMonth);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Falha ao salvar parametrização de RH: ${msg}`);
    } finally {
      setSavingAction(false);
    }
  };

  const handleReviewOnboardingLater = () => {
    setOnboardingModalManualOpen(false);
    if (activeTenantId) {
      setOnboardingDismissedForTenant((prev) => ({
        ...prev,
        [activeTenantId]: true
      }));
    }
  };

  const handleOpenAddSlot = (presetSectorId?: string, presetSectorName?: string) => {
    const settings = workspace?.settings;
    setEditingSlot({
      unitId: effectiveUnitId,
      sectorId: presetSectorId || workspace?.sectors[0]?.id || '',
      sectorName: presetSectorName || workspace?.sectors[0]?.name || 'GERAL',
      status: 'open_vacancy',
      urgency: 'urgent',
      regime: settings?.defaultScaleRegime || '5x2',
      weeklyLegalHours: settings?.legalWeeklyHours || 42,
      legalDailyMinutes: settings?.legalDailyMinutes || 504,
      monthlyDivisor: settings?.monthlyDivisor || 210,
      breakMinutes: settings?.defaultBreakMinutes ?? 60,
      contractualStartTime: '11:00',
      contractualEndTime: '23:00'
    });
    setSlotModalOpen(true);
  };

  const handleOpenEditSlot = (slot: WorkforceSlot) => {
    setEditingSlot(slot);
    setSlotModalOpen(true);
  };

  const handleSaveSlot = async (payload: HrSlotUpsertPayload) => {
    if (!activeTenantId) return;
    setSavingAction(true);
    try {
      await upsertWorkforceSlot(activeTenantId, {
        id: payload.id,
        unitId: payload.unitId ?? effectiveUnitId,
        sectorId: payload.sectorId,
        cargoId: payload.cargoId,
        roleTitle: payload.roleTitle,
        title: payload.roleTitle,
        slotCode: payload.slotCode,
        slotNumber: payload.slotNumber,
        status: payload.status,
        vacancyUrgency: payload.urgency,
        profileId: payload.profileId,
        collaboratorName: payload.collaboratorName,
        collaboratorPhone: payload.collaboratorPhone,
        collaboratorEmail: payload.collaboratorEmail,
        collaboratorPin: payload.collaboratorPin,
        scaleRegime: payload.regime,
        legalWeeklyHours: payload.weeklyLegalHours,
        legalDailyMinutes: payload.legalDailyMinutes,
        legalStartTime: payload.legalStartTime,
        legalEndTime: payload.legalEndTime,
        contractualStartTime: payload.contractualStartTime,
        contractualEndTime: payload.contractualEndTime,
        breakMinutes: payload.breakMinutes,
        breaks: payload.breaks,
        workDays: payload.workDays,
        baseSalary: payload.baseSalary,
        monthlyDivisor: payload.monthlyDivisor,
        overtimeRateWeekday: payload.overtimeRateWeekday,
        overtimeRateHoliday: payload.overtimeRateHoliday,
        estimatedDsrPercent: payload.estimatedDsrPercent,
        isLeadership: payload.isLeadership,
        criticalRoleGroup: payload.criticalRoleGroup,
        checklistIds: payload.checklistIds,
        reliefPartnerSlotIds: payload.reliefPartnerSlotIds,
        notes: payload.notes
      });
      setSlotModalOpen(false);
      setEditingSlot(null);
      showToast(
        'success',
        payload.id
          ? `Posto #${payload.slotCode} atualizado com sucesso!`
          : `Novo posto #${payload.slotCode} (${payload.roleTitle}) adicionado ao quadro!`
      );
      await loadWorkspaceAndSchedule(effectiveUnitId, yearMonth);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao salvar posto operacional: ${msg}`);
    } finally {
      setSavingAction(false);
    }
  };

  const handleDeleteSlot = async (slotId: string) => {
    if (!activeTenantId) return;
    if (
      !window.confirm(
        'Deseja remover este posto do quadro operacional? (O cadastro de usuário e PIN do colaborador original NÃO serão apagados).'
      )
    ) {
      return;
    }
    setSavingAction(true);
    try {
      await deleteWorkforceSlot(activeTenantId, slotId);
      setSlotModalOpen(false);
      setEditingSlot(null);
      showToast('info', 'Posto removido do quadro operacional.');
      await loadWorkspaceAndSchedule(effectiveUnitId, yearMonth);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao remover posto: ${msg}`);
    } finally {
      setSavingAction(false);
    }
  };

  const handleQuickSaveSalary = async (slot: WorkforceSlot, newBaseSalary: number) => {
    if (!activeTenantId) return;
    try {
      await upsertWorkforceSlot(activeTenantId, {
        id: slot.id,
        unitId: slot.unitId ?? effectiveUnitId,
        sectorId: slot.sectorId,
        cargoId: slot.cargoId,
        roleTitle: slot.roleTitle,
        slotCode: slot.slotCode,
        slotNumber: slot.slotNumber,
        status: slot.status,
        vacancyUrgency: slot.urgency,
        profileId: slot.profileId,
        scaleRegime: slot.regime,
        legalWeeklyHours: slot.weeklyLegalHours,
        legalDailyMinutes: slot.legalDailyMinutes,
        contractualStartTime: slot.contractualStartTime,
        contractualEndTime: slot.contractualEndTime,
        breakMinutes: slot.breakMinutes,
        breaks: slot.breaks,
        baseSalary: newBaseSalary,
        monthlyDivisor: slot.monthlyDivisor,
        overtimeRateWeekday: slot.overtimeRateWeekday,
        overtimeRateHoliday: slot.overtimeRateHoliday,
        estimatedDsrPercent: slot.estimatedDsrPercent,
        checklistIds: slot.checklistIds,
        reliefPartnerSlotIds: slot.reliefPartnerSlotIds,
        isLeadership: slot.isLeadership,
        criticalRoleGroup: slot.criticalRoleGroup,
        notes: slot.notes
      });
      showToast('success', `Salário base de #${slot.slotCode} (${slot.roleTitle}) atualizado!`);
      await loadWorkspaceAndSchedule(effectiveUnitId, yearMonth);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao atualizar salário: ${msg}`);
    }
  };

  const handleConfirmHireVacancy = async (payload: HrHireVacancyPayload) => {
    if (!activeTenantId) return;
    setSavingAction(true);
    try {
      const res = await hireCollaboratorIntoVacancy(activeTenantId, {
        slotId: payload.slotId,
        existingProfileId:
          payload.mode === 'existing' ? payload.existingProfileId || null : null,
        newCollaborator:
          payload.mode === 'new' && payload.newCollaborator
            ? {
                name: payload.newCollaborator.name,
                phone: payload.newCollaborator.phone || null,
                email: payload.newCollaborator.email || null,
                pin: payload.newCollaborator.pin || null
              }
            : null,
        baseSalary: payload.baseSalary
      });
      setHireTargetSlot(null);
      showToast(
        'success',
        `Contratação concluída! ${res.collaborator.name} assumiu o posto #${res.slot.slotCode} (${res.slot.roleTitle})${res.collaborator.pin ? ` • PIN Totem: ${res.collaborator.pin}` : ''}.`
      );
      await loadWorkspaceAndSchedule(effectiveUnitId, yearMonth);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao efetivar contratação na vaga: ${msg}`);
    } finally {
      setSavingAction(false);
    }
  };

  const handleSaveSectorHours = async (patch: HrSectorOperatingHoursPatch) => {
    if (!activeTenantId) return;
    setSavingAction(true);
    try {
      await upsertSectorOperatingHours(activeTenantId, patch.sectorId, {
        name: patch.name,
        openTime: patch.openTime,
        closeTime: patch.closeTime,
        operatingDays: patch.operatingDays,
        minActiveHeadcount: patch.minActiveHeadcount
      });
      showToast('success', `Horário operacional do setor ${patch.name || ''} salvo!`);
      await loadWorkspaceAndSchedule(effectiveUnitId, yearMonth);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao salvar horários do setor: ${msg}`);
    } finally {
      setSavingAction(false);
    }
  };

  const handleCreateSector = async (payload: HrCreateSectorPayload) => {
    if (!activeTenantId) return;
    const targetUnit = effectiveUnitId || workspace?.units[0]?.id || '';
    if (!targetUnit) {
      showToast('error', 'Cadastre uma Unidade em Configurações antes de criar setores.');
      return;
    }
    setSavingAction(true);
    try {
      await createSectorForUnit(activeTenantId, targetUnit, {
        name: payload.name,
        description: payload.description || '',
        openTime: payload.openTime,
        closeTime: payload.closeTime,
        operatingDays: payload.operatingDays,
        minActiveHeadcount: payload.minActiveHeadcount
      });
      showToast('success', `Novo setor "${payload.name}" criado com sucesso!`);
      await loadWorkspaceAndSchedule(effectiveUnitId, yearMonth);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao criar setor: ${msg}`);
    } finally {
      setSavingAction(false);
    }
  };

  // Monthly Schedule Persistence Handlers
  const handleScheduleChange = (nextSchedule: MonthlyWorkforceSchedule) => {
    setSchedule(nextSchedule);
    setHasUnsavedScheduleChanges(true);
  };

  const handleSaveSchedule = async (nextSchedule: MonthlyWorkforceSchedule) => {
    if (!activeTenantId) return;
    setSavingAction(true);
    try {
      const saved = await saveMonthlySchedule(
        activeTenantId,
        effectiveUnitId,
        yearMonth,
        nextSchedule
      );
      setSchedule(saved);
      setHasUnsavedScheduleChanges(false);
      showToast(
        'success',
        nextSchedule.status === 'published'
          ? `Escala mensal ${yearMonth} publicada com sucesso!`
          : `Rascunho da escala ${yearMonth} salvo com sucesso!`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao salvar escala mensal: ${msg}`);
    } finally {
      setSavingAction(false);
    }
  };

  const handleResetMonthlySchedule = async () => {
    if (!activeTenantId) return;
    setSavingAction(true);
    try {
      const clean = await resetMonthlySchedule(
        activeTenantId,
        effectiveUnitId,
        yearMonth,
        slots
      );
      setSchedule(clean);
      setHasUnsavedScheduleChanges(false);
      showToast('info', `Escala ${yearMonth} resetada para estrutura limpa (não travada).`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao resetar escala mensal: ${msg}`);
    } finally {
      setSavingAction(false);
    }
  };

  const occupiedProfileIds = useMemo(
    () =>
      slots
        .filter((s) => s.status !== 'inactive' && Boolean(s.profileId))
        .map((s) => s.profileId!),
    [slots]
  );

  const hireTargetLinkedChecklists = useMemo(() => {
    if (!hireTargetSlot) return [];
    const cov = roadmapSummary.checklistCoverage.perSlot.find(
      (c) => c.slotId === hireTargetSlot.id
    );
    if (!cov) return [];
    const ids = new Set(cov.assignedTemplates.map((t) => t.id));
    return checklistTemplates.filter((t) => ids.has(t.id));
  }, [hireTargetSlot, roadmapSummary, checklistTemplates]);

  const showOnboardingBanner =
    !loadingWorkspace &&
    slots.length === 0 &&
    (workspace?.collaborators.length || 0) > 0;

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

        {/* Top 6-Page RH & Gestão de Pessoas Module Navigation Pill Bar */}
        <RhModuleHeaderNav
          active={isParametrizacaoRoute ? 'configuracoes' : 'escala'}
          tenantName={tenantName}
          readinessScorePercent={readinessDiagnostics?.scorePercent ?? null}
          pendingCount={readinessDiagnostics?.pendingCount ?? 0}
          onOpenParameterization={() => setOnboardingModalManualOpen(true)}
        />

        {/* Context Readiness / Pending Establishment Parameterization Banner */}
        {!isParametrizacaoRoute && isOnboardingUnconfirmed && workspace && (
          <div className="p-4 sm:p-5 rounded-3xl bg-gradient-to-r from-amber-500/15 via-indigo-500/10 to-emerald-500/10 border border-amber-500/40 flex flex-wrap items-center justify-between gap-4 shadow-sm">
            <div className="flex items-start gap-3.5 max-w-4xl">
              <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-600 dark:text-amber-300 shrink-0">
                <AlertTriangle size={20} />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white">
                    Pendências de Contexto do Estabelecimento — Revise e Confirme a Parametrização 2026
                  </h3>
                  {readinessDiagnostics && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[10px] font-black">
                      Prontidão {readinessDiagnostics.scorePercent}%
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-300 mt-0.5">
                  Pré-carregamos{' '}
                  <strong>
                    {workspace.settings.closedWeekdays.length > 0
                      ? `Fechado em ${workspace.settings.closedWeekdays.map((d) => d.toUpperCase()).join(', ')} (Folga Fixa Coletiva)`
                      : 'Operação 7 dias/sem'}
                  </strong>{' '}
                  e a <strong>Nova Lei 5x2 Dez/2026 ({workspace.settings.legalWeeklyHours}h/sem • 8h 24m/dia • Divisor {workspace.settings.monthlyDivisor})</strong>.
                  {readinessDiagnostics && readinessDiagnostics.missingSlotSalaryCount > 0
                    ? ` Restam ${readinessDiagnostics.missingSlotSalaryCount} colaborador(es) sem salário base`
                    : ''}
                  {readinessDiagnostics && readinessDiagnostics.openVacanciesCount > 0
                    ? ` e ${readinessDiagnostics.openVacanciesCount} vaga(s) em aberto.`
                    : '.'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setOnboardingModalManualOpen(true)}
                className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black shadow-md shadow-amber-500/20 flex items-center gap-1.5"
              >
                <Sparkles size={14} />
                Revisar & Confirmar Parametrização
              </button>
            </div>
          </div>
        )}

        {/* Top Page Header */}
        <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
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

              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-600 to-emerald-500 flex items-center justify-center text-white shadow-lg shadow-indigo-600/25 shrink-0">
                <Users size={24} />
              </div>

              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white">
                    Planejamento RH, Quadro Operacional & Escala 5x2
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 text-[11px] font-bold">
                    {tenantName}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-[#8696a0] mt-0.5">
                  Gestão unificada de postos contratados, vagas em aberto, Nova Lei 5x2 Dez/2026 (42h • 8h 24m/dia • Divisor 210), adicional noturno, salários e escala mensal com folga fixa nos dias fechados
                </p>
              </div>
            </div>

            {/* Right Controls: Unit Selector, CLT Defaults, Quick Links */}
            <div className="flex flex-wrap items-center gap-2">
              {workspace && workspace.units.length > 1 && (
                <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229]">
                  <Building2 size={14} className="text-indigo-500" />
                  <select
                    value={effectiveUnitId || ''}
                    onChange={(e) => handleUnitChange(e.target.value)}
                    className="bg-transparent text-xs font-bold text-slate-800 dark:text-white focus:outline-none"
                  >
                    {workspace.units.map((u) => (
                      <option key={u.id} value={u.id}>
                        Unidade: {u.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <button
                type="button"
                onClick={() => setOnboardingModalManualOpen(true)}
                className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-colors ${
                  isOnboardingUnconfirmed
                    ? 'border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-200 hover:bg-amber-500/25'
                    : 'border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20'
                }`}
              >
                <Sparkles size={14} />
                Parametrização do Estabelecimento
              </button>

              {/* Tenant HR Regime Defaults Trigger */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowDefaultsPopover((v) => !v)}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] hover:border-indigo-400 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition-colors"
                >
                  <Sliders size={14} className="text-indigo-500" />
                  Lei CLT: {workspace?.settings.defaultScaleRegime || '5x2'} •{' '}
                  {workspace?.settings.legalWeeklyHours || 42}h /{' '}
                  {workspace?.settings.monthlyDivisor || 210}
                </button>

                {showDefaultsPopover && (
                  <form
                    onSubmit={handleSaveTenantDefaults}
                    className="absolute right-0 mt-2 z-40 w-80 p-4 rounded-2xl bg-white dark:bg-[#182229] border border-slate-200 dark:border-white/15 shadow-2xl space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-black text-slate-900 dark:text-white">
                        Parâmetros Padrão CLT (EC 141/2026)
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowDefaultsPopover(false)}
                        className="text-slate-400 hover:text-slate-600"
                      >
                        <X size={14} />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Escala Padrão
                        </label>
                        <select
                          value={draftDefaultRegime}
                          onChange={(e) =>
                            setDraftDefaultRegime(e.target.value as WorkScaleRegime)
                          }
                          className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                        >
                          <option value="5x2">5x2 (2 folgas/sem)</option>
                          <option value="6x1">6x1 (1 folga/sem)</option>
                          <option value="12x36">12x36</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Carga Semanal Legal
                        </label>
                        <select
                          value={draftLegalWeeklyHours}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setDraftLegalWeeklyHours(val);
                            setDraftMonthlyDivisor(
                              val === 42 ? 210 : val === 40 ? 200 : val === 36 ? 180 : 220
                            );
                          }}
                          className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                        >
                          <option value={42}>42h/sem (8h24 • Dez/26)</option>
                          <option value={40}>40h/sem (8h00 • 2027)</option>
                          <option value={44}>44h/sem (8h48 • Legado)</option>
                          <option value={36}>36h/sem</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Divisor Salarial
                        </label>
                        <select
                          value={draftMonthlyDivisor}
                          onChange={(e) => setDraftMonthlyDivisor(Number(e.target.value))}
                          className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                        >
                          <option value={210}>210 horas (42h/sem)</option>
                          <option value={200}>200 horas (40h/sem)</option>
                          <option value={220}>220 horas (44h/sem)</option>
                          <option value={180}>180 horas (36h/sem)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Intervalo Padrão
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={180}
                          value={draftDefaultBreakMins}
                          onChange={(e) =>
                            setDraftDefaultBreakMins(Math.max(0, Number(e.target.value)))
                          }
                          className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={savingAction}
                      className="w-full py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                    >
                      <Check size={13} /> Aplicar Padrão na Empresa
                    </button>
                  </form>
                )}
              </div>

              <button
                type="button"
                onClick={() => navigate('/checklist/builder')}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] hover:border-indigo-400 text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5"
              >
                <ScrollText size={14} className="text-indigo-400" />
                Rotinas & Checklists
              </button>

              <button
                type="button"
                onClick={() => navigate('/checklist/settings')}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] hover:border-indigo-400 text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5"
              >
                <Settings size={14} className="text-indigo-400" />
                Configurações & PINs
              </button>

              <button
                type="button"
                disabled={loadingWorkspace}
                onClick={() => loadWorkspaceAndSchedule(effectiveUnitId, yearMonth)}
                className="p-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-slate-500 hover:text-indigo-500 transition-colors"
                title="Atualizar dados"
              >
                <RefreshCw
                  size={15}
                  className={loadingWorkspace || loadingSchedule ? 'animate-spin' : ''}
                />
              </button>
            </div>
          </div>

          {/* 3 Primary Navigation Tabs */}
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-white/5">
            {(
              [
                {
                  key: 'quadro' as const,
                  label: '1. Quadro, Jornadas & Salários',
                  badge: `${roadmapSummary.hiredCount}/${roadmapSummary.targetHeadcount}`,
                  icon: Users
                },
                {
                  key: 'mapa' as const,
                  label: '2. Mapa Mental & Contratações',
                  badge:
                    roadmapSummary.openVacanciesCount > 0
                      ? `${roadmapSummary.openVacanciesCount} Vaga(s)`
                      : 'Completo',
                  icon: GitBranch
                },
                {
                  key: 'escala' as const,
                  label: '3. Estrutura & Escala Mensal 5x2',
                  badge: yearMonth,
                  icon: Calendar
                }
              ]
            ).map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => handleSelectTab(tab.key)}
                  className={`px-4 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all flex items-center gap-2 border ${
                    isActive
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-md shadow-indigo-600/25'
                      : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-indigo-400/50'
                  }`}
                >
                  <Icon size={16} />
                  <span>{tab.label}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                      isActive
                        ? 'bg-white/20 text-white'
                        : tab.key === 'mapa' && roadmapSummary.openVacanciesCount > 0
                          ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                          : 'bg-slate-200/80 dark:bg-white/10 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {tab.badge}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Multi-Tenant SaaS Onboarding Banner when 0 slots exist but collaborators exist */}
        {showOnboardingBanner && (
          <div className="p-5 rounded-3xl bg-gradient-to-r from-emerald-500/15 via-indigo-500/10 to-transparent border border-emerald-500/35 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3.5 max-w-3xl">
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-600 dark:text-emerald-300 shrink-0">
                <Sparkles size={20} />
              </div>
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Encontramos {workspace?.collaborators.length} colaborador(es) já cadastrados nesta empresa!
                </h3>
                <p className="text-xs text-slate-600 dark:text-[#8696a0] mt-0.5">
                  Importe todos para o Quadro Operacional em 1 clique — seus cargos, horários, PINs do Totem e acessos de atendimento no chat são reaproveitados integralmente sem duplicar cadastros.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={importingCollabs}
                onClick={handleImportExistingCollaborators}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/25 flex items-center gap-2 disabled:opacity-60"
              >
                {importingCollabs ? (
                  <RefreshCw size={14} className="animate-spin" />
                ) : (
                  <Download size={14} />
                )}
                Importar Colaboradores Existentes Agora
              </button>
            </div>
          </div>
        )}

        {/* Loading Skeleton */}
        {loadingWorkspace ? (
          <div className="p-14 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 flex flex-col items-center justify-center gap-3">
            <Clock size={28} className="text-indigo-500 animate-spin" />
            <span className="text-xs font-bold text-slate-500 dark:text-[#8696a0]">
              Carregando quadro operacional, jornadas CLT/5x2 (42h) e estrutura de escala...
            </span>
          </div>
        ) : isParametrizacaoRoute && workspace ? (
          <HrEstablishmentOnboardingModal
            isOpen={true}
            mode="inline"
            tenantName={tenantName}
            settings={workspace.settings}
            sectors={workspace.sectors}
            slots={slots}
            collaborators={workspace.collaborators}
            saving={savingAction}
            onSaveAndConfirm={handleSaveAndConfirmOnboarding}
            onOpenSectorHours={() => setSectorHoursModalOpen(true)}
            onNavigateToRoute={(route) => navigate(route)}
          />
        ) : (
          <>
            {activeTab === 'quadro' && (
              <HrWorkforceRosterTab
                slots={slots}
                sectors={workspace?.sectors || []}
                sectorOperatingHours={sectorOperatingHours}
                checklists={checklistTemplates}
                profiles={workspace?.collaborators || []}
                roadmapSummary={roadmapSummary}
                closedWeekdays={workspace?.settings.closedWeekdays}
                fixedDsrWeekday={workspace?.settings.fixedDsrWeekday}
                defaultWeeklyLegalHours={workspace?.settings.legalWeeklyHours || 42}
                defaultLegalDailyMinutes={workspace?.settings.legalDailyMinutes || 504}
                defaultMonthlyDivisor={workspace?.settings.monthlyDivisor || 210}
                loading={loadingWorkspace}
                importingCollaborators={importingCollabs}
                onAddSlot={() => handleOpenAddSlot()}
                onEditSlot={handleOpenEditSlot}
                onHireVacancy={(slot) => setHireTargetSlot(slot)}
                onQuickSaveSalary={handleQuickSaveSalary}
                onImportExistingCollaborators={
                  (workspace?.collaborators.length || 0) > 0
                    ? handleImportExistingCollaborators
                    : undefined
                }
                onOpenSectorHours={() => setSectorHoursModalOpen(true)}
                onNavigateToSchedule={() => handleSelectTab('escala')}
                onNavigateToMindMap={() => handleSelectTab('mapa')}
              />
            )}

            {activeTab === 'mapa' && (
              <HrRoadmapMindMapTab
                tenantName={tenantName}
                slots={slots}
                sectorOperatingHours={sectorOperatingHours}
                checklists={checklistTemplates}
                roadmapSummary={roadmapSummary}
                closedWeekdays={workspace?.settings.closedWeekdays}
                fixedDsrWeekday={workspace?.settings.fixedDsrWeekday}
                onHireVacancy={(slot) => setHireTargetSlot(slot)}
                onEditSlot={handleOpenEditSlot}
                onAddSlotForSector={(secId, secName) =>
                  handleOpenAddSlot(secId, secName)
                }
                onOpenSectorHours={() => setSectorHoursModalOpen(true)}
              />
            )}

            {activeTab === 'escala' && (
              <HrMonthlyScheduleTab
                slots={slots}
                schedule={schedule}
                yearMonth={yearMonth}
                sectorOperatingHours={sectorOperatingHours}
                closedWeekdays={workspace?.settings.closedWeekdays}
                fixedDsrWeekday={workspace?.settings.fixedDsrWeekday}
                legalWeeklyHours={workspace?.settings.legalWeeklyHours || 42}
                legalDailyMinutes={workspace?.settings.legalDailyMinutes || 504}
                monthlyDivisor={workspace?.settings.monthlyDivisor || 210}
                hasUnsavedChanges={hasUnsavedScheduleChanges}
                saving={savingAction || loadingSchedule}
                onYearMonthChange={handleYearMonthChange}
                onScheduleChange={handleScheduleChange}
                onSaveDraft={handleSaveSchedule}
                onPublishSchedule={handleSaveSchedule}
                onResetSchedule={handleResetMonthlySchedule}
                onHireVacancy={(slot) => setHireTargetSlot(slot)}
                onOpenParameterization={() => setOnboardingModalManualOpen(true)}
              />
            )}
          </>
        )}
      </div>

      {/* Modals */}
      {workspace && (
        <HrEstablishmentOnboardingModal
          isOpen={shouldOpenOnboardingModal}
          mode="modal"
          tenantName={tenantName}
          settings={workspace.settings}
          sectors={workspace.sectors}
          slots={slots}
          collaborators={workspace.collaborators}
          saving={savingAction}
          onSaveAndConfirm={handleSaveAndConfirmOnboarding}
          onReviewLater={handleReviewOnboardingLater}
          onOpenSectorHours={() => setSectorHoursModalOpen(true)}
          onNavigateToRoute={(route) => {
            setOnboardingModalManualOpen(false);
            navigate(route);
          }}
        />
      )}

      <HrSlotEditorModal
        isOpen={slotModalOpen}
        onClose={() => {
          setSlotModalOpen(false);
          setEditingSlot(null);
        }}
        initialSlot={editingSlot}
        existingSlots={slots}
        sectors={workspace?.sectors || []}
        cargos={workspace?.cargos || []}
        profiles={workspace?.collaborators || []}
        checklists={checklistTemplates}
        defaultUnitId={effectiveUnitId}
        defaultWeeklyLegalHours={workspace?.settings.legalWeeklyHours || 42}
        defaultMonthlyDivisor={workspace?.settings.monthlyDivisor || 210}
        saving={savingAction}
        onSave={handleSaveSlot}
        onDelete={handleDeleteSlot}
      />

      <HrHireVacancyModal
        isOpen={Boolean(hireTargetSlot)}
        onClose={() => setHireTargetSlot(null)}
        vacancySlot={hireTargetSlot}
        profiles={workspace?.collaborators || []}
        occupiedProfileIds={occupiedProfileIds}
        linkedChecklists={hireTargetLinkedChecklists}
        saving={savingAction}
        onConfirmHire={handleConfirmHireVacancy}
      />

      <HrSectorHoursModal
        isOpen={sectorHoursModalOpen}
        onClose={() => setSectorHoursModalOpen(false)}
        sectors={workspace?.sectors || []}
        sectorOperatingHours={sectorOperatingHours}
        saving={savingAction}
        onSaveSectorHours={handleSaveSectorHours}
        onCreateSector={handleCreateSector}
      />
    </div>
  );
}
