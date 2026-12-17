import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPdvApiEndpoints,
  buildPdvApiCodeSnippets,
  buildPdvApiDeveloperMarkdownGuide,
  buildPostmanCollectionJson
} from './cashPdvApiDocsHelper.mjs';

test('buildPdvApiEndpoints normaliza barra final da URL base e aplica CNPJ limpo de 14 dígitos', () => {
  const urls = buildPdvApiEndpoints('https://api.chatboot.test///', '39.768.487/0001-77');
  assert.equal(urls.baseUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation');
  assert.equal(urls.ingestUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/ingest');
  assert.equal(urls.byCnpjUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/by-cnpj/39768487000177');
  assert.equal(urls.checklistUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/checklist/39768487000177');
  assert.equal(urls.healthUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/health');
  assert.equal(urls.nfeIngestUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/nfe/ingest');
  assert.equal(urls.nfeDryRunUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/nfe/ingest?dry_run=true');
  assert.equal(urls.nfeByCnpjUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/nfe/39768487000177');
  assert.equal(urls.productsUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/products/39768487000177');
  assert.equal(urls.productsSyncUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/products/sync-from-pdv');
  assert.equal(urls.productsMappingsUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/products/mappings');
  assert.equal(urls.inventoryIngestUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/inventory/ingest');
  assert.equal(urls.inventoryByCnpjUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/inventory/39768487000177');
  assert.equal(urls.accountingIngestUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/accounting/ingest');
  assert.equal(urls.accountingByCnpjUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/accounting/39768487000177');
  assert.equal(urls.employeesUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/employees/39768487000177');
  assert.equal(urls.cmoUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/cmo/39768487000177');

  const withoutApiDup = buildPdvApiEndpoints('https://api.chatboot.test/api', '39768487000177');
  assert.equal(withoutApiDup.ingestUrl, 'https://api.chatboot.test/api/v1/cash-reconciliation/ingest');
});

test('buildPdvApiCodeSnippets gera exemplos em 5 linguagens sem expor chave real quando omitida', () => {
  const snippets = buildPdvApiCodeSnippets({
    baseServerUrl: 'https://api.chatboot.test',
    cnpj: '39.768.487/0001-77',
    storeName: 'Burguer Plus'
  });

  for (const lang of ['curl', 'csharp', 'node', 'python', 'php']) {
    assert.ok(snippets[lang], `falta snippet ${lang}`);
    assert.ok(snippets[lang].code.includes('39768487000177'));
    assert.ok(snippets[lang].code.includes('<SUA_API_KEY>'));
    assert.ok(snippets[lang].code.includes('/api/v1/cash-reconciliation/ingest'));
    assert.ok(snippets[lang].code.includes('/nfe/ingest'), `${lang} deve exemplificar /nfe/ingest`);
    assert.ok(snippets[lang].code.includes('/products/sync-from-pdv'), `${lang} deve exemplificar /products/sync-from-pdv`);
    assert.ok(snippets[lang].code.includes('/inventory/ingest'), `${lang} deve exemplificar /inventory/ingest`);
    assert.ok(snippets[lang].code.includes('/accounting/ingest'), `${lang} deve exemplificar /accounting/ingest`);
    assert.ok(snippets[lang].code.includes('/cmo/39768487000177'), `${lang} deve exemplificar /cmo/:cnpj`);
  }
});

test('buildPdvApiDeveloperMarkdownGuide produz manual técnico completo com regras, status HTTP e exemplos', () => {
  const md = buildPdvApiDeveloperMarkdownGuide({
    baseServerUrl: 'https://api.chatboot.test',
    cnpj: '39768487000177',
    storeName: 'Burguer Plus',
    apiKey: 'xpt_cash_live_demo123'
  });

  assert.ok(md.includes('Burguer Plus'));
  assert.ok(md.includes('39768487000177'));
  assert.ok(md.includes('39.768.487/0001-77'));
  assert.ok(md.includes('multipart/form-data'));
  assert.ok(md.includes('application/json'));
  assert.ok(md.includes('contentBase64'));
  assert.ok(md.includes('xpt_cash_live_demo123'));
  for (const code of ['200', '201', '400', '401', '403', '404', '422']) {
    assert.ok(md.includes(code), `manual deve documentar HTTP ${code}`);
  }
  assert.ok(md.includes('dry_run=true'), 'manual deve documentar modo dry_run para testes seguros');
  assert.ok(md.includes('/checklist/'), 'manual deve documentar consulta de checklist por arquivo');
  for (const erpEndpoint of [
    '/nfe/ingest',
    '/nfe/39768487000177',
    '/products/39768487000177',
    '/products/sync-from-pdv',
    '/products/mappings',
    '/inventory/ingest',
    '/inventory/39768487000177',
    '/accounting/ingest',
    '/accounting/39768487000177',
    '/employees/39768487000177',
    '/cmo/39768487000177'
  ]) {
    assert.ok(md.includes(erpEndpoint), `manual deve documentar endpoint ${erpEndpoint}`);
  }
  assert.ok(md.includes('chNFe') || md.includes('access_key'), 'manual deve explicar anti-duplicidade chNFe');
  assert.ok(md.includes('Prime Cost'), 'manual deve documentar Prime Cost (CMV + CMO)');
});

test('buildPostmanCollectionJson gera Collection Postman v2.1 completa pronta para importar', () => {
  const jsonStr = buildPostmanCollectionJson({
    baseServerUrl: 'https://api.chatboot.test',
    cnpj: '39.768.487/0001-92',
    apiKey: 'xpt_cash_live_demo999',
    storeName: 'Burguer Plus'
  });
  const col = JSON.parse(jsonStr);
  assert.ok(col.info?.schema?.includes('v2.1.0'));
  assert.equal(col.item.length, 5);
  assert.ok(jsonStr.includes('39768487000192'));
  assert.ok(jsonStr.includes('dry_run=true'));
  for (const pathFrag of [
    '/nfe/ingest',
    '/nfe/{{cnpj}}',
    '/products/sync-from-pdv',
    '/products/{{cnpj}}',
    '/products/mappings',
    '/inventory/ingest',
    '/inventory/{{cnpj}}',
    '/accounting/ingest',
    '/accounting/{{cnpj}}',
    '/employees/{{cnpj}}',
    '/cmo/{{cnpj}}'
  ]) {
    assert.ok(jsonStr.includes(pathFrag), `Postman collection deve incluir ${pathFrag}`);
  }
});
