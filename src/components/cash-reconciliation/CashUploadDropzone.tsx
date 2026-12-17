import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload,
  FileSpreadsheet,
  FileText,
  Landmark,
  CheckCircle2,
  AlertTriangle,
  Lock,
  X,
  KeyRound,
  CreditCard,
  Loader2,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  PlugZap,
  Download,
  Eye,
  Settings
} from 'lucide-react';

import {
  ParsedCashFileResult,
  CashDuplicateFileInfo,
  CashQuarantinedSystemFile,
  CashReportCompleteness,
  CashSourcePeriodStat,
  CashValidationWarning,
  CompanyCashRoutineProfile,
  formatCents
} from '../../types/cashReconciliation';
import { formatDateBr } from '../../utils/cashReconciliationServiceHelper.mjs';
import { CashReportCompletenessBanner } from './CashReportCompletenessBanner';
import { CashRawReportViewerModal } from './CashRawReportViewerModal';
import {
  BankOfxLogoBadge,
  C6PayLogoBadge,
  PdvSourceBadge,
  RedeLogoBadge
} from './CashSourceBadge';
import {
  resolveUploadedFileInstitutionMeta,
  sortUploadedCashFilesBankFirst
} from '../../utils/cashFileUploadGuardHelper.mjs';

function formatParsedFileSubtitle(parsed: Partial<ParsedCashFileResult>, stat?: CashSourcePeriodStat): string {
  if (parsed.status !== 'ok') {
    return parsed.errorMessage || 'Aguardando leitura';
  }
  const summary = (parsed.summary || {}) as Record<string, unknown>;
  const pStart = parsed.periodStart ? formatDateBr(parsed.periodStart) : '';
  const pEnd = parsed.periodEnd ? formatDateBr(parsed.periodEnd) : '';
  const periodLabel = pStart && pEnd && pStart !== pEnd ? `${pStart} a ${pEnd}` : pStart;

  const origStartRaw = stat?.originalPeriodStart || String(summary.originalPeriodStart || '');
  const origEndRaw = stat?.originalPeriodEnd || String(summary.originalPeriodEnd || '');
  const origStart = origStartRaw ? formatDateBr(origStartRaw) : '';
  const origEnd = origEndRaw ? formatDateBr(origEndRaw) : '';
  const origRange = origStart && origEnd && origStart !== origEnd ? `${origStart} a ${origEnd}` : origStart;
  const dupTxCount = Number(stat?.duplicateTransactionsCount || 0);

  if (stat && (stat.ignoredRows > 0 || (origRange && origRange !== periodLabel))) {
    const keptCount = stat.keptRows;
    const origTotal = stat.originalTotalRows || stat.totalRows || (parsed.rows?.length || 0);
    const baseText = `${keptCount} de ${origTotal} reg. em ${periodLabel || pStart || 'data'}`;
    const rangeInfo = origRange && origRange !== periodLabel ? ` • extraído de ${origRange}` : ` • ${stat.ignoredRows} fora da data`;
    const dupInfo = dupTxCount > 0 ? ` • ${dupTxCount} repetido(s) ignorado(s)` : '';
    return `${baseText}${rangeInfo}${dupInfo}`;
  }

  let countLabel = `${parsed.rows?.length || 0} registro(s)`;
  if (parsed.fileType === 'rel_conferencia') {
    const sysRows = (summary.systemRows || {}) as Record<string, number>;
    const catCount = Number(summary.parsedCategoryCount ?? Object.keys(sysRows).length);
    const total = Number(sysRows.total || 0);
    countLabel = total > 0
      ? `Consolidado (${catCount} cat. • Sistema ${formatCents(total)})`
      : `Consolidado (${catCount} categoria(s))`;
  } else if (parsed.fileType === 'fechamento_txt') {
    const sangria = Number(summary.sangriaCents || 0);
    const saldo = Number(summary.saldoDinheiroCents || 0);
    countLabel = `Resumo fita (Sangria ${formatCents(sangria)} • Saldo ${formatCents(saldo)})`;
  } else if (parsed.fileType === 'fechamento_resumo_txt') {
    const liq = Number(summary.faturamentoLiquidoCents || summary.faturamentoBrutoCents || 0);
    countLabel = `Resumo gerencial (${formatCents(liq)})`;
  }

  const base = periodLabel ? `${countLabel} • ${periodLabel}` : countLabel;
  return dupTxCount > 0 ? `${base} • ${dupTxCount} repetido(s) ignorado(s)` : base;
}

export interface UploadedCashFileItem {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  arrayBuffer?: ArrayBuffer;
  textContent?: string;
  parsed: ParsedCashFileResult;
}

const FILE_TYPE_META: Record<string, { label: string; colorClass: string; icon: React.ReactNode }> = {
  pdv_vendas: {
    label: 'PDV Vendas (Recebimentos)',
    colorClass: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20',
    icon: <FileSpreadsheet size={15} />
  },
  pdv_itens_vendidos: {
    label: 'PDV Itens Vendidos',
    colorClass: 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20',
    icon: <FileSpreadsheet size={15} />
  },
  pdv_cancelamentos: {
    label: 'PDV Cancelamentos',
    colorClass: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20',
    icon: <FileSpreadsheet size={15} />
  },
  pdv_descontos: {
    label: 'PDV Descontos',
    colorClass: 'bg-pink-500/10 text-pink-600 dark:text-pink-400 border-pink-500/20',
    icon: <FileSpreadsheet size={15} />
  },
  rel_conferencia: {
    label: 'Planilha de Conferência',
    colorClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
    icon: <FileSpreadsheet size={15} />
  },
  fechamento_txt: {
    label: 'Fita Mov.Caixa (.txt)',
    colorClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
    icon: <FileText size={15} />
  },
  fechamento_resumo_txt: {
    label: 'Fita Fechamento & Controle (.txt)',
    colorClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
    icon: <FileText size={15} />
  },
  extrato_ofx: {
    label: 'Extrato Bancário (OFX)',
    colorClass: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20',
    icon: <Landmark size={15} />
  },
  extrato_generico: {
    label: 'Extrato Planilha',
    colorClass: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20',
    icon: <Landmark size={15} />
  },
  adquirente_rede: {
    label: 'Maquininha Rede',
    colorClass: 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/20',
    icon: <CreditCard size={15} />
  },
  adquirente_c6pay: {
    label: 'Maquininha C6 Pay',
    colorClass: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20',
    icon: <CreditCard size={15} />
  },
  unknown: {
    label: 'Não Reconhecido',
    colorClass: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20',
    icon: <AlertTriangle size={15} />
  }
};

interface CashUploadDropzoneProps {
  files: UploadedCashFileItem[];
  isProcessing: boolean;
  savedPasswordsCount?: number;
  reportCompleteness?: CashReportCompleteness | null;
  routineProfile?: CompanyCashRoutineProfile | null;
  sourcePeriodStats?: CashSourcePeriodStat[];
  wrongDayWarnings?: CashValidationWarning[];
  quarantinedSystemFiles?: CashQuarantinedSystemFile[];
  duplicateFiles?: CashDuplicateFileInfo[];
  openChecklistNonce?: number;
  sessionResetSignal?: string | number;
  compactSummary?: boolean;
  companyCnpj?: string;
  pdvApiEnabled?: boolean;
  isPullingFromPdv?: boolean;
  c6Configured?: boolean;
  isSyncingC6?: boolean;
  showIntegrationButtonsInBar?: boolean;
  onAddFiles: (fileList: FileList | File[]) => void;
  onUnlockPasswordFile: (fileId: string, password: string, saveFixed?: boolean) => Promise<boolean> | void;
  onOpenPasswordModal?: (fileId: string) => void;
  onRemoveFile: (fileId: string) => void;
  onToggleRoutineBank?: (bankKey: string, enabled: boolean) => void;
  onToggleRoutineReport?: (fileType: string, enabled: boolean) => void;
  onAddRoutineBank?: (bank: { bankCode: string; bankLabel: string; acctLast4?: string }) => void;
  onOpenPdvApiModal?: () => void;
  onPullPdvByCnpj?: () => void;
  onTriggerC6Rel?: () => void;
  onOpenC6RelModal?: () => void;
  posNicknames?: Record<string, string>;
  onOpenPosNicknameModal?: (terminalCode?: string, acquirer?: string) => void;
}

export function CashUploadDropzone({
  files,
  isProcessing,
  savedPasswordsCount = 0,
  reportCompleteness = null,
  routineProfile = null,
  sourcePeriodStats = [],
  wrongDayWarnings = [],
  quarantinedSystemFiles = [],
  duplicateFiles = [],
  openChecklistNonce = 0,
  sessionResetSignal,
  compactSummary = false,
  companyCnpj = '',
  pdvApiEnabled = false,
  isPullingFromPdv = false,
  c6Configured = false,
  isSyncingC6 = false,
  showIntegrationButtonsInBar = true,
  onAddFiles,
  onUnlockPasswordFile,
  onOpenPasswordModal,
  onRemoveFile,
  onToggleRoutineBank,
  onToggleRoutineReport,
  onAddRoutineBank,
  onOpenPdvApiModal,
  onPullPdvByCnpj,
  onTriggerC6Rel,
  onOpenC6RelModal,
  posNicknames,
  onOpenPosNicknameModal
}: CashUploadDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [passwordMap, setPasswordMap] = useState<Record<string, string>>({});
  const [isFilesMenuOpen, setIsFilesMenuOpen] = useState<boolean>(false);
  const [inspectedFileId, setInspectedFileId] = useState<string | null>(null);

  const orderedFiles = useMemo(() => sortUploadedCashFilesBankFirst(files), [files]);
  const bankFiles = useMemo(
    () => orderedFiles.filter((it) => resolveUploadedFileInstitutionMeta(it).group === 'bank'),
    [orderedFiles]
  );
  const pdvFiles = useMemo(
    () => orderedFiles.filter((it) => resolveUploadedFileInstitutionMeta(it).group === 'pdv'),
    [orderedFiles]
  );
  const otherFiles = useMemo(
    () => orderedFiles.filter((it) => resolveUploadedFileInstitutionMeta(it).group === 'unknown'),
    [orderedFiles]
  );

  const wrongDayFileReasonMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const qf of quarantinedSystemFiles || []) {
      if (qf?.fileName) {
        map.set(qf.fileName, qf.periodBr ? `Data errada: ${qf.periodBr}` : 'Arquivo de outra data');
      }
    }
    for (const st of sourcePeriodStats || []) {
      if (st?.fileName && (st.totalRows === 0 || (st.totalRows > 0 && st.keptRows === 0))) {
        const range = st.periodStart ? formatDateBr(st.periodStart) : 'outra data';
        map.set(st.fileName, `Sem lançamentos na data (${range})`);
      }
    }
    return map;
  }, [quarantinedSystemFiles, sourcePeriodStats]);

  const duplicateReasonByItemId = useMemo(() => {
    const map = new Map<string, string>();
    if (!duplicateFiles?.length) return map;
    const sameNameDups = new Map<string, CashDuplicateFileInfo[]>();
    const distinctNameDups = new Map<string, CashDuplicateFileInfo>();
    for (const dup of duplicateFiles) {
      const key = `${dup.fileName}::${dup.fileType}`;
      if (dup.fileName === dup.duplicateOfFileName) {
        const list = sameNameDups.get(key) || [];
        list.push(dup);
        sameNameDups.set(key, list);
      } else {
        distinctNameDups.set(key, dup);
      }
    }
    const seenCounts = new Map<string, number>();
    for (const item of files) {
      const fType = item.parsed?.fileType || 'unknown';
      const key = `${item.fileName}::${fType}`;
      const occ = seenCounts.get(key) || 0;
      seenCounts.set(key, occ + 1);
      const distinctMatch = distinctNameDups.get(key);
      if (distinctMatch) {
        map.set(item.id, distinctMatch.reason);
        continue;
      }
      const sameList = sameNameDups.get(key);
      if (occ >= 1 && sameList && sameList.length >= occ) {
        map.set(item.id, sameList[occ - 1].reason);
      }
    }
    return map;
  }, [files, duplicateFiles]);

  const statByFileNameType = useMemo(() => {
    const map = new Map<string, CashSourcePeriodStat>();
    for (const st of sourcePeriodStats || []) {
      map.set(`${st.fileName}::${st.fileType}`, st);
    }
    return map;
  }, [sourcePeriodStats]);

  const wrongDayAlertCount = Math.max(wrongDayFileReasonMap.size, (wrongDayWarnings || []).length);
  const duplicateAlertCount = duplicateFiles.length;

  const pendingActionCount = useMemo(
    () =>
      files.filter(
        (f) => f.parsed?.status === 'password_required' || f.parsed?.status === 'error'
      ).length,
    [files]
  );

  useEffect(() => {
    setIsFilesMenuOpen(false);
  }, [sessionResetSignal]);

  useEffect(() => {
    if (openChecklistNonce > 0) {
      setIsFilesMenuOpen(true);
    }
  }, [openChecklistNonce]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files?.length) {
      onAddFiles(e.dataTransfer.files);
    }
  };

  const handleInspectFileByType = (fileType: string, bankKey?: string) => {
    const okFiles = files.filter((f) => f?.parsed?.status === 'ok');
    if (bankKey) {
      const byBank = okFiles.find(
        (f) => String((f.parsed?.summary as Record<string, unknown> | undefined)?.bankKey || '') === bankKey
      );
      if (byBank) {
        setInspectedFileId(byBank.id);
        return;
      }
    }
    const byExactType = okFiles.find((f) => f.parsed?.fileType === fileType);
    if (byExactType) {
      setInspectedFileId(byExactType.id);
      return;
    }
    if (fileType === 'extrato_ofx') {
      const byGen = okFiles.find((f) => f.parsed?.fileType === 'extrato_generico');
      if (byGen) setInspectedFileId(byGen.id);
    }
  };

  return (
    <div className="space-y-2.5">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        className={`relative group cursor-pointer transition-all duration-200 backdrop-blur-md shadow-sm ${
          files.length > 0
            ? compactSummary
              ? 'rounded-xl border px-3 py-1.5'
              : 'rounded-2xl border border-dashed px-3.5 py-2.5 sm:px-4 sm:py-3'
            : 'rounded-2xl border-2 border-dashed p-5 sm:p-6'
        } ${
          isDragging
            ? 'border-[#00a884] bg-[#00a884]/10 scale-[1.003]'
            : compactSummary && files.length > 0
              ? 'border-slate-200/80 dark:border-[#2a3942] bg-white/75 dark:bg-[#202c33]/75 hover:border-[#00a884]/60'
              : 'border-slate-300/80 dark:border-[#2a3942] bg-white/85 dark:bg-[#202c33]/85 hover:border-[#00a884]/60 hover:bg-white dark:hover:bg-[#202c33]'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".xlsx,.xls,.csv,.ofx,.txt,.edi,.json"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              onAddFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />

        {files.length === 0 ? (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-4 text-center sm:text-left">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#00a884]/20 to-emerald-500/10 border border-[#00a884]/30 flex items-center justify-center text-[#00a884] shrink-0 group-hover:scale-105 transition-transform">
                {isProcessing ? <Loader2 size={22} className="animate-spin" /> : <Upload size={22} />}
              </div>
              <div>
                <p className="text-sm sm:text-base font-bold text-slate-800 dark:text-[#e9edef]">
                  Arraste ou selecione todos os arquivos de conferência do dia
                </p>
                <p className="text-xs text-slate-500 dark:text-[#8696a0] mt-0.5">
                  Aceita <span className="font-semibold text-slate-700 dark:text-[#d1d7db]">.xlsx, .xls, .csv, .ofx e .txt</span> juntos — identificação automática (DataDivas, C6 Bank, Itaú, Rede, C6 Pay e RelConferencia).
                </p>
                {savedPasswordsCount > 0 && (
                  <p className="inline-flex items-center gap-1.5 mt-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    <KeyRound size={11} className="shrink-0" />
                    {savedPasswordsCount} senha(s) fixa(s) memorizada(s) — planilhas protegidas (ex.: C6 Pay) abrem automaticamente
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  inputRef.current?.click();
                }}
                className="flex-1 sm:flex-none px-4 py-2.5 min-h-[44px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] active:scale-95 text-white text-xs font-bold shadow-sm transition-all shrink-0"
              >
                Carregar Arquivos
              </button>
              {onPullPdvByCnpj && (
                <button
                  type="button"
                  disabled={isPullingFromPdv}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPullPdvByCnpj();
                  }}
                  title={companyCnpj ? `Buscar relatórios enviados para CNPJ ${companyCnpj}` : 'Buscar relatórios do PDV pelo CNPJ'}
                  className="flex-1 sm:flex-none px-3.5 py-2.5 min-h-[44px] rounded-xl border border-cyan-500/40 bg-cyan-500/12 hover:bg-cyan-500/20 disabled:opacity-50 text-cyan-700 dark:text-cyan-200 text-xs font-bold inline-flex items-center justify-center gap-1.5 active:scale-95 transition-all shrink-0"
                >
                  {isPullingFromPdv ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                  Buscar PDV (CNPJ)
                </button>
              )}
              {showIntegrationButtonsInBar && onOpenPdvApiModal && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenPdvApiModal();
                  }}
                  title="Configurar integração automática da API PDV por CNPJ e baixar documentação para o desenvolvedor"
                  className="px-3.5 py-2.5 min-h-[44px] rounded-xl border border-slate-300/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#111b21] hover:border-[#00a884] text-slate-700 dark:text-[#e9edef] text-xs font-bold inline-flex items-center justify-center gap-1.5 active:scale-95 transition-all shrink-0"
                >
                  <PlugZap size={14} className={pdvApiEnabled ? 'text-emerald-500' : 'text-slate-400'} />
                  API PDV
                </button>
              )}
              {showIntegrationButtonsInBar && onTriggerC6Rel && (
                <div className="inline-flex items-center shrink-0">
                  <button
                    type="button"
                    disabled={isSyncingC6}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTriggerC6Rel();
                    }}
                    title={
                      c6Configured
                        ? 'Capturar em 1 clique Extrato C6 Bank (OFX), PIX, C6 Pay e Chargebacks (D+0 e D+1 útil)'
                        : 'Configurar e capturar relatórios automáticos do C6 Bank (mTLS) e C6 Pay / PayGo EDI'
                    }
                    className={`px-3.5 py-2.5 min-h-[44px] border border-amber-500/45 bg-amber-500/12 hover:bg-amber-500/22 disabled:opacity-50 text-amber-900 dark:text-amber-200 text-xs font-black inline-flex items-center justify-center gap-1.5 active:scale-95 transition-all ${
                      onOpenC6RelModal ? 'rounded-l-xl border-r-0' : 'rounded-xl'
                    }`}
                  >
                    {isSyncingC6 ? (
                      <Loader2 size={14} className="animate-spin text-amber-500" />
                    ) : (
                      <Landmark size={14} className={c6Configured ? 'text-emerald-500' : 'text-amber-500'} />
                    )}
                    <span>C6-Rel</span>
                    {c6Configured && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />}
                  </button>
                  {onOpenC6RelModal && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenC6RelModal();
                      }}
                      title="Credenciais mTLS, Homologação C6 Bank e Importação EDI PayGo / Chargebacks"
                      aria-label="Configurações C6-Rel"
                      className="px-2.5 py-2.5 min-h-[44px] rounded-r-xl border border-amber-500/45 bg-amber-500/8 hover:bg-amber-500/22 text-amber-800 dark:text-amber-200 inline-flex items-center justify-center active:scale-95 transition-all"
                    >
                      <Settings size={13} />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : compactSummary ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-wrap text-xs">
              {isProcessing ? (
                <Loader2 size={14} className="animate-spin text-[#00a884] shrink-0" />
              ) : (
                <CheckCircle2 size={14} className="text-emerald-500 shrink-0" />
              )}
              <span className="font-bold text-slate-700 dark:text-[#e9edef]">
                {files.length} arquivo(s) carregado(s)
              </span>
              {(bankFiles.length > 0 || pdvFiles.length > 0) && (
                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-[10.5px] font-bold text-slate-600 dark:text-[#aebac1]">
                  🏦 {bankFiles.length} Banco/Maq. • 🖥️ {pdvFiles.length} PDV
                </span>
              )}
              {reportCompleteness && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-500/25 text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300">
                  Checklist {reportCompleteness.totalPresent}/{reportCompleteness.totalExpected} ({reportCompleteness.percent}%)
                </span>
              )}
              {(wrongDayAlertCount > 0 || pendingActionCount > 0) && !isFilesMenuOpen && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsFilesMenuOpen(true);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/12 hover:bg-amber-500/22 border border-amber-500/30 text-[10.5px] font-bold text-amber-800 dark:text-amber-300 active:scale-95 transition-all"
                  title="Clique para abrir os arquivos e conferir detalhes"
                >
                  <AlertTriangle size={11} className="text-amber-500 shrink-0" />
                  <span>
                    {pendingActionCount > 0
                      ? `${pendingActionCount} senha/ação`
                      : `${wrongDayAlertCount} outra data`}
                  </span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  inputRef.current?.click();
                }}
                className="px-2.5 py-1 min-h-[30px] rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white/90 dark:bg-[#111b21] hover:border-[#00a884] text-[11px] font-bold text-slate-700 dark:text-[#e9edef] flex items-center gap-1 active:scale-95 transition-all"
              >
                <Upload size={12} />
                + Adicionar
              </button>
              {onPullPdvByCnpj && (
                <button
                  type="button"
                  disabled={isPullingFromPdv}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPullPdvByCnpj();
                  }}
                  title="Buscar envios recentes do PDV pelo CNPJ da loja"
                  className="px-2.5 py-1 min-h-[30px] rounded-lg border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-50 text-[11px] font-bold text-cyan-700 dark:text-cyan-200 flex items-center gap-1 active:scale-95 transition-all"
                >
                  {isPullingFromPdv ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
                  Buscar PDV
                </button>
              )}
              {showIntegrationButtonsInBar && onOpenPdvApiModal && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenPdvApiModal();
                  }}
                  title="Credenciais e documentação da API PDV"
                  className="px-2.5 py-1 min-h-[30px] rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white/90 dark:bg-[#111b21] hover:border-[#00a884] text-[11px] font-bold text-slate-700 dark:text-[#e9edef] flex items-center gap-1 active:scale-95 transition-all"
                >
                  <PlugZap size={11} className={pdvApiEnabled ? 'text-emerald-500' : 'text-slate-400'} />
                  API PDV
                </button>
              )}
              {showIntegrationButtonsInBar && onTriggerC6Rel && (
                <div className="inline-flex items-center">
                  <button
                    type="button"
                    disabled={isSyncingC6}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTriggerC6Rel();
                    }}
                    title="Capturar relatórios C6 Bank (OFX), PIX e C6 Pay em 1 clique"
                    className={`px-2.5 py-1 min-h-[30px] border border-amber-500/40 bg-amber-500/12 hover:bg-amber-500/22 disabled:opacity-50 text-[11px] font-black text-amber-900 dark:text-amber-200 flex items-center gap-1 active:scale-95 transition-all ${
                      onOpenC6RelModal ? 'rounded-l-lg border-r-0' : 'rounded-lg'
                    }`}
                  >
                    {isSyncingC6 ? (
                      <Loader2 size={11} className="animate-spin text-amber-500" />
                    ) : (
                      <Landmark size={11} className={c6Configured ? 'text-emerald-500' : 'text-amber-500'} />
                    )}
                    <span>C6-Rel</span>
                  </button>
                  {onOpenC6RelModal && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenC6RelModal();
                      }}
                      title="Configurar C6-Rel (mTLS / EDI PayGo)"
                      aria-label="Configurar C6-Rel"
                      className="px-1.5 py-1 min-h-[30px] rounded-r-lg border border-amber-500/40 bg-amber-500/8 hover:bg-amber-500/22 text-amber-800 dark:text-amber-200 flex items-center active:scale-95 transition-all"
                    >
                      <Settings size={11} />
                    </button>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsFilesMenuOpen((v) => !v);
                }}
                aria-expanded={isFilesMenuOpen}
                className="px-2.5 py-1 min-h-[30px] rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white/90 dark:bg-[#111b21] hover:border-[#00a884] text-[11px] font-bold text-slate-600 dark:text-[#aebac1] flex items-center gap-1 active:scale-95 transition-all"
              >
                <span>{isFilesMenuOpen ? 'Ocultar Arquivos' : 'Gerenciar'}</span>
                {isFilesMenuOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
              <div className="w-8 h-8 rounded-xl bg-[#00a884]/15 border border-[#00a884]/30 flex items-center justify-center text-[#00a884] shrink-0">
                {isProcessing ? <Loader2 size={16} className="animate-spin" /> : <FolderOpen size={16} />}
              </div>
              <div className="min-w-0 flex items-center gap-2 flex-wrap">
                <span className="text-xs sm:text-sm font-bold text-slate-800 dark:text-[#e9edef]">
                  {files.length} arquivo(s) no fechamento
                </span>
                {(bankFiles.length > 0 || pdvFiles.length > 0) && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-[10.5px] font-bold text-slate-600 dark:text-[#aebac1]">
                    <Landmark size={11} className="text-cyan-600 dark:text-cyan-400 shrink-0" />
                    <span>{bankFiles.length} Banco/Maq.</span>
                    <span className="opacity-45">•</span>
                    <span>{pdvFiles.length} PDV</span>
                  </span>
                )}
                {reportCompleteness && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                      reportCompleteness.isComplete
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                        : 'bg-amber-500/15 border-amber-500/30 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    Checklist {reportCompleteness.totalPresent}/{reportCompleteness.totalExpected} ({reportCompleteness.percent}%)
                  </span>
                )}
                {pendingActionCount > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const firstPwd = files.find((f) => f.parsed?.status === 'password_required');
                      if (firstPwd && onOpenPasswordModal) {
                        onOpenPasswordModal(firstPwd.id);
                      } else {
                        setIsFilesMenuOpen(true);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/30 text-[10.5px] font-bold text-amber-800 dark:text-amber-200 transition-colors"
                    title="Clique para informar a senha ou gerenciar o arquivo"
                  >
                    <Lock size={11} className="text-amber-500 shrink-0" />
                    <span>{pendingActionCount} requer ação/senha • abrir</span>
                  </button>
                )}
                {wrongDayAlertCount > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsFilesMenuOpen((v) => !v);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100/90 dark:bg-[#111b21] hover:bg-amber-500/12 border border-amber-500/35 text-[10.5px] font-bold text-amber-700 dark:text-amber-300 transition-colors"
                    title="Clique para abrir a lista e visualizar os relatórios de outra data"
                  >
                    <AlertTriangle size={11} className="text-amber-500 shrink-0" />
                    <span>{wrongDayAlertCount} relatório(s) de outra data • ver</span>
                  </button>
                )}
                {duplicateAlertCount > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsFilesMenuOpen((v) => !v);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100/90 dark:bg-[#111b21] hover:bg-amber-500/12 border border-amber-500/35 text-[10.5px] font-bold text-amber-700 dark:text-amber-300 transition-colors"
                    title="Clique para visualizar"
                  >
                    <AlertTriangle size={11} className="text-amber-500 shrink-0" />
                    <span>{duplicateAlertCount} duplicado(s) ignorado(s)</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  inputRef.current?.click();
                }}
                className="px-3 py-2 min-h-[38px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] active:scale-95 text-white text-xs font-bold shadow-sm transition-all flex items-center gap-1.5"
              >
                <Upload size={13} />
                + Adicionar Arquivos
              </button>
              {onPullPdvByCnpj && (
                <button
                  type="button"
                  disabled={isPullingFromPdv}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPullPdvByCnpj();
                  }}
                  title={companyCnpj ? `Consultar envios do PDV para CNPJ ${companyCnpj}` : 'Consultar relatórios enviados pelo PDV por CNPJ'}
                  className="px-3 py-2 min-h-[38px] rounded-xl border border-cyan-500/40 bg-cyan-500/12 hover:bg-cyan-500/22 disabled:opacity-50 text-cyan-700 dark:text-cyan-200 text-xs font-bold active:scale-95 transition-all flex items-center gap-1.5"
                >
                  {isPullingFromPdv ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                  Buscar PDV (CNPJ)
                </button>
              )}
              {showIntegrationButtonsInBar && onOpenPdvApiModal && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenPdvApiModal();
                  }}
                  title="Configurar API PDV por CNPJ e acessar documentação completa do desenvolvedor"
                  className="px-3 py-2 min-h-[38px] rounded-xl border border-slate-300/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#111b21] hover:border-[#00a884] text-slate-700 dark:text-[#e9edef] text-xs font-bold active:scale-95 transition-all flex items-center gap-1.5"
                >
                  <PlugZap size={13} className={pdvApiEnabled ? 'text-emerald-500' : 'text-slate-400'} />
                  API PDV
                  {pdvApiEnabled && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />}
                </button>
              )}
              {showIntegrationButtonsInBar && onTriggerC6Rel && (
                <div className="inline-flex items-center">
                  <button
                    type="button"
                    disabled={isSyncingC6}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTriggerC6Rel();
                    }}
                    title={
                      c6Configured
                        ? 'Capturar Extrato C6 Bank (OFX), PIX, C6 Pay e Chargebacks em 1 clique'
                        : 'Configurar mTLS C6 Bank e capturar relatórios C6-Rel'
                    }
                    className={`px-3 py-2 min-h-[38px] border border-amber-500/45 bg-amber-500/12 hover:bg-amber-500/22 disabled:opacity-50 text-amber-900 dark:text-amber-200 text-xs font-black active:scale-95 transition-all flex items-center gap-1.5 ${
                      onOpenC6RelModal ? 'rounded-l-xl border-r-0' : 'rounded-xl'
                    }`}
                  >
                    {isSyncingC6 ? (
                      <Loader2 size={13} className="animate-spin text-amber-500" />
                    ) : (
                      <Landmark size={13} className={c6Configured ? 'text-emerald-500' : 'text-amber-500'} />
                    )}
                    <span>C6-Rel</span>
                    {c6Configured && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />}
                  </button>
                  {onOpenC6RelModal && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenC6RelModal();
                      }}
                      title="Credenciais mTLS, Homologação C6 Bank e Importação EDI PayGo / Chargebacks"
                      aria-label="Configurações C6-Rel"
                      className="px-2 py-2 min-h-[38px] rounded-r-xl border border-amber-500/45 bg-amber-500/8 hover:bg-amber-500/22 text-amber-800 dark:text-amber-200 active:scale-95 transition-all flex items-center"
                    >
                      <Settings size={13} />
                    </button>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsFilesMenuOpen((v) => !v);
                }}
                aria-expanded={isFilesMenuOpen}
                className="px-3 py-2 min-h-[38px] rounded-xl border border-slate-300/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#111b21] hover:border-[#00a884] text-slate-700 dark:text-[#e9edef] text-xs font-bold active:scale-95 transition-all flex items-center gap-1.5"
              >
                <span>{isFilesMenuOpen ? 'Ocultar Arquivos & Checklist' : 'Gerenciar Arquivos & Checklist'}</span>
                {isFilesMenuOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
            </div>
          </div>
        )}
      </div>

      {files.length > 0 && isFilesMenuOpen && (
        <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/60 dark:bg-[#111b21]/60 backdrop-blur-md p-3 sm:p-4 space-y-3 animate-in fade-in duration-150">
          {reportCompleteness && (
            <CashReportCompletenessBanner
              completeness={reportCompleteness}
              routineProfile={routineProfile}
              sourcePeriodStats={sourcePeriodStats}
              onToggleRoutineBank={onToggleRoutineBank}
              onToggleRoutineReport={onToggleRoutineReport}
              onAddRoutineBank={onAddRoutineBank}
              onInspectFileByType={handleInspectFileByType}
            />
          )}

          {(() => {
            const renderFileCard = (item: UploadedCashFileItem) => {
              const parsed = item.parsed || {};
              const meta = FILE_TYPE_META[parsed.fileType || 'unknown'] || FILE_TYPE_META.unknown;
              const instMeta = resolveUploadedFileInstitutionMeta(item);
              const isPwd = parsed.status === 'password_required';
              const isErr = parsed.status === 'error';
              const duplicateReason = duplicateReasonByItemId.get(item.id);
              const wrongDayReason = duplicateReason ? undefined : wrongDayFileReasonMap.get(item.fileName);
              const fileStat = duplicateReason
                ? undefined
                : statByFileNameType.get(`${item.fileName}::${parsed.fileType || 'unknown'}`);
              const canInspect = parsed.status === 'ok';

              return (
                <div
                  key={item.id}
                  role={canInspect ? 'button' : undefined}
                  tabIndex={canInspect ? 0 : undefined}
                  onClick={canInspect ? () => setInspectedFileId(item.id) : undefined}
                  onKeyDown={
                    canInspect
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setInspectedFileId(item.id);
                          }
                        }
                      : undefined
                  }
                  title={canInspect ? `Clique para abrir o relatório real: ${item.fileName}` : undefined}
                  className={`group/filecard rounded-xl border backdrop-blur-md p-3 shadow-sm flex flex-col gap-2 transition-all ${
                    canInspect ? 'cursor-pointer hover:border-[#00a884] hover:shadow-md' : ''
                  } ${
                    wrongDayReason
                      ? 'border-amber-500/50 bg-amber-500/[0.06] dark:bg-amber-950/20'
                      : duplicateReason
                        ? 'border-amber-500/50 bg-amber-500/10 dark:bg-amber-950/25'
                        : 'border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {instMeta.badgeKind === 'ofx' && (
                          <>
                            <BankOfxLogoBadge bankLabel={instMeta.bankLabel} compact />
                            <span className="px-1.5 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/25 text-[10px] font-bold text-cyan-700 dark:text-cyan-300 tabular-nums">
                              {instMeta.acctLast4 ? `OFX ••••${instMeta.acctLast4}` : instMeta.typeShortLabel}
                            </span>
                          </>
                        )}
                        {instMeta.badgeKind === 'c6pay' && (
                          <>
                            <C6PayLogoBadge compact />
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-purple-500/10 border border-purple-500/25 text-[10px] font-bold text-purple-700 dark:text-purple-300">
                              <Landmark size={10} /> Banco/Maq.
                            </span>
                          </>
                        )}
                        {instMeta.badgeKind === 'rede' && (
                          <>
                            <RedeLogoBadge compact />
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-orange-500/10 border border-orange-500/25 text-[10px] font-bold text-orange-700 dark:text-orange-300">
                              <Landmark size={10} /> Banco/Maq.
                            </span>
                          </>
                        )}
                        {instMeta.badgeKind === 'pdv' && (
                          <>
                            <PdvSourceBadge compact tone="neutral" />
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-bold ${meta.colorClass}`}>
                              {meta.icon}
                              {meta.label}
                            </span>
                          </>
                        )}
                        {instMeta.badgeKind === 'unknown' && (
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-bold ${meta.colorClass}`}>
                            {meta.icon}
                            {meta.label}
                          </span>
                        )}

                        {duplicateReason && (
                          <span className="px-1.5 py-0.5 rounded-md bg-amber-600 text-white text-[9.5px] font-black uppercase">
                            Duplicado (Ignorado)
                          </span>
                        )}
                        {wrongDayReason && (
                          <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-[9.5px] font-black uppercase">
                            Outra Data
                          </span>
                        )}
                        {parsed.status === 'ok' && !wrongDayReason && !duplicateReason && (
                          <CheckCircle2 size={14} className="text-emerald-500 shrink-0" />
                        )}
                        {parsed.status === 'ok' && Boolean(parsed.summary?.autoUnlocked) && (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-[10px] font-bold text-emerald-600 dark:text-emerald-400"
                            title="Planilha desbloqueada automaticamente com a senha fixa salva da empresa"
                          >
                            <KeyRound size={10} />
                            Auto-desbloqueada
                          </span>
                        )}
                        {isPwd && <Lock size={14} className="text-amber-500 shrink-0" />}
                        {isErr && <AlertTriangle size={14} className="text-rose-500 shrink-0" />}
                        {canInspect && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-[#111b21] border border-slate-200/80 dark:border-[#2a3942] group-hover/filecard:border-[#00a884]/50 group-hover/filecard:text-[#00a884] text-[10px] font-bold text-slate-600 dark:text-[#aebac1] transition-colors">
                            <Eye size={10} />
                            Ver Relatório
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-slate-800 dark:text-[#e9edef] truncate mt-1.5" title={item.fileName}>
                        {item.fileName}
                      </p>
                      <p className={`text-[11px] mt-0.5 ${
                        wrongDayReason
                          ? 'font-bold text-amber-700 dark:text-amber-300'
                          : duplicateReason
                            ? 'font-bold text-amber-800 dark:text-amber-300'
                            : 'text-slate-500 dark:text-[#8696a0]'
                      }`}>
                        {duplicateReason || wrongDayReason || formatParsedFileSubtitle(parsed, fileStat)}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveFile(item.id);
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors shrink-0"
                      title="Remover arquivo"
                    >
                      <X size={14} />
                    </button>
                  </div>

                  {parsed.warnings?.length > 0 && (
                    <div className="space-y-1">
                      {parsed.warnings.slice(0, 2).map((w, wIdx) => (
                        <p
                          key={wIdx}
                          className="text-[10.5px] text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2 py-1"
                        >
                          {String(w).replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3/$2/$1')}
                        </p>
                      ))}
                    </div>
                  )}

                  {isPwd && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center gap-1.5">
                        <div className="relative flex-1">
                          <KeyRound size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-amber-500" />
                          <input
                            type="password"
                            value={passwordMap[item.id] || ''}
                            onChange={(e) => setPasswordMap(prev => ({ ...prev, [item.id]: e.target.value }))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                onUnlockPasswordFile(item.id, passwordMap[item.id] || '', true);
                              }
                            }}
                            placeholder="Digite a senha fixa do Excel..."
                            className="w-full pl-7 pr-2 py-1.5 text-xs rounded-lg border border-amber-500/30 bg-amber-500/5 text-slate-800 dark:text-[#e9edef] focus:outline-none focus:ring-2 focus:ring-amber-500/30"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => onUnlockPasswordFile(item.id, passwordMap[item.id] || '', true)}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold active:scale-95 transition-all"
                        >
                          Abrir
                        </button>
                        {onOpenPasswordModal && (
                          <button
                            type="button"
                            onClick={() => onOpenPasswordModal(item.id)}
                            className="px-2 py-1.5 rounded-lg border border-amber-500/30 text-amber-600 dark:text-amber-300 text-[11px] font-bold hover:bg-amber-500/10 transition-colors"
                            title="Abrir tela assistida de senha"
                          >
                            Tela
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            };

            return (
              <div className="space-y-4">
                {bankFiles.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-cyan-700 dark:text-cyan-300">
                        <Landmark size={13} />
                        Relatórios Bancários & Maquininhas ({bankFiles.length})
                      </span>
                      <span className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                        Extratos OFX, C6 Pay e Rede
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {bankFiles.map(renderFileCard)}
                    </div>
                  </div>
                )}

                {pdvFiles.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                        <FileSpreadsheet size={13} />
                        Relatórios do Sistema PDV ({pdvFiles.length})
                      </span>
                      <span className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                        DataDivas • Conferência & Fitas TXT
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {pdvFiles.map(renderFileCard)}
                    </div>
                  </div>
                )}

                {otherFiles.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 px-0.5 text-[11px] font-black uppercase tracking-wider text-amber-600 dark:text-amber-300">
                      <AlertTriangle size={13} />
                      Outros / Não Reconhecidos ({otherFiles.length})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {otherFiles.map(renderFileCard)}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      <CashRawReportViewerModal
        files={files}
        selectedFileId={inspectedFileId}
        onSelectFileId={setInspectedFileId}
        posNicknames={posNicknames}
        onOpenPosNicknameModal={onOpenPosNicknameModal}
        onClose={() => setInspectedFileId(null)}
      />
    </div>
  );
}
