const DEFAULT_PROD_ENGINE_URL = 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';
const DEFAULT_ALPHA_ENGINE_URL = 'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io';
const DEFAULT_SUPABASE_URL = 'https://yzbxsxabzncdzuxvlppt.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl6YnhzeGFiem5jZHp1eHZscHB0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUyMjA3MDMsImV4cCI6MjA5MDc5NjcwM30.NmeEhsEqvg9Wp5fchUd5JyFt3K3e9Y-MHZ69wnNseec';
const SUPPORT_NUMBER = '551141351987';

const ipBuckets = new Map();

function checkIpRateLimit(ip) {
  const now = Date.now();
  const prev = ipBuckets.get(ip) || [];
  const active = prev.filter((ts) => (now - ts) < 60000);
  if (active.length >= 15) return false;
  active.push(now);
  ipBuckets.set(ip, active);
  if (ipBuckets.size > 500) ipBuckets.clear();
  return true;
}

function buildWhatsappFallbackLink(summary = '') {
  const msg = encodeURIComponent(`🚨 Diagnóstico API WhatsApp\n${String(summary).slice(0, 500)}`);
  return `https://wa.me/${SUPPORT_NUMBER}?text=${msg}`;
}

export async function handleClientDiagnosticRequest(
  req,
  res,
  {
    fetchImpl = fetch,
    supabaseUrl = process.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL,
    supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY,
    supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    prodEngineUrl = process.env.VITE_WHATSAPP_ENGINE_URL || DEFAULT_PROD_ENGINE_URL,
    alphaEngineUrl = process.env.ALPHA_API_URL || DEFAULT_ALPHA_ENGINE_URL
  } = {}
) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, apikey, x-api-key, x-client-probe');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });

  const clientIp = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();

  if (!checkIpRateLimit(clientIp)) {
    return res.status(429).json({ ok: false, error: 'Limite de envios por minuto atingido.', code: 'RATE_LIMITED' });
  }

  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
  } catch {
    return res.status(400).json({ ok: false, error: 'JSON inválido na requisição de diagnóstico.', code: 'INVALID_JSON' });
  }

  const instanceId = String(body.instanceId || body.instance_id || body.instance || '').trim();
  const apiKey = String(req.headers?.apikey || req.headers?.['x-api-key'] || body.apiKey || body.api_key || '').trim();
  if (!instanceId || !apiKey || apiKey.length < 6) {
    return res.status(401).json({ ok: false, error: 'Credenciais instance_id e api_key são obrigatórias.', code: 'UNAUTHORIZED_CLIENT_REPORT' });
  }

  const reportPayload = {
    instance_id: instanceId,
    source: body.source || 'vercel_client_relay',
    reported_via: 'vercel_relay',
    diagnosis_code: body.diagnosisCode || body.diagnosis_code || 'NODE_UNREACHABLE_CLIENT_BLOCKED',
    client_message: body.clientMessage || body.client_message || 'A máquina do cliente falhou ao conectar no servidor principal.',
    metrics: body.metrics || {},
    checks: Array.isArray(body.checks) ? body.checks.slice(0, 12) : [],
    extra_detail: body.extraDetail || body.extra_detail || '',
    client_ip: clientIp
  };

  // Encaminha primeiro para Produção e depois para Alpha (ambos salvam em system_logs e notificam Suporte via Ronaldo-Web).
  const engines = [
    { name: 'vercel_relay_prod', url: prodEngineUrl },
    { name: 'vercel_relay_alpha', url: alphaEngineUrl }
  ].filter((e) => e.url);

  for (const engine of engines) {
    try {
      const cleanUrl = String(engine.url).replace(/\/+$/, '');
      const response = await fetchImpl(`${cleanUrl}/api/v1/public/client-report`, {
        method: 'POST',
        signal: AbortSignal.timeout(8000),
        headers: {
          'Content-Type': 'application/json',
          apikey: apiKey,
          'user-agent': String(req.headers?.['user-agent'] || 'ReconectaZap-Vercel-Relay')
        },
        body: JSON.stringify({ ...reportPayload, reported_via: engine.name })
      });

      const data = await response.json().catch(() => ({}));
      if (response.status === 401 || response.status === 404) {
        return res.status(response.status).json({ ok: false, ...data });
      }
      if (response.ok && data?.ok) {
        return res.status(200).json({ ...data, reported_via: engine.name });
      }
    } catch {
      // Tenta próximo nó ou fallback direto no Supabase.
    }
  }

  // Fallback secundário: valida credencial no Supabase e registra o laudo caso ambos os nós Node estejam offline.
  try {
    const authHeaderKey = supabaseServiceKey || supabaseAnonKey;
    const lookupRes = await fetchImpl(
      `${supabaseUrl}/rest/v1/whatsapp_instances?id=eq.${encodeURIComponent(instanceId)}&api_key=eq.${encodeURIComponent(apiKey)}&select=id,tenant_id,display_name`,
      {
        signal: AbortSignal.timeout(6000),
        headers: {
          apikey: authHeaderKey,
          Authorization: `Bearer ${authHeaderKey}`
        }
      }
    );
    const rows = await lookupRes.json().catch(() => []);
    const inst = Array.isArray(rows) ? rows[0] : null;
    if (!inst?.id) {
      return res.status(401).json({ ok: false, error: 'Unauthorized client diagnostic report.', code: 'UNAUTHORIZED_CLIENT_REPORT' });
    }

    const traceId = `VRL-${Date.now().toString(36).toUpperCase()}`;
    await fetchImpl(`${supabaseUrl}/rest/v1/system_logs`, {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        apikey: authHeaderKey,
        Authorization: `Bearer ${authHeaderKey}`,
        Prefer: 'return=minimal'
      },
      body: JSON.stringify([{
        type: 'External API Client Report',
        level: 'warn',
        company_id: inst.tenant_id || null,
        tenant_id: inst.tenant_id || null,
        message: `[API Gateway] [ClientReport] [${reportPayload.diagnosis_code}] Origem: ${reportPayload.source} (vercel_supabase_fallback) | Instância: ${inst.id} ("${inst.display_name}") | IP: ${clientIp} | ${reportPayload.client_message}`,
        payload: {
          instance_id: inst.id,
          instance_name: inst.display_name,
          trace_id: traceId,
          diagnosis_code: reportPayload.diagnosis_code,
          is_client_isolated_issue: true,
          source: reportPayload.source,
          reported_via: 'vercel_supabase_fallback',
          client_ip: clientIp,
          metrics: reportPayload.metrics,
          checks: reportPayload.checks,
          diagnosis_summary: reportPayload.client_message,
          recommended_action: 'Verificar bloqueio de rede/DNS na estação do cliente e acionar o suporte com o laudo.'
        }
      }])
    }).catch(() => {});

    return res.status(200).json({
      ok: true,
      trace_id: traceId,
      instance_id: inst.id,
      display_name: inst.display_name,
      diagnosis_code: reportPayload.diagnosis_code,
      treated_message: reportPayload.client_message,
      recommended_action: 'Seu diagnóstico foi gravado no painel interno. Se persistir, envie o laudo ao suporte no WhatsApp.',
      notified_support: false,
      reported_via: 'vercel_supabase_fallback',
      fallback_whatsapp_url: buildWhatsappFallbackLink(`Instância: ${inst.display_name}\nCódigo: ${reportPayload.diagnosis_code}\nIP: ${clientIp}\nResumo: ${reportPayload.client_message}`)
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: 'Não foi possível encaminhar o diagnóstico ao servidor no momento.',
      fallback_whatsapp_url: buildWhatsappFallbackLink(reportPayload.client_message)
    });
  }
}

export default function handler(req, res) {
  return handleClientDiagnosticRequest(req, res);
}
