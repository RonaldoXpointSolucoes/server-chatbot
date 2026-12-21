import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  BarChart3,
  Boxes,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  FileSpreadsheet,
  FileText,
  Filter,
  Layers,
  Link2,
  Loader2,
  PackagePlus,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Upload,
  UserCheck,
  Users,
  Wallet,
  X
} from 'lucide-react';
import type { CashSessionRow } from '../../services/cashReconciliationService';
import { formatCents } from '../../types/cashReconciliation';
import { formatDateBr, extractCashErrorMessage } from '../../utils/cashReconciliationServiceHelper.mjs';
import { formatCnpjMask, isValidCnpjFormat, sanitizeCnpjDigits } from '../../utils/cashPdvApiHelper.mjs';
import {
  CASH_FRACTIONAL_UNITS,
  CASH_WHOLE_UNITS,
  type CashAccountingListResponse,
  type CashCatalogUnit,
  type CashCmoResponse,
  type CashEmployeesListResponse,
  type CashInventoryListResponse,
  type CashInventorySnapshotRow,
  type CashNfeInvoiceRow,
  type CashNfeItemRow,
  type CashNfeListResponse,
  type CashProductCatalogRow,
  type CashProductItemType,
  type CashProductUpsertPayload,
  type CashProductsListResponse,
  type HrEmployeeRow
} from '../../types/cashErp';
import {
  CashErpServiceError,
  fetchAccountingDocuments,
  fetchCmoOverview,
  fetchEmployeesDossier,
  fetchInventorySnapshots,
  fetchNfeInvoices,
  fetchProductsCatalog,
  ingestAccountingFiles,
  ingestInventoryExcelFiles,
  ingestNfeXmlFiles,
  saveProductMapping,
  syncProductsFromPdv,
  updateEmployeeDossier,
  upsertCatalogProduct
} from '../../services/cashErpService';

export interface CashErpManagementViewProps {
  tenantId: string;
  companyName?: string;
  companyCnpj?: string;
  pdvApiKey?: string;
  sessions: CashSessionRow[];
  onBack: () => void;
  onOpenPdvApiModal?: () => void;
  notifyToast?: (msg: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
}

type ErpSubTabKey = 'nfe' | 'inventory' | 'hr' | 'cmo';
type CatalogTypeFilterKey = 'ALL' | 'PRODUTO' | 'M. PRIMA' | 'LOW_STOCK';

interface PendingDraftRowState {
  catalogProductId: string;
  conversionFactor: string;
}

interface CreateAndLinkDraft {
  item: CashNfeItemRow;
  name: string;
  itemType: CashProductItemType;
  category: string;
  baseUnit: CashCatalogUnit;
  conversionFactor: string;
  minStockQty: string;
  maxStockQty: string;
}

interface ProductFormState {
  id?: string;
  name: string;
  item_type: CashProductItemType;
  category: string;
  base_unit: CashCatalogUnit;
  pdv_codes_text: string;
  ean_codes_text: string;
  current_stock_qty: string;
  min_stock_qty: string;
  max_stock_qty: string;
  last_cost_reais: string;
  sale_price_reais: string;
}

interface EmployeeEditDraft {
  employee_code: string;
  full_name: string;
  cpf: string;
  cbo: string;
  role_title: string;
  department: string;
  admission_date: string;
  base_salary_reais: string;
  pdv_aliases_text: string;
  status: string;
}

const FRACTIONAL_UNIT_SET = new Set<string>(CASH_FRACTIONAL_UNITS);

const DOC_TYPE_LABELS: Record<string, string> = {
  gfd_fgts: 'GFD FGTS Digital',
  darf: 'DARF INSS / IRRF',
  holerite_mensal: 'Holerite Mensal',
  holerite_adiantamento: 'Adiantamento Quinzenal',
  holerite_13: 'Holerite 13º Salário',
  ponto_horas: 'Folha de Ponto / Extras',
  vales_dp: 'Vales DP',
  ferias: 'Férias'
};

function normalizeSearchStr(raw: unknown): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function parseLocaleFloat(raw: unknown, fallback = 0): number {
  const str = String(raw ?? '')
    .trim()
    .replace(/\s+/g, '');
  if (!str) return fallback;
  const clean = str.replace(/[^\d.,-]/g, '');
  if (!clean || clean === '-') return fallback;
  const lastComma = clean.lastIndexOf(',');
  const lastDot = clean.lastIndexOf('.');
  let normalized = clean;
  if (lastComma !== -1 && lastDot !== -1) {
    normalized = lastComma > lastDot ? clean.replace(/\./g, '').replace(',', '.') : clean.replace(/,/g, '');
  } else if (lastComma !== -1) {
    normalized = clean.replace(',', '.');
  }
  const num = Number.parseFloat(normalized);
  return Number.isFinite(num) ? num : fallback;
}

function parseReaisToCents(raw: unknown): number {
  const val = parseLocaleFloat(raw, 0);
  return Math.max(0, Math.round(val * 100));
}

function centsToReaisStr(cents?: number | null): string {
  const num = Number(cents || 0);
  if (!Number.isFinite(num) || num === 0) return '0,00';
  return (num / 100).toFixed(2).replace('.', ',');
}

function formatQty(val?: number | null, unit?: string | null): string {
  const n = Number(val || 0);
  const formatted = Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/\.?0+$/, '').replace('.', ',');
  return unit ? `${formatted} ${unit}` : formatted;
}

function getDefaultCompetence(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function loadTargetCmoPercent(tenantId: string): number {
  if (typeof window === 'undefined' || !window.localStorage || !tenantId) return 28;
  try {
    const raw = window.localStorage.getItem(`cash_erp_target_cmo_${tenantId}`);
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 95 ? parsed : 28;
  } catch {
    return 28;
  }
}

function saveTargetCmoPercent(tenantId: string, pct: number): void {
  if (typeof window === 'undefined' || !window.localStorage || !tenantId) return;
  try {
    window.localStorage.setItem(`cash_erp_target_cmo_${tenantId}`, String(pct));
  } catch {
    // Ignora quota localStorage
  }
}

function createEmptyProductForm(): ProductFormState {
  return {
    name: '',
    item_type: 'M. PRIMA',
    category: '',
    base_unit: 'UN',
    pdv_codes_text: '',
    ean_codes_text: '',
    current_stock_qty: '0',
    min_stock_qty: '0',
    max_stock_qty: '0',
    last_cost_reais: '0,00',
    sale_price_reais: '0,00'
  };
}

function productToFormState(p: CashProductCatalogRow): ProductFormState {
  return {
    id: p.id,
    name: p.name || '',
    item_type: p.item_type || 'M. PRIMA',
    category: p.category || '',
    base_unit: (p.base_unit || 'UN') as CashCatalogUnit,
    pdv_codes_text: Array.isArray(p.pdv_codes) ? p.pdv_codes.join(', ') : '',
    ean_codes_text: Array.isArray(p.ean_codes) ? p.ean_codes.join(', ') : '',
    current_stock_qty: String(p.current_stock_qty ?? 0),
    min_stock_qty: String(p.min_stock_qty ?? 0),
    max_stock_qty: String(p.max_stock_qty ?? 0),
    last_cost_reais: centsToReaisStr(p.last_cost_cents),
    sale_price_reais: centsToReaisStr(p.sale_price_cents)
  };
}

function employeeToEditDraft(emp: HrEmployeeRow): EmployeeEditDraft {
  return {
    employee_code: emp.employee_code || '',
    full_name: emp.full_name || '',
    cpf: emp.cpf || '',
    cbo: emp.cbo || '',
    role_title: emp.role_title || '',
    department: emp.department || '',
    admission_date: emp.admission_date ? String(emp.admission_date).slice(0, 10) : '',
    base_salary_reais: centsToReaisStr(emp.base_salary_cents),
    pdv_aliases_text: Array.isArray(emp.pdv_aliases) ? emp.pdv_aliases.join(', ') : '',
    status: emp.status || 'active'
  };
}

function inferDefaultConversionHint(item: CashNfeItemRow): string {
  const topSug = Array.isArray(item.suggestions) ? item.suggestions[0] : undefined;
  if (topSug?.suggestedConversionFactor && topSug.suggestedConversionFactor > 0) {
    return String(topSug.suggestedConversionFactor);
  }
  if (item.conversion_factor && item.conversion_factor > 0) {
    return String(item.conversion_factor);
  }
  const qCom = Number(item.commercial_qty || 0);
  const qTrib = Number(item.trib_qty || 0);
  if (qCom > 0 && qTrib > qCom && item.trib_unit !== item.commercial_unit) {
    return String(Number((qTrib / qCom).toFixed(4)));
  }
  return '1';
}

function resolveCurrentMonthRevenueFromSessions(sessions: CashSessionRow[], competence: string): number {
  const cleanComp = String(competence || '').trim();
  const matched = (sessions || []).filter((s) => String(s.reference_date || '').slice(0, 7) === cleanComp);
  const pool = matched.length > 0 ? matched : sessions || [];
  return pool.reduce((sum, s) => sum + Math.max(0, Number(s.system_total_cents || s.real_total_cents || 0)), 0);
}

export function CashErpManagementView({
  tenantId,
  companyName,
  companyCnpj = '',
  pdvApiKey = '',
  sessions,
  onBack,
  onOpenPdvApiModal,
  notifyToast
}: CashErpManagementViewProps) {
  const cleanCnpj = useMemo(() => sanitizeCnpjDigits(companyCnpj), [companyCnpj]);
  const hasValidCnpj = useMemo(() => isValidCnpjFormat(cleanCnpj), [cleanCnpj]);

  const [activeTab, setActiveTab] = useState<ErpSubTabKey>('nfe');
  const [isLoadingAll, setIsLoadingAll] = useState(false);
  const [serviceNotice, setServiceNotice] = useState<{
    message: string;
    needsServerDeploy?: boolean;
    needsApiKeyOrLogin?: boolean;
  } | null>(null);
  const [copiedTextId, setCopiedTextId] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Dados carregados dos 4 domínios
  const [nfeData, setNfeData] = useState<CashNfeListResponse | null>(null);
  const [productsData, setProductsData] = useState<CashProductsListResponse | null>(null);
  const [inventoryData, setInventoryData] = useState<CashInventoryListResponse | null>(null);
  const [accountingData, setAccountingData] = useState<CashAccountingListResponse | null>(null);
  const [employeesData, setEmployeesData] = useState<CashEmployeesListResponse | null>(null);
  const [cmoData, setCmoData] = useState<CashCmoResponse | null>(null);

  // Aba 1: NF-e & Fila Manual
  const [isUploadingNfe, setIsUploadingNfe] = useState(false);
  const [nfeBatchProgress, setNfeBatchProgress] = useState<{
    currentBatch: number;
    totalBatches: number;
    processedFiles: number;
    totalFiles: number;
  } | null>(null);
  const [isDraggingNfe, setIsDraggingNfe] = useState(false);
  const [nfeUploadSummary, setNfeUploadSummary] = useState<{
    created: number;
    duplicates: number;
    autoMatched: number;
    manualPending: number;
    movements: number;
  } | null>(null);
  const [pendingSearch, setPendingSearch] = useState('');
  const [pendingDrafts, setPendingDrafts] = useState<Record<string, PendingDraftRowState>>({});
  const [mappingBusyItemId, setMappingBusyItemId] = useState<string | null>(null);
  const [createAndLinkModal, setCreateAndLinkModal] = useState<CreateAndLinkDraft | null>(null);
  const [expandedInvoiceIds, setExpandedInvoiceIds] = useState<Record<string, boolean>>({});
  const [nfeInvoiceSearch, setNfeInvoiceSearch] = useState('');

  // Aba 2: Catálogo PDV & CMV
  const [isSyncingPdv, setIsSyncingPdv] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogTypeFilter, setCatalogTypeFilter] = useState<CatalogTypeFilterKey>('ALL');
  const [showProductForm, setShowProductForm] = useState(false);
  const [productForm, setProductForm] = useState<ProductFormState>(() => createEmptyProductForm());
  const [isSavingProduct, setIsSavingProduct] = useState(false);
  const [isUploadingInventory, setIsUploadingInventory] = useState(false);
  const [isDraggingInventory, setIsDraggingInventory] = useState(false);
  const [useAdjustedCmv, setUseAdjustedCmv] = useState(true);
  const [customRevenueReais, setCustomRevenueReais] = useState('');
  const [expandedSnapshotId, setExpandedSnapshotId] = useState<string | null>(null);

  // Aba 3: Folha, DP & Colaboradores
  const [isUploadingAccounting, setIsUploadingAccounting] = useState(false);
  const [isDraggingAccounting, setIsDraggingAccounting] = useState(false);
  const [accountingCompetenceInput, setAccountingCompetenceInput] = useState('');
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null);
  const [employeeDraft, setEmployeeDraft] = useState<EmployeeEditDraft | null>(null);
  const [isSavingEmployee, setIsSavingEmployee] = useState(false);

  // Aba 4: Painel CMO & Prime Cost
  const [cmoCompetence, setCmoCompetence] = useState<string>(() => getDefaultCompetence());
  const [targetCmoPercent, setTargetCmoPercent] = useState<number>(() => loadTargetCmoPercent(tenantId));
  const [targetCmoInput, setTargetCmoInput] = useState<string>(() => String(loadTargetCmoPercent(tenantId)));
  const [isLoadingCmo, setIsLoadingCmo] = useState(false);

  const nfeInputRef = useRef<HTMLInputElement | null>(null);
  const inventoryInputRef = useRef<HTMLInputElement | null>(null);
  const accountingInputRef = useRef<HTMLInputElement | null>(null);
  const activeTenantRef = useRef<string>(tenantId);
  activeTenantRef.current = tenantId;
  const cmoCompetenceRef = useRef<string>(cmoCompetence);
  cmoCompetenceRef.current = cmoCompetence;
  const targetCmoPercentRef = useRef<number>(targetCmoPercent);
  targetCmoPercentRef.current = targetCmoPercent;

  const emitToast = useCallback(
    (msg: string, type: 'success' | 'error' | 'info' | 'warning' = 'info') => {
      if (notifyToast) {
        notifyToast(msg, type);
      }
    },
    [notifyToast]
  );

  const copyText = useCallback(
    async (id: string, value: string) => {
      try {
        await navigator.clipboard.writeText(value);
        setCopiedTextId(id);
        window.setTimeout(() => setCopiedTextId((prev) => (prev === id ? null : prev)), 1800);
      } catch {
        emitToast('Não foi possível copiar para a área de transferência.', 'error');
      }
    },
    [emitToast]
  );

  // Reset de estado ao trocar de empresa
  useEffect(() => {
    const loadedTarget = loadTargetCmoPercent(tenantId);
    setTargetCmoPercent(loadedTarget);
    setTargetCmoInput(String(loadedTarget));
    setNfeData(null);
    setProductsData(null);
    setInventoryData(null);
    setAccountingData(null);
    setEmployeesData(null);
    setCmoData(null);
    setPendingDrafts({});
    setExpandedInvoiceIds({});
    setNfeUploadSummary(null);
    setSelectedEmployeeId(null);
    setEmployeeDraft(null);
    setServiceNotice(null);
    setShowProductForm(false);
    setCreateAndLinkModal(null);
  }, [tenantId]);

  const loadAllErpData = useCallback(async () => {
    const reqTenantId = tenantId;
    if (!reqTenantId || !hasValidCnpj) {
      setIsLoadingAll(false);
      return;
    }

    setIsLoadingAll(true);
    setServiceNotice(null);
    try {
      const [nfeRes, prodRes, invRes, accRes, empRes, cmoRes] = await Promise.all([
        fetchNfeInvoices({ tenantId: reqTenantId, cnpj: cleanCnpj, apiKey: pdvApiKey, status: 'all', limit: 60 }),
        fetchProductsCatalog({ tenantId: reqTenantId, cnpj: cleanCnpj, apiKey: pdvApiKey, includeMappings: true }),
        fetchInventorySnapshots({ tenantId: reqTenantId, cnpj: cleanCnpj, apiKey: pdvApiKey, limit: 20 }),
        fetchAccountingDocuments({ tenantId: reqTenantId, cnpj: cleanCnpj, apiKey: pdvApiKey, limit: 50 }),
        fetchEmployeesDossier({ tenantId: reqTenantId, cnpj: cleanCnpj, apiKey: pdvApiKey, includeMovements: true }),
        fetchCmoOverview({
          tenantId: reqTenantId,
          cnpj: cleanCnpj,
          apiKey: pdvApiKey,
          competence: cmoCompetenceRef.current || undefined,
          targetCmoPercent: targetCmoPercentRef.current
        })
      ]);

      if (activeTenantRef.current !== reqTenantId) return;

      setNfeData(nfeRes);
      setProductsData(prodRes);
      setInventoryData(invRes);
      setAccountingData(accRes);
      setEmployeesData(empRes);
      setCmoData(cmoRes);

      if (cmoRes.cmo_overview?.competence && !cmoCompetenceRef.current) {
        setCmoCompetence(cmoRes.cmo_overview.competence);
      }

      const firstFallbackWarning = [nfeRes, prodRes, invRes, accRes, empRes, cmoRes].find((r) => r.warning);
      if (firstFallbackWarning?.warning) {
        setServiceNotice({
          message: firstFallbackWarning.warning,
          needsServerDeploy: Boolean(firstFallbackWarning.needsServerDeploy)
        });
      }
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      const erpErr = err instanceof CashErpServiceError ? err : null;
      const msg = extractCashErrorMessage(err, 'Não foi possível carregar os dados do módulo ERP.');
      setServiceNotice({
        message: msg,
        needsServerDeploy: Boolean(erpErr?.needsServerDeploy),
        needsApiKeyOrLogin: Boolean(erpErr?.needsApiKeyOrLogin)
      });
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsLoadingAll(false);
      }
    }
  }, [tenantId, hasValidCnpj, cleanCnpj, pdvApiKey]);

  useEffect(() => {
    void reloadNonce;
    void loadAllErpData();
  }, [loadAllErpData, reloadNonce]);

  const invoices = useMemo(() => nfeData?.invoices || [], [nfeData]);
  const pendingItems = useMemo(() => nfeData?.pending_items || [], [nfeData]);
  const products = useMemo(() => productsData?.products || [], [productsData]);
  const mappings = useMemo(() => productsData?.mappings || [], [productsData]);
  const snapshots = useMemo(() => inventoryData?.snapshots || [], [inventoryData]);
  const anomalies = useMemo(() => inventoryData?.anomalies || [], [inventoryData]);
  const latestCmv = inventoryData?.latest_cmv || null;
  const accountingDocs = useMemo(() => accountingData?.documents || [], [accountingData]);
  const employees = useMemo(() => employeesData?.employees || [], [employeesData]);
  const cmoOverview = cmoData?.cmo_overview || null;

  // Inicializa drafts da fila manual a partir das sugestões ranqueadas
  useEffect(() => {
    if (pendingItems.length === 0) return;
    setPendingDrafts((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const item of pendingItems) {
        if (!next[item.id]) {
          const topSug = Array.isArray(item.suggestions) ? item.suggestions[0] : undefined;
          next[item.id] = {
            catalogProductId: topSug?.productId || '',
            conversionFactor: inferDefaultConversionHint(item)
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [pendingItems]);

  // Mantém seleção válida na lista de colaboradores
  useEffect(() => {
    if (employees.length === 0) {
      setSelectedEmployeeId(null);
      setEmployeeDraft(null);
      return;
    }
    const current = selectedEmployeeId ? employees.find((e) => e.id === selectedEmployeeId) : null;
    if (!current) {
      setSelectedEmployeeId(employees[0].id);
      setEmployeeDraft(employeeToEditDraft(employees[0]));
    }
  }, [employees, selectedEmployeeId]);

  const selectedEmployee = useMemo(
    () => (selectedEmployeeId ? employees.find((e) => e.id === selectedEmployeeId) || null : null),
    [employees, selectedEmployeeId]
  );

  // Competências disponíveis nos documentos + mês atual
  const availableCompetences = useMemo(() => {
    const set = new Set<string>([getDefaultCompetence()]);
    for (const d of accountingDocs) {
      if (d.competence && /^\d{4}-\d{2}/.test(d.competence)) set.add(d.competence.slice(0, 7));
    }
    for (const s of sessions) {
      if (s.reference_date) set.add(String(s.reference_date).slice(0, 7));
    }
    return Array.from(set).sort().reverse();
  }, [accountingDocs, sessions]);

  const handleSelectEmployee = (emp: HrEmployeeRow) => {
    setSelectedEmployeeId(emp.id);
    setEmployeeDraft(employeeToEditDraft(emp));
  };

  // ============================================================================
  // HANDLERS ABA 1: NF-E XML & FILA MANUAL
  // ============================================================================
  const handleUploadNfeFiles = async (fileList: FileList | File[] | null) => {
    if (!fileList || fileList.length === 0 || isUploadingNfe) return;
    if (!hasValidCnpj) {
      emitToast('Cadastre o CNPJ da loja em Menu & Ações ➔ API PDV antes de importar XMLs NF-e.', 'warning');
      onOpenPdvApiModal?.();
      return;
    }
    const files = Array.from(fileList);
    setIsUploadingNfe(true);
    setNfeBatchProgress(null);
    try {
      const res = await ingestNfeXmlFiles({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey,
        files,
        onBatchProgress: (progress) => setNfeBatchProgress(progress)
      });
      setNfeUploadSummary({
        created: res.created_count,
        duplicates: res.duplicates_skipped,
        autoMatched: res.auto_matched_count,
        manualPending: res.manual_pending_count,
        movements: res.movements_created
      });
      emitToast(
        `NF-e XML: ${res.created_count} importada(s), ${res.duplicates_skipped} duplicada(s) bloqueada(s), ${res.auto_matched_count} vínculo(s) auto e ${res.manual_pending_count} pendente(s) na fila manual.`,
        res.created_count > 0 ? 'success' : 'info'
      );
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      const erpErr = err instanceof CashErpServiceError ? err : null;
      const msg = extractCashErrorMessage(err, 'Falha ao processar XMLs de NF-e.');
      setServiceNotice({
        message: msg,
        needsServerDeploy: Boolean(erpErr?.needsServerDeploy),
        needsApiKeyOrLogin: Boolean(erpErr?.needsApiKeyOrLogin)
      });
      emitToast(msg, 'error');
    } finally {
      setIsUploadingNfe(false);
      setNfeBatchProgress(null);
      if (nfeInputRef.current) nfeInputRef.current.value = '';
    }
  };

  const handleLinkPendingItem = async (item: CashNfeItemRow) => {
    if (mappingBusyItemId || !hasValidCnpj) return;
    const draft = pendingDrafts[item.id] || {
      catalogProductId: item.suggestions?.[0]?.productId || '',
      conversionFactor: inferDefaultConversionHint(item)
    };
    if (!draft.catalogProductId) {
      emitToast('Selecione um produto do catálogo (ou clique em "+ Criar Produto no Catálogo e Vincular").', 'warning');
      return;
    }
    const factor = parseLocaleFloat(draft.conversionFactor, 1);
    if (!Number.isFinite(factor) || factor <= 0) {
      emitToast('Informe um fator de conversão maior que zero (ex.: 5 para 1 CX = 5 KG).', 'warning');
      return;
    }

    setMappingBusyItemId(item.id);
    try {
      const res = await saveProductMapping({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey,
        payload: {
          nfe_item_id: item.id,
          catalog_product_id: draft.catalogProductId,
          conversion_factor: factor
        }
      });
      emitToast(
        `Regra salva! ${res.resolved_items_count} item(ns) resolvido(s) e ${res.movements_created} movimentação(ões) aplicada(s) no estoque.`,
        'success'
      );
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      emitToast(extractCashErrorMessage(err, 'Erro ao vincular item NF-e ao catálogo.'), 'error');
    } finally {
      setMappingBusyItemId(null);
    }
  };

  const handleIgnorePendingItem = async (item: CashNfeItemRow) => {
    if (mappingBusyItemId || !hasValidCnpj) return;
    setMappingBusyItemId(item.id);
    try {
      await saveProductMapping({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey,
        payload: {
          nfe_item_id: item.id,
          ignore: true
        }
      });
      emitToast(`Item "${item.description}" marcado como ignorado na fila manual.`, 'info');
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      emitToast(extractCashErrorMessage(err, 'Erro ao ignorar item da NF-e.'), 'error');
    } finally {
      setMappingBusyItemId(null);
    }
  };

  const handleOpenCreateAndLink = (item: CashNfeItemRow) => {
    const inferredUnit = (item.trib_unit || item.commercial_unit || 'UN').toUpperCase();
    const validUnit = (
      CASH_WHOLE_UNITS.includes(inferredUnit as never) || CASH_FRACTIONAL_UNITS.includes(inferredUnit as never)
        ? inferredUnit
        : 'UN'
    ) as CashCatalogUnit;
    setCreateAndLinkModal({
      item,
      name: item.description || '',
      itemType: 'M. PRIMA',
      category: '',
      baseUnit: validUnit,
      conversionFactor: inferDefaultConversionHint(item),
      minStockQty: '0',
      maxStockQty: '0'
    });
  };

  const handleConfirmCreateAndLink = async () => {
    if (!createAndLinkModal || mappingBusyItemId || !hasValidCnpj) return;
    const prodName = createAndLinkModal.name.trim();
    if (!prodName) {
      emitToast('Informe o nome do produto para cadastrar no catálogo.', 'warning');
      return;
    }
    const factor = parseLocaleFloat(createAndLinkModal.conversionFactor, 1);
    if (!Number.isFinite(factor) || factor <= 0) {
      emitToast('Informe um fator de conversão válido maior que zero.', 'warning');
      return;
    }

    setMappingBusyItemId(createAndLinkModal.item.id);
    try {
      const res = await saveProductMapping({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey,
        payload: {
          nfe_item_id: createAndLinkModal.item.id,
          conversion_factor: factor,
          create_product: {
            name: prodName,
            item_type: createAndLinkModal.itemType,
            category: createAndLinkModal.category.trim() || null,
            base_unit: createAndLinkModal.baseUnit,
            allow_fractional: FRACTIONAL_UNIT_SET.has(createAndLinkModal.baseUnit),
            min_stock_qty: Math.max(0, parseLocaleFloat(createAndLinkModal.minStockQty, 0)),
            max_stock_qty: Math.max(0, parseLocaleFloat(createAndLinkModal.maxStockQty, 0))
          }
        }
      });
      setCreateAndLinkModal(null);
      emitToast(
        `Produto "${prodName}" criado, regra salva e ${res.resolved_items_count} item(ns) vinculado(s) ao estoque!`,
        'success'
      );
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      emitToast(extractCashErrorMessage(err, 'Erro ao criar produto e vincular item NF-e.'), 'error');
    } finally {
      setMappingBusyItemId(null);
    }
  };

  // ============================================================================
  // HANDLERS ABA 2: CATÁLOGO PDV & CONTAGEM SEMANAL CMV
  // ============================================================================
  const handleSyncFromPdv = async () => {
    if (isSyncingPdv || !hasValidCnpj) {
      if (!hasValidCnpj) onOpenPdvApiModal?.();
      return;
    }
    setIsSyncingPdv(true);
    try {
      const res = await syncProductsFromPdv({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey
      });
      emitToast(
        `Catálogo PDV sincronizado! ${res.sessions_scanned} caixa(s) varrido(s): ${res.created_count} produto(s) novo(s) e ${res.updated_count} atualizado(s).`,
        'success'
      );
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      emitToast(extractCashErrorMessage(err, 'Falha ao sincronizar produtos vendidos do PDV.'), 'error');
    } finally {
      setIsSyncingPdv(false);
    }
  };

  const handleSaveCatalogProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingProduct || !hasValidCnpj) return;
    const cleanName = productForm.name.trim();
    if (!cleanName) {
      emitToast('Informe o nome do produto ou matéria-prima.', 'warning');
      return;
    }

    const payload: CashProductUpsertPayload = {
      ...(productForm.id ? { id: productForm.id } : {}),
      name: cleanName,
      item_type: productForm.item_type,
      category: productForm.category.trim() || null,
      base_unit: productForm.base_unit,
      allow_fractional: FRACTIONAL_UNIT_SET.has(productForm.base_unit),
      pdv_codes: productForm.pdv_codes_text
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
      ean_codes: productForm.ean_codes_text
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
      current_stock_qty: Math.max(0, parseLocaleFloat(productForm.current_stock_qty, 0)),
      min_stock_qty: Math.max(0, parseLocaleFloat(productForm.min_stock_qty, 0)),
      max_stock_qty: Math.max(0, parseLocaleFloat(productForm.max_stock_qty, 0)),
      last_cost_cents: parseReaisToCents(productForm.last_cost_reais),
      sale_price_cents: parseReaisToCents(productForm.sale_price_reais)
    };

    setIsSavingProduct(true);
    try {
      const res = await upsertCatalogProduct({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey,
        product: payload
      });
      emitToast(
        res.action === 'updated'
          ? `Produto "${res.product.name}" atualizado no catálogo!`
          : `Produto "${res.product.name}" adicionado ao catálogo!`,
        'success'
      );
      setShowProductForm(false);
      setProductForm(createEmptyProductForm());
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      emitToast(extractCashErrorMessage(err, 'Erro ao salvar produto no catálogo.'), 'error');
    } finally {
      setIsSavingProduct(false);
    }
  };

  const handleUploadInventoryExcel = async (fileList: FileList | File[] | null) => {
    if (!fileList || fileList.length === 0 || isUploadingInventory) return;
    if (!hasValidCnpj) {
      onOpenPdvApiModal?.();
      return;
    }
    const files = Array.from(fileList);
    const customRevCents = customRevenueReais.trim() ? parseReaisToCents(customRevenueReais) : undefined;
    setIsUploadingInventory(true);
    try {
      const res = await ingestInventoryExcelFiles({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey,
        files,
        revenueCents: customRevCents,
        useAdjusted: useAdjustedCmv
      });
      emitToast(
        `Contagem Excel: ${res.created_count} planilha(s) salva(s), ${res.duplicates_skipped} duplicada(s), ${res.anomalies.length} anomalia(s) detectada(s).`,
        res.anomalies.length > 0 ? 'warning' : 'success'
      );
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      emitToast(extractCashErrorMessage(err, 'Erro ao processar planilha semanal de CMV / Compras.'), 'error');
    } finally {
      setIsUploadingInventory(false);
      if (inventoryInputRef.current) inventoryInputRef.current.value = '';
    }
  };

  // ============================================================================
  // HANDLERS ABA 3: FOLHA, DP & COLABORADORES
  // ============================================================================
  const handleUploadAccountingFiles = async (fileList: FileList | File[] | null) => {
    if (!fileList || fileList.length === 0 || isUploadingAccounting) return;
    if (!hasValidCnpj) {
      onOpenPdvApiModal?.();
      return;
    }
    const files = Array.from(fileList);
    setIsUploadingAccounting(true);
    try {
      const res = await ingestAccountingFiles({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey,
        files,
        competence: accountingCompetenceInput.trim() || undefined
      });
      emitToast(
        `DP & Contabilidade: ${res.created_count} documento(s) processado(s), ${res.duplicates_skipped} duplicado(s), ${res.employees_synced} colaborador(es) sincronizado(s).`,
        res.created_count > 0 ? 'success' : 'info'
      );
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      emitToast(extractCashErrorMessage(err, 'Erro ao processar documentos de DP/Contabilidade.'), 'error');
    } finally {
      setIsUploadingAccounting(false);
      if (accountingInputRef.current) accountingInputRef.current.value = '';
    }
  };

  const handleSaveEmployeeEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmployee || !employeeDraft || isSavingEmployee || !hasValidCnpj) return;
    if (!employeeDraft.full_name.trim()) {
      emitToast('O nome do colaborador é obrigatório.', 'warning');
      return;
    }

    setIsSavingEmployee(true);
    try {
      await updateEmployeeDossier({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey,
        employeeId: selectedEmployee.id,
        patch: {
          employee_code: employeeDraft.employee_code.trim() || null,
          full_name: employeeDraft.full_name.trim(),
          cpf: employeeDraft.cpf.trim() || null,
          cbo: employeeDraft.cbo.trim() || null,
          role_title: employeeDraft.role_title.trim() || null,
          department: employeeDraft.department.trim() || null,
          admission_date: employeeDraft.admission_date.trim() || null,
          base_salary_cents: parseReaisToCents(employeeDraft.base_salary_reais),
          pdv_aliases: employeeDraft.pdv_aliases_text
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean),
          status: employeeDraft.status || 'active'
        }
      });
      emitToast(`Dossiê de "${employeeDraft.full_name.trim()}" atualizado com sucesso!`, 'success');
      setReloadNonce((n) => n + 1);
    } catch (err: unknown) {
      emitToast(extractCashErrorMessage(err, 'Erro ao salvar cadastro do colaborador.'), 'error');
    } finally {
      setIsSavingEmployee(false);
    }
  };

  // ============================================================================
  // HANDLERS ABA 4: PAINEL CMO & PRIME COST
  // ============================================================================
  const handleRefreshCmoWithTarget = async (nextCompetence?: string, nextTargetPct?: number) => {
    if (!hasValidCnpj) return;
    const comp = nextCompetence ?? cmoCompetence;
    const parsedPct = nextTargetPct ?? Math.min(95, Math.max(1, parseLocaleFloat(targetCmoInput, targetCmoPercent)));
    setTargetCmoPercent(parsedPct);
    setTargetCmoInput(String(parsedPct));
    saveTargetCmoPercent(tenantId, parsedPct);

    setIsLoadingCmo(true);
    try {
      const res = await fetchCmoOverview({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: pdvApiKey,
        competence: comp,
        targetCmoPercent: parsedPct
      });
      setCmoData(res);
      emitToast(`Painel CMO atualizado (${comp} • Meta ${parsedPct}%).`, 'success');
    } catch (err: unknown) {
      emitToast(extractCashErrorMessage(err, 'Erro ao recalcular Painel CMO.'), 'error');
    } finally {
      setIsLoadingCmo(false);
    }
  };

  // Filtros e KPIs derivados
  const filteredPendingItems = useMemo(() => {
    const q = normalizeSearchStr(pendingSearch);
    if (!q) return pendingItems;
    return pendingItems.filter((it) =>
      normalizeSearchStr(
        [it.description, it.supplier_item_code, it.ean, it.supplier_name, it.invoice_number, it.cfop].join(' ')
      ).includes(q)
    );
  }, [pendingItems, pendingSearch]);

  const filteredInvoices = useMemo(() => {
    const q = normalizeSearchStr(nfeInvoiceSearch);
    if (!q) return invoices;
    return invoices.filter((inv) =>
      normalizeSearchStr(
        [inv.supplier_name, inv.supplier_cnpj, inv.nfe_number, inv.access_key, inv.cfop_summary, inv.file_name].join(' ')
      ).includes(q)
    );
  }, [invoices, nfeInvoiceSearch]);

  const lowStockCount = useMemo(
    () =>
      products.filter(
        (p) => Number(p.min_stock_qty || 0) > 0 && Number(p.current_stock_qty || 0) < Number(p.min_stock_qty || 0)
      ).length,
    [products]
  );

  const filteredProducts = useMemo(() => {
    const q = normalizeSearchStr(catalogSearch);
    return products.filter((p) => {
      if (catalogTypeFilter === 'PRODUTO' && String(p.item_type || '').toUpperCase() !== 'PRODUTO') return false;
      if (catalogTypeFilter === 'M. PRIMA' && String(p.item_type || '').toUpperCase() !== 'M. PRIMA') return false;
      if (
        catalogTypeFilter === 'LOW_STOCK' &&
        !(Number(p.min_stock_qty || 0) > 0 && Number(p.current_stock_qty || 0) < Number(p.min_stock_qty || 0))
      ) {
        return false;
      }
      if (!q) return true;
      return normalizeSearchStr(
        [
          p.name,
          p.category,
          p.base_unit,
          p.default_supplier_name,
          ...(Array.isArray(p.pdv_codes) ? p.pdv_codes : []),
          ...(Array.isArray(p.ean_codes) ? p.ean_codes : [])
        ].join(' ')
      ).includes(q);
    });
  }, [products, catalogSearch, catalogTypeFilter]);

  const filteredEmployees = useMemo(() => {
    const q = normalizeSearchStr(employeeSearch);
    if (!q) return employees;
    return employees.filter((emp) =>
      normalizeSearchStr(
        [
          emp.full_name,
          emp.employee_code,
          emp.cbo,
          emp.role_title,
          emp.department,
          ...(Array.isArray(emp.pdv_aliases) ? emp.pdv_aliases : [])
        ].join(' ')
      ).includes(q)
    );
  }, [employees, employeeSearch]);

  const totalNfeAmountCents = useMemo(
    () => Number(nfeData?.stats?.total_cents ?? invoices.reduce((s, inv) => s + Number(inv.total_cents || 0), 0)),
    [nfeData, invoices]
  );

  const cmvGrossCents = Number(latestCmv?.cmvGrossCents ?? latestCmv?.cmv_gross_cents ?? 0);
  const cmvAdjustedCents = Number(latestCmv?.cmvAdjustedCents ?? latestCmv?.cmv_adjusted_cents ?? cmvGrossCents);
  const activeCmvPercent = Number(
    useAdjustedCmv
      ? (latestCmv?.cmvPercentAdjusted ?? latestCmv?.cmvPercent ?? latestCmv?.cmv_percent ?? 0)
      : (latestCmv?.cmvPercentGross ?? latestCmv?.cmv_percent ?? latestCmv?.cmvPercent ?? 0)
  );
  const cmoDisplayCmvPercent = Number(cmoData?.revenue_sources?.cmv_percent ?? activeCmvPercent ?? 0);
  const cmoPercent = Number(cmoOverview?.cmoPercent || 0);
  const primeCostPercent = Number(
    cmoOverview?.primeCostPercent || Number((cmoDisplayCmvPercent + cmoPercent).toFixed(2))
  );
  const fallbackSessionRevenueCents = useMemo(
    () => resolveCurrentMonthRevenueFromSessions(sessions, cmoCompetence),
    [sessions, cmoCompetence]
  );
  const effectiveCmoRevenueCents = Number(cmoOverview?.revenueCents || fallbackSessionRevenueCents || 0);

  const cmoCompositionItems = useMemo(() => {
    const b = cmoOverview?.breakdown;
    if (!b) return [];
    const totalRef = Math.max(1, Number(cmoOverview?.totalCmoCents || 0));
    const list = [
      { key: 'salaries', label: 'Salários Base / Folha', cents: Number(b.salariesGrossCents || 0), barCls: 'bg-emerald-500' },
      {
        key: 'fgts',
        label: b.fgtsGfdCents > 0 ? 'FGTS (Guia GFD)' : 'FGTS (Estimado Holerite)',
        cents: Number(b.effectiveFgtsCents || b.fgtsGfdCents || 0),
        barCls: 'bg-cyan-500'
      },
      { key: 'inss', label: 'DARF INSS', cents: Number(b.darfInssCents || 0), barCls: 'bg-indigo-500' },
      { key: 'irrf', label: 'DARF IRRF', cents: Number(b.darfIrrfCents || 0), barCls: 'bg-violet-500' },
      {
        key: 'vales',
        label: 'Vales PDV & Adiantamentos',
        cents: Number((b.pdvValesCents || 0) + (b.advancesCents || 0)),
        barCls: 'bg-amber-500'
      },
      {
        key: 'overtime',
        label: 'Horas Extras & Comissões',
        cents: Number((b.overtimeCents || 0) + (b.commissionsCents || 0)),
        barCls: 'bg-orange-500'
      },
      {
        key: 'thirteenth',
        label: '13º Salário & Férias',
        cents: Number((b.thirteenthGrossCents || 0) + (b.vacationCents || 0)),
        barCls: 'bg-rose-500'
      }
    ];
    return list.map((item) => ({
      ...item,
      pctOfCmo: Number(((item.cents / totalRef) * 100).toFixed(1))
    }));
  }, [cmoOverview]);

  const inspectedSnapshot: CashInventorySnapshotRow | null = useMemo(() => {
    if (snapshots.length === 0) return null;
    if (expandedSnapshotId) {
      return snapshots.find((s) => s.id === expandedSnapshotId) || snapshots[0];
    }
    return snapshots[0];
  }, [snapshots, expandedSnapshotId]);

  return (
    <div className="space-y-5">
      {/* Header Principal Glassmorphism */}
      <div className="rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 backdrop-blur-md p-4 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onBack}
                className="px-2.5 py-1.5 min-h-[36px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] hover:border-[#00a884] text-xs font-black text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1.5 active:scale-95 transition-all"
              >
                <ArrowLeft size={14} />
                <span>Voltar</span>
              </button>
              {companyName && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[#00a884]/35 bg-[#00a884]/10 text-[11px] font-black text-[#008f6f] dark:text-[#00e5a8]">
                  <Building2 size={12} />
                  <span>{companyName}</span>
                </span>
              )}
              {hasValidCnpj ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-500/35 bg-amber-500/10 text-[11px] font-mono font-black text-amber-800 dark:text-amber-200">
                  <ShieldCheck size={12} />
                  <span>CNPJ {formatCnpjMask(cleanCnpj)}</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenPdvApiModal?.()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-rose-500/45 bg-rose-500/12 text-[11px] font-black text-rose-700 dark:text-rose-300 hover:bg-rose-500/20"
                >
                  <AlertTriangle size={12} />
                  <span>Definir CNPJ na API PDV</span>
                </button>
              )}
            </div>

            <h2 className="text-base sm:text-xl font-black text-slate-900 dark:text-white tracking-tight">
              Compras NF-e, Estoque/CMV, DP &amp; Painel CMO
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-[#8696a0] max-w-4xl">
              Ingestão automática de NF-e XML com proteção anti-duplicidade chNFe, catálogo unificado PDV + De-Para de fornecedor, contagem semanal CMV com filtro de outliers e painel de CMO / Prime Cost.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onOpenPdvApiModal && (
              <button
                type="button"
                onClick={onOpenPdvApiModal}
                className="px-3 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-amber-500 text-xs font-black text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1.5 active:scale-95 transition-all"
              >
                <Sparkles size={14} className="text-amber-500" />
                <span>API PDV &amp; Docs</span>
              </button>
            )}
            <button
              type="button"
              disabled={isLoadingAll || !hasValidCnpj}
              onClick={() => setReloadNonce((n) => n + 1)}
              className="px-3.5 py-2 min-h-[40px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
            >
              <RefreshCw size={14} className={isLoadingAll ? 'animate-spin' : ''} />
              <span>{isLoadingAll ? 'Sincronizando...' : 'Recarregar Dados'}</span>
            </button>
          </div>
        </div>

        {!hasValidCnpj && (
          <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
            <div className="flex items-start gap-2">
              <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
              <span>
                Para enviar e consultar notas NF-e, estoque, colaboradores e CMO, informe os 14 dígitos do CNPJ oficial da loja em <strong>API PDV &amp; Docs</strong>.
              </span>
            </div>
            {onOpenPdvApiModal && (
              <button
                type="button"
                onClick={onOpenPdvApiModal}
                className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-black shrink-0"
              >
                Configurar CNPJ Agora
              </button>
            )}
          </div>
        )}

        {serviceNotice && (
          <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
            <div className="flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-500" />
              <span>{serviceNotice.message}</span>
            </div>
            {serviceNotice.needsApiKeyOrLogin && onOpenPdvApiModal && (
              <button
                type="button"
                onClick={onOpenPdvApiModal}
                className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-black shrink-0"
              >
                Ativar Chave API PDV
              </button>
            )}
          </div>
        )}
      </div>

      {/* 4 KPI Cards Executivos */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => setActiveTab('nfe')}
          className={`text-left rounded-3xl border p-4 sm:p-5 shadow-xs transition-all space-y-2 ${
            pendingItems.length > 0
              ? 'border-amber-500/45 bg-gradient-to-br from-amber-500/12 via-white/90 to-orange-500/5 dark:from-amber-500/14 dark:via-[#202c33]/90 dark:to-[#111b21]'
              : 'border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 hover:border-[#00a884]/60'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
              Compras NF-e &amp; Fila Manual
            </span>
            {pendingItems.length > 0 ? (
              <span className="px-2 py-0.5 rounded-full bg-amber-500 text-white text-[10.5px] font-black tabular-nums">
                {pendingItems.length} pendente(s)
              </span>
            ) : (
              <BadgeCheck size={16} className="text-emerald-500 shrink-0" />
            )}
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tabular-nums">
            {formatCents(totalNfeAmountCents)}
          </div>
          <p className="text-[11px] font-semibold text-slate-500 dark:text-[#8696a0]">
            <strong className="text-slate-700 dark:text-[#e9edef]">{invoices.length}</strong> NF-e(s) registradas • Anti-duplicidade chNFe ativa
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('inventory')}
          className="text-left rounded-3xl border border-emerald-500/35 bg-gradient-to-br from-emerald-500/10 via-white/90 to-teal-500/5 dark:from-emerald-500/14 dark:via-[#202c33]/90 dark:to-[#111b21] p-4 sm:p-5 shadow-xs hover:border-emerald-500/70 transition-all space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
              Catálogo &amp; Estoque PDV
            </span>
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-[10.5px] font-black text-emerald-800 dark:text-emerald-200 tabular-nums">
              {mappings.length} regra(s)
            </span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
            {products.length} itens
          </div>
          <p className="text-[11px] font-semibold text-slate-600 dark:text-[#aebac1]">
            {lowStockCount > 0 ? (
              <span className="text-amber-700 dark:text-amber-300 font-black">
                ⚠ {lowStockCount} abaixo do estoque mínimo
              </span>
            ) : (
              'Produtos PDV + Matérias-Primas unificados'
            )}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('inventory')}
          className={`text-left rounded-3xl border p-4 sm:p-5 shadow-xs transition-all space-y-2 ${
            anomalies.length > 0
              ? 'border-rose-500/45 bg-gradient-to-br from-rose-500/12 via-white/90 to-amber-500/5 dark:from-rose-500/14 dark:via-[#202c33]/90 dark:to-[#111b21]'
              : 'border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 hover:border-cyan-500/60'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
              CMV Semanal &amp; Outliers
            </span>
            {anomalies.length > 0 ? (
              <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10.5px] font-black tabular-nums">
                {anomalies.length} anomalia(s)
              </span>
            ) : (
              <FileSpreadsheet size={16} className="text-cyan-500 shrink-0" />
            )}
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tabular-nums">
            {activeCmvPercent.toFixed(1).replace(/\.0$/, '')}% CMV
          </div>
          <p className="text-[11px] font-semibold text-slate-500 dark:text-[#8696a0]">
            Ajustado: <strong className="text-slate-700 dark:text-[#e9edef]">{formatCents(cmvAdjustedCents)}</strong> • Bruto: {formatCents(cmvGrossCents)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('cmo')}
          className="text-left rounded-3xl border border-indigo-500/35 bg-gradient-to-br from-indigo-500/10 via-white/90 to-emerald-500/5 dark:from-indigo-500/14 dark:via-[#202c33]/90 dark:to-[#111b21] p-4 sm:p-5 shadow-xs hover:border-indigo-500/70 transition-all space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-indigo-800 dark:text-indigo-300">
              CMO % &amp; Prime Cost
            </span>
            <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 text-[10.5px] font-black text-indigo-800 dark:text-indigo-200 tabular-nums">
              Meta {targetCmoPercent}%
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-xl sm:text-2xl font-black text-indigo-700 dark:text-indigo-300 tabular-nums">
              {cmoPercent.toFixed(1).replace(/\.0$/, '')}%
            </span>
            <span className="text-xs font-black text-slate-500 dark:text-[#aebac1] tabular-nums">
              • Prime {primeCostPercent.toFixed(1).replace(/\.0$/, '')}%
            </span>
          </div>
          <p className="text-[11px] font-semibold text-slate-500 dark:text-[#8696a0]">
            Folha/Encargos: <strong className="text-slate-700 dark:text-[#e9edef]">{formatCents(cmoOverview?.totalCmoCents || 0)}</strong> ({employees.length} colab.)
          </p>
        </button>
      </div>

      {/* Container das 4 Abas Internas */}
      <div className="rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 backdrop-blur-md shadow-xs overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5 p-3 sm:p-4 border-b border-slate-200/80 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21]/60">
          {(
            [
              {
                key: 'nfe' as const,
                label: 'Compras NF-e & Fila Manual',
                icon: <FileText size={14} />,
                badge: pendingItems.length > 0 ? `${pendingItems.length} pend.` : String(invoices.length),
                alert: pendingItems.length > 0
              },
              {
                key: 'inventory' as const,
                label: 'Estoque, Catálogo PDV & CMV',
                icon: <Boxes size={14} />,
                badge: String(products.length),
                alert: false
              },
              {
                key: 'hr' as const,
                label: 'Folha, DP & Colaboradores',
                icon: <Users size={14} />,
                badge: String(employees.length),
                alert: false
              },
              {
                key: 'cmo' as const,
                label: 'Painel CMO & Prime Cost',
                icon: <BarChart3 size={14} />,
                badge: `${cmoPercent.toFixed(1).replace(/\.0$/, '')}%`,
                alert: cmoPercent > targetCmoPercent
              }
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`px-3.5 py-2 min-h-[40px] rounded-2xl text-xs font-black inline-flex items-center gap-2 transition-all active:scale-95 ${
                activeTab === tab.key
                  ? 'bg-[#00a884] text-white shadow-sm'
                  : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-700 dark:text-[#aebac1] hover:border-[#00a884]'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
                  activeTab === tab.key
                    ? 'bg-white/20 text-white'
                    : tab.alert
                      ? 'bg-amber-500 text-white'
                      : 'bg-slate-100 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
                }`}
              >
                {tab.badge}
              </span>
            </button>
          ))}
        </div>

        <div className="p-4 sm:p-6">
          {/* ===================================================================
              ABA 1: COMPRAS NF-E & FILA DE ASSOCIAÇÃO MANUAL
             =================================================================== */}
          {activeTab === 'nfe' && (
            <div className="space-y-6">
              {/* Upload Multi-Arquivo XML NF-e */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!isDraggingNfe) setIsDraggingNfe(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDraggingNfe(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDraggingNfe(false);
                  void handleUploadNfeFiles(e.dataTransfer.files);
                }}
                className={`rounded-2xl border-2 border-dashed p-5 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                  isDraggingNfe
                    ? 'border-[#00a884] bg-[#00a884]/12 scale-[1.005]'
                    : 'border-amber-500/45 bg-gradient-to-r from-amber-500/10 via-white/50 to-emerald-500/5 dark:from-amber-500/10 dark:via-[#111b21]/70 dark:to-emerald-500/5'
                }`}
              >
                <input
                  ref={nfeInputRef}
                  type="file"
                  multiple
                  accept=".xml,text/xml,application/xml"
                  onChange={(e) => void handleUploadNfeFiles(e.target.files)}
                  className="hidden"
                />
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <ShieldCheck size={16} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <h3 className="text-sm font-black text-slate-900 dark:text-white">
                      Importar XML(s) de NF-e (Anti-Duplicidade chNFe 44 dígitos)
                    </h3>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                    Arraste ou envie múltiplos XMLs de compra (ou receba automaticamente do PDV via <code className="font-mono">POST /nfe/ingest</code>). Extrai IPI, ICMS-ST, bonificações CFOP 5910 e duplicatas.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isUploadingNfe}
                  onClick={() => nfeInputRef.current?.click()}
                  className="px-4 py-2.5 min-h-[44px] rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs sm:text-sm font-black inline-flex items-center justify-center gap-2 shadow-sm active:scale-95 transition-all shrink-0"
                >
                  {isUploadingNfe ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                  <span>
                    {isUploadingNfe
                      ? nfeBatchProgress && nfeBatchProgress.totalBatches > 1
                        ? `Importando lote ${nfeBatchProgress.currentBatch}/${nfeBatchProgress.totalBatches} (${nfeBatchProgress.processedFiles}/${nfeBatchProgress.totalFiles})...`
                        : 'Importando XMLs...'
                      : '+ Enviar XMLs NF-e'}
                  </span>
                </button>
              </div>

              {nfeUploadSummary && (
                <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900 dark:text-emerald-200">
                  <span className="font-bold">
                    Último envio: <strong>{nfeUploadSummary.created}</strong> NF-e(s) criada(s) •{' '}
                    <strong>{nfeUploadSummary.duplicates}</strong> duplicada(s) bloqueada(s) •{' '}
                    <strong>{nfeUploadSummary.autoMatched}</strong> vínculo(s) auto •{' '}
                    <strong>{nfeUploadSummary.manualPending}</strong> na fila manual •{' '}
                    <strong>{nfeUploadSummary.movements}</strong> movimento(s) de estoque.
                  </span>
                  <button
                    type="button"
                    onClick={() => setNfeUploadSummary(null)}
                    className="p-1 rounded-lg hover:bg-emerald-500/20"
                    aria-label="Fechar resumo"
                  >
                    <X size={14} />
                  </button>
                </div>
              )}

              {/* Seção Destacada: Fila de Associação Manual */}
              <div className="rounded-3xl border border-amber-500/45 bg-gradient-to-br from-amber-500/[0.08] via-white/90 to-white dark:from-amber-500/[0.1] dark:via-[#182229] dark:to-[#111b21] p-4 sm:p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-amber-500 text-white text-[10.5px] font-black uppercase">
                        Fila de Associação Manual ({pendingItems.length})
                      </span>
                      <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
                        Itens de NF-e Aguardando De-Para &amp; Fator de Conversão
                      </h3>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                      Defina a equivalência da embalagem da nota (ex.: <strong className="font-mono">1 CX = 5 KG</strong>) e salve a regra permanente do fornecedor para automatizar as próximas notas.
                    </p>
                  </div>

                  {pendingItems.length > 0 && (
                    <div className="relative w-full md:w-72">
                      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                      <input
                        type="search"
                        value={pendingSearch}
                        onChange={(e) => setPendingSearch(e.target.value)}
                        placeholder="Filtrar item, EAN ou fornecedor..."
                        className="w-full pl-8 pr-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-semibold text-slate-800 dark:text-[#e9edef] focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  )}
                </div>

                {filteredPendingItems.length === 0 ? (
                  <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.06] p-6 text-center space-y-1.5">
                    <CheckCircle2 size={28} className="mx-auto text-emerald-500" />
                    <p className="text-sm font-black text-emerald-800 dark:text-emerald-300">
                      {pendingItems.length === 0
                        ? 'Fila de associação manual zerada!'
                        : 'Nenhum item pendente corresponde ao filtro.'}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                      Todos os itens das NF-es já estão vinculados ao catálogo de estoque ou aguardam novos XMLs.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredPendingItems.map((item) => {
                      const draft = pendingDrafts[item.id] || {
                        catalogProductId: item.suggestions?.[0]?.productId || '',
                        conversionFactor: inferDefaultConversionHint(item)
                      };
                      const selectedProd = products.find((p) => p.id === draft.catalogProductId) || null;
                      const factorNum = Math.max(0.0001, parseLocaleFloat(draft.conversionFactor, 1));
                      const previewDelta = Number((Number(item.commercial_qty || 0) * factorNum).toFixed(3));
                      const targetUnit = selectedProd?.base_unit || item.trib_unit || item.commercial_unit || 'UN';
                      const isBusy = mappingBusyItemId === item.id;

                      return (
                        <div
                          key={item.id}
                          className="rounded-2xl border border-amber-500/35 bg-white dark:bg-[#111b21] p-4 space-y-3 shadow-xs"
                        >
                          {/* Cabeçalho do Item NF-e */}
                          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-[#202c33] text-[10.5px] font-mono font-black text-slate-700 dark:text-[#e9edef]">
                                  NF #{item.invoice_number || '—'}
                                </span>
                                {item.supplier_name && (
                                  <span className="text-[11px] font-black text-slate-700 dark:text-[#aebac1]">
                                    {item.supplier_name}
                                  </span>
                                )}
                                {item.is_bonification && (
                                  <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/35 text-indigo-700 dark:text-indigo-300 text-[10px] font-black">
                                    Bonificação CFOP {item.cfop || '5910'}
                                  </span>
                                )}
                                {!item.is_bonification && item.cfop && (
                                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#202c33] text-[10px] font-mono text-slate-500 dark:text-[#8696a0]">
                                    CFOP {item.cfop}
                                  </span>
                                )}
                              </div>

                              <h4 className="text-sm font-black text-slate-900 dark:text-white break-words">
                                {item.description}
                              </h4>

                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 dark:text-[#aebac1]">
                                <span>
                                  Cód. Fornecedor: <strong className="font-mono text-slate-800 dark:text-white">{item.supplier_item_code || '—'}</strong>
                                </span>
                                <span>•</span>
                                <span>
                                  EAN: <strong className="font-mono">{item.ean || item.ean_trib || 'SEM GTIN'}</strong>
                                </span>
                                <span>•</span>
                                <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-200 font-black">
                                  Embalagem NF-e: {formatQty(item.commercial_qty, item.commercial_unit || 'UN')}
                                  {item.trib_unit && item.trib_unit !== item.commercial_unit
                                    ? ` (Trib: ${formatQty(item.trib_qty, item.trib_unit)})`
                                    : ''}
                                </span>
                              </div>
                            </div>

                            <div className="text-left lg:text-right shrink-0">
                              <div className="text-[10px] font-bold uppercase text-slate-400">Líquido Item</div>
                              <div className="text-base font-black text-slate-900 dark:text-white tabular-nums">
                                {formatCents(item.net_total_cents)}
                              </div>
                              <div className="text-[10.5px] font-semibold text-slate-500 dark:text-[#8696a0] tabular-nums">
                                Unit. estq. previsto: {previewDelta > 0 ? formatCents(Math.round(item.net_total_cents / previewDelta)) : formatCents(item.unit_cost_cents)} / {targetUnit}
                              </div>
                            </div>
                          </div>

                          {/* Sugestões Ranqueadas do Catálogo */}
                          {Array.isArray(item.suggestions) && item.suggestions.length > 0 && (
                            <div className="space-y-1.5">
                              <p className="text-[10.5px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                                <Sparkles size={12} />
                                <span>Sugestões Ranqueadas do Catálogo (Clique para aplicar):</span>
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {item.suggestions.map((sug, idx) => {
                                  const isPicked = Boolean(sug.productId && draft.catalogProductId === sug.productId);
                                  return (
                                    <button
                                      key={`${item.id}_sug_${sug.productId || idx}`}
                                      type="button"
                                      onClick={() =>
                                        setPendingDrafts((prev) => ({
                                          ...prev,
                                          [item.id]: {
                                            catalogProductId: sug.productId || prev[item.id]?.catalogProductId || '',
                                            conversionFactor:
                                              sug.suggestedConversionFactor && sug.suggestedConversionFactor > 0
                                                ? String(sug.suggestedConversionFactor)
                                                : prev[item.id]?.conversionFactor || '1'
                                          }
                                        }))
                                      }
                                      className={`px-2.5 py-1.5 rounded-xl border text-left text-[11px] transition-all active:scale-95 ${
                                        isPicked
                                          ? 'border-[#00a884] bg-[#00a884]/15 text-[#007a5f] dark:text-[#00e5a8] font-black'
                                          : 'border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-slate-700 dark:text-[#e9edef] hover:border-[#00a884]'
                                      }`}
                                    >
                                      <span className="font-black">{sug.productName}</span>{' '}
                                      <span className="font-mono text-[10px] opacity-80">({sug.baseUnit})</span>{' '}
                                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 text-[9.5px] font-black">
                                        {Math.round(Number(sug.score || 0) * 100)}%
                                      </span>
                                      {sug.unitHint && (
                                        <span className="ml-1 text-[10px] text-amber-700 dark:text-amber-300 font-bold">
                                          • {sug.unitHint}
                                        </span>
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Controles de Vínculo + Fator de Conversão + Ações */}
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pt-2 border-t border-slate-100 dark:border-[#2a3942] items-end">
                            <div className="md:col-span-5">
                              <label className="block text-[10.5px] font-black uppercase text-slate-500 dark:text-[#8696a0] mb-1">
                                Produto Destino no Catálogo
                              </label>
                              <select
                                value={draft.catalogProductId}
                                onChange={(e) =>
                                  setPendingDrafts((prev) => ({
                                    ...prev,
                                    [item.id]: {
                                      ...(prev[item.id] || { conversionFactor: inferDefaultConversionHint(item) }),
                                      catalogProductId: e.target.value
                                    }
                                  }))
                                }
                                className="w-full px-3 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-xs font-bold text-slate-800 dark:text-[#e9edef] focus:outline-none focus:border-[#00a884]"
                              >
                                <option value="">Selecione um produto do catálogo...</option>
                                {products.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name} ({p.base_unit} • {p.item_type})
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="md:col-span-3">
                              <label className="block text-[10.5px] font-black uppercase text-slate-500 dark:text-[#8696a0] mb-1">
                                Fator ({item.commercial_unit || 'uCom'} → {targetUnit})
                              </label>
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={draft.conversionFactor}
                                  onChange={(e) =>
                                    setPendingDrafts((prev) => ({
                                      ...prev,
                                      [item.id]: {
                                        ...(prev[item.id] || { catalogProductId: '' }),
                                        conversionFactor: e.target.value
                                      }
                                    }))
                                  }
                                  placeholder="Ex: 5"
                                  className="w-full px-3 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:border-[#00a884]"
                                />
                                <span className="text-[10.5px] font-black text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                                  +{formatQty(previewDelta, targetUnit)}
                                </span>
                              </div>
                            </div>

                            <div className="md:col-span-4 flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleLinkPendingItem(item)}
                                className="px-3.5 py-2 min-h-[40px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                              >
                                {isBusy ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}
                                <span>Vincular &amp; Salvar Regra do Fornecedor</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleOpenCreateAndLink(item)}
                                className="px-3 py-2 min-h-[40px] rounded-xl border border-amber-500/45 bg-amber-500/12 hover:bg-amber-500/20 disabled:opacity-50 text-amber-800 dark:text-amber-200 text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                              >
                                <PackagePlus size={14} />
                                <span>+ Criar Produto no Catálogo e Vincular</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleIgnorePendingItem(item)}
                                className="px-2.5 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2a3942] hover:border-rose-500/40 text-xs font-bold text-slate-500 dark:text-[#8696a0]"
                              >
                                Ignorar
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Lista de Notas Fiscais Importadas */}
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                    <FileText size={16} className="text-[#00a884]" />
                    <span>Notas Fiscais Recebidas ({filteredInvoices.length})</span>
                  </h3>
                  <div className="relative w-full sm:w-72">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      type="search"
                      value={nfeInvoiceSearch}
                      onChange={(e) => setNfeInvoiceSearch(e.target.value)}
                      placeholder="Buscar fornecedor, NF ou chNFe..."
                      className="w-full pl-8 pr-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-semibold text-slate-800 dark:text-[#e9edef] focus:outline-none focus:border-[#00a884]"
                    />
                  </div>
                </div>

                {filteredInvoices.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#2a3942] p-8 text-center space-y-2">
                    <FileText size={28} className="mx-auto text-slate-400" />
                    <p className="text-sm font-black text-slate-700 dark:text-[#e9edef]">
                      Nenhuma NF-e importada ainda
                    </p>
                    <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                      Envie os arquivos XML de fornecedores acima ou configure o ERP para disparar para <code className="font-mono">/nfe/ingest</code>.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredInvoices.map((inv: CashNfeInvoiceRow) => {
                      const isExpanded = Boolean(expandedInvoiceIds[inv.id]);
                      const invItems = inv.items || [];
                      const pendingCountInInv = invItems.filter((it) => it.match_status === 'manual_pending').length;
                      const shortKey = inv.access_key
                        ? `${inv.access_key.slice(0, 8)}...${inv.access_key.slice(-6)}`
                        : 'Sem chave';

                      return (
                        <div
                          key={inv.id}
                          className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21]/85 overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedInvoiceIds((prev) => ({ ...prev, [inv.id]: !prev[inv.id] }))
                            }
                            className="w-full text-left p-4 hover:bg-slate-50/70 dark:hover:bg-[#202c33]/50 transition-colors"
                          >
                            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                              <div className="space-y-1.5 min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-black text-slate-900 dark:text-white">
                                    {inv.supplier_name || 'Fornecedor NF-e'}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#202c33] text-[10.5px] font-mono font-black text-slate-700 dark:text-[#e9edef]">
                                    NF #{inv.nfe_number || '—'} / Série {inv.serie || '1'}
                                  </span>
                                  {inv.issue_date && (
                                    <span className="text-xs font-bold text-slate-500 dark:text-[#8696a0] tabular-nums">
                                      {formatDateBr(inv.issue_date)}
                                    </span>
                                  )}
                                  <span
                                    title={`Proteção Anti-Duplicidade chNFe: ${inv.access_key}`}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono font-black"
                                  >
                                    <ShieldCheck size={11} />
                                    <span>chNFe {shortKey}</span>
                                  </span>
                                  {inv.bonification_cents > 0 && (
                                    <span className="px-2 py-0.5 rounded-full border border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 text-[10px] font-black">
                                      Bonificação CFOP 5910: {formatCents(inv.bonification_cents)}
                                    </span>
                                  )}
                                  {pendingCountInInv > 0 && (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-500 text-white text-[10px] font-black">
                                      {pendingCountInInv} pend. manual
                                    </span>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-[#8696a0]">
                                  {inv.supplier_cnpj && (
                                    <span className="font-mono">CNPJ {formatCnpjMask(inv.supplier_cnpj)}</span>
                                  )}
                                  <span>Produtos: <strong className="text-slate-700 dark:text-[#aebac1]">{formatCents(inv.products_total_cents)}</strong></span>
                                  {inv.ipi_cents > 0 && <span>IPI: <strong>{formatCents(inv.ipi_cents)}</strong></span>}
                                  {(inv.st_cents > 0 || inv.fcpst_cents > 0) && (
                                    <span>ICMS-ST/FCP: <strong>{formatCents(inv.st_cents + inv.fcpst_cents)}</strong></span>
                                  )}
                                  {inv.discount_cents > 0 && (
                                    <span className="text-emerald-600 dark:text-emerald-400">
                                      Desc.: -{formatCents(inv.discount_cents)}
                                    </span>
                                  )}
                                  {Array.isArray(inv.installments) && inv.installments.length > 0 && (
                                    <span>
                                      • {inv.installments.length} duplicata(s)
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-3 justify-between xl:justify-end shrink-0">
                                <div className="text-left xl:text-right">
                                  <div className="text-[10px] font-bold uppercase text-slate-400">Total NF-e</div>
                                  <div className="text-base font-black text-slate-900 dark:text-white tabular-nums">
                                    {formatCents(inv.total_cents)}
                                  </div>
                                </div>
                                {isExpanded ? (
                                  <ChevronUp size={16} className="text-slate-400" />
                                ) : (
                                  <ChevronDown size={16} className="text-slate-400" />
                                )}
                              </div>
                            </div>
                          </button>

                          {isExpanded && (
                            <div className="border-t border-slate-200/80 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#182229] p-4 space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-[11px] text-slate-600 dark:text-[#aebac1] break-all">
                                    Chave chNFe: <strong>{inv.access_key}</strong>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => void copyText(`chnfe_${inv.id}`, inv.access_key)}
                                    className="px-2 py-0.5 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-[10.5px] font-bold inline-flex items-center gap-1"
                                  >
                                    {copiedTextId === `chnfe_${inv.id}` ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
                                    <span>{copiedTextId === `chnfe_${inv.id}` ? 'Copiada' : 'Copiar Chave'}</span>
                                  </button>
                                </div>
                                {inv.cfop_summary && (
                                  <span className="text-[11px] font-mono text-slate-500">CFOPs: {inv.cfop_summary}</span>
                                )}
                              </div>

                              {/* Duplicatas / Parcelas */}
                              {Array.isArray(inv.installments) && inv.installments.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[10.5px] font-black uppercase text-slate-500 dark:text-[#8696a0] mr-1">
                                    Duplicatas:
                                  </span>
                                  {inv.installments.map((inst, idx) => (
                                    <span
                                      key={`${inv.id}_dup_${idx}`}
                                      className="px-2.5 py-1 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-[11px] font-bold text-slate-700 dark:text-[#e9edef] tabular-nums"
                                    >
                                      #{inst.number || idx + 1} • {formatDateBr(inst.dueDate)} • {formatCents(inst.amountCents)}
                                    </span>
                                  ))}
                                </div>
                              )}

                              {/* Tabela de Itens da NF-e */}
                              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21]">
                                <table className="w-full text-left border-collapse text-xs">
                                  <thead>
                                    <tr className="border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33]/80 text-[10.5px] font-black uppercase text-slate-500 dark:text-[#8696a0]">
                                      <th className="py-2 px-3">#</th>
                                      <th className="py-2 px-3">Item / Código / EAN</th>
                                      <th className="py-2 px-3">CFOP</th>
                                      <th className="py-2 px-3">Qtd. Nota</th>
                                      <th className="py-2 px-3 text-right">Total Líq.</th>
                                      <th className="py-2 px-3">Status Estoque</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]/60">
                                    {invItems.map((it) => (
                                      <tr key={it.id} className="hover:bg-slate-50/70 dark:hover:bg-[#202c33]/40">
                                        <td className="py-2 px-3 font-mono text-slate-400">{it.n_item}</td>
                                        <td className="py-2 px-3">
                                          <div className="font-bold text-slate-900 dark:text-white">{it.description}</div>
                                          <div className="text-[10px] font-mono text-slate-400">
                                            Cód: {it.supplier_item_code || '—'} • EAN: {it.ean || 'SEM GTIN'}
                                          </div>
                                        </td>
                                        <td className="py-2 px-3 whitespace-nowrap font-mono">
                                          {it.cfop || '—'}
                                          {it.is_bonification && (
                                            <span className="ml-1 px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[9.5px] font-black">
                                              BONIF
                                            </span>
                                          )}
                                        </td>
                                        <td className="py-2 px-3 whitespace-nowrap font-bold tabular-nums">
                                          {formatQty(it.commercial_qty, it.commercial_unit)}
                                        </td>
                                        <td className="py-2 px-3 text-right font-black tabular-nums whitespace-nowrap">
                                          {formatCents(it.net_total_cents)}
                                        </td>
                                        <td className="py-2 px-3 whitespace-nowrap">
                                          <span
                                            className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                                              it.match_status === 'auto_matched' || it.match_status === 'manual_resolved'
                                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                                : it.match_status === 'ignored'
                                                  ? 'bg-slate-200 dark:bg-[#202c33] text-slate-600 dark:text-[#8696a0]'
                                                  : 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                                            }`}
                                          >
                                            {it.match_status === 'auto_matched'
                                              ? `Auto (+${formatQty(it.stock_qty_delta)})`
                                              : it.match_status === 'manual_resolved'
                                                ? `Vinculado (+${formatQty(it.stock_qty_delta)})`
                                                : it.match_status === 'ignored'
                                                  ? 'Ignorado'
                                                  : 'Pendente Manual'}
                                          </span>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ===================================================================
              ABA 2: ESTOQUE, CATÁLOGO PDV & CONTAGEM SEMANAL CMV
             =================================================================== */}
          {activeTab === 'inventory' && (
            <div className="space-y-6">
              {/* Bloco 1: Cadastro Unificado de Produtos + Sync PDV */}
              <div className="space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                      <Boxes size={16} className="text-[#00a884]" />
                      <span>Cadastro Unificado de Produtos &amp; Matérias-Primas ({products.length})</span>
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                      Unifica itens vendidos nos caixas do PDV (<code className="font-mono">PRODUTO</code>) e insumos comprados por NF-e (<code className="font-mono">M. PRIMA</code>) em unidades inteiras e fracionadas.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isSyncingPdv || !hasValidCnpj}
                      onClick={() => void handleSyncFromPdv()}
                      className="px-3.5 py-2 min-h-[40px] rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                    >
                      {isSyncingPdv ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                      <span>{isSyncingPdv ? 'Sincronizando PDV...' : 'Sincronizar Produtos do PDV'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProductForm(createEmptyProductForm());
                        setShowProductForm((prev) => !prev);
                      }}
                      className="px-3.5 py-2 min-h-[40px] rounded-xl border border-[#00a884] bg-[#00a884]/12 hover:bg-[#00a884]/20 text-[#007a5f] dark:text-[#00e5a8] text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                    >
                      <Plus size={14} />
                      <span>+ Novo Produto / M. Prima</span>
                    </button>
                  </div>
                </div>

                {/* Formulário CRUD Produto / M. Prima */}
                {showProductForm && (
                  <form
                    onSubmit={(e) => void handleSaveCatalogProduct(e)}
                    className="rounded-2xl border border-[#00a884]/45 bg-slate-50/90 dark:bg-[#182229] p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-black uppercase tracking-wider text-[#008f6f] dark:text-[#00e5a8]">
                        {productForm.id ? 'Editar Produto no Catálogo' : 'Novo Cadastro no Catálogo'}
                      </h4>
                      <button
                        type="button"
                        onClick={() => setShowProductForm(false)}
                        className="p-1 rounded-lg hover:bg-slate-200 dark:hover:bg-[#2a3942]"
                      >
                        <X size={14} />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div className="sm:col-span-2">
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">
                          Nome do Produto / Insumo *
                        </label>
                        <input
                          type="text"
                          required
                          value={productForm.name}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, name: e.target.value }))}
                          placeholder="Ex: BACON FATIADO / X-BACON DUPLO"
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Tipo</label>
                        <select
                          value={productForm.item_type}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, item_type: e.target.value }))}
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold"
                        >
                          <option value="M. PRIMA">M. PRIMA (Insumo/Compra)</option>
                          <option value="PRODUTO">PRODUTO (Venda PDV)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">
                          Unidade Base ({FRACTIONAL_UNIT_SET.has(productForm.base_unit) ? 'Fracionada' : 'Inteira'})
                        </label>
                        <select
                          value={productForm.base_unit}
                          onChange={(e) =>
                            setProductForm((prev) => ({ ...prev, base_unit: e.target.value as CashCatalogUnit }))
                          }
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold"
                        >
                          <optgroup label="Unidades Inteiras">
                            {CASH_WHOLE_UNITS.map((u) => (
                              <option key={u} value={u}>{u}</option>
                            ))}
                          </optgroup>
                          <optgroup label="Unidades Fracionadas">
                            {CASH_FRACTIONAL_UNITS.map((u) => (
                              <option key={u} value={u}>{u}</option>
                            ))}
                          </optgroup>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Categoria</label>
                        <input
                          type="text"
                          value={productForm.category}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, category: e.target.value }))}
                          placeholder="CARNES, BEBIDAS, LANCHES..."
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Códigos PDV (vírgula)</label>
                        <input
                          type="text"
                          value={productForm.pdv_codes_text}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, pdv_codes_text: e.target.value }))}
                          placeholder="101, 204"
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono"
                        />
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">EANs (vírgula)</label>
                        <input
                          type="text"
                          value={productForm.ean_codes_text}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, ean_codes_text: e.target.value }))}
                          placeholder="789..."
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono"
                        />
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Estoque Atual</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={productForm.current_stock_qty}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, current_stock_qty: e.target.value }))}
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono font-bold"
                        />
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Estoque Mínimo</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={productForm.min_stock_qty}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, min_stock_qty: e.target.value }))}
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono font-bold"
                        />
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Estoque Máximo</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={productForm.max_stock_qty}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, max_stock_qty: e.target.value }))}
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono font-bold"
                        />
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Último Custo (R$)</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={productForm.last_cost_reais}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, last_cost_reais: e.target.value }))}
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono font-bold"
                        />
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Preço Venda PDV (R$)</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={productForm.sale_price_reais}
                          onChange={(e) => setProductForm((prev) => ({ ...prev, sale_price_reais: e.target.value }))}
                          className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono font-bold"
                        />
                      </div>
                    </div>

                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowProductForm(false)}
                        className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#2a3942] text-xs font-bold"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={isSavingProduct}
                        className="px-4 py-2 rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5"
                      >
                        {isSavingProduct ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                        <span>{productForm.id ? 'Atualizar Produto' : 'Cadastrar Produto'}</span>
                      </button>
                    </div>
                  </form>
                )}

                {/* Filtros do Catálogo */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
                  <div className="relative flex-1 max-w-md">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      type="search"
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      placeholder="Buscar produto, código PDV, EAN ou fornecedor..."
                      className="w-full pl-8 pr-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-semibold focus:outline-none focus:border-[#00a884]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10.5px] font-black uppercase text-slate-400 mr-1 inline-flex items-center gap-1">
                      <Filter size={11} /> Filtro:
                    </span>
                    {(
                      [
                        { key: 'ALL', label: 'Todos' },
                        { key: 'PRODUTO', label: 'PRODUTO (PDV)' },
                        { key: 'M. PRIMA', label: 'M. PRIMA' },
                        { key: 'LOW_STOCK', label: `Estoque Baixo (${lowStockCount})` }
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => setCatalogTypeFilter(f.key)}
                        className={`px-2.5 py-1.5 min-h-[32px] rounded-xl text-xs font-bold transition-all ${
                          catalogTypeFilter === f.key
                            ? 'bg-slate-900 dark:bg-[#00a884] text-white'
                            : 'border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Tabela do Catálogo */}
                {filteredProducts.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#2a3942] p-8 text-center space-y-2">
                    <Boxes size={28} className="mx-auto text-slate-400" />
                    <p className="text-sm font-black text-slate-700 dark:text-[#e9edef]">
                      Nenhum produto no catálogo para este filtro
                    </p>
                    <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                      Clique em <strong>Sincronizar Produtos do PDV</strong> para importar automaticamente os itens vendidos nos fechamentos salvos.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21]">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33]/80 text-[10.5px] font-black uppercase text-slate-500 dark:text-[#8696a0]">
                          <th className="py-2.5 px-3">Produto / Categoria</th>
                          <th className="py-2.5 px-3">Tipo</th>
                          <th className="py-2.5 px-3">Unidade</th>
                          <th className="py-2.5 px-3">Códigos PDV / EAN</th>
                          <th className="py-2.5 px-3 text-right">Estoque (Min/Max)</th>
                          <th className="py-2.5 px-3 text-right">Último Custo</th>
                          <th className="py-2.5 px-3 text-right">Ações</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]/60">
                        {filteredProducts.slice(0, 150).map((p) => {
                          const isLow =
                            Number(p.min_stock_qty || 0) > 0 &&
                            Number(p.current_stock_qty || 0) < Number(p.min_stock_qty || 0);
                          return (
                            <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-[#202c33]/40">
                              <td className="py-2.5 px-3">
                                <div className="font-black text-slate-900 dark:text-white">{p.name}</div>
                                <div className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                                  {p.category || 'Sem categoria'}
                                  {p.default_supplier_name ? ` • Forn.: ${p.default_supplier_name}` : ''}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                                    String(p.item_type || '').toUpperCase() === 'PRODUTO'
                                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                  }`}
                                >
                                  {p.item_type || 'M. PRIMA'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span className="font-mono font-black text-slate-800 dark:text-[#e9edef]">
                                  {p.base_unit}
                                </span>
                                <span className="block text-[9.5px] text-slate-400">
                                  {p.allow_fractional ? 'Fracionada' : 'Inteira'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[10.5px] text-slate-600 dark:text-[#aebac1]">
                                {Array.isArray(p.pdv_codes) && p.pdv_codes.length > 0 && (
                                  <div>PDV: {p.pdv_codes.join(', ')}</div>
                                )}
                                {Array.isArray(p.ean_codes) && p.ean_codes.length > 0 && (
                                  <div>EAN: {p.ean_codes.join(', ')}</div>
                                )}
                                {(!p.pdv_codes || p.pdv_codes.length === 0) &&
                                  (!p.ean_codes || p.ean_codes.length === 0) && <span>—</span>}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap tabular-nums">
                                <div className={`font-black ${isLow ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'}`}>
                                  {formatQty(p.current_stock_qty, p.base_unit)}
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  Min {p.min_stock_qty || 0} / Max {p.max_stock_qty || 0}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap tabular-nums">
                                <div className="font-black text-slate-900 dark:text-white">
                                  {formatCents(p.last_cost_cents)}
                                </div>
                                {p.sale_price_cents > 0 && (
                                  <div className="text-[10px] text-emerald-600 dark:text-emerald-400">
                                    Venda {formatCents(p.sale_price_cents)}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setProductForm(productToFormState(p));
                                    setShowProductForm(true);
                                  }}
                                  className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] hover:border-[#00a884] text-[11px] font-bold inline-flex items-center gap-1"
                                >
                                  <Edit3 size={11} />
                                  <span>Editar</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Regras Permanentes de De-Para Fornecedor */}
                {mappings.length > 0 && (
                  <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.04] p-4 space-y-2.5">
                    <h4 className="text-xs font-black uppercase tracking-wider text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                      <Link2 size={14} />
                      <span>Regras Permanentes de Fornecedor Salvas ({mappings.length})</span>
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {mappings.slice(0, 30).map((rule) => {
                        const targetProd = products.find((p) => p.id === rule.catalog_product_id);
                        return (
                          <div
                            key={rule.id}
                            className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 dark:text-white truncate">
                                {rule.supplier_description || rule.supplier_item_code}
                              </div>
                              <div className="text-[10.5px] text-slate-500 dark:text-[#8696a0] truncate">
                                {rule.supplier_name || formatCnpjMask(rule.supplier_cnpj)} • Cód. <span className="font-mono">{rule.supplier_item_code}</span>
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono font-black">
                                1 {rule.supplier_unit || 'UN'} = {rule.conversion_factor} {rule.target_unit}
                              </span>
                              {targetProd && (
                                <div className="text-[10px] font-bold text-slate-600 dark:text-[#aebac1] truncate max-w-[140px] mt-0.5">
                                  → {targetProd.name}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Bloco 2: Contagem Semanal Excel (CMV / Lista de Compras) & Anomalias */}
              <div className="pt-4 border-t border-slate-200/80 dark:border-[#2a3942] space-y-4">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isDraggingInventory) setIsDraggingInventory(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDraggingInventory(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDraggingInventory(false);
                    void handleUploadInventoryExcel(e.dataTransfer.files);
                  }}
                  className={`rounded-2xl border-2 border-dashed p-5 transition-all space-y-3 ${
                    isDraggingInventory
                      ? 'border-cyan-500 bg-cyan-500/12'
                      : 'border-cyan-500/40 bg-gradient-to-r from-cyan-500/8 via-white/50 to-emerald-500/5 dark:from-cyan-500/10 dark:via-[#111b21]/70 dark:to-emerald-500/5'
                  }`}
                >
                  <input
                    ref={inventoryInputRef}
                    type="file"
                    multiple
                    accept=".xlsx,.xls"
                    onChange={(e) => void handleUploadInventoryExcel(e.target.files)}
                    className="hidden"
                  />
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                        <FileSpreadsheet size={16} className="text-cyan-500" />
                        <span>Contagem Semanal Excel (CMV &amp; Lista de Compras)</span>
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                        Envie planilhas <code className="font-mono">.xlsx</code> semanais (ex.: <code className="font-mono">CMV_Materia_Prima.xlsx</code>, <code className="font-mono">Lista_CMV.xlsx</code>, <code className="font-mono">Lista_Compras.xlsx</code>). O motor isola outliers automaticamente.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={customRevenueReais}
                        onChange={(e) => setCustomRevenueReais(e.target.value)}
                        placeholder="Receita base opcional (R$)"
                        className="w-44 px-3 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono"
                      />
                      <button
                        type="button"
                        disabled={isUploadingInventory}
                        onClick={() => inventoryInputRef.current?.click()}
                        className="px-4 py-2 min-h-[42px] rounded-xl bg-cyan-600 hover:bg-cyan-500 disabled:opacity-60 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                      >
                        {isUploadingInventory ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                        <span>{isUploadingInventory ? 'Processando...' : '+ Importar Planilha CMV / Compras'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Cards Comparativos CMV Bruto vs Ajustado */}
                {latestCmv && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                        Resultado CMV Mais Recente ({latestCmv.reference_date ? formatDateBr(latestCmv.reference_date) : 'Snapshot'})
                      </h4>
                      <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-[#e9edef] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={useAdjustedCmv}
                          onChange={(e) => setUseAdjustedCmv(e.target.checked)}
                          className="rounded border-slate-300 text-[#00a884] focus:ring-[#00a884]"
                        />
                        <span>Exibir CMV Ajustado (excluindo outliers críticos)</span>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/80 dark:bg-[#111b21] p-4 space-y-1">
                        <span className="text-[10.5px] font-black uppercase text-slate-500">CMV % Efetivo</span>
                        <div className="text-2xl font-black text-cyan-600 dark:text-cyan-400 tabular-nums">
                          {activeCmvPercent.toFixed(2).replace('.', ',')}%
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                          Receita base: <strong>{formatCents(Number(latestCmv.revenueCents ?? latestCmv.revenue_cents ?? 0))}</strong>
                        </p>
                      </div>

                      <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/[0.06] p-4 space-y-1">
                        <span className="text-[10.5px] font-black uppercase text-emerald-700 dark:text-emerald-300">
                          CMV Ajustado (Sem Outliers)
                        </span>
                        <div className="text-2xl font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {formatCents(cmvAdjustedCents)}
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-[#aebac1]">
                          Exclui distorções extremas de unidade/preço
                        </p>
                      </div>

                      <div className="rounded-2xl border border-amber-500/35 bg-amber-500/[0.06] p-4 space-y-1">
                        <span className="text-[10.5px] font-black uppercase text-amber-800 dark:text-amber-300">
                          CMV Bruto (Planilha Original)
                        </span>
                        <div className="text-2xl font-black text-amber-800 dark:text-amber-300 tabular-nums">
                          {formatCents(cmvGrossCents)}
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-[#aebac1]">
                          Diferença p/ outliers: <strong>{formatCents(Math.abs(cmvGrossCents - cmvAdjustedCents))}</strong>
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* Painel de Anomalias / Outliers Detectados */}
                {anomalies.length > 0 && (
                  <div className="rounded-2xl border border-rose-500/45 bg-rose-500/[0.05] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs sm:text-sm font-black text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                        <ShieldAlert size={16} />
                        <span>Anomalias &amp; Outliers Detectados nas Planilhas ({anomalies.length})</span>
                      </h4>
                    </div>
                    <div className="space-y-2">
                      {anomalies.map((an, idx) => (
                        <div
                          key={`${an.code}_${an.rowIndex || idx}_${idx}`}
                          className="rounded-xl border border-rose-500/30 bg-white dark:bg-[#111b21] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                        >
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                                  an.severity === 'critical'
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-amber-500 text-white'
                                }`}
                              >
                                {an.severity === 'critical' ? 'Crítico' : 'Atenção'} • {an.code}
                              </span>
                              <span className="font-black text-slate-900 dark:text-white">{an.itemName || 'Item'}</span>
                              {an.excludeFromAdjustedCmv && (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black">
                                  Excluído do CMV Ajustado
                                </span>
                              )}
                              {an.file_name && (
                                <span className="text-[10px] font-mono text-slate-400">{an.file_name}</span>
                              )}
                            </div>
                            <p className="text-slate-600 dark:text-[#aebac1]">{an.message}</p>
                          </div>
                          {an.impactCents !== undefined && (
                            <div className="text-left sm:text-right shrink-0">
                              <div className="text-[10px] font-bold uppercase text-slate-400">Impacto</div>
                              <div className="font-black text-rose-600 dark:text-rose-400 tabular-nums">
                                {formatCents(an.impactCents)}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Histórico de Snapshots Importados */}
                {snapshots.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                      Planilhas Semanais Importadas ({snapshots.length})
                    </h4>
                    <div className="flex flex-wrap gap-2">
                      {snapshots.map((snap) => (
                        <button
                          key={snap.id}
                          type="button"
                          onClick={() => setExpandedSnapshotId(snap.id)}
                          className={`px-3 py-2 rounded-xl border text-left text-xs transition-all ${
                            inspectedSnapshot?.id === snap.id
                              ? 'border-cyan-500 bg-cyan-500/12 text-cyan-800 dark:text-cyan-200 font-black'
                              : 'border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-700 dark:text-[#aebac1]'
                          }`}
                        >
                          <div className="font-black">{snap.file_name || snap.snapshot_type}</div>
                          <div className="text-[10.5px] opacity-80">
                            {snap.reference_date ? formatDateBr(snap.reference_date) : 'Sem data'} • {snap.items?.length || 0} itens • {snap.anomalies_count || 0} outlier(s)
                          </div>
                        </button>
                      ))}
                    </div>
                    {inspectedSnapshot && Array.isArray(inspectedSnapshot.items) && inspectedSnapshot.items.length > 0 && (
                      <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] mt-2">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33]/80 text-[10px] font-black uppercase text-slate-500">
                              <th className="py-2 px-3">Item da Planilha</th>
                              <th className="py-2 px-3">Unid.</th>
                              <th className="py-2 px-3 text-right">Custo Unit.</th>
                              <th className="py-2 px-3 text-right">Qtd. Final / Comprar</th>
                              <th className="py-2 px-3 text-right">CMV / Montante</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]/60">
                            {inspectedSnapshot.items.slice(0, 60).map((it, idx) => (
                              <tr
                                key={`${inspectedSnapshot.id}_row_${idx}`}
                                className={it.isOutlier ? 'bg-rose-500/10' : 'hover:bg-slate-50/70 dark:hover:bg-[#202c33]/40'}
                              >
                                <td className="py-2 px-3 font-bold text-slate-900 dark:text-white">
                                  {it.name || 'Item'}
                                  {it.isOutlier && (
                                    <span className="ml-2 px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9.5px] font-black">
                                      OUTLIER
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 font-mono">{it.unit || 'UN'}</td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums">
                                  {formatCents(Number(it.unitPriceCents || 0))}
                                </td>
                                <td className="py-2 px-3 text-right tabular-nums">
                                  {it.finalQty !== undefined
                                    ? formatQty(it.finalQty, it.unit)
                                    : it.buyQty !== undefined
                                      ? `Comprar ${formatQty(it.buyQty, it.unit)}`
                                      : '—'}
                                </td>
                                <td className="py-2 px-3 text-right font-black tabular-nums">
                                  {formatCents(Number(it.itemCmvCents ?? it.stockValueCents ?? 0))}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ===================================================================
              ABA 3: FOLHA, DP & COLABORADORES
             =================================================================== */}
          {activeTab === 'hr' && (
            <div className="space-y-6">
              {/* Upload Multi-Arquivo DP / Contabilidade */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!isDraggingAccounting) setIsDraggingAccounting(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDraggingAccounting(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsDraggingAccounting(false);
                  void handleUploadAccountingFiles(e.dataTransfer.files);
                }}
                className={`rounded-2xl border-2 border-dashed p-5 transition-all space-y-3 ${
                  isDraggingAccounting
                    ? 'border-indigo-500 bg-indigo-500/12'
                    : 'border-indigo-500/40 bg-gradient-to-r from-indigo-500/8 via-white/50 to-emerald-500/5 dark:from-indigo-500/10 dark:via-[#111b21]/70 dark:to-emerald-500/5'
                }`}
              >
                <input
                  ref={accountingInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.csv,.xlsx,.xls,.txt"
                  onChange={(e) => void handleUploadAccountingFiles(e.target.files)}
                  className="hidden"
                />
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                      <Wallet size={16} className="text-indigo-500" />
                      <span>Upload de DP &amp; Contabilidade (GFD FGTS, DARF INSS/IRRF, Holerites, 13º, Ponto, Vales &amp; Férias)</span>
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                      Aceita múltiplos PDFs contábeis, planilhas CSV/XLSX de ponto/férias/vales. Deduplica vias repetidas e cruza <code className="font-mono">VALE FUNC.</code> dos caixas PDV.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={accountingCompetenceInput}
                      onChange={(e) => setAccountingCompetenceInput(e.target.value)}
                      placeholder="Competência (ex: 2026-12)"
                      className="w-44 px-3 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono"
                    />
                    <button
                      type="button"
                      disabled={isUploadingAccounting}
                      onClick={() => accountingInputRef.current?.click()}
                      className="px-4 py-2 min-h-[42px] rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                    >
                      {isUploadingAccounting ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                      <span>{isUploadingAccounting ? 'Extraindo DP...' : '+ Enviar Documentos DP/PDF'}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Histórico de Documentos Contábeis Processados */}
              {accountingDocs.length > 0 && (
                <div className="space-y-2.5">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                    Histórico de Guias &amp; Folhas Processadas ({accountingDocs.length})
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                    {accountingDocs.map((doc) => (
                      <div
                        key={doc.id}
                        className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/75 dark:bg-[#111b21] p-3 flex items-start justify-between gap-2 text-xs"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-black">
                              {DOC_TYPE_LABELS[doc.doc_type] || doc.doc_type}
                            </span>
                            {doc.competence && (
                              <span className="px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-[#202c33] font-mono text-[10px] font-bold">
                                {doc.competence}
                              </span>
                            )}
                          </div>
                          <div className="font-bold text-slate-800 dark:text-[#e9edef] truncate" title={doc.file_name || ''}>
                            {doc.file_name || doc.document_number || 'Documento Contábil'}
                          </div>
                          <div className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                            {doc.due_date ? `Venc. ${formatDateBr(doc.due_date)} • ` : ''}
                            {doc.workers_count > 0 ? `${doc.workers_count} colab.` : 'Guia consolidada'}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-black text-slate-900 dark:text-white tabular-nums">
                            {formatCents(doc.total_cents)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Cadastro & Dossiê de Colaboradores */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2 border-t border-slate-200/80 dark:border-[#2a3942]">
                {/* Coluna Esquerda: Busca e Lista */}
                <div className="lg:col-span-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Users size={15} className="text-[#00a884]" />
                      <span>Colaboradores ({filteredEmployees.length})</span>
                    </h4>
                  </div>

                  <div className="relative">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                      type="search"
                      value={employeeSearch}
                      onChange={(e) => setEmployeeSearch(e.target.value)}
                      placeholder="Buscar nome, CBO, cargo ou VALE FUNC...."
                      className="w-full pl-8 pr-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-semibold focus:outline-none focus:border-[#00a884]"
                    />
                  </div>

                  {filteredEmployees.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#2a3942] p-6 text-center text-xs text-slate-500 dark:text-[#8696a0]">
                      Envie holerites ou documentos de DP acima para popular os colaboradores automaticamente.
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-[540px] overflow-y-auto pr-1">
                      {filteredEmployees.map((emp) => {
                        const isSelected = selectedEmployee?.id === emp.id;
                        return (
                          <button
                            key={emp.id}
                            type="button"
                            onClick={() => handleSelectEmployee(emp)}
                            className={`w-full text-left p-3 rounded-2xl border transition-all ${
                              isSelected
                                ? 'border-[#00a884] bg-[#00a884]/12 shadow-xs'
                                : 'border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21] hover:border-[#00a884]/60'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-xs font-black text-slate-900 dark:text-white truncate">
                                  {emp.full_name}
                                </div>
                                <div className="text-[10.5px] text-slate-500 dark:text-[#8696a0] truncate">
                                  {emp.role_title || 'Cargo não informado'}
                                  {emp.employee_code ? ` • Cód. ${emp.employee_code}` : ''}
                                </div>
                              </div>
                              <span className="text-[11px] font-black text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                                {formatCents(emp.base_salary_cents)}
                              </span>
                            </div>
                            {Array.isArray(emp.pdv_aliases) && emp.pdv_aliases.length > 0 && (
                              <div className="mt-1.5 flex flex-wrap gap-1">
                                {emp.pdv_aliases.slice(0, 3).map((al) => (
                                  <span
                                    key={al}
                                    className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-800 dark:text-amber-200 text-[9.5px] font-mono font-bold"
                                  >
                                    {al}
                                  </span>
                                ))}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Coluna Direita: Dossiê & Edição */}
                <div className="lg:col-span-8">
                  {!selectedEmployee || !employeeDraft ? (
                    <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#2a3942] p-10 text-center space-y-2">
                      <UserCheck size={30} className="mx-auto text-slate-400" />
                      <p className="text-sm font-black text-slate-700 dark:text-[#e9edef]">
                        Selecione um colaborador para abrir o Dossiê Completo
                      </p>
                      <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                        Visualize vencimentos, descontos, horas extras, faltas, férias, vales do caixa PDV e edite CBO/aliases.
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21] p-4 sm:p-5 space-y-4">
                      {/* Formulário Edição Cadastro */}
                      <form onSubmit={(e) => void handleSaveEmployeeEdit(e)} className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                            <UserCheck size={16} className="text-[#00a884]" />
                            <span>Dossiê: {selectedEmployee.full_name}</span>
                          </h4>
                          <button
                            type="submit"
                            disabled={isSavingEmployee}
                            className="px-3.5 py-1.5 min-h-[36px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                          >
                            {isSavingEmployee ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                            <span>Salvar Cadastro</span>
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Código</label>
                            <input
                              type="text"
                              value={employeeDraft.employee_code}
                              onChange={(e) => setEmployeeDraft((p) => (p ? { ...p, employee_code: e.target.value } : p))}
                              className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs font-mono font-bold"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">CBO</label>
                            <input
                              type="text"
                              value={employeeDraft.cbo}
                              onChange={(e) => setEmployeeDraft((p) => (p ? { ...p, cbo: e.target.value } : p))}
                              className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs font-mono font-bold"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Cargo</label>
                            <input
                              type="text"
                              value={employeeDraft.role_title}
                              onChange={(e) => setEmployeeDraft((p) => (p ? { ...p, role_title: e.target.value } : p))}
                              className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs font-bold"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Salário Base (R$)</label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={employeeDraft.base_salary_reais}
                              onChange={(e) => setEmployeeDraft((p) => (p ? { ...p, base_salary_reais: e.target.value } : p))}
                              className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs font-mono font-bold"
                            />
                          </div>
                          <div className="sm:col-span-2 lg:col-span-3">
                            <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">
                              Aliases no PDV (ex: VALE FUNC. - ISAAC, ISAAC)
                            </label>
                            <input
                              type="text"
                              value={employeeDraft.pdv_aliases_text}
                              onChange={(e) => setEmployeeDraft((p) => (p ? { ...p, pdv_aliases_text: e.target.value } : p))}
                              placeholder="Separe por vírgula..."
                              className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Status</label>
                            <select
                              value={employeeDraft.status}
                              onChange={(e) => setEmployeeDraft((p) => (p ? { ...p, status: e.target.value } : p))}
                              className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs font-bold"
                            >
                              <option value="active">Ativo</option>
                              <option value="vacation">Férias</option>
                              <option value="pdv_only">Apenas PDV</option>
                              <option value="inactive">Inativo</option>
                            </select>
                          </div>
                        </div>
                      </form>

                      {/* KPIs do Dossiê do Colaborador */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5">
                          <div className="text-[10px] font-bold uppercase text-slate-400">Vencimentos</div>
                          <div className="text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                            {formatCents(selectedEmployee.summary?.earnings_cents || 0)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5">
                          <div className="text-[10px] font-bold uppercase text-slate-400">Descontos</div>
                          <div className="text-sm font-black text-rose-600 dark:text-rose-400 tabular-nums">
                            -{formatCents(selectedEmployee.summary?.discounts_cents || 0)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5">
                          <div className="text-[10px] font-bold uppercase text-slate-400">Horas Extras</div>
                          <div className="text-sm font-black text-amber-600 dark:text-amber-300 tabular-nums">
                            {selectedEmployee.summary?.overtime_hours || 0}h ({formatCents(selectedEmployee.summary?.overtime_cents || 0)})
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5">
                          <div className="text-[10px] font-bold uppercase text-slate-400">Vales Caixa / DP</div>
                          <div className="text-sm font-black text-indigo-600 dark:text-indigo-300 tabular-nums">
                            {formatCents(selectedEmployee.summary?.vales_cents || 0)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5">
                          <div className="text-[10px] font-bold uppercase text-slate-400">Líquido</div>
                          <div className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                            {formatCents(selectedEmployee.summary?.net_cents || 0)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5">
                          <div className="text-[10px] font-bold uppercase text-slate-400">FGTS Apurado</div>
                          <div className="text-sm font-black text-cyan-600 dark:text-cyan-400 tabular-nums">
                            {formatCents(selectedEmployee.summary?.fgts_cents || 0)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5">
                          <div className="text-[10px] font-bold uppercase text-slate-400">Faltas</div>
                          <div className="text-sm font-black text-slate-800 dark:text-[#e9edef] tabular-nums">
                            {selectedEmployee.summary?.absences_count || 0} reg.
                          </div>
                        </div>
                        <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5">
                          <div className="text-[10px] font-bold uppercase text-slate-400">Férias / 13º</div>
                          <div className="text-sm font-black text-slate-800 dark:text-[#e9edef] tabular-nums">
                            {formatCents((selectedEmployee.summary?.vacation_cents || 0) + (selectedEmployee.summary?.thirteenth_cents || 0))}
                          </div>
                        </div>
                      </div>

                      {/* Movimentos do Colaborador */}
                      <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33]">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#182229] text-[10px] font-black uppercase text-slate-500">
                              <th className="py-2 px-3">Comp. / Data</th>
                              <th className="py-2 px-3">Origem</th>
                              <th className="py-2 px-3">Descrição</th>
                              <th className="py-2 px-3 text-right">Vencimentos</th>
                              <th className="py-2 px-3 text-right">Descontos</th>
                              <th className="py-2 px-3 text-right">Líquido</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]/60">
                            {(selectedEmployee.movements || []).length === 0 ? (
                              <tr>
                                <td colSpan={6} className="py-6 text-center text-slate-500">
                                  Nenhum lançamento vinculado ainda para este colaborador.
                                </td>
                              </tr>
                            ) : (
                              (selectedEmployee.movements || []).map((mov) => (
                                <tr key={mov.id} className="hover:bg-slate-50/70 dark:hover:bg-[#111b21]/50">
                                  <td className="py-2 px-3 whitespace-nowrap font-mono text-[11px]">
                                    {mov.competence || '—'}
                                    {mov.occurred_on ? ` • ${formatDateBr(mov.occurred_on)}` : ''}
                                  </td>
                                  <td className="py-2 px-3 whitespace-nowrap">
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[9.5px] font-black ${
                                        String(mov.source_origin || '').startsWith('pdv_')
                                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                          : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                                      }`}
                                    >
                                      {String(mov.source_origin || '').startsWith('pdv_') ? 'Caixa PDV' : 'DP / Contábil'}
                                    </span>
                                  </td>
                                  <td className="py-2 px-3 font-semibold text-slate-800 dark:text-[#e9edef]">
                                    {mov.description || mov.movement_type}
                                    {mov.reference_hours > 0 ? ` (${mov.reference_hours}h)` : ''}
                                  </td>
                                  <td className="py-2 px-3 text-right font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                                    {mov.earnings_cents > 0 ? formatCents(mov.earnings_cents) : '—'}
                                  </td>
                                  <td className="py-2 px-3 text-right font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                                    {mov.discounts_cents > 0 ? `-${formatCents(mov.discounts_cents)}` : '—'}
                                  </td>
                                  <td className="py-2 px-3 text-right font-black tabular-nums">
                                    {formatCents(mov.net_cents)}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ===================================================================
              ABA 4: PAINEL CMO & PRIME COST
             =================================================================== */}
          {activeTab === 'cmo' && (
            <div className="space-y-6">
              {/* Controles de Competência & Meta CMO */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/80 dark:bg-[#111b21] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                    <TrendingUp size={16} className="text-[#00a884]" />
                    <span>Painel Gerencial CMO &amp; Prime Cost (CMV + CMO)</span>
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                    Compara Salários, FGTS GFD, DARF INSS/IRRF, Vales PDV, Horas Extras e 13º contra o faturamento real dos caixas.
                  </p>
                </div>

                <div className="flex flex-wrap items-end gap-2.5">
                  <div>
                    <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Competência</label>
                    <select
                      value={cmoCompetence}
                      onChange={(e) => {
                        const nextComp = e.target.value;
                        setCmoCompetence(nextComp);
                        void handleRefreshCmoWithTarget(nextComp, undefined);
                      }}
                      className="px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs font-mono font-bold"
                    >
                      {availableCompetences.map((comp) => (
                        <option key={comp} value={comp}>{comp}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Meta CMO (%)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={targetCmoInput}
                      onChange={(e) => setTargetCmoInput(e.target.value)}
                      className="w-24 px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs font-mono font-bold"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={isLoadingCmo || !hasValidCnpj}
                    onClick={() => void handleRefreshCmoWithTarget()}
                    className="px-4 py-2 min-h-[38px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    {isLoadingCmo ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                    <span>Aplicar Meta &amp; Calcular</span>
                  </button>
                </div>
              </div>

              {/* Cards Comparativos: CMO%, CMV% & Prime Cost */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div
                  className={`rounded-3xl border p-5 space-y-2 ${
                    cmoOverview?.status === 'critical'
                      ? 'border-rose-500/45 bg-rose-500/[0.08]'
                      : cmoOverview?.status === 'attention'
                        ? 'border-amber-500/45 bg-amber-500/[0.08]'
                        : 'border-emerald-500/40 bg-emerald-500/[0.08]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
                      CMO % Real vs Meta ({targetCmoPercent}%)
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                        cmoOverview?.status === 'critical'
                          ? 'bg-rose-600 text-white'
                          : cmoOverview?.status === 'attention'
                            ? 'bg-amber-500 text-white'
                            : cmoOverview?.status === 'no_revenue'
                              ? 'bg-slate-600 text-white'
                              : 'bg-emerald-600 text-white'
                      }`}
                    >
                      {cmoOverview?.status === 'on_target'
                        ? 'Dentro da Meta'
                        : cmoOverview?.status === 'attention'
                          ? 'Atenção'
                          : cmoOverview?.status === 'critical'
                            ? 'Acima da Meta'
                            : 'Sem Receita'}
                    </span>
                  </div>
                  <div className="text-3xl font-black text-slate-900 dark:text-white tabular-nums">
                    {cmoPercent.toFixed(2).replace('.', ',')}%
                  </div>
                  <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                    Total CMO: <strong>{formatCents(cmoOverview?.totalCmoCents || 0)}</strong> • Receita:{' '}
                    <strong>{formatCents(effectiveCmoRevenueCents)}</strong>
                  </p>
                </div>

                <div className="rounded-3xl border border-cyan-500/35 bg-cyan-500/[0.07] p-5 space-y-2">
                  <span className="text-xs font-black uppercase tracking-wider text-cyan-800 dark:text-cyan-300">
                    CMV % do Período
                  </span>
                  <div className="text-3xl font-black text-cyan-700 dark:text-cyan-300 tabular-nums">
                    {cmoDisplayCmvPercent.toFixed(2).replace('.', ',')}%
                  </div>
                  <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                    Baseado na última contagem semanal ajustada (ou snapshot CMV)
                  </p>
                </div>

                <div className="rounded-3xl border border-indigo-500/40 bg-gradient-to-br from-indigo-500/12 via-white/90 to-emerald-500/5 dark:from-indigo-500/15 dark:via-[#202c33]/90 dark:to-[#111b21] p-5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black uppercase tracking-wider text-indigo-800 dark:text-indigo-300">
                      Prime Cost (CMV + CMO)
                    </span>
                    <span className="text-[10.5px] font-black text-slate-500">Alvo ≤ 65%</span>
                  </div>
                  <div className="text-3xl font-black text-indigo-700 dark:text-indigo-300 tabular-nums">
                    {primeCostPercent.toFixed(2).replace('.', ',')}%
                  </div>
                  <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-[#111b21] overflow-hidden flex">
                    <div
                      className="h-full bg-cyan-500"
                      style={{ width: `${Math.min(100, Math.max(0, cmoDisplayCmvPercent))}%` }}
                      title={`CMV: ${cmoDisplayCmvPercent.toFixed(1)}%`}
                    />
                    <div
                      className="h-full bg-indigo-500"
                      style={{ width: `${Math.min(100 - Math.min(100, cmoDisplayCmvPercent), Math.max(0, cmoPercent))}%` }}
                      title={`CMO: ${cmoPercent.toFixed(1)}%`}
                    />
                  </div>
                  <p className="text-[11px] font-semibold text-slate-600 dark:text-[#aebac1]">
                    CMV ({cmoDisplayCmvPercent.toFixed(1)}%) + CMO ({cmoPercent.toFixed(1)}%) • Margem restante:{' '}
                    <strong>{Math.max(0, 100 - primeCostPercent).toFixed(1)}%</strong>
                  </p>
                </div>
              </div>

              {/* Composição do CMO & Ranking de Custo por Colaborador */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-6 rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-4 space-y-3">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1] flex items-center gap-1.5">
                    <Layers size={14} className="text-[#00a884]" />
                    <span>Composição do CMO ({cmoCompetence})</span>
                  </h4>
                  {cmoCompositionItems.length === 0 ? (
                    <p className="text-xs text-slate-500 py-6 text-center">
                      Importe holerites, GFD FGTS e DARF na aba &ldquo;Folha, DP &amp; Colaboradores&rdquo; para detalhar a composição.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {cmoCompositionItems.map((comp) => (
                        <div key={comp.key} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-slate-700 dark:text-[#e9edef]">{comp.label}</span>
                            <span className="font-black tabular-nums text-slate-900 dark:text-white">
                              {formatCents(comp.cents)}{' '}
                              <span className="text-[10.5px] font-semibold text-slate-400">({comp.pctOfCmo}%)</span>
                            </span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-[#202c33] overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${comp.barCls}`}
                              style={{ width: `${Math.min(100, Math.max(0, comp.pctOfCmo))}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="lg:col-span-6 rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-4 space-y-3">
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1] flex items-center gap-1.5">
                    <Users size={14} className="text-indigo-500" />
                    <span>Ranking de Custo por Colaborador ({cmoOverview?.byEmployee?.length || 0})</span>
                  </h4>
                  {(cmoOverview?.byEmployee || []).length === 0 ? (
                    <p className="text-xs text-slate-500 py-6 text-center">
                      Nenhum custo individual consolidado nesta competência ainda.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                      {(cmoOverview?.byEmployee || []).map((emp, idx) => (
                        <div
                          key={`${emp.employeeId || emp.fullName}_${idx}`}
                          className="rounded-xl border border-slate-100 dark:border-[#2a3942] bg-slate-50/75 dark:bg-[#202c33]/60 p-2.5 space-y-1.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-black text-slate-900 dark:text-white">
                                #{idx + 1} {emp.fullName}
                              </span>
                              {emp.roleTitle && (
                                <span className="ml-1.5 text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                                  • {emp.roleTitle}
                                </span>
                              )}
                            </div>
                            <span className="font-black text-indigo-700 dark:text-indigo-300 tabular-nums shrink-0">
                              {formatCents(emp.totalCostCents)} ({Number(emp.sharePercent || 0).toFixed(1)}%)
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-2 text-[10.5px] text-slate-500 dark:text-[#aebac1] tabular-nums">
                            <span>Bruto: {formatCents(emp.grossEarningsCents)}</span>
                            <span>• FGTS: {formatCents(emp.fgtsCents)}</span>
                            {emp.pdvValesCents > 0 && <span>• Vales PDV: {formatCents(emp.pdvValesCents)}</span>}
                            {emp.overtimeCents > 0 && <span>• Extras: {formatCents(emp.overtimeCents)}</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Alertas CMO */}
              {Array.isArray(cmoOverview?.alerts) && cmoOverview.alerts.length > 0 && (
                <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2">
                  <h4 className="text-xs font-black uppercase tracking-wider text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                    <AlertTriangle size={14} />
                    <span>Diagnósticos &amp; Alertas do CMO</span>
                  </h4>
                  <ul className="space-y-1 text-xs text-amber-900 dark:text-amber-100">
                    {cmoOverview.alerts.map((al, idx) => (
                      <li key={`${al.code}_${idx}`}>• {al.message}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modal: "+ Criar Produto no Catálogo e Vincular" */}
      {createAndLinkModal && (
        <div
          className="fixed inset-0 z-[10020] bg-slate-950/75 backdrop-blur-sm p-3 sm:p-6 flex items-center justify-center"
          onClick={() => !mappingBusyItemId && setCreateAndLinkModal(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Criar Produto no Catálogo e Vincular Item NF-e"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-3xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#1a252c] shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <PackagePlus size={17} className="text-amber-500" />
                  <span>Criar Produto no Catálogo e Vincular</span>
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-[#8696a0] mt-0.5">
                  Item NF-e: <strong>{createAndLinkModal.item.description}</strong> ({formatQty(createAndLinkModal.item.commercial_qty, createAndLinkModal.item.commercial_unit)})
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(mappingBusyItemId)}
                onClick={() => setCreateAndLinkModal(null)}
                className="p-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] text-slate-500"
              >
                <X size={15} />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">
                  Nome Unificado no Catálogo *
                </label>
                <input
                  type="text"
                  value={createAndLinkModal.name}
                  onChange={(e) =>
                    setCreateAndLinkModal((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                  }
                  className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-bold"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Tipo</label>
                  <select
                    value={createAndLinkModal.itemType}
                    onChange={(e) =>
                      setCreateAndLinkModal((prev) => (prev ? { ...prev, itemType: e.target.value } : prev))
                    }
                    className="w-full px-2.5 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-bold"
                  >
                    <option value="M. PRIMA">M. PRIMA</option>
                    <option value="PRODUTO">PRODUTO</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Unidade Base</label>
                  <select
                    value={createAndLinkModal.baseUnit}
                    onChange={(e) =>
                      setCreateAndLinkModal((prev) =>
                        prev ? { ...prev, baseUnit: e.target.value as CashCatalogUnit } : prev
                      )
                    }
                    className="w-full px-2.5 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-bold"
                  >
                    <optgroup label="Inteiras">
                      {CASH_WHOLE_UNITS.map((u) => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </optgroup>
                    <optgroup label="Fracionadas">
                      {CASH_FRACTIONAL_UNITS.map((u) => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </optgroup>
                  </select>
                </div>

                <div>
                  <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">
                    Fator ({createAndLinkModal.item.commercial_unit || 'uCom'} → {createAndLinkModal.baseUnit})
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={createAndLinkModal.conversionFactor}
                    onChange={(e) =>
                      setCreateAndLinkModal((prev) =>
                        prev ? { ...prev, conversionFactor: e.target.value } : prev
                      )
                    }
                    className="w-full px-2.5 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-mono font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Categoria</label>
                  <input
                    type="text"
                    value={createAndLinkModal.category}
                    onChange={(e) =>
                      setCreateAndLinkModal((prev) => (prev ? { ...prev, category: e.target.value } : prev))
                    }
                    placeholder="Ex: CARNES"
                    className="w-full px-2.5 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Estoque Mín.</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={createAndLinkModal.minStockQty}
                    onChange={(e) =>
                      setCreateAndLinkModal((prev) => (prev ? { ...prev, minStockQty: e.target.value } : prev))
                    }
                    className="w-full px-2.5 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-black uppercase text-slate-500 mb-1">Estoque Máx.</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={createAndLinkModal.maxStockQty}
                    onChange={(e) =>
                      setCreateAndLinkModal((prev) => (prev ? { ...prev, maxStockQty: e.target.value } : prev))
                    }
                    className="w-full px-2.5 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-mono font-bold"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#2a3942]">
              <button
                type="button"
                disabled={Boolean(mappingBusyItemId)}
                onClick={() => setCreateAndLinkModal(null)}
                className="px-3.5 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2a3942] text-xs font-bold"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={Boolean(mappingBusyItemId)}
                onClick={() => void handleConfirmCreateAndLink()}
                className="px-4 py-2 min-h-[40px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5"
              >
                {mappingBusyItemId ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                <span>Criar, Salvar Regra e Vincular</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
