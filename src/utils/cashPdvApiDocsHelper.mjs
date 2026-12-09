import { formatCnpjMask, sanitizeCnpjDigits } from './cashPdvApiHelper.mjs';

const DEFAULT_FALLBACK_SERVER_URL = 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';

/**
 * Monta todas as URLs oficiais da API de Conferência Caixa normalizando barra final e sufixo /api.
 */
export function buildPdvApiEndpoints(baseServerUrl, cnpjDigits = '39768487000177') {
  const cleanHost = String(baseServerUrl || DEFAULT_FALLBACK_SERVER_URL)
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api$/i, '');
  const cleanCnpj = sanitizeCnpjDigits(cnpjDigits) || '39768487000177';
  const baseUrl = `${cleanHost}/api/v1/cash-reconciliation`;

  return {
    baseUrl,
    ingestUrl: `${baseUrl}/ingest`,
    byCnpjUrl: `${baseUrl}/by-cnpj/${cleanCnpj}`,
    checklistUrl: `${baseUrl}/checklist/${cleanCnpj}`,
    healthUrl: `${baseUrl}/health`
  };
}

/**
 * Gera exemplos prontos para o desenvolvedor do PDV externo enviar os 7 relatórios via Multipart ou JSON Base64.
 */
export function buildPdvApiCodeSnippets({
  baseServerUrl,
  cnpj = '39768487000177',
  apiKey = '',
  storeName = 'Sua Loja'
} = {}) {
  const cleanCnpj = sanitizeCnpjDigits(cnpj) || '39768487000177';
  const safeKey = String(apiKey || '').trim() || '<SUA_API_KEY>';
  const urls = buildPdvApiEndpoints(baseServerUrl, cleanCnpj);

  return {
    curl: {
      label: 'cURL (Terminal)',
      title: 'Envio em lote (7 arquivos) via multipart/form-data',
      code: `# Envio direto dos 7 relatórios do PDV (${storeName})
curl -X POST "${urls.ingestUrl}" \\
  -H "x-api-key: ${safeKey}" \\
  -F "cnpj=${cleanCnpj}" \\
  -F "operator_name=CAIXA_PDV" \\
  -F "files=@PlanilhaRecebimento.xlsx" \\
  -F "files=@ItensVendidos.xlsx" \\
  -F "files=@Descontos.xlsx" \\
  -F "files=@Cancelamentos.xlsx" \\
  -F "files=@RelConferencia.xlsx" \\
  -F "files=@MovimentoCaixa.txt" \\
  -F "files=@FechamentoResumo.txt"

# Consultar sessões e arquivos já recebidos pelo CNPJ:
curl -X GET "${urls.byCnpjUrl}?include_files=true" \\
  -H "x-api-key: ${safeKey}"`
    },
    csharp: {
      label: 'C# (.NET)',
      title: 'HttpClient multipart/form-data para PDV Windows / .NET',
      code: `using System.Net.Http;
using System.Net.Http.Headers;

var apiKey = "${safeKey}";
var cnpj = "${cleanCnpj}";
var endpoint = "${urls.ingestUrl}";

using var client = new HttpClient();
client.DefaultRequestHeaders.Add("x-api-key", apiKey);

using var form = new MultipartFormDataContent();
form.Add(new StringContent(cnpj), "cnpj");
form.Add(new StringContent("Diário"), "shift_label");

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
    var streamContent = new ByteArrayContent(await File.ReadAllBytesAsync(path));
    form.Add(streamContent, "files", Path.GetFileName(path));
}

var response = await client.PostAsync(endpoint, form);
var body = await response.Content.ReadAsStringAsync();
Console.WriteLine($"HTTP {(int)response.StatusCode}: {body}");`
    },
    node: {
      label: 'Node.js (fetch)',
      title: 'Envio via JSON + contentBase64 (ideal para integrações/workers)',
      code: `import fs from 'node:fs';
import path from 'node:path';

const API_KEY = '${safeKey}';
const CNPJ = '${cleanCnpj}';
const ENDPOINT = '${urls.ingestUrl}';

const arquivos = [
  'C:/pdv/PlanilhaRecebimento.xlsx',
  'C:/pdv/ItensVendidos.xlsx',
  'C:/pdv/Descontos.xlsx',
  'C:/pdv/Cancelamentos.xlsx',
  'C:/pdv/RelConferencia.xlsx',
  'C:/pdv/MovimentoCaixa.txt',
  'C:/pdv/FechamentoResumo.txt'
];

const files = arquivos.map((filePath) => ({
  fileName: path.basename(filePath),
  contentBase64: fs.readFileSync(filePath).toString('base64')
}));

const res = await fetch(ENDPOINT, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-api-key': API_KEY
  },
  body: JSON.stringify({ cnpj: CNPJ, files })
});

const json = await res.json();
console.log('Caixa criado/atualizado:', json.session_id, json.checklist);`
    },
    python: {
      label: 'Python (requests)',
      title: 'Envio multipart com múltiplas planilhas e fitas .txt',
      code: `import os
import requests

API_KEY = "${safeKey}"
CNPJ = "${cleanCnpj}"
ENDPOINT = "${urls.ingestUrl}"

caminhos = [
    "PlanilhaRecebimento.xlsx",
    "ItensVendidos.xlsx",
    "Descontos.xlsx",
    "Cancelamentos.xlsx",
    "RelConferencia.xlsx",
    "MovimentoCaixa.txt",
    "FechamentoResumo.txt",
]

files_payload = [
    ("files", (os.path.basename(p), open(p, "rb")))
    for p in caminhos if os.path.exists(p)
]

resp = requests.post(
    ENDPOINT,
    headers={"x-api-key": API_KEY},
    data={"cnpj": CNPJ, "operator_name": "CAIXA_PDV"},
    files=files_payload,
    timeout=60,
)
print(resp.status_code, resp.json())`
    },
    php: {
      label: 'PHP / Delphi (JSON)',
      title: 'Modelo simples via JSON Base64 (fácil em PHP, Delphi Indy/RestClient)',
      code: `<?php
// Em Delphi/PHP, montar application/json com contentBase64 evita lidar com multipart boundary:
$payload = [
  "cnpj" => "${cleanCnpj}",
  "operator_name" => "PDV_AUTO",
  "files" => array_map(fn($path) => [
    "fileName" => basename($path),
    "contentBase64" => base64_encode(file_get_contents($path)),
  ], glob("/pdv/export/*.{xlsx,xls,txt,csv}", GLOB_BRACE))
];

$ch = curl_init("${urls.ingestUrl}");
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => [
    "Content-Type: application/json",
    "x-api-key: ${safeKey}"
  ],
  CURLOPT_POSTFIELDS => json_encode($payload)
]);
$response = curl_exec($ch);
echo $response;`
    }
  };
}

/**
 * Gera documento Markdown completo pronto para compartilhar com o programador do PDV.
 */
export function buildPdvApiDeveloperMarkdownGuide({
  baseServerUrl,
  cnpj = '39768487000177',
  storeName = 'Empresa ChatBoot',
  apiKey = ''
} = {}) {
  const cleanCnpj = sanitizeCnpjDigits(cnpj) || '39768487000177';
  const maskedCnpj = formatCnpjMask(cleanCnpj);
  const safeKey = String(apiKey || '').trim() || '<SUA_API_KEY>';
  const urls = buildPdvApiEndpoints(baseServerUrl, cleanCnpj);
  const snippets = buildPdvApiCodeSnippets({ baseServerUrl, cnpj: cleanCnpj, apiKey: safeKey, storeName });

  return `# Manual de Integração API PDV — Conferência Caixa (${storeName})

Este guia orienta o time de desenvolvimento do sistema PDV externo sobre como enviar automaticamente os **7 relatórios de fechamento de caixa** para o **ChatBoot**, utilizando o **CNPJ da loja** como referência principal.

---

## 1. Credenciais e Endpoints

- **Empresa / Loja:** ${storeName}
- **CNPJ de Referência:** \`${cleanCnpj}\` (${maskedCnpj})
- **Autenticação:** Header \`x-api-key: ${safeKey}\` *(ou \`Authorization: Bearer ${safeKey}\`)*
- **Enviar Relatórios (POST):** \`${urls.ingestUrl}\`
- **Consultar Caixas / Arquivos por CNPJ (GET):** \`${urls.byCnpjUrl}\`
- **Consultar Checklist do Dia (GET):** \`${urls.checklistUrl}\`
- **Status da API (GET):** \`${urls.healthUrl}\`

---

## 2. Regras Que Facilitam a Integração

1. **Detecção 100% Automática pelo Conteúdo:** você **não precisa** nomear os campos com o tipo do relatório. Envie todos os arquivos no mesmo campo \`files\` (em \`multipart/form-data\`) ou no array \`files[]\` (em \`application/json\`) — o motor identifica cada um automaticamente:
   - \`pdv_vendas\` — PlanilhaRecebimento / Vendas PDV (\`.xlsx\`, \`.xls\`)
   - \`pdv_itens_vendidos\` — Itens Vendidos Detalhados
   - \`pdv_descontos\` — Descontos & Motivos Detalhados
   - \`pdv_cancelamentos\` — Cancelamentos Detalhados
   - \`rel_conferencia\` — RelConferencia (Espelho / Devedores)
   - \`fechamento_txt\` — Fita de Movimento de Caixa (\`.txt\`)
   - \`fechamento_resumo_txt\` — Fita de Fechamento & Controle (\`.txt\`)
   - *(Opcional: também aceita \`.ofx\`, Rede e C6 Pay se desejar enviar no mesmo pacote.)*
2. **Modelo Híbrido (Lote Único ou Parcial):** envie os **7 arquivos juntos** ao fechar o caixa **ou** envie em partes ao longo do dia. Na primeira entrega um **Rascunho** é criado automaticamente; entregas posteriores para a mesma data mesclam os relatórios atualizando apenas os tipos enviados e preservando OFX/maquininhas já anexados na tela.
3. **Proteção Contábil:** se a data informada já possuir uma conferência **Fechada**, a API nunca altera o fechamento auditado — ela cria automaticamente um novo rascunho em paralelo (\`action: "created_new_draft_alongside_closed"\`).
4. **Planilhas Protegidas (ex.: C6 Pay):** caso alguma planilha enviada possua senha, o servidor testa automaticamente os 6 primeiros dígitos do CNPJ e as senhas salvas na loja, ou você pode enviar \`file_passwords\` no corpo da requisição.

---

## 3. Formatos Aceitos em \`POST /ingest\`

### Opção A — \`multipart/form-data\` (Binários diretos)
- \`cnpj\`: obrigatório (\`"${cleanCnpj}"\`)
- \`files\`: de 1 a 15 arquivos (limite 30 MB por arquivo)
- Opcionais: \`reference_date\` (\`"YYYY-MM-DD"\`), \`shift_label\` (\`"Diário"\`), \`operator_name\`, \`cash_drawer_counted\` (decimal, ex.: \`645.75\`), \`notes\`

### Opção B — \`application/json\` (\`contentBase64\` ou \`contentText\`)
\`\`\`json
{
  "cnpj": "${cleanCnpj}",
  "reference_date": "2026-12-08",
  "shift_label": "Diário",
  "operator_name": "CAIXA_01",
  "cash_drawer_counted": 645.75,
  "files": [
    {
      "fileName": "PlanilhaRecebimento.xlsx",
      "contentBase64": "UEsDBBQABgAI..."
    },
    {
      "fileName": "Fechamento_Caixa.txt",
      "contentText": "MOVIMENTO FECHADO: ..."
    }
  ]
}
\`\`\`

---

## 4. Exemplo Prático (cURL)

\`\`\`bash
${snippets.curl.code}
\`\`\`

### Exemplo em JSON Base64 (Node.js)

\`\`\`javascript
${snippets.node.code}
\`\`\`

---

## 5. Exemplo de Resposta JSON (\`201 Created\` / \`200 OK\`)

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
      "fileName": "PlanilhaRecebimento.xlsx",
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

## 6. Códigos de Retorno HTTP

| HTTP | Significado | Ação Recomendada no PDV |
| :--- | :--- | :--- |
| **200** | Rascunho existente atualizado/mesclado com sucesso | Logar \`session_id\` e exibir OK |
| **201** | Novo Rascunho de caixa criado automaticamente | Logar \`session_id\` e exibir OK |
| **400** | CNPJ inválido/ausente ou nenhum arquivo anexado | Corrigir payload (\`INVALID_CNPJ\` / \`NO_FILES_PROVIDED\`) |
| **401** | Header \`x-api-key\` ausente ou chave inválida | Conferir \`x-api-key\` configurada na tela do ChatBoot |
| **403** | API desativada na loja ou chave pertence a outro CNPJ | Ativar chave na empresa dona do CNPJ \`${cleanCnpj}\` |
| **404** | Nenhuma empresa cadastrada com o CNPJ informado | Cadastrar CNPJ nas configurações ou no modal API PDV |
| **422** | Nenhum dos arquivos pôde ser lido (corrompidos ou com senha pendente) | Ler campo \`files[].errorMessage\` ou informar \`file_passwords\` |
`;
}
