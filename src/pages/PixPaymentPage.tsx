import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams } from 'react-router-dom';
import QRCode from 'react-qr-code';
import {
  Copy,
  Check,
  CheckCircle2,
  Clock,
  ShieldCheck,
  Smartphone,
  QrCode as QrCodeIcon,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  RefreshCw,
  ExternalLink,
  Building2,
  KeyRound,
  FileText,
  Sparkles,
  Loader2,
  MessageCircle
} from 'lucide-react';
import { sanitizePixEmvPayload } from '../utils/urlHelper';

export interface PublicPixCharge {
  shortCode: string;
  status: 'PENDING' | 'PAID' | 'EXPIRED';
  amount: number;
  amountFormatted: string; // e.g. "R$ 136,00"
  orderNumber: string | null; // e.g. "14453"
  storeName: string;
  storeLogoUrl: string | null;
  storeWhatsapp: string | null;
  beneficiaryName: string | null;
  pixMode: 'dynamic' | 'static';
  emvPayload: string | null;
  emvCrcValid: boolean;
  qrDataUrl: string | null;
  staticPixKey: string | null;     // formatted, e.g. "59.075.836/0001-06"
  staticPixKeyRaw: string | null;  // raw for clipboard, e.g. "59075836000106"
  staticPixKeyType: string | null; // "CNPJ" | "CPF" | "TELEFONE" | "EMAIL" | "ALEATORIA"
  staticEmvPayload: string | null;
  expiresAt: string | null;
  createdAt: string | null;
}

interface BankLauncherOption {
  id: string;
  name: string;
  shortTag: string;
  pkg: string;
  accentClass: string;
}

const BRAZILIAN_BANK_APPS: BankLauncherOption[] = [
  {
    id: 'nubank',
    name: 'Nubank',
    shortTag: 'NU',
    pkg: 'com.nu.production',
    accentClass: 'bg-[#820AD1] text-white'
  },
  {
    id: 'itau',
    name: 'Itaú',
    shortTag: 'IT',
    pkg: 'com.itau',
    accentClass: 'bg-[#EC7000] text-white'
  },
  {
    id: 'santander',
    name: 'Santander',
    shortTag: 'SA',
    pkg: 'com.santander.app',
    accentClass: 'bg-[#EC0000] text-white'
  },
  {
    id: 'bradesco',
    name: 'Bradesco',
    shortTag: 'BR',
    pkg: 'com.bradesco',
    accentClass: 'bg-[#CC092F] text-white'
  },
  {
    id: 'inter',
    name: 'Inter',
    shortTag: 'IN',
    pkg: 'br.com.intermedium',
    accentClass: 'bg-[#FF7A00] text-white'
  },
  {
    id: 'bb',
    name: 'Banco do Brasil',
    shortTag: 'BB',
    pkg: 'br.com.bb.android',
    accentClass: 'bg-[#F8D117] text-[#0038A8]'
  },
  {
    id: 'caixa',
    name: 'Caixa',
    shortTag: 'CX',
    pkg: 'br.com.gabba.Caixa',
    accentClass: 'bg-[#005CA9] text-white'
  },
  {
    id: 'c6',
    name: 'C6 Bank',
    shortTag: 'C6',
    pkg: 'com.c6bank.app',
    accentClass: 'bg-[#242424] text-white border border-white/15'
  },
  {
    id: 'mercadopago',
    name: 'Mercado Pago',
    shortTag: 'MP',
    pkg: 'com.mercadopago.wallet',
    accentClass: 'bg-[#009EE3] text-white'
  },
  {
    id: 'picpay',
    name: 'PicPay',
    shortTag: 'PP',
    pkg: 'com.picpay',
    accentClass: 'bg-[#11C76F] text-slate-950'
  }
];

const PROD_ENGINE_FALLBACK = 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';
const ALPHA_ENGINE_FALLBACK = 'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io';

function resolveEngineBaseCandidates(): string[] {
  const envUrl = import.meta.env.VITE_WHATSAPP_ENGINE_URL;
  const primaryConfigured = ((envUrl && String(envUrl).trim()) || PROD_ENGINE_FALLBACK).replace(/\/+$/, '');
  const isStagingContext =
    typeof window !== 'undefined' &&
    (window.location.hostname.toLowerCase().includes('staging') ||
      new URLSearchParams(window.location.search).get('env') === 'alpha');

  const ordered = isStagingContext
    ? [ALPHA_ENGINE_FALLBACK, primaryConfigured, PROD_ENGINE_FALLBACK]
    : [primaryConfigured, ALPHA_ENGINE_FALLBACK];

  return Array.from(new Set(ordered.map((u) => u.replace(/\/+$/, '')).filter(Boolean)));
}

async function copyTextResilient(value: string): Promise<boolean> {
  if (!value) return false;
  let copied = false;

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (!copied && typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.setAttribute('readonly', 'true');
      textarea.style.position = 'fixed';
      textarea.style.top = '0';
      textarea.style.left = '-9999px';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, value.length);
      copied = document.execCommand('copy');
      document.body.removeChild(textarea);
    } catch {
      copied = false;
    }
  }

  if (copied) {
    try {
      navigator.vibrate?.(40);
    } catch {
      // ignore devices without vibration support
    }
  }

  return copied;
}

function formatKeyTypeLabel(rawType: string | null): string {
  const upper = String(rawType || '').trim().toUpperCase();
  switch (upper) {
    case 'CNPJ':
      return 'CNPJ';
    case 'CPF':
      return 'CPF';
    case 'TELEFONE':
    case 'PHONE':
    case 'CELULAR':
      return 'Telefone';
    case 'EMAIL':
    case 'E-MAIL':
      return 'E-mail';
    case 'ALEATORIA':
    case 'EVP':
    case 'RANDOM':
      return 'Chave Aleatória';
    default:
      return rawType || 'Chave Pix';
  }
}

function formatCountdownRemaining(msRemaining: number): string {
  const totalSeconds = Math.max(0, Math.floor(msRemaining / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

function normalizeWhatsAppDigits(rawPhone: string | null): string {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if ((digits.length === 10 || digits.length === 11) && !digits.startsWith('55')) {
    return `55${digits}`;
  }
  return digits;
}

function buildStoreInitials(name: string): string {
  const words = String(name || 'Loja')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'PX';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export default function PixPaymentPage() {
  const { code } = useParams<{ code: string }>();

  const [charge, setCharge] = useState<PublicPixCharge | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [logoFailed, setLogoFailed] = useState<boolean>(false);
  const [qrImgFailed, setQrImgFailed] = useState<boolean>(false);

  const [copiedMainEmv, setCopiedMainEmv] = useState<boolean>(false);
  const [copiedStaticKey, setCopiedStaticKey] = useState<boolean>(false);
  const [copiedAltEmv, setCopiedAltEmv] = useState<boolean>(false);
  const [toastBanner, setToastBanner] = useState<string | null>(null);

  const [showKeyFallbackOpen, setShowKeyFallbackOpen] = useState<boolean>(false);
  const [showRawEmvTextOpen, setShowRawEmvTextOpen] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const toastTimerRef = useRef<number | null>(null);
  const activeEngineRef = useRef<string | null>(null);

  const isAndroidDevice = useMemo(() => {
    if (typeof navigator === 'undefined') return false;
    return /\bAndroid\b/i.test(navigator.userAgent);
  }, []);

  const triggerToastBanner = useCallback((message: string, durationMs = 4200) => {
    setToastBanner(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastBanner(null);
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const fetchCharge = useCallback(async (silent = false) => {
    const cleanCode = String(code || '').trim();
    if (!cleanCode) {
      setError('Código de pagamento Pix inválido.');
      setLoading(false);
      return;
    }

    if (!silent) {
      setLoading(true);
      setError(null);
    } else {
      setRefreshing(true);
    }

    const candidates = activeEngineRef.current
      ? [activeEngineRef.current, ...resolveEngineBaseCandidates().filter((c) => c !== activeEngineRef.current)]
      : resolveEngineBaseCandidates();

    let lastErrorMessage = 'Não foi possível localizar esta cobrança Pix.';
    let loadedCharge: PublicPixCharge | null = null;

    for (const baseUrl of candidates) {
      try {
        const res = await fetch(`${baseUrl}/api/v1/pix/public/${encodeURIComponent(cleanCode)}`, {
          method: 'GET',
          headers: { Accept: 'application/json' }
        });

        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          lastErrorMessage =
            body?.error ||
            body?.message ||
            (res.status === 404
              ? 'Cobrança Pix não encontrada ou link expirado.'
              : `Falha ao consultar cobrança Pix (HTTP ${res.status}).`);
          if (res.status === 404) {
            continue;
          }
          break;
        }

        const raw: any =
          body?.shortCode
            ? body
            : body?.charge?.shortCode
              ? body.charge
              : body?.data?.shortCode
                ? body.data
                : body;

        if (!raw || typeof raw !== 'object' || (!raw.shortCode && !raw.storeName && raw.amount === undefined)) {
          lastErrorMessage = 'Dados da cobrança Pix retornados em formato inválido.';
          continue;
        }

        const numericAmount = Number(raw.amount ?? 0);
        const formattedAmount =
          (typeof raw.amountFormatted === 'string' && raw.amountFormatted.trim()) ||
          numericAmount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

        loadedCharge = {
          shortCode: String(raw.shortCode || cleanCode),
          status:
            raw.status === 'PAID' || raw.status === 'EXPIRED' || raw.status === 'PENDING'
              ? raw.status
              : 'PENDING',
          amount: numericAmount,
          amountFormatted: formattedAmount,
          orderNumber: raw.orderNumber != null && String(raw.orderNumber).trim() !== '' ? String(raw.orderNumber).trim().replace(/^#/, '') : null,
          storeName: String(raw.storeName || 'Pagamento via Pix').trim(),
          storeLogoUrl: raw.storeLogoUrl ? String(raw.storeLogoUrl).trim() : null,
          storeWhatsapp: raw.storeWhatsapp ? String(raw.storeWhatsapp).trim() : null,
          beneficiaryName: raw.beneficiaryName ? String(raw.beneficiaryName).trim() : null,
          pixMode: raw.pixMode === 'static' ? 'static' : 'dynamic',
          emvPayload: raw.emvPayload ? sanitizePixEmvPayload(String(raw.emvPayload)) : null,
          emvCrcValid: Boolean(raw.emvCrcValid ?? true),
          qrDataUrl: raw.qrDataUrl ? String(raw.qrDataUrl) : null,
          staticPixKey: raw.staticPixKey ? String(raw.staticPixKey).trim() : null,
          staticPixKeyRaw: raw.staticPixKeyRaw ? String(raw.staticPixKeyRaw).trim() : null,
          staticPixKeyType: raw.staticPixKeyType ? String(raw.staticPixKeyType).trim() : null,
          staticEmvPayload: raw.staticEmvPayload ? sanitizePixEmvPayload(String(raw.staticEmvPayload)) : null,
          expiresAt: raw.expiresAt ? String(raw.expiresAt) : null,
          createdAt: raw.createdAt ? String(raw.createdAt) : null
        };

        activeEngineRef.current = baseUrl;
        break;
      } catch {
        lastErrorMessage = 'Sem conexão com o servidor de pagamentos no momento. Verifique sua internet e tente novamente.';
      }
    }

    if (loadedCharge) {
      setCharge(loadedCharge);
      setError(null);
      if (loadedCharge.pixMode === 'static' || !loadedCharge.emvPayload || loadedCharge.status === 'EXPIRED') {
        setShowKeyFallbackOpen(true);
      }
    } else if (!silent) {
      setError(lastErrorMessage);
    }

    setLoading(false);
    setRefreshing(false);
  }, [code]);

  useEffect(() => {
    setLogoFailed(false);
    setQrImgFailed(false);
    fetchCharge(false);
  }, [fetchCharge]);

  // Atualiza título da aba do navegador com o valor e nome da loja
  useEffect(() => {
    if (!charge) return;
    const prevTitle = document.title;
    document.title = `Pix ${charge.amountFormatted} • ${charge.storeName}`;
    return () => {
      document.title = prevTitle;
    };
  }, [charge]);

  // Relógio de 1s para contagem regressiva ao vivo quando expiresAt está presente
  useEffect(() => {
    if (!charge?.expiresAt || charge.status === 'PAID') return;
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [charge?.expiresAt, charge?.status]);

  // Polling leve (15s) enquanto estiver aguardando pagamento
  useEffect(() => {
    if (!charge || charge.status !== 'PENDING') return;
    const poll = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchCharge(true);
    }, 15000);
    return () => window.clearInterval(poll);
  }, [charge, fetchCharge]);

  const activeEmv = useMemo(() => {
    if (!charge) return '';
    const candidate = charge.emvPayload || charge.staticEmvPayload || '';
    return sanitizePixEmvPayload(candidate);
  }, [charge]);

  const hasDistinctStaticEmv = useMemo(() => {
    if (!charge) return false;
    return Boolean(
      charge.pixMode === 'dynamic' &&
        charge.staticEmvPayload &&
        charge.emvPayload &&
        sanitizePixEmvPayload(charge.staticEmvPayload) !== sanitizePixEmvPayload(charge.emvPayload)
    );
  }, [charge]);

  const hasOption2Fallback = useMemo(() => {
    if (!charge) return false;
    return Boolean(charge.staticPixKey || charge.staticEmvPayload);
  }, [charge]);

  const countdownInfo = useMemo(() => {
    if (!charge?.expiresAt) return null;
    const expTime = new Date(charge.expiresAt).getTime();
    if (Number.isNaN(expTime)) return null;
    const diff = expTime - nowMs;
    if (diff <= 0) {
      return { expired: true, formatted: '00:00' };
    }
    return { expired: false, formatted: formatCountdownRemaining(diff) };
  }, [charge?.expiresAt, nowMs]);

  const effectiveStatus: 'PENDING' | 'PAID' | 'EXPIRED' = useMemo(() => {
    if (!charge) return 'PENDING';
    if (charge.status === 'PAID') return 'PAID';
    if (charge.status === 'EXPIRED') return 'EXPIRED';
    if (countdownInfo?.expired && charge.pixMode === 'dynamic' && !charge.staticEmvPayload && !charge.staticPixKey) {
      return 'EXPIRED';
    }
    return 'PENDING';
  }, [charge, countdownInfo]);

  const handleCopyMainPix = useCallback(async () => {
    if (!activeEmv) return;
    const ok = await copyTextResilient(activeEmv);
    if (ok) {
      setCopiedMainEmv(true);
      triggerToastBanner('✅ Código Pix Copiado! Abra o app do seu banco e escolha Pix Copia e Cola.');
      window.setTimeout(() => setCopiedMainEmv(false), 4500);
    } else {
      setShowRawEmvTextOpen(true);
      triggerToastBanner('Selecione e copie o código Pix exibido na caixa abaixo.');
    }
  }, [activeEmv, triggerToastBanner]);

  const handleOpenAndroidBankApp = useCallback(
    async (bank: BankLauncherOption) => {
      if (activeEmv) {
        const ok = await copyTextResilient(activeEmv);
        if (ok) {
          setCopiedMainEmv(true);
          window.setTimeout(() => setCopiedMainEmv(false), 5000);
        }
      }
      triggerToastBanner(`✅ Código Pix copiado! Abrindo ${bank.name} — toque em Pix Copia e Cola.`, 5500);

      const fallbackUrl = encodeURIComponent(window.location.href);
      const intentUri = `intent://#Intent;package=${bank.pkg};S.browser_fallback_url=${fallbackUrl};end;`;

      window.setTimeout(() => {
        window.location.href = intentUri;
      }, 180);
    },
    [activeEmv, triggerToastBanner]
  );

  const handleCopyStaticKey = useCallback(async () => {
    if (!charge) return;
    const rawToCopy = (charge.staticPixKeyRaw || charge.staticPixKey || '').trim();
    if (!rawToCopy) return;
    const ok = await copyTextResilient(rawToCopy);
    if (ok) {
      setCopiedStaticKey(true);
      triggerToastBanner(`✅ Chave Pix copiada! No seu banco, confira o valor exato de ${charge.amountFormatted}.`);
      window.setTimeout(() => setCopiedStaticKey(false), 4000);
    }
  }, [charge, triggerToastBanner]);

  const handleCopyAlternativeEmv = useCallback(async () => {
    if (!charge?.staticEmvPayload) return;
    const cleanStatic = sanitizePixEmvPayload(charge.staticEmvPayload);
    const ok = await copyTextResilient(cleanStatic);
    if (ok) {
      setCopiedAltEmv(true);
      triggerToastBanner('✅ Código Pix Alternativo copiado! Cole em Pix Copia e Cola no seu banco.');
      window.setTimeout(() => setCopiedAltEmv(false), 4000);
    }
  }, [charge?.staticEmvPayload, triggerToastBanner]);

  const whatsappReturnHref = useMemo(() => {
    if (!charge?.storeWhatsapp) return null;
    const digits = normalizeWhatsAppDigits(charge.storeWhatsapp);
    if (!digits) return null;
    const message = `Olá! Já realizei o pagamento Pix do Pedido${charge.orderNumber ? ' #' + charge.orderNumber : ''} (${charge.amountFormatted}). Vou anexar o comprovante:`;
    return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
  }, [charge]);

  if (loading) {
    return (
      <div className="min-h-screen w-full bg-slate-950 text-white flex flex-col items-center justify-center px-5 py-10">
        <div className="w-full max-w-md rounded-3xl bg-slate-900/90 border border-white/10 p-8 shadow-2xl flex flex-col items-center text-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
            <Loader2 className="w-7 h-7 text-emerald-400 animate-spin" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-bold text-white tracking-tight">Carregando pagamento Pix...</h1>
            <p className="text-xs text-slate-400">Preparando código oficial do Banco Central em ambiente seguro.</p>
          </div>
        </div>
      </div>
    );
  }

  if (error || !charge) {
    return (
      <div className="min-h-screen w-full bg-slate-950 text-white flex flex-col items-center justify-center px-5 py-10">
        <div className="w-full max-w-md rounded-3xl bg-slate-900/95 border border-rose-500/30 p-7 shadow-2xl flex flex-col items-center text-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center">
            <AlertTriangle className="w-7 h-7 text-rose-400" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-extrabold text-white">Não foi possível abrir o Pix</h1>
            <p className="text-sm text-slate-300 leading-relaxed">{error || 'Cobrança não localizada.'}</p>
          </div>
          <button
            type="button"
            onClick={() => fetchCharge(false)}
            className="w-full py-3.5 px-5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.99] text-slate-950 font-extrabold text-sm flex items-center justify-center gap-2 transition-all shadow-lg shadow-emerald-500/20 cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Tentar novamente</span>
          </button>
        </div>
      </div>
    );
  }

  const isPaid = effectiveStatus === 'PAID';
  const isExpired = effectiveStatus === 'EXPIRED';

  return (
    <div className="min-h-screen w-full bg-gradient-to-b from-[#071318] via-[#0b1820] to-[#081015] text-slate-100 pb-12 selection:bg-emerald-500/30">
      {/* Toast Flutuante de Confirmação Instantânea */}
      {toastBanner && (
        <div className="fixed top-3 left-0 right-0 z-50 px-3 flex justify-center pointer-events-none animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="max-w-md w-full rounded-2xl bg-emerald-500 text-slate-950 px-4 py-3 shadow-[0_14px_36px_rgba(16,185,129,0.42)] border border-emerald-200 flex items-center gap-2.5 text-xs sm:text-sm font-extrabold leading-snug">
            <CheckCircle2 className="w-5 h-5 shrink-0 stroke-[2.5]" />
            <span>{toastBanner}</span>
          </div>
        </div>
      )}

      {/* Barra Superior de Segurança Pix BCB */}
      <header className="w-full border-b border-white/5 bg-slate-950/60 backdrop-blur-md">
        <div className="max-w-md mx-auto px-4 py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-teal-500/15 border border-teal-400/30 text-teal-300">
              <ShieldCheck className="w-3.5 h-3.5" />
            </span>
            <span className="text-[11px] font-bold tracking-wide text-slate-300 uppercase">
              Checkout Pix Seguro • 1 Clique
            </span>
          </div>

          <button
            type="button"
            onClick={() => fetchCharge(true)}
            disabled={refreshing}
            title="Atualizar status do pagamento"
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 hover:text-emerald-300 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-emerald-400' : ''}`} />
            <span>Atualizar</span>
          </button>
        </div>
      </header>

      <main className="max-w-md mx-auto px-4 pt-4 space-y-4">
        {/* 1. STORE & ORDER TRUST HEADER */}
        <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900/95 via-[#102029]/95 to-slate-900/95 border border-white/10 p-5 shadow-2xl">
          <div className="absolute -top-16 -right-16 w-40 h-40 rounded-full bg-emerald-500/10 blur-3xl pointer-events-none" />

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {charge.storeLogoUrl && !logoFailed ? (
                <img
                  src={charge.storeLogoUrl}
                  alt={charge.storeName}
                  onError={() => setLogoFailed(true)}
                  className="w-12 h-12 rounded-2xl object-cover border border-white/15 bg-slate-800 shrink-0 shadow-md"
                />
              ) : (
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-slate-950 font-black text-base flex items-center justify-center shrink-0 shadow-md">
                  {buildStoreInitials(charge.storeName)}
                </div>
              )}

              <div className="min-w-0">
                <h1 className="text-base sm:text-lg font-extrabold text-white truncate leading-tight">
                  {charge.storeName}
                </h1>
                <div className="flex flex-wrap items-center gap-1.5 mt-1">
                  {charge.orderNumber && (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-white/10 text-emerald-300 border border-emerald-400/25">
                      Pedido #{charge.orderNumber}
                    </span>
                  )}
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-teal-500/10 text-teal-300 border border-teal-500/20">
                    Pix Instantâneo
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Valor Exato em Destaque + Recebedor + Pílula de Status ao Vivo */}
          <div className="mt-5 pt-4 border-t border-white/10 flex flex-col items-center text-center">
            <span className="text-[11px] font-bold uppercase tracking-widest text-slate-400">
              Valor total a pagar
            </span>
            <div className="mt-1 text-3xl sm:text-4xl font-black tracking-tight text-white tabular-nums">
              {charge.amountFormatted}
            </div>

            {charge.beneficiaryName && (
              <div className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-slate-300 max-w-full">
                <Building2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">
                  Recebedor: <strong className="font-semibold text-slate-100">{charge.beneficiaryName}</strong>
                </span>
              </div>
            )}

            {/* Status Pill & Countdown */}
            <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
              {isPaid ? (
                <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 shadow-sm">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>Pagamento confirmado ✅</span>
                </span>
              ) : isExpired ? (
                <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-extrabold bg-amber-500/20 text-amber-200 border border-amber-400/40">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                  <span>QR Code expirado — use a Chave Pix abaixo</span>
                </span>
              ) : (
                <>
                  <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold bg-amber-500/15 text-amber-200 border border-amber-400/30">
                    <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                    <span>Aguardando pagamento</span>
                  </span>

                  {countdownInfo && !countdownInfo.expired && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-mono font-bold bg-slate-800/90 text-slate-200 border border-white/10">
                      <Clock className="w-3.5 h-3.5 text-teal-400" />
                      <span>Expira em {countdownInfo.formatted}</span>
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
        </section>

        {/* Estado Pago com Destaque Celebrativo */}
        {isPaid && (
          <section className="rounded-3xl bg-emerald-500/15 border border-emerald-400/40 p-5 text-center space-y-2 shadow-lg animate-in fade-in duration-300">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-500 text-slate-950 flex items-center justify-center shadow-md">
              <CheckCircle2 className="w-7 h-7 stroke-[2.5]" />
            </div>
            <h2 className="text-base font-extrabold text-emerald-200">
              Recebemos a confirmação do seu Pix!
            </h2>
            <p className="text-xs text-emerald-100/85 leading-relaxed">
              Seu pagamento de <strong>{charge.amountFormatted}</strong> já está confirmado para{' '}
              <strong>{charge.storeName}</strong>.
            </p>
          </section>
        )}

        {/* 2. PRIMARY HERO CTA — 1-TAP "COPIAR CÓDIGO PIX" + 3-STEP VISUAL STRIP */}
        {activeEmv && !isPaid && (
          <section className="rounded-3xl bg-slate-900/95 border border-emerald-500/30 p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-emerald-400" />
                Opção mais rápida (1 toque)
              </span>
              {charge.emvCrcValid && (
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                  BRCode Verificado
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleCopyMainPix}
              className={`w-full py-4 px-5 rounded-2xl font-black text-base sm:text-lg flex items-center justify-center gap-2.5 transition-all active:scale-[0.98] cursor-pointer shadow-xl ${
                copiedMainEmv
                  ? 'bg-emerald-400 text-slate-950 ring-4 ring-emerald-400/30 shadow-emerald-500/30'
                  : 'bg-gradient-to-r from-emerald-500 via-teal-400 to-emerald-500 hover:brightness-105 text-slate-950 shadow-emerald-500/25'
              }`}
            >
              {copiedMainEmv ? (
                <>
                  <Check className="w-6 h-6 stroke-[3]" />
                  <span>✅ Código Pix Copiado!</span>
                </>
              ) : (
                <>
                  <Copy className="w-5 h-5 stroke-[2.5]" />
                  <span>📋 Copiar Código Pix</span>
                </>
              )}
            </button>

            {/* 3-Step Visual Strip */}
            <div
              className={`rounded-2xl p-3 border transition-colors ${
                copiedMainEmv
                  ? 'bg-emerald-500/15 border-emerald-400/40'
                  : 'bg-slate-950/60 border-white/10'
              }`}
            >
              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className="flex flex-col items-center gap-1 px-1">
                  <span className="w-6 h-6 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-xs font-black flex items-center justify-center">
                    1
                  </span>
                  <span className="text-[11px] font-bold text-slate-200 leading-tight">
                    Abra seu banco
                  </span>
                </div>

                <div className="flex flex-col items-center gap-1 px-1 relative">
                  <span className="w-6 h-6 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-xs font-black flex items-center justify-center">
                    2
                  </span>
                  <span className="text-[11px] font-bold text-slate-200 leading-tight">
                    Toque em Pix
                  </span>
                </div>

                <div className="flex flex-col items-center gap-1 px-1">
                  <span className="w-6 h-6 rounded-full bg-emerald-500 text-slate-950 text-xs font-black flex items-center justify-center shadow-sm">
                    3
                  </span>
                  <span className="text-[11px] font-extrabold text-emerald-300 leading-tight">
                    Pix Copia e Cola
                  </span>
                </div>
              </div>
            </div>

            {/* Collapsible Read-Only Text Box for Accessibility */}
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowRawEmvTextOpen((prev) => !prev)}
                className="w-full flex items-center justify-between text-xs font-semibold text-slate-400 hover:text-slate-200 py-1.5 px-1 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-slate-400" />
                  <span>Ver código Pix Copia e Cola em texto</span>
                </span>
                {showRawEmvTextOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>

              {showRawEmvTextOpen && (
                <div className="mt-2 space-y-1.5 animate-in fade-in duration-200">
                  <textarea
                    readOnly
                    rows={3}
                    value={activeEmv}
                    onFocus={(e) => e.currentTarget.select()}
                    onClick={(e) => e.currentTarget.select()}
                    aria-label="Código Pix Copia e Cola em texto"
                    className="w-full rounded-xl bg-slate-950 border border-white/15 p-2.5 font-mono text-[11px] leading-relaxed text-slate-200 outline-none focus:border-emerald-400 resize-none"
                  />
                  <p className="text-[11px] text-slate-400">
                    Toque no texto acima para selecionar tudo manualmente se preferir.
                  </p>
                </div>
              )}
            </div>
          </section>
        )}

        {/* 3. SMART BANK APP CHOOSER — ANDROID ONLY (Hidden on iOS & Desktop) */}
        {isAndroidDevice && activeEmv && !isPaid && (
          <section className="rounded-3xl bg-slate-900/90 border border-white/10 p-5 shadow-xl space-y-3.5">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-teal-400 shrink-0" />
                <h2 className="text-sm font-extrabold text-white">
                  Abrir aplicativo do seu banco
                </h2>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Ao tocar no seu banco, copiamos o código Pix automaticamente para você colar em{' '}
                <strong className="text-slate-200">Pix Copia e Cola</strong>.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {BRAZILIAN_BANK_APPS.map((bank) => (
                <button
                  key={bank.id}
                  type="button"
                  onClick={() => handleOpenAndroidBankApp(bank)}
                  className="flex items-center gap-2.5 p-2.5 rounded-2xl bg-slate-950/75 hover:bg-slate-800/90 active:scale-[0.98] border border-white/10 hover:border-emerald-500/35 text-left transition-all cursor-pointer group"
                >
                  <span
                    className={`w-8 h-8 rounded-xl font-black text-[11px] flex items-center justify-center shrink-0 shadow-sm ${bank.accentClass}`}
                  >
                    {bank.shortTag}
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="block text-xs font-bold text-slate-100 truncate group-hover:text-emerald-300 transition-colors">
                      {bank.name}
                    </span>
                    <span className="block text-[10px] text-slate-400 truncate">
                      Copiar e abrir
                    </span>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-slate-500 group-hover:text-emerald-400 shrink-0" />
                </button>
              ))}
            </div>
          </section>
        )}

        {/* 4. HIGH-CONTRAST SCANNABLE QR CODE CARD */}
        {(charge.qrDataUrl || activeEmv) && !isPaid && (
          <section className="rounded-3xl bg-slate-900/90 border border-white/10 p-5 shadow-xl flex flex-col items-center text-center space-y-3.5">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
              <QrCodeIcon className="w-4 h-4 text-teal-400" />
              <span>QR Code Pix</span>
            </div>

            <div className="bg-white p-4 rounded-2xl shadow-inner border-2 border-white inline-flex items-center justify-center">
              {charge.qrDataUrl && !qrImgFailed ? (
                <img
                  src={charge.qrDataUrl}
                  alt={`QR Code Pix ${charge.amountFormatted}`}
                  onError={() => setQrImgFailed(true)}
                  className="w-52 h-52 object-contain block"
                />
              ) : activeEmv ? (
                <QRCode
                  value={activeEmv}
                  size={208}
                  level="M"
                  bgColor="#FFFFFF"
                  fgColor="#0F172A"
                />
              ) : null}
            </div>

            <p className="text-xs text-slate-400 max-w-xs leading-relaxed">
              Vai pagar por outro celular, computador ou lendo imagem da galeria no app do banco? Escaneie o QR Code acima.
            </p>
          </section>
        )}

        {/* 5. BUILT-IN OPTION 2 FALLBACK ("Deu erro ou prefere pagar pela Chave Pix?") */}
        {hasOption2Fallback && !isPaid && (
          <section className="rounded-3xl bg-slate-900/90 border border-white/10 overflow-hidden shadow-xl">
            <button
              type="button"
              onClick={() => setShowKeyFallbackOpen((prev) => !prev)}
              className="w-full p-4 sm:p-5 flex items-center justify-between gap-3 text-left hover:bg-white/[0.02] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-300 flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-xs sm:text-sm font-extrabold text-white leading-snug">
                    Deu erro ou prefere pagar pela Chave Pix?
                  </h2>
                  <p className="text-[11px] text-slate-400 truncate">
                    Opção 2 oficial da loja • Pagamento manual direto pela chave
                  </p>
                </div>
              </div>
              <div className="text-slate-400 shrink-0">
                {showKeyFallbackOpen ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
              </div>
            </button>

            {showKeyFallbackOpen && (
              <div className="px-4 sm:px-5 pb-5 pt-2 border-t border-white/10 space-y-3.5 animate-in fade-in duration-200">
                {/* Lembrete Explícito do Valor Exato */}
                <div className="rounded-2xl bg-amber-500/10 border border-amber-400/30 px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-amber-100">
                    Digite no banco o valor exato:
                  </span>
                  <strong className="text-sm font-black text-amber-300 tabular-nums">
                    Valor exato: {charge.amountFormatted}
                  </strong>
                </div>

                {charge.staticPixKey && (
                  <div className="rounded-2xl bg-slate-950/80 border border-white/10 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider bg-teal-500/15 text-teal-300 border border-teal-400/30">
                        {formatKeyTypeLabel(charge.staticPixKeyType)}
                      </span>
                      {charge.beneficiaryName && (
                        <span className="text-[11px] text-slate-400 truncate">
                          {charge.beneficiaryName}
                        </span>
                      )}
                    </div>

                    <div className="font-mono text-sm sm:text-base font-bold text-white break-all select-all">
                      {charge.staticPixKey}
                    </div>

                    <button
                      type="button"
                      onClick={handleCopyStaticKey}
                      className={`w-full py-3 px-4 rounded-xl font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer ${
                        copiedStaticKey
                          ? 'bg-emerald-500 text-slate-950'
                          : 'bg-white/10 hover:bg-white/15 text-white border border-white/15'
                      }`}
                    >
                      {copiedStaticKey ? (
                        <>
                          <Check className="w-4 h-4 stroke-[2.5]" />
                          <span>✅ Chave Pix Copiada!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-4 h-4" />
                          <span>Copiar Chave Pix</span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                {hasDistinctStaticEmv && (
                  <button
                    type="button"
                    onClick={handleCopyAlternativeEmv}
                    className={`w-full py-3 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-all active:scale-[0.98] cursor-pointer border ${
                      copiedAltEmv
                        ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                        : 'bg-slate-950/60 hover:bg-slate-800/80 border-white/10 text-slate-200'
                    }`}
                  >
                    {copiedAltEmv ? (
                      <>
                        <Check className="w-4 h-4 text-emerald-400" />
                        <span>✅ Código Pix Alternativo Copiado!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4 text-teal-400" />
                        <span>Copiar Código Pix Alternativo</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {/* 6. RETURN TO WHATSAPP CTA */}
        {whatsappReturnHref && (
          <section className="pt-1">
            <a
              href={whatsappReturnHref}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-4 px-5 rounded-2xl bg-[#25D366]/15 hover:bg-[#25D366]/25 active:scale-[0.99] border border-[#25D366]/45 text-[#4ade80] font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2.5 text-center transition-all shadow-lg"
            >
              <MessageCircle className="w-5 h-5 shrink-0 fill-current/15" />
              <span>📎 Já paguei — Voltar ao WhatsApp e enviar comprovante</span>
            </a>
          </section>
        )}

        <footer className="pt-2 pb-4 text-center space-y-1">
          <p className="text-[11px] text-slate-500">
            Pagamento processado via Pix (Banco Central do Brasil) • Nenhum CPF é exigido nesta tela.
          </p>
        </footer>
      </main>
    </div>
  );
}
