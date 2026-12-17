import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowUpDown,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CreditCard,
  Crosshair,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  Landmark,
  RotateCcw,
  Search,
  ShieldCheck,
  Table2,
  Tag,
  X
} from 'lucide-react';
import { formatCents } from '../../types/cashReconciliation';
import { buildRawReportViewModel, isRawReportRowHighlighted } from '../../utils/cashRawReportViewerHelper.mjs';
import type { RawReportHighlightTarget } from '../../utils/cashItemProvenanceHelper.mjs';
import {
  resolveUploadedFileInstitutionMeta,
  sortUploadedCashFilesBankFirst
} from '../../utils/cashFileUploadGuardHelper.mjs';
import {
  BankOfxLogoBadge,
  C6PayLogoBadge,
  PdvSourceBadge,
  RedeLogoBadge
} from './CashSourceBadge';
import type { UploadedCashFileItem } from './CashUploadDropzone';

interface RawReportKpi {
  id: string;
  label: string;
  amountCents?: number;
  valueText?: string;
  tone?: 'default' | 'emerald' | 'rose' | 'amber' | 'cyan' | 'indigo';
}

interface RawReportTableCell {
  key: string;
  text: string;
  subText?: string;
  amountCents?: number;
  badgeTone?: string;
}

interface RawReportTableRow {
  id: string;
  tone?: 'default' | 'muted' | 'warning' | 'danger' | 'success';
  rawRowIndex?: number;
  rawRef?: string;
  rawAmountCents?: number;
  rawTimeStr?: string;
  rawTerminalCode?: string;
  rawAcquirer?: string;
  cells: RawReportTableCell[];
}

interface RawReportFacet {
  key: string;
  label: string;
  options: Array<{ value: string; label: string; count: number }>;
}

interface RawReportSection {
  id: string;
  title: string;
  subtitle?: string;
  type: 'kv_list' | 'comparison_table' | 'mini_table';
  items?: Array<{
    label: string;
    amountCents?: number;
    valueText?: string;
    tone?: string;
    isTotal?: boolean;
  }>;
  headers?: string[];
  comparisonRows?: Array<{
    key: string;
    label: string;
    systemCents: number;
    realCents: number;
    diffCents: number;
    isTotal?: boolean;
  }>;
  columns?: Array<{ key: string; label: string; align: 'left' | 'right' | 'center' }>;
  rows?: Array<{
    id: string;
    cells: Array<{ key: string; text: string; amountCents?: number; tone?: string }>;
  }>;
}

interface RawReportViewModel {
  fileName: string;
  fileType: string;
  reportTitle: string;
  periodLabel: string;
  fileSizeLabel: string;
  rawText: string;
  warnings: string[];
  headerChips: Array<{ label: string; value: string }>;
  kind: 'tabular' | 'structured';
  kpis: RawReportKpi[];
  totalRowsCount?: number;
  filteredRowsCount?: number;
  distinctDates?: Array<{ value: string; label: string; count: number }>;
  facets?: RawReportFacet[];
  sortOptions?: Array<{ key: string; label: string }>;
  columns?: Array<{ key: string; label: string; align: 'left' | 'right' | 'center' }>;
  tableRows?: RawReportTableRow[];
  sections?: RawReportSection[];
}

const REPORT_BADGE_META: Record<string, { shortLabel: string; colorClass: string; icon: React.ReactNode }> = {
  pdv_vendas: {
    shortLabel: 'PDV Vendas',
    colorClass: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
    icon: <FileSpreadsheet size={13} />
  },
  pdv_itens_vendidos: {
    shortLabel: 'PDV Itens',
    colorClass: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30',
    icon: <FileSpreadsheet size={13} />
  },
  pdv_cancelamentos: {
    shortLabel: 'Cancelamentos',
    colorClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
    icon: <FileSpreadsheet size={13} />
  },
  pdv_descontos: {
    shortLabel: 'Descontos',
    colorClass: 'bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/30',
    icon: <FileSpreadsheet size={13} />
  },
  rel_conferencia: {
    shortLabel: 'Planilha Conf.',
    colorClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    icon: <FileSpreadsheet size={13} />
  },
  fechamento_txt: {
    shortLabel: 'Fita Mov.Caixa',
    colorClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    icon: <FileText size={13} />
  },
  fechamento_resumo_txt: {
    shortLabel: 'Fita Cego (.txt)',
    colorClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    icon: <FileText size={13} />
  },
  extrato_ofx: {
    shortLabel: 'Extrato OFX',
    colorClass: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30',
    icon: <Landmark size={13} />
  },
  extrato_generico: {
    shortLabel: 'Extrato Banco',
    colorClass: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30',
    icon: <Landmark size={13} />
  },
  adquirente_rede: {
    shortLabel: 'Maq. Rede',
    colorClass: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30',
    icon: <CreditCard size={13} />
  },
  adquirente_c6pay: {
    shortLabel: 'Maq. C6 Pay',
    colorClass: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30',
    icon: <CreditCard size={13} />
  },
  unknown: {
    shortLabel: 'Relatório',
    colorClass: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
    icon: <FileText size={13} />
  }
};

function kpiToneClass(tone?: string): string {
  switch (tone) {
    case 'emerald':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'rose':
      return 'text-rose-600 dark:text-rose-400';
    case 'amber':
      return 'text-amber-600 dark:text-amber-400';
    case 'cyan':
      return 'text-cyan-600 dark:text-cyan-400';
    case 'indigo':
      return 'text-indigo-600 dark:text-indigo-400';
    default:
      return 'text-slate-900 dark:text-white';
  }
}

function cellBadgeClass(tone?: string): string {
  switch (tone) {
    case 'emerald':
      return 'px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-black text-[10.5px]';
    case 'rose':
      return 'px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-700 dark:text-rose-300 font-black text-[10.5px]';
    case 'amber':
      return 'px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300 font-black text-[10.5px]';
    case 'cyan':
      return 'px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 font-black text-[10.5px]';
    case 'indigo':
      return 'px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 font-black text-[10.5px]';
    default:
      return '';
  }
}

interface CashRawReportViewerModalProps {
  files: UploadedCashFileItem[];
  selectedFileId: string | null;
  onSelectFileId: (fileId: string) => void;
  onClose: () => void;
  highlightTarget?: RawReportHighlightTarget | null;
  posNicknames?: Record<string, string>;
  onOpenPosNicknameModal?: (terminalCode?: string, acquirer?: string) => void;
  onClearHighlight?: () => void;
}

export function CashRawReportViewerModal({
  files,
  selectedFileId,
  onSelectFileId,
  onClose,
  highlightTarget = null,
  posNicknames,
  onOpenPosNicknameModal,
  onClearHighlight
}: CashRawReportViewerModalProps) {
  const inspectableFiles = useMemo(
    () => sortUploadedCashFilesBankFirst(files.filter((f) => f?.parsed?.status === 'ok')),
    [files]
  );

  const activeFile = useMemo(
    () =>
      inspectableFiles.find((f) => f.id === selectedFileId) ||
      files.find((f) => f.id === selectedFileId) ||
      null,
    [inspectableFiles, files, selectedFileId]
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [activeFilterFacet, setActiveFilterFacet] = useState('');
  const [activeFilterValue, setActiveFilterValue] = useState('');
  const [sortBy, setSortBy] = useState('original');
  const [txtDisplayMode, setTxtDisplayMode] = useState<'structured' | 'raw_tape'>('structured');
  const [copiedTape, setCopiedTape] = useState(false);
  const [isolateHighlightedOnly, setIsolateHighlightedOnly] = useState(false);
  const highlightedRowRef = useRef<HTMLTableRowElement | null>(null);

  useEffect(() => {
    setSearchQuery('');
    setDateFilter('');
    setActiveFilterFacet('');
    setActiveFilterValue('');
    setSortBy('original');
    setTxtDisplayMode('structured');
    setCopiedTape(false);
    setIsolateHighlightedOnly(false);
  }, [selectedFileId, highlightTarget]);

  useEffect(() => {
    if (!selectedFileId) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedFileId, onClose]);

  const vm = useMemo<RawReportViewModel | null>(() => {
    if (!activeFile) return null;
    return buildRawReportViewModel(activeFile, {
      searchQuery,
      dateFilter,
      activeFilterFacet,
      activeFilterValue,
      sortBy,
      posNicknames
    }) as RawReportViewModel;
  }, [activeFile, searchQuery, dateFilter, activeFilterFacet, activeFilterValue, sortBy, posNicknames]);

  const isHighlightActiveInCurrentFile = useMemo(
    () =>
      Boolean(
        highlightTarget &&
          activeFile &&
          (highlightTarget.fileId === activeFile.id ||
            (!highlightTarget.fileId && highlightTarget.fileName === activeFile.fileName))
      ),
    [highlightTarget, activeFile]
  );

  const highlightedRowIds = useMemo(() => {
    const ids = new Set<string>();
    if (!isHighlightActiveInCurrentFile || !highlightTarget || vm?.kind !== 'tabular') {
      return ids;
    }
    for (const row of vm.tableRows || []) {
      if (isRawReportRowHighlighted(row, highlightTarget)) {
        ids.add(row.id);
      }
    }
    return ids;
  }, [isHighlightActiveInCurrentFile, highlightTarget, vm]);

  const displayedTableRows = useMemo(() => {
    const allRows = vm?.tableRows || [];
    if (isolateHighlightedOnly && isHighlightActiveInCurrentFile && highlightedRowIds.size > 0) {
      return allRows.filter((row) => highlightedRowIds.has(row.id));
    }
    return allRows;
  }, [vm, isolateHighlightedOnly, isHighlightActiveInCurrentFile, highlightedRowIds]);

  useEffect(() => {
    if (!isHighlightActiveInCurrentFile || highlightedRowIds.size === 0) return;
    const timer = window.setTimeout(() => {
      highlightedRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [isHighlightActiveInCurrentFile, highlightedRowIds.size, selectedFileId, isolateHighlightedOnly]);

  if (!selectedFileId || !activeFile || !vm || typeof document === 'undefined') {
    return null;
  }

  const activeIdx = inspectableFiles.findIndex((f) => f.id === activeFile.id);
  const hasPrev = activeIdx > 0;
  const hasNext = activeIdx >= 0 && activeIdx < inspectableFiles.length - 1;
  const activeMeta = REPORT_BADGE_META[vm.fileType] || REPORT_BADGE_META.unknown;
  const hasAnyFilter = Boolean(searchQuery.trim() || dateFilter || activeFilterValue || sortBy !== 'original');

  const handleCopyRawText = async () => {
    if (!vm.rawText) return;
    try {
      await navigator.clipboard.writeText(vm.rawText);
      setCopiedTape(true);
      setTimeout(() => setCopiedTape(false), 2000);
    } catch {
      // fallback silencioso
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[10020] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-7xl max-h-[94vh] rounded-2xl sm:rounded-3xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#0b141a] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* CABEÇALHO PRINCIPAL */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-[#2a3942] bg-white/95 dark:bg-[#111b21]/95 flex flex-col gap-2.5 shrink-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs font-black ${activeMeta.colorClass}`}>
                  {activeMeta.icon}
                  {vm.reportTitle}
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-black">
                  <ShieldCheck size={12} /> Relatório Real Original • 100% Fiel ao Arquivo
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-slate-900 dark:text-white break-all">{vm.fileName}</span>
                {vm.headerChips.map((chip, idx) => (
                  <span
                    key={`chip_${idx}`}
                    className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-[11px] text-slate-700 dark:text-[#d1d7db]"
                  >
                    <span className="text-slate-500 dark:text-[#8696a0]">{chip.label}:</span>{' '}
                    <strong>{chip.value}</strong>
                  </span>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
              {onOpenPosNicknameModal && (
                <button
                  type="button"
                  onClick={() => onOpenPosNicknameModal(highlightTarget?.idPdc || undefined)}
                  className="px-2.5 py-1.5 rounded-xl border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20 text-[11px] font-black text-cyan-700 dark:text-cyan-300 inline-flex items-center gap-1.5 transition-colors"
                  title="Associar códigos PDC/Terminal às maquininhas físicas (POS 01, POS 02...)"
                >
                  <Tag size={13} /> Maquininhas PDC
                </button>
              )}
              {inspectableFiles.length > 1 && (
                <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-100 dark:bg-[#202c33] p-0.5">
                  <button
                    type="button"
                    disabled={!hasPrev}
                    onClick={() => hasPrev && onSelectFileId(inspectableFiles[activeIdx - 1].id)}
                    className="p-1.5 rounded-lg disabled:opacity-35 hover:bg-white dark:hover:bg-[#111b21] text-slate-700 dark:text-[#e9edef] transition-colors"
                    title="Relatório anterior"
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <span className="px-2 text-[11px] font-black text-slate-700 dark:text-[#aebac1] tabular-nums">
                    {activeIdx + 1}/{inspectableFiles.length}
                  </span>
                  <button
                    type="button"
                    disabled={!hasNext}
                    onClick={() => hasNext && onSelectFileId(inspectableFiles[activeIdx + 1].id)}
                    className="p-1.5 rounded-lg disabled:opacity-35 hover:bg-white dark:hover:bg-[#111b21] text-slate-700 dark:text-[#e9edef] transition-colors"
                    title="Próximo relatório"
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] hover:border-rose-500/50 hover:text-rose-500 text-xs font-bold text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1.5 transition-colors"
              >
                <X size={14} /> Fechar
              </button>
            </div>
          </div>

          {/* FAIXA DE NAVEGAÇÃO RÁPIDA ENTRE TODOS OS RELATÓRIOS IMPORTADOS */}
          {inspectableFiles.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 pt-0.5 scrollbar-thin">
              {inspectableFiles.map((fileItem) => {
                const fType = fileItem.parsed?.fileType || 'unknown';
                const fMeta = REPORT_BADGE_META[fType] || REPORT_BADGE_META.unknown;
                const instMeta = resolveUploadedFileInstitutionMeta(fileItem);
                const isSelected = fileItem.id === activeFile.id;
                const rowCount = Array.isArray(fileItem.parsed?.rows) ? fileItem.parsed.rows.length : 0;
                return (
                  <button
                    key={fileItem.id}
                    type="button"
                    onClick={() => onSelectFileId(fileItem.id)}
                    title={fileItem.fileName}
                    className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1.5 shrink-0 transition-all ${
                      isSelected
                        ? 'border-[#00a884] bg-[#00a884]/15 text-[#008f6f] dark:text-[#00a884] shadow-sm'
                        : 'border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33]/75 text-slate-600 dark:text-[#aebac1] hover:border-slate-400'
                    }`}
                  >
                    {instMeta.badgeKind === 'ofx' ? (
                      <BankOfxLogoBadge bankLabel={instMeta.bankLabel} compact />
                    ) : instMeta.badgeKind === 'c6pay' ? (
                      <C6PayLogoBadge compact />
                    ) : instMeta.badgeKind === 'rede' ? (
                      <RedeLogoBadge compact />
                    ) : instMeta.badgeKind === 'pdv' ? (
                      <>
                        <PdvSourceBadge compact tone="neutral" />
                        <span>{fMeta.shortLabel}</span>
                      </>
                    ) : (
                      <>
                        {fMeta.icon}
                        <span>{fMeta.shortLabel}</span>
                      </>
                    )}
                    {rowCount > 0 && (
                      <span className="px-1.5 py-0.2 rounded-full bg-white/80 dark:bg-[#111b21] text-[10px] font-black tabular-nums">
                        {rowCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* CORPO ROLÁVEL */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {/* SPOTLIGHT DO LANÇAMENTO APONTADO VIA "VER NO RELATÓRIO" */}
          {highlightTarget && (
            <div className="rounded-2xl border-2 border-amber-400/70 bg-gradient-to-r from-amber-500/15 via-amber-500/10 to-cyan-500/10 px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3 shadow-sm">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10.5px] font-black uppercase tracking-wider">
                    <Crosshair size={12} /> Lançamento Apontado neste Relatório
                  </span>
                  {highlightTarget.provenance?.rowBadgeText && (
                    <span className="px-2 py-0.5 rounded-lg bg-white/80 dark:bg-[#111b21] border border-amber-500/40 text-amber-800 dark:text-amber-300 font-black tabular-nums">
                      {highlightTarget.provenance.rowBadgeText}
                    </span>
                  )}
                  {highlightTarget.amountCents !== undefined && (
                    <span className="px-2 py-0.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-800 dark:text-emerald-300 font-black tabular-nums">
                      {formatCents(Math.abs(highlightTarget.amountCents))}
                    </span>
                  )}
                  {highlightTarget.provenance?.uniqueDocRef && (
                    <span className="px-2 py-0.5 rounded-lg bg-slate-900/10 dark:bg-[#202c33] text-slate-800 dark:text-[#e9edef] font-mono text-[11px] font-bold">
                      {highlightTarget.provenance.uniqueDocRef}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-700 dark:text-[#d1d7db] font-medium">
                  {highlightTarget.provenance?.terminalBadgeText && (
                    <span className="font-bold text-cyan-700 dark:text-cyan-300 mr-2">
                      {highlightTarget.provenance.terminalBadgeText}
                    </span>
                  )}
                  {highlightTarget.timeStr && <span className="mr-2">Hora: <strong>{highlightTarget.timeStr}</strong></span>}
                  {highlightTarget.provenance?.rawDateNotice && (
                    <span className="text-amber-700 dark:text-amber-300 font-bold mr-2">
                      • {highlightTarget.provenance.rawDateNotice}
                    </span>
                  )}
                  {highlightTarget.provenance?.financialDetailText && (
                    <span className="text-slate-600 dark:text-[#aebac1]">
                      • {highlightTarget.provenance.financialDetailText}
                    </span>
                  )}
                </p>
                {!isHighlightActiveInCurrentFile && (
                  <p className="text-[11px] font-bold text-amber-700 dark:text-amber-300">
                    Você está navegando em outro arquivo; a linha apontada pertence a "{highlightTarget.fileName}".
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {highlightTarget.idPdc && onOpenPosNicknameModal && (
                  <button
                    type="button"
                    onClick={() => onOpenPosNicknameModal(highlightTarget.idPdc)}
                    className="px-2.5 py-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-800 dark:text-cyan-200 text-[11px] font-black inline-flex items-center gap-1 transition-colors"
                  >
                    <Tag size={12} /> Nomear PDC {highlightTarget.idPdc}
                  </button>
                )}
                {isHighlightActiveInCurrentFile && highlightedRowIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsolateHighlightedOnly((prev) => !prev)}
                    className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-black inline-flex items-center gap-1 transition-colors ${
                      isolateHighlightedOnly
                        ? 'border-amber-500 bg-amber-500 text-slate-950'
                        : 'border-amber-500/40 bg-white/80 dark:bg-[#111b21] text-amber-800 dark:text-amber-300 hover:bg-amber-500/20'
                    }`}
                  >
                    <Eye size={12} />
                    {isolateHighlightedOnly ? 'Mostrar todas as linhas' : 'Isolar só esta linha'}
                  </button>
                )}
                {onClearHighlight && (
                  <button
                    type="button"
                    onClick={onClearHighlight}
                    className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-white/80 dark:bg-[#111b21] hover:border-rose-500/40 text-slate-700 dark:text-[#aebac1] text-[11px] font-bold inline-flex items-center gap-1 transition-colors"
                  >
                    <X size={12} /> Limpar destaque
                  </button>
                )}
              </div>
            </div>
          )}

          {/* ALERTAS ORIGINAIS DO PARSER SE HOUVER */}
          {vm.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-amber-500" />
              <div className="space-y-0.5">
                {vm.warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            </div>
          )}

          {/* KPIS REAIS DO ARQUIVO / SELEÇÃO */}
          {vm.kpis.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
              {vm.kpis.map((kpi) => (
                <div
                  key={kpi.id}
                  className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] px-3.5 py-2.5 shadow-sm"
                >
                  <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0] truncate">
                    {kpi.label}
                  </p>
                  <p className={`text-sm sm:text-base font-black tabular-nums mt-0.5 ${kpiToneClass(kpi.tone)}`}>
                    {kpi.amountCents !== undefined ? formatCents(kpi.amountCents) : kpi.valueText || '-'}
                  </p>
                </div>
              ))}
            </div>
          )}

          {/* BARRA DE BUSCA, ORDENAÇÃO, FILTROS E ALTERNADOR FITA TXT */}
          <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar por descrição, valor (ex: 108,00), horário, pedido, NSU, operador..."
                  className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-xs text-slate-800 dark:text-[#e9edef] placeholder:text-slate-400 focus:outline-none focus:border-[#00a884]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {vm.kind === 'tabular' && vm.sortOptions && (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-xs">
                    <ArrowUpDown size={13} className="text-slate-400 shrink-0" />
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value)}
                      className="bg-transparent font-bold text-slate-700 dark:text-[#e9edef] focus:outline-none cursor-pointer"
                    >
                      {vm.sortOptions.map((opt) => (
                        <option key={opt.key} value={opt.key} className="bg-white dark:bg-[#202c33]">
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {vm.rawText && (
                  <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-100 dark:bg-[#202c33] p-0.5 text-[11px] font-black">
                    <button
                      type="button"
                      onClick={() => setTxtDisplayMode('structured')}
                      className={`px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition-all ${
                        txtDisplayMode === 'structured'
                          ? 'bg-[#00a884] text-white shadow-sm'
                          : 'text-slate-600 dark:text-[#aebac1]'
                      }`}
                    >
                      <Table2 size={12} /> Visão Organizada
                    </button>
                    <button
                      type="button"
                      onClick={() => setTxtDisplayMode('raw_tape')}
                      className={`px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition-all ${
                        txtDisplayMode === 'raw_tape'
                          ? 'bg-[#00a884] text-white shadow-sm'
                          : 'text-slate-600 dark:text-[#aebac1]'
                      }`}
                    >
                      <FileText size={12} /> Fita Original (.txt)
                    </button>
                  </div>
                )}

                {hasAnyFilter && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setDateFilter('');
                      setActiveFilterFacet('');
                      setActiveFilterValue('');
                      setSortBy('original');
                    }}
                    className="px-2.5 py-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[11px] font-black inline-flex items-center gap-1 transition-colors"
                  >
                    <RotateCcw size={12} /> Limpar Filtros
                  </button>
                )}
              </div>
            </div>

            {/* PÍLULAS DE DATAS QUANDO O ARQUIVO ABRANGE MAIS DE 1 DIA */}
            {vm.kind === 'tabular' && (vm.distinctDates?.length || 0) > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100 dark:border-[#202c33]">
                <span className="text-[10.5px] font-black uppercase text-slate-400 inline-flex items-center gap-1 mr-1">
                  <Calendar size={11} /> Datas no Arquivo:
                </span>
                <button
                  type="button"
                  onClick={() => setDateFilter('')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                    !dateFilter
                      ? 'bg-cyan-500 text-white'
                      : 'bg-slate-100 dark:bg-[#202c33] text-slate-600 dark:text-[#aebac1] hover:border-cyan-500/40'
                  }`}
                >
                  Todas ({vm.totalRowsCount || 0})
                </button>
                {vm.distinctDates!.map((dt) => (
                  <button
                    key={dt.value}
                    type="button"
                    onClick={() => setDateFilter(dateFilter === dt.value ? '' : dt.value)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold tabular-nums transition-all ${
                      dateFilter === dt.value
                        ? 'bg-cyan-500 text-white'
                        : 'bg-slate-100 dark:bg-[#202c33] text-slate-700 dark:text-[#d1d7db] hover:bg-cyan-500/15'
                    }`}
                  >
                    {dt.label} ({dt.count})
                  </button>
                ))}
              </div>
            )}

            {/* PÍLULAS DE FILTRO RÁPIDO POR COLUNA / FACETA */}
            {vm.kind === 'tabular' && (vm.facets?.length || 0) > 0 && (
              <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-[#202c33]">
                {vm.facets!.map((facet) => (
                  <div key={facet.key} className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10.5px] font-black uppercase text-slate-400 inline-flex items-center gap-1 mr-1">
                      <Filter size={10} /> {facet.label}:
                    </span>
                    {facet.options.slice(0, 12).map((opt) => {
                      const isSelected = activeFilterFacet === facet.key && activeFilterValue === opt.value;
                      return (
                        <button
                          key={`${facet.key}_${opt.value}`}
                          type="button"
                          onClick={() => {
                            if (isSelected) {
                              setActiveFilterFacet('');
                              setActiveFilterValue('');
                            } else {
                              setActiveFilterFacet(facet.key);
                              setActiveFilterValue(opt.value);
                            }
                          }}
                          className={`px-2.5 py-0.5 rounded-lg border text-[11px] font-bold transition-all ${
                            isSelected
                              ? 'border-[#00a884] bg-[#00a884] text-white'
                              : 'border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-slate-700 dark:text-[#d1d7db] hover:border-[#00a884]/50'
                          }`}
                        >
                          {opt.label} <span className="opacity-75 tabular-nums">({opt.count})</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* CONTEÚDO PRINCIPAL: FITA ORIGINAL (.TXT) OU TABELA REAL OU SEÇÕES ESTRUTURADAS */}
          {vm.rawText && txtDisplayMode === 'raw_tape' ? (
            <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#2a3942] flex items-center justify-between gap-2 bg-slate-50 dark:bg-[#202c33]/70">
                <span className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-[#aebac1] inline-flex items-center gap-1.5">
                  <Eye size={13} className="text-[#00a884]" /> Impressão Integral da Fita Original (.txt)
                </span>
                <button
                  type="button"
                  onClick={handleCopyRawText}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-[#00a884] text-[11px] font-bold text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1 transition-colors"
                >
                  {copiedTape ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                  {copiedTape ? 'Copiado!' : 'Copiar Fita'}
                </button>
              </div>
              <pre className="p-4 text-xs font-mono leading-relaxed text-slate-800 dark:text-[#e9edef] overflow-x-auto whitespace-pre">
                {searchQuery.trim()
                  ? vm.rawText
                      .split(/\r?\n/)
                      .filter((ln) => ln.toLowerCase().includes(searchQuery.trim().toLowerCase()))
                      .join('\n') || 'Nenhuma linha da fita contém o termo pesquisado.'
                  : vm.rawText}
              </pre>
            </div>
          ) : vm.kind === 'tabular' ? (
            <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] overflow-hidden shadow-sm">
              {(vm.tableRows?.length || 0) === 0 ? (
                <p className="py-12 text-center text-xs text-slate-500 dark:text-[#8696a0]">
                  Nenhum registro deste relatório corresponde ao filtro selecionado.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-100/90 dark:bg-[#202c33] border-b border-slate-200 dark:border-[#2a3942] text-[10.5px] font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
                        {(vm.columns || []).map((col) => (
                          <th
                            key={col.key}
                            className={`px-3 py-2.5 whitespace-nowrap ${
                              col.align === 'right'
                                ? 'text-right'
                                : col.align === 'center'
                                  ? 'text-center'
                                  : 'text-left'
                            }`}
                          >
                            {col.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#202c33]">
                      {displayedTableRows.map((row, rowArrayIdx) => {
                        const isHighlighted = highlightedRowIds.has(row.id);
                        const isFirstHighlighted =
                          isHighlighted &&
                          displayedTableRows.findIndex((candidate) => highlightedRowIds.has(candidate.id)) === rowArrayIdx;
                        const rowBg = isHighlighted
                          ? 'bg-amber-500/20 dark:bg-amber-500/15 ring-2 ring-inset ring-amber-400 shadow-inner'
                          : row.tone === 'danger'
                            ? 'bg-rose-500/5 hover:bg-rose-500/10'
                            : row.tone === 'warning'
                              ? 'bg-amber-500/5 hover:bg-amber-500/10'
                              : row.tone === 'muted'
                                ? 'bg-slate-50/70 dark:bg-[#111b21]/50 opacity-85 hover:opacity-100'
                                : 'hover:bg-slate-50 dark:hover:bg-[#202c33]/50';
                        return (
                          <tr
                            key={row.id}
                            ref={isFirstHighlighted ? highlightedRowRef : undefined}
                            className={`transition-colors ${rowBg}`}
                          >
                            {row.cells.map((cell, cellIdx) => {
                              const colDef = (vm.columns || []).find((c) => c.key === cell.key);
                              const alignCls =
                                colDef?.align === 'right'
                                  ? 'text-right tabular-nums font-bold'
                                  : colDef?.align === 'center'
                                    ? 'text-center tabular-nums text-slate-400'
                                    : 'text-left';
                              const amtColor =
                                cell.amountCents !== undefined
                                  ? cell.amountCents < 0
                                    ? 'text-rose-600 dark:text-rose-400 font-black'
                                    : 'text-slate-900 dark:text-white font-black'
                                  : 'text-slate-800 dark:text-[#e9edef]';
                              return (
                                <td key={cell.key} className={`px-3 py-2 align-top ${alignCls}`}>
                                  {cellIdx === 0 && isHighlighted && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[9.5px] font-black uppercase tracking-wide mb-1 mr-1.5">
                                      👈 LINHA DE ORIGEM
                                    </span>
                                  )}
                                  {cell.badgeTone ? (
                                    <span className={cellBadgeClass(cell.badgeTone)}>{cell.text}</span>
                                  ) : (
                                    <span className={amtColor}>{cell.text}</span>
                                  )}
                                  {cell.subText && (
                                    <span className="block text-[10.5px] font-normal text-slate-500 dark:text-[#8696a0] mt-0.5">
                                      {cell.subText}
                                    </span>
                                  )}
                                  {cell.key === 'terminal' && row.rawTerminalCode && onOpenPosNicknameModal && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenPosNicknameModal(row.rawTerminalCode, row.rawAcquirer)}
                                      className="mt-1 inline-flex items-center gap-1 text-[10px] font-black text-cyan-700 dark:text-cyan-300 hover:underline"
                                      title={`Configurar apelido POS para PDC ${row.rawTerminalCode}`}
                                    >
                                      <Tag size={10} /> Nomear PDC
                                    </button>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {(vm.sections || []).map((sec) => {
                const spanFull = sec.type === 'comparison_table' || (sec.rows?.length || 0) > 8;
                return (
                  <div
                    key={sec.id}
                    className={`rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-4 space-y-3 shadow-sm ${
                      spanFull ? 'lg:col-span-2' : ''
                    }`}
                  >
                    <div>
                      <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white">
                        {sec.title}
                      </h4>
                      {sec.subtitle && (
                        <p className="text-[11px] text-slate-500 dark:text-[#8696a0] mt-0.5">{sec.subtitle}</p>
                      )}
                    </div>

                    {sec.type === 'kv_list' && (
                      <div className="divide-y divide-slate-100 dark:divide-[#202c33] text-xs">
                        {(sec.items || []).map((it, idx) => (
                          <div
                            key={idx}
                            className={`py-2 flex items-center justify-between gap-3 ${
                              it.isTotal
                                ? 'font-black bg-slate-50 dark:bg-[#202c33]/70 px-2.5 rounded-xl my-0.5'
                                : ''
                            }`}
                          >
                            <span className="text-slate-700 dark:text-[#d1d7db]">{it.label}</span>
                            <span className={`tabular-nums font-bold shrink-0 ${kpiToneClass(it.tone)}`}>
                              {it.amountCents !== undefined ? formatCents(it.amountCents) : it.valueText || '-'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {sec.type === 'comparison_table' && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs border-collapse">
                          <thead>
                            <tr className="bg-slate-100 dark:bg-[#202c33] text-[10.5px] font-black uppercase text-slate-600 dark:text-[#aebac1]">
                              {(sec.headers || []).map((h, hIdx) => (
                                <th
                                  key={hIdx}
                                  className={`px-3 py-2 ${hIdx === 0 ? 'text-left' : 'text-right'}`}
                                >
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#202c33]">
                            {(sec.comparisonRows || []).map((cr) => (
                              <tr
                                key={cr.key}
                                className={
                                  cr.isTotal
                                    ? 'bg-slate-100/80 dark:bg-[#202c33]/80 font-black'
                                    : 'hover:bg-slate-50 dark:hover:bg-[#202c33]/40'
                                }
                              >
                                <td className="px-3 py-2 text-slate-800 dark:text-[#e9edef] font-semibold">
                                  {cr.label}
                                </td>
                                <td className="px-3 py-2 text-right tabular-nums text-slate-800 dark:text-[#e9edef]">
                                  {formatCents(cr.systemCents)}
                                </td>
                                <td className="px-3 py-2 text-right tabular-nums text-slate-900 dark:text-white font-bold">
                                  {formatCents(cr.realCents)}
                                </td>
                                <td
                                  className={`px-3 py-2 text-right tabular-nums font-black ${
                                    Math.abs(cr.diffCents) <= 5
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : cr.diffCents > 0
                                        ? 'text-indigo-600 dark:text-indigo-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                  }`}
                                >
                                  {cr.diffCents > 0 ? `+${formatCents(cr.diffCents)}` : formatCents(cr.diffCents)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {sec.type === 'mini_table' && (
                      <div className="overflow-x-auto max-h-80 overflow-y-auto">
                        <table className="w-full text-xs border-collapse">
                          <thead className="sticky top-0 bg-slate-100 dark:bg-[#202c33]">
                            <tr className="text-[10.5px] font-black uppercase text-slate-600 dark:text-[#aebac1]">
                              {(sec.columns || []).map((col) => (
                                <th
                                  key={col.key}
                                  className={`px-3 py-2 ${col.align === 'right' ? 'text-right' : 'text-left'}`}
                                >
                                  {col.label}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#202c33]">
                            {(sec.rows || []).map((r) => (
                              <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-[#202c33]/40">
                                {r.cells.map((c) => {
                                  const colDef = (sec.columns || []).find((col) => col.key === c.key);
                                  return (
                                    <td
                                      key={c.key}
                                      className={`px-3 py-1.5 ${
                                        colDef?.align === 'right'
                                          ? 'text-right tabular-nums font-bold text-slate-900 dark:text-white'
                                          : 'text-left text-slate-700 dark:text-[#d1d7db]'
                                      }`}
                                    >
                                      {c.text}
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
