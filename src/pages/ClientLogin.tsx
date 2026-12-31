import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building2, ArrowRight, Loader2, AlertCircle, Terminal, X, ChevronRight, Eye, EyeOff, Camera, ShieldCheck, KeyRound, UserCheck, RefreshCw, Activity, Sparkles, Link2, PlusCircle, Check } from 'lucide-react';
import { supabase, masterSupabase } from '../services/supabase';
import ThemeToggle from '../components/ThemeToggle';
import { useChatStore } from '../store/chatStore';
import { geminiService } from '../services/geminiService';
import LoginErrorAlert from '../components/LoginErrorAlert';
import InfraHealthModal from '../components/InfraHealthModal';
import { parseLoginError, LoginErrorInfo } from '../utils/authErrorDiagnostics';
import {
  saveStoredAllowedGoogleEmails,
  useXPointRemoteStore,
  normalizeEmail,
} from '../hooks/useXPointRemoteBridge';
import {
  startTenantGoogleOAuth,
  consumeTenantGoogleOAuthCallback,
  verifyGoogleOAuthIdentity,
  isTenantGoogleOAuthCallbackLocation,
  type VerifiedGoogleOAuthIdentity,
} from '../utils/tenantGoogleOAuth';
import {
  authenticateWithVerifiedGoogle,
  linkGoogleToTenantUser,
  persistActiveRbacSession,
  persistLoginRbacFromCheckLogin,
  readActiveRbacSession,
  logSecurityAuditEvent,
  type AuthorizedCompanySummary,
  type GoogleAuthResolutionResult,
} from '../services/rbacService';
import { resolveDefaultLandingPath } from '../utils/rbacEngine.mjs';
import {
  isRemoteAccessEnabledForCompany,
  clearLegacyGlobalRemoteStorage,
  clearScopedRemoteStorageForTenant,
  writeScopedVerifiedGoogleEmail,
} from '../utils/remoteAccess.mjs';
import {
  LOGIN_SCROLL_OUTER_CLASS,
  LOGIN_SCROLL_INNER_CLASS,
  MODAL_SCROLL_BACKDROP_CLASS,
  MODAL_SCROLL_INNER_CLASS,
} from '../utils/loginLayoutClasses.mjs';

function syncRemoteAccessStorageForCompany(company: any, userEmail: string) {
  if (typeof window === 'undefined' || !company?.id) return;
  clearLegacyGlobalRemoteStorage(localStorage);

  if (isRemoteAccessEnabledForCompany(company)) {
    const remoteAllowed = Array.isArray(company?.settings?.allowed_google_emails)
      ? company.settings.allowed_google_emails
      : [];
    saveStoredAllowedGoogleEmails([...remoteAllowed, userEmail], company.id);
    writeScopedVerifiedGoogleEmail(localStorage, company.id, userEmail);
  } else {
    clearScopedRemoteStorageForTenant(localStorage, company.id);
  }
  useXPointRemoteStore.getState().resetForTenantChange(company.id);
}

export default function ClientLogin() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [loginError, setLoginError] = useState<LoginErrorInfo | null>(null);
  const [infraModalOpen, setInfraModalOpen] = useState(false);
  const [keepLogged, setKeepLogged] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('keep_logged') === 'true';
    }
    return false;
  });
  const [showPassword, setShowPassword] = useState(false);
  
  // Antigravity Dev Logger State
  const [devLogs, setDevLogs] = useState<{timestamp: string, step: string, details: any, type: 'info' | 'error' | 'success'}[]>([]);

  const addDevLog = (step: string, details: any, type: 'info' | 'error' | 'success' = 'info') => {
    setDevLogs(prev => [...prev, {
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 }),
      step,
      details,
      type
    }]);
  };

  // Estados do Face ID Premium
  const [faceIdActive, setFaceIdActive] = useState(false);
  const [faceEmail, setFaceEmail] = useState('');
  const [faceEmailStep, setFaceEmailStep] = useState(true);
  const [cameraActive, setCameraActive] = useState(false);
  const [faceScanning, setFaceScanning] = useState(false);
  const [faceRegisterModal, setFaceRegisterModal] = useState<{ email: string, pwdPlain: string } | null>(null);
  const [showFaceSuccess, setShowFaceSuccess] = useState(false);
  const [faceVerifyError, setFaceVerifyError] = useState('');

  // Estados do Login com Conta Google 1-Clique, Seletor de Empresas Autorizadas e Vínculo Seguro
  const [googleLinkModal, setGoogleLinkModal] = useState<{
    open: boolean;
    verifiedIdentity: VerifiedGoogleOAuthIdentity | null;
    email: string;
    name: string;
    authUserId: string;
    linkEmail: string;
    linkPass: string;
    showPass: boolean;
    error: string;
    loading: boolean;
  }>({
    open: false,
    verifiedIdentity: null,
    email: '',
    name: '',
    authUserId: '',
    linkEmail: '',
    linkPass: '',
    showPass: false,
    error: '',
    loading: false
  });

  const [authorizedCompanyPicker, setAuthorizedCompanyPicker] = useState<{
    open: boolean;
    verifiedIdentity: VerifiedGoogleOAuthIdentity | null;
    companies: AuthorizedCompanySummary[];
    primaryResult: GoogleAuthResolutionResult | null;
    loadingTenantId: string | null;
  }>({
    open: false,
    verifiedIdentity: null,
    companies: [],
    primaryResult: null,
    loadingTenantId: null
  });

  // Novos estados para fluxo de vínculo inteligente (Zero Cliques)
  const [faceLinkingStep, setFaceLinkingStep] = useState(false);
  const [capturedPhotoForLink, setCapturedPhotoForLink] = useState<string | null>(null);
  const [faceLinkEmail, setFaceLinkEmail] = useState('');
  const [faceLinkPassword, setFaceLinkPassword] = useState('');
  const [showFaceLinkPassword, setShowFaceLinkPassword] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Cifragem Simples Simétrica Ofuscada (XOR + Base64) usando chave baseada no email invertido
  const getCipherKey = (emailStr: string) => {
    return emailStr.split('').reverse().join('') + 'XP-FaceSecure-2026';
  };

  const encryptPassword = (pwd: string, emailStr: string) => {
    const key = getCipherKey(emailStr);
    let result = "";
    for (let i = 0; i < pwd.length; i++) {
      const charCode = pwd.charCodeAt(i) ^ key.charCodeAt(i % key.length);
      result += String.fromCharCode(charCode);
    }
    return btoa(result);
  };

  const decryptPassword = (encrypted: string, emailStr: string) => {
    try {
      const key = getCipherKey(emailStr);
      const raw = atob(encrypted);
      let result = "";
      for (let i = 0; i < raw.length; i++) {
        const charCode = raw.charCodeAt(i) ^ key.charCodeAt(i % key.length);
        result += String.fromCharCode(charCode);
      }
      return result;
    } catch (e) {
      return "";
    }
  };

  const startCamera = async () => {
    try {
      setFaceVerifyError('');
      addDevLog('CAMERA_INIT', "Iniciando captura de vídeo nativa...", 'info');
      
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("O navegador não suporta captura de vídeo ou você está acessando por uma conexão não segura (HTTP). O Face ID exige uma conexão segura (HTTPS ou localhost) para funcionar.");
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: 480, height: 480 }
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        // Garante a reprodução do vídeo para evitar tela preta em alguns browsers do Windows
        await videoRef.current.play();
      }
      addDevLog('CAMERA_SUCCESS', "Câmera conectada e transmitindo!", 'success');
    } catch (err: any) {
      console.error("Erro ao iniciar câmera para Face ID:", err);
      let errMsg = "Não foi possível acessar a câmera. Verifique as permissões de vídeo.";
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        errMsg = "Permissão de câmera negada. Por favor, permita o acesso à câmera nas configurações do seu navegador para usar o Face ID.";
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        errMsg = "Nenhuma câmera foi encontrada no seu dispositivo.";
      } else if (err.message && (err.message.includes("conexão não segura") || err.message.includes("undefined"))) {
        errMsg = "Acesso à câmera bloqueado. O Face ID exige uma conexão segura (HTTPS ou localhost) para funcionar.";
      } else if (err.message) {
        errMsg = err.message;
      }
      
      addDevLog('CAMERA_ERROR', err.message || String(err), 'error');
      setFaceVerifyError(errMsg);
      setCameraActive(false);
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setFaceScanning(false);
  };

  const handleFaceLogin = async () => {
    if (!videoRef.current || !canvasRef.current) return;
    setFaceScanning(true);
    setFaceVerifyError('');
    setCapturedPhotoForLink(null);

    try {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const context = canvas.getContext('2d');
      if (context) {
        canvas.width = 480;
        canvas.height = 480;
        context.translate(480, 0);
        context.scale(-1, 1);
        context.drawImage(video, 0, 0, 480, 480);
        context.setTransform(1, 0, 0, 1, 0, 0);
      }

      const capPhotoBase64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];

      addDevLog('FACE_AUTH_FETCH_ALL', 'Buscando todas as biometrias cadastradas no banco de dados para identificação direta...', 'info');
      const { data: faceRecords, error: fetchError } = await supabase
        .from('face_auth')
        .select('*');

      if (fetchError || !faceRecords || faceRecords.length === 0) {
        addDevLog('FACE_AUTH_NOT_FOUND', 'Nenhuma biometria cadastrada no sistema.', 'error');
        setFaceVerifyError("Nenhuma biometria facial cadastrada no sistema.");
        setCapturedPhotoForLink(capPhotoBase64); // Salva para vínculo
        setFaceScanning(false);
        return;
      }

      addDevLog('GEMINI_FACE_COMPARE_PARALLEL', `Comparando contra ${faceRecords.length} assinatura(s) biométrica(s) em paralelo...`, 'info');
      
      const comparePromises = faceRecords.map(async (record) => {
        try {
          const res = await geminiService.compareFaces(capPhotoBase64, record.face_photo_base64);
          return { record, verified: res.verified, confidence: res.confidence };
        } catch (e) {
          console.error(`Erro ao comparar rosto com ${record.email}:`, e);
          return { record, verified: false, confidence: 0 };
        }
      });

      const compareResults = await Promise.all(comparePromises);
      
      // Encontra a melhor correspondência verificada com confiança >= 80
      const successfulMatch = compareResults
        .filter(res => res.verified && res.confidence >= 80)
        .sort((a, b) => b.confidence - a.confidence)[0];

      if (successfulMatch) {
        const faceRecord = successfulMatch.record;
        const matchedEmail = faceRecord.email;

        addDevLog('FACE_AUTH_SUCCESS', `Face ID Verificado para ${matchedEmail} com ${successfulMatch.confidence}% de certeza!`, 'success');
        stopCamera();
        setFaceIdActive(false);

        const decryptedPwd = decryptPassword(faceRecord.encrypted_password, matchedEmail.trim().toLowerCase());
        
        if (!decryptedPwd) {
           setErrorMsg("Erro de segurança ao decifrar a biometria cadastrada.");
           return;
        }

        setEmail(matchedEmail.trim().toLowerCase());
        setPassword(decryptedPwd);
        
        setIsLoading(true);
        setErrorMsg('');
        useChatStore.getState().clearStore();

        const { data: authResult, error: authError } = await supabase.rpc('check_login', {
          p_email: matchedEmail.trim().toLowerCase(),
          p_password: decryptedPwd
        });

        if (authError || !authResult) {
           const parsed = parseLoginError(authError, "Erro de sincronização de credenciais de Face ID.");
           setLoginError(parsed);
           setErrorMsg(parsed.message);
           setIsLoading(false);
           return;
        }

        let tenantData = null;
        let userRole = 'admin';
        let allowedInstances = null;
        let allowedCompanies = null;
        let userName = '';

        if (authResult.type === 'admin') {
           tenantData = authResult.user;
           userName = authResult.tenant_user?.full_name || authResult.user.name;
           userRole = 'admin';

           // Defesa contra empresas órfãs/duplicadas sem instância vinculada
           try {
              if (!tenantData.evolution_api_instance && matchedEmail) {
                 const { data: siblingCompanies } = await supabase
                    .from('companies')
                    .select('*')
                    .eq('email', matchedEmail.trim().toLowerCase())
                    .not('evolution_api_instance', 'is', null)
                    .order('created_at', { ascending: false })
                    .limit(1);

                 if (siblingCompanies && siblingCompanies.length > 0) {
                    tenantData = siblingCompanies[0];
                    userName = authResult.tenant_user?.full_name || siblingCompanies[0].name;
                 }
              }
           } catch (siblingErr) {
              console.warn("Erro ao verificar sibling companies no Face ID:", siblingErr);
           }
        } else if (authResult.type === 'agent') {
           tenantData = authResult.parent;
           userName = authResult.user.full_name;
           userRole = authResult.user.role;
           allowedInstances = authResult.user.allowed_instances || [];
           const rawComps = Array.isArray(authResult.user.allowed_companies)
             ? authResult.user.allowed_companies
             : [];
           allowedCompanies = rawComps.length > 0 ? rawComps : (tenantData?.id ? [tenantData.id] : []);
        }

        localStorage.setItem('keep_logged', 'true');
        const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
           email: matchedEmail.trim().toLowerCase(),
           password: decryptedPwd
        });

        if (signInError) {
           const parsed = parseLoginError(signInError, "Erro de sincronia de sessão do Face ID no Auth.");
           setLoginError(parsed);
           setErrorMsg(parsed.message);
           setIsLoading(false);
           return;
        }

        const cleanFaceEmail = matchedEmail.trim().toLowerCase();
        const storage = localStorage;
        storage.setItem('current_tenant_id', tenantData.id);
        storage.setItem('current_tenant_name', tenantData.name);
        storage.setItem('current_user_name', userName);
        storage.setItem('current_user_role', userRole);
        storage.setItem('current_user_email', cleanFaceEmail);
        const resolvedUid = authResult.tenant_user?.id || signInData?.user?.id || '';
        if (resolvedUid) {
           storage.setItem('current_user_id', resolvedUid);
        }
        storage.setItem('allowed_instances', JSON.stringify(allowedInstances || []));
        storage.setItem('allowed_companies', JSON.stringify(allowedCompanies || []));

        syncRemoteAccessStorageForCompany(tenantData, cleanFaceEmail);
        const rbacSession = persistLoginRbacFromCheckLogin(authResult, tenantData.id, { keepLogged: true });
        navigate(resolveDefaultLandingPath(rbacSession.permissions), { replace: true });
      } else {
        // Pega a melhor similaridade para fins de log
        const bestConfidence = compareResults.length > 0 ? Math.max(...compareResults.map(r => r.confidence)) : 0;
        addDevLog('FACE_AUTH_FAILED', `Nenhum rosto correspondente encontrado. Melhor similaridade foi de ${bestConfidence}%.`, 'error');
        
        setFaceVerifyError("Rosto não reconhecido. Aproxime mais da câmera e tente novamente.");
        setCapturedPhotoForLink(capPhotoBase64); // Salva a foto para habilitar o vínculo!
        setFaceScanning(false);
      }
    } catch (e: any) {
      console.error(e);
      addDevLog('FACE_AUTH_EXCEPTION', e.message || e, 'error');
      setFaceVerifyError("Erro temporário ao processar reconhecimento facial.");
      setFaceScanning(false);
    }
  };

  const handleRegisterFace = async () => {
    if (!videoRef.current || !canvasRef.current || !faceRegisterModal) return;
    setFaceScanning(true);
    setFaceVerifyError('');

    try {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const context = canvas.getContext('2d');
      if (context) {
        canvas.width = 480;
        canvas.height = 480;
        context.translate(480, 0);
        context.scale(-1, 1);
        context.drawImage(video, 0, 0, 480, 480);
        context.setTransform(1, 0, 0, 1, 0, 0);
      }

      const photoBase64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
      const encryptedPwd = encryptPassword(faceRegisterModal.pwdPlain, faceRegisterModal.email);

      addDevLog('REGISTER_FACE_SAVE', `Registrando biometria facial no banco para: ${faceRegisterModal.email}`, 'info');

      const { error: insertError } = await supabase.from('face_auth').upsert({
        email: faceRegisterModal.email,
        face_photo_base64: photoBase64,
        encrypted_password: encryptedPwd
      }, { onConflict: 'email' });

      if (insertError) {
        addDevLog('REGISTER_FACE_ERROR', insertError.message || JSON.stringify(insertError), 'error');
        setFaceVerifyError("Erro ao salvar biometria facial no banco de dados.");
        setFaceScanning(false);
        return;
      }

      addDevLog('REGISTER_FACE_SUCCESS', "Biometria cadastrada com absoluto sucesso!", 'success');
      stopCamera();
      setShowFaceSuccess(true);
      
      setTimeout(() => {
        setFaceRegisterModal(null);
        navigate('/chat', { replace: true });
      }, 2000);
    } catch (e: any) {
      console.error(e);
      setFaceVerifyError("Falha ao registrar biometria facial.");
      setFaceScanning(false);
    }
  };

  const handleLinkFaceAndLogin = async () => {
    if (!faceLinkEmail.trim() || !faceLinkPassword.trim() || !capturedPhotoForLink) return;
    setFaceScanning(true);
    setFaceVerifyError('');

    try {
      addDevLog('LINK_FACE_INIT', `Iniciando login de vínculo para: ${faceLinkEmail.trim()}`, 'info');

      // 1. Valida as credenciais via procedure segura
      const { data: authResult, error: authError } = await supabase.rpc('check_login', {
        p_email: faceLinkEmail.trim().toLowerCase(),
        p_password: faceLinkPassword.trim()
      });

      if (authError || !authResult) {
        addDevLog('LINK_FACE_AUTH_ERROR', authError?.message || 'Credenciais inválidas no banco de dados para vínculo.', 'error');
        const parsed = parseLoginError(authError, "E-mail ou senha inválidos.");
        setFaceVerifyError(parsed.message);
        setFaceScanning(false);
        return;
      }

      addDevLog('LINK_FACE_AUTH_SUCCESS', 'Credenciais confirmadas! Salvando biometria facial...', 'success');

      // 2. Criptografa a senha e salva a foto no Supabase
      const encryptedPwd = encryptPassword(faceLinkPassword.trim(), faceLinkEmail.trim().toLowerCase());
      
      const { error: insertError } = await supabase.from('face_auth').upsert({
        email: faceLinkEmail.trim().toLowerCase(),
        face_photo_base64: capturedPhotoForLink,
        encrypted_password: encryptedPwd
      }, { onConflict: 'email' });

      if (insertError) {
        addDevLog('LINK_FACE_SAVE_ERROR', insertError.message || JSON.stringify(insertError), 'error');
        const parsed = parseLoginError(insertError, "Erro ao salvar biometria facial na sua conta.");
        setFaceVerifyError(parsed.message);
        setFaceScanning(false);
        return;
      }

      addDevLog('LINK_FACE_SAVE_SUCCESS', 'Biometria vinculada com absoluto sucesso!', 'success');

      // 3. Efetua a autenticação oficial no Supabase Auth
      localStorage.setItem('keep_logged', 'true');
      const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
         email: faceLinkEmail.trim().toLowerCase(),
         password: faceLinkPassword.trim()
      });

      if (signInError) {
         addDevLog('LINK_SUPABASE_AUTH_ERROR', signInError.message, 'error');
         const parsed = parseLoginError(signInError, "Erro de sincronia de sessão corporativa.");
         setFaceVerifyError(parsed.message);
         setFaceScanning(false);
         return;
      }

      // 4. Salva a sessão localmente
      let tenantData = null;
      let userRole = 'admin';
      let allowedInstances = null;
      let allowedCompanies = null;
      let userName = '';

      if (authResult.type === 'admin') {
         tenantData = authResult.user;
         userName = authResult.tenant_user?.full_name || authResult.user.name;
         userRole = 'admin';

         // Defesa contra empresas órfãs/duplicadas sem instância vinculada
         try {
            if (!tenantData.evolution_api_instance && faceLinkEmail) {
               const { data: siblingCompanies } = await supabase
                  .from('companies')
                  .select('*')
                  .eq('email', faceLinkEmail.trim().toLowerCase())
                  .not('evolution_api_instance', 'is', null)
                  .order('created_at', { ascending: false })
                  .limit(1);

               if (siblingCompanies && siblingCompanies.length > 0) {
                  tenantData = siblingCompanies[0];
                  userName = authResult.tenant_user?.full_name || siblingCompanies[0].name;
               }
            }
         } catch (siblingErr) {
            console.warn("Erro ao verificar sibling companies no Link Face:", siblingErr);
         }
      } else if (authResult.type === 'agent') {
         tenantData = authResult.parent;
         userName = authResult.user.full_name;
         userRole = authResult.user.role;
         allowedInstances = authResult.user.allowed_instances || [];
         const rawComps = Array.isArray(authResult.user.allowed_companies)
           ? authResult.user.allowed_companies
           : [];
         allowedCompanies = rawComps.length > 0 ? rawComps : (tenantData?.id ? [tenantData.id] : []);
      }

      stopCamera();
      setShowFaceSuccess(true);

      const cleanLinkEmail = faceLinkEmail.trim().toLowerCase();
      const storage = localStorage;
      storage.setItem('current_tenant_id', tenantData.id);
      storage.setItem('current_tenant_name', tenantData.name);
      storage.setItem('current_user_name', userName);
      storage.setItem('current_user_role', userRole);
      storage.setItem('current_user_email', cleanLinkEmail);
      const resolvedUid = authResult.tenant_user?.id || signInData?.user?.id || '';
      if (resolvedUid) {
         storage.setItem('current_user_id', resolvedUid);
      }
      storage.setItem('allowed_instances', JSON.stringify(allowedInstances || []));
      storage.setItem('allowed_companies', JSON.stringify(allowedCompanies || []));

      syncRemoteAccessStorageForCompany(tenantData, cleanLinkEmail);
      const rbacSession = persistLoginRbacFromCheckLogin(authResult, tenantData.id, { keepLogged: true });
      const targetPath = resolveDefaultLandingPath(rbacSession.permissions);

      setTimeout(() => {
        setFaceIdActive(false);
        setFaceLinkingStep(false);
        setCapturedPhotoForLink(null);
        setShowFaceSuccess(false);
        navigate(targetPath, { replace: true });
      }, 2000);

    } catch (e: any) {
      console.error(e);
      setFaceVerifyError("Falha temporária ao vincular Face ID.");
      setFaceScanning(false);
    }
  };

  const navigate = useNavigate();

  const clearStoredClientSessionKeys = () => {
    for (const store of [localStorage, sessionStorage]) {
      store.removeItem('current_tenant_id');
      store.removeItem('current_tenant_name');
      store.removeItem('current_user_name');
      store.removeItem('current_user_role');
      store.removeItem('current_user_email');
      store.removeItem('current_user_id');
      store.removeItem('allowed_instances');
      store.removeItem('allowed_companies');
    }
  };

  const finalizeGoogleAuthorizedSession = (
    authRes: GoogleAuthResolutionResult,
    verifiedIdentity: VerifiedGoogleOAuthIdentity
  ) => {
    if (!authRes.authorized || !authRes.activeTenantId || !authRes.company) return;

    useChatStore.getState().clearStore();
    clearStoredClientSessionKeys();

    const activeCompany = authRes.company as Record<string, any>;
    const tenantId = authRes.activeTenantId;
    const tenantName = String(activeCompany.name || activeCompany.trade_name || 'Empresa');
    const resolvedUserName = String(authRes.userName || verifiedIdentity.fullName || authRes.userEmail);
    const resolvedRole = String(authRes.effectiveRole || authRes.rbacContext?.legacyRoleNormalized || 'agent');
    const resolvedEmail = normalizeEmail(authRes.userEmail || verifiedIdentity.email);
    const tenantUserId =
      (authRes.tenantUser && typeof authRes.tenantUser.id === 'string' && authRes.tenantUser.id) ||
      verifiedIdentity.authUserId ||
      '';
    const resolvedAllowedCompanies =
      authRes.allowedCompanies && authRes.allowedCompanies.length > 0
        ? authRes.allowedCompanies
        : [tenantId];
    const resolvedAllowedInstances = authRes.allowedInstances || [];

    localStorage.setItem('keep_logged', 'true');
    localStorage.setItem('current_tenant_id', tenantId);
    localStorage.setItem('current_tenant_name', tenantName);
    localStorage.setItem('current_user_name', resolvedUserName);
    localStorage.setItem('current_user_role', resolvedRole);
    localStorage.setItem('current_user_email', resolvedEmail);
    if (tenantUserId) {
      localStorage.setItem('current_user_id', tenantUserId);
    }
    localStorage.setItem('allowed_instances', JSON.stringify(resolvedAllowedInstances));
    localStorage.setItem('allowed_companies', JSON.stringify(resolvedAllowedCompanies));

    const persistedRbac = persistActiveRbacSession({
      tenantId,
      tenantUserId: tenantUserId || null,
      userEmail: resolvedEmail,
      userName: resolvedUserName,
      googleEmail: normalizeEmail(verifiedIdentity.email),
      rbacProfileId: authRes.rbacContext?.profileId || authRes.rbacProfile?.id || null,
      rbacProfileUuid: authRes.rbacProfile?.dbId || null,
      rbacProfileName: authRes.rbacContext?.profileName || authRes.rbacProfile?.name || null,
      rbacBadgeColor: authRes.rbacContext?.badgeColor || authRes.rbacProfile?.badgeColor || null,
      isSystemProfile: authRes.rbacContext?.isSystemProfile,
      isMasterAdmin: authRes.isMasterAdmin,
      isCompanyOwner: authRes.isCompanyOwner,
      legacyRole: resolvedRole,
      permissions: authRes.permissions,
      keepLogged: true
    });

    syncRemoteAccessStorageForCompany(activeCompany, resolvedEmail);

    const landingPath =
      authRes.defaultLandingPath || resolveDefaultLandingPath(persistedRbac.permissions);
    setAuthorizedCompanyPicker({
      open: false,
      verifiedIdentity: null,
      companies: [],
      primaryResult: null,
      loadingTenantId: null
    });
    setIsLoading(false);
    navigate(landingPath, { replace: true });
  };

  const resolveAndCompleteVerifiedGoogleAuth = async (
    verifiedIdentity: VerifiedGoogleOAuthIdentity,
    options?: {
      targetTenantId?: string | null;
      accessToken?: string | null;
      refreshToken?: string | null;
      skipMultiCompanyPicker?: boolean;
    }
  ) => {
    setIsLoading(true);
    setErrorMsg('');
    setLoginError(null);

    try {
      const authRes = await authenticateWithVerifiedGoogle({
        email: verifiedIdentity.email,
        googleSub: verifiedIdentity.googleSub,
        fullName: verifiedIdentity.fullName,
        avatarUrl: verifiedIdentity.avatarUrl,
        targetTenantId: options?.targetTenantId ?? null,
        routePath: typeof window !== 'undefined' ? window.location.pathname : '/login',
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        persistSession: false,
        keepLogged: true
      });

      if (!authRes.authorized) {
        await supabase.auth.signOut().catch(() => {});
        clearLegacyGlobalRemoteStorage(localStorage);
        useXPointRemoteStore.getState().resetForTenantChange(null);
        setIsLoading(false);

        if (authRes.code === 'USER_INACTIVE') {
          const msg = 'Seu acesso corporativo foi suspenso pelo administrador da empresa.';
          setErrorMsg(msg);
          setLoginError(parseLoginError({ message: msg }, msg));
          return;
        }

        if (authRes.code === 'COMPANY_SUSPENDED') {
          const msg =
            authRes.error || 'Acesso bloqueado: empresa suspensa ou indisponível. Contate o suporte.';
          setErrorMsg(msg);
          setLoginError(parseLoginError({ message: msg }, msg));
          return;
        }

        // EMAIL_NOT_AUTHORIZED: Abre modal seguro para vincular esta Conta Google já verificada (read-only) a uma credencial corporativa existente
        setGoogleLinkModal({
          open: true,
          verifiedIdentity,
          email: verifiedIdentity.email,
          name: verifiedIdentity.fullName || verifiedIdentity.email.split('@')[0],
          authUserId: verifiedIdentity.authUserId,
          linkEmail: '',
          linkPass: '',
          showPass: false,
          error: '',
          loading: false
        });
        return;
      }

      if (options?.accessToken && options?.refreshToken) {
        await supabase.auth
          .setSession({
            access_token: options.accessToken,
            refresh_token: options.refreshToken
          })
          .catch(() => {});
      }

      if (
        authRes.authorizedCompanies.length > 1 &&
        !options?.targetTenantId &&
        !options?.skipMultiCompanyPicker
      ) {
        setIsLoading(false);
        setAuthorizedCompanyPicker({
          open: true,
          verifiedIdentity,
          companies: authRes.authorizedCompanies,
          primaryResult: authRes,
          loadingTenantId: null
        });
        return;
      }

      finalizeGoogleAuthorizedSession(authRes, verifiedIdentity);
    } catch (err: any) {
      console.error('Erro ao resolver sessão Google:', err);
      setIsLoading(false);
      const msg = err?.message || 'Falha ao validar sua Conta Google junto ao servidor.';
      setErrorMsg(msg);
      setLoginError(parseLoginError(err, msg));
    }
  };

  const handleSelectAuthorizedGoogleCompany = async (chosenCompanyId: string) => {
    const picker = authorizedCompanyPicker;
    if (!picker.verifiedIdentity) return;

    if (picker.primaryResult && picker.primaryResult.activeTenantId === chosenCompanyId) {
      finalizeGoogleAuthorizedSession(picker.primaryResult, picker.verifiedIdentity);
      return;
    }

    setAuthorizedCompanyPicker(prev => ({ ...prev, loadingTenantId: chosenCompanyId }));
    await resolveAndCompleteVerifiedGoogleAuth(picker.verifiedIdentity, {
      targetTenantId: chosenCompanyId,
      skipMultiCompanyPicker: true
    });
  };

  // 1-Click Google OAuth: DEVE abrir window.open SINCRONAMENTE na pilha do clique (zero await antes de startTenantGoogleOAuth!)
  const handleGoogleLogin = () => {
    const currentLoginPath =
      typeof window !== 'undefined' && window.location.pathname === '/login' ? '/login' : '/';
    const oauthPromise = startTenantGoogleOAuth({
      mode: 'login',
      returnPath: currentLoginPath
    });

    setIsLoading(true);
    setErrorMsg('');
    setLoginError(null);

    oauthPromise
      .then(async (callbackPayload) => {
        if (!callbackPayload) {
          // Modo same-tab redirect em mobile/PWA: a navegação já foi disparada
          return;
        }
        const verifiedIdentity = await verifyGoogleOAuthIdentity(callbackPayload.accessToken);
        await resolveAndCompleteVerifiedGoogleAuth(verifiedIdentity, {
          accessToken: callbackPayload.accessToken,
          refreshToken: callbackPayload.refreshToken
        });
      })
      .catch((err: any) => {
        console.warn('Google OAuth popup encerrado ou falhou:', err);
        setIsLoading(false);
        const msg = String(err?.message || '');
        if (msg && !/fechada antes de concluir/i.test(msg)) {
          setErrorMsg(msg);
          setLoginError(parseLoginError(err, msg));
        }
      });
  };

  // Vincula a Conta Google já verificada (read-only) a um usuário corporativo autenticado por senha
  const handleLinkGoogleToCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!googleLinkModal.linkEmail.trim() || !googleLinkModal.linkPass.trim() || !googleLinkModal.verifiedIdentity) {
      return;
    }

    setGoogleLinkModal(prev => ({ ...prev, loading: true, error: '' }));
    try {
      const verifiedIdentity = googleLinkModal.verifiedIdentity;
      const { data: authResult, error: authError } = await supabase.rpc('check_login', {
        p_email: googleLinkModal.linkEmail.trim().toLowerCase(),
        p_password: googleLinkModal.linkPass.trim()
      });

      if (authError || !authResult) {
        const customErr =
          authError?.code === 'P0001'
            ? authError.message
            : 'Credencial corporativa ou senha incorretas para autorizar o vínculo.';
        setGoogleLinkModal(prev => ({
          ...prev,
          loading: false,
          error: customErr
        }));
        return;
      }

      let boundTenantId: string | null = null;

      if (authResult.type === 'admin') {
        const comp = authResult.user;
        boundTenantId = String(comp.id);
        const currentSettings = comp.settings && typeof comp.settings === 'object' ? comp.settings : {};
        const updatedSettings = {
          ...currentSettings,
          google_email: verifiedIdentity.email
        };

        const { error: compUpdErr } = await masterSupabase
          .from('companies')
          .update({ settings: updatedSettings })
          .eq('id', comp.id);
        if (compUpdErr) throw compUpdErr;

        if (authResult.tenant_user?.id) {
          await linkGoogleToTenantUser(
            boundTenantId,
            String(authResult.tenant_user.id),
            {
              email: verifiedIdentity.email,
              googleSub: verifiedIdentity.googleSub,
              avatarUrl: verifiedIdentity.avatarUrl,
              fullName: verifiedIdentity.fullName
            },
            {
              tenantUserId: String(authResult.tenant_user.id),
              name: String(authResult.tenant_user.full_name || comp.name),
              email: String(comp.email || verifiedIdentity.email),
              role: 'admin'
            }
          );
        } else {
          await logSecurityAuditEvent(boundTenantId, {
            eventCategory: 'auth',
            eventAction: 'google_account_linked',
            severity: 'info',
            actor: {
              name: String(comp.name || verifiedIdentity.email),
              email: String(comp.email || verifiedIdentity.email),
              role: 'admin'
            },
            targetEntityType: 'company',
            targetEntityId: boundTenantId,
            targetLabel: String(comp.name || boundTenantId),
            summaryPtBr: `Conta Google "${verifiedIdentity.email}" vinculada ao administrador proprietário de "${comp.name}".`,
            authMethod: 'google'
          });
        }
      } else if (authResult.type === 'agent') {
        const agent = authResult.user;
        const parentComp = authResult.parent;
        boundTenantId = String(parentComp?.id || agent.tenant_id);

        await linkGoogleToTenantUser(
          boundTenantId,
          String(agent.id),
          {
            email: verifiedIdentity.email,
            googleSub: verifiedIdentity.googleSub,
            avatarUrl: verifiedIdentity.avatarUrl,
            fullName: verifiedIdentity.fullName
          },
          {
            tenantUserId: String(agent.id),
            name: String(agent.full_name || verifiedIdentity.email),
            email: String(agent.email || verifiedIdentity.email),
            role: String(agent.role || 'agent')
          }
        );
      }

      setGoogleLinkModal(prev => ({ ...prev, open: false, loading: false, linkPass: '' }));
      await resolveAndCompleteVerifiedGoogleAuth(verifiedIdentity, {
        targetTenantId: boundTenantId,
        skipMultiCompanyPicker: Boolean(boundTenantId)
      });
    } catch (err: any) {
      console.error('Erro ao vincular Conta Google:', err);
      setGoogleLinkModal(prev => ({
        ...prev,
        loading: false,
        error: err?.message || 'Erro inesperado ao vincular Conta Google.'
      }));
    }
  };

  // Processa callbacks 1-Clique do Google OAuth (popup e same-tab) e redireciona sessões já autenticadas
  useEffect(() => {
    let cancelled = false;

    const checkAuthAndOAuthReturn = async () => {
      // 1. PRIORIDADE MÁXIMA: Consumir callback do Google OAuth (garante relay e window.close() imediato em popup!)
      if (isTenantGoogleOAuthCallbackLocation()) {
        const consumed = await consumeTenantGoogleOAuthCallback();
        if (consumed.handledInPopup) {
          return;
        }
        if (consumed.error) {
          if (!cancelled) {
            setIsLoading(false);
            setErrorMsg(consumed.error);
            setLoginError(parseLoginError({ message: consumed.error }, consumed.error));
          }
          return;
        }
        if (consumed.payload?.accessToken) {
          if (
            (consumed.payload.mode === 'link_self' || consumed.payload.mode === 'link_user') &&
            consumed.payload.returnPath &&
            consumed.payload.returnPath !== '/' &&
            consumed.payload.returnPath !== '/login'
          ) {
            // Caso o Supabase tenha redirecionado same-tab de vínculo para a raiz Site URL, conclui o vínculo se targetUserId/tenantId existirem
            if (consumed.payload.tenantId && consumed.payload.targetUserId) {
              try {
                const verified = await verifyGoogleOAuthIdentity(consumed.payload.accessToken);
                await linkGoogleToTenantUser(consumed.payload.tenantId, consumed.payload.targetUserId, {
                  email: verified.email,
                  googleSub: verified.googleSub,
                  avatarUrl: verified.avatarUrl,
                  fullName: verified.fullName
                });
              } catch (linkErr) {
                console.warn('Falha ao concluir vínculo Google em redirect raiz:', linkErr);
              }
            }
            navigate(consumed.payload.returnPath, { replace: true });
            return;
          }

          try {
            if (!cancelled) setIsLoading(true);
            const verifiedIdentity = await verifyGoogleOAuthIdentity(consumed.payload.accessToken);
            if (!cancelled) {
              await resolveAndCompleteVerifiedGoogleAuth(verifiedIdentity, {
                accessToken: consumed.payload.accessToken,
                refreshToken: consumed.payload.refreshToken
              });
            }
          } catch (verifyErr: any) {
            if (!cancelled) {
              setIsLoading(false);
              const msg = verifyErr?.message || 'Não foi possível validar o token da Conta Google.';
              setErrorMsg(msg);
              setLoginError(parseLoginError(verifyErr, msg));
            }
          }
          return;
        }
      }

      // 2. Se já existe sessão corporativa ativa neste navegador, redireciona para a rota inicial permitida pelo perfil RBAC
      const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      const tenantName = localStorage.getItem('current_tenant_name') || sessionStorage.getItem('current_tenant_name');

      if (tenantId && tenantId !== 'undefined' && tenantName && tenantName !== 'undefined') {
        const activeRbac = readActiveRbacSession();
        const landing = activeRbac ? resolveDefaultLandingPath(activeRbac.permissions) : '/chat';
        const searchStr = window.location.search || '';
        navigate(`${landing}${searchStr}`, { replace: true });
        return;
      } else if (tenantId) {
        localStorage.removeItem('current_tenant_id');
        sessionStorage.removeItem('current_tenant_id');
      }

      // 3. Fallback seguro caso o Supabase Auth tenha retornado uma sessão Google ativa sem parâmetros tenant_oauth (ZERO allComps[0]!)
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const appProvider = String(session?.user?.app_metadata?.provider || '').toLowerCase();
        const hasGoogleIdentity = Array.isArray(session?.user?.identities) &&
          session!.user.identities!.some((id) => String(id?.provider || '').toLowerCase() === 'google');

        if (session?.access_token && (appProvider === 'google' || hasGoogleIdentity)) {
          if (!cancelled) setIsLoading(true);
          const verifiedIdentity = await verifyGoogleOAuthIdentity(session.access_token, {
            authClient: supabase
          });
          if (!cancelled) {
            await resolveAndCompleteVerifiedGoogleAuth(verifiedIdentity, {
              accessToken: session.access_token,
              refreshToken: session.refresh_token
            });
          }
        }
      } catch (err) {
        console.warn('Erro ao inspecionar sessão OAuth de retorno:', err);
        if (!cancelled) setIsLoading(false);
      }
    };

    checkAuthAndOAuthReturn();
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  // Controle reativo robusto para iniciar/parar a câmera baseado no estado ativo do modal
  useEffect(() => {
    if (cameraActive) {
      startCamera();
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [cameraActive]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if(!email.trim() || !password.trim()) return;

    setIsLoading(true);
    setErrorMsg('');
    setLoginError(null);
    setDevLogs([]); // Limpa logs anteriores
    useChatStore.getState().clearStore(); // Limpa store global antes do login

    try {
      addDevLog('INIT', `Iniciando login flow para: ${email.trim()}`, 'info');

      let tenantData = null;
      let userRole = 'admin';
      let allowedInstances = null;
      let allowedCompanies = null;
      let userName = '';

      // Tenta fazer o login usando a procedure segura (bypassa o RLS de companies)
      addDevLog('AUTH_RPC_START', 'Invocando procedure segura de login (check_login)...', 'info');
      const { data: authResult, error: authError } = await supabase.rpc('check_login', {
        p_email: email.trim().toLowerCase(),
        p_password: password.trim()
      });

      if (authError) {
         addDevLog('AUTH_RPC_ERROR', authError.message || JSON.stringify(authError), 'error');
         const parsed = parseLoginError(authError, 'Erro interno no servidor ao validar credenciais.');
         setLoginError(parsed);
         setErrorMsg(parsed.message);
         setIsLoading(false);
         return;
      }

      if (!authResult) {
         addDevLog('AUTH_RPC_NOT_FOUND', 'Nenhuma credencial válida encontrada no banco.', 'error');
         const parsed = parseLoginError({ message: 'E-mail ou senha inválidos.' });
         setLoginError(parsed);
         setErrorMsg(parsed.message);
         setIsLoading(false);
         return;
      }

      addDevLog('AUTH_RPC_SUCCESS', `Login bem-sucedido via RPC. Tipo: ${authResult.type}`, 'success');

      if (authResult.type === 'admin') {
         tenantData = authResult.user;
         userName = authResult.tenant_user?.full_name || authResult.user.name;
         userRole = 'admin';

         // Defesa contra empresas órfãs/duplicadas sem instância vinculada
         try {
            if (!tenantData.evolution_api_instance && email) {
               const { data: siblingCompanies } = await supabase
                  .from('companies')
                  .select('*')
                  .eq('email', email.trim().toLowerCase())
                  .not('evolution_api_instance', 'is', null)
                  .order('created_at', { ascending: false })
                  .limit(1);

               if (siblingCompanies && siblingCompanies.length > 0) {
                  addDevLog('AUTH_FALLBACK_SIBLING', `Adotando empresa legítima com instância vinculada: ${siblingCompanies[0].name} (${siblingCompanies[0].id})`, 'info');
                  tenantData = siblingCompanies[0];
                  userName = authResult.tenant_user?.full_name || siblingCompanies[0].name;
               }
            }
         } catch (siblingErr) {
            console.warn("Erro ao verificar sibling companies:", siblingErr);
         }
      } else if (authResult.type === 'agent') {
         if (!authResult.parent) {
            addDevLog('FETCH_PARENT_COMPANY_NOT_FOUND', 'Empresa matriz não encontrada para o agente.', 'error');
            const parsed = parseLoginError({ message: 'Configuração inválida. A empresa matriz foi excluída ou desativada.' });
            setLoginError(parsed);
            setErrorMsg(parsed.message);
            setIsLoading(false);
            return;
         }
         tenantData = authResult.parent;
         userName = authResult.user.full_name;
         userRole = authResult.user.role;
         allowedInstances = authResult.user.allowed_instances || [];
         const rawAllowedComps = Array.isArray(authResult.user.allowed_companies)
           ? authResult.user.allowed_companies
           : [];
         allowedCompanies =
           rawAllowedComps.length > 0
             ? rawAllowedComps
             : tenantData?.id
               ? [tenantData.id]
               : [];
         
         if (allowedCompanies.length === 0) {
            addDevLog('NO_ALLOWED_COMPANIES', 'Agente não tem empresas permitidas.', 'error');
            const parsed = parseLoginError({ message: 'Você não tem acesso a nenhuma empresa. Contate o administrador.' });
            setLoginError(parsed);
            setErrorMsg(parsed.message);
            setIsLoading(false);
            return;
         }

         if (!allowedCompanies.includes(tenantData.id)) {
            // Se a empresa principal (matriz) não estiver nas permitidas, pega a primeira permitida.
            try {
              const { data: comp } = await supabase
                .from('companies')
                .select('id, name, status, evolution_api_instance')
                .eq('id', allowedCompanies[0])
                .maybeSingle();
              if (comp && comp.name) {
                tenantData = comp;
              } else {
                tenantData = { id: allowedCompanies[0], name: tenantData.name || 'Empresa Autorizada' };
              }
            } catch (_) {
              tenantData = { id: allowedCompanies[0], name: tenantData.name || 'Empresa Autorizada' };
            }
         }
         if (!tenantData.name || tenantData.name === "Carregando...") {
            tenantData.name = "Empresa Autorizada";
         }
      }

      if (tenantData.status === 'suspended') {
        addDevLog('LOGIN_VALIDATION_FAILED', 'Acesso bloqueado: Status da empresa é suspended.', 'error');
        const parsed = parseLoginError({ message: 'Acesso bloqueado. Status da empresa suspenso. Contate o administrador.' });
        setLoginError(parsed);
        setErrorMsg(parsed.message);
        setIsLoading(false);
        return;
      }
      
      addDevLog('SUPABASE_AUTH_START', 'Iniciando sessão real no Supabase Auth...', 'info');
      localStorage.setItem('keep_logged', keepLogged ? 'true' : 'false');
      const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
         email: email.trim().toLowerCase(),
         password: password.trim()
      });

      if (signInError) {
         addDevLog('SUPABASE_AUTH_ERROR', signInError.message, 'error');
         const parsed = parseLoginError(signInError, 'Erro de sincronia de sessão. Senha pode estar incorreta no Auth. Contate o suporte.');
         setLoginError(parsed);
         setErrorMsg(parsed.message);
         setIsLoading(false);
         return;
      }

      addDevLog('LOGIN_SUCCESS', 'Processo de login concluído com sucesso. Redirecionando para o painel...', 'success');


      // Limpa dados antigos para evitar conflitos entre local e session storage
      localStorage.removeItem('current_tenant_id');
      localStorage.removeItem('current_tenant_name');
      localStorage.removeItem('current_user_name');
      localStorage.removeItem('current_user_role');
      localStorage.removeItem('allowed_instances');
      localStorage.removeItem('allowed_companies');
      localStorage.removeItem('current_user_id');
      
      sessionStorage.removeItem('current_tenant_id');
      sessionStorage.removeItem('current_tenant_name');
      sessionStorage.removeItem('current_user_name');
      sessionStorage.removeItem('current_user_role');
      sessionStorage.removeItem('allowed_instances');
      sessionStorage.removeItem('allowed_companies');
      sessionStorage.removeItem('current_user_id');

      const cleanLoginEmail = normalizeEmail(email);
      const storage = keepLogged ? localStorage : sessionStorage;
      storage.setItem('current_tenant_id', tenantData.id);
      storage.setItem('current_tenant_name', tenantData.name);
      storage.setItem('current_user_name', userName);
      storage.setItem('current_user_role', userRole);
      storage.setItem('current_user_email', cleanLoginEmail);
      const resolvedTenantUserId = authResult.tenant_user?.id || signInData?.user?.id || '';
      if (resolvedTenantUserId) {
         storage.setItem('current_user_id', resolvedTenantUserId);
      }

      // Sincroniza e-mail autenticado estritamente no escopo da empresa ativa (quando habilitada para Acesso Remoto)
      syncRemoteAccessStorageForCompany(tenantData, cleanLoginEmail);
      
      // RBAC Global: Salva as instâncias, empresas permitidas e matriz de permissões RBAC
      storage.setItem('allowed_instances', JSON.stringify(allowedInstances || []));
      storage.setItem('allowed_companies', JSON.stringify(allowedCompanies || []));

      const rbacSession = persistLoginRbacFromCheckLogin(authResult, tenantData.id, { keepLogged });
      const landingPath = resolveDefaultLandingPath(rbacSession.permissions);

      addDevLog('LOGIN_SUCCESS_FINAL', `Processo de login concluído com sucesso (${rbacSession.rbacProfileName}). Redirecionando para ${landingPath}...`, 'success');
      navigate(landingPath, { replace: true });
    } catch (err: any) {
      addDevLog('UNHANDLED_EXCEPTION', err, 'error');
      console.error(err);
      const parsed = parseLoginError(err, 'Erro de conexão com o banco de dados.');
      setLoginError(parsed);
      setErrorMsg(parsed.message);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className={`${LOGIN_SCROLL_OUTER_CLASS} bg-[#f0f2f5] dark:bg-[#111b21] font-sans`}>
      <div className={`${LOGIN_SCROLL_INNER_CLASS} px-4 pt-16 pb-10 sm:px-6 sm:py-10 lg:p-8`}>
        <div className="absolute top-4 right-4 sm:top-6 sm:right-6 z-10">
           <ThemeToggle />
        </div>
        <div className="w-full max-w-sm p-6 sm:p-8 bg-white dark:bg-[#202c33] rounded-3xl shadow-xl animate-in slide-in-from-bottom-4 fade-in duration-500">
        <div className="flex flex-col items-center mb-6">
          <img src="/pwa-192x192.png" alt="Logo" className="w-16 h-16 object-contain rounded-2xl shadow-sm mb-4" />
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold uppercase tracking-wider mb-2">
            <ShieldCheck size={12} />
            Lista de E-mails Liberados
          </div>
          <h1 className="text-2xl font-bold text-[#111b21] dark:text-[#e9edef]">Workspace Login</h1>
          <p className="text-[#54656f] dark:text-[#8696a0] text-xs mt-1 text-center font-medium">
            Acesso exclusivo para contas autorizadas na Lista de E-mails Liberados.
          </p>
        </div>

        {/* Botão Principal de Login com o Google (Obrigatório / Recomendado) */}
        <div className="space-y-2.5 mb-5">
          <button 
            type="button"
            onClick={handleGoogleLogin}
            disabled={isLoading}
            className="w-full bg-white dark:bg-[#182229] hover:bg-gray-50 dark:hover:bg-[#2a3942] text-gray-800 dark:text-[#e9edef] font-bold py-3.5 px-4 rounded-xl border-2 border-blue-500/30 dark:border-cyan-500/30 hover:border-blue-500 dark:hover:border-cyan-400 transition-all hover:-translate-y-0.5 flex items-center justify-center gap-3 shadow-md hover:shadow-lg active:scale-[0.99] disabled:opacity-50"
          >
            <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
            </svg>
            <span>Entrar com Conta Google</span>
          </button>

          {/* Botão Oficial Face ID */}
          <button 
            type="button"
            onClick={() => {
              setFaceIdActive(true);
              setFaceEmailStep(false);
              setCameraActive(true);
              setFaceVerifyError('');
              setFaceLinkingStep(false);
              setCapturedPhotoForLink(null);
            }}
            className="w-full bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-600 dark:text-emerald-400 font-semibold py-2.5 px-4 rounded-xl border border-emerald-500/20 hover:border-emerald-500/30 transition-all hover:-translate-y-0.5 flex items-center justify-center gap-2 text-sm"
          >
            <Camera size={16} className="text-emerald-500" />
            Entrar com Face ID
          </button>
        </div>

        <div className="flex items-center my-4">
          <div className="flex-grow border-t border-gray-200 dark:border-white/10"></div>
          <span className="mx-3 text-[11px] font-semibold text-[#8696a0] uppercase tracking-wider">ou credencial autorizada</span>
          <div className="flex-grow border-t border-gray-200 dark:border-white/10"></div>
        </div>

        <form onSubmit={handleLogin} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider ml-1">E-mail Liberado</label>
            <input 
              type="email" 
              value={email}
              onChange={e => setEmail(e.target.value)}
              className="w-full bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent rounded-xl px-4 py-3 text-[#111b21] dark:text-white placeholder:text-[#8696a0] outline-none focus:border-blue-500 focus:bg-white dark:focus:bg-[#202c33] transition-all"
              placeholder="exemplo@suaempresa.com"
              required
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#54656f] uppercase tracking-wider ml-1">Senha de Acesso</label>
            <div className="relative">
              <input 
                type={showPassword ? "text" : "password"} 
                value={password}
                onChange={e => setPassword(e.target.value)}
                className="w-full bg-[#f0f2f5] dark:bg-[#111b21] border border-transparent rounded-xl px-4 py-3 pr-12 text-[#111b21] dark:text-white placeholder:text-[#8696a0] outline-none focus:border-blue-500 focus:bg-white dark:focus:bg-[#202c33] transition-all"
                placeholder="••••••••"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-[#8696a0] hover:text-[#54656f] dark:hover:text-[#e9edef] transition-colors rounded-lg focus:outline-none"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 mt-2">
            <input 
              type="checkbox" 
              id="keepLogged" 
              checked={keepLogged}
              onChange={(e) => setKeepLogged(e.target.checked)}
              className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 bg-[#f0f2f5] dark:bg-[#111b21] dark:border-[#2a3942] cursor-pointer"
            />
            <label htmlFor="keepLogged" className="text-sm font-medium text-[#54656f] dark:text-[#8696a0] select-none cursor-pointer">
              Manter-me conectado
            </label>
          </div>

          <button 
            type="submit"
            disabled={isLoading}
            className="w-full mt-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 px-4 rounded-xl shadow-lg shadow-blue-500/30 transition-all hover:-translate-y-0.5 flex items-center justify-center gap-2 disabled:opacity-70 disabled:hover:translate-y-0"
          >
            {isLoading ? <Loader2 size={18} className="animate-spin" /> : <>Acessar Chat <ArrowRight size={18} /></>}
          </button>
          
          {/* Card de Alerta Rico com Diagnóstico Real do Erro */}
          <LoginErrorAlert
            error={loginError}
            onClear={() => {
              setLoginError(null);
              setErrorMsg('');
            }}
            onOpenDiagnostics={() => setInfraModalOpen(true)}
          />

          {/* Botão de Diagnóstico de Servidores (Status da Nuvem) */}
          <div className="pt-2 text-center">
            <button
              type="button"
              onClick={() => setInfraModalOpen(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-500 hover:text-blue-600 dark:text-gray-400 dark:hover:text-blue-400 transition-colors py-1.5 px-3 rounded-xl hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
            >
              <Activity size={14} className="text-blue-500 shrink-0" />
              <span>Diagnóstico de Servidores (Status da Nuvem)</span>
            </button>
          </div>
        </form>
      </div>

      {/* Antigravity Dev Logger UI (Premium Glassmorphism) */}
      {devLogs.length > 0 && (
        <div className="w-full max-w-4xl mt-8 bg-black/80 backdrop-blur-2xl border border-white/10 rounded-3xl shadow-2xl overflow-hidden animate-in slide-in-from-bottom-8 fade-in duration-700 z-10 flex flex-col">
          <div className="bg-white/5 border-b border-white/10 px-5 py-3 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-1.5 bg-blue-500/20 rounded-lg">
                <Terminal size={18} className="text-blue-400" />
              </div>
              <span className="text-sm font-semibold text-white tracking-wide">Antigravity Dev Logger</span>
            </div>
            <button 
              type="button" 
              onClick={() => setDevLogs([])} 
              className="p-1.5 rounded-lg text-white/50 hover:text-white hover:bg-white/10 transition-colors"
              title="Fechar Logger"
            >
              <X size={18} />
            </button>
          </div>
          
          <div className="p-5 max-h-[40vh] overflow-y-auto font-mono text-[12px] leading-relaxed space-y-4">
            {devLogs.map((log, idx) => (
              <div key={idx} className="flex flex-col border-l-2 pl-3 pb-2" style={{
                borderColor: log.type === 'error' ? '#ef4444' : log.type === 'success' ? '#22c55e' : '#3b82f6'
              }}>
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-white/40 text-[10px]">{log.timestamp}</span>
                  <ChevronRight size={12} className="text-white/30" />
                  <span className={`px-2 py-0.5 rounded-md font-bold uppercase tracking-wider text-[10px] ${
                    log.type === 'error' ? 'bg-red-500/20 text-red-400 border border-red-500/30' :
                    log.type === 'success' ? 'bg-green-500/20 text-green-400 border border-green-500/30' :
                    'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                  }`}>
                    {log.step}
                  </span>
                </div>
                <div className="text-[#c9d1d9] whitespace-pre-wrap break-words bg-black/40 p-3 rounded-xl border border-white/5">
                  {typeof log.details === 'object' ? JSON.stringify(log.details, null, 2) : String(log.details)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      </div>

      {/* Modal Premium de Login por Face ID */}
      {faceIdActive && (
        <div className={MODAL_SCROLL_BACKDROP_CLASS}>
          <div className={MODAL_SCROLL_INNER_CLASS}>
            <div className="w-full max-w-md bg-white/95 dark:bg-[#1f2c34] border border-[#e9edef]/20 dark:border-white/5 rounded-3xl p-8 shadow-2xl relative flex flex-col items-center">
            
            <button
              onClick={() => {
                stopCamera();
                setFaceIdActive(false);
                setFaceLinkingStep(false);
                setCapturedPhotoForLink(null);
              }}
              className="absolute top-4 right-4 p-2 text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-white rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            >
              <X size={20} />
            </button>

            {faceLinkingStep ? (
              <div className="w-full space-y-6 animate-in fade-in zoom-in-95 duration-300">
                <div className="flex flex-col items-center text-center">
                  <div className="w-16 h-16 bg-emerald-500/10 dark:bg-emerald-500/20 text-emerald-500 rounded-2xl flex items-center justify-center mb-4">
                    <UserCheck size={32} />
                  </div>
                  <h2 className="text-xl font-bold text-gray-900 dark:text-white">Vincular Face ID</h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                    Insira suas credenciais corporativas tradicionais para vincular seu rosto à sua conta.
                  </p>
                </div>

                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Seu E-mail Corporativo</label>
                    <input
                      type="email"
                      value={faceLinkEmail}
                      onChange={(e) => setFaceLinkEmail(e.target.value)}
                      className="w-full bg-gray-100 dark:bg-[#111b21] border border-transparent rounded-xl px-4 py-3 text-gray-950 dark:text-white placeholder:text-gray-400 dark:placeholder:text-[#8696a0] outline-none focus:border-emerald-500 transition-all"
                      placeholder="exemplo@suaempresa.com"
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Senha da Conta</label>
                    <div className="relative">
                      <input
                        type={showFaceLinkPassword ? "text" : "password"}
                        value={faceLinkPassword}
                        onChange={(e) => setFaceLinkPassword(e.target.value)}
                        className="w-full bg-gray-100 dark:bg-[#111b21] border border-transparent rounded-xl px-4 py-3 pr-12 text-gray-950 dark:text-white placeholder:text-gray-400 dark:placeholder:text-[#8696a0] outline-none focus:border-emerald-500 transition-all"
                        placeholder="••••••••"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowFaceLinkPassword(!showFaceLinkPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 text-[#8696a0] hover:text-[#54656f] dark:hover:text-[#e9edef] transition-colors rounded-lg focus:outline-none"
                      >
                        {showFaceLinkPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                      </button>
                    </div>
                  </div>

                  {faceVerifyError && (
                    <div className="flex items-start gap-2 text-red-500 text-sm font-medium bg-red-50 dark:bg-red-500/10 p-3 rounded-lg text-left">
                      <AlertCircle size={16} className="mt-0.5 shrink-0" />
                      <span>{faceVerifyError}</span>
                    </div>
                  )}

                  <div className="flex flex-col gap-2 pt-2">
                    <button
                      onClick={handleLinkFaceAndLogin}
                      disabled={faceScanning}
                      className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3.5 px-4 rounded-xl shadow-lg shadow-emerald-500/20 transition-all flex items-center justify-center gap-2 disabled:opacity-75"
                    >
                      {faceScanning ? (
                        <>
                          <Loader2 size={18} className="animate-spin" />
                          Processando Vínculo...
                        </>
                      ) : (
                        <>
                          Vincular e Acessar <ArrowRight size={18} />
                        </>
                      )}
                    </button>
                    
                    <button
                      onClick={() => {
                        setFaceLinkingStep(false);
                        setCameraActive(true);
                        setFaceVerifyError('');
                      }}
                      className="text-xs font-semibold text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-white transition-colors py-2 text-center"
                    >
                      Voltar ao escaneamento
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="w-full flex flex-col items-center animate-in fade-in duration-300">
                <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-1">Escaneamento Facial</h2>
                <p className="text-sm text-gray-500 dark:text-gray-400 mb-6 text-center">
                  Posicione seu rosto dentro da moldura verde.
                </p>

                {showFaceSuccess ? (
                  <div className="flex flex-col items-center space-y-4 py-8 animate-in scale-in">
                    <div className="w-20 h-20 bg-green-500/20 text-green-500 rounded-full flex items-center justify-center border-4 border-green-500 animate-pulse">
                      <ShieldCheck size={48} className="text-green-500" />
                    </div>
                    <span className="text-lg font-bold text-green-600 dark:text-green-400">
                      Face ID Cadastrado e Logado!
                    </span>
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      Redirecionando para o painel de chat...
                    </span>
                  </div>
                ) : (
                  <>
                    {/* Scanner Circular Premium */}
                    <div className="w-56 h-56 relative flex items-center justify-center mb-6">
                      {/* Círculo do Vídeo com bordas esmeralda e sombras futuristas */}
                      <div className="w-48 h-48 rounded-full overflow-hidden relative border-4 border-emerald-500 shadow-[0_0_40px_rgba(16,185,129,0.4)] z-10 bg-black">
                        <video
                          ref={(el) => {
                            videoRef.current = el;
                            if (el && streamRef.current && el.srcObject !== streamRef.current) {
                              el.srcObject = streamRef.current;
                              el.play().catch(err => console.error("Erro ao dar play no vídeo ref:", err));
                            }
                          }}
                          autoPlay
                          playsInline
                          muted
                          className="w-full h-full object-cover scale-x-[-1]"
                        />
                        
                        {/* Linha laser de escaneamento facial com animação */}
                        <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-transparent via-emerald-500 to-transparent shadow-[0_0_15px_rgba(16,185,129,1)] z-20" style={{
                          animation: 'laser-scan 2.5s ease-in-out infinite'
                        }} />
                      </div>

                      {/* Anel Externo Giratório */}
                      <div className="absolute inset-0 border-2 border-dashed border-emerald-500/30 rounded-full" style={{
                        animation: 'spin-slow 15s linear infinite'
                      }} />
                      
                      {/* Aura Pulsante Externa */}
                      <div className="absolute -inset-2 border border-emerald-500/10 rounded-full" style={{
                        animation: 'ring-pulse 2s ease-in-out infinite'
                      }} />
                    </div>

                    <div className="w-full text-center space-y-4">
                      {faceVerifyError && (
                        <div className="flex flex-col gap-2 animate-in slide-in-from-bottom-2">
                          <div className="flex items-start gap-2 text-red-500 text-sm font-medium bg-red-50 dark:bg-red-500/10 p-3 rounded-lg text-left">
                            <AlertCircle size={16} className="mt-0.5 shrink-0" />
                            <span>{faceVerifyError}</span>
                          </div>
                          
                          {/* Botão de Vínculo Premium em caso de erro de reconhecimento */}
                          {capturedPhotoForLink && (
                            <button
                              onClick={() => {
                                stopCamera();
                                setFaceLinkingStep(true);
                                setFaceVerifyError('');
                                setFaceLinkEmail('');
                                setFaceLinkPassword('');
                              }}
                              className="w-full bg-[#111b21] hover:bg-[#202c33] dark:bg-white/5 dark:hover:bg-white/10 text-white font-semibold py-2.5 px-4 rounded-xl border border-white/10 transition-all flex items-center justify-center gap-2 text-sm shadow-md animate-in slide-in-from-bottom-2 duration-300"
                            >
                              <UserCheck size={16} className="text-emerald-400" />
                              Vincular este rosto à minha conta
                            </button>
                          )}
                        </div>
                      )}

                      {faceScanning ? (
                        <div className="flex flex-col items-center gap-2">
                          <Loader2 size={32} className="animate-spin text-emerald-500" />
                          <span className="text-sm font-semibold text-emerald-500 animate-pulse">
                            Analisando traços biométricos com a IA...
                          </span>
                        </div>
                      ) : (
                        <button
                          onClick={handleFaceLogin}
                          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3.5 px-4 rounded-xl shadow-lg shadow-emerald-500/30 transition-all hover:-translate-y-0.5 flex items-center justify-center gap-2"
                        >
                          <ShieldCheck size={20} /> Autenticar Rosto
                        </button>
                      )}

                      <button
                        onClick={() => {
                          stopCamera();
                          setFaceIdActive(false);
                        }}
                        className="text-xs font-semibold text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-white transition-colors"
                      >
                        Voltar ao login corporativo
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          </div>
        </div>
      )}

      {/* Modal Premium de Registro/Cadastro de Face ID pós-login tradicional */}
      {faceRegisterModal && (
        <div className={MODAL_SCROLL_BACKDROP_CLASS}>
          <div className={MODAL_SCROLL_INNER_CLASS}>
            <div className="w-full max-w-md bg-white/95 dark:bg-[#1f2c34] border border-[#e9edef]/20 dark:border-white/5 rounded-3xl p-8 shadow-2xl relative flex flex-col items-center">
            
            {!faceScanning && !showFaceSuccess && (
              <button
                onClick={() => {
                  stopCamera();
                  setFaceRegisterModal(null);
                  navigate('/chat', { replace: true });
                }}
                className="absolute top-4 right-4 p-2 text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-white rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                <X size={20} />
              </button>
            )}

            {!cameraActive ? (
              <div className="w-full space-y-6 text-center animate-in fade-in duration-300">
                <div className="flex flex-col items-center">
                  <div className="w-20 h-20 bg-emerald-500/10 dark:bg-emerald-500/20 text-emerald-500 rounded-3xl flex items-center justify-center mb-4">
                    <UserCheck size={40} />
                  </div>
                  <h2 className="text-2xl font-bold text-gray-900 dark:text-white">Ativar Face ID Premium?</h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-2 leading-relaxed">
                    Acesse sua conta instantaneamente nos próximos acessos usando apenas a sua câmera, de forma 100% segura e sem precisar digitar senhas.
                  </p>
                </div>

                {faceVerifyError && (
                  <div className="flex items-start gap-2.5 text-red-500 text-sm font-medium bg-red-50 dark:bg-red-500/10 p-4 rounded-2xl border border-red-500/10 text-left w-full animate-in slide-in-from-top-2">
                    <AlertCircle size={18} className="mt-0.5 shrink-0 text-red-500" />
                    <span className="leading-relaxed">{faceVerifyError}</span>
                  </div>
                )}

                <div className="space-y-3 pt-2">
                  <button
                    onClick={() => {
                      setCameraActive(true);
                    }}
                    className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3.5 px-4 rounded-xl shadow-lg shadow-emerald-500/30 transition-all hover:-translate-y-0.5 flex items-center justify-center gap-2"
                  >
                    <Camera size={18} /> Cadastrar Reconhecimento Facial
                  </button>
                  <button
                    onClick={() => {
                      setFaceRegisterModal(null);
                      navigate('/chat', { replace: true });
                    }}
                    className="w-full bg-gray-100 hover:bg-gray-200 dark:bg-white/5 dark:hover:bg-white/10 text-gray-600 dark:text-gray-300 font-semibold py-3 px-4 rounded-xl transition-all"
                  >
                    Lembrar mais tarde
                  </button>
                </div>
              </div>
            ) : (
              <div className="w-full flex flex-col items-center">
                <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-1">Cadastrar Face ID</h2>
                <p className="text-sm text-gray-500 dark:text-gray-400 mb-6 text-center">
                  Olhe diretamente para a câmera para capturar seu traço biométrico.
                </p>

                {showFaceSuccess ? (
                  <div className="flex flex-col items-center space-y-4 py-8 animate-in scale-in">
                    <div className="w-20 h-20 bg-green-500/20 text-green-500 rounded-full flex items-center justify-center border-4 border-green-500 animate-pulse">
                      <ShieldCheck size={48} />
                    </div>
                    <span className="text-lg font-bold text-green-600 dark:text-green-400">
                      Face ID Cadastrado com Sucesso!
                    </span>
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      Redirecionando para o painel de chat...
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="w-56 h-56 relative flex items-center justify-center mb-6">
                      <div className="w-48 h-48 rounded-full overflow-hidden relative border-4 border-emerald-500 shadow-[0_0_40px_rgba(16,185,129,0.4)] z-10 bg-black">
                        <video
                          ref={(el) => {
                            videoRef.current = el;
                            if (el && streamRef.current && el.srcObject !== streamRef.current) {
                              el.srcObject = streamRef.current;
                              el.play().catch(err => console.error("Erro ao dar play no vídeo ref:", err));
                            }
                          }}
                          autoPlay
                          playsInline
                          muted
                          className="w-full h-full object-cover scale-x-[-1]"
                        />
                        
                        <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-transparent via-emerald-500 to-transparent shadow-[0_0_15px_rgba(16,185,129,1)] z-20" style={{
                          animation: 'laser-scan 2.5s ease-in-out infinite'
                        }} />
                      </div>

                      <div className="absolute inset-0 border-2 border-dashed border-emerald-500/30 rounded-full" style={{
                        animation: 'spin-slow 15s linear infinite'
                      }} />
                      
                      <div className="absolute -inset-2 border border-emerald-500/10 rounded-full" style={{
                        animation: 'ring-pulse 2s ease-in-out infinite'
                      }} />
                    </div>

                    <div className="w-full text-center space-y-4">
                      {faceVerifyError && (
                        <div className="flex items-start gap-2 text-red-500 text-sm font-medium bg-red-50 dark:bg-red-500/10 p-3 rounded-lg text-left">
                          <AlertCircle size={16} className="mt-0.5 shrink-0" />
                          <span>{faceVerifyError}</span>
                        </div>
                      )}

                      {faceScanning ? (
                        <div className="flex flex-col items-center gap-2">
                          <Loader2 size={32} className="animate-spin text-emerald-500" />
                          <span className="text-sm font-semibold text-emerald-500 animate-pulse">
                            Processando e salvando biometria...
                          </span>
                        </div>
                      ) : (
                        <button
                          onClick={handleRegisterFace}
                          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3 px-4 rounded-xl shadow-lg shadow-emerald-500/30 transition-all hover:-translate-y-0.5 flex items-center justify-center gap-2"
                        >
                          <ShieldCheck size={20} /> Salvar e Ativar
                        </button>
                      )}

                      <button
                        onClick={() => {
                          stopCamera();
                          setFaceRegisterModal(null);
                          navigate('/chat', { replace: true });
                        }}
                        className="text-xs font-semibold text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-white transition-colors"
                      >
                        Cancelar e ir para o chat
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          </div>
        </div>
      )}

      {/* Canvas oculto para capturas em Base64 */}
      <canvas ref={canvasRef} style={{ display: 'none' }} className="hidden" />

      {/* Estilos embutidos para animações premium */}
      <style>{`
        @keyframes laser-scan {
          0%, 100% { top: 0%; opacity: 0.3; }
          50% { top: 100%; opacity: 1; }
        }
        @keyframes ring-pulse {
          0%, 100% { transform: scale(1); opacity: 0.3; }
          50% { transform: scale(1.08); opacity: 0.7; }
        }
        @keyframes spin-slow {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>

      {/* Modal 1-Clique: Seleção de Empresa Autorizada (apenas quando a Conta Google possui acesso a >1 empresas) */}
      {authorizedCompanyPicker.open && authorizedCompanyPicker.verifiedIdentity && (
        <div className={MODAL_SCROLL_BACKDROP_CLASS}>
          <div className={MODAL_SCROLL_INNER_CLASS}>
            <div className="w-full max-w-md bg-white dark:bg-[#1f2c34] border border-gray-200 dark:border-white/10 rounded-3xl p-6 sm:p-7 shadow-2xl relative animate-in fade-in zoom-in-95 duration-200">
              <button
                type="button"
                onClick={() =>
                  setAuthorizedCompanyPicker({
                    open: false,
                    verifiedIdentity: null,
                    companies: [],
                    primaryResult: null,
                    loadingTenantId: null
                  })
                }
                className="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-700 dark:hover:text-white rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                <X size={18} />
              </button>

              <div className="flex items-center gap-3 mb-4">
                <div className="w-12 h-12 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <Building2 size={24} />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                    Escolha a Empresa para Entrar
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Conta Google verificada: <strong className="text-gray-700 dark:text-gray-200">{authorizedCompanyPicker.verifiedIdentity.email}</strong>
                  </p>
                </div>
              </div>

              <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                {authorizedCompanyPicker.companies.map((comp) => {
                  const isPrimary = authorizedCompanyPicker.primaryResult?.activeTenantId === comp.id;
                  const isBusy = authorizedCompanyPicker.loadingTenantId === comp.id;
                  return (
                    <button
                      key={comp.id}
                      type="button"
                      disabled={Boolean(authorizedCompanyPicker.loadingTenantId)}
                      onClick={() => handleSelectAuthorizedGoogleCompany(comp.id)}
                      className="w-full text-left p-3.5 rounded-2xl border border-gray-200 dark:border-white/10 hover:border-blue-500 dark:hover:border-cyan-400 bg-gray-50/70 dark:bg-[#111b21]/80 hover:bg-blue-50/50 dark:hover:bg-[#2a3942] transition-all flex items-center justify-between gap-3 group disabled:opacity-60"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm text-gray-900 dark:text-white truncate">
                            {comp.name}
                          </span>
                          {isPrimary && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                              Principal
                            </span>
                          )}
                        </div>
                        {comp.tradeName && comp.tradeName !== comp.name && (
                          <p className="text-xs text-gray-500 dark:text-gray-400 truncate mt-0.5">
                            {comp.tradeName}
                          </p>
                        )}
                      </div>
                      {isBusy ? (
                        <Loader2 size={18} className="animate-spin text-blue-500 shrink-0" />
                      ) : (
                        <ArrowRight
                          size={18}
                          className="text-gray-400 group-hover:text-blue-500 group-hover:translate-x-0.5 transition-all shrink-0"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Seguro: Vincular Conta Google Verificada (Read-Only Badge • Zero Input Manual de E-mail Google) */}
      {googleLinkModal.open && (
        <div className={MODAL_SCROLL_BACKDROP_CLASS}>
          <div className={MODAL_SCROLL_INNER_CLASS}>
            <div className="w-full max-w-md bg-white dark:bg-[#1f2c34] border border-gray-200 dark:border-white/10 rounded-3xl p-6 sm:p-7 shadow-2xl relative animate-in fade-in zoom-in-95 duration-200">
              <button
                type="button"
                onClick={() =>
                  setGoogleLinkModal((prev) => ({
                    ...prev,
                    open: false,
                    verifiedIdentity: null,
                    linkPass: '',
                    error: '',
                    loading: false
                  }))
                }
                className="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-700 dark:hover:text-white rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                <X size={18} />
              </button>

              <div className="flex flex-col items-center text-center mb-5">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-3">
                  <Link2 size={24} />
                </div>
                <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                  Vincular Conta Google Verificada
                </h2>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 leading-relaxed">
                  Esta Conta Google foi autenticada com sucesso, mas ainda não está associada a um usuário ativo.
                </p>

                {/* Badge Read-Only da Conta Google Verificada pelo Servidor */}
                <div className="mt-3 inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-xs font-bold max-w-full">
                  <Check size={14} className="text-emerald-500 shrink-0" />
                  <span className="truncate">{googleLinkModal.email}</span>
                </div>
              </div>

              <form onSubmit={handleLinkGoogleToCompany} className="space-y-3.5">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                    Seu Login Corporativo Existente
                  </label>
                  <input
                    type="text"
                    value={googleLinkModal.linkEmail}
                    onChange={(e) =>
                      setGoogleLinkModal((prev) => ({ ...prev, linkEmail: e.target.value, error: '' }))
                    }
                    placeholder="usuario@suaempresa.com.br"
                    className="w-full bg-gray-100 dark:bg-[#111b21] border border-transparent focus:border-blue-500 rounded-xl px-4 py-2.5 text-sm text-gray-900 dark:text-white outline-none transition-all"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                    Senha Corporativa (Validação Única)
                  </label>
                  <div className="relative">
                    <input
                      type={googleLinkModal.showPass ? 'text' : 'password'}
                      value={googleLinkModal.linkPass}
                      onChange={(e) =>
                        setGoogleLinkModal((prev) => ({ ...prev, linkPass: e.target.value, error: '' }))
                      }
                      placeholder="••••••••"
                      className="w-full bg-gray-100 dark:bg-[#111b21] border border-transparent focus:border-blue-500 rounded-xl px-4 py-2.5 pr-11 text-sm text-gray-900 dark:text-white outline-none transition-all"
                      required
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setGoogleLinkModal((prev) => ({ ...prev, showPass: !prev.showPass }))
                      }
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                    >
                      {googleLinkModal.showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                {googleLinkModal.error && (
                  <div className="flex items-start gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 dark:text-red-400 text-xs font-medium">
                    <AlertCircle size={15} className="mt-0.5 shrink-0" />
                    <span>{googleLinkModal.error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={googleLinkModal.loading}
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 px-4 rounded-xl shadow-lg shadow-blue-500/25 transition-all flex items-center justify-center gap-2 text-sm disabled:opacity-60"
                >
                  {googleLinkModal.loading ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      Vinculando e Entrando...
                    </>
                  ) : (
                    <>
                      Vincular Conta Google e Entrar <ArrowRight size={16} />
                    </>
                  )}
                </button>
              </form>

              <div className="mt-4 pt-4 border-t border-gray-100 dark:border-white/10 text-[11px] text-gray-500 dark:text-gray-400 leading-relaxed text-center">
                Não possui senha corporativa? Solicite ao <strong>Administrador da Empresa</strong> que vincule esta Conta Google em{' '}
                <strong className="text-gray-700 dark:text-gray-200">Configurações ➔ Usuários</strong>.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Diagnóstico de Infraestrutura */}
      <InfraHealthModal
        isOpen={infraModalOpen}
        onClose={() => setInfraModalOpen(false)}
      />
    </div>
  );
}
