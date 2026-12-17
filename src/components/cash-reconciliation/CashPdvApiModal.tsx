import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCheck2,
  Key,
  Loader2,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  X
} from 'lucide-react';
import {
  formatCnpjMask,
  generatePdvApiKeyString,
  isValidCnpj,
  isValidCnpjFormat,
  isValidCnpjMod11,
  parsePdvApiConfigFromRules,
  sanitizeCnpjDigits
} from '../../utils/cashPdvApiHelper.mjs';
import {
  buildPdvApiCodeSnippets,
  buildPdvApiDeveloperMarkdownGuide,
  buildPdvApiEndpoints,
  buildPostmanCollectionJson
} from '../../utils/cashPdvApiDocsHelper.mjs';
import {
  CashPdvApiConfig,
  CashRuleRow,
  LivePdvApiSelfTestResult,
  PdvApiIngestSessionRecord,
  fetchCashSessionsByCnpj,
  runLivePdvApiSelfTest,
  saveCashPdvApiConfig,
  saveCompanyCnpjInSettings
} from '../../services/cashReconciliationService';
import { formatDateBr, extractCashErrorMessage } from '../../utils/cashReconciliationServiceHelper.mjs';
import { formatCents } from '../../types/cashReconciliation';

interface CashPdvApiModalProps {
  isOpen: boolean;
  tenantId: string;
  tenantName?: string;
  companyCnpj?: string;
  rules: CashRuleRow[];
  hasCurrentOpenFiles?: boolean;
  isCurrentSessionClosed?: boolean;
  onClose: () => void;
  onConfigSaved?: (nextConfig: CashPdvApiConfig, rule: CashRuleRow | null) => void;
  onCnpjSaved?: (cleanCnpj: string) => void;
  onLoadSessionFromApi?: (record: PdvApiIngestSessionRecord, mode: 'open' | 'merge') => Promise<void> | void;
}

type ModalTab = 'credentials' | 'docs' | 'snippets';
type SnippetLang = 'curl' | 'csharp' | 'node' | 'python' | 'php';

const PDV_7_REPORTS_SPEC = [
  { key: 'pdv_vendas', title: 'PlanilhaRecebimento / Vendas PDV (.xlsx)', detail: 'Pagamentos por forma, pedido, operador e hora' },
  { key: 'pdv_itens_vendidos', title: 'Itens Vendidos (.xlsx)', detail: 'Produtos vendidos para Raio-X da comanda e CMV' },
  { key: 'pdv_descontos', title: 'Descontos (.xlsx)', detail: 'Motivos de desconto, operador e valor deduzido' },
  { key: 'pdv_cancelamentos', title: 'Cancelamentos (.xlsx)', detail: 'Itens ou cupons cancelados e justificativas' },
  { key: 'rel_conferencia', title: 'RelConferencia (.xlsx)', detail: 'Resumo oficial esperado por forma de pagamento' },
  { key: 'fechamento_txt', title: 'Fita Movimento de Caixa (.txt)', detail: 'Sangrias, fundo de caixa, saldos e devedores' },
  { key: 'fechamento_resumo_txt', title: 'Fita Fechamento & Controle (.txt)', detail: 'Faturamento líquido, controle de turnos e mesas reabertas' }
];

const HTTP_STATUS_TABLE = [
  { code: '200 OK', color: 'text-emerald-500', meaning: 'Rascunho existente atualizado/mesclado, duplicata NF-e/arquivo ignorada com segurança, ou ?dry_run=true validado sem gravar.' },
  { code: '201 Created', color: 'text-emerald-400', meaning: 'Novo Rascunho, NF-e, snapshot de estoque ou documento contábil criado automaticamente.' },
  { code: '400 Bad Request', color: 'text-amber-500', meaning: 'CNPJ/data inválidos (`INVALID_CNPJ` / `INVALID_REFERENCE_DATE`) ou nenhum arquivo (`NO_FILES_PROVIDED`).' },
  { code: '401 Unauthorized', color: 'text-rose-500', meaning: 'Header `x-api-key` ou JWT ausente/inválido para o CNPJ.' },
  { code: '403 Forbidden', color: 'text-rose-400', meaning: 'API desativada na empresa ou tentativa de usar chave/JWT de outra loja (`FORBIDDEN_TENANT_MISMATCH`).' },
  { code: '404 Not Found', color: 'text-amber-400', meaning: 'Nenhuma empresa cadastrada no ChatBoot possui esse CNPJ salvo.' },
  { code: '422 Unprocessable', color: 'text-rose-500', meaning: 'Todos os arquivos falharam na leitura (corrompidos ou com senha pendente).' }
];

const ERP_API_MODULES_SPEC = [
  {
    title: 'Compras NF-e (XML)',
    accent: 'text-amber-600 dark:text-amber-300 border-amber-500/30 bg-amber-500/10',
    routes: 'POST /nfe/ingest • GET /nfe/:cnpj',
    detail: 'Recebe XMLs em lote, extrai IPI/ST/FCP-ST/CFOP 5910/Duplicatas, bloqueia duplicidade estrita por chNFe (44 dígitos) e alimenta a fila manual.'
  },
  {
    title: 'Catálogo PDV & De-Para',
    accent: 'text-emerald-700 dark:text-emerald-300 border-emerald-500/30 bg-emerald-500/10',
    routes: 'POST /products/sync-from-pdv • GET/POST /products/:cnpj • POST /products/mappings',
    detail: 'Popula catálogo dos itens vendidos no PDV (PRODUTO vs M. PRIMA, unidades inteiras/fracionadas) e salva regras permanentes de conversão por fornecedor.'
  },
  {
    title: 'Estoque Semanal & CMV',
    accent: 'text-cyan-700 dark:text-cyan-300 border-cyan-500/30 bg-cyan-500/10',
    routes: 'POST /inventory/ingest • GET /inventory/:cnpj',
    detail: 'Processa planilhas .xlsx semanais (CMV / Lista de Compras), isola outliers de preço distorcido e calcula CMV Bruto vs Ajustado contra o faturamento.'
  },
  {
    title: 'DP, Folha & Painel CMO',
    accent: 'text-indigo-700 dark:text-indigo-300 border-indigo-500/30 bg-indigo-500/10',
    routes: 'POST/GET /accounting/* • GET/PATCH /employees/:cnpj • GET /cmo/:cnpj',
    detail: 'Extrai PDFs (GFD FGTS, DARF INSS/IRRF, Holerites), CSV/XLSX de ponto/vales, cruza VALE FUNC. do PDV e apura CMO % + Prime Cost.'
  }
];

export function CashPdvApiModal({
  isOpen,
  tenantId,
  tenantName = 'Empresa Atual',
  companyCnpj = '',
  rules,
  hasCurrentOpenFiles = false,
  isCurrentSessionClosed = false,
  onClose,
  onConfigSaved,
  onCnpjSaved,
  onLoadSessionFromApi
}: CashPdvApiModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('credentials');
  const [activeLang, setActiveLang] = useState<SnippetLang>('curl');
  const [includeRealKeyInSnippets, setIncludeRealKeyInSnippets] = useState(false);

  const [config, setConfig] = useState<CashPdvApiConfig>(() =>
    parsePdvApiConfigFromRules(rules) as CashPdvApiConfig
  );
  const [showKey, setShowKey] = useState(false);
  const [cnpjInput, setCnpjInput] = useState<string>(formatCnpjMask(companyCnpj) || companyCnpj);

  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [isSavingCnpj, setIsSavingCnpj] = useState(false);
  const [isTestingPull, setIsTestingPull] = useState(false);
  const [isRunningSelfTest, setIsRunningSelfTest] = useState(false);
  const [selfTestResult, setSelfTestResult] = useState<LivePdvApiSelfTestResult | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [queriedRecords, setQueriedRecords] = useState<PdvApiIngestSessionRecord[] | null>(null);
  const [queriedSource, setQueriedSource] = useState<'backend_api' | 'supabase_fallback' | null>(null);
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null);

  const backendServerUrl = useMemo(() => {
    const envUrl =
      typeof import.meta !== 'undefined' ? import.meta.env?.VITE_WHATSAPP_ENGINE_URL : '';
    return String(envUrl || 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io').trim();
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setQueriedRecords(null);
      setQueriedSource(null);
      setFeedbackBanner(null);
      return;
    }
    setConfig(parsePdvApiConfigFromRules(rules) as CashPdvApiConfig);
    setCnpjInput(formatCnpjMask(companyCnpj) || companyCnpj);
    setFeedbackBanner(null);
    setQueriedRecords(null);
    setQueriedSource(null);
    setSelfTestResult(null);
  }, [isOpen, tenantId, rules, companyCnpj]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const cleanCnpj = useMemo(() => sanitizeCnpjDigits(cnpjInput), [cnpjInput]);
  const cnpjFormatValid = useMemo(() => isValidCnpjFormat(cleanCnpj), [cleanCnpj]);
  const cnpjMod11Valid = useMemo(() => isValidCnpjMod11(cleanCnpj), [cleanCnpj]);
  const cnpjMatchesSavedLegacy = useMemo(
    () => Boolean(companyCnpj) && sanitizeCnpjDigits(companyCnpj) === cleanCnpj,
    [companyCnpj, cleanCnpj]
  );

  const endpoints = useMemo(
    () => buildPdvApiEndpoints(backendServerUrl, cleanCnpj || '39768487000192'),
    [backendServerUrl, cleanCnpj]
  );

  const snippets = useMemo(
    () =>
      buildPdvApiCodeSnippets({
        baseServerUrl: backendServerUrl,
        cnpj: cleanCnpj || '39768487000192',
        apiKey: includeRealKeyInSnippets ? config.key : '',
        storeName: tenantName
      }) as Record<SnippetLang, { label: string; title: string; code: string }>,
    [backendServerUrl, cleanCnpj, includeRealKeyInSnippets, config.key, tenantName]
  );

  const copyText = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      setFeedbackBanner({ type: 'error', message: 'Não foi possível copiar automaticamente neste navegador.' });
    }
  }, []);

  const handleGenerateAndSaveKey = async (nextEnabled?: boolean) => {
    if (!tenantId) return;
    setIsSavingConfig(true);
    setFeedbackBanner(null);
    try {
      const nextKey = config.key || generatePdvApiKeyString();
      const targetConfig: CashPdvApiConfig = {
        ...config,
        enabled: nextEnabled !== undefined ? nextEnabled : config.enabled,
        key: nextKey,
        createdAt: config.createdAt || new Date().toISOString()
      };
      const saved = await saveCashPdvApiConfig(tenantId, targetConfig);
      setConfig(saved.config);
      onConfigSaved?.(saved.config, saved.rule);
      setFeedbackBanner({
        type: 'success',
        message: saved.config.enabled
          ? 'API PDV ativada e chave salva com segurança na empresa.'
          : 'Configuração da API PDV salva (status desativado).'
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Erro ao salvar credenciais da API PDV.')
      });
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleRotateKey = async () => {
    if (!tenantId) return;
    setIsSavingConfig(true);
    setFeedbackBanner(null);
    try {
      const rotated: CashPdvApiConfig = {
        enabled: true,
        key: generatePdvApiKeyString(),
        createdAt: new Date().toISOString(),
        lastUsedAt: null
      };
      const saved = await saveCashPdvApiConfig(tenantId, rotated);
      setConfig(saved.config);
      setShowKey(true);
      onConfigSaved?.(saved.config, saved.rule);
      setFeedbackBanner({
        type: 'success',
        message: 'Nova API Key gerada e ativada! Lembre-se de atualizar no sistema do PDV.'
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Erro ao gerar nova chave da API.')
      });
    } finally {
      setIsSavingConfig(false);
    }
  };

  const handleSaveCnpj = async () => {
    if (!tenantId) return;
    if (!isValidCnpj(cleanCnpj)) {
      setFeedbackBanner({
        type: 'error',
        message: cnpjFormatValid
          ? 'Dígitos verificadores (DV) do CNPJ inválidos no cálculo módulo 11 (ex.: 39768487000192).'
          : 'Informe um CNPJ válido com 14 dígitos numéricos (ex.: 39768487000192).'
      });
      return;
    }
    setIsSavingCnpj(true);
    setFeedbackBanner(null);
    try {
      const res = await saveCompanyCnpjInSettings(tenantId, cleanCnpj);
      setCnpjInput(res.formattedCnpj || res.cnpj);
      onCnpjSaved?.(res.cnpj);
      setFeedbackBanner({
        type: 'success',
        message: `CNPJ ${res.formattedCnpj} (${res.cnpj}) salvo como referência oficial desta empresa!`
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Erro ao salvar CNPJ da empresa.')
      });
    } finally {
      setIsSavingCnpj(false);
    }
  };

  const handleQueryByCnpj = async () => {
    if (!cnpjFormatValid || (!cnpjMod11Valid && !cnpjMatchesSavedLegacy)) {
      setFeedbackBanner({
        type: 'error',
        message: cnpjFormatValid
          ? 'Dígitos verificadores do CNPJ inválidos no módulo 11.'
          : 'Cadastre ou informe os 14 dígitos do CNPJ antes de consultar os envios.'
      });
      return;
    }
    setIsTestingPull(true);
    setFeedbackBanner(null);
    try {
      const result = await fetchCashSessionsByCnpj({
        tenantId,
        cnpj: cleanCnpj,
        apiKey: config.key,
        includeFiles: true
      });
      setQueriedRecords(result.records);
      setQueriedSource(result.source);
      setFeedbackBanner({
        type: result.records.length > 0 ? 'success' : 'info',
        message:
          result.warning ||
          (result.records.length > 0
            ? `${result.records.length} fechamento(s) encontrado(s) para o CNPJ ${formatCnpjMask(cleanCnpj)}.`
            : `Conexão validada! Ainda não há fechamentos enviados via API para o CNPJ ${formatCnpjMask(cleanCnpj)}.`)
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Falha ao consultar recebimentos por CNPJ.')
      });
    } finally {
      setIsTestingPull(false);
    }
  };

  const handleRunLiveSelfTest = async () => {
    setIsRunningSelfTest(true);
    setFeedbackBanner(null);
    try {
      const res = await runLivePdvApiSelfTest({
        cnpj: cleanCnpj,
        apiKey: config.key,
        storeName: tenantName
      });
      setSelfTestResult(res);
      setFeedbackBanner({
        type: res.allPassed ? 'success' : 'info',
        message: res.allPassed
          ? `Validação ao vivo 100% aprovada para ${formatCnpjMask(res.cnpj)}! A API está pronta para o desenvolvedor.`
          : 'Validação concluída com avisos. Veja o diagnóstico de cada etapa abaixo.'
      });
    } catch (err: unknown) {
      setFeedbackBanner({
        type: 'error',
        message: extractCashErrorMessage(err, 'Falha ao executar teste ao vivo da API PDV.')
      });
    } finally {
      setIsRunningSelfTest(false);
    }
  };

  const triggerTextDownload = (content: string, filename: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadMarkdownGuide = () => {
    const content = buildPdvApiDeveloperMarkdownGuide({
      baseServerUrl: backendServerUrl,
      cnpj: cleanCnpj || '39768487000192',
      storeName: tenantName,
      apiKey: includeRealKeyInSnippets ? config.key : ''
    });
    triggerTextDownload(content, `manual-api-pdv-${cleanCnpj || 'chatboot'}.md`, 'text/markdown;charset=utf-8');
  };

  const handleDownloadPostmanCollection = () => {
    const jsonContent = buildPostmanCollectionJson({
      baseServerUrl: backendServerUrl,
      cnpj: cleanCnpj || '39768487000192',
      storeName: tenantName,
      apiKey: includeRealKeyInSnippets ? config.key : ''
    });
    triggerTextDownload(
      jsonContent,
      `postman-api-pdv-${cleanCnpj || 'chatboot'}.postman_collection.json`,
      'application/json;charset=utf-8'
    );
  };

  if (!isOpen || typeof document === 'undefined') return null;

  const modalNode = (
    <div
      className="fixed inset-0 z-[10000] bg-slate-950/85 backdrop-blur-md p-2 sm:p-5 flex items-center justify-center overflow-hidden"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="API PDV por CNPJ e Documentação para Desenvolvedores"
    >
      <div
        className="w-full max-w-5xl max-h-[93vh] rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-[#f8fafc] dark:bg-[#111b21] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho */}
        <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#00a884] to-cyan-600 text-white flex items-center justify-center shadow-md shrink-0">
              <PlugZap size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">
                  API PDV Automática & Central do Desenvolvedor
                </h2>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                    config.enabled
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-700 dark:text-emerald-300'
                      : 'bg-slate-200/70 dark:bg-[#111b21] border-slate-300 dark:border-[#2a3942] text-slate-500 dark:text-[#aebac1]'
                  }`}
                >
                  {config.enabled ? 'Ativa' : 'Desativada'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0] truncate">
                {tenantName} • Referência CNPJ: <strong className="font-mono">{cleanCnpj || 'Não definido'}</strong>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela API PDV"
            className="px-3 py-2 min-h-[42px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-rose-500/50 text-xs font-bold text-slate-600 dark:text-[#aebac1] inline-flex items-center gap-1.5 active:scale-95 transition-all"
          >
            <X size={15} />
            Fechar
          </button>
        </div>

        {/* Navegação em Abas */}
        <div className="shrink-0 px-4 sm:px-6 pt-3 pb-2 border-b border-slate-200/80 dark:border-[#2a3942] bg-white/70 dark:bg-[#182229] flex flex-wrap gap-2">
          {[
            { id: 'credentials' as const, label: 'Credenciais, CNPJ & Consulta', icon: <Key size={14} /> },
            { id: 'docs' as const, label: 'Manual & Regras da API', icon: <BookOpen size={14} /> },
            { id: 'snippets' as const, label: 'Exemplos de Código & Baixar .md', icon: <Code2 size={14} /> }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 min-h-[42px] rounded-xl text-xs font-black inline-flex items-center gap-1.5 transition-all active:scale-95 ${
                activeTab === tab.id
                  ? 'bg-[#00a884] text-white shadow-sm'
                  : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]/50'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>

        {/* Corpo Rolável */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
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

          {activeTab === 'credentials' && (
            <div className="space-y-4">
              {/* CNPJ da Empresa */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <ShieldCheck size={15} className="text-[#00a884]" />
                      1. CNPJ Oficial da Loja (Chave de Envio e Consulta)
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-[#8696a0] mt-0.5">
                      O PDV enviará este CNPJ no payload, e o frontend consultará automaticamente os arquivos recebidos usando este número.
                    </p>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={cnpjInput}
                    onChange={(e) => setCnpjInput(e.target.value)}
                    aria-label="CNPJ de referência da empresa"
                    placeholder="Ex: 39768487000192 ou 39.768.487/0001-92"
                    className="flex-1 min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00a884]"
                  />
                  <button
                    type="button"
                    disabled={isSavingCnpj}
                    onClick={() => void handleSaveCnpj()}
                    className="px-4 py-2 min-h-[42px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center justify-center gap-1.5 active:scale-95 transition-all shrink-0"
                  >
                    {isSavingCnpj ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                    Salvar CNPJ
                  </button>
                </div>

                {cnpjInput && cnpjFormatValid && !cnpjMod11Valid && (
                  <p className="text-[11px] font-semibold text-amber-600 dark:text-amber-300 flex items-center gap-1.5">
                    <AlertTriangle size={12} className="shrink-0" />
                    Dígitos verificadores (DV) não conferem no módulo 11. Confira os números antes de salvar um novo CNPJ.
                  </p>
                )}
              </div>

              {/* Chave API Key e Endpoints */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Key size={15} className="text-amber-500" />
                      2. Chave de Acesso Exclusiva (`x-api-key`)
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                      Ative a chave e envie no header HTTP <code className="font-mono">x-api-key</code> do outro sistema.
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={isSavingConfig}
                    onClick={() => void handleGenerateAndSaveKey(!config.enabled)}
                    className={`px-3.5 py-2 min-h-[42px] rounded-xl text-xs font-black border transition-all active:scale-95 ${
                      config.enabled
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'border-slate-300 dark:border-[#2a3942] bg-slate-100 dark:bg-[#111b21] text-slate-700 dark:text-[#e9edef]'
                    }`}
                  >
                    {config.enabled ? '✓ API Ativada (Clique p/ Pausar)' : 'Ativar API Desta Loja'}
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="flex-1 flex items-center gap-1.5 px-3 py-2 min-h-[42px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21]">
                    <span className="flex-1 font-mono text-xs text-slate-800 dark:text-[#e9edef] truncate">
                      {config.key
                        ? showKey
                          ? config.key
                          : `${config.key.slice(0, 14)}••••••••••••••••••••••••`
                        : 'Nenhuma chave gerada ainda'}
                    </span>
                    {config.key && (
                      <button
                        type="button"
                        onClick={() => setShowKey((s) => !s)}
                        aria-label={showKey ? 'Ocultar API Key' : 'Revelar API Key'}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-white"
                      >
                        {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!config.key}
                    onClick={() => void copyText('api_key', config.key)}
                    className="px-3.5 py-2 min-h-[42px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-[#00a884] disabled:opacity-40 text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    {copiedId === 'api_key' ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                    {copiedId === 'api_key' ? 'Copiada!' : 'Copiar Key'}
                  </button>

                  <button
                    type="button"
                    disabled={isSavingConfig}
                    onClick={() => void handleRotateKey()}
                    className="px-3.5 py-2 min-h-[42px] rounded-xl border border-amber-500/40 bg-amber-500/12 hover:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-xs font-black inline-flex items-center justify-center gap-1.5 active:scale-95 transition-all"
                  >
                    <RefreshCw size={13} className={isSavingConfig ? 'animate-spin' : ''} />
                    {config.key ? 'Gerar Nova' : 'Gerar Chave'}
                  </button>
                </div>

                {/* Endpoints */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1">
                  <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-black uppercase text-[#00a884]">POST • Enviar 7 Relatórios</span>
                      <button
                        type="button"
                        onClick={() => void copyText('ingest_url', endpoints.ingestUrl)}
                        className="text-[10.5px] font-bold text-slate-500 hover:text-[#00a884] inline-flex items-center gap-1"
                      >
                        {copiedId === 'ingest_url' ? <Check size={11} /> : <Copy size={11} />}
                        Copiar
                      </button>
                    </div>
                    <p className="font-mono text-[10.5px] text-slate-700 dark:text-[#d1d7db] break-all">
                      {endpoints.ingestUrl}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-black uppercase text-emerald-600 dark:text-emerald-400">GET • Confirmar Checklist</span>
                      <button
                        type="button"
                        onClick={() => void copyText('checklist_url', endpoints.checklistUrl)}
                        className="text-[10.5px] font-bold text-slate-500 hover:text-emerald-500 inline-flex items-center gap-1"
                      >
                        {copiedId === 'checklist_url' ? <Check size={11} /> : <Copy size={11} />}
                        Copiar
                      </button>
                    </div>
                    <p className="font-mono text-[10.5px] text-slate-700 dark:text-[#d1d7db] break-all">
                      {endpoints.checklistUrl}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-black uppercase text-cyan-600 dark:text-cyan-400">GET • Consultar por CNPJ</span>
                      <button
                        type="button"
                        onClick={() => void copyText('by_cnpj_url', endpoints.byCnpjUrl)}
                        className="text-[10.5px] font-bold text-slate-500 hover:text-cyan-500 inline-flex items-center gap-1"
                      >
                        {copiedId === 'by_cnpj_url' ? <Check size={11} /> : <Copy size={11} />}
                        Copiar
                      </button>
                    </div>
                    <p className="font-mono text-[10.5px] text-slate-700 dark:text-[#d1d7db] break-all">
                      {endpoints.byCnpjUrl}
                    </p>
                  </div>
                </div>

                {/* Endpoints da Expansão ERP (NF-e, Catálogo, Estoque/CMV & DP/CMO) */}
                <div className="pt-2 border-t border-slate-200/70 dark:border-[#2a3942] space-y-2">
                  <p className="text-[10.5px] font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                    Endpoints da Expansão ERP (NF-e XML, Catálogo PDV, Estoque/CMV &amp; DP/CMO)
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                    {[
                      { id: 'nfe_ingest', tag: 'POST • Enviar NF-e XML', color: 'text-amber-600 dark:text-amber-300', url: endpoints.nfeIngestUrl },
                      { id: 'nfe_list', tag: 'GET • Listar NF-es & Fila', color: 'text-amber-600 dark:text-amber-300', url: endpoints.nfeByCnpjUrl },
                      { id: 'products_sync', tag: 'POST • Sincronizar PDV', color: 'text-emerald-600 dark:text-emerald-300', url: endpoints.productsSyncUrl },
                      { id: 'products_crud', tag: 'GET/POST • Catálogo Produtos', color: 'text-emerald-600 dark:text-emerald-300', url: endpoints.productsUrl },
                      { id: 'products_mappings', tag: 'POST • Vincular & Regra', color: 'text-emerald-600 dark:text-emerald-300', url: endpoints.productsMappingsUrl },
                      { id: 'inventory_ingest', tag: 'POST • Enviar CMV (.xlsx)', color: 'text-cyan-600 dark:text-cyan-300', url: endpoints.inventoryIngestUrl },
                      { id: 'inventory_list', tag: 'GET • Snapshots & Outliers', color: 'text-cyan-600 dark:text-cyan-300', url: endpoints.inventoryByCnpjUrl },
                      { id: 'accounting_ingest', tag: 'POST • Enviar DP/Folha', color: 'text-indigo-600 dark:text-indigo-300', url: endpoints.accountingIngestUrl },
                      { id: 'accounting_list', tag: 'GET • Docs Contábeis', color: 'text-indigo-600 dark:text-indigo-300', url: endpoints.accountingByCnpjUrl },
                      { id: 'employees_list', tag: 'GET/PATCH • Colaboradores', color: 'text-indigo-600 dark:text-indigo-300', url: endpoints.employeesUrl },
                      { id: 'cmo_panel', tag: 'GET • Painel CMO & Prime Cost', color: 'text-indigo-600 dark:text-indigo-300', url: endpoints.cmoUrl }
                    ].map((ep) => (
                      <div
                        key={ep.id}
                        className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-slate-50/75 dark:bg-[#111b21]/80 p-2.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`text-[10px] font-black uppercase ${ep.color}`}>{ep.tag}</span>
                          <button
                            type="button"
                            onClick={() => void copyText(ep.id, ep.url)}
                            className="text-[10px] font-bold text-slate-500 hover:text-[#00a884] inline-flex items-center gap-1 shrink-0"
                          >
                            {copiedId === ep.id ? <Check size={10} className="text-emerald-500" /> : <Copy size={10} />}
                            {copiedId === ep.id ? 'Copiado' : 'Copiar'}
                          </button>
                        </div>
                        <p className="font-mono text-[10px] text-slate-600 dark:text-[#aebac1] break-all">
                          {ep.url}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Validador ao Vivo 24/7 (Sandbox Dry-Run) */}
              <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/5 dark:bg-[#142520] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Sparkles size={15} className="text-emerald-500" />
                      Validação Ao Vivo para o Desenvolvedor (Sem Gravar Caixa Real)
                    </h3>
                    <p className="text-[11px] text-slate-600 dark:text-[#aebac1]">
                      Testa ao vivo disponibilidade 24/7, chave <code className="font-mono">x-api-key</code>, detecção de arquivo (<code className="font-mono">?dry_run=true</code>) e consulta de confirmação <code className="font-mono">/checklist</code>.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isRunningSelfTest}
                    onClick={() => void handleRunLiveSelfTest()}
                    className="px-4 py-2 min-h-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    {isRunningSelfTest ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}
                    {isRunningSelfTest ? 'Validando API...' : 'Validar API Ao Vivo'}
                  </button>
                </div>

                {selfTestResult && (
                  <div className="space-y-2">
                    {selfTestResult.steps.map((st) => (
                      <div
                        key={st.id}
                        className={`rounded-xl border px-3 py-2 text-[11px] flex items-start justify-between gap-2 ${
                          st.ok
                            ? 'border-emerald-500/30 bg-white/80 dark:bg-[#111b21]/80 text-slate-700 dark:text-[#d1d7db]'
                            : 'border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-black">
                            {st.ok ? (
                              <CheckCircle2 size={13} className="text-emerald-500 shrink-0" />
                            ) : (
                              <AlertTriangle size={13} className="text-amber-500 shrink-0" />
                            )}
                            <span>{st.label}</span>
                          </div>
                          <p className="mt-0.5 text-[10.5px] opacity-90">{st.detail}</p>
                        </div>
                        <span className="font-mono text-[10px] font-bold shrink-0 px-2 py-0.5 rounded bg-slate-100 dark:bg-[#202c33]">
                          HTTP {st.httpStatus || 'ERR'} • {st.latencyMs}ms
                        </span>
                      </div>
                    ))}
                    {selfTestResult.needsServerDeploy && (
                      <p className="text-[10.5px] font-bold text-amber-600 dark:text-amber-300">
                        Dica: execute &quot;Deploy Server&quot; para atualizar o backend em nuvem com o modo sandbox dry_run=true e a lista de arquivos no /checklist.
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Consulta / Pull ao Vivo pelo CNPJ */}
              <div className="rounded-2xl border border-cyan-500/35 bg-cyan-500/5 dark:bg-[#182830] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <FileCheck2 size={15} className="text-cyan-500" />
                      3. Consultar Arquivos Enviados pelo CNPJ
                    </h3>
                    <p className="text-[11px] text-slate-600 dark:text-[#aebac1]">
                      Busca na API/Supabase todos os fechamentos gravados com referência <strong className="font-mono">{cleanCnpj || 'CNPJ'}</strong> e permite abrir ou mesclar na tela.
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={isTestingPull}
                    onClick={() => void handleQueryByCnpj()}
                    className="px-4 py-2 min-h-[42px] rounded-xl bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    {isTestingPull ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                    Consultar CNPJ Agora
                  </button>
                </div>

                {queriedRecords && (
                  <div className="space-y-2">
                    {queriedSource === 'supabase_fallback' && (
                      <p className="text-[10.5px] font-semibold text-amber-700 dark:text-amber-300">
                        Modo consulta Supabase direto ativo (o endpoint HTTP externo ficará online após executar `Deploy Server`).
                      </p>
                    )}

                    {queriedRecords.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#2a3942] bg-white/70 dark:bg-[#111b21]/70 p-4 text-center text-xs text-slate-500">
                        Nenhum fechamento localizado ainda para o CNPJ {formatCnpjMask(cleanCnpj) || cleanCnpj}.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {queriedRecords.map((rec) => {
                          const isRecordClosed = Boolean(rec.closedAt) || (rec.status !== 'draft' && rec.closedAt !== null);
                          return (
                          <div
                            key={rec.sessionId}
                            className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-black text-xs text-slate-900 dark:text-white">
                                  {formatDateBr(rec.referenceDate)} • {rec.shiftLabel}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full border text-[10px] font-black ${
                                    isRecordClosed
                                      ? 'bg-rose-500/12 border-rose-500/30 text-rose-700 dark:text-rose-300'
                                      : 'bg-cyan-500/12 border-cyan-500/30 text-cyan-700 dark:text-cyan-300'
                                  }`}
                                >
                                  {isRecordClosed ? 'Fechado' : 'Rascunho'}
                                </span>
                                {rec.ingestedViaApi && (
                                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-black text-emerald-700 dark:text-emerald-300">
                                    Via API PDV
                                  </span>
                                )}
                                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#202c33] text-[10px] font-bold text-slate-600 dark:text-[#aebac1]">
                                  Saúde {Math.round(rec.healthScore)}% • {rec.files.length} arq.
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                                PDV: <strong>{formatCents(rec.systemTotalCents)}</strong> • Real: <strong>{formatCents(rec.realTotalCents)}</strong> • Dif: <strong>{formatCents(rec.diffCents)}</strong>
                              </p>
                            </div>

                            {onLoadSessionFromApi && (
                              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                {hasCurrentOpenFiles && !isCurrentSessionClosed && rec.parsedFilesSnapshot && rec.parsedFilesSnapshot.length > 0 && (
                                  <button
                                    type="button"
                                    disabled={loadingSessionId === rec.sessionId}
                                    onClick={async () => {
                                      setLoadingSessionId(rec.sessionId);
                                      try {
                                        await onLoadSessionFromApi(rec, 'merge');
                                      } finally {
                                        setLoadingSessionId(null);
                                      }
                                    }}
                                    className="px-3 py-1.5 min-h-[38px] rounded-xl border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-700 dark:text-cyan-200 text-xs font-black"
                                  >
                                    Mesclar na Tela Atual
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={loadingSessionId === rec.sessionId}
                                  onClick={async () => {
                                    setLoadingSessionId(rec.sessionId);
                                    try {
                                      await onLoadSessionFromApi(rec, 'open');
                                    } finally {
                                      setLoadingSessionId(null);
                                    }
                                  }}
                                  className="px-3 py-1.5 min-h-[38px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-black"
                                >
                                  {loadingSessionId === rec.sessionId ? 'Carregando...' : 'Abrir Caixa'}
                                </button>
                              </div>
                            )}
                          </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'docs' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-2">
                  <h3 className="text-xs font-black uppercase tracking-wider text-[#00a884] flex items-center gap-1.5">
                    <Sparkles size={14} /> Regras Facilitadoras para o PDV
                  </h3>
                  <ul className="space-y-1.5 text-xs text-slate-700 dark:text-[#e9edef] leading-relaxed">
                    <li>• <strong>Sem campo fixo por tipo:</strong> mande todos os arquivos juntos no mesmo campo <code className="font-mono">files</code>; o parser reconhece cada relatório pelo conteúdo interno.</li>
                    <li>• <strong>Lote Único ou Parcial (Híbrido):</strong> envie os 7 juntos no final do dia ou envie gradualmente; entregas extras na mesma data mesclam no rascunho atual sem apagar OFX nem maquininhas manuais.</li>
                    <li>• <strong>Multipart ou JSON Base64:</strong> funciona via <code className="font-mono">multipart/form-data</code> ou <code className="font-mono">application/json</code> (<code className="font-mono">contentBase64</code> / <code className="font-mono">contentText</code>) 24h por dia, aceitando datas <code className="font-mono">YYYY-MM-DD</code> e <code className="font-mono">DD/MM/YYYY</code>.</li>
                    <li>• <strong>Sandbox (<code className="font-mono">?dry_run=true</code>) & Proteção Contábil:</strong> o programador pode testar sem gravar caixas usando <code className="font-mono">?dry_run=true</code>; em envios reais, datas já fechadas nunca são alteradas (criam novo rascunho paralelo).</li>
                  </ul>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-2">
                  <h3 className="text-xs font-black uppercase tracking-wider text-cyan-500 flex items-center gap-1.5">
                    <FileCheck2 size={14} /> Os 7 Relatórios do PDV Reconhecidos
                  </h3>
                  <div className="space-y-1.5">
                    {PDV_7_REPORTS_SPEC.map((rep, idx) => (
                      <div key={rep.key} className="text-[11px] flex items-start gap-2">
                        <span className="w-4 h-4 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-black text-[10px] flex items-center justify-center shrink-0 mt-0.5">
                          {idx + 1}
                        </span>
                        <div>
                          <span className="font-bold text-slate-800 dark:text-white">{rep.title}</span>
                          <span className="text-slate-500 dark:text-[#8696a0]"> — {rep.detail}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-black uppercase tracking-wider text-amber-600 dark:text-amber-300">
                    Módulos da Expansão ERP Disponíveis na Mesma API
                  </h3>
                  <span className="text-[10.5px] font-semibold text-slate-500 dark:text-[#8696a0]">
                    Aceita <code className="font-mono">x-api-key</code> ou <code className="font-mono">Bearer &lt;JWT&gt;</code> + <code className="font-mono">x-tenant-id</code>
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {ERP_API_MODULES_SPEC.map((mod) => (
                    <div key={mod.title} className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-slate-50/75 dark:bg-[#111b21]/80 p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-black text-slate-900 dark:text-white">{mod.title}</span>
                        <span className={`px-2 py-0.5 rounded-full border text-[9.5px] font-mono font-bold ${mod.accent}`}>
                          REST 24/7
                        </span>
                      </div>
                      <p className="font-mono text-[10.5px] font-bold text-[#008f6f] dark:text-[#00e5a8] break-all">
                        {mod.routes}
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-[#aebac1] leading-relaxed">
                        {mod.detail}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-4 space-y-2.5">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
                  Parâmetros Aceitos em `POST /ingest` & Códigos HTTP
                </h3>
                <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                  Campos aceitos: <code className="font-mono font-bold text-slate-900 dark:text-white">cnpj</code> (obrigatório),{' '}
                  <code className="font-mono">reference_date</code> (YYYY-MM-DD, opcional — auto-detectado dos relatórios),{' '}
                  <code className="font-mono">shift_label</code>, <code className="font-mono">operator_name</code>,{' '}
                  <code className="font-mono">cash_drawer_counted</code>, <code className="font-mono">notes</code> e <code className="font-mono">files</code>.
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-[#2a3942] text-slate-500 dark:text-[#8696a0]">
                        <th className="py-1.5 pr-3">Status HTTP</th>
                        <th className="py-1.5">Comportamento</th>
                      </tr>
                    </thead>
                    <tbody>
                      {HTTP_STATUS_TABLE.map((row) => (
                        <tr key={row.code} className="border-b border-slate-100 dark:border-[#2a3942]/60 last:border-b-0">
                          <td className={`py-1.5 pr-3 font-mono font-black whitespace-nowrap ${row.color}`}>{row.code}</td>
                          <td className="py-1.5 text-slate-700 dark:text-[#d1d7db]">{row.meaning}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'snippets' && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {(['curl', 'csharp', 'node', 'python', 'php'] as const).map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => setActiveLang(lang)}
                      className={`px-3 py-1.5 min-h-[38px] rounded-xl text-xs font-black transition-all ${
                        activeLang === lang
                          ? 'bg-[#00a884] text-white'
                          : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1]'
                      }`}
                    >
                      {snippets[lang].label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-[#aebac1] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeRealKeyInSnippets}
                      onChange={(e) => setIncludeRealKeyInSnippets(e.target.checked)}
                      className="rounded border-slate-300 text-[#00a884] focus:ring-[#00a884]"
                    />
                    Incluir API Key real no exemplo
                  </label>
                  <button
                    type="button"
                    onClick={handleDownloadMarkdownGuide}
                    className="px-3.5 py-2 min-h-[42px] rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    <Download size={14} />
                    Baixar Manual (.md)
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadPostmanCollection}
                    className="px-3.5 py-2 min-h-[42px] rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    <Download size={14} />
                    Baixar Postman (.json)
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-[#0b141a] overflow-hidden shadow-inner">
                <div className="px-4 py-2.5 bg-[#182229] border-b border-[#2a3942] flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#e9edef] flex items-center gap-1.5">
                    <Terminal size={14} className="text-[#00a884]" />
                    {snippets[activeLang].title}
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText(`code_${activeLang}`, snippets[activeLang].code)}
                    className="px-2.5 py-1 rounded-lg bg-[#202c33] hover:bg-[#2a3942] text-[#e9edef] text-[11px] font-bold inline-flex items-center gap-1"
                  >
                    {copiedId === `code_${activeLang}` ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                    {copiedId === `code_${activeLang}` ? 'Copiado!' : 'Copiar Código'}
                  </button>
                </div>
                <pre className="p-4 text-[11.5px] leading-relaxed font-mono text-emerald-100 overflow-x-auto">
                  {snippets[activeLang].code}
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
}
