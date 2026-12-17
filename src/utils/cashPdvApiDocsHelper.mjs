import { formatCnpjMask, sanitizeCnpjDigits } from './cashPdvApiHelper.mjs';

const DEFAULT_FALLBACK_SERVER_URL = 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';

/**
 * Monta todas as URLs oficiais da API de Conferência Caixa e Expansão ERP
 * (NF-e XML, Catálogo/Matching PDV, Estoque/CMV, Contabilidade/DP & CMO),
 * normalizando barra final e sufixo /api.
 */
export function buildPdvApiEndpoints(baseServerUrl, cnpjDigits = '39768487000192') {
  const cleanHost = String(baseServerUrl || DEFAULT_FALLBACK_SERVER_URL)
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api$/i, '');
  const cleanCnpj = sanitizeCnpjDigits(cnpjDigits) || '39768487000192';
  const baseUrl = `${cleanHost}/api/v1/cash-reconciliation`;

  return {
    baseUrl,
    ingestUrl: `${baseUrl}/ingest`,
    dryRunUrl: `${baseUrl}/ingest?dry_run=true`,
    byCnpjUrl: `${baseUrl}/by-cnpj/${cleanCnpj}`,
    checklistUrl: `${baseUrl}/checklist/${cleanCnpj}`,
    healthUrl: `${baseUrl}/health`,
    nfeIngestUrl: `${baseUrl}/nfe/ingest`,
    nfeDryRunUrl: `${baseUrl}/nfe/ingest?dry_run=true`,
    nfeByCnpjUrl: `${baseUrl}/nfe/${cleanCnpj}`,
    productsUrl: `${baseUrl}/products/${cleanCnpj}`,
    productsSyncUrl: `${baseUrl}/products/sync-from-pdv`,
    productsMappingsUrl: `${baseUrl}/products/mappings`,
    inventoryIngestUrl: `${baseUrl}/inventory/ingest`,
    inventoryByCnpjUrl: `${baseUrl}/inventory/${cleanCnpj}`,
    accountingIngestUrl: `${baseUrl}/accounting/ingest`,
    accountingByCnpjUrl: `${baseUrl}/accounting/${cleanCnpj}`,
    employeesUrl: `${baseUrl}/employees/${cleanCnpj}`,
    cmoUrl: `${baseUrl}/cmo/${cleanCnpj}`
  };
}

/**
 * Gera exemplos prontos para desenvolvedores externos integrarem Fechamento de Caixa PDV,
 * NF-e XML, Catálogo/De-Para, Estoque Semanal/CMV e DP/Folha/CMO.
 */
export function buildPdvApiCodeSnippets({
  baseServerUrl,
  cnpj = '39768487000192',
  apiKey = '',
  storeName = 'Sua Loja'
} = {}) {
  const cleanCnpj = sanitizeCnpjDigits(cnpj) || '39768487000192';
  const safeKey = String(apiKey || '').trim() || '<SUA_API_KEY>';
  const urls = buildPdvApiEndpoints(baseServerUrl, cleanCnpj);

  return {
    curl: {
      label: 'cURL (Terminal)',
      title: 'Fechamento de Caixa (7 arquivos), NF-e XML, Catálogo PDV, CMV e DP/CMO',
      code: `# 0. Validar integração sem gravar caixa real (dry_run=true):
curl -X POST "${urls.dryRunUrl}" \\
  -H "x-api-key: ${safeKey}" \\
  -F "cnpj=${cleanCnpj}" \\
  -F "files=@mov_fechamento_caixa.txt"

# 1. Envio real dos 7 relatórios do PDV (${storeName}) - disponível 24/7:
curl -X POST "${urls.ingestUrl}" \\
  -H "x-api-key: ${safeKey}" \\
  -F "cnpj=${cleanCnpj}" \\
  -F "operator_name=CAIXA_PDV" \\
  -F "files=@vendas_do_dia.xlsx" \\
  -F "files=@produtos_vendidos.xlsx" \\
  -F "files=@quantidade_descontos.xlsx" \\
  -F "files=@produtos_cancelados.xlsx" \\
  -F "files=@planilha_conferencia.xlsx" \\
  -F "files=@mov_fechamento_caixa.txt" \\
  -F "files=@fechamento_cego.txt"

# 2. Confirmar checklist arquivo a arquivo e consultar sessões por CNPJ:
curl -X GET "${urls.checklistUrl}?date=2026-12-09" -H "x-api-key: ${safeKey}"
curl -X GET "${urls.byCnpjUrl}?include_files=true" -H "x-api-key: ${safeKey}"

# 3. Enviar lote de XMLs NF-e (anti-duplicidade estrita por chNFe 44 dígitos):
curl -X POST "${urls.nfeIngestUrl}" \\
  -H "x-api-key: ${safeKey}" \\
  -F "cnpj=${cleanCnpj}" \\
  -F "files=@nfe_ambev.xml" \\
  -F "files=@nfe_aurora.xml"

# 4. Listar NF-es, fila de associação manual, sincronizar catálogo PDV e salvar De-Para:
curl -X GET "${urls.nfeByCnpjUrl}?status=manual_pending" -H "x-api-key: ${safeKey}"
curl -X POST "${urls.productsSyncUrl}" \\
  -H "Content-Type: application/json" -H "x-api-key: ${safeKey}" \\
  -d '{"cnpj":"${cleanCnpj}"}'
curl -X POST "${urls.productsMappingsUrl}" \\
  -H "Content-Type: application/json" -H "x-api-key: ${safeKey}" \\
  -d '{"cnpj":"${cleanCnpj}","nfe_item_id":"<UUID_ITEM>","catalog_product_id":"<UUID_PRODUTO>","conversion_factor":5}'

# 5. Enviar contagem semanal Excel (CMV / Lista de Compras) e documentos DP/Contábeis (PDF/CSV/XLSX):
curl -X POST "${urls.inventoryIngestUrl}" \\
  -H "x-api-key: ${safeKey}" \\
  -F "cnpj=${cleanCnpj}" -F "use_adjusted=true" -F "files=@Lista_CMV.xlsx"
curl -X POST "${urls.accountingIngestUrl}" \\
  -H "x-api-key: ${safeKey}" \\
  -F "cnpj=${cleanCnpj}" -F "competence=2026-12" -F "files=@holerites.pdf" -F "files=@gfd_fgts.pdf"

# 6. Consultar Estoque/CMV, Colaboradores e Painel CMO & Prime Cost:
curl -X GET "${urls.inventoryByCnpjUrl}" -H "x-api-key: ${safeKey}"
curl -X GET "${urls.employeesUrl}?include_movements=true" -H "x-api-key: ${safeKey}"
curl -X GET "${urls.cmoUrl}?competence=2026-12&target_cmo_percent=28" -H "x-api-key: ${safeKey}"`
    },
    csharp: {
      label: 'C# (.NET)',
      title: 'HttpClient multipart/form-data e JSON para PDV Windows / ERP .NET',
      code: `using System.Net.Http;
using System.Text;
using System.Text.Json;

var apiKey = "${safeKey}";
var cnpj = "${cleanCnpj}";
using var client = new HttpClient();
client.DefaultRequestHeaders.Add("x-api-key", apiKey);

// 1. Fechamento de Caixa (7 relatórios PDV)
using var cashForm = new MultipartFormDataContent();
cashForm.Add(new StringContent(cnpj), "cnpj");
cashForm.Add(new StringContent("Diário"), "shift_label");

string[] arquivosPdv = {
    @"C:\\PDV\\Export\\PlanilhaRecebimento.xlsx",
    @"C:\\PDV\\Export\\ItensVendidos.xlsx",
    @"C:\\PDV\\Export\\Descontos.xlsx",
    @"C:\\PDV\\Export\\Cancelamentos.xlsx",
    @"C:\\PDV\\Export\\RelConferencia.xlsx",
    @"C:\\PDV\\Export\\MovimentoCaixa.txt",
    @"C:\\PDV\\Export\\FechamentoResumo.txt"
};
foreach (var path in arquivosPdv) {
    if (!File.Exists(path)) continue;
    cashForm.Add(new ByteArrayContent(await File.ReadAllBytesAsync(path)), "files", Path.GetFileName(path));
}
var cashResp = await client.PostAsync("${urls.ingestUrl}", cashForm);
Console.WriteLine($"Caixa HTTP {(int)cashResp.StatusCode}: {await cashResp.Content.ReadAsStringAsync()}");

// 2. Envio de NF-e XML (com proteção anti-duplicidade chNFe)
using var nfeForm = new MultipartFormDataContent();
nfeForm.Add(new StringContent(cnpj), "cnpj");
foreach (var xmlPath in Directory.GetFiles(@"C:\\PDV\\NFe\\", "*.xml")) {
    nfeForm.Add(new ByteArrayContent(await File.ReadAllBytesAsync(xmlPath)), "files", Path.GetFileName(xmlPath));
}
var nfeResp = await client.PostAsync("${urls.nfeIngestUrl}", nfeForm);
Console.WriteLine($"NF-e HTTP {(int)nfeResp.StatusCode}: {await nfeResp.Content.ReadAsStringAsync()}");

// 3. Sincronizar Catálogo PDV, enviar Estoque CMV (.xlsx), DP (.pdf) e consultar CMO
var syncBody = new StringContent(JsonSerializer.Serialize(new { cnpj }), Encoding.UTF8, "application/json");
await client.PostAsync("${urls.productsSyncUrl}", syncBody);

using var invForm = new MultipartFormDataContent();
invForm.Add(new StringContent(cnpj), "cnpj");
if (File.Exists(@"C:\\ERP\\Lista_CMV.xlsx")) {
    invForm.Add(new ByteArrayContent(await File.ReadAllBytesAsync(@"C:\\ERP\\Lista_CMV.xlsx")), "files", "Lista_CMV.xlsx");
    await client.PostAsync("${urls.inventoryIngestUrl}", invForm);
}

using var accForm = new MultipartFormDataContent();
accForm.Add(new StringContent(cnpj), "cnpj");
if (File.Exists(@"C:\\ERP\\Holerites.pdf")) {
    accForm.Add(new ByteArrayContent(await File.ReadAllBytesAsync(@"C:\\ERP\\Holerites.pdf")), "files", "Holerites.pdf");
    await client.PostAsync("${urls.accountingIngestUrl}", accForm);
}

var cmoJson = await client.GetStringAsync("${urls.cmoUrl}?competence=2026-12&target_cmo_percent=28");
Console.WriteLine($"CMO & Prime Cost: {cmoJson}");`
    },
    node: {
      label: 'Node.js (fetch)',
      title: 'Integração completa PDV + NF-e + Catálogo + Estoque/CMV + DP/CMO via fetch',
      code: `import fs from 'node:fs';
import path from 'node:path';

const API_KEY = '${safeKey}';
const CNPJ = '${cleanCnpj}';
const headersJson = { 'Content-Type': 'application/json', 'x-api-key': API_KEY };

const toFilesPayload = (paths) =>
  paths.map((filePath) => ({
    fileName: path.basename(filePath),
    contentBase64: fs.readFileSync(filePath).toString('base64')
  }));

// 1. Fechamento de Caixa PDV
const cashRes = await fetch('${urls.ingestUrl}', {
  method: 'POST',
  headers: headersJson,
  body: JSON.stringify({
    cnpj: CNPJ,
    files: toFilesPayload([
      'C:/pdv/PlanilhaRecebimento.xlsx',
      'C:/pdv/ItensVendidos.xlsx',
      'C:/pdv/MovimentoCaixa.txt'
    ])
  })
});
console.log('Caixa:', await cashRes.json());

// 2. NF-e XML (anti-duplicidade chNFe) + Sync Catálogo PDV + Regra De-Para
const nfeRes = await fetch('${urls.nfeIngestUrl}', {
  method: 'POST',
  headers: headersJson,
  body: JSON.stringify({
    cnpj: CNPJ,
    files: [{ fileName: 'nfe_fornecedor.xml', contentText: fs.readFileSync('C:/pdv/nfe.xml', 'utf8') }]
  })
});
console.log('NF-e:', await nfeRes.json());

await fetch('${urls.productsSyncUrl}', {
  method: 'POST',
  headers: headersJson,
  body: JSON.stringify({ cnpj: CNPJ })
});

// 3. Estoque Semanal Excel (CMV) + Contabilidade/DP (PDF) + Consulta CMO
await fetch('${urls.inventoryIngestUrl}', {
  method: 'POST',
  headers: headersJson,
  body: JSON.stringify({ cnpj: CNPJ, use_adjusted: true, files: toFilesPayload(['C:/erp/Lista_CMV.xlsx']) })
});
await fetch('${urls.accountingIngestUrl}', {
  method: 'POST',
  headers: headersJson,
  body: JSON.stringify({ cnpj: CNPJ, competence: '2026-12', files: toFilesPayload(['C:/erp/holerites.pdf']) })
});

const cmoRes = await fetch('${urls.cmoUrl}?competence=2026-12&target_cmo_percent=28', {
  headers: { 'x-api-key': API_KEY }
});
console.log('CMO & Prime Cost:', await cmoRes.json());`
    },
    python: {
      label: 'Python (requests)',
      title: 'Envio multipart dos módulos Caixa, NF-e XML, Estoque/CMV e DP/CMO',
      code: `import os
import requests

API_KEY = "${safeKey}"
CNPJ = "${cleanCnpj}"
HEADERS = {"x-api-key": API_KEY}

def post_files(url, paths, extra_data=None):
    data = {"cnpj": CNPJ, **(extra_data or {})}
    files = [("files", (os.path.basename(p), open(p, "rb"))) for p in paths if os.path.exists(p)]
    try:
        return requests.post(url, headers=HEADERS, data=data, files=files, timeout=60).json()
    finally:
        for _, (_, f) in files:
            f.close()

# 1. Fechamento de Caixa PDV
print("Caixa:", post_files("${urls.ingestUrl}", [
    "PlanilhaRecebimento.xlsx", "ItensVendidos.xlsx", "Descontos.xlsx",
    "Cancelamentos.xlsx", "RelConferencia.xlsx", "MovimentoCaixa.txt", "FechamentoResumo.txt"
], {"operator_name": "CAIXA_PDV"}))

# 2. NF-e XML + Sincronização de Catálogo PDV + Mapeamento Manual
print("NF-e:", post_files("${urls.nfeIngestUrl}", ["nfe_ambev.xml", "nfe_aurora.xml"]))
print("Sync PDV:", requests.post("${urls.productsSyncUrl}", headers=HEADERS, json={"cnpj": CNPJ}, timeout=30).json())
print("Produtos:", requests.get("${urls.productsUrl}", headers=HEADERS, timeout=30).json())

# 3. Estoque Semanal Excel (CMV) + DP/Contabilidade (PDF/CSV) + Consulta CMO
print("CMV:", post_files("${urls.inventoryIngestUrl}", ["Lista_CMV.xlsx"], {"use_adjusted": "true"}))
print("DP:", post_files("${urls.accountingIngestUrl}", ["gfd_fgts.pdf", "holerites.pdf"], {"competence": "2026-12"}))
print("CMO:", requests.get("${urls.cmoUrl}", headers=HEADERS, params={"competence": "2026-12", "target_cmo_percent": 28}, timeout=30).json())`
    },
    php: {
      label: 'PHP / Delphi (JSON)',
      title: 'Integração completa via JSON Base64 (PHP, Delphi Indy/RestClient)',
      code: `<?php
function callErpApi(string $url, string $apiKey, string $method = "POST", ?array $payload = null): array {
  $ch = curl_init($url);
  $headers = ["x-api-key: " . $apiKey];
  $opts = [CURLOPT_RETURNTRANSFER => true, CURLOPT_CUSTOMREQUEST => $method];
  if ($payload !== null) {
    $headers[] = "Content-Type: application/json";
    $opts[CURLOPT_POSTFIELDS] = json_encode($payload);
  }
  $opts[CURLOPT_HTTPHEADER] = $headers;
  curl_setopt_array($ch, $opts);
  $raw = curl_exec($ch);
  return json_decode($raw ?: "{}", true) ?: [];
}

$apiKey = "${safeKey}";
$cnpj = "${cleanCnpj}";
$encodeFiles = fn(array $paths) => array_map(fn($p) => [
  "fileName" => basename($p),
  "contentBase64" => base64_encode(file_get_contents($p)),
], $paths);

// 1. Fechamento de Caixa PDV
$caixa = callErpApi("${urls.ingestUrl}", $apiKey, "POST", [
  "cnpj" => $cnpj, "operator_name" => "PDV_AUTO",
  "files" => $encodeFiles(glob("/pdv/export/*.{xlsx,xls,txt,csv}", GLOB_BRACE) ?: [])
]);

// 2. NF-e XML (anti-duplicidade chNFe) + Sync Catálogo PDV + CMV + DP/CMO
$nfe = callErpApi("${urls.nfeIngestUrl}", $apiKey, "POST", [
  "cnpj" => $cnpj, "files" => $encodeFiles(glob("/pdv/nfe/*.xml") ?: [])
]);
$sync = callErpApi("${urls.productsSyncUrl}", $apiKey, "POST", ["cnpj" => $cnpj]);
$cmv = callErpApi("${urls.inventoryIngestUrl}", $apiKey, "POST", [
  "cnpj" => $cnpj, "files" => $encodeFiles(["/erp/Lista_CMV.xlsx"])
]);
$dp = callErpApi("${urls.accountingIngestUrl}", $apiKey, "POST", [
  "cnpj" => $cnpj, "competence" => "2026-12", "files" => $encodeFiles(["/erp/holerites.pdf"])
]);
$cmo = callErpApi("${urls.cmoUrl}?competence=2026-12&target_cmo_percent=28", $apiKey, "GET");
print_r(compact("caixa", "nfe", "sync", "cmv", "dp", "cmo"));`
    }
  };
}

/**
 * Gera documento Markdown completo cobrindo Fechamento de Caixa + Expansão ERP
 * (NF-e XML, Catálogo/Regras PDV, Estoque/CMV e Contabilidade/DP/CMO).
 */
export function buildPdvApiDeveloperMarkdownGuide({
  baseServerUrl,
  cnpj = '39768487000192',
  storeName = 'Empresa ChatBoot',
  apiKey = ''
} = {}) {
  const cleanCnpj = sanitizeCnpjDigits(cnpj) || '39768487000192';
  const maskedCnpj = formatCnpjMask(cleanCnpj);
  const safeKey = String(apiKey || '').trim() || '<SUA_API_KEY>';
  const urls = buildPdvApiEndpoints(baseServerUrl, cleanCnpj);
  const snippets = buildPdvApiCodeSnippets({ baseServerUrl, cnpj: cleanCnpj, apiKey: safeKey, storeName });

  return `# Manual de Integração API PDV & Expansão ERP — Conferência Caixa (${storeName})

Este guia orienta o time de desenvolvimento do sistema PDV / ERP externo sobre como integrar automaticamente o **Fechamento de Caixa (7 relatórios 24/7)**, **Compras NF-e XML**, **Catálogo Unificado de Produtos & De-Para**, **Estoque Semanal & CMV** e **Folha/DP, Colaboradores & CMO / Prime Cost** usando o **CNPJ da loja** como referência principal.

---

## 1. Credenciais e Endpoints Oficiais

- **Empresa / Loja:** ${storeName}
- **CNPJ de Referência:** \`${cleanCnpj}\` (${maskedCnpj})
- **Autenticação:** Header \`x-api-key: ${safeKey}\` *(ou \`Authorization: Bearer ${safeKey}\` para sistemas externos; sessões web autenticadas também usam JWT + \`x-tenant-id\`)*

### 1.1 Fechamento de Caixa (PDV 24/7)
- **Teste Seguro sem Gravar (POST Dry-Run):** \`${urls.dryRunUrl}\`
- **Enviar 7 Relatórios (POST Real):** \`${urls.ingestUrl}\`
- **Confirmar Arquivo a Arquivo / Checklist do Dia (GET):** \`${urls.checklistUrl}\`
- **Consultar Sessões e Snapshots por CNPJ (GET):** \`${urls.byCnpjUrl}\`
- **Status da API 24/7 (GET):** \`${urls.healthUrl}\`

### 1.2 Compras NF-e (XML)
- **Enviar XMLs NF-e (POST Multipart ou JSON, aceita \`?dry_run=true\`):** \`${urls.nfeIngestUrl}\`
- **Listar NF-es & Fila Manual (\`?status=manual_pending|all\`) (GET):** \`${urls.nfeByCnpjUrl}\`

### 1.3 Catálogo PDV & Regras de Conversão Fornecedor
- **Listar ou Criar/Atualizar Produto (GET / POST):** \`${urls.productsUrl}\`
- **Sincronizar Produtos Vendidos dos Caixas PDV (POST):** \`${urls.productsSyncUrl}\`
- **Vincular Item NF-e & Salvar Regra Permanente de Conversão (POST):** \`${urls.productsMappingsUrl}\`

### 1.4 Estoque Semanal, Lista de Compras & CMV
- **Enviar Planilhas Semanais Excel (\`.xlsx\`) (POST):** \`${urls.inventoryIngestUrl}\`
- **Consultar Snapshots, CMV e Outliers Detectados (GET):** \`${urls.inventoryByCnpjUrl}\`

### 1.5 Contabilidade, Folha/DP, Colaboradores & CMO / Prime Cost
- **Enviar Guias GFD FGTS, DARF INSS/IRRF, Holerites, Ponto & Vales (POST):** \`${urls.accountingIngestUrl}\`
- **Listar Documentos Contábeis Processados (GET):** \`${urls.accountingByCnpjUrl}\`
- **Listar Dossiê de Colaboradores & Atualizar Cadastro (GET / PATCH \`/:employeeId\`):** \`${urls.employeesUrl}\`
- **Painel CMO % vs Receita & Prime Cost (CMV + CMO) (GET):** \`${urls.cmoUrl}\`

---

## 2. Regras do Fechamento de Caixa (\`POST /ingest\`)

1. **Detecção 100% Automática pelo Conteúdo (Qualquer Nome de Arquivo Funciona):** você **não precisa** renomear arquivos ou enviar campo fixo por tipo. Envie todos no mesmo campo \`files\` (em \`multipart/form-data\`) ou array \`files[]\` (em \`application/json\`) — o motor identifica cada um pelo conteúdo interno (ex.: \`vendas_do_dia.xlsx\`, \`produtos_vendidos.xlsx\`, \`quantidade_descontos.xlsx\`, \`produtos_cancelados.xlsx\`, \`planilha_conferencia.xlsx\`, \`mov_fechamento_caixa.txt\`, \`fechamento_cego_*.txt\`):
   - \`pdv_vendas\` — Vendas / Pagamentos do Dia (\`.xlsx\`, \`.xls\`)
   - \`pdv_itens_vendidos\` — Produtos / Itens Vendidos Detalhados
   - \`pdv_descontos\` — Descontos & Motivos Detalhados
   - \`pdv_cancelamentos\` — Cancelamentos Detalhados
   - \`rel_conferencia\` — Planilha / RelConferencia (Espelho / Devedores)
   - \`fechamento_txt\` — Fita de Movimento de Caixa (\`.txt\`)
   - \`fechamento_resumo_txt\` — Fita Fechamento Cego / Controle (\`.txt\`)
   - *(Opcional: também aceita \`.ofx\`, Rede e C6 Pay se desejar enviar no mesmo pacote.)*
2. **Disponibilidade 24/7 & Virada de Madrugada:** você pode enviar a qualquer dia e horário. O motor identifica a data real dentro dos arquivos (ou usa \`reference_date\`, aceitando \`YYYY-MM-DD\` e \`DD/MM/YYYY\`).
3. **Modelo Híbrido (Lote Único, Parcial ou Disparos Paralelos):** envie os **7 arquivos juntos** ou em requisições separadas; entregas na mesma data mesclam no rascunho aberto sem apagar OFX/maquininhas.
4. **Modo Teste Seguro (\`dry_run=true\`):** envie \`POST ${urls.dryRunUrl}\` (ou \`"dry_run": true\` no JSON). Ele executa validação real de chave, CNPJ e parser e retorna \`200 OK\` **sem gravar** nada no banco.
5. **Proteção Contábil:** datas já fechadas nunca são alteradas — cria um novo rascunho em paralelo (\`action: "created_new_draft_alongside_closed"\`).
6. **Planilhas Protegidas:** o servidor testa automaticamente os 6 primeiros dígitos do CNPJ e senhas salvas na loja, ou aceita \`file_passwords\`.

### Como Confirmar o Recebimento
\`\`\`
GET ${urls.checklistUrl}?date=2026-12-09
Header: x-api-key: ${safeKey}
\`\`\`
O retorno inclui \`found\`, \`completed_count\`, \`expected_count\`, \`received_pdv_types\`, \`missing_reports\`, \`batch_id\`, \`last_ingested_at\` e **\`received_files[]\`**.

---

## 3. Módulo Compras NF-e XML (\`POST /nfe/ingest\` & \`GET /nfe/:cnpj\`)

- **Anti-duplicidade Estrita (\`chNFe\`):** cada XML é identificado pela chave de acesso \`chNFe\` / \`access_key\` de **44 dígitos** (e fallback composto \`supplier_cnpj + serie + nfe_number\`). Reenvios da mesma nota retornam \`HTTP 200\` com \`duplicates_skipped\` **sem duplicar compras nem movimentações de estoque** (\`cash_inventory_movements\`).
- **Impostos, Bonificações & Duplicatas:** extrai automaticamente IPI, ICMS-ST, FCP-ST, Frete, Desconto, itens de bonificação (**CFOP 5910**) e parcelas/duplicatas (\`installments\`).
- **Auto-Matching + Fila Manual:** itens já mapeados para o catálogo ou com regra salva do fornecedor entram no estoque automaticamente; itens novos ou ambíguos (ex.: embalagem \`1 CX = 5 KG\`) vão para \`manual_pending\` com sugestões ranqueadas.

---

## 4. Módulo Catálogo PDV & Regras (\`/products/*\`)

- **\`POST ${urls.productsSyncUrl}\`:** varre \`cash_reconciliation_sessions\` do CNPJ (\`{ "cnpj": "${cleanCnpj}" }\`) e cria/atualiza o cadastro unificado em \`cash_products_catalog\`.
- **\`GET / POST ${urls.productsUrl}\`:** lista ou cria/atualiza produtos (\`PRODUTO\` vs \`M. PRIMA\`), suportando unidades inteiras (\`UN\`, \`CX\`, \`DZ\`, \`PCT\`, \`LAT\`, \`GAR\`, \`FD\`) e fracionadas (\`KG\`, \`GR\`, \`LT\`, \`ML\`), estoque mínimo/máximo e custo.
- **\`POST ${urls.productsMappingsUrl}\`:** associa um item pendente da NF-e a um produto existente (ou cria um novo via \`create_product\`), define \`conversion_factor\` (\`uCom -> baseUnit\`), grava regra permanente por \`(supplier_cnpj, supplier_item_code)\` e resolve retroativamente outros itens pendentes do mesmo fornecedor:
\`\`\`json
{
  "cnpj": "${cleanCnpj}",
  "nfe_item_id": "uuid-do-item-pendente",
  "catalog_product_id": "uuid-do-produto-catalogo",
  "conversion_factor": 5
}
\`\`\`

---

## 5. Módulo Estoque Semanal & CMV (\`/inventory/ingest\` & \`/inventory/:cnpj\`)

- Recebe planilhas semanais \`.xlsx\` de **Contagem de Estoque / CMV** e **Lista de Compras**.
- Deduplica arquivos por \`file_hash\`, atualiza fornecedor padrão / estoque mínimo e máximo no catálogo, calcula **CMV Bruto vs CMV Ajustado** e **CMV %** contra o faturamento, e isola automaticamente **Anomalias / Outliers** (ex.: preço unitário distorcido).

---

## 6. Módulo DP, Contabilidade, Colaboradores & CMO (\`/accounting/*\`, \`/employees/*\`, \`/cmo/:cnpj\`)

- **\`POST ${urls.accountingIngestUrl}\`:** processa múltiplos arquivos PDF/CSV/XLSX (Guias **GFD FGTS**, **DARF INSS 1082 / IRRF 0561**, **Holerites mensais / Adiantamento / 13º**, ponto, férias e vales), com deduplicação por \`content_hash\` e limpeza automática de textos OCR espaçados e vias duplicadas na página.
- **Correlação Automática com o PDV:** cruza \`VALE FUNC.\` e garçons extraídos dos relatórios do PDV diretamente para o dossiê do colaborador.
- **\`GET ${urls.employeesUrl}\` & \`PATCH ${urls.employeesUrl}/:employeeId\`:** consulta dossiê completo (vencimentos, descontos, horas extras, faltas, férias, vales) e atualiza \`employee_code\`, \`cbo\`, \`role_title\`, \`department\`, \`base_salary_cents\`, \`pdv_aliases\` e \`status\`.
- **\`GET ${urls.cmoUrl}?competence=YYYY-MM&target_cmo_percent=28\`:** consolida salários, FGTS GFD, DARF INSS/IRRF, vales, horas extras e 13º contra a receita real do período, calculando **CMO %**, **CMV %** e **Prime Cost (CMV + CMO)**.

---

## 7. Formatos Aceitos nos POSTs de Ingestão (\`/ingest\`, \`/nfe/ingest\`, \`/inventory/ingest\`, \`/accounting/ingest\`)

### Opção A — \`multipart/form-data\` (Binários diretos)
- \`cnpj\`: obrigatório (\`"${cleanCnpj}"\`)
- \`files\`: de 1 a 15 arquivos (limite 30 MB por arquivo)
- Opcionais de Caixa: \`reference_date\` (\`"YYYY-MM-DD"\` ou \`"DD/MM/YYYY"\`), \`shift_label\`, \`operator_name\`, \`cash_drawer_counted\`, \`notes\`, \`dry_run\` (\`"true"\`)

### Opção B — \`application/json\` (\`contentBase64\` ou \`contentText\`)
\`\`\`json
{
  "cnpj": "${cleanCnpj}",
  "reference_date": "2026-12-08",
  "shift_label": "Diário",
  "operator_name": "CAIXA_01",
  "cash_drawer_counted": 645.75,
  "dry_run": false,
  "files": [
    { "fileName": "vendas_do_dia.xlsx", "contentBase64": "UEsDBBQABgAI..." },
    { "fileName": "mov_fechamento_caixa.txt", "contentText": "MOVIMENTO FECHADO: ..." }
  ]
}
\`\`\`

---

## 8. Exemplos Práticos (cURL & Node.js)

\`\`\`bash
${snippets.curl.code}
\`\`\`

\`\`\`javascript
${snippets.node.code}
\`\`\`

---

## 9. Exemplo de Resposta JSON (\`201 Created\` / \`200 OK\`)

\`\`\`json
{
  "ok": true,
  "action": "created",
  "cnpj": "${cleanCnpj}",
  "tenant_id": "uuid-da-empresa",
  "tenant_name": "${storeName}",
  "session_id": "uuid-do-caixa-criado",
  "batch_id": "pdv_1796784600_a1b2",
  "reference_date": "2026-12-08",
  "shift_label": "Diário",
  "status": "draft",
  "health_score": 45,
  "checklist": {
    "score": 70,
    "completedCount": 7,
    "expectedCount": 10,
    "missingReports": ["OFX C6 Bank", "Rede", "C6 Pay"]
  },
  "files": [
    {
      "fileName": "vendas_do_dia.xlsx",
      "fileType": "pdv_vendas",
      "status": "ok",
      "rowCount": 89,
      "periodStart": "2026-12-08",
      "periodEnd": "2026-12-08"
    }
  ]
}
\`\`\`

---

## 10. Códigos de Retorno HTTP

| HTTP | Significado | Ação Recomendada no PDV / ERP |
| :--- | :--- | :--- |
| **200** | Rascunho atualizado, duplicata NF-e/arquivo ignorada com segurança, ou \`dry_run\` validado | Logar \`duplicates_skipped\` / checklist e seguir sem retry |
| **201** | Novo rascunho de caixa, NF-e, snapshot ou documento criado | Logar IDs criados e exibir OK |
| **400** | CNPJ/data/payload inválido ou nenhum arquivo anexado | Corrigir payload (\`INVALID_CNPJ\` / \`INVALID_REFERENCE_DATE\` / \`NO_FILES_PROVIDED\`) |
| **401** | Header \`x-api-key\` ou JWT ausente/inválido | Conferir \`x-api-key\` configurada na tela do ChatBoot |
| **403** | API desativada na loja ou chave/JWT pertence a outro CNPJ | Ativar chave na empresa dona do CNPJ \`${cleanCnpj}\` |
| **404** | Nenhuma empresa cadastrada com o CNPJ informado | Cadastrar CNPJ nas configurações ou no modal API PDV |
| **422** | Nenhum dos arquivos pôde ser lido (corrompidos ou com senha pendente) | Ler campo \`files[].errorMessage\` ou informar \`file_passwords\` |
`;
}

/**
 * Gera Collection Postman v2.1 organizada em 5 pastas cobrindo Caixa PDV,
 * Compras NF-e XML, Catálogo/De-Para, Estoque/CMV e DP/Colaboradores/CMO.
 */
export function buildPostmanCollectionJson({
  baseServerUrl,
  cnpj = '39768487000192',
  apiKey = '',
  storeName = 'Empresa ChatBoot'
} = {}) {
  const cleanCnpj = sanitizeCnpjDigits(cnpj) || '39768487000192';
  const safeKey = String(apiKey || '').trim() || '<SUA_API_KEY>';
  const urls = buildPdvApiEndpoints(baseServerUrl, cleanCnpj);

  const authHeaders = [{ key: 'x-api-key', value: '{{api_key}}', type: 'text' }];
  const jsonHeaders = [
    ...authHeaders,
    { key: 'Content-Type', value: 'application/json', type: 'text' }
  ];

  const collection = {
    info: {
      name: `ChatBoot API PDV & ERP — ${storeName} (${formatCnpjMask(cleanCnpj)})`,
      description:
        'Collection oficial para Fechamento de Caixa PDV (24/7), Compras NF-e XML (anti-duplicidade chNFe), Catálogo & De-Para Fornecedor, Estoque Semanal/CMV e DP/Folha/CMO.',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
    },
    variable: [
      { key: 'base_url', value: urls.baseUrl },
      { key: 'cnpj', value: cleanCnpj },
      { key: 'api_key', value: safeKey }
    ],
    item: [
      {
        name: '1. Fechamento de Caixa PDV (24/7)',
        item: [
          {
            name: '1.1 Health Check API (24/7)',
            request: {
              method: 'GET',
              header: [],
              url: { raw: '{{base_url}}/health', host: ['{{base_url}}'], path: ['health'] }
            }
          },
          {
            name: '1.2 Teste Seguro Dry-Run (Valida Chave + Parser SEM Gravar)',
            request: {
              method: 'POST',
              header: jsonHeaders,
              body: {
                mode: 'raw',
                raw: JSON.stringify(
                  {
                    cnpj: cleanCnpj,
                    dry_run: true,
                    operator_name: 'TESTE_DEV',
                    files: [
                      {
                        fileName: 'mov_fechamento_caixa.txt',
                        contentText:
                          'MOVIMENTO FECHADO:\nINICIO.: 09/12/2026 08:00:00\nFIM ...: 09/12/2026 23:00:00\nOPERADOR: TESTE\nVENDAS NO GERAL.......: 100,00\nSAIDAS NO TOTAL\nSANGRIA CX. RET 50,00\nSALDO DINHEIRO... R$ 50,00'
                      }
                    ]
                  },
                  null,
                  2
                )
              },
              url: {
                raw: '{{base_url}}/ingest?dry_run=true',
                host: ['{{base_url}}'],
                path: ['ingest'],
                query: [{ key: 'dry_run', value: 'true' }]
              }
            }
          },
          {
            name: '1.3 Enviar 7 Relatórios PDV (POST Real Multipart)',
            request: {
              method: 'POST',
              header: authHeaders,
              body: {
                mode: 'formdata',
                formdata: [
                  { key: 'cnpj', value: '{{cnpj}}', type: 'text' },
                  { key: 'operator_name', value: 'CAIXA_PDV', type: 'text' },
                  { key: 'shift_label', value: 'Diário', type: 'text' },
                  { key: 'files', type: 'file', src: [], description: 'Anexe os 7 arquivos do PDV (.xlsx / .txt)' }
                ]
              },
              url: { raw: '{{base_url}}/ingest', host: ['{{base_url}}'], path: ['ingest'] }
            }
          },
          {
            name: '1.4 Confirmar Checklist & Arquivos Recebidos (GET)',
            request: {
              method: 'GET',
              header: authHeaders,
              url: {
                raw: '{{base_url}}/checklist/{{cnpj}}',
                host: ['{{base_url}}'],
                path: ['checklist', '{{cnpj}}']
              }
            }
          },
          {
            name: '1.5 Consultar Sessões & Snapshots por CNPJ (GET)',
            request: {
              method: 'GET',
              header: authHeaders,
              url: {
                raw: '{{base_url}}/by-cnpj/{{cnpj}}?include_files=true',
                host: ['{{base_url}}'],
                path: ['by-cnpj', '{{cnpj}}'],
                query: [{ key: 'include_files', value: 'true' }]
              }
            }
          }
        ]
      },
      {
        name: '2. Compras NF-e (XML & Anti-Duplicidade chNFe)',
        item: [
          {
            name: '2.1 Enviar XMLs NF-e (Multipart)',
            request: {
              method: 'POST',
              header: authHeaders,
              body: {
                mode: 'formdata',
                formdata: [
                  { key: 'cnpj', value: '{{cnpj}}', type: 'text' },
                  { key: 'files', type: 'file', src: [], description: 'Anexe 1 ou mais arquivos .xml de NF-e' }
                ]
              },
              url: { raw: '{{base_url}}/nfe/ingest', host: ['{{base_url}}'], path: ['nfe', 'ingest'] }
            }
          },
          {
            name: '2.2 Listar NF-es & Fila Manual Pendente (GET)',
            request: {
              method: 'GET',
              header: authHeaders,
              url: {
                raw: '{{base_url}}/nfe/{{cnpj}}?status=all&include_items=true',
                host: ['{{base_url}}'],
                path: ['nfe', '{{cnpj}}'],
                query: [
                  { key: 'status', value: 'all' },
                  { key: 'include_items', value: 'true' }
                ]
              }
            }
          }
        ]
      },
      {
        name: '3. Catálogo PDV & Regras De-Para Fornecedor',
        item: [
          {
            name: '3.1 Sincronizar Produtos Vendidos do PDV (POST)',
            request: {
              method: 'POST',
              header: jsonHeaders,
              body: {
                mode: 'raw',
                raw: JSON.stringify({ cnpj: cleanCnpj }, null, 2)
              },
              url: {
                raw: '{{base_url}}/products/sync-from-pdv',
                host: ['{{base_url}}'],
                path: ['products', 'sync-from-pdv']
              }
            }
          },
          {
            name: '3.2 Listar Catálogo de Produtos & Regras (GET)',
            request: {
              method: 'GET',
              header: authHeaders,
              url: {
                raw: '{{base_url}}/products/{{cnpj}}?include_mappings=true',
                host: ['{{base_url}}'],
                path: ['products', '{{cnpj}}'],
                query: [{ key: 'include_mappings', value: 'true' }]
              }
            }
          },
          {
            name: '3.3 Criar ou Atualizar Produto no Catálogo (POST)',
            request: {
              method: 'POST',
              header: jsonHeaders,
              body: {
                mode: 'raw',
                raw: JSON.stringify(
                  {
                    name: 'BACON FATIADO',
                    item_type: 'M. PRIMA',
                    category: 'CARNES & FRIOS',
                    base_unit: 'KG',
                    allow_fractional: true,
                    min_stock_qty: 10,
                    max_stock_qty: 40,
                    last_cost_cents: 3290
                  },
                  null,
                  2
                )
              },
              url: {
                raw: '{{base_url}}/products/{{cnpj}}',
                host: ['{{base_url}}'],
                path: ['products', '{{cnpj}}']
              }
            }
          },
          {
            name: '3.4 Vincular Item NF-e & Salvar Regra Fornecedor (POST)',
            request: {
              method: 'POST',
              header: jsonHeaders,
              body: {
                mode: 'raw',
                raw: JSON.stringify(
                  {
                    cnpj: cleanCnpj,
                    nfe_item_id: '<UUID_ITEM_NFE>',
                    catalog_product_id: '<UUID_PRODUTO_CATALOGO>',
                    conversion_factor: 5
                  },
                  null,
                  2
                )
              },
              url: {
                raw: '{{base_url}}/products/mappings',
                host: ['{{base_url}}'],
                path: ['products', 'mappings']
              }
            }
          }
        ]
      },
      {
        name: '4. Estoque Semanal Excel & CMV',
        item: [
          {
            name: '4.1 Enviar Contagem Semanal / CMV / Compras (.xlsx)',
            request: {
              method: 'POST',
              header: authHeaders,
              body: {
                mode: 'formdata',
                formdata: [
                  { key: 'cnpj', value: '{{cnpj}}', type: 'text' },
                  { key: 'use_adjusted', value: 'true', type: 'text' },
                  { key: 'files', type: 'file', src: [], description: 'Anexe planilhas .xlsx de CMV / Compras' }
                ]
              },
              url: {
                raw: '{{base_url}}/inventory/ingest',
                host: ['{{base_url}}'],
                path: ['inventory', 'ingest']
              }
            }
          },
          {
            name: '4.2 Consultar Snapshots, CMV e Outliers (GET)',
            request: {
              method: 'GET',
              header: authHeaders,
              url: {
                raw: '{{base_url}}/inventory/{{cnpj}}',
                host: ['{{base_url}}'],
                path: ['inventory', '{{cnpj}}']
              }
            }
          }
        ]
      },
      {
        name: '5. Contabilidade, DP, Colaboradores & CMO',
        item: [
          {
            name: '5.1 Enviar PDFs GFD FGTS, DARF INSS/IRRF & Holerites (POST)',
            request: {
              method: 'POST',
              header: authHeaders,
              body: {
                mode: 'formdata',
                formdata: [
                  { key: 'cnpj', value: '{{cnpj}}', type: 'text' },
                  { key: 'competence', value: '2026-12', type: 'text' },
                  { key: 'files', type: 'file', src: [], description: 'PDFs GFD/DARF/Holerites ou CSV/XLSX de ponto/vales' }
                ]
              },
              url: {
                raw: '{{base_url}}/accounting/ingest',
                host: ['{{base_url}}'],
                path: ['accounting', 'ingest']
              }
            }
          },
          {
            name: '5.2 Listar Documentos Contábeis Processados (GET)',
            request: {
              method: 'GET',
              header: authHeaders,
              url: {
                raw: '{{base_url}}/accounting/{{cnpj}}',
                host: ['{{base_url}}'],
                path: ['accounting', '{{cnpj}}']
              }
            }
          },
          {
            name: '5.3 Listar Dossiê Completo de Colaboradores (GET)',
            request: {
              method: 'GET',
              header: authHeaders,
              url: {
                raw: '{{base_url}}/employees/{{cnpj}}?include_movements=true',
                host: ['{{base_url}}'],
                path: ['employees', '{{cnpj}}'],
                query: [{ key: 'include_movements', value: 'true' }]
              }
            }
          },
          {
            name: '5.4 Atualizar Cadastro / Aliases PDV de Colaborador (PATCH)',
            request: {
              method: 'PATCH',
              header: jsonHeaders,
              body: {
                mode: 'raw',
                raw: JSON.stringify(
                  {
                    employee_code: '0012',
                    cbo: '5134-05',
                    role_title: 'Garçom',
                    base_salary_cents: 210000,
                    pdv_aliases: ['VALE FUNC. - ISAAC', 'ISAAC']
                  },
                  null,
                  2
                )
              },
              url: {
                raw: '{{base_url}}/employees/{{cnpj}}/<EMPLOYEE_ID>',
                host: ['{{base_url}}'],
                path: ['employees', '{{cnpj}}', '<EMPLOYEE_ID>']
              }
            }
          },
          {
            name: '5.5 Consultar Painel CMO % & Prime Cost (GET)',
            request: {
              method: 'GET',
              header: authHeaders,
              url: {
                raw: '{{base_url}}/cmo/{{cnpj}}?competence=2026-12&target_cmo_percent=28',
                host: ['{{base_url}}'],
                path: ['cmo', '{{cnpj}}'],
                query: [
                  { key: 'competence', value: '2026-12' },
                  { key: 'target_cmo_percent', value: '28' }
                ]
              }
            }
          }
        ]
      }
    ]
  };

  return JSON.stringify(collection, null, 2);
}
