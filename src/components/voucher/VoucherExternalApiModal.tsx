import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Key,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Terminal,
  Trash2,
  X
} from 'lucide-react';
import {
  formatBRL,
  getEngineUrl,
  getVoucherAvailableBalance,
  VoucherApiKeyRecord,
  VoucherRecord,
  voucherService
} from '../../services/voucherService';
import { BrlCurrencyInput } from '../ui/BrlCurrencyInput';
import { parseFormattedBrlToReais } from '../../utils/currencyInputMask.mjs';

interface VoucherExternalApiModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  storeName: string;
  vouchers: VoucherRecord[];
  onRefreshDashboard: () => Promise<void>;
  onToast: (type: 'success' | 'error' | 'info', msg: string) => void;
}

type ModalTab = 'keys' | 'docs' | 'sandbox';

const ALL_CHANNELS = [
  { id: 'GASTROFOOD', label: 'GastroFood (ERP / Delivery / Salão)' },
  { id: 'TOTEM', label: 'Totem de Autoatendimento' },
  { id: 'PDV_RESTAURANTE', label: 'PDV / Frente de Caixa' }
];

export const VoucherExternalApiModal: React.FC<VoucherExternalApiModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  storeName,
  vouchers,
  onRefreshDashboard,
  onToast
}) => {
  const [tab, setTab] = useState<ModalTab>('keys');
  const [apiKeys, setApiKeys] = useState<VoucherApiKeyRecord[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);

  // Create Key Form
  const [keyName, setKeyName] = useState('');
  const [selectedChannels, setSelectedChannels] = useState<string[]>([
    'GASTROFOOD',
    'TOTEM',
    'PDV_RESTAURANTE'
  ]);
  const [creatingKey, setCreatingKey] = useState(false);
  const [newlyCreatedRawKey, setNewlyCreatedRawKey] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Sandbox State
  const [sandboxCode, setSandboxCode] = useState('');
  const [sandboxChannel, setSandboxChannel] = useState<'GASTROFOOD' | 'TOTEM' | 'PDV_RESTAURANTE'>('GASTROFOOD');
  const [sandboxOrderAmount, setSandboxOrderAmount] = useState('32');
  const [sandboxOrderRef, setSandboxOrderRef] = useState(() => `PED-${Math.floor(1000 + Math.random() * 9000)}`);
  const [sandboxCapAtAvailable, setSandboxCapAtAvailable] = useState(true);
  const [sandboxCustomApiKey, setSandboxCustomApiKey] = useState('');
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [sandboxLastTxId, setSandboxLastTxId] = useState<string | null>(null);
  const [sandboxOutput, setSandboxOutput] = useState<any>(null);

  const loadKeys = useCallback(async () => {
    if (!tenantId) return;
    setLoadingKeys(true);
    try {
      const res = await voucherService.merchantListApiKeys(tenantId);
      setApiKeys(res.api_keys || []);
    } catch (err: any) {
      onToast('error', err?.message || 'Erro ao listar chaves de API.');
    } finally {
      setLoadingKeys(false);
    }
  }, [tenantId, onToast]);

  useEffect(() => {
    if (!isOpen) return;
    setNewlyCreatedRawKey(null);
    loadKeys();

    const firstUsable = vouchers.find((v) => {
      const st = String(v.status || '').toUpperCase();
      return !['RESGATADO', 'UTILIZADO', 'CANCELADO', 'EXPIRADO'].includes(st) && getVoucherAvailableBalance(v) > 0;
    });
    if (firstUsable && !sandboxCode) {
      setSandboxCode(firstUsable.public_token);
    }
  }, [isOpen, loadKeys, vouchers]);

  if (!isOpen) return null;

  const baseUrl = `${getEngineUrl()}/api/v1/vouchers/external`;

  const copyText = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onToast('success', `${label} copiado!`);
      setTimeout(() => setCopiedId(null), 2200);
    } catch {
      onToast('error', 'Não foi possível copiar.');
    }
  };

  const toggleChannel = (ch: string) => {
    setSelectedChannels((prev) =>
      prev.includes(ch) ? (prev.length > 1 ? prev.filter((x) => x !== ch) : prev) : [...prev, ch]
    );
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyName.trim()) {
      onToast('error', 'Informe um nome identificador (ex: GastroFood Loja Principal).');
      return;
    }
    setCreatingKey(true);
    try {
      const res = await voucherService.merchantCreateApiKey(tenantId, keyName.trim(), [
        ...selectedChannels,
        'API_EXTERNA'
      ]);
      setNewlyCreatedRawKey(res.raw_api_key);
      setSandboxCustomApiKey(res.raw_api_key);
      setKeyName('');
      onToast('success', 'Chave de API gerada! Copie e salve agora (exibida apenas uma vez).');
      await loadKeys();
    } catch (err: any) {
      onToast('error', err?.message || 'Erro ao gerar chave de API.');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevokeKey = async (k: VoucherApiKeyRecord) => {
    if (!window.confirm(`Revogar permanentemente a chave "${k.nome}" (${k.key_prefix})?`)) return;
    setRevokingId(k.id);
    try {
      await voucherService.merchantRevokeApiKey(tenantId, k.id);
      onToast('info', `Chave "${k.nome}" revogada imediatamente.`);
      await loadKeys();
    } catch (err: any) {
      onToast('error', err?.message || 'Erro ao revogar chave.');
    } finally {
      setRevokingId(null);
    }
  };

  const handleSandboxValidate = async () => {
    if (!sandboxCode.trim()) {
      onToast('error', 'Informe ou selecione um código de voucher para testar.');
      return;
    }
    setSandboxBusy(true);
    try {
      const amount = parseFormattedBrlToReais(sandboxOrderAmount);
      const res = await voucherService.externalValidateVoucher({
        code: sandboxCode.trim(),
        orderAmount: amount > 0 ? amount : null,
        channel: sandboxChannel,
        apiKey: sandboxCustomApiKey.trim() || null,
        tenantId
      });
      setSandboxOutput({ action: 'VALIDATE (Pré-Checkout)', timestamp: new Date().toISOString(), response: res });
      onToast(
        res.canRedeem ? 'success' : 'info',
        res.canRedeem
          ? `Voucher válido! Abaterá ${formatBRL(res.simulation.applicableAmount)} e sobrará ${formatBRL(res.simulation.remainingVoucherBalanceAfter)} no voucher.`
          : `Bloqueado: ${res.reason || res.code}`
      );
    } catch (err: any) {
      setSandboxOutput({ action: 'VALIDATE (Erro)', error: err?.message });
      onToast('error', err?.message || 'Falha na validação.');
    } finally {
      setSandboxBusy(false);
    }
  };

  const handleSandboxRedeem = async () => {
    if (!sandboxCode.trim()) {
      onToast('error', 'Informe um código de voucher.');
      return;
    }
    const amount = parseFormattedBrlToReais(sandboxOrderAmount);
    if (amount <= 0) {
      onToast('error', 'Informe um valor a descontar maior que R$ 0,00.');
      return;
    }
    setSandboxBusy(true);
    try {
      const idemKey = `sbx-${sandboxChannel.toLowerCase()}-${sandboxOrderRef.trim() || Date.now()}-${amount}`;
      const res = await voucherService.externalRedeemVoucher({
        code: sandboxCode.trim(),
        amount,
        capAtAvailableBalance: sandboxCapAtAvailable,
        channel: sandboxChannel,
        externalOrderId: sandboxOrderRef.trim() || null,
        idempotencyKey: idemKey,
        apiKey: sandboxCustomApiKey.trim() || null,
        tenantId
      });
      setSandboxLastTxId(res.transactionId);
      setSandboxOutput({ action: 'REDEEM (Consumo Atômico)', timestamp: new Date().toISOString(), response: res });
      onToast(
        'success',
        `Debitado ${formatBRL(res.debitedAmount)}! Novo saldo do voucher: ${formatBRL(res.voucherBalanceAfter)}.`
      );
      await onRefreshDashboard();
    } catch (err: any) {
      setSandboxOutput({ action: 'REDEEM (Erro)', error: err?.message });
      onToast('error', err?.message || 'Erro ao descontar valor.');
    } finally {
      setSandboxBusy(false);
    }
  };

  const handleSandboxReverse = async () => {
    if (!sandboxLastTxId && !sandboxOrderRef.trim()) {
      onToast('error', 'Realize um consumo ou informe o Nº do Pedido Externo para estornar.');
      return;
    }
    setSandboxBusy(true);
    try {
      const res = await voucherService.externalReverseRedemption({
        transactionId: sandboxLastTxId || null,
        externalOrderId: sandboxLastTxId ? null : sandboxOrderRef.trim(),
        code: sandboxCode.trim() || null,
        reason: `Estorno de teste via Sandbox (${sandboxChannel})`,
        apiKey: sandboxCustomApiKey.trim() || null,
        tenantId
      });
      setSandboxLastTxId(null);
      setSandboxOutput({ action: 'REVERSE (Estorno Atômico)', timestamp: new Date().toISOString(), response: res });
      onToast('success', `Estorno concluído! +${formatBRL(res.refundedAmount)} devolvidos ao saldo do voucher.`);
      await onRefreshDashboard();
    } catch (err: any) {
      setSandboxOutput({ action: 'REVERSE (Erro)', error: err?.message });
      onToast('error', err?.message || 'Erro ao estornar transação.');
    } finally {
      setSandboxBusy(false);
    }
  };

  const curlValidateSnippet = `curl -X POST "${baseUrl}/validate" \\
  -H "Content-Type: application/json" \\
  -H "x-voucher-api-key: vch_live_SUA_CHAVE_AQUI" \\
  -d '{
    "code": "BURGUE-470E4CFB",
    "orderAmount": 68.90,
    "channel": "GASTROFOOD"
  }'`;

  const curlRedeemSnippet = `curl -X POST "${baseUrl}/redeem" \\
  -H "Content-Type: application/json" \\
  -H "x-voucher-api-key: vch_live_SUA_CHAVE_AQUI" \\
  -H "Idempotency-Key: pedido-gastrofood-10492" \\
  -d '{
    "code": "BURGUE-470E4CFB",
    "amount": 68.90,
    "capAtAvailableBalance": true,
    "channel": "GASTROFOOD",
    "externalOrderId": "10492",
    "operatorName": "Caixa 01 / Totem"
  }'`;

  const curlReverseSnippet = `curl -X POST "${baseUrl}/reverse" \\
  -H "Content-Type: application/json" \\
  -H "x-voucher-api-key: vch_live_SUA_CHAVE_AQUI" \\
  -d '{
    "externalOrderId": "10492",
    "reason": "Pedido cancelado no GastroFood"
  }'`;

  const usableVouchers = vouchers.filter((v) => {
    const st = String(v.status || '').toUpperCase();
    return !['CANCELADO', 'EXPIRADO'].includes(st);
  });

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-0 sm:p-4">
      <div className="w-full max-w-4xl max-h-[92dvh] flex flex-col rounded-t-[28px] sm:rounded-3xl bg-[#0b1526] border border-white/15 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-white/10 bg-white/[0.03]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center text-emerald-300 shrink-0">
              <Code2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-white truncate">
                API Moeda Virtual • GastroFood &amp; Totem
              </h2>
              <p className="text-xs text-slate-400 truncate">
                Validação, consumo parcial/total com idempotência e estorno em tempo real para {storeName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center text-slate-300 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="shrink-0 px-4 sm:px-6 pt-3 pb-2 border-b border-white/10 flex items-center gap-2 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => setTab('keys')}
            className={`h-10 px-4 rounded-xl text-xs font-extrabold flex items-center gap-2 shrink-0 transition ${
              tab === 'keys'
                ? 'bg-emerald-500 text-slate-950'
                : 'bg-white/[0.04] hover:bg-white/[0.09] text-slate-300 border border-white/10'
            }`}
          >
            <Key className="w-4 h-4" /> Chaves de API ({apiKeys.filter((k) => k.ativo).length})
          </button>
          <button
            type="button"
            onClick={() => setTab('sandbox')}
            className={`h-10 px-4 rounded-xl text-xs font-extrabold flex items-center gap-2 shrink-0 transition ${
              tab === 'sandbox'
                ? 'bg-emerald-500 text-slate-950'
                : 'bg-white/[0.04] hover:bg-white/[0.09] text-slate-300 border border-white/10'
            }`}
          >
            <Play className="w-4 h-4" /> Simulador / Sandbox ao Vivo
          </button>
          <button
            type="button"
            onClick={() => setTab('docs')}
            className={`h-10 px-4 rounded-xl text-xs font-extrabold flex items-center gap-2 shrink-0 transition ${
              tab === 'docs'
                ? 'bg-emerald-500 text-slate-950'
                : 'bg-white/[0.04] hover:bg-white/[0.09] text-slate-300 border border-white/10'
            }`}
          >
            <BookOpen className="w-4 h-4" /> Endpoints &amp; Exemplos GastroFood/Totem
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 sm:p-6 pb-8 space-y-5">
          {/* ==================== TAB 1: API KEYS ==================== */}
          {tab === 'keys' && (
            <div className="space-y-5">
              <div className="p-3.5 rounded-2xl bg-cyan-500/10 border border-cyan-400/25 flex items-start gap-2.5 text-xs text-cyan-100">
                <ShieldCheck className="w-4 h-4 text-cyan-300 shrink-0 mt-0.5" />
                <div>
                  Cada chave <code className="font-mono text-emerald-300">vch_live_...</code> é isolada exclusivamente
                  para <strong>{storeName}</strong> e armazenada em banco apenas como hash criptográfico{' '}
                  <strong>SHA-256</strong>. Use no GastroFood ou no Totem para consultar saldo, descontar valores e
                  estornar pedidos cancelados.
                </div>
              </div>

              {newlyCreatedRawKey && (
                <div className="p-4 rounded-2xl bg-emerald-950/90 border-2 border-emerald-400/60 space-y-2.5 shadow-xl">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" /> Chave Gerada — Copie Agora (Exibição Única!)
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText('rawkey', newlyCreatedRawKey, 'Chave de API')}
                      className="h-9 px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold flex items-center gap-1.5"
                    >
                      {copiedId === 'rawkey' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                      Copiar Chave
                    </button>
                  </div>
                  <div className="p-3 rounded-xl bg-black/60 border border-emerald-500/30 font-mono text-xs text-emerald-200 break-all select-all">
                    {newlyCreatedRawKey}
                  </div>
                </div>
              )}

              {/* Create Key Form */}
              <form
                onSubmit={handleCreateKey}
                className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3.5"
              >
                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
                  Gerar Nova Credencial de Integração
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <input
                    type="text"
                    value={keyName}
                    onChange={(e) => setKeyName(e.target.value)}
                    placeholder="Ex: GastroFood PDV Principal ou Totem Salão 01"
                    className="sm:col-span-8 h-11 px-3.5 rounded-xl bg-slate-900 border border-white/15 text-sm text-white focus:outline-none focus:border-emerald-400"
                  />
                  <button
                    type="submit"
                    disabled={creatingKey}
                    className="sm:col-span-4 h-11 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {creatingKey ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                    Gerar Chave vch_live_
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  {ALL_CHANNELS.map((ch) => {
                    const checked = selectedChannels.includes(ch.id);
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => toggleChannel(ch.id)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                          checked
                            ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                            : 'bg-white/5 border-white/10 text-slate-400'
                        }`}
                      >
                        {checked ? '✓ ' : ''}
                        {ch.label}
                      </button>
                    );
                  })}
                </div>
              </form>

              {/* Active / Revoked Keys List */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="font-bold uppercase tracking-wider">Chaves Cadastradas Nesta Loja</span>
                  <button
                    type="button"
                    onClick={loadKeys}
                    className="text-cyan-300 hover:underline flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingKeys ? 'animate-spin' : ''}`} /> Atualizar
                  </button>
                </div>

                {loadingKeys ? (
                  <div className="p-8 text-center text-slate-400 text-xs flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-emerald-400" /> Carregando credenciais...
                  </div>
                ) : apiKeys.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-white/[0.02] border border-dashed border-white/15 text-center text-xs text-slate-400">
                    Nenhuma chave gerada ainda. Crie sua primeira chave acima para conectar o GastroFood ou Totem.
                  </div>
                ) : (
                  <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-white/[0.02] overflow-hidden">
                    {apiKeys.map((k) => (
                      <div
                        key={k.id}
                        className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-white">{k.nome}</span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                k.ativo
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                                  : 'bg-rose-500/20 text-rose-300 border border-rose-400/30'
                              }`}
                            >
                              {k.ativo ? 'Ativa' : 'Revogada'}
                            </span>
                            <span className="font-mono text-xs text-cyan-300 bg-black/40 px-2 py-0.5 rounded-lg">
                              {k.key_prefix}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>Canais: {(k.canais_permitidos || []).join(', ')}</span>
                            <span>• Criada em {new Date(k.created_at).toLocaleDateString('pt-BR')}</span>
                            {k.last_used_at && (
                              <span className="text-emerald-300">
                                • Último uso: {new Date(k.last_used_at).toLocaleString('pt-BR')}
                              </span>
                            )}
                          </div>
                        </div>

                        {k.ativo && (
                          <button
                            type="button"
                            disabled={revokingId === k.id}
                            onClick={() => handleRevokeKey(k)}
                            className="h-9 px-3.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-rose-200 text-xs font-bold flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                          >
                            {revokingId === k.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                            Revogar
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ==================== TAB 2: LIVE SANDBOX ==================== */}
          {tab === 'sandbox' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-400/30 text-xs text-amber-100 flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <span>
                  <strong>Simulador Transacional Real:</strong> Teste agora o fluxo exato que o GastroFood ou o Totem
                  executam ao ler o voucher de um colaborador (consulta de saldo, abatimento parcial/total e estorno).
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Selecionar Voucher da Loja ou Digitar Código
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={usableVouchers.some((v) => v.public_token === sandboxCode) ? sandboxCode : ''}
                      onChange={(e) => {
                        if (e.target.value) setSandboxCode(e.target.value);
                      }}
                      className="w-1/2 h-11 px-2.5 rounded-xl bg-slate-900 border border-white/15 text-xs text-white"
                    >
                      <option value="">-- Escolher --</option>
                      {usableVouchers.map((v) => (
                        <option key={v.id} value={v.public_token}>
                          {v.public_token} ({formatBRL(getVoucherAvailableBalance(v))} • {v.status})
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={sandboxCode}
                      onChange={(e) => setSandboxCode(e.target.value)}
                      placeholder="Código ex: BURGUE-..."
                      className="w-1/2 h-11 px-3 rounded-xl bg-slate-900 border border-white/15 text-xs font-mono text-white"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Valor do Pedido (R$)</label>
                    <BrlCurrencyInput
                      valueText={sandboxOrderAmount}
                      onChangeText={setSandboxOrderAmount}
                      className="w-full h-11 px-3 rounded-xl bg-slate-900 border border-white/15 text-sm font-bold text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">Canal Origem</label>
                    <select
                      value={sandboxChannel}
                      onChange={(e) => setSandboxChannel(e.target.value as any)}
                      className="w-full h-11 px-2.5 rounded-xl bg-slate-900 border border-white/15 text-xs font-bold text-white"
                    >
                      <option value="GASTROFOOD">GASTROFOOD</option>
                      <option value="TOTEM">TOTEM</option>
                      <option value="PDV_RESTAURANTE">PDV_RESTAURANTE</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Nº Pedido Externo (GastroFood / Totem)
                  </label>
                  <input
                    type="text"
                    value={sandboxOrderRef}
                    onChange={(e) => setSandboxOrderRef(e.target.value)}
                    placeholder="Ex: GF-10492"
                    className="w-full h-10 px-3 rounded-xl bg-slate-900 border border-white/15 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Chave vch_live_ (opcional — vazio usa sessão atual)
                  </label>
                  <input
                    type="text"
                    value={sandboxCustomApiKey}
                    onChange={(e) => setSandboxCustomApiKey(e.target.value)}
                    placeholder="vch_live_..."
                    className="w-full h-10 px-3 rounded-xl bg-slate-900 border border-white/15 text-xs font-mono text-emerald-300"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sandboxCapAtAvailable}
                  onChange={(e) => setSandboxCapAtAvailable(e.target.checked)}
                  className="w-4 h-4 rounded accent-emerald-500"
                />
                Se o pedido for maior que o saldo do voucher, descontar todo o saldo disponível e retornar a diferença a
                pagar pelo cliente (<code className="text-cyan-300">capAtAvailableBalance: true</code>)
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={sandboxBusy}
                  onClick={handleSandboxValidate}
                  className="h-11 px-4 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/35 text-cyan-200 text-xs font-extrabold flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {sandboxBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                  1. Simular / Validar
                </button>
                <button
                  type="button"
                  disabled={sandboxBusy}
                  onClick={handleSandboxRedeem}
                  className="h-11 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {sandboxBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                  2. Descontar Valor (Baixa)
                </button>
                <button
                  type="button"
                  disabled={sandboxBusy}
                  onClick={handleSandboxReverse}
                  className="h-11 px-4 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/35 text-amber-200 text-xs font-extrabold flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {sandboxBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                  3. Estornar Transação
                </button>
              </div>

              {sandboxOutput && (
                <div className="rounded-2xl bg-slate-950 border border-white/15 overflow-hidden">
                  <div className="px-4 py-2 bg-white/[0.04] border-b border-white/10 flex items-center justify-between text-xs">
                    <span className="font-bold text-emerald-300 flex items-center gap-1.5">
                      <Terminal className="w-3.5 h-3.5" /> Resposta JSON da API ({sandboxOutput.action})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        copyText('sbxout', JSON.stringify(sandboxOutput.response || sandboxOutput, null, 2), 'JSON')
                      }
                      className="text-slate-400 hover:text-white flex items-center gap-1"
                    >
                      <Copy className="w-3.5 h-3.5" /> Copiar
                    </button>
                  </div>
                  <pre className="p-4 text-[11px] font-mono text-cyan-200 overflow-x-auto max-h-72">
                    {JSON.stringify(sandboxOutput.response || sandboxOutput, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}

          {/* ==================== TAB 3: TECHNICAL DOCS ==================== */}
          {tab === 'docs' && (
            <div className="space-y-4 text-xs">
              <div className="p-4 rounded-2xl bg-slate-950 border border-white/10 space-y-2">
                <div className="font-bold text-white">Base URL da API Externa</div>
                <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-black/50 border border-white/10 font-mono text-emerald-300">
                  <span className="truncate">{baseUrl}</span>
                  <button
                    type="button"
                    onClick={() => copyText('baseurl', baseUrl, 'Base URL')}
                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-white shrink-0"
                  >
                    Copiar
                  </button>
                </div>
              </div>

              {[
                {
                  id: 'val',
                  title: '1. POST /external/validate — Validar Voucher no Checkout (Sem Descontar)',
                  desc: 'Verifica validade, campanha, empresa ativa e calcula exatamente quanto o voucher cobre do pedido e quanto sobra.',
                  code: curlValidateSnippet
                },
                {
                  id: 'red',
                  title: '2. POST /external/redeem — Descontar Valor (Parcial ou Integral) com Idempotência',
                  desc: 'Trava a linha no PostgreSQL (FOR UPDATE), abate o consumo, encadeia hash SHA-256 no Ledger e impede cobrança duplicada via Idempotency-Key.',
                  code: curlRedeemSnippet
                },
                {
                  id: 'rev',
                  title: '3. POST /external/reverse — Estornar Consumo (Cancelamento de Pedido)',
                  desc: 'Restaura atomicamente o saldo descontado ao voucher caso o pedido seja cancelado no GastroFood ou Totem.',
                  code: curlReverseSnippet
                }
              ].map((block) => (
                <div key={block.id} className="rounded-2xl bg-white/[0.03] border border-white/10 overflow-hidden">
                  <div className="p-3.5 border-b border-white/10 flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-white">{block.title}</div>
                      <div className="text-slate-400 mt-0.5">{block.desc}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => copyText(block.id, block.code, 'Snippet cURL')}
                      className="h-8 px-3 rounded-lg bg-white/10 hover:bg-white/15 text-white font-semibold flex items-center gap-1.5 shrink-0"
                    >
                      {copiedId === block.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      Copiar
                    </button>
                  </div>
                  <pre className="p-3.5 bg-slate-950 font-mono text-[11px] text-cyan-200 overflow-x-auto">
                    {block.code}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
