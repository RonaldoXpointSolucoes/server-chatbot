import React from 'react';
import { Banknote, Clock, CreditCard, MonitorSmartphone, Store, Truck, UtensilsCrossed } from 'lucide-react';
import { CashReconciliationItem } from '../../types/cashReconciliation';
import { resolvePdvOrderModuleMeta } from '../../utils/cashOperationItemsHelper.mjs';

export type CashBadgeOriginType = 'pdv_unmatched' | 'bank_unmatched' | 'non_pdv' | 'matched';

/** Ícone vetorial nítido de Terminal PDV (Caixa Registradora / Sistema). */
export function PdvSourceBadge({
  compact = false,
  tone = 'emerald'
}: {
  compact?: boolean;
  tone?: 'emerald' | 'rose' | 'neutral';
}) {
  const palette =
    tone === 'rose'
      ? 'border-rose-500/40 bg-rose-500/12 text-rose-700 dark:text-rose-200'
      : tone === 'neutral'
        ? 'border-slate-300 dark:border-[#3b4a54] bg-slate-100 dark:bg-[#202c33] text-slate-700 dark:text-[#e9edef]'
        : 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-200';

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border font-black uppercase tracking-tight whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
      } ${palette}`}
      title="Valor registrado no sistema PDV (Caixa)"
    >
      <svg
        width={compact ? 11 : 13}
        height={compact ? 11 : 13}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect x="1.5" y="2" width="13" height="8.5" rx="1.7" stroke="currentColor" strokeWidth="1.5" />
        <path d="M4.5 5.2h7M4.5 7.4h4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        <path d="M5 13.5h6M8 10.5v3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <span>PDV</span>
    </span>
  );
}

/** Selo visual do módulo de venda do PDV (`Delivery`, `Mesa`, `Balcão` ou `Totem`). */
export function PdvModuleBadge({
  item,
  compact = false
}: {
  item: Partial<CashReconciliationItem>;
  compact?: boolean;
}) {
  const mod = resolvePdvOrderModuleMeta(item);
  if (mod.key === 'OUTROS') return null;

  const spec =
    mod.key === 'DELIVERY'
      ? {
          icon: <Truck size={compact ? 10 : 11} className="shrink-0" />,
          cls: 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-200',
          title: 'Módulo de venda: Delivery'
        }
      : mod.key === 'MESA'
        ? {
            icon: <UtensilsCrossed size={compact ? 10 : 11} className="shrink-0" />,
            cls: 'border-teal-500/35 bg-teal-500/12 text-teal-700 dark:text-teal-200',
            title: 'Módulo de venda: Mesa / Comanda'
          }
        : mod.key === 'BALCAO'
          ? {
              icon: <Store size={compact ? 10 : 11} className="shrink-0" />,
              cls: 'border-orange-500/35 bg-orange-500/12 text-orange-700 dark:text-orange-200',
              title: 'Módulo de venda: Pedido Balcão'
            }
          : {
              icon: <MonitorSmartphone size={compact ? 10 : 11} className="shrink-0" />,
              cls: 'border-fuchsia-500/35 bg-fuchsia-500/12 text-fuchsia-700 dark:text-fuchsia-200',
              title: 'Módulo de venda: Totem Autoatendimento'
            };

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border font-black uppercase tracking-tight whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
      } ${spec.cls}`}
      title={spec.title}
    >
      {spec.icon}
      <span>{mod.label}</span>
    </span>
  );
}

/** Selo vetorial oficial da adquirente Rede (laranja/magenta). */
export function RedeLogoBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border border-[#ff6b00]/45 bg-[#ff6b00]/12 text-[#c2410c] dark:text-[#fb923c] font-black tracking-tight whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
      }`}
      title="Maquininha Rede"
    >
      <svg
        width={compact ? 11 : 13}
        height={compact ? 11 : 13}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <circle cx="6.2" cy="8" r="4.5" fill="#FF6B00" fillOpacity="0.85" />
        <circle cx="10.2" cy="8" r="4.2" stroke="#E11D48" strokeWidth="1.6" fill="none" />
      </svg>
      <span className="lowercase">rede</span>
    </span>
  );
}

/** Selo vetorial da maquininha C6 Pay (carbono + lima). */
export function C6PayLogoBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border border-slate-700/45 dark:border-lime-400/35 bg-slate-900 dark:bg-[#090d11] text-white font-black tracking-tight whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
      }`}
      title="Maquininha C6 Pay"
    >
      <svg
        width={compact ? 11 : 13}
        height={compact ? 11 : 13}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <polygon points="8,1.5 14,4.8 14,11.2 8,14.5 2,11.2 2,4.8" fill="#1E293B" stroke="#A3E635" strokeWidth="1.5" />
        <path d="M9.6 5.7A2.6 2.6 0 1 0 9.6 10.3" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      <span>C6 Pay</span>
    </span>
  );
}

/** Selo vetorial do Banco em Extrato OFX (C6 Bank / Itaú / Geral). */
export function BankOfxLogoBadge({
  bankLabel = 'Banco C6',
  compact = false
}: {
  bankLabel?: string;
  compact?: boolean;
}) {
  const cleanLabel = String(bankLabel || 'Banco OFX').replace(/\s*[•·]+.*$/, '').trim() || 'Banco OFX';
  const isItau = /itau|ita[uú]/i.test(cleanLabel);
  const isC6 = /\bc6\b/i.test(cleanLabel);

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border font-black tracking-tight whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
      } ${
        isItau
          ? 'border-[#ec7000]/45 bg-[#ec7000]/12 text-[#c2410c] dark:text-[#fdba74]'
          : isC6
            ? 'border-slate-700/45 dark:border-cyan-400/35 bg-slate-900 dark:bg-[#090d11] text-white'
            : 'border-cyan-500/40 bg-cyan-500/12 text-cyan-800 dark:text-cyan-200'
      }`}
      title={`Extrato bancário oficial (${cleanLabel})`}
    >
      <svg
        width={compact ? 11 : 13}
        height={compact ? 11 : 13}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <path d="M2 6L8 2.2L14 6H2Z" fill={isItau ? '#EC7000' : isC6 ? '#38BDF8' : 'currentColor'} />
        <path d="M4 7.5V11.5M8 7.5V11.5M12 7.5V11.5M2.2 13.3H13.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
      <span>{isC6 ? 'C6 Bank' : cleanLabel}</span>
    </span>
  );
}

/** Selo vetorial oficial de PIX (4 losangos em trevo #32BCAD). */
export function PixLogoBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border border-[#32BCAD]/45 bg-[#32BCAD]/14 text-[#0f766e] dark:text-[#5eead4] font-black uppercase tracking-tight whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
      }`}
      title="Pagamento via PIX"
    >
      <svg
        width={compact ? 11 : 12}
        height={compact ? 11 : 12}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <path
          d="M8 1.5L10.3 3.8L8 6.1L5.7 3.8L8 1.5ZM8 9.9L10.3 12.2L8 14.5L5.7 12.2L8 9.9ZM1.5 8L3.8 5.7L6.1 8L3.8 10.3L1.5 8ZM9.9 8L12.2 5.7L14.5 8L12.2 10.3L9.9 8Z"
          fill="#32BCAD"
        />
      </svg>
      <span>PIX</span>
    </span>
  );
}

export function CardMethodBadge({
  subLabel,
  compact = false
}: {
  subLabel?: string;
  compact?: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-200 font-black uppercase tracking-tight whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
      }`}
    >
      <CreditCard size={compact ? 10 : 11} className="shrink-0" />
      <span>{subLabel || 'Cartão'}</span>
    </span>
  );
}

function resolveCardSubLabel(item?: Partial<CashReconciliationItem>): string {
  const txt = `${item?.subCategory || ''} ${item?.description || ''}`.toUpperCase();
  if (txt.includes('DEBIT')) return 'Débito';
  if (txt.includes('CREDIT')) return 'Crédito';
  if (txt.includes('VOUCHER')) return 'Voucher';
  return 'Cartão';
}

export function CashOriginStatusPill({
  origin,
  compact = false
}: {
  origin: CashBadgeOriginType;
  compact?: boolean;
}) {
  const spec =
    origin === 'pdv_unmatched'
      ? {
          text: 'Só no PDV (sem par no Banco)',
          cls: 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-200'
        }
      : origin === 'bank_unmatched'
        ? {
            text: 'Entrou no Banco/Maq. (fora do PDV)',
            cls: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-200'
          }
        : origin === 'non_pdv'
          ? {
              text: 'Transferência / Não-PDV',
              cls: 'border-amber-500/40 bg-amber-500/12 text-amber-800 dark:text-amber-200'
            }
          : {
              text: 'Conciliado PDV ↔ Banco',
              cls: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-200'
            };

  return (
    <span
      className={`inline-flex items-center rounded-full border font-bold whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10px]'
      } ${spec.cls}`}
    >
      {spec.text}
    </span>
  );
}

/**
 * Renderiza automaticamente a combinação exata de selos visuais de origem
 * (`PDV`, `Rede`, `C6 Pay`, `C6 Bank OFX`) + forma de pagamento (`PIX`, `Cartão`, `Dinheiro`).
 */
export function CashItemSourceBadges({
  item,
  sideOverride,
  pdvTone = 'emerald',
  compact = false,
  showMethod = true,
  showModule = true
}: {
  item: Partial<CashReconciliationItem>;
  sideOverride?: 'system' | 'real';
  pdvTone?: 'emerald' | 'rose' | 'neutral';
  compact?: boolean;
  showMethod?: boolean;
  showModule?: boolean;
}) {
  const side = sideOverride || item.side || 'real';
  const src = String(item.source || '').toLowerCase();
  const cat = String(item.category || '').toLowerCase();
  const bankLabel = String(item.metadata?.bankLabel || item.terminalName || 'Banco C6');
  const isSystemSource = side === 'system' || src === 'pdv';

  return (
    <span className="inline-flex items-center gap-1 flex-wrap align-middle">
      {isSystemSource ? (
        <PdvSourceBadge compact={compact} tone={pdvTone} />
      ) : src === 'rede' ? (
        <RedeLogoBadge compact={compact} />
      ) : src === 'c6pay' ? (
        <C6PayLogoBadge compact={compact} />
      ) : src === 'ofx' ? (
        <BankOfxLogoBadge bankLabel={bankLabel} compact={compact} />
      ) : (
        <span
          className={`inline-flex items-center rounded-md border border-slate-300 dark:border-[#3b4a54] bg-slate-100 dark:bg-[#202c33] font-black uppercase text-slate-600 dark:text-[#aebac1] ${
            compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
          }`}
        >
          {src ? src.toUpperCase() : 'REAL'}
        </span>
      )}

      {isSystemSource && showModule && <PdvModuleBadge item={item} compact={compact} />}

      {showMethod && (
        <>
          {cat === 'pix' ? (
            <PixLogoBadge compact={compact} />
          ) : cat === 'cartao' ? (
            <CardMethodBadge subLabel={resolveCardSubLabel(item)} compact={compact} />
          ) : cat === 'dinheiro' ? (
            <span
              className={`inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-200 font-black uppercase ${
                compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
              }`}
            >
              <Banknote size={compact ? 10 : 11} /> Dinheiro
            </span>
          ) : cat === 'pendente' ? (
            <span
              className={`inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/12 text-amber-800 dark:text-amber-200 font-black uppercase ${
                compact ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[10.5px]'
              }`}
            >
              <Clock size={compact ? 10 : 11} /> Pendente
            </span>
          ) : null}
        </>
      )}
    </span>
  );
}
