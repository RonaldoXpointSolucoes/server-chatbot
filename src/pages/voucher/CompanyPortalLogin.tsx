import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Building2,
  Lock,
  User,
  ArrowRight,
  Loader2,
  ShieldCheck,
  AlertCircle,
  Eye,
  EyeOff,
  Store,
  CheckCircle2,
  Ticket,
  Sparkles,
  ChevronLeft,
  LogOut
} from 'lucide-react';
import { voucherService, VoucherPartnerCompany, StoreProfile } from '../../services/voucherService';
import {
  consumeVoucherPortalGoogleCallback,
  startVoucherPortalGoogleOAuth
} from '../../utils/voucherPortalGoogleOAuth';

interface StoreChoice {
  empresa_id: string;
  tenant_id: string;
  razao_social: string;
  nome_fantasia?: string;
  store_name: string;
  google_vinculado?: boolean;
}

function GoogleLogoSvg({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

export default function CompanyPortalLogin() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const tenantParam = searchParams.get('empresa') || searchParams.get('tenant') || null;
  const userParam = searchParams.get('u') || '';

  const [loginUsuario, setLoginUsuario] = useState(userParam);
  const [loginSenha, setLoginSenha] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [popupClosingSplash, setPopupClosingSplash] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [googleHintEmail, setGoogleHintEmail] = useState<string | null>(null);

  const [storeChoices, setStoreChoices] = useState<StoreChoice[] | null>(null);
  const [pendingGoogleTokenForStoreChoice, setPendingGoogleTokenForStoreChoice] = useState<string | null>(null);
  const [selectedTenantId, setSelectedTenantId] = useState<string | null>(tenantParam);

  // Estado da 2ª Etapa Obrigatória de 1º Acesso (Vínculo de Conta Google)
  const [firstAccessContext, setFirstAccessContext] = useState<{
    portalToken: string;
    empresa: VoucherPartnerCompany;
    restaurante?: StoreProfile | null;
  } | null>(null);

  const persistSessionAndEnter = useCallback(
    (portalToken: string, empresa: VoucherPartnerCompany, restaurante?: StoreProfile | null) => {
      localStorage.setItem('voucher_portal_token', portalToken);
      localStorage.setItem('voucher_empresa_session', JSON.stringify(empresa));
      if (restaurante) {
        localStorage.setItem('voucher_restaurante_info', JSON.stringify(restaurante));
      }
      navigate('/voucher-empresa', { replace: true });
    },
    [navigate]
  );

  const finishGoogleLoginWithToken = useCallback(
    async (googleAccessToken: string, overrideTenantId?: string | null) => {
      setError(null);
      setGoogleLoading(true);
      try {
        const targetTenant = overrideTenantId !== undefined ? overrideTenantId : selectedTenantId;
        const res = await voucherService.portalGoogleLogin(googleAccessToken, targetTenant);

        if (!res.success && res.status === 'MULTIPLE_STORES' && Array.isArray(res.options)) {
          setPendingGoogleTokenForStoreChoice(googleAccessToken);
          setStoreChoices(res.options);
          return;
        }

        if (!res.success || !res.portal_token || !res.empresa) {
          setError(
            res.error ||
              'Conta Google ainda não vinculada. Se este é seu 1º acesso, entre abaixo com o Usuário e Senha enviados pelo estabelecimento para vincular sua Conta Google.'
          );
          return;
        }

        setPendingGoogleTokenForStoreChoice(null);
        persistSessionAndEnter(res.portal_token, res.empresa, res.restaurante);
      } catch (err: any) {
        setError(err?.message || 'Não foi possível autenticar com a Conta Google.');
      } finally {
        setGoogleLoading(false);
      }
    },
    [persistSessionAndEnter, selectedTenantId]
  );

  const finishFirstAccessGoogleLink = useCallback(
    async (portalToken: string, googleAccessToken: string) => {
      setError(null);
      setGoogleLoading(true);
      try {
        const res = await voucherService.portalCompleteGoogleLink(portalToken, googleAccessToken);
        persistSessionAndEnter(portalToken, res.empresa, res.restaurante);
      } catch (err: any) {
        setError(err?.message || 'Falha ao vincular sua Conta Google oficial.');
      } finally {
        setGoogleLoading(false);
      }
    },
    [persistSessionAndEnter]
  );

  useEffect(() => {
    let active = true;

    (async () => {
      // 1. Verifica se estamos retornando do callback oficial Google OAuth (popup ou fallback mesma aba)
      const cb = await consumeVoucherPortalGoogleCallback();
      if (!active) return;

      if (cb.handledInPopup) {
        setPopupClosingSplash(true);
        return;
      }

      if (cb.error) {
        setError(cb.error);
        return;
      }

      if (cb.payload?.accessToken) {
        const savedPortalToken = localStorage.getItem('voucher_portal_token');
        if (cb.payload.mode === 'link' && savedPortalToken) {
          await finishFirstAccessGoogleLink(savedPortalToken, cb.payload.accessToken);
        } else {
          await finishGoogleLoginWithToken(cb.payload.accessToken, cb.payload.tenantId || tenantParam);
        }
        return;
      }

      // 2. Se já possui sessão ativa salva, verifica se ela já está com Google validado ou pendente de 1º acesso
      const existingToken = localStorage.getItem('voucher_portal_token');
      const existingSessionRaw = localStorage.getItem('voucher_empresa_session');
      if (existingToken && existingSessionRaw) {
        try {
          const parsedEmp = JSON.parse(existingSessionRaw) as VoucherPartnerCompany;
          if (parsedEmp.exigir_vinculo_google !== false && !parsedEmp.google_email) {
            const parsedRest = JSON.parse(localStorage.getItem('voucher_restaurante_info') || 'null');
            setFirstAccessContext({
              portalToken: existingToken,
              empresa: parsedEmp,
              restaurante: parsedRest
            });
            return;
          }
        } catch {}
        navigate('/voucher-empresa', { replace: true });
      }
    })();

    return () => {
      active = false;
    };
  }, [finishFirstAccessGoogleLink, finishGoogleLoginWithToken, navigate, tenantParam]);

  // Clique em 1-Clique "Entrar com Conta Google" (chamada síncrona ao window.open)
  const handleOneClickGoogleLogin = () => {
    setError(null);
    setGoogleLoading(true);
    startVoucherPortalGoogleOAuth({
      mode: 'login',
      tenantId: selectedTenantId
    })
      .then((payload) => {
        if (payload?.accessToken) {
          return finishGoogleLoginWithToken(payload.accessToken, payload.tenantId || selectedTenantId);
        }
        setGoogleLoading(false);
      })
      .catch((err: any) => {
        setGoogleLoading(false);
        setError(err?.message || 'Autenticação com Google cancelada.');
      });
  };

  // Clique em 1-Clique "Vincular Minha Conta Google Oficial" após 1º acesso com senha
  const handleOneClickFirstAccessGoogleLink = () => {
    if (!firstAccessContext?.portalToken) return;
    setError(null);
    setGoogleLoading(true);
    startVoucherPortalGoogleOAuth({
      mode: 'link',
      tenantId: firstAccessContext.empresa.tenant_id
    })
      .then((payload) => {
        if (payload?.accessToken) {
          return finishFirstAccessGoogleLink(firstAccessContext.portalToken, payload.accessToken);
        }
        setGoogleLoading(false);
      })
      .catch((err: any) => {
        setGoogleLoading(false);
        setError(err?.message || 'Vinculação com Google não concluída.');
      });
  };

  const performPasswordLogin = async (overrideTenantId?: string | null) => {
    setError(null);
    setGoogleHintEmail(null);

    if (!loginUsuario.trim() || !loginSenha.trim()) {
      setError('Informe o usuário (e-mail ou CNPJ) e a senha inicial recebida.');
      return;
    }

    setLoading(true);
    try {
      const targetTenant = overrideTenantId !== undefined ? overrideTenantId : selectedTenantId;
      const res = await voucherService.portalLogin(loginUsuario.trim(), loginSenha, targetTenant);

      if (!res.success && res.status === 'MULTIPLE_STORES' && Array.isArray(res.options)) {
        setPendingGoogleTokenForStoreChoice(null);
        setStoreChoices(res.options);
        setLoading(false);
        return;
      }

      if (!res.success && res.code === 'GOOGLE_LOGIN_REQUIRED') {
        if (res.tenant_id) setSelectedTenantId(res.tenant_id);
        setGoogleHintEmail(res.google_email_hint || null);
        setError(
          res.error ||
            'Esta conta já realizou o 1º acesso e está protegida por Conta Google. Utilize o botão "Entrar com Conta Google" acima.'
        );
        setLoading(false);
        return;
      }

      if (!res.success || !res.portal_token || !res.empresa) {
        setError(res.error || 'Usuário ou senha incorretos, ou empresa parceira suspensa.');
        setLoading(false);
        return;
      }

      localStorage.setItem('voucher_portal_token', res.portal_token);
      localStorage.setItem('voucher_empresa_session', JSON.stringify(res.empresa));
      if (res.restaurante) {
        localStorage.setItem('voucher_restaurante_info', JSON.stringify(res.restaurante));
      }

      if (res.requires_google_link) {
        setFirstAccessContext({
          portalToken: res.portal_token,
          empresa: res.empresa,
          restaurante: res.restaurante || null
        });
        setLoading(false);
        return;
      }

      navigate('/voucher-empresa', { replace: true });
    } catch (err: any) {
      setError(err?.message || 'Erro inesperado ao autenticar no portal.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    performPasswordLogin();
  };

  const handleSelectStore = (tenantId: string) => {
    setSelectedTenantId(tenantId);
    setStoreChoices(null);
    if (pendingGoogleTokenForStoreChoice) {
      finishGoogleLoginWithToken(pendingGoogleTokenForStoreChoice, tenantId);
    } else {
      performPasswordLogin(tenantId);
    }
  };

  const handleCancelFirstAccess = async () => {
    if (firstAccessContext?.portalToken) {
      try {
        await voucherService.portalLogout(firstAccessContext.portalToken);
      } catch {}
    }
    localStorage.removeItem('voucher_portal_token');
    localStorage.removeItem('voucher_empresa_session');
    localStorage.removeItem('voucher_restaurante_info');
    setFirstAccessContext(null);
    setError(null);
  };

  if (popupClosingSplash) {
    return (
      <div className="h-[100dvh] w-full bg-[#070b0e] text-slate-100 flex flex-col items-center justify-center p-6 text-center gap-3">
        <CheckCircle2 className="w-12 h-12 text-emerald-400 animate-bounce" />
        <h2 className="text-lg font-extrabold text-white">Conta Google autenticada com sucesso!</h2>
        <p className="text-xs text-slate-400">Retornando automaticamente ao Portal Corporativo...</p>
      </div>
    );
  }

  return (
    <div className="h-[100dvh] w-full bg-[#070b0e] text-slate-100 overflow-y-auto overflow-x-hidden overscroll-y-contain relative [-webkit-overflow-scrolling:touch]">
      {/* Ambient Glassmorphism Glows */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 -left-32 w-96 h-96 rounded-full bg-emerald-500/15 blur-[120px]" />
        <div className="absolute -bottom-40 -right-32 w-96 h-96 rounded-full bg-cyan-500/15 blur-[120px]" />
      </div>

      <div className="min-h-full w-full flex flex-col justify-center items-center p-4 sm:p-6 py-8 pb-16 relative z-10">
        <div className="w-full max-w-md">
          {/* Header Branding */}
          <div className="text-center mb-6 sm:mb-8">
            <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-cyan-500/20 border border-emerald-500/30 shadow-lg shadow-emerald-950/50 mb-4">
              <Ticket className="w-7 h-7 text-emerald-400" />
            </div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-[11px] font-bold uppercase tracking-wider mb-3">
              <Sparkles className="w-3 h-3" /> Portal Corporativo B2B • Segurança Bancária
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
              {firstAccessContext ? 'Validação Google Obrigatória' : 'Acesso Empresa Parceira'}
            </h1>
            <p className="text-sm text-slate-400 mt-2">
              {firstAccessContext
                ? '1º acesso confirmado! Vincule agora sua Conta Google oficial em 1 clique para blindar os créditos financeiros da empresa.'
                : 'Gerencie colaboradores, recarregue créditos e emita vouchers corporativos com rastreabilidade bancária.'}
            </p>
          </div>

          {/* Main Glass Card */}
          <div className="rounded-3xl bg-slate-900/75 backdrop-blur-xl border border-slate-800/80 shadow-2xl p-6 sm:p-8">
            {firstAccessContext ? (
              <div className="space-y-5">
                <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 space-y-1.5">
                  <div className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4" /> Etapa 2 de 2 — Blindagem Financeira
                  </div>
                  <div className="text-sm font-bold text-white">
                    {firstAccessContext.empresa.nome_fantasia || firstAccessContext.empresa.razao_social}
                  </div>
                  {firstAccessContext.restaurante?.name && (
                    <div className="text-xs text-slate-400 flex items-center gap-1.5">
                      <Store className="w-3.5 h-3.5 text-cyan-400" />
                      Convênio: <strong className="text-slate-200">{firstAccessContext.restaurante.name}</strong>
                    </div>
                  )}
                </div>

                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                  Como o portal movimenta <strong>créditos monetários e emissão de vouchers</strong>, após o primeiro login com senha inicial sua empresa passa a ser protegida exclusivamente pela sua <strong>Conta Google oficial</strong>.
                </p>

                {error && (
                  <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs sm:text-sm flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleOneClickFirstAccessGoogleLink}
                  disabled={googleLoading}
                  className="w-full min-h-[54px] px-4 rounded-2xl bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-900 font-extrabold text-sm shadow-xl flex items-center justify-center gap-3 transition-all active:scale-[0.99]"
                >
                  {googleLoading ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                      Validando Conta Google...
                    </>
                  ) : (
                    <>
                      <GoogleLogoSvg className="w-5 h-5 shrink-0" />
                      <span>Vincular Minha Conta Google (1 Clique)</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleCancelFirstAccess}
                  disabled={googleLoading}
                  className="w-full min-h-[44px] rounded-xl text-xs font-semibold text-slate-400 hover:text-white flex items-center justify-center gap-1.5 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" /> Sair e usar outra credencial
                </button>
              </div>
            ) : storeChoices ? (
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-amber-400 text-sm font-semibold bg-amber-500/10 border border-amber-500/20 rounded-2xl p-3.5">
                  <Store className="w-5 h-5 shrink-0" />
                  <span>Sua conta possui convênio com mais de um estabelecimento. Escolha onde deseja acessar:</span>
                </div>

                <div className="space-y-2.5">
                  {storeChoices.map((choice) => (
                    <button
                      key={`${choice.tenant_id}_${choice.empresa_id}`}
                      type="button"
                      onClick={() => handleSelectStore(choice.tenant_id)}
                      className="w-full min-h-[56px] p-4 rounded-2xl bg-slate-800/70 hover:bg-emerald-500/15 border border-slate-700 hover:border-emerald-500/50 flex items-center justify-between gap-3 text-left transition-all"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-white truncate flex items-center gap-2">
                          <Store className="w-4 h-4 text-emerald-400 shrink-0" />
                          {choice.store_name}
                        </div>
                        <div className="text-xs text-slate-400 truncate mt-0.5">
                          {choice.nome_fantasia || choice.razao_social}
                        </div>
                      </div>
                      <ArrowRight className="w-4 h-4 text-emerald-400 shrink-0" />
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setStoreChoices(null);
                    setPendingGoogleTokenForStoreChoice(null);
                  }}
                  className="w-full min-h-[48px] rounded-xl text-xs font-semibold text-slate-400 hover:text-white flex items-center justify-center gap-1.5 transition-colors"
                >
                  <ChevronLeft className="w-4 h-4" /> Voltar ao login
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                {error && (
                  <div
                    className={`p-3.5 rounded-2xl text-xs sm:text-sm flex items-start gap-2.5 ${
                      googleHintEmail
                        ? 'bg-amber-500/10 border border-amber-500/30 text-amber-200'
                        : 'bg-rose-500/10 border border-rose-500/30 text-rose-300'
                    }`}
                  >
                    <AlertCircle
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        googleHintEmail ? 'text-amber-400' : 'text-rose-400'
                      }`}
                    />
                    <span>{error}</span>
                  </div>
                )}

                {/* Botão Primário 1-Clique Google OAuth (sem nenhum input de e-mail!) */}
                <button
                  type="button"
                  onClick={handleOneClickGoogleLogin}
                  disabled={googleLoading || loading}
                  className={`w-full min-h-[52px] px-4 rounded-2xl bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-900 font-extrabold text-sm shadow-xl flex items-center justify-center gap-3 transition-all active:scale-[0.99] ${
                    googleHintEmail ? 'ring-4 ring-emerald-500/40' : ''
                  }`}
                >
                  {googleLoading ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                      <span>Autenticando com Google...</span>
                    </>
                  ) : (
                    <>
                      <GoogleLogoSvg className="w-5 h-5 shrink-0" />
                      <span>
                        {googleHintEmail
                          ? `Entrar com Google (${googleHintEmail})`
                          : 'Entrar com Conta Google'}
                      </span>
                    </>
                  )}
                </button>

                <div className="relative flex items-center py-1">
                  <div className="flex-grow border-t border-slate-800" />
                  <span className="shrink mx-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    ou 1º acesso com senha inicial
                  </span>
                  <div className="flex-grow border-t border-slate-800" />
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                      Usuário Inicial, E-mail Corporativo ou CNPJ
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={loginUsuario}
                        onChange={(e) => setLoginUsuario(e.target.value)}
                        placeholder="ex: rh@suaempresa.com.br"
                        autoComplete="username"
                        className="w-full min-h-[48px] pl-10 pr-4 rounded-2xl bg-slate-950/70 border border-slate-700/80 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm text-white placeholder:text-slate-500 outline-none transition-all"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                      Senha de 1º Acesso
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={loginSenha}
                        onChange={(e) => setLoginSenha(e.target.value)}
                        placeholder="••••••••"
                        autoComplete="current-password"
                        className="w-full min-h-[48px] pl-10 pr-12 rounded-2xl bg-slate-950/70 border border-slate-700/80 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm text-white placeholder:text-slate-500 outline-none transition-all"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-xl text-slate-400 hover:text-white transition-colors"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || googleLoading}
                    className="w-full min-h-[50px] mt-1 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-60 text-slate-950 font-extrabold text-sm shadow-lg shadow-emerald-950/60 flex items-center justify-center gap-2 transition-all active:scale-[0.99]"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" /> Validando credencial inicial...
                      </>
                    ) : (
                      <>
                        Validar 1º Acesso <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </form>
              </div>
            )}

            {/* Security Badges */}
            <div className="mt-6 pt-5 border-t border-slate-800/80 grid grid-cols-2 gap-2.5 text-[11px] text-slate-400">
              <div className="flex items-center gap-2 bg-slate-950/40 rounded-xl px-3 py-2 border border-slate-800/60">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>2FA Google OAuth</span>
              </div>
              <div className="flex items-center gap-2 bg-slate-950/40 rounded-xl px-3 py-2 border border-slate-800/60">
                <CheckCircle2 className="w-4 h-4 text-cyan-400 shrink-0" />
                <span>Ledger SHA-256</span>
              </div>
            </div>
          </div>

          <p className="text-center text-xs text-slate-500 mt-5 flex items-center justify-center gap-1.5">
            <Building2 className="w-3.5 h-3.5 shrink-0" />
            Troca de gestor de RH? Solicite ao estabelecimento o reset de vínculo em &quot;Acesso &amp; Senha&quot;.
          </p>
        </div>
      </div>
    </div>
  );
}
