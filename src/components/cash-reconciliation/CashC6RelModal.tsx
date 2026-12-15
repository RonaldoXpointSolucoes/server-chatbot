import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileKey2,
  FileSpreadsheet,
  KeyRound,
  Landmark,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
  Zap
} from 'lucide-react';
import {
  C6BankCredentialsInput,
  C6BankEnvironment,
  C6BankRedactedConfig,
  C6HomologationStepResult,
  C6HomologationTestResult,
  C6NormalizedChargeback,
  C6RelSyncResponse,
  createEmptyC6RedactedConfig,
  fetchC6BankConfig,
  saveC6BankConfig,
  syncC6BankReports,
  testC6BankHomologation
} from '../../services/cashC6BankService';
import { ParsedCashFileResult, formatCents } from '../../types/cashReconciliation';
import { parseUploadedCashFile } from '../../utils/cashFileParsers.mjs';
import {
  C6_CREDENTIAL_FIELD_GUIDES,
  convertC6SyncPayloadToUploadedItems,
  inspectC6PemUploadClientSide,
  normalizeC6ChargebackRecord,
  parsePaygoEdiContent,
  resolveC6RelSyncDateWindow,
  validateC6ClientIdInput
} from '../../utils/cashC6IntegrationHelper.mjs';
import {
  extractCashErrorMessage,
  formatDateBr
} from '../../utils/cashReconciliationServiceHelper.mjs';

export type CashC6RelModalTab = 'credentials' | 'capture' | 'edi';

interface C6QuickStepSpec {
  stepNumber: number;
  title: string;
  description: string;
}

interface C6SubFieldGuideSpec {
  label: string;
  whereToFind: string;
  howToFill: string;
}

interface C6FieldGuideSpec {
  whereToFind: string;
  howToFill: string;
  formatExample: string;
  importantNote: string;
}

interface C6CredentialFieldGuidesCatalog {
  quickSteps: C6FieldGuideSpec & { steps: ReadonlyArray<C6QuickStepSpec> };
  environment: C6FieldGuideSpec;
  oneClickToggle: C6FieldGuideSpec;
  clientId: C6FieldGuideSpec;
  clientSecret: C6FieldGuideSpec;
  mtlsPairOverview: C6FieldGuideSpec;
  publicCertCrt: C6FieldGuideSpec;
  privateKeyRsa: C6FieldGuideSpec;
  cnpj: C6FieldGuideSpec;
  accountId: C6FieldGuideSpec;
  paygoOptional: C6FieldGuideSpec & {
    subFields: {
      token: C6SubFieldGuideSpec;
      email: C6SubFieldGuideSpec;
      password: C6SubFieldGuideSpec;
    };
  };
}

interface C6ClientIdValidationResult {
  valid: boolean;
  status: 'empty' | 'looks_like_email' | 'looks_like_uuid' | 'custom_id';
  warningMessage: string;
}

interface C6PemClientInspectionResult {
  ok: boolean;
  code: 'NOT_PEM_OR_PFX' | 'SWAPPED_KEY_IN_CERT' | 'SWAPPED_CERT_IN_KEY' | 'VALID_PEM';
  message?: string;
  detectedEnvironmentHint?: 'sandbox' | 'production' | null;
}

const FIELD_GUIDES = C6_CREDENTIAL_FIELD_GUIDES as C6CredentialFieldGuidesCatalog;

export interface CashC6RelModalProps {
  isOpen: boolean;
  tenantId: string;
  tenantName?: string;
  companyCnpj?: string;
  pdvApiKey?: string;
  referenceDateIso?: string;
  defaultStartDateIso?: string;
  defaultEndDateIso?: string;
  initialTab?: CashC6RelModalTab;
  initialConfig?: C6BankRedactedConfig | null;
  rulesConfig?: Record<string, unknown>;
  onClose: () => void;
  onConfigUpdated?: (nextConfig: C6BankRedactedConfig) => void;
  onApplySyncResult?: (syncResponse: C6RelSyncResponse) => Promise<void> | void;
  onApplyEdiParsedFile?: (parsedFile: ParsedCashFileResult) => Promise<void> | void;
}

const HOMOLOGATION_STEP_META: Array<{
  key: keyof C6HomologationTestResult['steps'];
  title: string;
  fallbackHint: string;
}> = [
  {
    key: 'certCheck',
    title: 'Certificado X.509 (.crt + .key)',
    fallbackHint: 'Validação criptográfica RSA e paridade de chave privada'
  },
  {
    key: 'mtlsHandshake',
    title: 'mTLS Handshake',
    fallbackHint: 'Túnel TLS mútuo autenticado com o host BaaS C6 Bank'
  },
  {
    key: 'oauthToken',
    title: 'OAuth2 Token (/v1/auth)',
    fallbackHint: 'Emissão de access_token client_credentials e escopos'
  },
  {
    key: 'statementEndpoint',
    title: 'Extrato Conta (/v1/statement)',
    fallbackHint: 'Leitura de movimentações bancárias e geração OFX 336'
  },
  {
    key: 'pixEndpoint',
    title: 'PIX (/v2/pix/pix & /cob)',
    fallbackHint: 'Consulta de PIX recebidos, cobranças e devoluções'
  },
  {
    key: 'c6PayEndpoint',
    title: 'C6 Pay / Chargebacks',
    fallbackHint: 'Transações, agenda de recebíveis C6 Pay e EDI PayGo'
  }
];

export function CashC6RelModal({
  isOpen,
  tenantId,
  tenantName = 'Empresa Atual',
  companyCnpj = '',
  pdvApiKey = '',
  referenceDateIso = '',
  defaultStartDateIso = '',
  defaultEndDateIso = '',
  initialTab = 'credentials',
  initialConfig = null,
  rulesConfig,
  onClose,
  onConfigUpdated,
  onApplySyncResult,
  onApplyEdiParsedFile
}: CashC6RelModalProps) {
  const autoWindow = useMemo(
    () => resolveC6RelSyncDateWindow(referenceDateIso) as { startDate: string; endDate: string },
    [referenceDateIso]
  );

  const [activeTab, setActiveTab] = useState<CashC6RelModalTab>(initialTab);
  const [config, setConfig] = useState<C6BankRedactedConfig>(
    () => initialConfig || createEmptyC6RedactedConfig(tenantId)
  );
  const [isLoadingConfig, setIsLoadingConfig] = useState<boolean>(false);
  const [needsServerDeploy, setNeedsServerDeploy] = useState<boolean>(false);

  // Campos da Aba 1 (Homologação & Credenciais mTLS)
  const [environment, setEnvironment] = useState<C6BankEnvironment>(
    initialConfig?.environment || 'sandbox'
  );
  const [enabled, setEnabled] = useState<boolean>(initialConfig?.enabled ?? true);
  const [clientId, setClientId] = useState<string>(initialConfig?.clientId || '');
  const [clientSecret, setClientSecret] = useState<string>('');
  const [showSecret, setShowSecret] = useState<boolean>(false);
  const [certPem, setCertPem] = useState<string>('');
  const [certFileName, setCertFileName] = useState<string>('');
  const [keyPem, setKeyPem] = useState<string>('');
  const [keyFileName, setKeyFileName] = useState<string>('');
  const [showPastePem, setShowPastePem] = useState<boolean>(false);
  const [cnpjInput, setCnpjInput] = useState<string>(initialConfig?.cnpj || companyCnpj || '');
  const [accountId, setAccountId] = useState<string>(initialConfig?.accountId || '');
  const [paygoToken, setPaygoToken] = useState<string>('');
  const [paygoEmail, setPaygoEmail] = useState<string>('');
  const [paygoPassword, setPaygoPassword] = useState<string>('');
  const [showPaygoExtra, setShowPaygoExtra] = useState<boolean>(false);
  const [showPaygoSecrets, setShowPaygoSecrets] = useState<boolean>(false);
  const [showQuickGuide, setShowQuickGuide] = useState<boolean>(
    () => !Boolean(initialConfig?.configured)
  );

  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<C6HomologationTestResult | null>(null);

  // Campos da Aba 2 (Capturar C6-Rel Agora)
  const [syncStartDate, setSyncStartDate] = useState<string>(
    defaultStartDateIso || autoWindow.startDate
  );
  const [syncEndDate, setSyncEndDate] = useState<string>(
    defaultEndDateIso || autoWindow.endDate
  );
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncResponse, setLastSyncResponse] = useState<C6RelSyncResponse | null>(null);

  // Campos da Aba 3 (Importar Arquivo EDI PayGo / Chargebacks)
  const [ediPasteText, setEdiPasteText] = useState<string>('');
  const [ediFileName, setEdiFileName] = useState<string>('');
  const [isParsingEdi, setIsParsingEdi] = useState<boolean>(false);
  const [parsedEdiResult, setParsedEdiResult] = useState<ParsedCashFileResult | null>(null);

  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const crtInputRef = useRef<HTMLInputElement | null>(null);
  const keyInputRef = useRef<HTMLInputElement | null>(null);
  const ediFileInputRef = useRef<HTMLInputElement | null>(null);
  const quickGuideTouchedRef = useRef<boolean>(false);

  const clientIdValidation = useMemo(
    () => validateC6ClientIdInput(clientId) as C6ClientIdValidationResult,
    [clientId]
  );

  const certPemInspection = useMemo(
    () =>
      certPem.trim()
        ? (inspectC6PemUploadClientSide(certPem, 'cert') as C6PemClientInspectionResult)
        : null,
    [certPem]
  );

  const keyPemInspection = useMemo(
    () =>
      keyPem.trim()
        ? (inspectC6PemUploadClientSide(keyPem, 'key') as C6PemClientInspectionResult)
        : null,
    [keyPem]
  );

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab(initialTab);
    setFeedbackBanner(null);
    setSyncStartDate(defaultStartDateIso || autoWindow.startDate);
    setSyncEndDate(defaultEndDateIso || autoWindow.endDate);
    quickGuideTouchedRef.current = false;
    setShowQuickGuide(!Boolean(initialConfig?.configured));
  }, [isOpen, initialTab, defaultStartDateIso, defaultEndDateIso, autoWindow.startDate, autoWindow.endDate, initialConfig?.configured]);

  useEffect(() => {
    if (!isOpen || !tenantId) return;
    let cancelled = false;
    setIsLoadingConfig(true);
    void fetchC6BankConfig({ tenantId, apiKey: pdvApiKey })
      .then((res) => {
        if (cancelled) return;
        setConfig(res.config);
        setEnvironment(res.config.environment || 'sandbox');
        setEnabled(res.config.enabled ?? true);
        if (res.config.clientId) setClientId(res.config.clientId);
        if (res.config.cnpj || companyCnpj) setCnpjInput(res.config.cnpj || companyCnpj);
        if (res.config.accountId) setAccountId(res.config.accountId);
        if (!quickGuideTouchedRef.current) {
          setShowQuickGuide(!Boolean(res.config.configured));
        }
        setNeedsServerDeploy(Boolean(res.needsServerDeploy));
        onConfigUpdated?.(res.config);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingConfig(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, tenantId, pdvApiKey, companyCnpj]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const buildInlineCredentials = useCallback((): C6BankCredentialsInput => {
    const hasPaygoFields = Boolean(
      paygoToken.trim() || paygoEmail.trim() || paygoPassword.trim()
    );
    return {
      enabled,
      environment,
      ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
      ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
      ...(certPem.trim() ? { certPem: certPem.trim() } : {}),
      ...(keyPem.trim() ? { keyPem: keyPem.trim() } : {}),
      accountId: accountId.trim(),
      cnpj: cnpjInput.replace(/\D/g, ''),
      ...(hasPaygoFields
        ? {
            paygoConfig: {
              environment,
              ...(paygoToken.trim() ? { token: paygoToken.trim() } : {}),
              ...(paygoEmail.trim() ? { email: paygoEmail.trim() } : {}),
              ...(paygoPassword.trim() ? { password: paygoPassword.trim() } : {}),
              ...(cnpjInput.replace(/\D/g, '') ? { merchantCnpj: cnpjInput.replace(/\D/g, '') } : {})
            }
          }
        : {})
    };
  }, [
    enabled,
    environment,
    clientId,
    clientSecret,
    certPem,
    keyPem,
    accountId,
    cnpjInput,
    paygoToken,
    paygoEmail,
    paygoPassword
  ]);

  const handlePickPemFile = async (
    file: File | undefined | null,
    target: 'cert' | 'key'
  ) => {
    if (!file) return;
    try {
      const content = (await file.text()).trim();
      const pemCheck = inspectC6PemUploadClientSide(
        content,
        target
      ) as C6PemClientInspectionResult;
      if (!pemCheck.ok) {
        setFeedbackBanner({
          type: 'error',
          message: `Arquivo "${file.name}": ${pemCheck.message || 'Formato PEM inválido.'}`
        });
        return;
      }
      if (target === 'cert') {
        setCertPem(content);
        setCertFileName(file.name);
        if (pemCheck.detectedEnvironmentHint === 'sandbox' && environment !== 'sandbox') {
          setEnvironment('sandbox');
          setFeedbackBanner({
            type: 'info',
            message: `O certificado "${file.name}" é do ambiente Sandbox do C6 Bank — alteramos o ambiente automaticamente para Sandbox (Homologação).`
          });
          return;
        }
      } else {
        setKeyPem(content);
        setKeyFileName(file.name);
      }
      setFeedbackBanner(null);
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Não foi possível ler o arquivo selecionado.')
      });
    } finally {
      if (target === 'cert' && crtInputRef.current) crtInputRef.current.value = '';
      if (target === 'key' && keyInputRef.current) keyInputRef.current.value = '';
    }
  };

  const handleSaveConfig = async () => {
    if (!tenantId) return;
    const creds = buildInlineCredentials();
    const candidateClientId = creds.clientId || config.clientId || '';
    if (!candidateClientId) {
      setFeedbackBanner({
        type: 'error',
        message: 'Informe o Client ID (código UUID de 36 caracteres) fornecido pelo Portal C6 Developers.'
      });
      return;
    }
    const idCheck = validateC6ClientIdInput(candidateClientId) as C6ClientIdValidationResult;
    if (idCheck.status === 'looks_like_email' || (creds.clientId && !idCheck.valid)) {
      setFeedbackBanner({
        type: 'error',
        message:
          idCheck.warningMessage ||
          'O Client ID informado é inválido. Use o código UUID de 36 caracteres do Portal C6 Developers.'
      });
      return;
    }
    if (!creds.clientSecret && !config.hasClientSecret) {
      setFeedbackBanner({
        type: 'error',
        message: 'Informe o Client Secret do C6 Bank na primeira configuração.'
      });
      return;
    }
    if (creds.certPem) {
      const certCheck = inspectC6PemUploadClientSide(
        creds.certPem,
        'cert'
      ) as C6PemClientInspectionResult;
      if (!certCheck.ok) {
        setFeedbackBanner({
          type: 'error',
          message: certCheck.message || 'Certificado Público (.crt) em formato inválido.'
        });
        return;
      }
    }
    if (creds.keyPem) {
      const keyCheck = inspectC6PemUploadClientSide(
        creds.keyPem,
        'key'
      ) as C6PemClientInspectionResult;
      if (!keyCheck.ok) {
        setFeedbackBanner({
          type: 'error',
          message: keyCheck.message || 'Chave Privada (.key) em formato inválido.'
        });
        return;
      }
    }
    if ((!creds.certPem || !creds.keyPem) && !config.hasCertificate) {
      setFeedbackBanner({
        type: 'error',
        message: 'Selecione os 2 arquivos mTLS da API C6 Bank: Certificado Público (.crt) e Chave Privada (.key).'
      });
      return;
    }

    setIsSaving(true);
    setFeedbackBanner(null);
    try {
      const res = await saveC6BankConfig({
        tenantId,
        apiKey: pdvApiKey,
        credentials: creds
      });
      setConfig(res.config);
      setNeedsServerDeploy(Boolean(res.needsServerDeploy));
      onConfigUpdated?.(res.config);
      if (res.ok) {
        setClientSecret('');
        setFeedbackBanner({ type: 'success', message: res.message });
      } else {
        setFeedbackBanner({ type: 'info', message: res.message });
      }
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Falha ao salvar configuração mTLS do C6 Bank.')
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleRunHomologationTest = async () => {
    if (!tenantId) return;
    const inline = buildInlineCredentials();
    const candidateClientId = inline.clientId || config.clientId || '';
    if (candidateClientId) {
      const idCheck = validateC6ClientIdInput(candidateClientId) as C6ClientIdValidationResult;
      if (idCheck.status === 'looks_like_email' || (inline.clientId && !idCheck.valid)) {
        setFeedbackBanner({
          type: 'error',
          message:
            idCheck.warningMessage ||
            'Corrija o Client ID antes de testar: informe o UUID de 36 caracteres do Portal C6 Developers.'
        });
        return;
      }
    }
    if (inline.certPem) {
      const certCheck = inspectC6PemUploadClientSide(
        inline.certPem,
        'cert'
      ) as C6PemClientInspectionResult;
      if (!certCheck.ok) {
        setFeedbackBanner({
          type: 'error',
          message: certCheck.message || 'Certificado Público (.crt) inválido.'
        });
        return;
      }
    }
    if (inline.keyPem) {
      const keyCheck = inspectC6PemUploadClientSide(
        inline.keyPem,
        'key'
      ) as C6PemClientInspectionResult;
      if (!keyCheck.ok) {
        setFeedbackBanner({
          type: 'error',
          message: keyCheck.message || 'Chave Privada (.key) inválida.'
        });
        return;
      }
    }

    setIsTesting(true);
    setFeedbackBanner(null);
    try {
      const res = await testC6BankHomologation({
        tenantId,
        apiKey: pdvApiKey,
        inlineCredentials: inline
      });
      setTestResult(res);
      setNeedsServerDeploy(Boolean(res.needsServerDeploy));
      if (res.certInfo) {
        const nextCfg: C6BankRedactedConfig = {
          ...config,
          certInfo: res.certInfo,
          lastTestAt: new Date().toISOString(),
          lastTestOk: res.ok
        };
        setConfig(nextCfg);
        onConfigUpdated?.(nextCfg);
      }
      setFeedbackBanner({
        type: res.ok ? 'success' : res.needsServerDeploy ? 'info' : 'error',
        message: res.message
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Falha ao testar homologação C6 Bank mTLS.')
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleExecuteSyncNow = async (useQuickCaixaWindow = false) => {
    if (!tenantId) return;
    const targetStart = useQuickCaixaWindow ? autoWindow.startDate : syncStartDate;
    const targetEnd = useQuickCaixaWindow ? autoWindow.endDate : syncEndDate;
    if (!targetStart || !targetEnd) {
      setFeedbackBanner({
        type: 'error',
        message: 'Informe o período inicial e final para capturar os relatórios do C6 Bank.'
      });
      return;
    }
    if (useQuickCaixaWindow) {
      setSyncStartDate(targetStart);
      setSyncEndDate(targetEnd);
    }

    setIsSyncing(true);
    setFeedbackBanner(null);
    try {
      const inline = buildInlineCredentials();
      const hasInlineSecretOrCert = Boolean(
        inline.certPem || inline.keyPem || inline.clientSecret || inline.paygoConfig
      );
      const syncRes = await syncC6BankReports({
        tenantId,
        startDate: targetStart <= targetEnd ? targetStart : targetEnd,
        endDate: targetStart <= targetEnd ? targetEnd : targetStart,
        apiKey: pdvApiKey,
        ...(hasInlineSecretOrCert ? { inlineCredentials: inline } : {})
      });
      setLastSyncResponse(syncRes);
      if (onApplySyncResult) {
        await onApplySyncResult(syncRes);
      }
      setFeedbackBanner({
        type: 'success',
        message: `Captura C6-Rel concluída (${formatDateBr(syncRes.startDate)} a ${formatDateBr(syncRes.endDate)}) e aplicada na conciliação!`
      });
    } catch (err: unknown) {
      const msg = extractCashErrorMessage(err, 'Erro ao capturar relatórios C6-Rel.');
      if (msg.includes('Deploy Server')) setNeedsServerDeploy(true);
      setFeedbackBanner({ type: 'error', message: msg });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleEdiFileUpload = async (file: File | undefined | null) => {
    if (!file) return;
    setIsParsingEdi(true);
    setFeedbackBanner(null);
    try {
      const lower = file.name.toLowerCase();
      const isBinary = lower.endsWith('.xlsx') || lower.endsWith('.xls');
      let parsed: ParsedCashFileResult;
      if (isBinary) {
        const arrayBuffer = await file.arrayBuffer();
        parsed = (await parseUploadedCashFile({
          fileName: file.name,
          arrayBuffer,
          ...(rulesConfig ? { rulesConfig } : {})
        })) as ParsedCashFileResult;
      } else {
        const textContent = await file.text();
        setEdiPasteText(textContent.slice(0, 60000));
        parsed = (await parseUploadedCashFile({
          fileName: file.name,
          textContent,
          ...(rulesConfig ? { rulesConfig } : {})
        })) as ParsedCashFileResult;
      }

      if (parsed.status !== 'ok') {
        setFeedbackBanner({
          type: 'error',
          message: parsed.errorMessage || 'Formato de arquivo EDI/Chargeback não reconhecido.'
        });
        setParsedEdiResult(null);
        return;
      }
      setEdiFileName(file.name);
      setParsedEdiResult(parsed);
      const cbCount = Array.isArray(parsed.summary?.ediChargebacks)
        ? (parsed.summary.ediChargebacks as unknown[]).length
        : 0;
      setFeedbackBanner({
        type: 'success',
        message: `Arquivo "${file.name}" interpretado com sucesso: ${parsed.rows.length} venda(s) e ${cbCount} chargeback(s)/ajuste(s)!`
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Falha ao ler arquivo EDI PayGo.')
      });
    } finally {
      setIsParsingEdi(false);
      if (ediFileInputRef.current) ediFileInputRef.current.value = '';
    }
  };

  const handleParsePastedEdi = () => {
    const clean = ediPasteText.trim();
    if (!clean) {
      setFeedbackBanner({
        type: 'error',
        message: 'Cole o conteúdo JSON, EDI posicional (A0/CV/CB/T9) ou CSV da PayGo/C6 Pay antes de analisar.'
      });
      return;
    }
    setIsParsingEdi(true);
    setFeedbackBanner(null);
    try {
      const name =
        ediFileName ||
        (clean.startsWith('{') || clean.startsWith('[')
          ? `PayGo_EDI_${autoWindow.startDate}.json`
          : `PayGo_EDI_${autoWindow.startDate}.edi`);
      const parsed = parsePaygoEdiContent(clean, { fileName: name }) as ParsedCashFileResult;
      if (parsed.status !== 'ok' || (parsed.rows.length === 0 && !(Array.isArray(parsed.summary?.ediChargebacks) && parsed.summary.ediChargebacks.length > 0))) {
        setFeedbackBanner({
          type: 'error',
          message: 'Nenhum registro de venda (CV/sales) ou chargeback (CB/CC/AJ/chargebacks) encontrado no texto colado.'
        });
        setParsedEdiResult(null);
        return;
      }
      setEdiFileName(name);
      setParsedEdiResult(parsed);
      const cbCount = Array.isArray(parsed.summary?.ediChargebacks)
        ? (parsed.summary.ediChargebacks as unknown[]).length
        : 0;
      setFeedbackBanner({
        type: 'success',
        message: `Conteúdo EDI interpretado: ${parsed.rows.length} venda(s) e ${cbCount} chargeback(s)/ajuste(s)!`
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Conteúdo EDI/JSON inválido.')
      });
    } finally {
      setIsParsingEdi(false);
    }
  };

  const ediPreviewSummary = useMemo(() => {
    if (!parsedEdiResult) return null;
    const rows = Array.isArray(parsedEdiResult.rows)
      ? (parsedEdiResult.rows as Array<Record<string, unknown>>)
      : [];
    const approved = rows.filter((r) => Boolean(r?.isApproved));
    const grossCents = approved.reduce((s, r) => s + Number(r.amountCents || 0), 0);
    const feeCents = approved.reduce((s, r) => s + Number(r.feeCents || 0), 0);
    const netCents = approved.reduce((s, r) => s + Number(r.netCents || 0), 0);
    const rawCbs = Array.isArray(parsedEdiResult.summary?.ediChargebacks)
      ? (parsedEdiResult.summary.ediChargebacks as unknown[])
      : [];
    const chargebacks = rawCbs
      .map((cb, idx) => normalizeC6ChargebackRecord(cb, idx) as C6NormalizedChargeback | null)
      .filter((cb): cb is C6NormalizedChargeback => Boolean(cb));
    const cbTotalCents = chargebacks.reduce((s, c) => s + Math.abs(Number(c.amountCents || 0)), 0);
    return {
      totalRows: rows.length,
      approvedCount: approved.length,
      grossCents,
      feeCents,
      netCents,
      chargebacks,
      cbTotalCents
    };
  }, [parsedEdiResult]);

  const syncPreviewConverted = useMemo(() => {
    if (!lastSyncResponse) return null;
    return convertC6SyncPayloadToUploadedItems(lastSyncResponse, { rulesConfig }) as {
      uploadedItems: Array<{ id: string; fileName: string; parsed: ParsedCashFileResult }>;
      chargebacks: C6NormalizedChargeback[];
      stats: {
        statementRows: number;
        pixRows: number;
        c6PayRows: number;
        chargebacksCount: number;
        filesCount: number;
      };
    };
  }, [lastSyncResponse, rulesConfig]);

  if (!isOpen || typeof document === 'undefined') return null;

  const activeCertInfo = testResult?.certInfo || config.certInfo;

  const modalNode = (
    <div
      className="fixed inset-0 z-[10000] bg-slate-950/85 backdrop-blur-md p-2 sm:p-5 flex items-center justify-center overflow-hidden"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Central C6-Rel — Integração Direta C6 Bank mTLS, C6 Pay e PayGo EDI"
    >
      <div
        className="w-full max-w-5xl max-h-[93vh] rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-[#f8fafc] dark:bg-[#111b21] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho */}
        <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-slate-900 via-slate-800 to-amber-500 text-white flex items-center justify-center shadow-md shrink-0 font-black text-xs tracking-tight border border-amber-400/40">
              C6
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">
                  C6-Rel • Captura Automática C6 Bank (mTLS), PIX, C6 Pay &amp; Chargebacks
                </h2>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                    config.configured
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-700 dark:text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/35 text-amber-800 dark:text-amber-300'
                  }`}
                >
                  {config.configured
                    ? config.environment === 'production'
                      ? '✓ Produção mTLS Ativa'
                      : '✓ Sandbox mTLS Homologado'
                    : 'Aguardando Credenciais'}
                </span>
                {isLoadingConfig && <Loader2 size={13} className="animate-spin text-[#00a884]" />}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0] truncate">
                {tenantName} • Extrato OFX 336 + PIX + Vendas C6 Pay + EDI PayGo / Chargebacks em 1 clique
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela C6-Rel"
            className="px-3 py-2 min-h-[40px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-rose-500/50 text-xs font-bold text-slate-600 dark:text-[#aebac1] inline-flex items-center gap-1.5 active:scale-95 transition-all"
          >
            <X size={15} />
            <span>Fechar</span>
          </button>
        </div>

        {/* Abas */}
        <div className="shrink-0 px-4 sm:px-6 pt-3 pb-2 border-b border-slate-200/80 dark:border-[#2a3942] bg-white/70 dark:bg-[#182229] flex flex-wrap gap-2">
          {[
            {
              id: 'credentials' as const,
              label: 'Homologação & Credenciais mTLS',
              icon: <FileKey2 size={14} />
            },
            {
              id: 'capture' as const,
              label: 'Capturar C6-Rel Agora',
              icon: <Zap size={14} />
            },
            {
              id: 'edi' as const,
              label: 'Importar Arquivo EDI PayGo / Chargebacks',
              icon: <FileCode2 size={14} />
            }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 min-h-[40px] rounded-xl text-xs font-black inline-flex items-center gap-1.5 transition-all active:scale-95 ${
                activeTab === tab.id
                  ? 'bg-[#00a884] text-white shadow-sm'
                  : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]/50'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        {/* Conteúdo Rolável */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {needsServerDeploy && (
            <div className="rounded-2xl border border-amber-500/45 bg-amber-500/12 px-4 py-3 text-xs font-bold text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
              <div>
                <p className="font-black">
                  O servidor backend em produção ainda precisa receber &apos;Deploy Server&apos; para ativar a rota mTLS do C6 Bank
                </p>
                <p className="text-[11px] font-medium opacity-90 mt-0.5">
                  Enquanto o deploy do backend não for executado, você já pode importar qualquer arquivo EDI / Chargeback da PayGo ou C6 Pay diretamente na 3ª aba ao lado!
                </p>
              </div>
            </div>
          )}

          {feedbackBanner && (
            <div
              className={`rounded-2xl border px-4 py-3 text-xs font-bold flex items-center gap-2 ${
                feedbackBanner.type === 'success'
                  ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200'
                  : feedbackBanner.type === 'error'
                    ? 'border-rose-500/40 bg-rose-500/12 text-rose-800 dark:text-rose-200'
                    : 'border-cyan-500/40 bg-cyan-500/12 text-cyan-800 dark:text-cyan-200'
              }`}
            >
              {feedbackBanner.type === 'success' ? (
                <CheckCircle2 size={16} className="shrink-0" />
              ) : (
                <AlertTriangle size={16} className="shrink-0" />
              )}
              <span>{feedbackBanner.message}</span>
            </div>
          )}

          {/* ==============================================================
              ABA 1: HOMOLOGAÇÃO & CREDENCIAIS mTLS
             ============================================================== */}
          {activeTab === 'credentials' && (
            <div
              className="space-y-4"
              data-form-type="other"
              data-lpignore="true"
              data-1p-ignore="true"
            >
              {/* Roteiro Passo a Passo Recolhível no Topo da Aba 1 */}
              <div className="rounded-2xl border border-emerald-500/35 bg-gradient-to-br from-emerald-500/[0.08] via-white to-amber-500/[0.06] dark:from-emerald-500/15 dark:via-[#202c33] dark:to-[#182229] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Sparkles size={15} className="text-[#00a884] shrink-0" />
                      <span>Roteiro Passo a Passo • Onde conseguir cada credencial no C6 Bank</span>
                    </h3>
                    <p className="text-[11px] text-slate-600 dark:text-[#aebac1] mt-0.5">
                      {FIELD_GUIDES.quickSteps.whereToFind}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      quickGuideTouchedRef.current = true;
                      setShowQuickGuide((prev) => !prev);
                    }}
                    className="px-3 py-1.5 min-h-[34px] rounded-xl border border-[#00a884]/40 bg-white dark:bg-[#111b21] hover:border-[#00a884] text-[11px] font-black text-[#008f6f] dark:text-[#00e5a8] inline-flex items-center gap-1.5 shrink-0 transition-all active:scale-95"
                  >
                    {showQuickGuide ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    <span>
                      {showQuickGuide ? 'Ocultar guia' : 'Como conseguir esses dados no C6 Bank?'}
                    </span>
                  </button>
                </div>

                {showQuickGuide && (
                  <div className="space-y-2.5 pt-1">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      {FIELD_GUIDES.quickSteps.steps.map((step) => (
                        <div
                          key={step.stepNumber}
                          className="rounded-xl border border-slate-200/90 dark:border-[#2a3942] bg-white/95 dark:bg-[#111b21]/90 p-3 space-y-1"
                        >
                          <div className="text-[11px] font-black text-slate-900 dark:text-white">
                            {step.title}
                          </div>
                          <p className="text-[10.5px] text-slate-600 dark:text-[#aebac1] leading-relaxed">
                            {step.description}
                          </p>
                        </div>
                      ))}
                    </div>

                    <div className="rounded-xl border border-amber-500/45 bg-amber-500/12 px-3 py-2 text-[11px] text-amber-950 dark:text-amber-200 flex items-start gap-2">
                      <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
                      <p className="font-bold leading-snug">
                        {FIELD_GUIDES.quickSteps.importantNote}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Seção 1: Ambiente Sandbox vs Produção & OAuth2 */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <ShieldCheck size={15} className="text-[#00a884]" />
                      1. Ambiente BaaS C6 Bank &amp; Credenciais OAuth2
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-[#8696a0] mt-0.5">
                      As chaves privadas são criptografadas com AES-256-GCM no servidor e jamais ficam expostas no navegador.
                    </p>
                  </div>

                  <div className="inline-flex items-center p-1 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21]">
                    <button
                      type="button"
                      onClick={() => setEnvironment('sandbox')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all ${
                        environment === 'sandbox'
                          ? 'bg-amber-500 text-white shadow-xs'
                          : 'text-slate-600 dark:text-[#aebac1]'
                      }`}
                    >
                      Sandbox (Homologação)
                    </button>
                    <button
                      type="button"
                      onClick={() => setEnvironment('production')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all ${
                        environment === 'production'
                          ? 'bg-[#00a884] text-white shadow-xs'
                          : 'text-slate-600 dark:text-[#aebac1]'
                      }`}
                    >
                      Produção (Conta Real)
                    </button>
                  </div>
                </div>

                {/* Orientação compacta: Sandbox vs Produção */}
                <div className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-slate-50/80 dark:bg-[#111b21]/70 px-3 py-2.5 text-[10.5px] text-slate-600 dark:text-[#aebac1] space-y-1 leading-relaxed">
                  <p>
                    <strong className="text-slate-800 dark:text-white">Onde encontrar / Qual escolher:</strong>{' '}
                    {FIELD_GUIDES.environment.whereToFind}
                  </p>
                  <p>
                    <strong className="text-slate-800 dark:text-white">Como preencher:</strong>{' '}
                    {FIELD_GUIDES.environment.howToFill}{' '}
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                      {FIELD_GUIDES.environment.importantNote}
                    </span>
                  </p>
                </div>

                <div className="rounded-xl bg-slate-50 dark:bg-[#111b21] border border-slate-200/70 dark:border-[#2a3942] px-3 py-2 space-y-1.5">
                  <div className="text-[11px] font-mono text-slate-600 dark:text-[#aebac1] flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Host mTLS:{' '}
                      <strong className="text-slate-900 dark:text-white">
                        {environment === 'production'
                          ? 'https://baas-api.c6bank.info'
                          : 'https://baas-api-sandbox.c6bank.info'}
                      </strong>
                    </span>
                    <label className="inline-flex items-center gap-1.5 font-sans font-bold cursor-pointer text-slate-800 dark:text-white">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => setEnabled(e.target.checked)}
                        className="rounded border-slate-300 text-[#00a884] focus:ring-[#00a884]"
                      />
                      <span>Integração Ativa para 1-Clique</span>
                    </label>
                  </div>
                  <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] leading-snug">
                    <strong className="text-slate-700 dark:text-[#d1d7db]">O que faz o 1-Clique:</strong>{' '}
                    {FIELD_GUIDES.oneClickToggle.howToFill} {FIELD_GUIDES.oneClickToggle.importantNote}
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Campo Client ID */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="c6_baas_oauth_client_uuid"
                        className="text-[11px] font-black text-slate-700 dark:text-[#d1d7db]"
                      >
                        Client ID (C6 Developers)
                      </label>
                      {clientIdValidation.status === 'looks_like_uuid' && (
                        <span className="text-[10px] font-black text-emerald-600 dark:text-emerald-400">
                          ✓ UUID válido
                        </span>
                      )}
                    </div>
                    <input
                      id="c6_baas_oauth_client_uuid"
                      name="c6_baas_oauth_client_uuid"
                      type="text"
                      autoComplete="off"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      data-form-type="other"
                      spellCheck={false}
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                      placeholder={config.clientIdMasked || 'Ex.: a1b2c3d4-e5f6-7890-abcd-ef1234567890'}
                      className={`w-full min-h-[40px] px-3 py-2 rounded-xl border bg-slate-50 dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 ${
                        clientIdValidation.status === 'looks_like_email'
                          ? 'border-amber-500 focus:ring-amber-500'
                          : 'border-slate-300 dark:border-[#2a3942] focus:ring-[#00a884]'
                      }`}
                    />

                    {clientIdValidation.status === 'looks_like_email' && (
                      <div className="rounded-xl border border-amber-500/55 bg-amber-500/15 p-2.5 text-[11px] text-amber-950 dark:text-amber-200 space-y-2">
                        <div className="flex items-start gap-1.5">
                          <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-300" />
                          <p className="font-bold leading-snug">{clientIdValidation.warningMessage}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setClientId('');
                            setClientSecret('');
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[10.5px] font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                        >
                          <RotateCcw size={12} />
                          <span>Limpar e-mail preenchido pelo navegador</span>
                        </button>
                      </div>
                    )}

                    {clientIdValidation.status === 'custom_id' && clientIdValidation.warningMessage && (
                      <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[10.5px] text-amber-900 dark:text-amber-200">
                        {clientIdValidation.warningMessage}
                      </div>
                    )}

                    <div className="rounded-xl border border-slate-200/75 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21]/60 p-2.5 text-[10.5px] text-slate-600 dark:text-[#aebac1] space-y-1 leading-snug">
                      <p>
                        <strong className="text-slate-800 dark:text-white">Onde encontrar:</strong>{' '}
                        {FIELD_GUIDES.clientId.whereToFind}
                      </p>
                      <p>
                        <strong className="text-slate-800 dark:text-white">Como preencher:</strong>{' '}
                        {FIELD_GUIDES.clientId.howToFill}{' '}
                        <code className="font-mono text-[10px] px-1 py-0.5 rounded bg-slate-200/70 dark:bg-[#202c33] text-slate-800 dark:text-emerald-300">
                          {FIELD_GUIDES.clientId.formatExample}
                        </code>
                      </p>
                    </div>
                  </div>

                  {/* Campo Client Secret */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="c6_baas_oauth_secret_key"
                        className="text-[11px] font-black text-slate-700 dark:text-[#d1d7db]"
                      >
                        Client Secret
                      </label>
                      {config.hasClientSecret && !clientSecret && (
                        <span className="text-[10px] font-black text-emerald-600 dark:text-emerald-400">
                          ✓ Salvo e criptografado
                        </span>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        id="c6_baas_oauth_secret_key"
                        name="c6_baas_oauth_secret_key"
                        type="text"
                        autoComplete="off"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-form-type="other"
                        spellCheck={false}
                        style={
                          !showSecret
                            ? ({ WebkitTextSecurity: 'disc' } as React.CSSProperties)
                            : undefined
                        }
                        value={clientSecret}
                        onChange={(e) => setClientSecret(e.target.value)}
                        placeholder={
                          config.hasClientSecret
                            ? '•••••••••••••••• (deixe em branco p/ manter o atual)'
                            : 'Cole o Client Secret gerado no C6 Developers'
                        }
                        className="w-full min-h-[40px] pl-3 pr-9 py-2 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00a884]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((s) => !s)}
                        aria-label={showSecret ? 'Ocultar Client Secret' : 'Mostrar Client Secret'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                      >
                        {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>

                    <div className="rounded-xl border border-slate-200/75 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21]/60 p-2.5 text-[10.5px] text-slate-600 dark:text-[#aebac1] space-y-1 leading-snug">
                      <p>
                        <strong className="text-slate-800 dark:text-white">Onde encontrar:</strong>{' '}
                        {FIELD_GUIDES.clientSecret.whereToFind}
                      </p>
                      <p>
                        <strong className="text-slate-800 dark:text-white">Como preencher:</strong>{' '}
                        {FIELD_GUIDES.clientSecret.howToFill}{' '}
                        <span className="font-semibold text-amber-700 dark:text-amber-300">
                          {FIELD_GUIDES.clientSecret.importantNote}
                        </span>
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Seção 2: Certificados X.509 mTLS (.crt e .key) */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Lock size={15} className="text-amber-500" />
                      2. Par de Certificados Digitais mTLS (.crt e .key)
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                      Selecione o certificado público X.509 (<code className="font-mono">.crt/.pem</code>) e sua chave privada correspondente (<code className="font-mono">.key/.pem</code>).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowPastePem((v) => !v)}
                    className="text-[11px] font-bold text-[#00a884] hover:underline"
                  >
                    {showPastePem ? 'Ocultar campos de texto PEM' : 'Colar texto PEM manualmente'}
                  </button>
                </div>

                {/* Banner explicativo: Onde encontro esses 2 arquivos (.crt e .key)? */}
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.08] px-3 py-2.5 text-[10.5px] text-slate-700 dark:text-[#d1d7db] space-y-1 leading-relaxed">
                  <p className="font-black text-amber-900 dark:text-amber-300">
                    Onde encontro esses 2 arquivos (.crt e .key)?
                  </p>
                  <p>
                    <strong>Onde encontrar:</strong> {FIELD_GUIDES.mtlsPairOverview.whereToFind}
                  </p>
                  <p>
                    <strong>Como preencher:</strong> {FIELD_GUIDES.mtlsPairOverview.howToFill}{' '}
                    <span className="font-bold text-amber-900 dark:text-amber-200">
                      {FIELD_GUIDES.mtlsPairOverview.importantNote}
                    </span>
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Picker .crt */}
                  <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#3b4a54] bg-slate-50/70 dark:bg-[#111b21]/70 p-3 space-y-2">
                    <input
                      ref={crtInputRef}
                      type="file"
                      accept=".crt,.pem,.cer"
                      onChange={(e) => void handlePickPemFile(e.target.files?.[0], 'cert')}
                      className="hidden"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-slate-800 dark:text-[#e9edef]">
                        Certificado Público (.crt / .pem)
                      </span>
                      {(certPem || config.hasCertificate) && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black">
                          {certPem ? '✓ Carregado na tela' : '✓ Salvo no Cofre'}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => crtInputRef.current?.click()}
                      className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] hover:border-[#00a884] text-xs font-bold text-slate-700 dark:text-[#e9edef] inline-flex items-center justify-center gap-1.5"
                    >
                      <Upload size={13} />
                      <span>{certFileName || 'Selecionar arquivo .crt'}</span>
                    </button>
                    <div className="text-[10.5px] text-slate-600 dark:text-[#aebac1] space-y-0.5 leading-snug">
                      <p>
                        <strong className="text-slate-800 dark:text-white">Onde encontrar:</strong>{' '}
                        {FIELD_GUIDES.publicCertCrt.whereToFind}
                      </p>
                      <p>
                        <strong className="text-slate-800 dark:text-white">Como identificar:</strong>{' '}
                        {FIELD_GUIDES.publicCertCrt.howToFill} (inicia com{' '}
                        <code className="font-mono text-[10px]">-----BEGIN CERTIFICATE-----</code>).
                      </p>
                    </div>
                    {showPastePem && (
                      <textarea
                        rows={3}
                        value={certPem}
                        onChange={(e) => setCertPem(e.target.value)}
                        spellCheck={false}
                        autoComplete="off"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-form-type="other"
                        placeholder="-----BEGIN CERTIFICATE----- ..."
                        className="w-full p-2 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-[10.5px] font-mono"
                      />
                    )}
                    {certPemInspection && !certPemInspection.ok && (
                      <div className="rounded-lg border border-rose-500/45 bg-rose-500/12 px-2.5 py-1.5 text-[10.5px] font-bold text-rose-800 dark:text-rose-200">
                        {certPemInspection.message}
                      </div>
                    )}
                  </div>

                  {/* Picker .key */}
                  <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#3b4a54] bg-slate-50/70 dark:bg-[#111b21]/70 p-3 space-y-2">
                    <input
                      ref={keyInputRef}
                      type="file"
                      accept=".key,.pem"
                      onChange={(e) => void handlePickPemFile(e.target.files?.[0], 'key')}
                      className="hidden"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-slate-800 dark:text-[#e9edef]">
                        Chave Privada RSA (.key / .pem)
                      </span>
                      {(keyPem || config.hasCertificate) && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black">
                          {keyPem ? '✓ Carregada na tela' : '✓ Salva no Cofre'}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => keyInputRef.current?.click()}
                      className="w-full px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] hover:border-[#00a884] text-xs font-bold text-slate-700 dark:text-[#e9edef] inline-flex items-center justify-center gap-1.5"
                    >
                      <KeyRound size={13} />
                      <span>{keyFileName || 'Selecionar arquivo .key'}</span>
                    </button>
                    <div className="text-[10.5px] text-slate-600 dark:text-[#aebac1] space-y-0.5 leading-snug">
                      <p>
                        <strong className="text-slate-800 dark:text-white">Onde encontrar:</strong>{' '}
                        {FIELD_GUIDES.privateKeyRsa.whereToFind}
                      </p>
                      <p>
                        <strong className="text-slate-800 dark:text-white">Como identificar:</strong>{' '}
                        {FIELD_GUIDES.privateKeyRsa.howToFill} (inicia com{' '}
                        <code className="font-mono text-[10px]">-----BEGIN PRIVATE KEY-----</code> ou{' '}
                        <code className="font-mono text-[10px]">-----BEGIN RSA PRIVATE KEY-----</code>).{' '}
                        {FIELD_GUIDES.privateKeyRsa.importantNote}
                      </p>
                    </div>
                    {showPastePem && (
                      <textarea
                        rows={3}
                        value={keyPem}
                        onChange={(e) => setKeyPem(e.target.value)}
                        spellCheck={false}
                        autoComplete="off"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-form-type="other"
                        placeholder="-----BEGIN PRIVATE KEY----- ..."
                        className="w-full p-2 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-[10.5px] font-mono"
                      />
                    )}
                    {keyPemInspection && !keyPemInspection.ok && (
                      <div className="rounded-lg border border-rose-500/45 bg-rose-500/12 px-2.5 py-1.5 text-[10.5px] font-bold text-rose-800 dark:text-rose-200">
                        {keyPemInspection.message}
                      </div>
                    )}
                  </div>
                </div>

                {activeCertInfo && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] p-3 text-[11px] space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-black text-emerald-800 dark:text-emerald-300">
                      <span>Certificado X.509 Identificado ({activeCertInfo.detectedEnvironment.toUpperCase()})</span>
                      {activeCertInfo.embeddedCnpj && (
                        <span className="font-mono">CNPJ Certificado: {activeCertInfo.embeddedCnpj}</span>
                      )}
                    </div>
                    <p className="font-mono text-[10.5px] text-slate-600 dark:text-[#aebac1] break-all">
                      Subject: {activeCertInfo.subject.replace(/\n/g, ' • ')}
                    </p>
                    <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                      Validade: <strong>{activeCertInfo.validFrom}</strong> até <strong>{activeCertInfo.validTo}</strong>
                    </p>
                  </div>
                )}

                {/* Seção 3: Campos Opcionais (CNPJ, Conta Corrente e API EDI PayGo) */}
                <div className="pt-3 border-t border-slate-200/80 dark:border-[#2a3942] space-y-3">
                  <div>
                    <h4 className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Landmark size={14} className="text-cyan-500" />
                      <span>3. Identificação da Conta &amp; API EDI PayGo Opcional</span>
                    </h4>
                    <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                      Estes campos complementares são opcionais — na maioria das contas C6 PJ você pode deixá-los em branco.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="c6_baas_merchant_cnpj"
                        className="text-[11px] font-bold text-slate-700 dark:text-[#d1d7db]"
                      >
                        CNPJ do Estabelecimento (Opcional)
                      </label>
                      <input
                        id="c6_baas_merchant_cnpj"
                        name="c6_baas_merchant_cnpj"
                        type="text"
                        autoComplete="off"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-form-type="other"
                        spellCheck={false}
                        value={cnpjInput}
                        onChange={(e) => setCnpjInput(e.target.value)}
                        placeholder="Somente números (14 dígitos)"
                        className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-mono"
                      />
                      <div className="rounded-xl border border-slate-200/75 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21]/60 p-2 text-[10.5px] text-slate-600 dark:text-[#aebac1] space-y-0.5 leading-snug">
                        <p>
                          <strong className="text-slate-800 dark:text-white">Onde encontrar:</strong>{' '}
                          {FIELD_GUIDES.cnpj.whereToFind}
                        </p>
                        <p>
                          <strong className="text-slate-800 dark:text-white">Como preencher:</strong>{' '}
                          {FIELD_GUIDES.cnpj.howToFill} {FIELD_GUIDES.cnpj.importantNote}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="c6_baas_account_number"
                        className="text-[11px] font-bold text-slate-700 dark:text-[#d1d7db]"
                      >
                        Conta Corrente C6 / Account ID (Opcional)
                      </label>
                      <input
                        id="c6_baas_account_number"
                        name="c6_baas_account_number"
                        type="text"
                        autoComplete="off"
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-form-type="other"
                        spellCheck={false}
                        value={accountId}
                        onChange={(e) => setAccountId(e.target.value)}
                        placeholder="Ex.: 1234567-8"
                        className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-mono"
                      />
                      <div className="rounded-xl border border-slate-200/75 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21]/60 p-2 text-[10.5px] text-slate-600 dark:text-[#aebac1] space-y-0.5 leading-snug">
                        <p>
                          <strong className="text-slate-800 dark:text-white">Onde encontrar:</strong>{' '}
                          {FIELD_GUIDES.accountId.whereToFind}
                        </p>
                        <p>
                          <strong className="text-slate-800 dark:text-white">Como preencher:</strong>{' '}
                          {FIELD_GUIDES.accountId.howToFill} (ex.:{' '}
                          <code className="font-mono text-[10px]">{FIELD_GUIDES.accountId.formatExample}</code>
                          ). {FIELD_GUIDES.accountId.importantNote}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Credenciais Opcionais API EDI PayGo */}
                  <div className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-slate-50/60 dark:bg-[#111b21]/50 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setShowPaygoExtra((v) => !v)}
                        className="text-[11px] font-black text-slate-700 dark:text-[#d1d7db] hover:text-[#00a884] text-left"
                      >
                        {showPaygoExtra
                          ? '▾ Ocultar credenciais opcionais da API EDI PayGo'
                          : '▸ Configurar Token / Login opcional da API EDI PayGo (Conciliação & Chargebacks)'}
                        {config.hasPaygoToken ? ' (✓ Configurado)' : ''}
                      </button>

                      {showPaygoExtra && (
                        <button
                          type="button"
                          onClick={() => setShowPaygoSecrets((s) => !s)}
                          className="text-[10.5px] font-bold text-slate-500 hover:text-slate-800 dark:hover:text-white inline-flex items-center gap-1"
                        >
                          {showPaygoSecrets ? <EyeOff size={12} /> : <Eye size={12} />}
                          <span>{showPaygoSecrets ? 'Ocultar chaves PayGo' : 'Mostrar chaves PayGo'}</span>
                        </button>
                      )}
                    </div>

                    <p className="text-[10.5px] text-slate-600 dark:text-[#aebac1] leading-snug">
                      <strong className="text-slate-800 dark:text-white">Quando preencher?</strong>{' '}
                      {FIELD_GUIDES.paygoOptional.howToFill}
                    </p>

                    {showPaygoExtra && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                        <div className="space-y-1">
                          <label
                            htmlFor="c6_paygo_bearer_token"
                            className="text-[10.5px] font-black text-slate-700 dark:text-[#d1d7db] block"
                          >
                            {FIELD_GUIDES.paygoOptional.subFields.token.label}
                          </label>
                          <input
                            id="c6_paygo_bearer_token"
                            name="c6_paygo_bearer_token"
                            type="text"
                            autoComplete="off"
                            data-lpignore="true"
                            data-1p-ignore="true"
                            data-form-type="other"
                            spellCheck={false}
                            style={
                              !showPaygoSecrets
                                ? ({ WebkitTextSecurity: 'disc' } as React.CSSProperties)
                                : undefined
                            }
                            value={paygoToken}
                            onChange={(e) => setPaygoToken(e.target.value)}
                            placeholder="Token estático da API EDI PayGo"
                            className="w-full px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs font-mono"
                          />
                          <p className="text-[10px] text-slate-500 dark:text-[#8696a0] leading-snug">
                            <strong>Onde:</strong> {FIELD_GUIDES.paygoOptional.subFields.token.whereToFind}{' '}
                            <strong>Como:</strong> {FIELD_GUIDES.paygoOptional.subFields.token.howToFill}
                          </p>
                        </div>

                        <div className="space-y-1">
                          <label
                            htmlFor="c6_paygo_portal_login"
                            className="text-[10.5px] font-black text-slate-700 dark:text-[#d1d7db] block"
                          >
                            {FIELD_GUIDES.paygoOptional.subFields.email.label}
                          </label>
                          <input
                            id="c6_paygo_portal_login"
                            name="c6_paygo_portal_login"
                            type="text"
                            autoComplete="off"
                            data-lpignore="true"
                            data-1p-ignore="true"
                            data-form-type="other"
                            spellCheck={false}
                            value={paygoEmail}
                            onChange={(e) => setPaygoEmail(e.target.value)}
                            placeholder="Usuário técnico Portal PayGo"
                            className="w-full px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs"
                          />
                          <p className="text-[10px] text-slate-500 dark:text-[#8696a0] leading-snug">
                            <strong>Onde:</strong> {FIELD_GUIDES.paygoOptional.subFields.email.whereToFind}{' '}
                            <strong>Como:</strong> {FIELD_GUIDES.paygoOptional.subFields.email.howToFill}
                          </p>
                        </div>

                        <div className="space-y-1">
                          <label
                            htmlFor="c6_paygo_portal_secret"
                            className="text-[10.5px] font-black text-slate-700 dark:text-[#d1d7db] block"
                          >
                            {FIELD_GUIDES.paygoOptional.subFields.password.label}
                          </label>
                          <input
                            id="c6_paygo_portal_secret"
                            name="c6_paygo_portal_secret"
                            type="text"
                            autoComplete="off"
                            data-lpignore="true"
                            data-1p-ignore="true"
                            data-form-type="other"
                            spellCheck={false}
                            style={
                              !showPaygoSecrets
                                ? ({ WebkitTextSecurity: 'disc' } as React.CSSProperties)
                                : undefined
                            }
                            value={paygoPassword}
                            onChange={(e) => setPaygoPassword(e.target.value)}
                            placeholder="Senha técnica Portal PayGo"
                            className="w-full px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-xs"
                          />
                          <p className="text-[10px] text-slate-500 dark:text-[#8696a0] leading-snug">
                            <strong>Onde:</strong> {FIELD_GUIDES.paygoOptional.subFields.password.whereToFind}{' '}
                            <strong>Como:</strong> {FIELD_GUIDES.paygoOptional.subFields.password.howToFill}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Botões de Ação Principal: Salvar & Testar Homologação */}
                <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-[#2a3942]">
                  <button
                    type="button"
                    disabled={isSaving || isTesting}
                    onClick={() => void handleSaveConfig()}
                    className="px-4 py-2.5 min-h-[42px] rounded-xl bg-slate-900 dark:bg-[#2a3942] hover:opacity-90 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                    <span>Salvar Configuração Segura</span>
                  </button>

                  <button
                    type="button"
                    disabled={isTesting || isSaving}
                    onClick={() => void handleRunHomologationTest()}
                    className="px-4 py-2.5 min-h-[42px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                  >
                    {isTesting ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                    <span>⚡ Testar Homologação C6 Agora</span>
                  </button>
                </div>
              </div>

              {/* Checklist Visual Passo a Passo da Homologação */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
                  Diagnóstico Passo a Passo da Homologação mTLS C6 Bank
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {HOMOLOGATION_STEP_META.map((meta) => {
                    const stepRes: C6HomologationStepResult | undefined = testResult?.steps?.[meta.key];
                    const isTested = Boolean(stepRes);
                    const isOk = Boolean(stepRes?.ok);
                    return (
                      <div
                        key={meta.key}
                        className={`rounded-xl border p-3 space-y-1 transition-all ${
                          !isTested
                            ? 'border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21]/70'
                            : isOk
                              ? 'border-emerald-500/40 bg-emerald-500/[0.07]'
                              : 'border-amber-500/45 bg-amber-500/10'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                            {!isTested ? (
                              <span className="w-2 h-2 rounded-full bg-slate-300 dark:bg-slate-600 shrink-0" />
                            ) : isOk ? (
                              <CheckCircle2 size={14} className="text-emerald-500 shrink-0" />
                            ) : (
                              <AlertTriangle size={14} className="text-amber-500 shrink-0" />
                            )}
                            <span>{meta.title}</span>
                          </span>
                          {stepRes?.httpStatus ? (
                            <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-white/80 dark:bg-[#202c33] text-slate-600 dark:text-[#aebac1]">
                              HTTP {stepRes.httpStatus}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-[10.5px] text-slate-600 dark:text-[#aebac1] leading-snug">
                          {stepRes?.detail || meta.fallbackHint}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* ==============================================================
              ABA 2: CAPTURAR C6-REL AGORA
             ============================================================== */}
          {activeTab === 'capture' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-emerald-500/35 bg-gradient-to-br from-emerald-500/10 via-white to-cyan-500/5 dark:from-emerald-500/15 dark:via-[#202c33] dark:to-[#111b21] p-4 sm:p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                      <Zap size={16} className="text-[#00a884]" />
                      <span>Captura Inteligente C6-Rel (D+0 Caixa + D+1 Liquidação PAYGO)</span>
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                      Busca automaticamente o Extrato C6 (OFX 336), PIX recebidos, vendas C6 Pay e Chargebacks sem duplicar lançamentos já carregados.
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={isSyncing}
                    onClick={() => void handleExecuteSyncNow(true)}
                    className="px-4 py-2.5 min-h-[44px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center justify-center gap-2 shadow-sm active:scale-95 transition-all shrink-0"
                  >
                    {isSyncing ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                    <span>
                      Capturar Dia do Caixa ({formatDateBr(autoWindow.startDate)} → {formatDateBr(autoWindow.endDate)})
                    </span>
                  </button>
                </div>

                {/* Intervalo Personalizado De / Até */}
                <div className="pt-3 border-t border-slate-200/70 dark:border-[#2a3942] flex flex-wrap items-end gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-black text-slate-600 dark:text-[#aebac1] flex items-center gap-1">
                      <Calendar size={12} /> Data Inicial
                    </label>
                    <input
                      type="date"
                      value={syncStartDate}
                      onChange={(e) => setSyncStartDate(e.target.value)}
                      className="px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-black text-slate-600 dark:text-[#aebac1] flex items-center gap-1">
                      <Calendar size={12} /> Data Final
                    </label>
                    <input
                      type="date"
                      value={syncEndDate}
                      onChange={(e) => setSyncEndDate(e.target.value)}
                      className="px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={isSyncing}
                    onClick={() => void handleExecuteSyncNow(false)}
                    className="px-4 py-2 min-h-[38px] rounded-xl border border-[#00a884] bg-[#00a884]/12 hover:bg-[#00a884]/22 disabled:opacity-50 text-[#008f6f] dark:text-[#00e5a8] text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    {isSyncing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                    <span>Capturar Período Personalizado</span>
                  </button>
                </div>

                <p className="text-[10.5px] text-slate-600 dark:text-[#aebac1] leading-snug">
                  <strong className="text-slate-800 dark:text-white">Como preencher as datas:</strong> Para o fechamento diário, clique direto no botão verde{' '}
                  <strong>Capturar Dia do Caixa</strong> (ele já inclui o próximo dia útil para pegar o lote PAYGO e PIX da virada). Use{' '}
                  <strong>Data Inicial / Data Final</strong> apenas quando quiser conciliar períodos retroativos em Recebimentos Banco.
                </p>
              </div>

              {syncPreviewConverted && lastSyncResponse && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3.5">
                      <div className="text-[10.5px] font-black uppercase text-slate-400">Extrato OFX 336</div>
                      <div className="text-lg font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                        {syncPreviewConverted.stats.statementRows} lanç.
                      </div>
                      <div className="text-[10.5px] text-slate-500">Conta Corrente C6</div>
                    </div>
                    <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3.5">
                      <div className="text-[10.5px] font-black uppercase text-cyan-600 dark:text-cyan-400">PIX Identificados</div>
                      <div className="text-lg font-black text-cyan-700 dark:text-cyan-300 tabular-nums mt-0.5">
                        {syncPreviewConverted.stats.pixRows} PIX
                      </div>
                      <div className="text-[10.5px] text-slate-500">Clientes &amp; QR Codes</div>
                    </div>
                    <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3.5">
                      <div className="text-[10.5px] font-black uppercase text-purple-600 dark:text-purple-400">Vendas C6 Pay</div>
                      <div className="text-lg font-black text-purple-700 dark:text-purple-300 tabular-nums mt-0.5">
                        {syncPreviewConverted.stats.c6PayRows} vendas
                      </div>
                      <div className="text-[10.5px] text-slate-500">Adquirente / PayGo</div>
                    </div>
                    <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3.5">
                      <div className="text-[10.5px] font-black uppercase text-rose-600 dark:text-rose-400">Chargebacks / Estornos</div>
                      <div className="text-lg font-black text-rose-600 dark:text-rose-400 tabular-nums mt-0.5">
                        {syncPreviewConverted.stats.chargebacksCount} alerta(s)
                      </div>
                      <div className="text-[10.5px] text-slate-500">Contestações &amp; Devoluções</div>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-2">
                    <div className="text-xs font-black text-slate-800 dark:text-white">
                      Relatórios Gerados e Mesclados Automaticamente ({syncPreviewConverted.uploadedItems.length}):
                    </div>
                    <div className="space-y-1.5">
                      {syncPreviewConverted.uploadedItems.map((it) => (
                        <div
                          key={it.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#111b21] border border-slate-200/70 dark:border-[#2a3942] text-xs"
                        >
                          <span className="font-bold text-slate-800 dark:text-[#e9edef] flex items-center gap-1.5 truncate">
                            {it.parsed.fileType === 'extrato_ofx' ? (
                              <Landmark size={14} className="text-cyan-500 shrink-0" />
                            ) : (
                              <CreditCard size={14} className="text-purple-500 shrink-0" />
                            )}
                            <span className="truncate">{it.fileName}</span>
                          </span>
                          <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                            {Array.isArray(it.parsed.rows) ? it.parsed.rows.length : 0} reg.
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ==============================================================
              ABA 3: IMPORTAR ARQUIVO EDI PAYGO / CHARGEBACKS
             ============================================================== */}
          {activeTab === 'edi' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <FileSpreadsheet size={15} className="text-purple-500" />
                      Importação Direta de Arquivo EDI de Conciliação &amp; Chargeback (PayGo / C6 Pay)
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-[#8696a0] mt-0.5">
                      Suporta JSON oficial PayGo EDI V2 (<code className="font-mono">c6-pay.settlements.chargebacks</code>), arquivos posicionais (<code className="font-mono">A0 / CV / CB / CC / AJ / T9</code>) e planilhas CSV/Excel de Chargebacks.
                    </p>
                  </div>

                  <div>
                    <input
                      ref={ediFileInputRef}
                      type="file"
                      accept=".edi,.txt,.json,.csv,.xlsx,.xls"
                      onChange={(e) => void handleEdiFileUpload(e.target.files?.[0])}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={isParsingEdi}
                      onClick={() => ediFileInputRef.current?.click()}
                      className="px-3.5 py-2 min-h-[38px] rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                    >
                      {isParsingEdi ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                      <span>Selecionar Arquivo EDI / Chargeback</span>
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-purple-500/25 bg-purple-500/[0.06] px-3 py-2 text-[10.5px] text-slate-600 dark:text-[#aebac1] space-y-0.5 leading-snug">
                  <p>
                    <strong className="text-slate-800 dark:text-white">Onde encontrar o arquivo EDI:</strong>{' '}
                    Acesse o Portal C6 Pay / Web Banking C6 ou Portal Lojista PayGo ➔ menu{' '}
                    <strong>Relatórios / Conciliação EDI / Chargebacks</strong> e baixe o arquivo em{' '}
                    <code className="font-mono">.edi</code>, <code className="font-mono">.txt</code>,{' '}
                    <code className="font-mono">.json</code>, <code className="font-mono">.csv</code> ou{' '}
                    <code className="font-mono">.xlsx</code>.
                  </p>
                  <p>
                    <strong className="text-slate-800 dark:text-white">Como preencher:</strong>{' '}
                    Clique em <strong>Selecionar Arquivo EDI / Chargeback</strong> acima ou cole o conteúdo bruto do arquivo na caixa abaixo e clique em{' '}
                    <strong>Analisar Texto EDI Colado</strong>.
                  </p>
                </div>

                <div className="space-y-2">
                  <textarea
                    rows={5}
                    value={ediPasteText}
                    onChange={(e) => setEdiPasteText(e.target.value)}
                    spellCheck={false}
                    autoComplete="off"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-form-type="other"
                    placeholder='Ou cole aqui o JSON PayGo EDI V2 ({"c6-pay": ...}) ou linhas posicionais (A0;PAYGO... / CV;... / CB;...)'
                    className="w-full p-3 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-mono text-slate-800 dark:text-[#e9edef] focus:outline-none focus:ring-2 focus:ring-purple-500/40"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={isParsingEdi || !ediPasteText.trim()}
                      onClick={handleParsePastedEdi}
                      className="px-3.5 py-2 min-h-[36px] rounded-xl border border-purple-500/40 bg-purple-500/12 hover:bg-purple-500/20 disabled:opacity-40 text-purple-700 dark:text-purple-300 text-xs font-black"
                    >
                      Analisar Texto EDI Colado
                    </button>
                  </div>
                </div>
              </div>

              {ediPreviewSummary && parsedEdiResult && (
                <div className="rounded-2xl border border-purple-500/35 bg-white dark:bg-[#202c33] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-black text-slate-900 dark:text-white">
                        Pré-visualização Instantânea • {parsedEdiResult.fileName}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                        Vendas aprovadas: <strong>{ediPreviewSummary.approvedCount}</strong> (Bruto{' '}
                        <strong>{formatCents(ediPreviewSummary.grossCents)}</strong> • Taxas{' '}
                        <strong>-{formatCents(ediPreviewSummary.feeCents)}</strong> • Líquido{' '}
                        <strong>{formatCents(ediPreviewSummary.netCents)}</strong>)
                      </div>
                    </div>

                    {onApplyEdiParsedFile && (
                      <button
                        type="button"
                        onClick={async () => {
                          await onApplyEdiParsedFile(parsedEdiResult);
                          onClose();
                        }}
                        className="px-4 py-2 min-h-[40px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                      >
                        <Check size={14} />
                        <span>Aplicar EDI &amp; Chargebacks na Conciliação</span>
                      </button>
                    )}
                  </div>

                  {ediPreviewSummary.chargebacks.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-[#2a3942]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-black text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                          <ShieldAlert size={14} />
                          <span>
                            Chargebacks, Cancelamentos &amp; Ajustes a Débito Detectados ({ediPreviewSummary.chargebacks.length})
                          </span>
                        </span>
                        <span className="text-xs font-black text-rose-600 dark:text-rose-400 tabular-nums">
                          Total: -{formatCents(ediPreviewSummary.cbTotalCents)}
                        </span>
                      </div>

                      <div className="overflow-x-auto rounded-xl border border-rose-500/25">
                        <table className="w-full text-left border-collapse text-[11px]">
                          <thead>
                            <tr className="bg-rose-500/10 text-rose-800 dark:text-rose-200 font-black uppercase text-[10px]">
                              <th className="py-2 px-2.5">Data</th>
                              <th className="py-2 px-2.5">Tipo</th>
                              <th className="py-2 px-2.5">Bandeira / NSU</th>
                              <th className="py-2 px-2.5">Motivo / Razão</th>
                              <th className="py-2 px-2.5 text-right">Valor</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]">
                            {ediPreviewSummary.chargebacks.slice(0, 25).map((cb) => (
                              <tr key={cb.id}>
                                <td className="py-2 px-2.5 font-bold tabular-nums whitespace-nowrap">
                                  {cb.dateStr ? formatDateBr(cb.dateStr) : '—'}
                                  {cb.originalSaleDate ? (
                                    <span className="block text-[10px] text-slate-400">
                                      Venda: {formatDateBr(cb.originalSaleDate)}
                                    </span>
                                  ) : null}
                                </td>
                                <td className="py-2 px-2.5 font-black text-rose-600 dark:text-rose-400">
                                  {cb.status}
                                </td>
                                <td className="py-2 px-2.5 font-mono">
                                  {[cb.bandeira, cb.nsu ? `NSU ${cb.nsu}` : ''].filter(Boolean).join(' • ') || '—'}
                                </td>
                                <td className="py-2 px-2.5 text-slate-600 dark:text-[#aebac1]">
                                  {cb.reasonCode ? `[${cb.reasonCode}] ` : ''}
                                  {cb.reasonLabel}
                                </td>
                                <td className="py-2 px-2.5 text-right font-black text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                                  -{formatCents(cb.amountCents)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}
