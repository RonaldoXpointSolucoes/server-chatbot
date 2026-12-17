import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseNfeXmlDocument } from './cashNfeXmlParser.mjs';
import {
  normalizeCatalogUnit,
  isFractionalUnit,
  normalizeProductNameForMatch,
  seedCatalogFromPdvItems,
  matchNfeItemsAgainstCatalog,
  learnSupplierMappingRule
} from './cashProductCatalogEngine.mjs';
import {
  detectInventoryExcelType,
  parseInventoryExcelBuffer,
  calculatePeriodCmvSummary
} from './cashInventoryExcelParser.mjs';
import {
  normalizeSpacedOcrText,
  parseAccountingDocument
} from './cashAccountingPdfParser.mjs';
import {
  normalizeEmployeeNameKey,
  mergeEmployeesFromSources,
  calculateCmoOverview
} from './cashCmoEngine.mjs';

const UPLOAD_DIR = 'C:/Users/NOTE-(FORM)02JUL26/.gemini/antigravity/brain/b109946a-0314-47ce-9600-0e4cd24c2455/.user_uploaded';

async function extractPdfViaServerPdfParse(filePath) {
  const pdfParseEntry = path.resolve(
    process.cwd(),
    'server/node_modules/pdf-parse/dist/pdf-parse/esm/index.js'
  );
  const { PDFParse } = await import(pathToFileURL(pdfParseEntry).href);
  const buffer = fs.readFileSync(filePath);
  const parser = new PDFParse({ data: buffer });
  try {
    const res = await parser.getText();
    return {
      text: res.text || '',
      pages: Array.isArray(res.pages) ? res.pages : []
    };
  } finally {
    await parser.destroy?.();
  }
}

test('1. parseNfeXmlDocument analisa os 3 XMLs reais (Ambev, Ultragaz, Aurora) com centavos e conversao exatos', () => {
  // 1a. Ambev S.A.
  const ambevXml = fs.readFileSync(`${UPLOAD_DIR}/media_1797511381159_c6f390d8.xml`, 'utf8');
  const ambev = parseNfeXmlDocument(ambevXml, 'ambev.xml');
  assert.equal(ambev.ok, true);
  assert.equal(ambev.accessKey, '35261207526557008194550250001148161252338981');
  assert.equal(ambev.accessKey.length, 44);
  assert.equal(ambev.nfeNumber, '114816');
  assert.equal(ambev.serie, '25');
  assert.equal(ambev.model, '55');
  assert.equal(ambev.issueDate, '2026-12-07');
  assert.equal(ambev.supplier.cnpj, '07526557008194');
  assert.equal(ambev.supplier.uf, 'SP');
  assert.equal(ambev.recipient.cnpj, '39768487000192');
  assert.equal(ambev.totals.productsCents, 126529);
  assert.equal(ambev.totals.ipiCents, 2980);
  assert.equal(ambev.totals.stCents, 25403);
  assert.equal(ambev.totals.fcpstCents, 4024);
  assert.equal(ambev.totals.invoiceTotalCents, 158936);
  assert.equal(ambev.totals.bonificationCents, 2427);
  assert.equal(ambev.totals.netPayableCents, 156509);
  assert.equal(ambev.installments.length, 1);
  assert.equal(ambev.installments[0].dueDate, '2026-12-08');
  assert.equal(ambev.installments[0].amountCents, 156509);
  assert.equal(ambev.items.length, 10);

  const guarana350 = ambev.items[0];
  assert.equal(guarana350.uCom, 'cx');
  assert.equal(guarana350.qCom, 2);
  assert.equal(guarana350.uTrib, 'un');
  assert.equal(guarana350.qTrib, 24);
  assert.equal(guarana350.conversionFactor, 12);
  assert.equal(guarana350.netTotalCents, 7632);
  assert.equal(guarana350.effectiveUnitCostCents, 318);
  assert.equal(guarana350.effectiveCommercialUnitCostCents, 3816);

  const original = ambev.items[2];
  assert.equal(original.uCom, 'Dz');
  assert.equal(original.qCom, 4);
  assert.equal(original.qTrib, 48);
  assert.equal(original.conversionFactor, 12);
  assert.equal(original.netTotalCents, 37680);
  assert.equal(original.effectiveUnitCostCents, 785);

  const orloff = ambev.items[9];
  assert.equal(orloff.cfop, '5910');
  assert.equal(orloff.isBonification, true);
  assert.equal(orloff.netTotalCents, 2427);
  assert.equal(orloff.effectiveUnitCostCents, 0);

  // 1b. Ultragaz (GLP)
  const ultragazXml = fs.readFileSync(`${UPLOAD_DIR}/media_1797511381180_967732a2.xml`, 'utf8');
  const ultragaz = parseNfeXmlDocument(ultragazXml, 'ultragaz.xml');
  assert.equal(ultragaz.ok, true);
  assert.equal(ultragaz.accessKey, '35261261602199017350550810000156551544721712');
  assert.equal(ultragaz.totals.invoiceTotalCents, 129700);
  assert.equal(ultragaz.totals.netPayableCents, 129700);
  assert.equal(ultragaz.items.length, 1);
  assert.equal(ultragaz.items[0].uCom, 'KG');
  assert.equal(ultragaz.items[0].qCom, 130);
  assert.equal(ultragaz.items[0].cEAN, '');
  assert.equal(ultragaz.items[0].conversionFactor, 1);
  assert.equal(ultragaz.items[0].effectiveUnitCostCents, 998);

  // 1c. Aurora Alimentos
  const auroraXml = fs.readFileSync(`${UPLOAD_DIR}/media_1797511381181_df794653.xml`, 'utf8');
  const aurora = parseNfeXmlDocument(auroraXml, 'aurora.xml');
  assert.equal(aurora.ok, true);
  assert.equal(aurora.accessKey, '35261283310441010937550010001924301572036241');
  assert.equal(aurora.totals.productsCents, 62090);
  assert.equal(aurora.totals.discountCents, 9671);
  assert.equal(aurora.totals.invoiceTotalCents, 52419);
  assert.equal(aurora.items.length, 3);

  const bacon = aurora.items[0];
  assert.equal(bacon.uCom, 'CX');
  assert.equal(bacon.uTrib, 'KG');
  assert.equal(bacon.conversionFactor, 5);
  assert.equal(bacon.vDescCents, 5635);
  assert.equal(bacon.netTotalCents, 18875);
  assert.equal(bacon.effectiveUnitCostCents, 3775);

  const sobrecoxa = aurora.items[1];
  assert.equal(sobrecoxa.conversionFactor, 12);
  assert.equal(sobrecoxa.netTotalCents, 23604);
  assert.equal(sobrecoxa.effectiveUnitCostCents, 1967);

  const calabresa = aurora.items[2];
  assert.equal(calabresa.uCom, 'PCT');
  assert.equal(calabresa.conversionFactor, 5);
  assert.equal(calabresa.netTotalCents, 9940);
  assert.equal(calabresa.effectiveUnitCostCents, 1988);

  // 1d. XML invalido retorna ok:false sem exception
  const invalid = parseNfeXmlDocument('<html/>', 'bad.xml');
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errorMessage);
});

test('2. cashProductCatalogEngine normaliza unidades, semeia do PDV, bloqueia conflito 350ML vs 2L e aprende regra', () => {
  assert.equal(normalizeCatalogUnit('unid'), 'UN');
  assert.equal(normalizeCatalogUnit('l'), 'LT');
  assert.equal(normalizeCatalogUnit('kg'), 'KG');
  assert.equal(normalizeCatalogUnit('gr'), 'GR');
  assert.equal(normalizeCatalogUnit('ml'), 'ML');
  assert.equal(normalizeCatalogUnit('lata'), 'LAT');
  assert.equal(normalizeCatalogUnit('5KG'), 'PCT');
  assert.equal(isFractionalUnit('KG'), true);
  assert.equal(isFractionalUnit('GR'), true);
  assert.equal(isFractionalUnit('LT'), true);
  assert.equal(isFractionalUnit('ML'), true);
  assert.equal(isFractionalUnit('CX'), false);
  assert.equal(isFractionalUnit('UN'), false);

  assert.equal(normalizeProductNameForMatch('STELLA LONG NECK 330M L'), 'STELLA LONG NECK 330ML');

  // Seed a partir de itens PDV (com linha agregada que deve ser ignorada)
  const seeded = seedCatalogFromPdvItems([
    { code: '101', product: 'GUARANA ANTARCTICA LATA 350ML', unit: 'UN', qty: 10, unitCents: 750, totalCents: 7500, group: 'REFRIGERANTES' },
    { code: '102', product: 'GUARANA ANTARCTICA PET 2L', unit: 'UN', qty: 2, unitCents: 1800, totalCents: 3600, group: 'REFRIGERANTES' },
    { code: '103', product: 'ORIGINAL 600ML', unit: 'UN', qty: 8, unitCents: 1600, totalCents: 12800, group: 'CERVEJAS' },
    { code: '104', product: 'TONICA ANTARCTICA 350ML', unit: 'UN', qty: 4, unitCents: 800, totalCents: 3200, group: 'REFRIGERANTES' },
    { code: '000000', product: 'COMPLEMENTO GERAL', unit: 'UN', qty: 0, totalCents: 500, isAggregateRow: true }
  ]);
  assert.equal(seeded.createdCount, 4);
  assert.equal(seeded.catalog.length, 4);

  // Atualiza catalogo com novo item e codigo repetido
  const seeded2 = seedCatalogFromPdvItems(
    [
      { code: '101', product: 'GUARANA ANTARCTICA LATA 350ML', unit: 'UN', qty: 5, unitCents: 800, totalCents: 4000 },
      { code: '201', product: 'BACON FATIADO KG', unit: 'KG', qty: 1, unitCents: 0, group: 'PROTEINAS' }
    ],
    seeded.catalog
  );
  assert.equal(seeded2.createdCount, 1);
  assert.equal(seeded2.updatedCount, 1);

  // Testa matching rigoroso contra XML da Ambev:
  // Catalogo tem APENAS Guarana 2L (sem 350ML!) -> Guarana 350ML da NF-e NAO pode casar com 2L!
  const ambevDoc = parseNfeXmlDocument(fs.readFileSync(`${UPLOAD_DIR}/media_1797511381159_c6f390d8.xml`, 'utf8'));
  const only2LCatalog = [
    { id: 'p-2l', name: 'GUARANA ANTARCTICA PET 2L', baseUnit: 'UN', pdvCodes: ['102'], eanCodes: [] },
    { id: 'p-kuat', name: 'GUARANA KUAT 350ML', baseUnit: 'UN', pdvCodes: ['105'], eanCodes: [] },
    { id: 'p-orig', name: 'ORIGINAL 600ML', baseUnit: 'UN', pdvCodes: ['103'], eanCodes: ['78905351'] },
    { id: 'p-ton', name: 'TONICA ANTARCTICA 350ML', baseUnit: 'UN', pdvCodes: ['104'], eanCodes: [] }
  ];
  const matchRes = matchNfeItemsAgainstCatalog({ nfeDoc: ambevDoc, catalogProducts: only2LCatalog });
  const itemGuarana350 = matchRes.items.find((i) => i.nItem === 1);
  assert.equal(itemGuarana350.matchStatus, 'manual_pending');
  assert.equal(itemGuarana350.matchedProductId, null);

  // Guarana 2L da NF-e casa automaticamente com 2L (6 un/cx -> 12 UN)
  const itemGuarana2L = matchRes.items.find((i) => i.nItem === 2);
  assert.equal(itemGuarana2L.matchStatus, 'auto_matched');
  assert.equal(itemGuarana2L.matchedProductId, 'p-2l');
  assert.equal(itemGuarana2L.conversionFactor, 6);
  assert.equal(itemGuarana2L.stockQtyDelta, 12);

  // Tonica DIET (nItem 5) NAO pode casar com Tonica tradicional (p-ton)
  const itemTonicaDiet = matchRes.items.find((i) => i.nItem === 5);
  assert.equal(itemTonicaDiet.matchStatus, 'manual_pending');

  // Tonica regular (nItem 9) casa com p-ton
  const itemTonicaReg = matchRes.items.find((i) => i.nItem === 9);
  assert.equal(itemTonicaReg.matchStatus, 'auto_matched');
  assert.equal(itemTonicaReg.matchedProductId, 'p-ton');
  assert.equal(itemTonicaReg.conversionFactor, 12);
  assert.equal(itemTonicaReg.unitCostInTargetCents, 318);

  // Aprende regra de fornecedor para Chopp Brahma 50L -> Chopp Caneca ML (1 L = 1000 ML)
  const choppCatalog = { id: 'p-chopp-ml', name: 'CHOPP BRAHMA CANECA', baseUnit: 'ML', pdvCodes: ['301'] };
  const choppItem = ambevDoc.items.find((i) => i.nItem === 4);
  const learnedRule = learnSupplierMappingRule({
    tenantId: 't-1',
    supplierCnpj: ambevDoc.supplier.cnpj,
    supplierName: ambevDoc.supplier.name,
    nfeItem: choppItem,
    catalogProduct: choppCatalog
  });
  assert.equal(learnedRule.conversionFactor, 1000);
  assert.equal(learnedRule.targetUnit, 'ML');

  // Segunda NF-e casa automaticamente pela regra salva
  const secondMatch = matchNfeItemsAgainstCatalog({
    nfeDoc: ambevDoc,
    catalogProducts: [...only2LCatalog, choppCatalog],
    supplierMappings: [learnedRule]
  });
  const choppMatched = secondMatch.items.find((i) => i.nItem === 4);
  assert.equal(choppMatched.matchStatus, 'auto_matched');
  assert.equal(choppMatched.matchMethod, 'supplier_rule');
  assert.equal(choppMatched.stockQtyDelta, 50000);
  assert.equal(choppMatched.unitCostInTargetCents, 1);

  // Aurora XML: Bacon (1 CX = 5 KG, vDesc 56.35) e Calabresa (1 PCT = 5 KG) casando com M. PRIMA em KG
  const auroraDoc = parseNfeXmlDocument(fs.readFileSync(`${UPLOAD_DIR}/media_1797511381181_df794653.xml`, 'utf8'));
  const auroraCatalog = [
    { id: 'mp-bacon', name: 'BACON EM FATIAS RESF 500G', itemType: 'M. PRIMA', baseUnit: 'KG' },
    { id: 'mp-calabresa', name: 'LINGUICA CALABRESA CURVA 5KG PCT', itemType: 'M. PRIMA', baseUnit: 'KG' }
  ];
  const auroraMatch = matchNfeItemsAgainstCatalog({ nfeDoc: auroraDoc, catalogProducts: auroraCatalog });
  const matchedBacon = auroraMatch.items.find((i) => i.nItem === 1);
  assert.equal(matchedBacon.matchStatus, 'auto_matched');
  assert.equal(matchedBacon.matchedProductId, 'mp-bacon');
  assert.equal(matchedBacon.conversionFactor, 5);
  assert.equal(matchedBacon.stockQtyDelta, 5);
  assert.equal(matchedBacon.unitCostInTargetCents, 3775);

  const matchedCalabresa = auroraMatch.items.find((i) => i.nItem === 3);
  assert.equal(matchedCalabresa.matchStatus, 'auto_matched');
  assert.equal(matchedCalabresa.matchedProductId, 'mp-calabresa');
  assert.equal(matchedCalabresa.conversionFactor, 5);
  assert.equal(matchedCalabresa.unitCostInTargetCents, 1988);
});

test('3. cashInventoryExcelParser analisa todas as 4 planilhas Excel reais, detecta Bacon R$ 50.000 e ajusta CMV', () => {
  const cmvFiles = [
    'media_1797511304167_f76ae9a5.xlsx',
    'media_1797511304167_f31c3c98.xlsx'
  ];

  for (const fname of cmvFiles) {
    const buf = fs.readFileSync(`${UPLOAD_DIR}/${fname}`);
    const parsed = parseInventoryExcelBuffer(buf, fname);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.reportType, 'inventory_cmv');
    assert.equal(parsed.periodStart, '2026-12-05');
    assert.equal(parsed.periodEnd, '2026-12-12');
    assert.equal(parsed.summary.revenueCents, 3870888);
    assert.equal(parsed.summary.reportedCmvCents, -5697710);
    assert.equal(parsed.summary.reportedCmvPercent, -147);

    // Outlier do Bacon (R$ 50.000) detectado e isolado no CMV ajustado
    const baconAnomaly = parsed.anomalies.find((a) => a.itemName.includes('BACON') && a.code === 'PRICE_OUTLIER');
    assert.ok(baconAnomaly);
    assert.equal(baconAnomaly.severity, 'critical');
    assert.equal(baconAnomaly.unitPriceCents, 5000000);

    const cmvSummary = calculatePeriodCmvSummary({ inventorySnapshot: parsed, useAdjusted: true });
    assert.ok(cmvSummary.cmvAdjustedCents > 0);
    assert.ok(cmvSummary.cmvPercent > 20 && cmvSummary.cmvPercent < 40, `CMV ajustado esperado ~31.86%, obteve ${cmvSummary.cmvPercent}%`);
    assert.equal(cmvSummary.status, 'healthy');
  }

  const purchaseFiles = [
    'media_1797511304167_eb02d561.xlsx',
    'media_1797511304167_236cce0b.xlsx'
  ];
  for (const fname of purchaseFiles) {
    const buf = fs.readFileSync(`${UPLOAD_DIR}/${fname}`);
    const parsed = parseInventoryExcelBuffer(buf, fname);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.reportType, 'purchase_list');
    assert.equal(parsed.referenceDate, '2026-12-12');
    assert.equal(parsed.periodStart, '2026-12-05');
    assert.ok(parsed.items.length >= 90);
    assert.ok(parsed.items.some((i) => i.supplierName === 'AMBEV SA CDD EMBU' || i.supplierName === 'AURORA COOP'));
  }

  assert.equal(
    detectInventoryExcelType([['TIPO', 'ITENS DE ESTOQUE', 'ESTOQUE INICIAL', 'ESTOQUE FINAL']], 'x.xlsx'),
    'inventory_cmv'
  );
  assert.equal(
    detectInventoryExcelType([['', 'Lista de Compras'], ['', 'Descrição', 'Fornecedor', 'Comprar']], 'x.xlsx'),
    'purchase_list'
  );
});

test('4. cashAccountingPdfParser normaliza OCR espacado, extrai os 7 PDFs reais e deduplica 2 vias por pagina', async () => {
  // 4a. Teste de OCR espacado
  const ocrRaw = 'Salário Base 1 . 8 0 0 , 0 0   CNPJ 3 9 . 7 6 8 . 4 8 7 / 0 0 0 1 - 9 2   Periodo: 01/12/2026 - 31/12/2026';
  const ocrNorm = normalizeSpacedOcrText(ocrRaw);
  assert.ok(ocrNorm.includes('1.800,00'));
  assert.ok(ocrNorm.includes('39.768.487/0001-92'));
  assert.ok(ocrNorm.includes('01/12/2026 - 31/12/2026'));

  // 4b. GFD FGTS 11/2026 e 13/2026
  const gfd11Raw = await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316591_201e30fa.pdf`);
  const gfd11 = parseAccountingDocument({ ...gfd11Raw, fileName: 'gfd_11.pdf' });
  assert.equal(gfd11.ok, true);
  assert.equal(gfd11.docType, 'gfd_fgts');
  assert.equal(gfd11.competence, '2026-11');
  assert.equal(gfd11.dueDate, '2026-12-18');
  assert.equal(gfd11.totalCents, 307549);
  assert.equal(gfd11.workersCount, 12);

  const gfd13Raw = await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316615_a79e405b.pdf`);
  const gfd13 = parseAccountingDocument({ ...gfd13Raw, fileName: 'gfd_13.pdf' });
  assert.equal(gfd13.ok, true);
  assert.equal(gfd13.docType, 'gfd_fgts');
  assert.equal(gfd13.competence, '2026-13');
  assert.equal(gfd13.dueDate, '2027-01-20');
  assert.equal(gfd13.totalCents, 77312);
  assert.equal(gfd13.workersCount, 10);

  // 4c. DARFs 11/2026 e 13/2026
  const darf11Raw = await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316596_e84a7b4e.pdf`);
  const darf11 = parseAccountingDocument({ ...darf11Raw, fileName: 'darf_11.pdf' });
  assert.equal(darf11.ok, true);
  assert.equal(darf11.docType, 'darf');
  assert.equal(darf11.competence, '2026-11');
  assert.equal(darf11.totalCents, 354552);
  assert.equal(darf11.taxBreakdown.inssCents, 326927);
  assert.equal(darf11.taxBreakdown.irrfCents, 27625);

  const darf13Raw = await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316616_a1ce14a0.pdf`);
  const darf13 = parseAccountingDocument({ ...darf13Raw, fileName: 'darf_13.pdf' });
  assert.equal(darf13.ok, true);
  assert.equal(darf13.docType, 'darf');
  assert.equal(darf13.competence, '2026-13');
  assert.equal(darf13.totalCents, 139138);
  assert.equal(darf13.taxBreakdown.inssCents, 139138);

  // 4d. Holerite 13o (10 paginas x 2 vias -> exatamente 10 payslips deduplicados!)
  const hol13Raw = await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316593_fe32ce31.pdf`);
  const hol13 = parseAccountingDocument({ ...hol13Raw, fileName: 'holerite_13.pdf' });
  assert.equal(hol13.ok, true);
  assert.equal(hol13.docType, 'holerite_13');
  assert.equal(hol13.competence, '2026-12');
  assert.equal(hol13.workersCount, 10);
  assert.equal(hol13.payslips.length, 10);
  assert.equal(hol13.taxBreakdown.deduplicatedCopiesCount, 10);
  assert.equal(hol13.taxBreakdown.fgtsTotalCents, 77312); // bate exatamente com GFD 13/2026!
  assert.equal(hol13.taxBreakdown.inssWithheldTotalCents, 139138); // bate exatamente com DARF 13/2026!

  const julia13 = hol13.payslips.find((p) => p.employeeCode === '6');
  assert.equal(julia13.fullName, 'JULIA DE JESUS RODRIGUES');
  assert.equal(julia13.baseSalaryCents, 280000);
  assert.equal(julia13.earningsCents, 512531);
  assert.equal(julia13.discountsCents, 277761);
  assert.equal(julia13.netCents, 234770);
  assert.equal(julia13.fgtsCents, 23292);

  // 4e. Holerites Adiantamento (2 arquivos identicos de 9 paginas x 2 vias -> 9 payslips cada!)
  const adiant1Raw = await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316592_7d8e7d43.pdf`);
  const adiant1 = parseAccountingDocument({ ...adiant1Raw, fileName: 'adiant_1.pdf' });
  assert.equal(adiant1.ok, true);
  assert.equal(adiant1.docType, 'holerite_adiantamento');
  assert.equal(adiant1.workersCount, 9);
  assert.equal(adiant1.taxBreakdown.deduplicatedCopiesCount, 9);

  const marcellaAd = adiant1.payslips.find((p) => p.employeeCode === '21');
  assert.equal(marcellaAd.earningsCents, 54043);
  assert.equal(marcellaAd.discountsCents, 0);
  assert.equal(marcellaAd.netCents, 54043);

  const adiant2Raw = await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316595_87ddfce9.pdf`);
  const adiant2 = parseAccountingDocument({ ...adiant2Raw, fileName: 'adiant_2.pdf' });
  assert.equal(adiant2.workersCount, 9);

  // 4f. Ponto/Vales/Ferias CSV tabular e holerite com OCR espacado
  const pontoRes = parseAccountingDocument({
    text: 'Funcionario;Data;Horas Extras;Valor;Descricao\nISAAC DINIZ;10/12/2026;4,5;120,00;Hora Extra 50%',
    fileName: 'ponto_dezembro.csv'
  });
  assert.equal(pontoRes.ok, true);
  assert.equal(pontoRes.docType, 'ponto_horas');
  assert.equal(pontoRes.events.length, 1);
  assert.equal(pontoRes.events[0].earningsCents, 12000);

  const feriasRes = parseAccountingDocument({
    matrix: [
      ['Colaborador', 'Inicio Ferias', 'Valor Liquido'],
      ['MARCELLA PEREIRA ROSA', '01/12/2026', '2.450,00']
    ],
    fileName: 'ferias_dezembro.xlsx'
  });
  assert.equal(feriasRes.ok, true);
  assert.equal(feriasRes.docType, 'ferias');
  assert.equal(feriasRes.totalCents, 245000);

  const ocrHoleritePage = `BURGUER PLUS HAMBURGUERIA LTDA
Demonstrativo de Pagamento de Salário
3 9 . 7 6 8 . 4 8 7 / 0 0 0 1 - 9 2   1 1 / 2 0 2 6
Código Nome do Funcionário
9 MARIA APARECIDA GONCALVES
271105 CHEFE DE COZINHA 01/12/2024 1
001 Salário Base 30,00 1 . 8 0 0 , 0 0
301 INSS 7,50 1 4 0 , 0 0
Valor Líquido 1 . 6 6 0 , 0 0
Total de Vencimentos Total de Descontos
1 . 8 0 0 , 0 0\t1 4 0 , 0 0
Salário Base
1 . 8 0 0 , 0 0
F.G.T.S. do Mês
1 4 4 , 0 0`;
  const ocrHolerite = parseAccountingDocument({ pages: [ocrHoleritePage], fileName: 'ocr_holerite.pdf' });
  assert.equal(ocrHolerite.ok, true);
  assert.equal(ocrHolerite.docType, 'holerite_mensal');
  assert.equal(ocrHolerite.competence, '2026-11');
  assert.equal(ocrHolerite.payslips[0].baseSalaryCents, 180000);
  assert.equal(ocrHolerite.payslips[0].earningsCents, 180000);
  assert.equal(ocrHolerite.payslips[0].discountsCents, 14000);
  assert.equal(ocrHolerite.payslips[0].netCents, 166000);
  assert.equal(ocrHolerite.payslips[0].fgtsCents, 14400);
});

test('5. cashCmoEngine correlaciona VALE FUNC. - ISAAC, garcons e calcula CMO / Prime Cost sem dupla contagem', async () => {
  assert.equal(normalizeEmployeeNameKey('Isaac Diniz!'), 'ISAAC DINIZ');

  const hol13Raw = await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316593_fe32ce31.pdf`);
  const hol13 = parseAccountingDocument({ ...hol13Raw, fileName: 'holerite_13.pdf' });
  const adiantRaw = await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316592_7d8e7d43.pdf`);
  const adiant = parseAccountingDocument({ ...adiantRaw, fileName: 'adiant.pdf' });
  const gfd13 = parseAccountingDocument({
    ...(await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316615_a79e405b.pdf`)),
    fileName: 'gfd_13.pdf'
  });
  const darf13 = parseAccountingDocument({
    ...(await extractPdfViaServerPdfParse(`${UPLOAD_DIR}/media_1797511316616_a1ce14a0.pdf`)),
    fileName: 'darf_13.pdf'
  });

  const pdvCashSessions = [
    {
      id: 'sess-12-10',
      reference_date: '2026-12-10',
      reconciled_summary: {
        cashDrawerSummary: {
          saidasDetalhadas: [
            { label: '** VALE FUNC. - ISAAC', amountCents: 5000, outflowCategory: 'vale_funcionario', isSangria: false },
            { label: 'SANGRIA CX. RET', amountCents: 30000, isSangria: true, kind: 'sangria_fechamento' }
          ]
        },
        financialMetrics: {
          netBillingCents: 1200000,
          pendingDebtors: [
            { debtor: 'ISAAC (FUNC)', amountCents: 2500 },
            { debtor: 'CLIENTE BALCAO JOAO', amountCents: 4000 }
          ]
        },
        auditInsights: {
          waiterSummary: [
            { waiter: 'MARCELLA', salesCents: 450000, discountCents: 0, commissionCents: 15000 }
          ]
        }
      }
    }
  ];

  const merged = mergeEmployeesFromSources({
    payslips: hol13.payslips,
    pdvCashSessions
  });

  const isaac = merged.employees.find((e) => e.employeeCode === '57');
  assert.ok(isaac);
  assert.ok(isaac.pdvAliases.includes('ISAAC'));
  assert.equal(merged.stats.pdvValesCount, 1);
  assert.equal(merged.stats.pdvValesCents, 5000);
  // Nao criou funcionario falso para "CLIENTE BALCAO JOAO"
  assert.equal(merged.employees.some((e) => e.fullName.includes('CLIENTE BALCAO')), false);

  // CMO de Dezembro incluindo Adiantamento + 13o + GFD 13o + DARF 13o (sem dupla contagem!) + Vale Isaac + Comissao Marcella
  const overview = calculateCmoOverview({
    competence: '2026-12',
    revenueCents: 10000000, // R$ 100.000,00
    cmvPercent: 31.86,
    targetCmoPercent: 28,
    accountingDocs: [hol13, adiant, adiant, gfd13, darf13], // adiant duplicado propositalmente!
    pdvCashSessions
  });

  // Adiantamento duplicado deve ter sido ignorado
  assert.ok(overview.alerts.some((a) => a.code === 'DUPLICATE_ACCOUNTING_DOCS_IGNORED'));
  // DARF 13o (R$ 1.391,38) ja embutido no INSS retido dos holerites de 13o (R$ 1.391,38) -> darfAddedToCmoCents == 0
  assert.equal(overview.breakdown.darfAddedToCmoCents, 0);
  assert.equal(overview.breakdown.fgtsGfdCents, 77312);
  assert.equal(overview.breakdown.pdvValesCents, 5000);
  assert.equal(overview.breakdown.commissionsCents, 15000);

  const expectedTotal =
    overview.breakdown.advancesCents +
    overview.breakdown.thirteenthGrossCents +
    77312 +
    5000 +
    15000;
  assert.equal(overview.totalCmoCents, expectedTotal);
  assert.equal(overview.status, 'on_target');
  assert.equal(overview.byEmployee[0].employeeCode, '6'); // Julia com maior custo total
});
