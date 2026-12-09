import { formatCnpjMask, sanitizeCnpjDigits } from './cashPdvApiHelper.mjs';

const DEFAULT_FALLBACK_SERVER_URL = 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';

/**
 * Monta todas as URLs oficiais da API de Conferência Caixa normalizando barra final e sufixo /api.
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
    healthUrl: `${baseUrl}/health`
  };
}

/**
 * Gera exemplos prontos para o desenvolvedor do PDV externo enviar os 7 relatórios via Multipart ou JSON Base64.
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
      title: 'Envio em lote (7 arquivos), teste seguro dry_run e confirmação por CNPJ',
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

# 2. Confirmar arquivo a arquivo se o envio do dia foi processado com sucesso:
curl -X GET "${urls.checklistUrl}?date=2026-12-09" \\
  -H "x-api-key: ${safeKey}"

# 3. Consultar sessões completas gravadas para o CNPJ:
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
  cnpj = '39768487000192',
  storeName = 'Empresa ChatBoot',
  apiKey = ''
} = {}) {
  const cleanCnpj = sanitizeCnpjDigits(cnpj) || '39768487000192';
  const maskedCnpj = formatCnpjMask(cleanCnpj);
  const safeKey = String(apiKey || '').trim() || '<SUA_API_KEY>';
  const urls = buildPdvApiEndpoints(baseServerUrl, cleanCnpj);
  const snippets = buildPdvApiCodeSnippets({ baseServerUrl, cnpj: cleanCnpj, apiKey: safeKey, storeName });

  return `# Manual de Integração API PDV — Conferência Caixa (${storeName})

Este guia orienta o time de desenvolvimento do sistema PDV externo sobre como enviar automaticamente os **7 relatórios de fechamento de caixa** para o **ChatBoot** (disponível **24/7** — qualquer dia e horário), utilizando o **CNPJ da loja** como referência principal.

---

## 1. Credenciais e Endpoints

- **Empresa / Loja:** ${storeName}
- **CNPJ de Referência:** \`${cleanCnpj}\` (${maskedCnpj})
- **Autenticação:** Header \`x-api-key: ${safeKey}\` *(ou \`Authorization: Bearer ${safeKey}\`)*
- **Teste Seguro sem Gravar (POST Dry-Run):** \`${urls.dryRunUrl}\`
- **Enviar Relatórios (POST Real):** \`${urls.ingestUrl}\`
- **Confirmar Arquivo a Arquivo / Checklist do Dia (GET):** \`${urls.checklistUrl}\`
- **Consultar Sessões e Snapshots por CNPJ (GET):** \`${urls.byCnpjUrl}\`
- **Status da API 24/7 (GET):** \`${urls.healthUrl}\`

---

## 2. Regras Que Facilitam a Integração

1. **Detecção 100% Automática pelo Conteúdo (Qualquer Nome de Arquivo Funciona):** você **não precisa** renomear arquivos ou enviar campo fixo por tipo. Envie todos no mesmo campo \`files\` (em \`multipart/form-data\`) ou array \`files[]\` (em \`application/json\`) — o motor identifica cada um pelo conteúdo interno (ex.: \`vendas_do_dia.xlsx\`, \`produtos_vendidos.xlsx\`, \`quantidade_descontos.xlsx\`, \`produtos_cancelados.xlsx\`, \`planilha_conferencia.xlsx\`, \`mov_fechamento_caixa.txt\`, \`fechamento_cego_*.txt\`):
   - \`pdv_vendas\` — Vendas / Pagamentos do Dia (\`.xlsx\`, \`.xls\`)
   - \`pdv_itens_vendidos\` — Produtos / Itens Vendidos Detalhados
   - \`pdv_descontos\` — Descontos & Motivos Detalhados
   - \`pdv_cancelamentos\` — Cancelamentos Detalhados
   - \`rel_conferencia\` — Planilha / RelConferencia (Espelho / Devedores)
   - \`fechamento_txt\` — Fita de Movimento de Caixa (\`.txt\`)
   - \`fechamento_resumo_txt\` — Fita Fechamento Cego / Controle (\`.txt\`)
   - *(Opcional: também aceita \`.ofx\`, Rede e C6 Pay se desejar enviar no mesmo pacote.)*
2. **Disponibilidade 24/7 & Virada de Madrugada:** você pode enviar a qualquer dia e horário (incluindo madrugadas após fechamento do turno). O motor identifica a data real dentro dos arquivos (ou usa \`reference_date\`, aceitando tanto \`YYYY-MM-DD\` quanto \`DD/MM/YYYY\`). Se enviar sem \`reference_date\` e sem datas nos arquivos, o fallback segue o fuso de Brasília (\`America/Sao_Paulo\`).
3. **Modelo Híbrido (Lote Único, Parcial ou Disparos Paralelos):** envie os **7 arquivos juntos** ou em requisições separadas (inclusive paralelas — há serialização no servidor por loja contra perda de arquivos). Entregas na mesma data mesclam no rascunho aberto sem apagar OFX/maquininhas já anexados no painel.
4. **Modo Teste Seguro (\`dry_run=true\`):** durante o desenvolvimento, envie \`POST ${urls.dryRunUrl}\` (ou \`"dry_run": true\` no JSON). Ele executa validação real de chave, CNPJ e parser dos 7 arquivos e retorna \`200 OK\` **sem gravar** nada no banco nem sujar o painel do cliente!
5. **Proteção Contábil:** se a data informada já possuir uma conferência **Fechada**, a API nunca altera o caixa auditado — ela cria automaticamente um novo rascunho em paralelo (\`action: "created_new_draft_alongside_closed"\`).
6. **Planilhas Protegidas (ex.: C6 Pay):** o servidor testa automaticamente os 6 primeiros dígitos do CNPJ e senhas salvas na loja, ou aceita \`file_passwords\`.

---

## 3. Como Confirmar se Todos os Arquivos Foram Recebidos Corretamente

Após o \`POST /ingest\`, você pode verificar instantaneamente pelo seu sistema chamando:

\`\`\`
GET ${urls.checklistUrl}?date=2026-12-09
Header: x-api-key: ${safeKey}
\`\`\`

O retorno inclui \`found\`, \`completed_count\`, \`expected_count\`, \`received_pdv_types\`, \`missing_reports\`, \`batch_id\`, \`last_ingested_at\` e a lista exata **\`received_files[]\`** com \`fileName\`, \`fileType\`, \`rowCount\` e \`parseStatus\` de cada arquivo salvo!

---

## 4. Formatos Aceitos em \`POST /ingest\`

### Opção A — \`multipart/form-data\` (Binários diretos)
- \`cnpj\`: obrigatório (\`"${cleanCnpj}"\`)
- \`files\`: de 1 a 15 arquivos (limite 30 MB por arquivo)
- Opcionais: \`reference_date\` (\`"YYYY-MM-DD"\` ou \`"DD/MM/YYYY"\`), \`shift_label\` (\`"Diário"\`), \`operator_name\`, \`cash_drawer_counted\` (decimal, ex.: \`645.75\`), \`notes\`, \`dry_run\` (\`"true"\` para testar sem gravar)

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
    {
      "fileName": "vendas_do_dia.xlsx",
      "contentBase64": "UEsDBBQABgAI..."
    },
    {
      "fileName": "mov_fechamento_caixa.txt",
      "contentText": "MOVIMENTO FECHADO: ..."
    }
  ]
}
\`\`\`

---

## 5. Exemplo Prático (cURL)

\`\`\`bash
${snippets.curl.code}
\`\`\`

### Exemplo em JSON Base64 (Node.js)

\`\`\`javascript
${snippets.node.code}
\`\`\`

---

## 6. Exemplo de Resposta JSON (\`201 Created\` / \`200 OK\`)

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

## 7. Códigos de Retorno HTTP

| HTTP | Significado | Ação Recomendada no PDV |
| :--- | :--- | :--- |
| **200** | Rascunho existente atualizado/mesclado (ou \`dry_run\` validado) | Logar \`session_id\` / checklist e exibir OK |
| **201** | Novo Rascunho de caixa criado automaticamente | Logar \`session_id\` e exibir OK |
| **400** | CNPJ/data inválidos ou nenhum arquivo anexado | Corrigir payload (\`INVALID_CNPJ\` / \`INVALID_REFERENCE_DATE\` / \`NO_FILES_PROVIDED\`) |
| **401** | Header \`x-api-key\` ausente ou chave inválida | Conferir \`x-api-key\` configurada na tela do ChatBoot |
| **403** | API desativada na loja ou chave pertence a outro CNPJ | Ativar chave na empresa dona do CNPJ \`${cleanCnpj}\` |
| **404** | Nenhuma empresa cadastrada com o CNPJ informado | Cadastrar CNPJ nas configurações ou no modal API PDV |
| **422** | Nenhum dos arquivos pôde ser lido (corrompidos ou com senha pendente) | Ler campo \`files[].errorMessage\` ou informar \`file_passwords\` |
`;
}

/**
 * Gera Collection Postman v2.1 pronta para importação direta pelo programador externo.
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

  const collection = {
    info: {
      name: `ChatBoot API PDV — ${storeName} (${formatCnpjMask(cleanCnpj)})`,
      description:
        'Collection oficial para envio dos 7 relatórios do PDV e consulta de confirmação por CNPJ (disponível 24/7). Comece pelo item 1 (Health) e item 2 (Dry-Run sem gravar no banco).',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
    },
    variable: [
      { key: 'base_url', value: urls.baseUrl },
      { key: 'cnpj', value: cleanCnpj },
      { key: 'api_key', value: safeKey }
    ],
    item: [
      {
        name: '1. Health Check API (24/7)',
        request: {
          method: 'GET',
          header: [],
          url: { raw: '{{base_url}}/health', host: ['{{base_url}}'], path: ['health'] }
        }
      },
      {
        name: '2. Teste Seguro Dry-Run (Valida Chave + Parser SEM Gravar)',
        request: {
          method: 'POST',
          header: [
            { key: 'x-api-key', value: '{{api_key}}', type: 'text' },
            { key: 'Content-Type', value: 'application/json', type: 'text' }
          ],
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
        name: '3. Enviar 7 Relatórios PDV (POST Real Multipart)',
        request: {
          method: 'POST',
          header: [{ key: 'x-api-key', value: '{{api_key}}', type: 'text' }],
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
        name: '4. Confirmar Checklist & Arquivos Recebidos (GET)',
        request: {
          method: 'GET',
          header: [{ key: 'x-api-key', value: '{{api_key}}', type: 'text' }],
          url: {
            raw: '{{base_url}}/checklist/{{cnpj}}',
            host: ['{{base_url}}'],
            path: ['checklist', '{{cnpj}}']
          }
        }
      },
      {
        name: '5. Consultar Sessões & Snapshots por CNPJ (GET)',
        request: {
          method: 'GET',
          header: [{ key: 'x-api-key', value: '{{api_key}}', type: 'text' }],
          url: {
            raw: '{{base_url}}/by-cnpj/{{cnpj}}?include_files=true',
            host: ['{{base_url}}'],
            path: ['by-cnpj', '{{cnpj}}'],
            query: [{ key: 'include_files', value: 'true' }]
          }
        }
      }
    ]
  };

  return JSON.stringify(collection, null, 2);
}
