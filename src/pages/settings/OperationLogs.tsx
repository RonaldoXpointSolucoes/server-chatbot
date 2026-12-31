import React, { useEffect, useState } from 'react';
import { useChatStore } from '../../store/chatStore';
import { supabase } from '../../services/supabase';
import { 
  History, Search, ShieldAlert, X, ChevronDown, ChevronRight, 
  RefreshCw, Undo2, Database, KeyRound, AlertTriangle, ShieldCheck,
  Lock, Globe, Monitor, ArrowRight, UserCheck
} from 'lucide-react';
import { cn } from '../ChatDashboard';
import { format } from 'date-fns';
import {
  RBAC_UPDATED_EVENT,
  fetchTenantSecurityAuditLogs,
  readActiveRbacSession,
  redactSecuritySnapshotJs,
  type ActiveRbacSession,
  type TenantSecurityAuditLogRecord,
} from '../../services/rbacService';
import { hasModulePermission } from '../../utils/rbacEngine.mjs';

interface OperationLog {
  id: string;
  tenant_id: string;
  user_name: string;
  action: 'INSERT' | 'UPDATE' | 'DELETE';
  table_name: string;
  record_id: string;
  before_state: any;
  after_state: any;
  created_at: string;
}

const TABLE_LABELS_PT_BR: Record<string, string> = {
  users_profiles: 'Colaboradores (RH)',
  hr_workforce_slots: 'Quadro de Vagas (RH)',
  hr_audit_logs: 'Auditoria de RH',
  hr_tenant_settings: 'Configurações de RH',
  hr_vacations: 'Férias (RH)',
  hr_payroll_competencies: 'Competências de Folha (RH)',
  hr_payroll_entries: 'Folha & Holerites (RH)',
  hr_termination_simulations: 'Simulações TRCT (RH)',
  hr_attendance_events: 'Ponto & Ocorrências (RH)',
  hr_timeclock_configs: 'Integração de Ponto (RH)',
  hr_monthly_schedules: 'Escalas Mensais (RH)',
  cargos: 'Cargos (RH)',
  rbac_profiles: 'Perfis de Acesso (RBAC)',
  tenant_users: 'Usuários & Acessos (RBAC)',
  tenant_security_audit_logs: 'Auditoria de Segurança & Sessões',
  contacts: 'Contatos',
  bots: 'Robôs',
  automations: 'Automações',
  tenant_automations: 'Automações',
  checklists: 'Checklists',
  units: 'Unidades',
  sectors: 'Setores',
  flows: 'Fluxos de Conversa',
  flow_versions: 'Versões de Fluxo',
  knowledge_documents: 'Base de Conhecimento',
  knowledge_corrections: 'Correções de IA',
  whatsapp_instances: 'Conexões WhatsApp',
  macros: 'Macros',
  chat_folders: 'Abas de Chat',
  labels: 'Etiquetas',
  tenant_labels: 'Etiquetas',
  custom_attributes: 'Atributos Customizados',
  companies: 'Empresa',
  appointments: 'Compromissos',
  operation_logs: 'Logs de Operação',
};

const COLLABORATOR_KEY_FIELD_LABELS: Record<string, string> = {
  name: 'Nome',
  full_name: 'Nome',
  email: 'E-mail',
  phone: 'Telefone',
  pin: 'PIN Totem',
  role: 'Perfil de acesso',
  is_active: 'Status ativo',
  isActive: 'Status ativo',
  lifecycle_status: 'Situação cadastral',
  lifecycleStatus: 'Situação cadastral',
  contract_type: 'Tipo de contrato',
  contractType: 'Tipo de contrato',
  cargo_id: 'Cargo',
  cargoId: 'Cargo',
  cargo_name: 'Cargo',
  cargoName: 'Cargo',
  sector_id: 'Setor',
  sectorId: 'Setor',
  sector_name: 'Setor',
  sectorName: 'Setor',
  base_salary: 'Salário base',
  baseSalary: 'Salário base',
  hire_date: 'Data de admissão',
  hireDate: 'Data de admissão',
  probation_ends_at: 'Fim da experiência',
  probationEndsAt: 'Fim da experiência',
  termination_date: 'Data de desligamento',
  terminationDate: 'Data de desligamento',
  termination_reason: 'Motivo do desligamento',
  terminationReason: 'Motivo do desligamento',
  termination_modality: 'Modalidade de rescisão',
  terminationModality: 'Modalidade de rescisão',
  termination_notes: 'Observações de desligamento',
  terminationNotes: 'Observações de desligamento',
  rehire_eligible: 'Elegível para recontratação',
  rehireEligible: 'Elegível para recontratação',
  cpf: 'CPF',
  pis_pasep: 'PIS/PASEP',
  pisPasep: 'PIS/PASEP',
  rg: 'RG',
  birth_date: 'Data de nascimento',
  birthDate: 'Data de nascimento',
  cbo: 'CBO',
  vt_daily: 'Vale-Transporte',
  vtDaily: 'Vale-Transporte',
  vt_opt_in: 'Vale-Transporte',
  vtOptIn: 'Vale-Transporte',
  vr_daily: 'Vale-Refeição',
  vrDaily: 'Vale-Refeição',
  va_monthly: 'Vale-Alimentação',
  vaMonthly: 'Vale-Alimentação',
  health_benefit_monthly: 'Plano de Saúde',
  healthBenefitMonthly: 'Plano de Saúde',
  dependents_count: 'Dependentes',
  dependentsCount: 'Dependentes',
  pix_key: 'Chave PIX',
  pixKey: 'Chave PIX',
  pix_key_type: 'Chave PIX',
  pixKeyType: 'Chave PIX',
  bank_info: 'Dados bancários',
  bankInfo: 'Dados bancários',
  address_info: 'Endereço',
  addressInfo: 'Endereço',
  emergency_contact: 'Contato de emergência',
  emergencyContact: 'Contato de emergência',
  accounting_code: 'Código contábil',
  accountingCode: 'Código contábil',
  esocial_matricula: 'Matrícula eSocial',
  esocialMatricula: 'Matrícula eSocial',
  timeclock_employee_id: 'ID Ponto',
  timeclockEmployeeId: 'ID Ponto',
  hr_notes: 'Observações de RH',
  hrNotes: 'Observações de RH',
  work_schedule_override: 'Jornada/Horário',
  workScheduleOverride: 'Jornada/Horário',
  avatar_url: 'Foto',
  avatarUrl: 'Foto',
  unit_ids: 'Unidades',
  unitIds: 'Unidades',
  sector_ids: 'Setores',
  sectorIds: 'Setores',
  assigned_checklist_ids: 'Checklists',
  assignedChecklistIds: 'Checklists',
  workforce_slot_id: 'Posição na escala',
  workforceSlotId: 'Posição na escala',
};

const WORKFORCE_SLOT_KEY_FIELD_LABELS: Record<string, string> = {
  title: 'Cargo/Posição',
  role_title: 'Cargo/Posição',
  roleTitle: 'Cargo/Posição',
  slot_code: 'Código da vaga',
  slotCode: 'Código da vaga',
  status: 'Status da vaga',
  vacancy_urgency: 'Urgência da vaga',
  urgency: 'Urgência da vaga',
  profile_id: 'Colaborador alocado',
  profileId: 'Colaborador alocado',
  collaborator_name: 'Colaborador alocado',
  collaboratorName: 'Colaborador alocado',
  sector_id: 'Setor',
  sectorId: 'Setor',
  cargo_id: 'Cargo',
  cargoId: 'Cargo',
  scale_regime: 'Regime de escala',
  regime: 'Regime de escala',
  legal_weekly_hours: 'Carga horária semanal',
  weeklyLegalHours: 'Carga horária semanal',
  contractual_start_time: 'Horário contratual',
  contractualStartTime: 'Horário contratual',
  contractual_end_time: 'Horário contratual',
  contractualEndTime: 'Horário contratual',
  break_minutes: 'Intervalo',
  breakMinutes: 'Intervalo',
  breaks: 'Intervalo',
  work_days: 'Dias de trabalho',
  workDays: 'Dias de trabalho',
  base_salary: 'Salário base',
  baseSalary: 'Salário base',
  checklist_ids: 'Checklists',
  checklistIds: 'Checklists',
  is_leadership: 'Liderança',
  isLeadership: 'Liderança',
  notes: 'Observações',
};

const TERMINATION_MODALITY_LABELS: Record<string, string> = {
  sem_justa_causa: 'Demissão sem justa causa',
  dismissal_without_cause: 'Demissão sem justa causa',
  com_justa_causa: 'Demissão por justa causa',
  justa_causa: 'Demissão por justa causa',
  dismissal_with_cause: 'Demissão por justa causa',
  pedido_demissao: 'Pedido de demissão',
  resignation: 'Pedido de demissão',
  acordo_mutuo: 'Acordo mútuo (Art. 484-A)',
  acordo_484a: 'Acordo mútuo (Art. 484-A)',
  mutual_agreement: 'Acordo mútuo (Art. 484-A)',
  termino_experiencia: 'Término de experiência',
  probation_end: 'Término de experiência',
  rescisao_antecipada_empresa: 'Rescisão antecipada de experiência (Empresa)',
  early_probation_employer: 'Rescisão antecipada de experiência (Empresa)',
  rescisao_antecipada_colaborador: 'Rescisão antecipada de experiência (Colaborador)',
  early_probation_employee: 'Rescisão antecipada de experiência (Colaborador)',
};

function getTableLabel(tableName: string | null | undefined): string {
  const raw = String(tableName ?? '').trim();
  if (!raw) return 'Desconhecida';
  return TABLE_LABELS_PT_BR[raw.toLowerCase()] || raw;
}

function toCleanText(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  return str.length > 0 ? str : null;
}

function formatAuditDatePtBr(raw: unknown): string | null {
  const str = toCleanText(raw);
  if (!str) return null;
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }
  return str;
}

function formatTerminationReasonPtBr(reasonRaw: unknown, modalityRaw?: unknown): string | null {
  const cleanReason = toCleanText(reasonRaw);
  if (cleanReason) {
    return TERMINATION_MODALITY_LABELS[cleanReason.toLowerCase()] || cleanReason;
  }
  const cleanModality = toCleanText(modalityRaw);
  if (cleanModality) {
    return TERMINATION_MODALITY_LABELS[cleanModality.toLowerCase()] || cleanModality;
  }
  return null;
}

function canonicalizeAuditValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return 'null';
  if (typeof val === 'number') return Number.isFinite(val) ? `num:${val}` : 'null';
  if (typeof val === 'boolean') return `bool:${val}`;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed === '' ? 'null' : `str:${trimmed}`;
  }
  if (Array.isArray(val)) {
    return `[${val.map(canonicalizeAuditValue).join(',')}]`;
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const sortedKeys = Object.keys(obj).sort();
    return `{${sortedKeys.map((k) => `${k}:${canonicalizeAuditValue(obj[k])}`).join(',')}}`;
  }
  return String(val);
}

function auditValuesDiffer(beforeVal: unknown, afterVal: unknown): boolean {
  if (
    (typeof beforeVal === 'number' || typeof afterVal === 'number') &&
    beforeVal !== null &&
    beforeVal !== undefined &&
    beforeVal !== '' &&
    afterVal !== null &&
    afterVal !== undefined &&
    afterVal !== ''
  ) {
    const numA = Number(beforeVal);
    const numB = Number(afterVal);
    if (Number.isFinite(numA) && Number.isFinite(numB)) {
      return Math.abs(numA - numB) > 0.0001;
    }
  }
  return canonicalizeAuditValue(beforeVal) !== canonicalizeAuditValue(afterVal);
}

function extractChangedFieldLabels(
  beforeObj: Record<string, any>,
  afterObj: Record<string, any>,
  labelMap: Record<string, string>
): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];

  const pushLabel = (rawLabel: string | null | undefined) => {
    const clean = toCleanText(rawLabel);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      labels.push(clean);
    }
  };

  const explicitChanged = Array.isArray(afterObj._changed_fields)
    ? afterObj._changed_fields
    : Array.isArray(afterObj.changed_fields)
      ? afterObj.changed_fields
      : null;

  if (explicitChanged && explicitChanged.length > 0) {
    for (const item of explicitChanged) {
      if (typeof item === 'string') {
        pushLabel(labelMap[item] || item);
      } else if (item && typeof item === 'object') {
        const entry = item as Record<string, unknown>;
        const fieldKey = toCleanText(entry.field);
        const explicitLabel = toCleanText(entry.label);
        pushLabel(explicitLabel || (fieldKey ? labelMap[fieldKey] || fieldKey : null));
      }
    }
    if (labels.length > 0) return labels;
  }

  const hasBeforeKeys = Object.keys(beforeObj).some((k) => !k.startsWith('_'));
  if (!hasBeforeKeys) return labels;

  for (const key of Object.keys(afterObj)) {
    const mappedLabel = labelMap[key];
    if (!mappedLabel) continue;
    if (auditValuesDiffer(beforeObj[key], afterObj[key])) {
      pushLabel(mappedLabel);
    }
  }

  return labels;
}

function formatChangedFieldsBadge(labels: string[]): string {
  if (labels.length <= 4) return labels.join(', ');
  return `${labels.slice(0, 4).join(', ')} +${labels.length - 4}`;
}

function describeCollaboratorLog(
  action: OperationLog['action'],
  rawBefore: Record<string, any>,
  rawAfter: Record<string, any>,
  isHrAuditTable: boolean
): string {
  const before: Record<string, any> =
    rawBefore.before_snapshot && typeof rawBefore.before_snapshot === 'object'
      ? { ...rawBefore.before_snapshot, ...rawBefore }
      : Object.keys(rawBefore).length === 0 &&
          rawAfter.before_snapshot &&
          typeof rawAfter.before_snapshot === 'object'
        ? { ...rawAfter.before_snapshot }
        : rawBefore;

  const after: Record<string, any> =
    rawAfter.after_snapshot && typeof rawAfter.after_snapshot === 'object'
      ? { ...rawAfter.after_snapshot, ...rawAfter }
      : rawAfter;

  const rawAuditAction =
    toCleanText(after._audit_action) ||
    toCleanText(before._audit_action) ||
    (isHrAuditTable ? toCleanText(after.action) || toCleanText(before.action) : null);
  const auditAction = rawAuditAction ? rawAuditAction.toLowerCase() : null;

  const beforeLifecycle = toCleanText(
    before.lifecycle_status ?? before.lifecycleStatus
  )?.toLowerCase();
  const afterLifecycle = toCleanText(
    after.lifecycle_status ?? after.lifecycleStatus
  )?.toLowerCase();

  // 1. Excluído permanentemente
  if (action === 'DELETE' || auditAction === 'delete') {
    const deletedName =
      toCleanText(before.name) ||
      toCleanText(before.full_name) ||
      toCleanText(before.target_collaborator_name) ||
      toCleanText(after.target_collaborator_name) ||
      toCleanText(after.name) ||
      toCleanText(after.full_name) ||
      'Desconhecido';

    const deleteReason =
      toCleanText(before._delete_reason) ||
      toCleanText(after._delete_reason) ||
      toCleanText(after.reason) ||
      toCleanText(before.reason) ||
      toCleanText(after.delete_reason) ||
      toCleanText(before.delete_reason) ||
      toCleanText(after._audit_reason);

    return deleteReason
      ? `Colaborador "${deletedName}" excluído permanentemente (Motivo: ${deleteReason})`
      : `Colaborador "${deletedName}" excluído permanentemente`;
  }

  const name =
    toCleanText(after.name) ||
    toCleanText(after.full_name) ||
    toCleanText(after.target_collaborator_name) ||
    toCleanText(before.name) ||
    toCleanText(before.full_name) ||
    toCleanText(before.target_collaborator_name) ||
    'Desconhecido';

  // 2. Desligado
  const isTermination =
    auditAction === 'terminate' ||
    (afterLifecycle === 'terminated' &&
      (beforeLifecycle !== 'terminated' || auditAction !== 'update'));

  if (isTermination) {
    const termDate = formatAuditDatePtBr(
      after.termination_date ??
        after.terminationDate ??
        after.metadata?.termination_date
    );
    const termReason = formatTerminationReasonPtBr(
      after.termination_reason ??
        after.terminationReason ??
        after.reason ??
        after._audit_reason,
      after.termination_modality ?? after.terminationModality
    );

    if (termDate && termReason) {
      return `Colaborador "${name}" desligado em ${termDate} (Motivo: ${termReason})`;
    }
    if (termDate) {
      return `Colaborador "${name}" desligado em ${termDate}`;
    }
    if (termReason) {
      return `Colaborador "${name}" desligado (Motivo: ${termReason})`;
    }
    return `Colaborador "${name}" desligado`;
  }

  // 3. Reativado
  const wasInactiveOrTerminated =
    beforeLifecycle === 'terminated' ||
    before.is_active === false ||
    before.isActive === false;
  const isNowActive =
    (Boolean(afterLifecycle) && afterLifecycle !== 'terminated' && beforeLifecycle === 'terminated') ||
    ((after.is_active === true || after.isActive === true) && afterLifecycle !== 'terminated');

  if (
    auditAction === 'reactivate' ||
    (action === 'UPDATE' && wasInactiveOrTerminated && isNowActive)
  ) {
    const reactivateReason = toCleanText(after.reason) || toCleanText(after._audit_reason);
    return reactivateReason
      ? `Colaborador "${name}" reativado (${reactivateReason})`
      : `Colaborador "${name}" reativado`;
  }

  // 4. Cadastrado
  if (auditAction === 'create' || (action === 'INSERT' && !auditAction)) {
    const cargoLabel = toCleanText(after.cargo_name ?? after.cargoName);
    return cargoLabel
      ? `Colaborador "${name}" cadastrado (${cargoLabel})`
      : `Colaborador "${name}" cadastrado`;
  }

  // 5. Editado
  const auditSummary =
    toCleanText(after._audit_summary) ||
    (isHrAuditTable ? toCleanText(after.summary) : null);
  const changedLabels = extractChangedFieldLabels(
    before,
    after,
    COLLABORATOR_KEY_FIELD_LABELS
  );

  if (auditSummary) {
    if (/editad/i.test(auditSummary) && auditSummary.includes(name)) {
      return auditSummary;
    }
    return `Colaborador "${name}" editado (${auditSummary})`;
  }

  if (changedLabels.length > 0) {
    return `Colaborador "${name}" editado (${formatChangedFieldsBadge(changedLabels)})`;
  }

  if (auditAction === 'slot_change') {
    return `Colaborador "${name}" editado (Alocação no quadro de vagas)`;
  }

  if (auditAction === 'access_change') {
    return `Colaborador "${name}" editado (Permissões e acessos)`;
  }

  return `Colaborador "${name}" editado`;
}

function describeWorkforceSlotLog(
  action: OperationLog['action'],
  before: Record<string, any>,
  after: Record<string, any>
): string {
  const auditAction = toCleanText(after._audit_action ?? before._audit_action)?.toLowerCase();
  const afterLifecycle = toCleanText(after.lifecycle_status ?? after.lifecycleStatus)?.toLowerCase();

  const slotTitle =
    toCleanText(
      after.title ??
        after.role_title ??
        after.roleTitle ??
        before.title ??
        before.role_title ??
        before.roleTitle
    ) || null;
  const slotCode = toCleanText(
    after.slot_code ?? after.slotCode ?? before.slot_code ?? before.slotCode
  );
  const slotLabel = slotTitle
    ? slotCode
      ? `${slotTitle} (${slotCode})`
      : slotTitle
    : slotCode || 'Vaga';

  const collabName =
    toCleanText(after.collaborator_name ?? after.collaboratorName ?? after.target_collaborator_name) ||
    toCleanText(before.collaborator_name ?? before.collaboratorName ?? before.target_collaborator_name) ||
    (!slotTitle ? toCleanText(after.name ?? before.name) : null);

  if (auditAction === 'terminate' || afterLifecycle === 'terminated') {
    const baseDesc = describeCollaboratorLog(action, before, after, false);
    return slotTitle ? `${baseDesc} — vaga "${slotLabel}" liberada` : baseDesc;
  }

  if (auditAction === 'reactivate') {
    return collabName
      ? `Colaborador "${collabName}" reativado na posição "${slotLabel}"`
      : `Posição "${slotLabel}" reativada no quadro de vagas`;
  }

  if (action === 'DELETE' || auditAction === 'delete') {
    const deleteReason =
      toCleanText(before._delete_reason) ||
      toCleanText(after._delete_reason) ||
      toCleanText(after.reason) ||
      toCleanText(before.reason);

    if (!slotTitle && toCleanText(before.name)) {
      return deleteReason
        ? `Colaborador "${toCleanText(before.name)}" excluído permanentemente (Motivo: ${deleteReason})`
        : `Colaborador "${toCleanText(before.name)}" excluído permanentemente`;
    }

    const whoSuffix = collabName ? ` (${collabName})` : '';
    return deleteReason
      ? `Posição "${slotLabel}"${whoSuffix} excluída permanentemente (Motivo: ${deleteReason})`
      : `Posição "${slotLabel}"${whoSuffix} excluída permanentemente`;
  }

  if (action === 'INSERT' || auditAction === 'create') {
    const status = toCleanText(after.status)?.toLowerCase();
    const hasOccupant = Boolean(after.profile_id ?? after.profileId ?? collabName);
    if (status === 'open_vacancy' || !hasOccupant) {
      return `Vaga "${slotLabel}" cadastrada no quadro de RH`;
    }
    return collabName
      ? `Posição "${slotLabel}" cadastrada para colaborador "${collabName}"`
      : `Posição "${slotLabel}" cadastrada no quadro de RH`;
  }

  // UPDATE
  const beforeStatus = toCleanText(before.status)?.toLowerCase();
  const afterStatus = toCleanText(after.status)?.toLowerCase();
  const beforeProfile = toCleanText(before.profile_id ?? before.profileId);
  const afterProfile = toCleanText(after.profile_id ?? after.profileId);

  if (beforeStatus === 'inactive' && afterStatus && afterStatus !== 'inactive') {
    return `Posição "${slotLabel}" reativada no quadro de RH`;
  }

  if ((beforeProfile || beforeStatus === 'hired') && !afterProfile && afterStatus === 'open_vacancy') {
    return collabName
      ? `Posição "${slotLabel}" editada — liberada como vaga aberta (saída de "${collabName}")`
      : `Posição "${slotLabel}" editada — liberada como vaga aberta`;
  }

  if (!beforeProfile && afterProfile) {
    return collabName
      ? `Posição "${slotLabel}" editada — colaborador "${collabName}" alocado`
      : `Posição "${slotLabel}" editada — colaborador alocado`;
  }

  const auditSummary = toCleanText(after._audit_summary);
  if (auditSummary) {
    return `Posição "${slotLabel}" editada (${auditSummary})`;
  }

  const changedLabels = extractChangedFieldLabels(
    before,
    after,
    WORKFORCE_SLOT_KEY_FIELD_LABELS
  );
  if (changedLabels.length > 0) {
    return `Posição "${slotLabel}" editada (${formatChangedFieldsBadge(changedLabels)})`;
  }

  return `Posição "${slotLabel}" editada`;
}

type AuditCenterTab = 'security' | 'operations';
type SecurityCategoryFilter =
  | 'all'
  | 'logins_google'
  | 'users_profiles'
  | 'route_blocks'
  | 'sensitive_access';

function redactAnySnapshotDeep(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map((item) => redactAnySnapshotDeep(item));
  }
  if (typeof value === 'object') {
    const topRedacted = redactSecuritySnapshotJs(value as Record<string, unknown>) || {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(topRedacted)) {
      out[k] = v && typeof v === 'object' ? redactAnySnapshotDeep(v) : v;
    }
    return out;
  }
  return value;
}

function summarizeUserAgentPtBr(uaRaw: string | null | undefined): string {
  const ua = String(uaRaw || '').trim();
  if (!ua) return 'Dispositivo não informado';

  let browser = 'Navegador';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  let os = '';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return os ? `${browser} • ${os}` : browser;
}

function formatAuthMethodBadgePtBr(method: string | null | undefined): {
  label: string;
  className: string;
} {
  const norm = String(method || '').trim().toLowerCase();
  if (norm === 'google') {
    return {
      label: 'Google OAuth',
      className: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/25'
    };
  }
  if (norm === 'password') {
    return {
      label: 'E-mail & Senha',
      className: 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/25'
    };
  }
  if (norm === 'face_id') {
    return {
      label: 'Face ID',
      className: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/25'
    };
  }
  if (norm === 'workspace_switch') {
    return {
      label: 'Troca de Empresa',
      className: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/25'
    };
  }
  return {
    label: 'Sessão RBAC',
    className: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border-indigo-500/25'
  };
}

export default function OperationLogs() {
  const [activeTab, setActiveTab] = useState<AuditCenterTab>('security');
  const [securityCategory, setSecurityCategory] = useState<SecurityCategoryFilter>('all');
  const [securityLogs, setSecurityLogs] = useState<TenantSecurityAuditLogRecord[]>([]);
  const [loadingSecurity, setLoadingSecurity] = useState(true);
  const [expandedSecurityRow, setExpandedSecurityRow] = useState<string | null>(null);

  const [logs, setLogs] = useState<OperationLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedRow, setExpandedRow] = useState<string | null>(null);

  const [rbacSession, setRbacSession] = useState<ActiveRbacSession | null>(() =>
    readActiveRbacSession()
  );

  // Undo Modal States
  const [undoLog, setUndoLog] = useState<OperationLog | null>(null);
  const [undoPassword, setUndoPassword] = useState('');
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState('');

  const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');

  const canUndoOperations = Boolean(
    rbacSession?.isMasterAdmin ||
      rbacSession?.isCompanyOwner ||
      hasModulePermission(rbacSession?.permissions, 'audit_logs', 'delete_manage')
  );

  const canViewSensitivePayloads = Boolean(
    rbacSession?.isMasterAdmin ||
      rbacSession?.isCompanyOwner ||
      hasModulePermission(rbacSession?.permissions, 'audit_logs', 'export_sensitive')
  );

  useEffect(() => {
    const syncRbac = () => setRbacSession(readActiveRbacSession());
    window.addEventListener(RBAC_UPDATED_EVENT, syncRbac);
    return () => window.removeEventListener(RBAC_UPDATED_EVENT, syncRbac);
  }, []);

  const fetchSecurityLogs = async () => {
    if (!tenantId) return;
    setLoadingSecurity(true);
    try {
      const items = await fetchTenantSecurityAuditLogs(tenantId, { limit: 200 });
      setSecurityLogs(items);
    } catch (err) {
      console.error('Falha ao carregar auditoria de segurança:', err);
    } finally {
      setLoadingSecurity(false);
    }
  };

  const fetchLogs = async () => {
    if (!tenantId) return;
    setLoading(true);
    const { data, error } = await supabase
      .from('operation_logs')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(100);
      
    if (!error && data) {
      setLogs(data as OperationLog[]);
    }
    setLoading(false);
  };

  const refreshActiveTab = () => {
    fetchSecurityLogs();
    fetchLogs();
  };

  useEffect(() => {
    fetchSecurityLogs();
    fetchLogs();
  }, [tenantId]);

  const handleUndo = async () => {
    if (!undoLog) return;
    setUndoing(true);
    setUndoError('');

    try {
      // O método de verificação de senha será chamado do store, mas por enquanto vamos validar se existe
      const { success, error } = await useChatStore.getState().undoOperation(undoLog.id, undoPassword);
      
      if (success) {
        setUndoLog(null);
        setUndoPassword('');
        fetchLogs(); // recarrega a lista
      } else {
        setUndoError(error || 'Senha incorreta ou erro ao desfazer.');
      }
    } catch (err: any) {
      setUndoError(err.message || 'Erro inesperado.');
    } finally {
      setUndoing(false);
    }
  };

  const getActionColor = (action: string) => {
    switch(action) {
      case 'INSERT': return 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20';
      case 'UPDATE': return 'bg-blue-500/10 text-blue-500 border-blue-500/20';
      case 'DELETE': return 'bg-red-500/10 text-red-500 border-red-500/20';
      default: return 'bg-gray-500/10 text-gray-500 border-gray-500/20';
    }
  };

  const generateDescription = (log: OperationLog) => {
    try {
      const table = (log.table_name || '').toLowerCase();
      const action = log.action;
      const after = log.after_state || {};
      const before = log.before_state || {};

      if (table === 'users_profiles') {
        return describeCollaboratorLog(action, before, after, false);
      }
      if (table === 'hr_audit_logs') {
        const entityType = toCleanText(after.entity_type ?? before.entity_type)?.toLowerCase();
        if (entityType === 'workforce_slot' || entityType === 'slot') {
          return describeWorkforceSlotLog(action, before, after);
        }
        return describeCollaboratorLog(action, before, after, true);
      }
      if (table === 'hr_workforce_slots') {
        return describeWorkforceSlotLog(action, before, after);
      }
      if (table === 'tenant_users') {
        const name = after.full_name || before.full_name || after.name || before.name || after.email || before.email || 'Desconhecido';
        if (after._audit_summary) return String(after._audit_summary);
        if (action === 'INSERT') return `Cadastrou acesso de usuário "${name}"`;
        if (action === 'UPDATE') return `Editou acesso e permissões do usuário "${name}"`;
        if (action === 'DELETE') return `Removeu acesso de usuário "${name}"`;
      }
      if (table === 'rbac_profiles') {
        const profileName = after.name || before.name || 'Perfil RBAC';
        if (after._audit_summary) return String(after._audit_summary);
        if (action === 'INSERT') return `Criou o perfil de acesso RBAC "${profileName}"`;
        if (action === 'UPDATE') return `Atualizou a matriz de permissões do perfil "${profileName}"`;
        if (action === 'DELETE') return `Excluiu o perfil personalizado "${profileName}"`;
      }
      if (table === 'tenant_security_audit_logs') {
        return String(after.summary_pt_br || before.summary_pt_br || 'Registrou evento de auditoria de segurança');
      }
      if (table === 'cargos') {
        const name = after.name || before.name || 'Desconhecido';
        if (action === 'INSERT') return `Cadastrou o cargo "${name}"`;
        if (action === 'UPDATE') return `Editou o cargo "${name}"`;
        if (action === 'DELETE') return `Excluiu o cargo "${name}"`;
      }
      if (table === 'contacts') {
        const name = after.name || before.name || 'Desconhecido';
        if (action === 'INSERT') return `Criou o contato "${name}"`;
        if (action === 'UPDATE') return `Atualizou o contato "${name}"`;
        if (action === 'DELETE') return `Excluiu o contato "${name}"`;
      }
      if (table === 'bots') {
        const name = after.name || before.name || 'Desconhecido';
        if (action === 'INSERT') return `Criou o robô "${name}"`;
        if (action === 'UPDATE') return `Atualizou o robô "${name}"`;
        if (action === 'DELETE') return `Excluiu o robô "${name}"`;
      }
      if (table === 'automations' || table === 'tenant_automations') {
        const name = after.name || before.name || after.condition_text || before.condition_text || after.keyword || before.keyword || 'Desconhecida';
        if (action === 'INSERT') return `Criou regra de automação "${name}"`;
        if (action === 'UPDATE') return `Atualizou regra de automação "${name}"`;
        if (action === 'DELETE') return `Excluiu regra de automação "${name}"`;
      }
      if (table === 'checklists') {
        const title = after.title || before.title || 'Desconhecido';
        if (action === 'INSERT') return `Criou o checklist "${title}"`;
        if (action === 'UPDATE') return `Atualizou o checklist "${title}"`;
        if (action === 'DELETE') return `Excluiu o checklist "${title}"`;
      }
      if (table === 'units') {
        const name = after.name || before.name || 'Desconhecido';
        if (action === 'INSERT') return `Criou a unidade "${name}"`;
        if (action === 'UPDATE') return `Atualizou a unidade "${name}"`;
        if (action === 'DELETE') return `Excluiu a unidade "${name}"`;
      }
      if (table === 'sectors') {
        const name = after.name || before.name || 'Desconhecido';
        if (action === 'INSERT') return `Criou o setor "${name}"`;
        if (action === 'UPDATE') return `Atualizou o setor "${name}"`;
        if (action === 'DELETE') return `Excluiu o setor "${name}"`;
      }
      if (table === 'flows') {
        const name = after.name || before.name || 'Desconhecido';
        if (action === 'INSERT') return `Criou o fluxo de conversa "${name}"`;
        if (action === 'UPDATE') return `Atualizou o fluxo de conversa "${name}"`;
        if (action === 'DELETE') return `Excluiu o fluxo de conversa "${name}"`;
      }
      if (table === 'flow_versions') {
        if (action === 'INSERT') return 'Criou versão inicial do fluxo';
        if (action === 'UPDATE') return 'Publicou nova versão do fluxo';
        if (action === 'DELETE') return 'Excluiu versão do fluxo';
      }
      if (table === 'knowledge_documents') {
        const title = after.title || before.title || 'Desconhecido';
        if (action === 'INSERT') return `Adicionou documento "${title}" à base de conhecimento`;
        if (action === 'UPDATE') return `Re-vetorizou documento "${title}"`;
        if (action === 'DELETE') return `Removeu documento "${title}" da base de conhecimento`;
      }
      if (table === 'knowledge_corrections') {
        const query = after.user_query || before.user_query || 'Desconhecida';
        if (action === 'INSERT') return `Adicionou regra de correção para "${query}"`;
        if (action === 'DELETE') return `Removeu regra de correção para "${query}"`;
      }
      if (table === 'whatsapp_instances') {
        const name = after.display_name || before.display_name || 'Desconectada';
        if (action === 'INSERT') return `Criou a conexão de WhatsApp "${name}"`;
        if (action === 'UPDATE') return `Atualizou as configurações da conexão "${name}"`;
        if (action === 'DELETE') return `Excluiu a conexão de WhatsApp "${name}"`;
      }
      if (table === 'macros') {
        const title = after.title || before.title || 'Desconhecida';
        if (action === 'INSERT') return `Criou a macro "${title}"`;
        if (action === 'UPDATE') return `Atualizou a macro "${title}"`;
        if (action === 'DELETE') return `Excluiu a macro "${title}"`;
      }
      if (table === 'chat_folders') {
        const name = after.name || before.name || 'Desconhecida';
        if (action === 'INSERT') return `Criou a aba "${name}"`;
        if (action === 'UPDATE') return `Atualizou a aba "${name}"`;
        if (action === 'DELETE') return `Excluiu a aba "${name}"`;
      }
      if (table === 'labels' || table === 'tenant_labels') {
        const name = after.name || before.name || 'Desconhecida';
        if (action === 'INSERT') return `Criou a etiqueta "${name}"`;
        if (action === 'UPDATE') return `Atualizou a etiqueta "${name}"`;
        if (action === 'DELETE') return `Excluiu a etiqueta "${name}"`;
      }
      if (table === 'custom_attributes') {
        const name = after.name || before.name || 'Desconhecido';
        if (action === 'INSERT') return `Criou o atributo "${name}"`;
        if (action === 'UPDATE') return `Atualizou o atributo "${name}"`;
        if (action === 'DELETE') return `Excluiu o atributo "${name}"`;
      }
      if (table === 'companies') {
        if (action === 'UPDATE' && after.global_ai_enabled !== undefined && before.global_ai_enabled !== undefined) {
           return after.global_ai_enabled ? 'Ativou a inteligência artificial global' : 'Desativou a inteligência artificial global';
        }
        if (action === 'UPDATE') return `Atualizou configurações da empresa`;
      }
      if (table === 'appointments') {
        const title = after.title || before.title || 'Desconhecido';
        if (action === 'INSERT') return `Criou o compromisso "${title}"`;
        if (action === 'UPDATE') return `Atualizou o compromisso "${title}"`;
        if (action === 'DELETE') return `Excluiu o compromisso "${title}"`;
      }

      const friendlyTable = getTableLabel(log.table_name);
      // Default fallback
      if (action === 'INSERT') return `Adicionou registro em ${friendlyTable}`;
      if (action === 'UPDATE') return `Modificou registro em ${friendlyTable}`;
      if (action === 'DELETE') return `Removeu registro em ${friendlyTable}`;

    } catch (e) {
      return 'Operação não identificada';
    }
    return 'Operação não identificada';
  };

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const filteredLogs = logs.filter(log => {
    if (!normalizedSearch) return true;
    return (
      log.user_name?.toLowerCase().includes(normalizedSearch) ||
      log.table_name?.toLowerCase().includes(normalizedSearch) ||
      getTableLabel(log.table_name).toLowerCase().includes(normalizedSearch) ||
      log.action?.toLowerCase().includes(normalizedSearch) ||
      generateDescription(log).toLowerCase().includes(normalizedSearch)
    );
  });

  const filteredSecurityLogs = securityLogs.filter((item) => {
    if (securityCategory === 'logins_google') {
      const isAuth =
        item.eventCategory === 'auth' ||
        item.eventCategory === 'session' ||
        item.eventCategory === 'workspace_switch';
      if (!isAuth) return false;
    } else if (securityCategory === 'users_profiles') {
      const isUserOrProfile =
        item.eventCategory === 'user_lifecycle' ||
        item.eventCategory === 'rbac_profile' ||
        item.eventCategory === 'permission_change';
      if (!isUserOrProfile) return false;
    } else if (securityCategory === 'route_blocks') {
      const isBlock =
        item.eventAction === 'route_access_denied' ||
        item.eventAction === 'login_google_blocked' ||
        item.eventAction === 'login_blocked_inactive' ||
        item.severity === 'warning' ||
        item.severity === 'critical';
      if (!isBlock) return false;
    } else if (securityCategory === 'sensitive_access') {
      const isSens =
        item.eventCategory === 'sensitive_access' || item.eventCategory === 'operation_undo';
      if (!isSens) return false;
    }

    if (!normalizedSearch) return true;
    const haystack = [
      item.summaryPtBr,
      item.actorName,
      item.actorEmail,
      item.actorProfileName,
      item.targetLabel,
      item.eventAction,
      item.routePath,
      item.routeActivityPtBr,
      item.authMethod
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedSearch);
  });

  const getSeverityBadge = (severity: TenantSecurityAuditLogRecord['severity']) => {
    if (severity === 'critical') {
      return {
        label: 'Crítico',
        className: 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30'
      };
    }
    if (severity === 'warning') {
      return {
        label: 'Atenção',
        className: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30'
      };
    }
    return {
      label: 'Info',
      className: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
    };
  };

  const isCurrentTabLoading = activeTab === 'security' ? loadingSecurity : loading;

  return (
    <div className="flex-1 flex flex-col h-full bg-[#f0f2f5] dark:bg-[#111b21] overflow-hidden">
      
      {/* Header Premium */}
      <div className="bg-white/60 dark:bg-[#202c33]/85 backdrop-blur-xl flex flex-col justify-between px-6 py-4 border-b border-[#d1d7db] dark:border-[#222d34] flex-shrink-0 z-10 shadow-sm relative gap-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center text-white shadow-lg shadow-indigo-500/20 flex-shrink-0">
              <ShieldAlert size={20} />
            </div>
            <div>
              <h1 className="text-lg font-bold text-gray-800 dark:text-gray-100 leading-none">
                Central de Auditoria, Acessos & Logs
              </h1>
              <p className="text-xs text-gray-500 dark:text-[#aebac1] mt-1">
                Rastreabilidade completa de logins, Google OAuth, perfis RBAC, bloqueios de rota e alterações no banco.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full md:w-auto">
            <div className="relative flex-1 md:flex-initial">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-[#54656f] focus:text-indigo-500 transition-colors" size={16} />
              <input 
                type="text" 
                placeholder={
                  activeTab === 'security'
                    ? 'Buscar usuário, rota, login, perfil...'
                    : 'Buscar ação, tabela, registro...'
                }
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="w-full md:w-72 bg-white dark:bg-[#2a3942] border border-gray-200 dark:border-[#304046] rounded-xl pl-9 pr-4 py-2 text-sm outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-transparent dark:text-[#d1d7db] placeholder:text-gray-400 dark:placeholder:text-[#54656f] transition-all"
              />
            </div>
            <button 
              onClick={refreshActiveTab}
              title="Atualizar logs"
              className="p-2 bg-white dark:bg-[#2a3942] border border-gray-200 dark:border-[#304046] rounded-xl hover:bg-gray-50 dark:hover:bg-[#304046] transition-colors text-gray-600 dark:text-[#aebac1] flex-shrink-0"
            >
              <RefreshCw size={18} className={cn(isCurrentTabLoading && "animate-spin")} />
            </button>
          </div>
        </div>

        {/* 2 Abas Superiores da Central Unificada */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('security')}
            className={cn(
              "px-4 py-2 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-2 transition-all border",
              activeTab === 'security'
                ? "bg-indigo-600 text-white border-indigo-600 shadow-md shadow-indigo-500/20"
                : "bg-white dark:bg-[#111b21]/70 text-gray-600 dark:text-[#aebac1] border-gray-200 dark:border-[#304046] hover:bg-gray-50 dark:hover:bg-[#2a3942]"
            )}
          >
            <ShieldCheck size={16} />
            <span>🔐 Auditoria de Usuários, Logins & Sessões</span>
            <span className={cn(
              "px-2 py-0.5 rounded-full text-[10px] font-extrabold",
              activeTab === 'security' ? "bg-white/20 text-white" : "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400"
            )}>
              {securityLogs.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('operations')}
            className={cn(
              "px-4 py-2 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-2 transition-all border",
              activeTab === 'operations'
                ? "bg-indigo-600 text-white border-indigo-600 shadow-md shadow-indigo-500/20"
                : "bg-white dark:bg-[#111b21]/70 text-gray-600 dark:text-[#aebac1] border-gray-200 dark:border-[#304046] hover:bg-gray-50 dark:hover:bg-[#2a3942]"
            )}
          >
            <Database size={16} />
            <span>📋 Log Geral de Operações do Banco</span>
            <span className={cn(
              "px-2 py-0.5 rounded-full text-[10px] font-extrabold",
              activeTab === 'operations' ? "bg-white/20 text-white" : "bg-slate-500/10 text-slate-600 dark:text-slate-300"
            )}>
              {logs.length}
            </span>
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-8 relative">
        <div className="max-w-6xl mx-auto space-y-4">
          
          {activeTab === 'security' ? (
            <>
              {/* Filtros de Categoria de Segurança */}
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: 'all', label: 'Todos' },
                    { id: 'logins_google', label: 'Logins & Google' },
                    { id: 'users_profiles', label: 'Usuários & Perfis' },
                    { id: 'route_blocks', label: 'Bloqueios de Rota' },
                    { id: 'sensitive_access', label: 'Acessos Sensíveis' },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSecurityCategory(cat.id)}
                    className={cn(
                      "px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all",
                      securityCategory === cat.id
                        ? "bg-indigo-500/15 border-indigo-500/40 text-indigo-700 dark:text-indigo-300"
                        : "bg-white dark:bg-[#202c33] border-gray-200 dark:border-[#304046] text-gray-600 dark:text-[#aebac1] hover:bg-gray-50 dark:hover:bg-[#2a3942]"
                    )}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              {loadingSecurity ? (
                <div className="flex justify-center items-center h-64">
                  <RefreshCw className="animate-spin text-indigo-500" size={32} />
                </div>
              ) : filteredSecurityLogs.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-64 bg-white/50 dark:bg-[#202c33]/50 rounded-3xl border border-dashed border-gray-300 dark:border-[#304046]">
                  <ShieldCheck className="text-gray-400 dark:text-[#54656f] mb-4 opacity-50" size={48} />
                  <p className="text-gray-500 dark:text-[#aebac1] font-medium">
                    Nenhum evento de segurança encontrado para este filtro.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredSecurityLogs.map((ev) => {
                    const isExpanded = expandedSecurityRow === ev.id;
                    const sevBadge = getSeverityBadge(ev.severity);
                    const methodBadge = formatAuthMethodBadgePtBr(ev.authMethod);
                    const hasDetails =
                      ev.changedFields.length > 0 ||
                      Boolean(ev.beforeSnapshot) ||
                      Boolean(ev.afterSnapshot);

                    return (
                      <div
                        key={ev.id}
                        className={cn(
                          "bg-white dark:bg-[#202c33] rounded-2xl border border-gray-100 dark:border-[#222d34] shadow-sm overflow-hidden transition-all",
                          isExpanded && "ring-1 ring-indigo-500/40"
                        )}
                      >
                        <div
                          onClick={() =>
                            hasDetails && setExpandedSecurityRow(isExpanded ? null : ev.id)
                          }
                          className={cn(
                            "p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 transition-colors",
                            hasDetails && "cursor-pointer hover:bg-gray-50/70 dark:hover:bg-[#2a3942]/40"
                          )}
                        >
                          <div className="space-y-2 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={cn(
                                  "px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider border",
                                  sevBadge.className
                                )}
                              >
                                {sevBadge.label}
                              </span>
                              <span
                                className={cn(
                                  "px-2.5 py-0.5 rounded-lg text-[11px] font-bold border inline-flex items-center gap-1",
                                  methodBadge.className
                                )}
                              >
                                <Globe size={11} />
                                {methodBadge.label}
                              </span>
                              {ev.actorProfileName && (
                                <span className="px-2.5 py-0.5 rounded-lg text-[11px] font-bold bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20 inline-flex items-center gap-1">
                                  <UserCheck size={11} />
                                  {ev.actorProfileName}
                                </span>
                              )}
                            </div>

                            <p className="text-sm font-bold text-gray-800 dark:text-gray-100 leading-snug">
                              {ev.summaryPtBr}
                            </p>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-[#8696a0]">
                              <span>
                                Ator: <strong className="text-gray-700 dark:text-gray-200">{ev.actorName}</strong>
                                {ev.actorEmail && <span className="font-mono"> ({ev.actorEmail})</span>}
                              </span>
                              {(ev.routeActivityPtBr || ev.routePath) && (
                                <>
                                  <span>•</span>
                                  <span>
                                    Tela: <strong className="text-gray-700 dark:text-gray-300">{ev.routeActivityPtBr || ev.routePath}</strong>
                                    {ev.routePath && ev.routeActivityPtBr && (
                                      <span className="font-mono opacity-75"> ({ev.routePath})</span>
                                    )}
                                  </span>
                                </>
                              )}
                              {ev.userAgent && (
                                <>
                                  <span>•</span>
                                  <span className="inline-flex items-center gap-1" title={ev.userAgent}>
                                    <Monitor size={12} className="opacity-70" />
                                    {summarizeUserAgentPtBr(ev.userAgent)}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center justify-between lg:justify-end gap-3 shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-gray-100 dark:border-[#2a3942]">
                            <span className="text-xs font-mono text-gray-500 dark:text-[#8696a0]">
                              {format(new Date(ev.createdAt), 'dd/MM/yyyy HH:mm:ss')}
                            </span>
                            {hasDetails && (
                              <span className="text-gray-400 dark:text-[#8696a0]">
                                {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                              </span>
                            )}
                          </div>
                        </div>

                        {isExpanded && hasDetails && (
                          <div className="px-4 sm:px-6 pb-5 pt-3 bg-gray-50/80 dark:bg-[#111b21]/60 border-t border-gray-100 dark:border-[#222d34] space-y-4 animate-in fade-in duration-200">
                            {ev.changedFields.length > 0 && (
                              <div className="space-y-2">
                                <h4 className="text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-[#8696a0]">
                                  Diferenças Auditadas (Antes ➔ Depois)
                                </h4>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                  {ev.changedFields.map((cf: any, idx) => (
                                    <div
                                      key={idx}
                                      className={cn(
                                        "p-3 rounded-xl border text-xs flex flex-col gap-1",
                                        cf?.isSecurityCritical
                                          ? "bg-amber-500/5 border-amber-500/25"
                                          : "bg-white dark:bg-[#202c33] border-gray-200/70 dark:border-[#2a3942]"
                                      )}
                                    >
                                      <span className="font-bold text-gray-800 dark:text-gray-100">
                                        {String(cf?.label || cf?.field || 'Campo')}
                                      </span>
                                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                        <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-600 dark:text-rose-300 font-mono">
                                          {String(cf?.beforeFormatted ?? '—')}
                                        </span>
                                        <ArrowRight size={12} className="text-gray-400 shrink-0" />
                                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 font-mono">
                                          {String(cf?.afterFormatted ?? '—')}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {canViewSensitivePayloads && (ev.beforeSnapshot || ev.afterSnapshot) && (
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="space-y-1.5">
                                  <span className="text-[11px] font-bold uppercase text-gray-500 dark:text-[#8696a0] flex items-center gap-1.5">
                                    <History size={13} /> Snapshot Antes (Redigido)
                                  </span>
                                  <div className="bg-[#282c34] rounded-xl p-3 overflow-x-auto border border-gray-800 max-h-56">
                                    <pre className="text-[11px] text-green-400 font-mono">
                                      {ev.beforeSnapshot
                                        ? JSON.stringify(redactAnySnapshotDeep(ev.beforeSnapshot), null, 2)
                                        : 'null'}
                                    </pre>
                                  </div>
                                </div>
                                <div className="space-y-1.5">
                                  <span className="text-[11px] font-bold uppercase text-gray-500 dark:text-[#8696a0] flex items-center gap-1.5">
                                    <Database size={13} /> Snapshot Depois (Redigido)
                                  </span>
                                  <div className="bg-[#282c34] rounded-xl p-3 overflow-x-auto border border-gray-800 max-h-56">
                                    <pre className="text-[11px] text-blue-400 font-mono">
                                      {ev.afterSnapshot
                                        ? JSON.stringify(redactAnySnapshotDeep(ev.afterSnapshot), null, 2)
                                        : 'null'}
                                    </pre>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : loading ? (
            <div className="flex justify-center items-center h-64">
              <RefreshCw className="animate-spin text-indigo-500" size={32} />
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-64 bg-white/50 dark:bg-[#202c33]/50 rounded-3xl border border-dashed border-gray-300 dark:border-[#304046]">
              <Database className="text-gray-400 dark:text-[#54656f] mb-4 opacity-50" size={48} />
              <p className="text-gray-500 dark:text-[#aebac1] font-medium">Nenhum log encontrado.</p>
            </div>
          ) : (
            <>
              {/* Layout Desktop (Tabela) */}
              <div className="hidden md:block bg-white dark:bg-[#202c33] rounded-[24px] shadow-sm border border-gray-100 dark:border-[#222d34] overflow-x-auto">
                <table className="w-full min-w-[680px] text-left border-collapse">
                  <thead>
                    <tr className="bg-gray-50/50 dark:bg-[#111b21]/50 border-b border-gray-100 dark:border-[#222d34]">
                      <th className="px-4 py-3.5 text-xs font-semibold text-gray-500 dark:text-[#8696a0] uppercase tracking-wider w-10"></th>
                      <th className="px-4 py-3.5 text-xs font-semibold text-gray-500 dark:text-[#8696a0] uppercase tracking-wider whitespace-nowrap">Ação</th>
                      <th className="px-4 py-3.5 text-xs font-semibold text-gray-500 dark:text-[#8696a0] uppercase tracking-wider">Descrição</th>
                      <th className="px-4 py-3.5 text-xs font-semibold text-gray-500 dark:text-[#8696a0] uppercase tracking-wider whitespace-nowrap">Tabela</th>
                      <th className="px-4 py-3.5 text-xs font-semibold text-gray-500 dark:text-[#8696a0] uppercase tracking-wider whitespace-nowrap">Usuário</th>
                      <th className="px-4 py-3.5 text-xs font-semibold text-gray-500 dark:text-[#8696a0] uppercase tracking-wider text-right whitespace-nowrap">Data / Hora</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50 dark:divide-[#222d34]/50">
                    {filteredLogs.map(log => (
                      <React.Fragment key={log.id}>
                        <tr 
                          className={cn(
                            "group hover:bg-gray-50/80 dark:hover:bg-[#2a3942]/50 transition-colors cursor-pointer",
                            expandedRow === log.id && "bg-gray-50 dark:bg-[#2a3942]"
                          )}
                          onClick={() => setExpandedRow(expandedRow === log.id ? null : log.id)}
                        >
                          <td className="px-4 py-3.5">
                            <button className="text-gray-400 hover:text-indigo-500 transition-colors">
                              {expandedRow === log.id ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                            </button>
                          </td>
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <span className={cn(
                              "px-2.5 py-1 rounded-lg text-xs font-bold tracking-wide border inline-flex items-center gap-1.5",
                              getActionColor(log.action)
                            )}>
                              {log.action}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 text-sm font-medium text-gray-700 dark:text-[#d1d7db] max-w-[420px] truncate" title={generateDescription(log)}>
                            {generateDescription(log)}
                          </td>
                          <td className="px-4 py-3.5 text-sm font-medium text-gray-500 dark:text-[#8696a0] whitespace-nowrap">
                            <div className="flex items-center gap-1.5" title={log.table_name}>
                              <Database size={14} className="opacity-50 shrink-0" />
                              <span>{getTableLabel(log.table_name)}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3.5 text-sm text-gray-600 dark:text-[#aebac1] max-w-[160px] truncate">
                            {log.user_name || 'Sistema'}
                          </td>
                          <td className="px-4 py-3.5 text-sm text-gray-500 dark:text-[#8696a0] text-right font-mono whitespace-nowrap">
                            {format(new Date(log.created_at), 'dd/MM/yyyy HH:mm:ss')}
                          </td>
                        </tr>
                        {/* Expanded View */}
                        {expandedRow === log.id && (
                          <tr className="bg-gray-50 dark:bg-[#111b21]/80 border-b border-gray-100 dark:border-[#222d34]">
                            <td colSpan={6} className="px-8 py-6">
                              <div className="flex flex-col gap-6 animate-in fade-in slide-in-from-top-2 duration-300">
                                
                                <div className="grid grid-cols-2 gap-6">
                                  {/* Antes */}
                                  <div className="space-y-2">
                                    <h4 className="text-xs font-semibold text-gray-500 dark:text-[#8696a0] uppercase flex items-center gap-2">
                                      <History size={14} /> Estado Anterior (Antes)
                                    </h4>
                                    <div className="bg-[#282c34] rounded-xl p-4 overflow-x-auto border border-gray-800">
                                      <pre className="text-xs text-green-400 font-mono">
                                        {log.before_state
                                          ? JSON.stringify(redactAnySnapshotDeep(log.before_state), null, 2)
                                          : 'null'}
                                      </pre>
                                    </div>
                                  </div>
                                  {/* Depois */}
                                  <div className="space-y-2">
                                    <h4 className="text-xs font-semibold text-gray-500 dark:text-[#8696a0] uppercase flex items-center gap-2">
                                      <Database size={14} /> Estado Atual (Depois)
                                    </h4>
                                    <div className="bg-[#282c34] rounded-xl p-4 overflow-x-auto border border-gray-800">
                                      <pre className="text-xs text-blue-400 font-mono">
                                        {log.after_state
                                          ? JSON.stringify(redactAnySnapshotDeep(log.after_state), null, 2)
                                          : 'null'}
                                      </pre>
                                    </div>
                                  </div>
                                </div>

                                {/* Undo Action Container (Gated by audit_logs.delete_manage) */}
                                {canUndoOperations ? (
                                  <div className="flex justify-end pt-4 border-t border-gray-200 dark:border-[#304046]">
                                    <button 
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setUndoLog(log);
                                      }}
                                      disabled={log.action === 'INSERT' && !log.record_id}
                                      className="px-5 py-2.5 bg-gradient-to-r from-orange-500 to-red-500 hover:from-orange-600 hover:to-red-600 text-white text-sm font-semibold rounded-xl shadow-lg shadow-orange-500/20 flex items-center gap-2 transition-all transform hover:scale-105 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                      <Undo2 size={16} />
                                      Desfazer Operação
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-end gap-1.5 pt-3 border-t border-gray-200 dark:border-[#304046] text-xs text-gray-400 dark:text-[#8696a0]">
                                    <Lock size={13} />
                                    <span>Reversão de registros restrita a perfis com permissão de Gerenciar Auditoria.</span>
                                  </div>
                                )}

                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Layout Mobile (Duas Linhas por Registro) */}
              <div className="block md:hidden space-y-4 animate-in fade-in duration-300">
                {filteredLogs.map(log => {
                  const isExpanded = expandedRow === log.id;
                  return (
                    <div 
                      key={log.id} 
                      className={cn(
                        "bg-white dark:bg-[#202c33] rounded-2xl border border-gray-100 dark:border-[#222d34] overflow-hidden transition-all shadow-sm",
                        isExpanded && "ring-1 ring-indigo-500/50"
                      )}
                    >
                      {/* Item Header / Clickable Area */}
                      <div 
                        onClick={() => setExpandedRow(isExpanded ? null : log.id)}
                        className="p-4 cursor-pointer hover:bg-gray-50/50 dark:hover:bg-[#2a3942]/30 active:bg-gray-100 dark:active:bg-[#2a3942]/60 transition-colors space-y-2.5"
                      >
                        {/* Linha 1: Ação (Badge) + Descrição */}
                        <div className="flex items-start gap-2.5">
                          <span className={cn(
                            "px-2 py-0.5 rounded-md text-[10px] font-extrabold tracking-wider border shrink-0",
                            getActionColor(log.action)
                          )}>
                            {log.action}
                          </span>
                          <div className="text-sm font-bold text-gray-800 dark:text-gray-200 leading-tight">
                            {generateDescription(log)}
                          </div>
                        </div>

                        {/* Linha 2: Usuário, Tabela, Data e Chevron */}
                        <div className="flex items-center justify-between text-xs text-gray-500 dark:text-[#8696a0] pt-1">
                          <div className="flex flex-wrap items-center gap-1.5 leading-none">
                            <span className="font-medium text-gray-700 dark:text-[#aebac1] truncate max-w-[120px]">
                              {log.user_name || 'Sistema'}
                            </span>
                            <span>•</span>
                            <span className="flex items-center gap-1" title={log.table_name}>
                              <Database size={10} className="opacity-70" />
                              {getTableLabel(log.table_name)}
                            </span>
                            <span>•</span>
                            <span className="font-mono">
                              {format(new Date(log.created_at), 'dd/MM HH:mm')}
                            </span>
                          </div>
                          <div className="text-gray-400 dark:text-[#54656f] ml-2 shrink-0">
                            {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                          </div>
                        </div>
                      </div>

                      {/* Conteúdo Expandido Collapsible */}
                      {isExpanded && (
                        <div className="px-4 pb-4 pt-2 border-t border-gray-100 dark:border-[#222d34] bg-gray-50/50 dark:bg-[#111b21]/30 space-y-4 animate-in fade-in slide-in-from-top-1 duration-200">
                          <div className="grid grid-cols-1 gap-4">
                            {/* Antes */}
                            <div className="space-y-1">
                              <span className="text-[10px] font-bold text-gray-400 dark:text-[#8696a0] uppercase tracking-wider flex items-center gap-1">
                                <History size={12} /> Antes
                              </span>
                              <div className="bg-[#282c34] rounded-xl p-3 overflow-x-auto border border-gray-800/80">
                                <pre className="text-[11px] text-green-400 font-mono">
                                  {log.before_state
                                    ? JSON.stringify(redactAnySnapshotDeep(log.before_state), null, 2)
                                    : 'null'}
                                </pre>
                              </div>
                            </div>
                            
                            {/* Depois */}
                            <div className="space-y-1">
                              <span className="text-[10px] font-bold text-gray-400 dark:text-[#8696a0] uppercase tracking-wider flex items-center gap-1">
                                <Database size={12} /> Depois
                              </span>
                              <div className="bg-[#282c34] rounded-xl p-3 overflow-x-auto border border-gray-800/80">
                                <pre className="text-[11px] text-blue-400 font-mono">
                                  {log.after_state
                                    ? JSON.stringify(redactAnySnapshotDeep(log.after_state), null, 2)
                                    : 'null'}
                                </pre>
                              </div>
                            </div>
                          </div>

                          {/* Ação de Desfazer (Gated by audit_logs.delete_manage) */}
                          {canUndoOperations && (
                            <div className="flex justify-end pt-2">
                              <button 
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setUndoLog(log);
                                }}
                                disabled={log.action === 'INSERT' && !log.record_id}
                                className="w-full py-2.5 bg-gradient-to-r from-orange-500 to-red-500 hover:from-orange-600 hover:to-red-600 text-white text-xs font-bold rounded-xl shadow-md flex items-center justify-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-50"
                              >
                                <Undo2 size={14} />
                                Desfazer Operação
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

        </div>
      </div>

      {/* Modal de Reversão de Operação (Undo) */}
      {undoLog && (
        <div className="fixed inset-0 z-[9999] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#111b21] w-full max-w-md rounded-[24px] shadow-2xl overflow-hidden animate-in zoom-in-95 duration-300">
            {/* Header Modal */}
            <div className="bg-gradient-to-r from-red-500 to-orange-500 p-6 text-white relative">
              <button 
                onClick={() => setUndoLog(null)}
                className="absolute top-4 right-4 p-1 bg-black/20 hover:bg-black/40 rounded-full transition-colors"
              >
                <X size={20} />
              </button>
              <div className="w-12 h-12 bg-white/20 rounded-2xl flex items-center justify-center mb-4 backdrop-blur-md">
                <AlertTriangle size={24} />
              </div>
              <h2 className="text-xl font-bold">Desfazer Operação</h2>
              <p className="text-white/80 text-sm mt-1">
                Aviso: Restaurar dados do banco pode afetar registros vinculados a esta tabela.
              </p>
            </div>

            {/* Body Modal */}
            <div className="p-6 space-y-6">
              <div className="bg-orange-50 dark:bg-orange-500/10 border border-orange-200 dark:border-orange-500/20 rounded-xl p-4">
                <div className="text-sm text-orange-800 dark:text-orange-300">
                  <span className="font-semibold block mb-1">Operação Alvo:</span>
                  Ação <span className="font-bold">{undoLog.action}</span> em <span className="font-bold">{getTableLabel(undoLog.table_name)}</span> <span className="text-xs opacity-75">({undoLog.table_name})</span>.
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700 dark:text-gray-300 flex items-center gap-2">
                  <KeyRound size={16} className="text-gray-400" />
                  Senha Master (Permissão Requerida)
                </label>
                <input 
                  type="password"
                  value={undoPassword}
                  onChange={e => setUndoPassword(e.target.value)}
                  placeholder="Insira a senha de segurança..."
                  className="w-full bg-[#f0f2f5] dark:bg-[#202c33] border-none rounded-xl px-4 py-3 text-gray-800 dark:text-[#d1d7db] outline-none focus:ring-2 focus:ring-orange-500 transition-all placeholder:text-gray-400"
                />
                {undoError && <p className="text-red-500 text-xs mt-1 animate-in slide-in-from-top-1">{undoError}</p>}
              </div>

              {/* Actions */}
              <div className="pt-2 flex gap-3">
                <button 
                  onClick={() => setUndoLog(null)}
                  className="flex-1 py-3 bg-gray-100 dark:bg-[#202c33] hover:bg-gray-200 dark:hover:bg-[#2a3942] text-gray-700 dark:text-[#d1d7db] font-semibold rounded-xl transition-colors"
                >
                  Cancelar
                </button>
                <button 
                  onClick={handleUndo}
                  disabled={undoing || !undoPassword.trim()}
                  className="flex-1 py-3 bg-gradient-to-r from-red-500 to-orange-500 hover:from-red-600 hover:to-orange-600 text-white font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {undoing ? <RefreshCw size={18} className="animate-spin" /> : <Undo2 size={18} />}
                  Confirmar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
