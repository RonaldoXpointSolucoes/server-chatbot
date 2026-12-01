export const SUPPORT_WHATSAPP_NUMBER = '551141351987';
export const DEFAULT_VERCEL_RELAY_URL = 'https://reconecta-zap.vercel.app/api/client-diagnostic';
export const SECONDARY_VERCEL_RELAY_URL = 'https://chat-boot-theta.vercel.app/api/client-diagnostic';

export function buildSupportWhatsappUrl(summary = '') {
  return `https://wa.me/${SUPPORT_WHATSAPP_NUMBER}?text=${encodeURIComponent(summary)}`;
}

/**
 * Classifies client-machine network & API probe results into a treated PT-BR diagnosis.
 */
export function classifyClientProbeOutcome({
  baselineOk = true,
  healthSamples = [],
  probeResult = null,
  instance = {}
} = {}) {
  const totalPings = healthSamples.length;
  const okSamples = healthSamples.filter((s) => s.ok);
  const failedSamples = healthSamples.filter((s) => !s.ok);
  const avgRttMs = okSamples.length > 0
    ? Math.round(okSamples.reduce((acc, s) => acc + s.ms, 0) / okSamples.length)
    : null;
  const maxRttMs = okSamples.length > 0
    ? Math.max(...okSamples.map((s) => s.ms))
    : null;
  const lastErr = failedSamples[failedSamples.length - 1]?.error || probeResult?.error || '';
  const instName = instance.display_name || instance.id || 'Instância';

  const metrics = {
    baselineOk,
    totalPings,
    okPings: okSamples.length,
    failedPings: failedSamples.length,
    avgRttMs,
    maxRttMs,
    probeHttpStatus: probeResult?.httpStatus ?? null,
    socketReady: probeResult?.socketReady ?? null
  };

  if (!baselineOk && totalPings > 0 && okSamples.length === 0) {
    return {
      diagnosisCode: 'CLIENT_OFFLINE',
      severity: 'warn',
      treatedTitle: 'Sem acesso à internet nesta máquina',
      treatedMessage: 'Não foi possível acessar nem a internet pública nem o servidor da API a partir deste computador.',
      customerActionSteps: [
        'Verifique cabo de rede, Wi-Fi ou conexão de internet nesta estação.',
        'Após restabelecer a internet, clique novamente em Testar Conexão.'
      ],
      supportSummary: `Estação sem conectividade de internet ao testar ${instName}.`,
      metrics
    };
  }

  if (baselineOk && totalPings > 0 && okSamples.length === 0) {
    return {
      diagnosisCode: 'NODE_UNREACHABLE_CLIENT_BLOCKED',
      severity: 'warn',
      treatedTitle: 'Bloqueio ou falha isolada nesta estação ao acessar o servidor da API',
      treatedMessage: `Sua internet está ativa, mas esta máquina não conseguiu alcançar o servidor oficial da API (${lastErr || 'timeout/bloqueio de rede'}). O servidor está operando normalmente.`,
      customerActionSteps: [
        'Verifique se o firewall, antivírus ou proxy corporativo está bloqueando domínios *.sslip.io ou a porta HTTPS (443).',
        'Teste alterar o DNS da máquina/roteador para Cloudflare (1.1.1.1) ou Google (8.8.8.8).',
        'Caso utilize sistema ERP local, peça ao suporte de TI para liberar o domínio da API.'
      ],
      supportSummary: `Estação do cliente com internet ativa NÃO conseguiu alcançar o servidor Node (${lastErr || 'timeout/DNS/firewall'}).`,
      metrics
    };
  }

  if (failedSamples.length > 0 || (avgRttMs !== null && avgRttMs >= 1800)) {
    return {
      diagnosisCode: 'CLIENT_CONNECTION_UNSTABLE_OR_SLOW',
      severity: 'warn',
      treatedTitle: 'Conexão lenta ou instável na estação do cliente',
      treatedMessage: `O servidor respondeu, mas a rede desta máquina apresentou oscilação ou lentidão (média ${avgRttMs ?? 'N/D'}ms, ${failedSamples.length}/${totalPings} falhas).`,
      customerActionSteps: [
        'Verifique se há congestionamento, VPN lenta ou perda de pacotes no Wi-Fi/rede local.',
        'No sistema externo/ERP que envia mensagens, aumente o timeout HTTP de envio para 20s a 30s.'
      ],
      supportSummary: `Rede local lenta/oscilante (${failedSamples.length}/${totalPings} falhas, média ${avgRttMs ?? 'N/D'}ms).`,
      metrics
    };
  }

  if (probeResult && !probeResult.ok && probeResult.networkError) {
    return {
      diagnosisCode: 'CLIENT_FIREWALL_BLOCKED_POST',
      severity: 'warn',
      treatedTitle: 'Firewall ou proxy bloqueando envios POST nesta estação',
      treatedMessage: `Consultas simples (GET) funcionam, mas requisições de envio (POST) foram bloqueadas na rede/navegador desta máquina (${probeResult.error || 'network error'}).`,
      customerActionSteps: [
        'Peça à TI para verificar inspeção HTTPS, antivírus web ou firewall bloqueando requisições POST externas.',
        'Rode o comando PowerShell/Node de diagnóstico na máquina onde o ERP está instalado.'
      ],
      supportSummary: `GET /health respondeu em ${avgRttMs}ms, mas POST /message/probe foi bloqueado na rede do cliente.`,
      metrics
    };
  }

  if (probeResult && (probeResult.code === 'APIKEY_HEADER_MISSING' || (probeResult.ok && probeResult.headersReceived && !probeResult.headersReceived.apikey))) {
    return {
      diagnosisCode: 'PROXY_STRIPPED_APIKEY_HEADER',
      severity: 'warn',
      treatedTitle: 'Cabeçalho de autenticação "apikey" foi bloqueado no trajeto',
      treatedMessage: 'O servidor alcançou sua requisição, mas o cabeçalho "apikey" não chegou (proxy ou firewall corporativo pode estar removendo cabeçalhos customizados).',
      customerActionSteps: [
        'Configure exceção no proxy/WAF local para o header "apikey".',
        'Alternativamente, configure seu sistema para enviar também "Authorization: Bearer <CHAVE_DA_INSTANCIA>".'
      ],
      supportSummary: `Proxy/rede do cliente removeu o header apikey ao atingir o servidor.`,
      metrics
    };
  }

  if (probeResult && probeResult.ok && probeResult.socketReady === false) {
    return {
      diagnosisCode: 'INSTANCE_DISCONNECTED',
      severity: 'warn',
      treatedTitle: 'Rede OK, mas a instância WhatsApp está desconectada',
      treatedMessage: `Esta máquina alcançou o servidor rapidamente (${avgRttMs}ms), porém o chip da instância "${instName}" não está conectado no momento (status: ${probeResult.dbStatus || 'offline'}).`,
      customerActionSteps: [
        'Leia o QR Code ou Código de 8 Dígitos aqui no ReconectaZap para reconectar o WhatsApp.',
        'Após aparecer "Conectado", tente enviar pela API novamente.'
      ],
      supportSummary: `Rede da estação está saudável (${avgRttMs}ms), porém instância "${instName}" estava desconectada.`,
      metrics
    };
  }

  return {
    diagnosisCode: 'EXTERNAL_API_HEALTHY_CHECK_ERP',
    severity: 'info',
    treatedTitle: 'Conexão da estação com a API está saudável!',
    treatedMessage: `Esta máquina alcançou o servidor em ${avgRttMs ?? 0}ms (0% de perda), com autenticação e WhatsApp prontos. Se o sistema terceiro não envia, verifique URL, JSON ou timeout dentro dele.`,
    customerActionSteps: [
      'Confirme no seu sistema externo se a URL está exata: POST {URL}/message/sendText/{ID_DA_INSTANCIA}.',
      'Verifique se o JSON enviado tem {"number":"55...","text":"..."} e header Content-Type: application/json.',
      'Se o seu ERP roda em outro servidor/serviço Windows, execute o comando de diagnóstico no terminal daquela máquina.'
    ],
    supportSummary: `Sonda do navegador saudável (${avgRttMs ?? 0}ms, 0 falhas). Possível erro de config no ERP ou processo isolado.`,
    metrics
  };
}

/**
 * Runs live network + dry-run auth probes from the client station and reports diagnostics via Node or Vercel->Ronaldo-Web->Suporte.
 */
export async function runClientNetworkProbe({
  engineBaseUrl,
  fallbackRelayUrls = [DEFAULT_VERCEL_RELAY_URL, SECONDARY_VERCEL_RELAY_URL],
  baselineUrl = null,
  instance = {},
  fetchImpl = fetch,
  onStep = () => {}
} = {}) {
  const cleanEngine = String(engineBaseUrl || '').replace(/\/+$/, '');
  const checks = [];

  onStep('Verificando acesso básico à internet...');
  let baselineOk = true;
  if (baselineUrl) {
    try {
      const baseRes = await fetchImpl(`${baselineUrl}${baselineUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(4000)
      });
      baselineOk = baseRes.ok || baseRes.status < 500;
      checks.push({ step: 'internet_baseline', ok: baselineOk, status: baseRes.status });
    } catch (err) {
      baselineOk = typeof navigator !== 'undefined' ? navigator.onLine !== false : false;
      checks.push({ step: 'internet_baseline', ok: baselineOk, error: err?.message || 'offline' });
    }
  }

  onStep('Testando latência e alcance direto ao servidor da API (3 amostras)...');
  const healthSamples = [];
  for (let i = 0; i < 3; i++) {
    const start = Date.now();
    try {
      const res = await fetchImpl(`${cleanEngine}/health?_t=${Date.now()}_${i}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(4500)
      });
      const ms = Date.now() - start;
      const sample = { ok: res.ok, ms, status: res.status };
      healthSamples.push(sample);
    } catch (err) {
      healthSamples.push({
        ok: false,
        ms: Date.now() - start,
        error: err?.name === 'TimeoutError' ? 'Timeout (>4,5s)' : err?.message || 'Falha de rede/DNS/TLS'
      });
    }
  }
  checks.push({ step: 'node_health', samples: healthSamples });

  onStep('Testando autenticação e envio seco (POST /message/probe)...');
  let probeResult = null;
  if (healthSamples.some((s) => s.ok) && instance?.id && instance?.api_key) {
    try {
      const res = await fetchImpl(`${cleanEngine}/message/probe/${encodeURIComponent(instance.id)}`, {
        method: 'POST',
        cache: 'no-store',
        signal: AbortSignal.timeout(7000),
        headers: {
          'Content-Type': 'application/json',
          apikey: instance.api_key
        },
        body: JSON.stringify({ number: SUPPORT_WHATSAPP_NUMBER, text: 'network-probe' })
      });
      const json = await res.json().catch(() => ({}));
      probeResult = {
        ok: res.ok && Boolean(json?.ok),
        httpStatus: res.status,
        code: json?.code || '',
        headersReceived: json?.headers_received || null,
        socketReady: json?.socket_ready,
        dbStatus: json?.db_status,
        error: json?.error || ''
      };
      checks.push({ step: 'message_probe', ...probeResult });
    } catch (err) {
      probeResult = {
        ok: false,
        networkError: true,
        error: err?.name === 'TimeoutError' ? 'Timeout POST (>7s)' : err?.message || 'POST bloqueado'
      };
      checks.push({ step: 'message_probe', ...probeResult });
    }
  }

  const diagnosis = classifyClientProbeOutcome({
    baselineOk,
    healthSamples,
    probeResult,
    instance
  });

  onStep('Enviando laudo para o servidor / suporte...');
  const reportBody = {
    instanceId: instance.id,
    instance_id: instance.id,
    apiKey: instance.api_key,
    api_key: instance.api_key,
    source: 'reconecta_zap_browser_probe',
    diagnosisCode: diagnosis.diagnosisCode,
    diagnosis_code: diagnosis.diagnosisCode,
    clientMessage: `${diagnosis.treatedTitle} — ${diagnosis.supportSummary}`,
    client_message: `${diagnosis.treatedTitle} — ${diagnosis.supportSummary}`,
    metrics: diagnosis.metrics,
    checks
  };

  let reportDelivery = {
    delivered: false,
    via: 'none',
    traceId: null,
    notifiedSupport: false,
    fallbackWhatsappUrl: buildSupportWhatsappUrl(
      `🚨 Diagnóstico API WhatsApp\nInstância: ${instance.display_name || instance.id}\nCódigo: ${diagnosis.diagnosisCode}\nResumo: ${diagnosis.supportSummary}`
    )
  };

  const candidates = [];
  if (healthSamples.some((s) => s.ok) && instance?.api_key) {
    candidates.push({ via: 'node_direct', url: `${cleanEngine}/api/v1/public/client-report` });
  }
  for (const relayUrl of fallbackRelayUrls || []) {
    if (relayUrl && instance?.api_key) {
      candidates.push({ via: 'vercel_relay', url: relayUrl });
    }
  }

  for (const target of candidates) {
    try {
      const res = await fetchImpl(target.url, {
        method: 'POST',
        signal: AbortSignal.timeout(8000),
        headers: {
          'Content-Type': 'application/json',
          apikey: instance.api_key
        },
        body: JSON.stringify(reportBody)
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) {
        reportDelivery = {
          delivered: true,
          via: data.reported_via || target.via,
          traceId: data.trace_id || null,
          notifiedSupport: Boolean(data.notified_support),
          fallbackWhatsappUrl: data.fallback_whatsapp_url || reportDelivery.fallbackWhatsappUrl
        };
        break;
      }
    } catch {
      // Tenta o próximo canal disponível.
    }
  }

  return { diagnosis, reportDelivery, checks };
}

/**
 * Generates a self-contained CLI probe script (PowerShell for Windows ERPs or Node.js) for the client station.
 */
export function buildStationProbeCommand({
  engineBaseUrl,
  fallbackRelayUrl = DEFAULT_VERCEL_RELAY_URL,
  instance = {},
  apiKey = 'SUA_CHAVE_API',
  platform = 'powershell'
} = {}) {
  const cleanEngine = String(engineBaseUrl || '').replace(/\/+$/, '');
  const instId = instance.id || 'ID_DA_INSTANCIA';
  const host = (() => {
    try { return new URL(cleanEngine).hostname; } catch { return cleanEngine; }
  })();

  if (platform === 'node') {
    return `node -e ${JSON.stringify(
      `const e=${JSON.stringify(cleanEngine)},r=${JSON.stringify(fallbackRelayUrl)},id=${JSON.stringify(instId)},k=${JSON.stringify(apiKey)};` +
      `(async()=>{const c=[];let code='EXTERNAL_API_HEALTHY_CHECK_ERP',msg='Servidor saudável na estação.';` +
      `try{const t=Date.now();const h=await fetch(e+'/health',{signal:AbortSignal.timeout(5000)});c.push({health:h.status,ms:Date.now()-t});` +
      `const p=await fetch(e+'/message/probe/'+id,{method:'POST',headers:{'Content-Type':'application/json',apikey:k},body:'{"number":"551141351987","text":"probe"}',signal:AbortSignal.timeout(7000)});` +
      `const j=await p.json().catch(()=>({}));c.push({probe:p.status,socketReady:j.socket_ready});` +
      `if(!p.ok&&j.code==='APIKEY_HEADER_MISSING'){code='PROXY_STRIPPED_APIKEY_HEADER';msg='Proxy removeu header apikey.';}` +
      `else if(j.socket_ready===false){code='INSTANCE_DISCONNECTED';msg='Rede OK, WhatsApp desconectado.';}` +
      `}catch(err){code='NODE_UNREACHABLE_CLIENT_BLOCKED';msg='Falha TCP/DNS/TLS ao conectar na API: '+(err.message||err);}` +
      `const body=JSON.stringify({instanceId:id,apiKey:k,source:'node_station_cli',diagnosisCode:code,clientMessage:msg,checks:c});` +
      `for(const u of [e+'/api/v1/public/client-report',r]){try{const x=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json',apikey:k},body});if(x.ok){const d=await x.json();console.log('\\n=== DIAGNOSTICO API ===\\n',d);return;}}catch{}}` +
      `console.log('\\n=== DIAGNOSTICO LOCAL ===\\n',{code,msg,checks:c});})();`
    )}`;
  }

  return (
    `$ErrorActionPreference='SilentlyContinue';` +
    `$e='${cleanEngine}';$r='${fallbackRelayUrl}';$id='${instId}';$k='${apiKey}';$hHost='${host}';` +
    `$dns=Resolve-DnsName $hHost -ErrorAction SilentlyContinue;` +
    `$tcp=Test-NetConnection $hHost -Port 443 -InformationLevel Quiet;` +
    `$code='EXTERNAL_API_HEALTHY_CHECK_ERP';$msg='Conexão TCP/HTTPS OK desta máquina Windows.';` +
    `try{` +
    `$h=Invoke-RestMethod "$e/health" -TimeoutSec 5;` +
    `$p=Invoke-RestMethod -Method Post -Uri "$e/message/probe/$id" -Headers @{apikey=$k} -ContentType 'application/json' -Body '{"number":"551141351987","text":"probe"}' -TimeoutSec 8;` +
    `if($p.socket_ready -eq $false){$code='INSTANCE_DISCONNECTED';$msg='Rede Windows OK, mas WhatsApp da caixa está desconectado.';}` +
    `}catch{$code='NODE_UNREACHABLE_CLIENT_BLOCKED';$msg="Falha na máquina Windows (DNS=$([bool]$dns), TCP443=$tcp): $($_.Exception.Message)";}` +
    `$payload=(@{instanceId=$id;apiKey=$k;source='powershell_station_probe';diagnosisCode=$code;clientMessage=$msg;metrics=@{dnsOk=[bool]$dns;tcp443=$tcp}}|ConvertTo-Json -Compress);` +
    `$bytes=[System.Text.Encoding]::UTF8.GetBytes($payload);` +
    `try{$res=Invoke-RestMethod -Method Post -Uri "$e/api/v1/public/client-report" -Headers @{apikey=$k} -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 8}` +
    `catch{$res=Invoke-RestMethod -Method Post -Uri $r -Headers @{apikey=$k} -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 10};` +
    `Write-Host "` + '`' + `n=== DIAGNOSTICO API ===` + '`' + `nCodigo: $code` + '`' + `nMensagem: $($res.treated_message)` + '`' + `nAcao: $($res.recommended_action)` + '`' + `nSuporte Notificado WhatsApp: $($res.notified_support)" -ForegroundColor Cyan`
  );
}
