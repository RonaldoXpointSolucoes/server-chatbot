import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import QRCode from 'react-qr-code';
import { createClient } from '@supabase/supabase-js';
import {
  connectionView,
  qrSeconds,
  readEngineResponse,
  formatInstanceIdPreview,
  formatApiKeyPreview,
  copyTextValue
} from './connection-state.mjs';
import {
  runClientNetworkProbe,
  buildStationProbeCommand,
  buildSupportWhatsappUrl,
  DEFAULT_VERCEL_RELAY_URL,
  SECONDARY_VERCEL_RELAY_URL,
  type ClientProbeReportResult
} from './network-probe.mjs';
import {
  QrCode,
  Smartphone,
  CheckCircle2,
  RefreshCw,
  Loader2,
  Copy,
  Check,
  Eye,
  EyeOff,
  ShieldCheck,
  Wifi,
  AlertTriangle,
  Key,
  Sparkles,
  Shield,
  Zap,
  PhoneCall,
  RotateCw,
  Download,
  Share2,
  PlusCircle,
  Monitor,
  Info,
  X,
  Activity,
  Terminal,
  Clock,
  Search,
  ArrowRight,
  History,
  Send,
  CheckCircle
} from 'lucide-react';

const SUPABASE_URL = 'https://yzbxsxabzncdzuxvlppt.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl6YnhzeGFiem5jZHp1eHZscHB0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyMjA3MDMsImV4cCI6MjA5MDc5NjcwM30.NmeEhsEqvg9Wp5fchUd5JyFt3K3e9Y-MHZ69wnNseec';
const ENGINE_URL = 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const QR_RENEWAL_INTERVAL = 0; // O prazo real vem do servidor Baileys

interface InstanceData {
  id: string;
  display_name: string;
  phone_number?: string;
  status: string;
  created_at: string;
  api_key?: string;
  tenant_id?: string;
  assigned_node_id?: string;
}

interface ConnectionLogItem {
  id: string;
  type: string;
  message: string;
  level: string;
  created_at: string;
  payload?: {
    event_type?: string;
    error?: string;
    phone?: string;
    status?: string;
    instance_name?: string;
    node?: string;
    environment?: string;
    details?: { attemptId?: string; requestId?: string; phase?: string; elapsedMs?: number; reason?: number; serverVersion?: string; source?: string };
  };
}

export default function App() {
  const { id: paramId } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  // 1. Resolve o ID com suporte a parâmetros de URL ou cache do último PWA instalado
  const urlParamId = paramId || searchParams.get('id') || '';
  const [activeInstanceId, setActiveInstanceId] = useState<string>(() => {
    if (urlParamId) return urlParamId;
    try {
      return localStorage.getItem('conectazap_last_instance_id') || localStorage.getItem('reconectazap_last_instance_id') || '';
    } catch {
      return '';
    }
  });

  const [inputManualId, setInputManualId] = useState<string>('');
  const [instance, setInstance] = useState<InstanceData | null>(null);
  const instanceRef = useRef<InstanceData | null>(null);

  useEffect(() => {
    instanceRef.current = instance;
  }, [instance]);

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Estados de Conexão
  const [connectMode, setConnectMode] = useState<'qr' | 'pairing'>('qr');
  const connectModeRef = useRef<'qr' | 'pairing'>('qr');
  useEffect(() => {
    connectModeRef.current = connectMode;
  }, [connectMode]);
  const [qrCodeData, setQrCodeData] = useState<string | null>(null);
  const [qrBase64, setQrBase64] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const pairingCodeRef = useRef<string | null>(null);
  useEffect(() => {
    pairingCodeRef.current = pairingCode;
  }, [pairingCode]);
  const [pairingPhone, setPairingPhone] = useState<string>('');

  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [connectionStatus, setConnectionStatus] = useState<string>('disconnected');
  const [connectedNumber, setConnectedNumber] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const [copiedPairing, setCopiedPairing] = useState<boolean>(false);
  const [showApiKey, setShowApiKey] = useState<boolean>(false);
  const [copiedCredential, setCopiedCredential] = useState<'instanceId' | 'apiKey' | 'probeCmd' | 'probeSummary' | null>(null);
  const copyFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [probingNetwork, setProbingNetwork] = useState<boolean>(false);
  const [probeStepText, setProbeStepText] = useState<string>('');
  const [probeResult, setProbeResult] = useState<ClientProbeReportResult | null>(null);
  const [showProbeCommand, setShowProbeCommand] = useState<boolean>(false);
  const [probeCliPlatform, setProbeCliPlatform] = useState<'powershell' | 'node'>('powershell');

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current) clearTimeout(copyFeedbackTimerRef.current);
    };
  }, []);

  const handleCopyCredential = useCallback(async (value: string | undefined, field: 'instanceId' | 'apiKey' | 'probeCmd' | 'probeSummary') => {
    if (!value) return;
    const copied = await copyTextValue(value);
    if (!copied) return;
    setCopiedCredential(field);
    if (copyFeedbackTimerRef.current) clearTimeout(copyFeedbackTimerRef.current);
    copyFeedbackTimerRef.current = setTimeout(() => setCopiedCredential(null), 2500);
  }, []);

  const handleRunNetworkProbe = useCallback(async () => {
    const inst = instanceRef.current;
    if (!inst?.id || probingNetwork) return;
    setProbingNetwork(true);
    setProbeResult(null);
    setProbeStepText('Iniciando diagnóstico de rede desta máquina...');
    try {
      const origin = typeof window !== 'undefined' && window.location.origin.startsWith('http') ? window.location.origin : '';
      const relayUrls = Array.from(new Set([
        origin ? `${origin}/api/client-diagnostic` : '',
        DEFAULT_VERCEL_RELAY_URL,
        SECONDARY_VERCEL_RELAY_URL
      ].filter(Boolean)));
      const result = await runClientNetworkProbe({
        engineBaseUrl: engineUrl(inst),
        fallbackRelayUrls: relayUrls,
        baselineUrl: origin ? `${origin}/` : null,
        instance: inst,
        onStep: setProbeStepText
      });
      setProbeResult(result);
    } finally {
      setProbingNetwork(false);
    }
  }, [probingNetwork]);

  // Estados de Teste de Mensagem
  const [testLoading, setTestLoading] = useState<boolean>(false);
  const [testSuccess, setTestSuccess] = useState<boolean>(false);
  const [testError, setTestError] = useState<string | null>(null);

  // Estados de PWA / Instalação
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isStandalone, setIsStandalone] = useState<boolean>(false);
  const [showInstallModal, setShowInstallModal] = useState<boolean>(false);
  const [installPlatform, setInstallPlatform] = useState<'ios' | 'android' | 'desktop'>('android');

  // Estados de Logs de Conexão
  const [logsUpdatedAt, setLogsUpdatedAt] = useState<string | null>(null);
  const [logsSource, setLogsSource] = useState<string>('Node');
  const [logSyncError, setLogSyncError] = useState<string | null>(null);
  const [liveLogs, setLiveLogs] = useState(false);
  const logsRequestRef = useRef(false);
  const [connectionLogs, setConnectionLogs] = useState<ConnectionLogItem[]>([]);
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);
  const [engineDiagnostic, setEngineDiagnostic] = useState<any>(null);
  const [serverIssue, setServerIssue] = useState<string | null>(null);
  const lastViewRef = useRef<any>(null);
  const statusRequestRef = useRef(false);

  // Contador de Auto-Renovação do QR Code
  const [qrCountdown, setQrCountdown] = useState<number>(QR_RENEWAL_INTERVAL);
  const [isRenewingAuto, setIsRenewingAuto] = useState<boolean>(false);

  // Passo visual: 1=Inicializando, 2=Aguardando Leitura, 3=Autenticando, 4=Conectado
  const [statusStep, setStatusStep] = useState<number>(1);
  const [statusMessage, setStatusMessage] = useState<string>('Inicializando comunicação com o servidor...');

  const pollTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isAutoGeneratingRef = useRef<boolean>(false);

  const isConnected = connectionStatus === 'connected' || connectionStatus === 'connected_local' || connectionStatus === 'open';

  // Sincroniza activeInstanceId se a rota mudar
  useEffect(() => {
    if (urlParamId && urlParamId !== activeInstanceId) {
      setActiveInstanceId(urlParamId);
    }
  }, [urlParamId]);

  // 1. Detecta plataforma do usuário e inicializa escuta de eventos PWA
  useEffect(() => {
    const checkStandalone = () => {
      const isStandaloneMode =
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as any).standalone ||
        document.referrer.includes('android-app://') ||
        searchParams.get('standalone') === 'true';
      setIsStandalone(Boolean(isStandaloneMode));
    };

    checkStandalone();

    const userAgent = window.navigator.userAgent.toLowerCase();
    const isIos = /iphone|ipad|ipod/.test(userAgent);
    const isAndroid = /android/.test(userAgent);

    if (isIos) {
      setInstallPlatform('ios');
    } else if (isAndroid) {
      setInstallPlatform('android');
    } else {
      setInstallPlatform('desktop');
    }

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    const handleAppInstalled = () => {
      setIsStandalone(true);
      setDeferredPrompt(null);
      setShowInstallModal(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [searchParams]);

  // 2. Injeta dinamicamente o Web App Manifest e Título para a URL e Instância Exata
  useEffect(() => {
    if (!instance) return;

    const instanceTitle = `${instance.display_name} | ConectaZap`;
    document.title = instanceTitle;

    // Salva no localStorage para reaberturas diretas do PWA
    try {
      localStorage.setItem('conectazap_last_instance_id', instance.id);
      localStorage.setItem('conectazap_last_instance_name', instance.display_name);
    } catch {}

    // Se estiver em rota genérica ou raiz, atualiza a barra do navegador para a URL da instância
    if (!urlParamId || urlParamId !== instance.id) {
      window.history.replaceState(null, '', `/${instance.id}?standalone=true`);
    }

    // Configura Apple Web App Title
    let metaAppleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    if (!metaAppleTitle) {
      metaAppleTitle = document.createElement('meta');
      metaAppleTitle.setAttribute('name', 'apple-mobile-web-app-title');
      document.head.appendChild(metaAppleTitle);
    }
    metaAppleTitle.setAttribute('content', `ConectaZap`);

    // INJEÇÃO DINÂMICA DO MANIFEST COM NOME LIMPO "ConectaZap"
    try {
      const dynamicManifest = {
        name: `ConectaZap`,
        short_name: `ConectaZap`,
        description: `Painel Exclusivo de Conexão WhatsApp para ${instance.display_name}`,
        start_url: `/${instance.id}?standalone=true`,
        scope: `/`,
        id: `conectazap-${instance.id}`,
        display: 'standalone',
        display_override: ['standalone', 'fullscreen', 'minimal-ui'],
        background_color: '#090e11',
        theme_color: '#090e11',
        orientation: 'portrait',
        categories: ['business', 'utilities'],
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/icon.png',
            sizes: '1024x1024',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      };

      const manifestBlob = new Blob([JSON.stringify(dynamicManifest)], { type: 'application/manifest+json' });
      const manifestUrl = URL.createObjectURL(manifestBlob);

      let linkManifest = document.querySelector('link[rel="manifest"]');
      if (linkManifest) {
        linkManifest.setAttribute('href', manifestUrl);
      } else {
        linkManifest = document.createElement('link');
        linkManifest.setAttribute('rel', 'manifest');
        linkManifest.setAttribute('href', manifestUrl);
        document.head.appendChild(linkManifest);
      }
    } catch (e) {
      console.warn('[ConectaZap] Erro ao injetar manifest dinâmico:', e);
    }
  }, [instance, urlParamId]);

  const engineUrl = (inst: InstanceData) => inst.assigned_node_id?.includes('alpha')
    ? 'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io' : ENGINE_URL;

  const applyServerState = useCallback((data: any) => {
    const view = connectionView(data);
    lastViewRef.current = view;
    setConnectionStatus(view.status);
    const keepingPairingCodeStep = !view.connected && !view.authenticating && Boolean(pairingCodeRef.current) && connectModeRef.current === 'pairing';
    setStatusStep(keepingPairingCodeStep ? 3 : view.step);
    setStatusMessage(keepingPairingCodeStep ? 'Código gerado! Digite o código de 8 dígitos no WhatsApp do seu celular.' : view.message);
    setEngineDiagnostic(data.diagnostic ? {...data.diagnostic,http:data.http} : null);
    if (view.qr) {
      if (view.qr.startsWith('data:image')) { setQrBase64(view.qr); setQrCodeData(null); }
      else { setQrCodeData(view.qr); setQrBase64(null); }
      setQrCountdown(qrSeconds(view.expiresAt));
    } else { setQrCodeData(null); setQrBase64(null); }
    if (view.connected) setPairingCode(null);
    if (view.connected || view.authenticating || view.qr) setActionLoading(false);
    if (data.phone_number || data.phoneNumber || data.phone) setConnectedNumber(data.phone_number || data.phoneNumber || data.phone);
  }, []);

  const requestEngine = useCallback(async (inst: InstanceData, path: string, options: RequestInit = {}) => {
    const requestId = `CZ-${crypto.randomUUID()}`;
    const started = Date.now();
    const response = await fetch(`${engineUrl(inst)}/api/v1/instances/${inst.id}${path}`, {
      ...options, cache: 'no-store', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', 'x-tenant-id': inst.tenant_id || '', apikey: inst.api_key || '', 'x-trace-id': requestId, ...options.headers }
    });
    const data = await readEngineResponse(response);
    return { ...data, http: { status: response.status, ms: Date.now()-started, requestId } };
  }, []);

  // One status request at a time. A QR in the database never outranks the live handshake.
  const checkEngineStatus = useCallback(async (targetInst?: InstanceData | null) => {
    const inst = targetInst || instanceRef.current;
    if (!inst?.id) return;
    if(statusRequestRef.current) return lastViewRef.current;
    statusRequestRef.current = true;
    try {
      const data = await requestEngine(inst, `/status?_t=${Date.now()}`);
      if(instanceRef.current?.id !== inst.id) return null;
      applyServerState(data);
      setServerIssue(null);
      return connectionView(data);
    } catch (e: any) {
      const message = e.name === 'TimeoutError' ? 'O servidor não respondeu em 15 segundos. Tentando novamente.' : e instanceof TypeError ? 'Não foi possível alcançar o servidor Node. A sessão foi preservada; tentando novamente.' : e.message || 'Não foi possível consultar o servidor.';
      setServerIssue(message);
      setEngineDiagnostic((prev:any)=>({...prev, httpError:message, httpStatus:e.status || null}));
      return null;
    } finally { statusRequestRef.current = false; }
  }, [requestEngine, applyServerState]);

  // QR renewal is owned by Baileys; manual clicks recover stalled/expired attempts cleanly without breaking active handshakes.
  const handleGenerateQr = useCallback(async (_forceNew = false, isAuto = false) => {
    const inst = instanceRef.current;
    if (!inst?.id || isAutoGeneratingRef.current) return;
    isAutoGeneratingRef.current = true;
    setIsRenewingAuto(isAuto);
    if (!isAuto) setActionLoading(true);
    setError(null);
    try {
      const view = await checkEngineStatus(inst);
      if (!view) throw new Error('Sem resposta do servidor. A sessão foi preservada; consulte os logs.');
      if (view.connected || view.authenticating) return;
      if (view.qr && !view.canStart) {
        const secs = qrSeconds(view.expiresAt);
        setStatusMessage(
          secs > 0
            ? `QR Code ativo conferido agora mesmo; o WhatsApp gera o próximo em até ${secs}s.`
            : 'QR Code ativo conferido; aguardando o próximo QR do servidor WhatsApp.'
        );
        return;
      }
      const shouldForceReset = Boolean(_forceNew && !view.canStart && !view.qr && !view.authenticating);
      if (!view.canStart && !shouldForceReset) return;
      const data = await requestEngine(inst, '/connect', {
        method: 'POST',
        body: JSON.stringify({ source: 'reconecta_zap', forceReset: shouldForceReset })
      });
      applyServerState(data);
      setTimeout(() => { checkEngineStatus(inst); }, 900);
    } catch(e:any) {
      setError(e.message || 'Falha ao solicitar conexão.');
    } finally { setActionLoading(false); setIsRenewingAuto(false); isAutoGeneratingRef.current=false; }
  }, [checkEngineStatus, requestEngine, applyServerState]);

  // 5. Carrega dados básicos da instância no Supabase
  const loadInstanceMetadata = useCallback(async (targetIdToLoad?: string) => {
    const effectiveId = targetIdToLoad || activeInstanceId;

    if (!effectiveId) {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError(null);

      let instData: InstanceData | null = null;

      const { data, error: dbErr } = await supabase
        .from('whatsapp_instances')
        .select('*, whatsapp_instance_runtime(qr_code, pairing_code)')
        .eq('id', effectiveId)
        .maybeSingle();

      if (dbErr || !data) {
        const { data: dataByName } = await supabase
          .from('whatsapp_instances')
          .select('*, whatsapp_instance_runtime(qr_code, pairing_code)')
          .ilike('display_name', effectiveId)
          .maybeSingle();

        if (dataByName) {
          instData = dataByName;
        }
      } else {
        instData = data;
      }

      if (!instData) {
        setError(`Instância '${effectiveId}' não foi encontrada no banco de dados.`);
        setLoading(false);
        return;
      }

      setInstance(instData);
      instanceRef.current = instData;
      setConnectedNumber(instData.phone_number || null);
      if (instData.phone_number) {
        setPairingPhone((prev) => prev || String(instData.phone_number));
      }
      setConnectionStatus(instData.status || 'disconnected');

      const current = await checkEngineStatus(instData);
      if (current?.canStart) await handleGenerateQr(false, false);
    } catch (e: any) {
      setError(`Erro ao carregar instância: ${e.message}`);
    } finally {
      setLoading(false);
    }
  }, [activeInstanceId, handleGenerateQr, checkEngineStatus]);

  // 6. Carrega os logs de conexão da instância
  const fetchConnectionLogs = useCallback(async () => {
    const inst = instanceRef.current;
    if (!inst?.id || logsRequestRef.current) return;
    logsRequestRef.current = true;
    setLoadingLogs(true);
    try {
      const res = await fetch(`${engineUrl(inst)}/api/v1/instances/${inst.id}/connection-logs?limit=60&_t=${Date.now()}`, {signal:AbortSignal.timeout(15000),headers:{'x-tenant-id':inst.tenant_id || '',apikey:inst.api_key || ''},cache:'no-store'});
      if (res.ok) {
        const data = await res.json();
        if (data?.logs && Array.isArray(data.logs)) {
          setConnectionLogs(data.logs);
          setLogsUpdatedAt(new Date().toISOString());
          setLogsSource('Node');
          setLogSyncError(null);
          if(data.diagnostic) setEngineDiagnostic((prev:any)=>({...prev,...data.diagnostic}));
          setLoadingLogs(false);
          return;
        }
      }

      // Fallback direto no Supabase
      const { data: dbLogs } = await supabase
        .from('system_logs')
        .select('*')
        .eq('type', 'WhatsApp Connection')
        .filter('payload->>instance_id', 'eq', inst.id)
        .order('created_at', { ascending: false })
        .limit(30);

      if (dbLogs) {
        setConnectionLogs(dbLogs as ConnectionLogItem[]);
        setLogsUpdatedAt(new Date().toISOString());
        setLogsSource('Supabase (alternativo)');
        setLogSyncError('Servidor indisponível. Exibindo os eventos persistidos.');
      }
    } catch (err) {
      setLogSyncError('Não foi possível atualizar os eventos. Nova consulta automática em instantes.');
    } finally {
      logsRequestRef.current = false;
      setLoadingLogs(false);
    }
  }, []);

  // 7. Dispara Mensagem de Teste para a caixa Suporte X-Point (11 4135-1987)
  const handleSendTestMessage = async () => {
    const inst = instanceRef.current;
    if (!inst?.id) return;

    setTestLoading(true);
    setTestError(null);
    setTestSuccess(false);

    try {
      const tenantId = inst?.tenant_id || '00000000-0000-0000-0000-000000000000';
      const apiKey = inst?.api_key || 'chatboot-secret-key';
      const nowFormatted = new Date().toLocaleString('pt-BR');
      
      const testText = `🧪 *Teste de Conexão ConectaZap*\n\n✅ *Status:* Conectado e Operacional\n📱 *Instância:* ${inst.display_name}\n📞 *Número:* +${connectedNumber || inst.phone_number || ''}\n⏰ *Data/Hora:* ${nowFormatted}\n\n_Mensagem de teste enviada com sucesso para o Suporte X-Point._`;

      const targetBaseUrl = engineUrl(inst);
      // 1ª Tentativa: Envio via rota REST pública /message/sendText/:instance montada na raiz do servidor
      let res = await fetch(`${targetBaseUrl}/message/sendText/${inst.id}`, {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: {
          'Content-Type': 'application/json',
          'apikey': apiKey,
          'x-tenant-id': tenantId
        },
        body: JSON.stringify({
          number: '551141351987',
          text: testText
        })
      });

      // 2ª Tentativa (Fallback): Envio via rota /api/v1/instances/:id/invoke
      if (!res.ok) {
        res = await fetch(`${targetBaseUrl}/api/v1/instances/${inst.id}/invoke`, {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          headers: {
            'Content-Type': 'application/json',
            'apikey': apiKey,
            'x-tenant-id': tenantId
          },
          body: JSON.stringify({
            method: 'sendMessage',
            args: [
              '551141351987@s.whatsapp.net',
              { text: testText }
            ]
          })
        });
      }

      const data = await readEngineResponse(res);
      void data;

      setTestSuccess(true);
      setTimeout(() => setTestSuccess(false), 6000);
    } catch (err: any) {
      setTestError(err.message || 'Erro ao enviar mensagem de teste');
      setTimeout(() => setTestError(null), 6000);
    } finally {
      setTestLoading(false);
    }
  };

  // 8. Código de pareamento
  const handleGeneratePairingCode = async () => {
    const inst = instanceRef.current;
    if (!inst?.id) return;
    if (!pairingPhone || pairingPhone.length < 10) {
      setError('Por favor, informe o número completo com DDD (Ex: 5511999999999)');
      return;
    }

    const tenantId = inst?.tenant_id || '00000000-0000-0000-0000-000000000000';
    const apiKey = inst?.api_key || 'chatboot-secret-key';

    try {
      setActionLoading(true);
      setError(null);
      setPairingCode(null);
      setStatusStep(3);
      setStatusMessage('Solicitando Código de Pareamento de 8 dígitos ao WhatsApp...');

      const cleanPhone = pairingPhone.replace(/\D/g, '');
      const endpoint = `${engineUrl(inst)}/api/v1/instances/${inst.id}/pairing-code?force_new=true`;

      const res = await fetch(endpoint, {
        method: 'POST',
        signal: AbortSignal.timeout(25000),
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId,
          'apikey': apiKey
        },
        body: JSON.stringify({ phone_number: cleanPhone, phoneNumber: cleanPhone, force_new: true })
      });

      const data = await readEngineResponse(res);

      if(data.diagnostic) setEngineDiagnostic(data.diagnostic);
      const code = data.code || data.pairingCode || data.pairing_code;
      if (code) {
        pairingCodeRef.current = code;
        setPairingCode(code);
        setStatusStep(3);
        setStatusMessage('Código gerado! Digite o código no WhatsApp do seu celular.');
      } else {
        throw new Error('Código de pareamento não foi retornado pelo servidor.');
      }
    } catch (e: any) {
      setError(e.message || 'Erro ao gerar código de pareamento.');
      setStatusStep(1);
    } finally {
      setActionLoading(false);
    }
  };

  // 9. Instalação PWA
  const handleInstallClick = async () => {
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === 'accepted') {
          setIsStandalone(true);
          setDeferredPrompt(null);
        }
      } catch (err) {
        setShowInstallModal(true);
      }
    } else {
      setShowInstallModal(true);
    }
  };

  // 10. Handler para busca manual de instância
  const handleManualSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputManualId.trim()) return;
    const clean = inputManualId.trim();
    setActiveInstanceId(clean);
    navigate(`/${clean}?standalone=true`);
  };

  // Efeito Inicial
  useEffect(() => {
    if (activeInstanceId) {
      loadInstanceMetadata(activeInstanceId);

      pollTimerRef.current = setInterval(() => {
        checkEngineStatus();
      }, 2500);

      const instChannel = supabase
        .channel(`public:whatsapp_instances:${activeInstanceId}`)
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'whatsapp_instances', filter: `id=eq.${activeInstanceId}` },
          (payload) => {
            const updated = payload.new as InstanceData;
            setInstance((prev) => {
              const merged = { ...prev, ...updated };
              instanceRef.current = merged;
              return merged;
            });
            checkEngineStatus();
            if (updated.phone_number) setConnectedNumber(updated.phone_number);
            if (updated.status === 'connected' || updated.status === 'connected_local') {
              checkEngineStatus();
            }
          }
        )
        .subscribe();

      const runtimeChannel = supabase
        .channel(`public:whatsapp_instance_runtime:${activeInstanceId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'whatsapp_instance_runtime', filter: `instance_id=eq.${activeInstanceId}` },
          (payload: any) => {
            const newRuntime = payload.new;
            if (newRuntime) checkEngineStatus();
          }
        )
        .subscribe();

      return () => {
        if (pollTimerRef.current) clearInterval(pollTimerRef.current);
        supabase.removeChannel(instChannel);
        supabase.removeChannel(runtimeChannel);
      };
    } else {
      setLoading(false);
    }
  }, [activeInstanceId]);

  // Display the server deadline. Never POST connect from a countdown callback.
  useEffect(() => {
    const timer=setInterval(()=>setQrCountdown(qrSeconds(lastViewRef.current?.expiresAt)),1000);
    return ()=>clearInterval(timer);
  }, [activeInstanceId]);

  useEffect(() => {
    if (!activeInstanceId || loading) return;
    fetchConnectionLogs();
    const timer = setInterval(fetchConnectionLogs, 2500);
    const channel = supabase.channel(`connection-logs:${activeInstanceId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'system_logs', filter: 'type=eq.WhatsApp Connection' }, ({ new: row }) => {
        if (row.payload?.instance_id !== activeInstanceId) return;
        setConnectionLogs(previous => [row as ConnectionLogItem, ...previous.filter(log => log.id !== row.id)].slice(0, 60));
        setLogsUpdatedAt(new Date().toISOString());
        fetchConnectionLogs();
      })
      .subscribe(status => setLiveLogs(status === 'SUBSCRIBED'));
    return () => { clearInterval(timer); supabase.removeChannel(channel); };
  }, [activeInstanceId, loading, fetchConnectionLogs]);

  const copyDirectLink = () => {
    const url = window.location.origin + (instance ? `/${instance.id}` : window.location.pathname);
    navigator.clipboard.writeText(url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2500);
  };

  const copyPairingCode = () => {
    if (!pairingCode) return;
    navigator.clipboard.writeText(pairingCode);
    setCopiedPairing(true);
    setTimeout(() => setCopiedPairing(false), 2500);
  };

  if (loading) {
    return (
      <div className="fixed inset-0 w-full h-full bg-[#090e11] text-slate-100 flex flex-col items-center justify-center p-4 select-none font-sans z-50">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-emerald-500/15 rounded-full blur-3xl pointer-events-none" />
        <div className="flex flex-col items-center gap-4 bg-[#111b21]/90 border border-white/10 p-8 rounded-[32px] backdrop-blur-2xl shadow-2xl relative z-10">
          <div className="w-14 h-14 rounded-2xl overflow-hidden shadow-lg shadow-emerald-500/30 border border-emerald-400/40 relative">
            <img src="/icon.png" alt="ConectaZap" className="w-full h-full object-cover" />
            <div className="absolute inset-0 bg-emerald-950/40 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
            </div>
          </div>
          <div className="text-center space-y-1">
            <h2 className="text-sm font-black uppercase tracking-wider text-white">ConectaZap</h2>
            <span className="text-[11px] font-bold text-slate-400">Carregando painel de conexão...</span>
          </div>
        </div>
      </div>
    );
  }

  // TELA DE BUSCA / INFORMAR INSTÂNCIA (Caso acesse / na raiz sem nada salvo)
  if (!activeInstanceId || (error && !instance)) {
    const lastSavedId = localStorage.getItem('conectazap_last_instance_id') || localStorage.getItem('reconectazap_last_instance_id');
    const lastSavedName = localStorage.getItem('conectazap_last_instance_name') || localStorage.getItem('reconectazap_last_instance_name');

    return (
      <div className="min-h-screen w-full bg-[#090e11] text-slate-100 flex flex-col items-center justify-center p-4 select-none font-sans relative">
        <div className="fixed -top-32 -left-32 w-96 h-96 bg-emerald-500/15 rounded-full blur-[100px] pointer-events-none" />
        <div className="fixed -bottom-32 -right-32 w-96 h-96 bg-teal-500/15 rounded-full blur-[100px] pointer-events-none" />

        <div className="w-full max-w-md bg-[#111b21]/95 border border-white/10 p-7 sm:p-8 rounded-[32px] backdrop-blur-2xl text-center space-y-6 shadow-2xl relative z-10">
          
          <div className="w-16 h-16 rounded-2xl overflow-hidden shadow-lg shadow-emerald-500/30 border border-emerald-400/40 mx-auto bg-black ring-4 ring-emerald-500/20">
            <img src="/icon.png" alt="ConectaZap" className="w-full h-full object-cover" />
          </div>

          <div className="space-y-1">
            <h2 className="text-lg font-black text-white uppercase tracking-wider">
              ConectaZap
            </h2>
            <p className="text-xs text-emerald-400 font-bold">
              Painel de Conexão Direta WhatsApp
            </p>
          </div>

          {error && (
            <div className="p-3 bg-rose-500/15 border border-rose-500/30 rounded-2xl text-rose-300 text-xs font-bold text-left flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {lastSavedId && (
            <div className="bg-[#0c1317] p-3.5 rounded-2xl border border-emerald-500/30 text-left space-y-2">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-emerald-400" />
                <span>Última Instância Conectada:</span>
              </span>
              <button
                onClick={() => {
                  setActiveInstanceId(lastSavedId);
                  navigate(`/${lastSavedId}?standalone=true`);
                }}
                className="w-full py-2.5 px-3 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 rounded-xl text-xs font-black text-emerald-300 flex items-center justify-between transition-all cursor-pointer group active:scale-95"
              >
                <span>{lastSavedName || lastSavedId}</span>
                <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
              </button>
            </div>
          )}

          <form onSubmit={handleManualSearch} className="space-y-3 text-left">
            <label className="block text-[11px] font-black text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-emerald-400" />
              <span>Nome ou ID da sua Instância:</span>
            </label>
            <input
              type="text"
              value={inputManualId}
              onChange={(e) => setInputManualId(e.target.value)}
              placeholder="Ex: AllForno ou ce214c5b-..."
              className="w-full bg-[#0c1317] border border-white/15 rounded-2xl px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 font-mono shadow-inner font-bold"
            />
            <button
              type="submit"
              disabled={!inputManualId.trim()}
              className="w-full py-3.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black rounded-2xl text-xs uppercase tracking-wider transition-all active:scale-95 cursor-pointer shadow-lg shadow-emerald-600/30 disabled:opacity-50 flex items-center justify-center gap-2"
            >
              <span>Acessar Conexão</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-[#090e11] text-slate-100 flex flex-col items-center justify-center p-3 sm:p-5 md:p-6 lg:p-8 select-none font-sans relative overflow-x-hidden">
      
      {/* Luzes de Fundo Ambientais */}
      <div className="fixed -top-32 -left-32 w-96 h-96 bg-emerald-500/15 rounded-full blur-[100px] pointer-events-none" />
      <div className="fixed -bottom-32 -right-32 w-96 h-96 bg-teal-500/15 rounded-full blur-[100px] pointer-events-none" />
      <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] bg-indigo-500/5 rounded-full blur-[140px] pointer-events-none" />

      <div className="w-full max-w-[1560px] grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_390px] gap-5 items-start relative z-10">
      {/* Card Principal Widescreen */}
      <div className="w-full min-w-0 bg-[#111b21]/95 border border-white/10 rounded-[32px] p-5 sm:p-7 md:p-8 shadow-[0_25px_80px_rgba(0,0,0,0.7)] backdrop-blur-2xl relative z-10 space-y-5 my-auto shrink-0">
        
        {/* ========================================================= */}
        {/* HEADER SUPERIOR COM LOGO EMBUTIDO HARMONIOSO */}
        {/* ========================================================= */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-white/[0.08] pb-4 gap-3.5">
          
          <div className="flex items-center gap-3.5 min-w-0">
            {/* Logo do ConectaZap com tamanho travado e anel luminoso */}
            <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl overflow-hidden shadow-lg shadow-emerald-500/25 border border-emerald-400/30 ring-2 ring-emerald-500/20 shrink-0 bg-black flex items-center justify-center">
              <img src="/icon.png" alt="ConectaZap Logo" className="w-full h-full object-cover" />
            </div>

            <div className="min-w-0 text-left">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-base sm:text-xl font-black text-white tracking-wide truncate max-w-[200px] sm:max-w-[280px]">
                  {instance?.display_name || 'ConectaZap'}
                </h1>
                {/* Badge de Status */}
                <span className={`px-2.5 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider flex items-center gap-1.5 border ${
                  isConnected
                    ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40 shadow-[0_0_12px_rgba(16,185,129,0.3)]'
                    : statusStep > 1
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-[0_0_12px_rgba(245,158,11,0.2)]'
                    : 'bg-rose-500/20 text-rose-400 border-rose-500/40'
                }`}>
                  <span className={`w-2 h-2 rounded-full ${
                    isConnected ? 'bg-emerald-400 animate-pulse' : statusStep > 1 ? 'bg-amber-400 animate-pulse' : 'bg-rose-400'
                  }`} />
                  {isConnected ? 'Conectado' : statusStep > 1 ? 'Aguardando Leitura' : 'Desconectado'}
                </span>
              </div>
              <p className="text-[10.5px] text-emerald-400 font-bold flex items-center gap-1.5 mt-0.5">
                <Zap className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>ConectaZap • Conexão Direta WhatsApp</span>
              </p>
            </div>
          </div>

          {/* Botões de Ação do Header */}
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            <button
              onClick={() => {
                fetchConnectionLogs();
                document.getElementById('connection-live-logs')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              }}
              className="px-3 py-2 bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white rounded-2xl text-[11px] font-black uppercase tracking-wider transition-all flex items-center gap-1.5 active:scale-95 cursor-pointer shadow-sm"
              title="Visualizar histórico e logs de conexão desta instância"
            >
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
              <span>Logs</span>
            </button>

            {!isStandalone ? (
              <button
                onClick={handleInstallClick}
                className="px-3.5 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-2xl text-[11px] font-black uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-md shadow-emerald-600/30 hover:shadow-emerald-500/40 active:scale-95 cursor-pointer border border-emerald-400/30"
                title="Instalar este Conector no Celular ou Computador"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Instalar App</span>
              </button>
            ) : (
              <span className="px-3 py-1.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 rounded-2xl text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5 shadow-sm">
                <Zap className="w-3 h-3 text-emerald-400" />
                <span>App Instalado</span>
              </span>
            )}

            <button
              onClick={copyDirectLink}
              className={`px-3 py-2 rounded-2xl border text-[11px] font-black uppercase tracking-wider transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                copiedLink
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300 shadow-md shadow-emerald-500/20'
                  : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300 hover:text-white'
              }`}
              title="Copiar Link Exclusivo"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-slate-400" />}
              <span>{copiedLink ? 'Copiado!' : 'Copiar Link'}</span>
            </button>
          </div>

        </div>

        {/* Banner de Erro ou Sessão Expirada */}
        {(error || (!isConnected && !qrBase64 && !qrCodeData && ['error', 'expired'].includes(engineDiagnostic?.phase || ''))) && (
          <div className="p-3.5 bg-rose-500/15 border border-rose-500/30 rounded-2xl text-rose-300 text-xs font-bold flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-md">
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
              <span className="leading-relaxed">
                {error || engineDiagnostic?.lastDisconnect?.reason || statusMessage}
              </span>
            </div>
            {!error && (
              <button
                onClick={() => handleGenerateQr(true, false)}
                disabled={actionLoading}
                className="px-3 py-1.5 bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-100 rounded-xl text-[10.5px] font-black uppercase tracking-wider shrink-0 transition-all cursor-pointer active:scale-95 disabled:opacity-50"
              >
                Gerar Novo QR Code
              </button>
            )}
          </div>
        )}

        {/* ========================================================= */}
        {/* GRID DE 2 COLUNAS (SPLIT WIDESCREEN) */}
        {/* ========================================================= */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-7 items-stretch">
          
          {/* COLUNA ESQUERDA */}
          <div className="lg:col-span-6 flex flex-col justify-between space-y-4 text-left">
            
            <div className="space-y-4">
              {/* Tracker de Status */}
              <div className="bg-[#0c1317] p-3.5 rounded-2xl border border-white/[0.08] space-y-2.5 shadow-inner">
                <div className="flex items-center justify-between text-[11px] font-black">
                  <span className="text-slate-400 uppercase tracking-wider">Etapa do Processo:</span>
                  <span className="text-emerald-400 font-mono font-bold">Passo {statusStep} de 4</span>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  <div className={`h-1.5 rounded-full transition-all duration-300 ${statusStep >= 1 ? 'bg-gradient-to-r from-emerald-500 to-teal-400 shadow-[0_0_8px_rgba(16,185,129,0.6)]' : 'bg-white/10'}`} />
                  <div className={`h-1.5 rounded-full transition-all duration-300 ${statusStep >= 2 ? 'bg-gradient-to-r from-emerald-500 to-teal-400 shadow-[0_0_8px_rgba(16,185,129,0.6)]' : 'bg-white/10'}`} />
                  <div className={`h-1.5 rounded-full transition-all duration-300 ${statusStep >= 3 ? 'bg-gradient-to-r from-emerald-500 to-teal-400 shadow-[0_0_8px_rgba(16,185,129,0.6)]' : 'bg-white/10'}`} />
                  <div className={`h-1.5 rounded-full transition-all duration-300 ${statusStep >= 4 ? 'bg-gradient-to-r from-emerald-500 to-teal-400 shadow-[0_0_8px_rgba(16,185,129,0.6)]' : 'bg-white/10'}`} />
                </div>

                <p className="text-[11px] text-slate-300 font-bold flex items-center gap-2 pt-0.5">
                  {actionLoading || isRenewingAuto ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400 shrink-0" />
                  ) : isConnected ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Wifi className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  )}
                  <span className="leading-relaxed">{serverIssue || statusMessage}</span>
                </p>
              </div>

              {/* Instruções */}
              <div className="bg-[#0c1317] p-3.5 rounded-2xl border border-white/[0.08] space-y-2.5 shadow-inner">
                <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                  <Zap size={13} className="text-emerald-400" />
                  <span>Instruções para Conectar no Celular:</span>
                </span>
                
                <div className="space-y-2 text-[11px]">
                  <div className="flex items-center gap-3 bg-white/[0.02] p-2.5 rounded-xl border border-white/5 hover:border-emerald-500/30 transition-all">
                    <span className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black text-xs flex items-center justify-center shrink-0">1</span>
                    <div className="min-w-0">
                      <strong className="text-white block leading-tight">Abra o WhatsApp no Celular</strong>
                      <span className="text-[10px] text-slate-400 leading-tight">No aparelho principal onde está o chip.</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 bg-white/[0.02] p-2.5 rounded-xl border border-white/5 hover:border-emerald-500/30 transition-all">
                    <span className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black text-xs flex items-center justify-center shrink-0">2</span>
                    <div className="min-w-0">
                      <strong className="text-white block leading-tight">Acesse "Aparelhos Conectados"</strong>
                      <span className="text-[10px] text-slate-400 leading-tight">Toque em Configurações (ou ⋮) ➔ Conectar um aparelho.</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 bg-white/[0.02] p-2.5 rounded-xl border border-white/5 hover:border-emerald-500/30 transition-all">
                    <span className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black text-xs flex items-center justify-center shrink-0">3</span>
                    <div className="min-w-0">
                      <strong className="text-white block leading-tight">Aponte a Câmera para o QR Code</strong>
                      <span className="text-[10px] text-slate-400 leading-tight">Enquadre o código ao lado na tela do seu aparelho.</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Alternador de Abas */}
              <div className="flex bg-[#0c1317] p-1 rounded-2xl border border-white/[0.08] shadow-inner">
                <button
                  onClick={() => setConnectMode('qr')}
                  className={`flex-1 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer ${
                    connectMode === 'qr'
                      ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-lg shadow-emerald-600/30'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>Usar QR Code</span>
                </button>

                <button
                  onClick={() => setConnectMode('pairing')}
                  className={`flex-1 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer ${
                    connectMode === 'pairing'
                      ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-lg shadow-emerald-600/30'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                  }`}
                >
                  <Key className="w-3.5 h-3.5" />
                  <span>Código de 8 Dígitos</span>
                </button>
              </div>
            </div>

            {/* Credenciais da Instância (ID + Chave de API) */}
            {instance && (
              <div className="bg-[#0c1317] p-3.5 rounded-2xl border border-white/[0.08] space-y-2.5 shadow-inner">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                    <Key size={13} className="text-emerald-400 shrink-0" />
                    <span>Credenciais da Instância (API)</span>
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                    Uso Exclusivo
                  </span>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2 bg-white/[0.02] px-2.5 py-2 rounded-xl border border-white/5">
                    <span className="text-[11px] text-slate-400 font-semibold shrink-0">ID da Instância:</span>
                    <button
                      type="button"
                      onClick={() => handleCopyCredential(instance.id, 'instanceId')}
                      className="font-mono text-[11px] text-slate-200 hover:text-emerald-300 flex items-center gap-1.5 bg-[#090e11] px-2.5 py-1 rounded-lg border border-white/10 hover:border-emerald-500/40 transition-all cursor-pointer active:scale-95 min-w-0"
                      title={`Clique para copiar ID completo: ${instance.id}`}
                    >
                      <span className="truncate select-text">{formatInstanceIdPreview(instance.id)}</span>
                      {copiedCredential === 'instanceId' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span className="text-[10px] font-sans font-bold text-emerald-400 shrink-0">Copiado!</span>
                        </>
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 bg-white/[0.02] px-2.5 py-2 rounded-xl border border-white/5">
                    <span className="text-[11px] text-slate-400 font-semibold shrink-0">Chave de API:</span>
                    {instance.api_key ? (
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          type="button"
                          onClick={() => setShowApiKey((prev) => !prev)}
                          className="text-slate-400 hover:text-emerald-300 p-1.5 rounded-lg hover:bg-white/5 transition-all cursor-pointer shrink-0"
                          title={showApiKey ? 'Ocultar Chave de API' : 'Mostrar Chave de API'}
                          aria-label={showApiKey ? 'Ocultar Chave de API' : 'Mostrar Chave de API'}
                        >
                          {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopyCredential(instance.api_key, 'apiKey')}
                          className="font-mono text-[11px] text-slate-200 hover:text-emerald-300 flex items-center gap-1.5 bg-[#090e11] px-2.5 py-1 rounded-lg border border-white/10 hover:border-emerald-500/40 transition-all cursor-pointer active:scale-95 min-w-0 max-w-[260px]"
                          title="Clique para copiar a Chave de API completa"
                        >
                          <span className={showApiKey ? 'break-all text-right select-text' : 'truncate select-text'}>
                            {formatApiKeyPreview(instance.api_key, showApiKey)}
                          </span>
                          {copiedCredential === 'apiKey' ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              <span className="text-[10px] font-sans font-bold text-emerald-400 shrink-0">Copiado!</span>
                            </>
                          ) : (
                            <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                        </button>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-500 italic">Chave não cadastrada</span>
                    )}
                  </div>

                  {/* Ações de Diagnóstico da Estação (Sonda API + Comando ERP) */}
                  <div className="pt-2 border-t border-white/[0.06] flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleRunNetworkProbe}
                      disabled={probingNetwork}
                      className="flex-1 min-w-[160px] py-2 px-3 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 rounded-xl text-[10.5px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-95 disabled:opacity-50"
                      title="Testa se esta máquina consegue alcançar a API e envia diagnóstico automático ao Suporte"
                    >
                      {probingNetwork ? <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" /> : <Activity className="w-3.5 h-3.5 text-emerald-400" />}
                      <span>{probingNetwork ? 'Diagnosticando...' : 'Testar Conexão API'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowProbeCommand((prev) => !prev)}
                      className={`py-2 px-3 rounded-xl border text-[10.5px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 ${
                        showProbeCommand
                          ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                          : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                      }`}
                      title="Gera comando para rodar no computador/servidor onde roda o ERP/PDV"
                    >
                      <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Comando ERP</span>
                    </button>
                  </div>

                  {probingNetwork && probeStepText && (
                    <div className="p-2.5 rounded-xl bg-emerald-950/30 border border-emerald-500/25 text-[11px] text-emerald-300 flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>{probeStepText}</span>
                    </div>
                  )}

                  {probeResult && (
                    <div className={`p-3 rounded-xl border space-y-2 text-left ${
                      probeResult.diagnosis.diagnosisCode === 'EXTERNAL_API_HEALTHY_CHECK_ERP'
                        ? 'bg-emerald-950/30 border-emerald-500/30'
                        : 'bg-amber-950/30 border-amber-500/35'
                    }`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          {probeResult.diagnosis.diagnosisCode === 'EXTERNAL_API_HEALTHY_CHECK_ERP'
                            ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                            : <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />}
                          <strong className="text-[11px] font-black text-white leading-snug">
                            {probeResult.diagnosis.treatedTitle}
                          </strong>
                        </div>
                        <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-black/40 text-slate-300 shrink-0">
                          {probeResult.diagnosis.metrics.avgRttMs !== null ? `${probeResult.diagnosis.metrics.avgRttMs}ms` : 'sem resposta'}
                        </span>
                      </div>

                      <p className="text-[11px] text-slate-200 leading-relaxed">
                        {probeResult.diagnosis.treatedMessage}
                      </p>

                      <ul className="space-y-1 text-[10px] text-slate-300 list-disc pl-4">
                        {probeResult.diagnosis.customerActionSteps.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ul>

                      <div className="pt-1.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                        <span className="text-emerald-300 font-bold">
                          {probeResult.reportDelivery.notifiedSupport
                            ? '✓ Laudo enviado ao Suporte via WhatsApp'
                            : probeResult.reportDelivery.delivered
                            ? '✓ Diagnóstico registrado no painel interno'
                            : '⚠ Não foi possível enviar o laudo automaticamente'}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleCopyCredential(
                              `[${probeResult.diagnosis.diagnosisCode}] ${probeResult.diagnosis.treatedTitle} | ${probeResult.diagnosis.treatedMessage} | Trace: ${probeResult.reportDelivery.traceId || 'local'}`,
                              'probeSummary'
                            )}
                            className="px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 font-bold flex items-center gap-1 cursor-pointer"
                          >
                            {copiedCredential === 'probeSummary' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedCredential === 'probeSummary' ? 'Copiado!' : 'Copiar Laudo'}</span>
                          </button>
                          {!probeResult.reportDelivery.notifiedSupport && (
                            <a
                              href={probeResult.reportDelivery.fallbackWhatsappUrl || buildSupportWhatsappUrl(probeResult.diagnosis.supportSummary)}
                              target="_blank"
                              rel="noreferrer"
                              className="px-2 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 font-bold flex items-center gap-1"
                            >
                              <Send className="w-3 h-3" />
                              <span>Enviar ao Suporte</span>
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {showProbeCommand && instance.api_key && (
                    <div className="p-3 rounded-xl bg-[#090e11] border border-cyan-500/25 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-black uppercase tracking-wider text-cyan-300">
                          Testar na Máquina do ERP/PDV:
                        </span>
                        <div className="flex bg-white/5 p-0.5 rounded-lg border border-white/10 text-[9.5px] font-black">
                          {(['powershell', 'node'] as const).map((plat) => (
                            <button
                              key={plat}
                              type="button"
                              onClick={() => setProbeCliPlatform(plat)}
                              className={`px-2 py-0.5 rounded-md cursor-pointer ${probeCliPlatform === plat ? 'bg-cyan-500/25 text-cyan-200' : 'text-slate-400'}`}
                            >
                              {plat === 'powershell' ? 'Windows PowerShell' : 'Node.js'}
                            </button>
                          ))}
                        </div>
                      </div>
                      <pre className="text-[10px] font-mono text-slate-300 bg-black/50 p-2 rounded-lg border border-white/5 overflow-x-auto max-h-24 select-text">
                        <code>
                          {buildStationProbeCommand({
                            engineBaseUrl: engineUrl(instance),
                            instance,
                            apiKey: showApiKey ? instance.api_key : 'SUA_CHAVE_API',
                            platform: probeCliPlatform
                          })}
                        </code>
                      </pre>
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="text-slate-400">Roda DNS, porta 443, POST seco e notifica o Suporte automaticamente.</span>
                        <button
                          type="button"
                          onClick={() => handleCopyCredential(
                            buildStationProbeCommand({
                              engineBaseUrl: engineUrl(instance),
                              instance,
                              apiKey: instance.api_key,
                              platform: probeCliPlatform
                            }),
                            'probeCmd'
                          )}
                          className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-200 font-black flex items-center gap-1 cursor-pointer shrink-0"
                        >
                          {copiedCredential === 'probeCmd' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedCredential === 'probeCmd' ? 'Comando Copiado!' : 'Copiar Comando Completo'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Banner de Instalação PWA */}
            {!isStandalone && (
              <div className="p-3 bg-gradient-to-r from-emerald-950/40 via-[#0c1317] to-teal-950/30 border border-emerald-500/25 rounded-2xl flex items-center justify-between gap-3 shadow-inner">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0 text-emerald-400">
                    <Smartphone className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 text-left">
                    <h3 className="text-[11px] font-black text-emerald-300 leading-tight">Instalar Atalho ConectaZap</h3>
                    <p className="text-[9.5px] text-slate-400 leading-tight truncate">Abra em 1 clique sem precisar fazer login.</p>
                  </div>
                </div>
                <button
                  onClick={handleInstallClick}
                  className="px-2.5 py-1.5 bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 text-[10px] font-black uppercase tracking-wider rounded-xl shrink-0 transition-all active:scale-95 cursor-pointer flex items-center gap-1"
                >
                  <Download className="w-3 h-3 text-emerald-400" />
                  <span>Instalar</span>
                </button>
              </div>
            )}

            {/* Footer */}
            <div className="pt-2 border-t border-white/[0.08] flex items-center justify-between text-[10.5px] text-slate-500 font-bold">
              <span className="flex items-center gap-1.5">
                <Shield size={12} className="text-emerald-400/70" />
                <span>Conexão WhatsApp • Baileys</span>
              </span>
              <span className="flex items-center gap-1 text-slate-400">
                <Sparkles className="w-3 h-3 text-emerald-400" />
                <span>ConectaZap • X-Point</span>
              </span>
            </div>

          </div>

          {/* COLUNA DIREITA */}
          <div className="lg:col-span-6 bg-[#0c1317]/90 rounded-[28px] border border-white/[0.08] p-5 sm:p-6 flex flex-col items-center justify-center text-center shadow-inner relative min-h-[380px]">
            
            {isConnected ? (
              <div className="w-full space-y-4 animate-in fade-in zoom-in-95 duration-300">
                <div className="w-16 h-16 bg-gradient-to-tr from-emerald-500 to-teal-400 rounded-full flex items-center justify-center mx-auto shadow-[0_0_35px_rgba(16,185,129,0.45)] ring-4 ring-emerald-500/20">
                  <CheckCircle2 className="w-8 h-8 text-slate-950 stroke-[2.5]" />
                </div>

                <div className="space-y-1">
                  <h2 className="text-base sm:text-lg font-black text-white tracking-wide">
                    Dispositivo Conectado com Sucesso!
                  </h2>
                  <p className="text-xs text-slate-400 font-medium">
                    A instância <strong className="text-emerald-300">{instance?.display_name}</strong> está sincronizada e ativa.
                  </p>
                </div>

                {connectedNumber && (
                  <div className="inline-flex items-center gap-2 px-4 py-2 bg-[#111b21] border border-emerald-500/40 rounded-2xl text-emerald-300 font-black text-sm shadow-inner font-mono tracking-wider">
                    <Smartphone className="w-4 h-4 text-emerald-400" />
                    <span>+{connectedNumber}</span>
                  </div>
                )}

                {/* PAINEL DE TESTE DE ENVIO PARA SUPORTE X-POINT (11 4135-1987) */}
                <div className="bg-[#111b21] p-4 rounded-2xl border border-emerald-500/30 text-left space-y-2.5 shadow-inner">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Teste de Envio em Tempo Real</span>
                    </span>
                    <span className="text-[10px] font-bold text-emerald-400 font-mono">
                      Destino: 11 4135-1987
                    </span>
                  </div>

                  <p className="text-[11px] text-slate-300 leading-tight">
                    Clique no botão abaixo para disparar uma mensagem de teste para a caixa <strong>Suporte X-Point (11 4135-1987)</strong> e comprovar o funcionamento do WhatsApp.
                  </p>

                  <button
                    onClick={handleSendTestMessage}
                    disabled={testLoading}
                    className="w-full py-3 bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black rounded-xl text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-[0_6px_20px_rgba(16,185,129,0.35)] active:scale-95 cursor-pointer disabled:opacity-50"
                  >
                    {testLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin text-white" />
                    ) : testSuccess ? (
                      <CheckCircle className="w-4 h-4 text-white" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    <span>
                      {testLoading
                        ? 'Enviando Mensagem de Teste...'
                        : testSuccess
                        ? 'Mensagem Entregue com Sucesso!'
                        : 'Enviar Mensagem de Teste'}
                    </span>
                  </button>

                  {testSuccess && (
                    <div className="p-2.5 bg-emerald-500/20 border border-emerald-500/40 rounded-xl text-emerald-300 text-xs font-bold flex items-center gap-2 animate-in fade-in">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>Mensagem enviada com sucesso para a caixa Suporte X-Point!</span>
                    </div>
                  )}

                  {testError && (
                    <div className="p-2.5 bg-rose-500/20 border border-rose-500/40 rounded-xl text-rose-300 text-xs font-bold flex items-center gap-2 animate-in fade-in">
                      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                      <span>{testError}</span>
                    </div>
                  )}
                </div>

              </div>
            ) : connectMode === 'qr' ? (
              <div className="w-full flex flex-col items-center justify-center space-y-4">
                
                {actionLoading && !qrBase64 && !qrCodeData ? (
                  <div className="w-[220px] h-[220px] sm:w-[240px] sm:h-[240px] bg-[#111b21] rounded-[28px] border border-emerald-500/30 flex flex-col items-center justify-center gap-3 text-xs text-slate-300 shadow-inner p-4 animate-pulse">
                    <Loader2 className="w-10 h-10 animate-spin text-emerald-400" />
                    <span className="font-bold text-center leading-tight">
                      Gerando QR Code oficial...<br/>
                      <span className="text-[10px] text-slate-400 font-normal">Conectando aos servidores do WhatsApp</span>
                    </span>
                  </div>
                ) : qrBase64 ? (
                  <div className="p-3.5 bg-white rounded-[26px] shadow-[0_15px_50px_rgba(0,0,0,0.7)] inline-block ring-6 ring-emerald-500/25 transition-all hover:scale-[1.01] relative group">
                    <img src={qrBase64} alt="QR Code WhatsApp" className="w-[200px] h-[200px] sm:w-[220px] sm:h-[220px] rounded-xl object-contain" />
                  </div>
                ) : qrCodeData ? (
                  <div className="p-3.5 bg-white rounded-[26px] shadow-[0_15px_50px_rgba(0,0,0,0.7)] inline-block ring-6 ring-emerald-500/25 transition-all hover:scale-[1.01] relative group">
                    <QRCode value={qrCodeData} size={220} />
                  </div>
                ) : (
                  <div className="py-10 px-5 bg-[#111b21] rounded-[26px] border border-white/10 w-full space-y-3 shadow-inner">
                    <div className="w-12 h-12 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center mx-auto text-slate-400">
                      <Smartphone className="w-6 h-6" />
                    </div>
                    <p className="text-xs text-slate-400 font-semibold max-w-xs mx-auto">
                      Clique no botão abaixo para gerar o QR Code oficial de conexão.
                    </p>
                  </div>
                )}

                {(qrBase64 || qrCodeData) && (
                  <div className="inline-flex items-center gap-2 px-3.5 py-1 bg-[#111b21] border border-emerald-500/30 rounded-full text-[10px] font-black text-emerald-300 shadow-sm">
                    <RotateCw className={`w-3 h-3 text-emerald-400 ${isRenewingAuto ? 'animate-spin' : ''}`} />
                    <span>{qrCountdown > 0 ? `Próximo QR do WhatsApp em até ${qrCountdown}s` : 'Aguardando atualização do servidor'}</span>
                    <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-ping" />
                  </div>
                )}

                <button
                  onClick={() => handleGenerateQr(true, false)}
                  disabled={actionLoading || statusStep === 3}
                  className="w-full max-w-xs py-3.5 bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black rounded-2xl text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-[0_8px_25px_rgba(16,185,129,0.35)] hover:shadow-[0_12px_30px_rgba(16,185,129,0.45)] active:scale-95 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${actionLoading ? 'animate-spin' : ''}`} />
                  <span>{qrCodeData || qrBase64 ? 'Atualizar QR sem reiniciar' : 'Iniciar conexão'}</span>
                </button>

              </div>
            ) : (
              <div className="w-full max-w-xs space-y-4 animate-in fade-in zoom-in-95 duration-200">
                <div className="text-left space-y-1.5">
                  <label className="block text-[10px] font-black text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                    <PhoneCall size={12} className="text-emerald-400" />
                    <span>Número do Celular com DDD</span>
                  </label>
                  <input
                    type="text"
                    value={pairingPhone}
                    onChange={(e) => setPairingPhone(e.target.value)}
                    placeholder="5511999999999"
                    className="w-full bg-[#111b21] border border-white/10 rounded-2xl px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 transition-all font-mono shadow-inner font-bold"
                  />
                </div>

                <button
                  onClick={handleGeneratePairingCode}
                  disabled={actionLoading || !pairingPhone}
                  className="w-full py-3.5 bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black rounded-2xl text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-all shadow-[0_8px_25px_rgba(16,185,129,0.35)] active:scale-95 cursor-pointer disabled:opacity-50"
                >
                  {actionLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Key className="w-3.5 h-3.5" />}
                  <span>Gerar Código de 8 Dígitos</span>
                </button>

                {pairingCode && (
                  <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-[24px] space-y-2.5 text-center animate-in fade-in zoom-in-95 duration-200 shadow-lg">
                    <p className="text-[10px] text-emerald-300 font-black uppercase tracking-wider">
                      Digite este código no seu celular:
                    </p>
                    <div className="text-2xl sm:text-3xl font-black text-white tracking-[0.3em] font-mono bg-[#111b21] py-3 rounded-2xl border border-emerald-500/40 shadow-inner">
                      {pairingCode}
                    </div>
                    <button
                      onClick={copyPairingCode}
                      className="w-full py-2 bg-white/5 hover:bg-white/10 text-emerald-300 border border-emerald-500/30 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-95"
                    >
                      {copiedPairing ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-slate-400" />}
                      <span>{copiedPairing ? 'Copiado!' : 'Copiar Código'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

          </div>

        </div>

      </div>

      <aside id="connection-live-logs" aria-label="Logs de conexão em tempo real" className="w-full min-w-0 bg-[#111b21] border border-white/15 rounded-[28px] p-5 shadow-2xl space-y-4 text-left flex flex-col xl:sticky xl:top-6 max-h-[800px] select-text">
            <div className="flex items-center gap-3 pr-8">
              <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-emerald-600 to-teal-500 flex items-center justify-center text-white shadow-lg shadow-emerald-500/25 border border-white/20 shrink-0">
                <Activity className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-black text-white leading-tight">
                  Conexão em tempo real
                </h3>
                <p className="text-xs text-emerald-400 font-bold truncate">
                  Instância: {instance?.display_name || activeInstanceId}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between bg-[#0c1317] px-3.5 py-2 rounded-xl border border-white/10 text-xs">
              <span className="text-emerald-300 font-medium flex items-center gap-1.5"><span className="w-2 h-2 bg-emerald-400 rounded-full animate-pulse" />{liveLogs ? 'Ao vivo + consulta a cada 2,5s' : 'Consulta automática a cada 2,5s'}</span>
              <button
                onClick={fetchConnectionLogs}
                disabled={loadingLogs}
                className="px-2.5 py-1 bg-white/5 hover:bg-white/10 text-emerald-400 font-bold rounded-lg border border-white/10 flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
              >
                <RefreshCw className={`w-3 h-3 ${loadingLogs ? 'animate-spin' : ''}`} />
                <span>Atualizar</span>
              </button>
            </div>

            <p className="text-[10px] text-slate-400">Fonte: {logsSource} • Atualizado: {logsUpdatedAt ? new Date(logsUpdatedAt).toLocaleTimeString('pt-BR') : 'aguardando'}</p>
            {logSyncError && <p role="status" className="text-xs text-amber-300">{logSyncError}</p>}
            {engineDiagnostic && (
              <div className="rounded-xl border border-emerald-500/25 bg-[#0c1317] p-3 text-xs space-y-1 break-words">
                <p className="font-bold text-emerald-300">Node {engineDiagnostic.serverVersion || '—'} • {engineDiagnostic.nodeId || '—'}</p>
                <p>WhatsApp: {engineDiagnostic.authenticated ? 'autenticado' : engineDiagnostic.handshakeProtected ? 'autenticando' : engineDiagnostic.retryAllowed ? 'tentativa encerrada' : 'aguardando leitura'} • Socket {engineDiagnostic.wsOpen ? 'aberto' : 'fechado'}</p>
                <p>{engineDiagnostic.message || serverIssue}</p>
                <p className="text-slate-400">Tempo da tentativa: {Math.round((engineDiagnostic.elapsedMs || 0)/1000)}s • QR #{engineDiagnostic.qrSequence || 0}</p>
                {engineDiagnostic.http && <p>HTTP {engineDiagnostic.http.status} • {engineDiagnostic.http.ms}ms</p>}
                {engineDiagnostic.lastDisconnect && <p className="text-amber-300">Último encerramento: {engineDiagnostic.lastDisconnect.code || 'sem código'} • {engineDiagnostic.lastDisconnect.reason}</p>}
                {engineDiagnostic.httpError && <p className="text-rose-300">{engineDiagnostic.httpError}</p>}
                <p className="text-[10px] text-slate-500 font-mono">Tentativa: {engineDiagnostic.attemptId || '—'}</p>
                <p className="text-slate-300">{engineDiagnostic.nextAction}</p>
              </div>
            )}

            <div className="flex-1 overflow-y-auto custom-scrollbar space-y-2.5 pr-1 min-h-[220px]">
              {loadingLogs && connectionLogs.length === 0 ? (
                <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs font-bold">
                  <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                  <span>Carregando logs do servidor...</span>
                </div>
              ) : connectionLogs.length === 0 ? (
                <div className="py-12 text-center text-slate-500 text-xs font-medium space-y-2">
                  <Terminal className="w-8 h-8 mx-auto text-slate-600" />
                  <p>Nenhuma tentativa de conexão registrada ainda para esta instância.</p>
                </div>
              ) : (
                connectionLogs.map((log) => {
                  const isErr = log.level === 'error' || log.payload?.event_type === 'connection_error' || (log.payload?.event_type === 'connection_closed' && ['error', 'expired'].includes(log.payload?.details?.phase || ''));
                  const isSucc = log.payload?.event_type === 'connection_success' || log.message.includes('sucesso');
                  const logDate = new Date(log.created_at).toLocaleTimeString('pt-BR', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    day: '2-digit',
                    month: '2-digit'
                  });

                  return (
                    <div
                      key={log.id}
                      className={`p-3 rounded-2xl border text-xs space-y-1 transition-all ${
                        isSucc
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                          : isErr
                          ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                          : 'bg-[#0c1317] border-white/10 text-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider flex items-center gap-1 ${
                          isSucc
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                            : isErr
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                            : 'bg-white/10 text-slate-300'
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${isSucc ? 'bg-emerald-400' : isErr ? 'bg-rose-400' : 'bg-slate-400'}`} />
                          {isSucc ? 'Conectado' : isErr ? 'Falha / Erro' : ({ connection_request: 'Solicitação recebida', qr_ready: 'QR disponível', scanning_detected: 'Leitura detectada', syncing_keys: 'Sincronizando chaves', connection_closed: 'Socket encerrado', qr_refresh_preserved: 'Sessão preservada' } as Record<string, string>)[log.payload?.event_type || ''] || 'Evento'}
                        </span>
                        <span className="text-[10px] text-slate-400 font-mono flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          <span>{logDate}</span>
                        </span>
                      </div>
                      <p className="text-[11px] font-medium leading-relaxed pt-0.5">
                        {log.message}
                      </p>
                      {log.payload?.details && <p className="text-[10px] text-slate-400 font-mono break-words">{log.payload.node || 'Node'} • {log.payload.details.phase || log.payload.status} • {Math.round((log.payload.details.elapsedMs || 0)/1000)}s {log.payload.details.reason ? `• código ${log.payload.details.reason}` : ''}<br/>Tentativa: {log.payload.details.attemptId || 'log anterior'} • Req: {log.payload.details.requestId || '—'}</p>}
                      {log.payload?.error && (
                        <p className="text-[10px] text-rose-400 font-mono bg-black/30 p-1.5 rounded-lg">
                          Detalhes: {log.payload.error}
                        </p>
                      )}
                    </div>
                  );
                })
              )}
            </div>

      </aside>
      </div>

      {/* MODAL DE INSTALAÇÃO */}
      {showInstallModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 select-none animate-in fade-in duration-200">
          <div className="w-full max-w-md bg-[#111b21] border border-white/15 rounded-[32px] p-6 shadow-2xl space-y-5 text-left relative overflow-hidden">
            
            <button
              onClick={() => setShowInstallModal(false)}
              className="absolute top-5 right-5 w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white transition-all cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl overflow-hidden shadow-lg shadow-emerald-500/25 border border-white/20 shrink-0 bg-black">
                <img src="/icon.png" alt="ConectaZap" className="w-full h-full object-cover" />
              </div>
              <div>
                <h3 className="text-base font-black text-white leading-tight">
                  Instalar ConectaZap
                </h3>
                <p className="text-xs text-emerald-400 font-bold">
                  {instance?.display_name}
                </p>
              </div>
            </div>

            <div className="flex bg-[#0c1317] p-1 rounded-xl border border-white/10 text-[11px] font-black">
              <button
                onClick={() => setInstallPlatform('ios')}
                className={`flex-1 py-2 rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                  installPlatform === 'ios'
                    ? 'bg-white/15 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>iPhone / iOS</span>
              </button>
              <button
                onClick={() => setInstallPlatform('android')}
                className={`flex-1 py-2 rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                  installPlatform === 'android'
                    ? 'bg-white/15 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>Android</span>
              </button>
              <button
                onClick={() => setInstallPlatform('desktop')}
                className={`flex-1 py-2 rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                  installPlatform === 'desktop'
                    ? 'bg-white/15 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>Computador</span>
              </button>
            </div>

            {installPlatform === 'ios' && (
              <div className="space-y-3 bg-[#0c1317] p-4 rounded-2xl border border-white/5 text-xs">
                <div className="flex items-start gap-3">
                  <div className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0 text-xs">1</div>
                  <p className="text-slate-300">
                    No Safari do iPhone/iPad, toque no ícone <strong className="text-white inline-flex items-center gap-1"><Share2 className="w-3.5 h-3.5 text-emerald-400 inline" /> Compartilhar</strong> na barra inferior.
                  </p>
                </div>
                <div className="flex items-start gap-3">
                  <div className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0 text-xs">2</div>
                  <p className="text-slate-300">
                    Role as opções para cima e toque em <strong className="text-white inline-flex items-center gap-1"><PlusCircle className="w-3.5 h-3.5 text-emerald-400 inline" /> Adicionar à Tela de Início</strong>.
                  </p>
                </div>
                <div className="flex items-start gap-3">
                  <div className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0 text-xs">3</div>
                  <p className="text-slate-300">
                    Toque em <strong className="text-emerald-400">Adicionar</strong> no canto superior direito. O ícone do ConectaZap estará na sua tela inicial!
                  </p>
                </div>
              </div>
            )}

            {installPlatform === 'android' && (
              <div className="space-y-3 bg-[#0c1317] p-4 rounded-2xl border border-white/5 text-xs">
                {deferredPrompt ? (
                  <div className="text-center space-y-3">
                    <p className="text-slate-300">
                      Seu navegador suporta a instalação direta em 1 toque.
                    </p>
                    <button
                      onClick={handleInstallClick}
                      className="w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black rounded-xl text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/30"
                    >
                      <Download className="w-4 h-4" />
                      <span>Instalar Aplicativo Agora</span>
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start gap-3">
                      <div className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0 text-xs">1</div>
                      <p className="text-slate-300">
                        Toque no menu de <strong className="text-white">três pontinhos (⋮)</strong> no canto superior direito do Chrome.
                      </p>
                    </div>
                    <div className="flex items-start gap-3">
                      <div className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0 text-xs">2</div>
                      <p className="text-slate-300">
                        Selecione a opção <strong className="text-white">"Instalar aplicativo"</strong> ou <strong className="text-white">"Adicionar à tela inicial"</strong>.
                      </p>
                    </div>
                  </>
                )}
              </div>
            )}

            {installPlatform === 'desktop' && (
              <div className="space-y-3 bg-[#0c1317] p-4 rounded-2xl border border-white/5 text-xs">
                {deferredPrompt ? (
                  <div className="text-center space-y-3 pt-1">
                    <p className="text-slate-300">
                      Instale o ConectaZap na sua Área de Trabalho para acesso rápido.
                    </p>
                    <button
                      onClick={handleInstallClick}
                      className="w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black rounded-xl text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/30"
                    >
                      <Download className="w-4 h-4" />
                      <span>Instalar na Área de Trabalho</span>
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start gap-3">
                      <div className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0 text-xs">1</div>
                      <p className="text-slate-300">
                        Clique no ícone de <strong className="text-white">Instalar App</strong> no lado direito da barra de endereço do Chrome ou Edge.
                      </p>
                    </div>
                    <div className="flex items-start gap-3">
                      <div className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 font-black flex items-center justify-center shrink-0 text-xs">2</div>
                      <p className="text-slate-300">
                        Ou clique nos <strong className="text-white">três pontinhos (⋮)</strong> ➔ <strong className="text-white">"Salvar e compartilhar"</strong> ➔ <strong className="text-white">"Instalar ConectaZap como app"</strong>.
                      </p>
                    </div>
                  </>
                )}
              </div>
            )}

            <button
              onClick={() => setShowInstallModal(false)}
              className="w-full py-3 bg-white/10 hover:bg-white/15 text-slate-200 font-black rounded-2xl text-xs uppercase tracking-wider transition-all cursor-pointer border border-white/10"
            >
              Entendi, Fechar
            </button>

          </div>
        </div>
      )}

    </div>
  );
}
