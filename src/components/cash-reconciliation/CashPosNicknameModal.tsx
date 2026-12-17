import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  CreditCard,
  Loader2,
  Save,
  Sparkles,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import { formatCents } from '../../types/cashReconciliation';
import type {
  DetectedPosTerminalSummary,
  PosTerminalNicknameEntry
} from '../../utils/cashPosTerminalHelper.mjs';
import { formatPosTerminalDisplay, normalizePosTerminalCode } from '../../utils/cashPosTerminalHelper.mjs';

const QUICK_POS_CHIPS = [
  'POS 01',
  'POS 02',
  'POS 03',
  'POS 04',
  'POS Balcão',
  'POS Salão',
  'POS Delivery',
  'POS Totem'
];

export interface CashPosNicknameModalProps {
  isOpen: boolean;
  initialCode?: string;
  initialAcquirer?: 'c6pay' | 'rede';
  detectedTerminals: DetectedPosTerminalSummary[];
  posNicknames: Record<string, PosTerminalNicknameEntry>;
  onSaveNickname: (params: {
    code: string;
    nickname: string;
    acquirer: 'c6pay' | 'rede';
  }) => Promise<void> | void;
  onDeleteNickname: (code: string, ruleId?: string) => Promise<void> | void;
  onClose: () => void;
}

export function CashPosNicknameModal({
  isOpen,
  initialCode = '',
  initialAcquirer = 'c6pay',
  detectedTerminals,
  posNicknames,
  onSaveNickname,
  onDeleteNickname,
  onClose
}: CashPosNicknameModalProps) {
  const [activeCode, setActiveCode] = useState<string>(() => normalizePosTerminalCode(initialCode));
  const [activeAcquirer, setActiveAcquirer] = useState<'c6pay' | 'rede'>(initialAcquirer);
  const [nicknameInput, setNicknameInput] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const clean = normalizePosTerminalCode(initialCode) || detectedTerminals[0]?.code || '';
    const inferredAcq =
      detectedTerminals.find((t) => t.code === clean)?.acquirer ||
      posNicknames[clean]?.acquirer ||
      initialAcquirer;
    setActiveCode(clean);
    setActiveAcquirer(inferredAcq);
    setNicknameInput(posNicknames[clean]?.nickname || '');
    setFeedback(null);
  }, [isOpen, initialCode, initialAcquirer, detectedTerminals, posNicknames]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  const activeSummary = detectedTerminals.find((t) => t.code === activeCode) || null;
  const existingEntry = activeCode ? posNicknames[activeCode] : undefined;

  const handleSelectTerminal = (code: string, acquirer: 'c6pay' | 'rede') => {
    const clean = normalizePosTerminalCode(code);
    setActiveCode(clean);
    setActiveAcquirer(acquirer);
    setNicknameInput(posNicknames[clean]?.nickname || '');
    setFeedback(null);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanCode = normalizePosTerminalCode(activeCode);
    const cleanNick = nicknameInput.replace(/\s+/g, ' ').trim();
    if (!cleanCode) {
      setFeedback({ type: 'error', text: 'Informe um código PDC ou POS válido.' });
      return;
    }
    if (!cleanNick) {
      setFeedback({ type: 'error', text: 'Digite ou escolha um nome (ex.: POS 01).' });
      return;
    }
    setIsSaving(true);
    setFeedback(null);
    try {
      await onSaveNickname({
        code: cleanCode,
        nickname: cleanNick,
        acquirer: activeAcquirer
      });
      setFeedback({
        type: 'success',
        text: `Salvo: ${formatPosTerminalDisplay({
          code: cleanCode,
          nickname: cleanNick,
          acquirer: activeAcquirer
        })}`
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Não foi possível salvar o apelido da maquininha.'
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!activeCode || !existingEntry) return;
    setIsDeleting(true);
    setFeedback(null);
    try {
      await onDeleteNickname(activeCode, existingEntry.ruleId);
      setNicknameInput('');
      setFeedback({ type: 'success', text: `Apelido removido do terminal ${activeCode}.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao remover apelido.'
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const savedEntriesList = Object.values(posNicknames).filter(
    (entry) => !detectedTerminals.some((t) => t.code === entry.code)
  );

  return createPortal(
    <div
      className="fixed inset-0 z-[10030] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[92vh] rounded-2xl sm:rounded-3xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#2a3942] bg-slate-50/90 dark:bg-[#202c33] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-300 shrink-0">
              <CreditCard size={18} />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-slate-900 dark:text-white truncate">
                Identificar Maquininhas (PDC ➔ POS)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                Nomeie códigos PDC da C6 Pay / terminais Rede (ex.: POS 01, POS 02) para rastrear sempre qual máquina passou cada venda.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:text-rose-500"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto">
          <form onSubmit={handleSubmit} className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.04] p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2.5 py-1 rounded-lg bg-slate-900/10 dark:bg-white/10 text-xs font-mono font-black text-slate-900 dark:text-white">
                  {activeCode
                    ? `${activeAcquirer === 'c6pay' ? 'PDC' : 'Terminal'} ${activeCode}`
                    : 'Digite ou selecione um código'}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[10px] font-black uppercase">
                  {activeAcquirer === 'rede' ? 'Rede' : 'C6 Pay'}
                </span>
              </div>

              {activeSummary && (
                <div className="text-[11px] text-slate-600 dark:text-[#aebac1] tabular-nums">
                  Neste caixa: <strong>{activeSummary.txCount} venda(s)</strong> •{' '}
                  <strong>{formatCents(activeSummary.totalAmountCents)}</strong>
                  {activeSummary.firstTimeStr && activeSummary.lastTimeStr && (
                    <span> • {activeSummary.firstTimeStr}–{activeSummary.lastTimeStr}</span>
                  )}
                </div>
              )}
            </div>

            {!initialCode && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0] mb-1">
                    Código PDC / Número Terminal
                  </label>
                  <input
                    type="text"
                    value={activeCode}
                    onChange={(e) => setActiveCode(e.target.value)}
                    placeholder="Ex.: 6553598"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0] mb-1">
                    Adquirente
                  </label>
                  <select
                    value={activeAcquirer}
                    onChange={(e) => setActiveAcquirer(e.target.value === 'rede' ? 'rede' : 'c6pay')}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
                  >
                    <option value="c6pay">C6 Pay (PDC)</option>
                    <option value="rede">Rede (POS)</option>
                  </select>
                </div>
              </div>
            )}

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0] mb-1.5">
                Sugestões Rápidas em 1 Clique
              </label>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_POS_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => setNicknameInput(chip)}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-all active:scale-95 ${
                      nicknameInput.trim() === chip
                        ? 'border-emerald-500 bg-emerald-500 text-white shadow-sm'
                        : 'border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-slate-700 dark:text-[#d1d7db] hover:border-emerald-500/60'
                    }`}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
              <div className="flex-1">
                <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0] mb-1">
                  Nome / Apelido da Maquininha nesta Loja
                </label>
                <input
                  type="text"
                  value={nicknameInput}
                  onChange={(e) => setNicknameInput(e.target.value)}
                  placeholder="Ex.: POS 01 - Totem"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <button
                type="submit"
                disabled={isSaving || !activeCode.trim() || !nicknameInput.trim()}
                className="px-4 py-2 min-h-[38px] rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white text-xs font-black inline-flex items-center justify-center gap-1.5 shadow-sm active:scale-95 transition-all"
              >
                {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Salvar Maquininha
              </button>

              {existingEntry && (
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => void handleRemove()}
                  className="px-3 py-2 min-h-[38px] rounded-xl border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-bold inline-flex items-center justify-center gap-1"
                  title="Remover apelido salvo deste código"
                >
                  {isDeleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                  Remover
                </button>
              )}
            </div>

            {feedback && (
              <div
                className={`rounded-xl px-3 py-2 text-xs font-bold flex items-center gap-1.5 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                    : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30'
                }`}
              >
                {feedback.type === 'success' ? <CheckCircle2 size={14} /> : <Sparkles size={14} />}
                {feedback.text}
              </div>
            )}
          </form>

          {detectedTerminals.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-[11px] font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1] flex items-center gap-1.5">
                <Tag size={13} /> Maquininhas Detectadas neste Caixa ({detectedTerminals.length})
              </h4>
              <div className="divide-y divide-slate-100 dark:divide-[#2a3942] rounded-2xl border border-slate-200 dark:border-[#2a3942] overflow-hidden">
                {detectedTerminals.map((term) => {
                  const isCurrent = term.code === activeCode;
                  const saved = posNicknames[term.code];
                  return (
                    <button
                      key={`${term.acquirer}:${term.code}`}
                      type="button"
                      onClick={() => handleSelectTerminal(term.code, term.acquirer)}
                      className={`w-full px-3.5 py-2.5 text-left flex flex-wrap items-center justify-between gap-2 transition-colors ${
                        isCurrent
                          ? 'bg-emerald-500/10 dark:bg-emerald-500/15'
                          : 'bg-white dark:bg-[#111b21] hover:bg-slate-50 dark:hover:bg-[#202c33]/70'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-black text-slate-900 dark:text-white">
                            {saved?.nickname ? `${saved.nickname} (PDC ${term.code})` : `PDC ${term.code}`}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#202c33] text-[10px] font-bold text-slate-600 dark:text-[#aebac1]">
                            {term.acquirerLabel}
                          </span>
                          {!saved?.nickname && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                              Sem apelido
                            </span>
                          )}
                        </div>
                        <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] tabular-nums">
                          {term.txCount} lançamento(s) ({term.approvedCount} aprov.) • Total{' '}
                          {formatCents(term.totalAmountCents)}
                          {term.firstTimeStr ? ` • ${term.firstTimeStr}–${term.lastTimeStr}` : ''}
                        </p>
                      </div>
                      <span className="text-[11px] font-bold text-[#00a884] shrink-0">
                        {isCurrent ? 'Selecionada' : 'Editar nome ➔'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {savedEntriesList.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-[11px] font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                Outras Maquininhas Salvas na Empresa ({savedEntriesList.length})
              </h4>
              <div className="flex flex-wrap gap-1.5">
                {savedEntriesList.map((entry) => (
                  <button
                    key={entry.code}
                    type="button"
                    onClick={() => handleSelectTerminal(entry.code, entry.acquirer)}
                    className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-xs font-bold text-slate-700 dark:text-[#e9edef] hover:border-emerald-500/50"
                  >
                    {entry.nickname} <span className="text-[10px] font-mono text-slate-500">({entry.code})</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
