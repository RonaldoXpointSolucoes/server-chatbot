import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import * as XLSX from 'xlsx';

import {
  detectCompetenceFromText,
  extractTextFromPdfBuffer,
  matchParsedEntriesToCollaborators,
  normalizeCpfDigits,
  parsePayrollBatch,
  parsePayrollFileInput
} from './hrPayrollParser.mjs';

const XLSXLib = XLSX?.utils && XLSX?.write ? XLSX : Reflect.get(XLSX, 'default') || XLSX;

/**
 * Gera um arquivo PDF binário genuíno com stream `/FlateDecode` comprimido via zlib,
 * contendo operadores `BT .. Td .. Tj/TJ .. ET` para testar o extrator client-side puro.
 */
function buildSyntheticFlatePdfBuffer(lines, { useTjArray = false } = {}) {
  const escapePdfStr = (s) =>
    String(s)
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');

  const btLines = ['BT', '/F1 10 Tf', '50 780 Td'];
  lines.forEach((line, idx) => {
    if (idx > 0) btLines.push('0 -14 Td');
    if (useTjArray && line.includes('  ')) {
      const parts = line.split(/\s{2,}/);
      const arrBody = parts.map((p) => `(${escapePdfStr(p)})`).join(' -320 ');
      btLines.push(`[ ${arrBody} ] TJ`);
    } else {
      btLines.push(`(${escapePdfStr(line)}) Tj`);
    }
  });
  btLines.push('ET');

  const contentStream = btLines.join('\n');
  const compressed = deflateSync(Buffer.from(contentStream, 'latin1'));

  const header = Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Page /Contents 2 0 R >>\nendobj\n2 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
    'latin1'
  );
  const footer = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
  return new Uint8Array(Buffer.concat([header, compressed, footer]));
}

const SAMPLE_COLLABORATORS = [
  {
    id: 'uuid-julinha',
    name: 'Júlia Conceição',
    cpf: '123.456.789-01',
    accountingCode: '002',
    cargoName: 'Atendente'
  },
  {
    id: 'uuid-leonardo',
    name: 'Leonardo Martins',
    cpf: '09876543210',
    accountingCode: '005',
    cargoName: 'Chapeiro'
  },
  {
    id: 'uuid-karina',
    name: 'Karina Souza Oliveira',
    cpf: null,
    accountingCode: '12',
    cargoName: 'Gerente'
  },
  {
    id: 'uuid-gabriel',
    name: 'Gabriel',
    cpf: null,
    accountingCode: null,
    cargoName: 'Auxiliar de Cozinha'
  }
];

describe('hrPayrollParser — Multi-Column DP Spreadsheets (.csv & .xlsx)', () => {
  it('parses a full DP Payroll Summary .csv with all 19 standard columns and skips TOTAL footer', async () => {
    const csvContent = [
      'RESUMO GERAL DA FOLHA DE PAGAMENTO - COMPETENCIA 12/2026;;;;;;;;;;;;;;;;;;',
      'Código;CPF;Colaborador;Cargo;Salário Base;HE 50%;HE 100%;Adic. Noturno;DSR;VR/VA;Proventos;INSS;IRRF;VT;Vales/Adiantamento;Faltas;Descontos;Líquido;FGTS',
      '002;123.456.789-01;Júlia Conceição;Atendente;2.100,00;315,00;120,00;84,00;71,50;220,00;2.910,50;225,40;0,00;126,00;300,00;0,00;651,40;2.259,10;215,24',
      '005;098.765.432-10;LEONARDO MARTINS;Chapeiro;2.600,00;495,24;0,00;148,57;107,30;220,00;3.571,11;298,10;28,45;156,00;500,00;86,67;1.069,22;2.501,89;268,09',
      ';;TOTAL GERAL;;4.700,00;810,24;120,00;232,57;178,80;440,00;6.481,61;523,50;28,45;282,00;800,00;86,67;1.720,62;4.760,99;483,33'
    ].join('\n');

    const batch = await parsePayrollFileInput(
      { fileName: 'Resumo_Folha_12_2026.csv', text: csvContent },
      { collaborators: SAMPLE_COLLABORATORS }
    );

    assert.equal(batch.ok, true);
    assert.equal(batch.detectedFormat, 'dp_summary_sheet');
    assert.equal(batch.competence, '2026-12');
    assert.equal(batch.payrollType, 'mensal');
    assert.equal(batch.entries.length, 2);
    assert.equal(batch.totals.matchedCount, 2);
    assert.equal(batch.totals.unmatchedCount, 0);

    const julia = batch.entries[0];
    assert.equal(julia.profileId, 'uuid-julinha');
    assert.equal(julia.matchedBy, 'cpf');
    assert.equal(julia.matchConfidence, 100);
    assert.equal(julia.baseSalaryCents, 210000);
    assert.equal(julia.overtimeCents, 43500); // 315 + 120
    assert.equal(julia.nightShiftCents, 8400);
    assert.equal(julia.dsrCents, 7150);
    assert.equal(julia.benefitsEarningsCents, 22000);
    assert.equal(julia.grossEarningsCents, 291050);
    assert.equal(julia.inssDiscountCents, 22540);
    assert.equal(julia.vtDiscountCents, 12600);
    assert.equal(julia.advancesValesDiscountCents, 30000);
    assert.equal(julia.totalDiscountsCents, 65140);
    assert.equal(julia.netCents, 225910);
    assert.equal(julia.fgtsCents, 21524);

    const leo = batch.entries[1];
    assert.equal(leo.profileId, 'uuid-leonardo');
    assert.equal(leo.absencesDiscountCents, 8667);
    assert.equal(leo.irrfDiscountCents, 2845);
  });

  it('parses a binary .xlsx workbook distinguishing Base INSS / INSS Patronal from employee INSS and hours vs BRL columns', async () => {
    const aoa = [
      ['Matrícula', 'CPF', 'Nome do Funcionário', 'Função', 'Salário Contratual', 'Qtd HE 50%', 'Valor HE 50%', 'Horas Noturnas', 'Adicional Noturno', 'Base INSS', 'INSS', 'INSS Patronal', 'Base FGTS', 'FGTS', 'Bruto', 'Total Descontos', 'Líquido a Receber'],
      ['12', '', 'KARINA SOUZA OLIVEIRA', 'Gerente', 4200.00, 12.5, 375.00, 18.0, 160.00, 4735.00, 464.41, 947.00, 4735.00, 378.80, 4735.00, 464.41, 4270.59],
      ['', 9876543210, 'Leonardo M.', 'Chapeiro', 2600.00, 8.0, 148.57, 0, 0, 2748.57, 223.05, 0, 2748.57, 219.89, 2748.57, 223.05, 2525.52]
    ];

    const ws = XLSXLib.utils.aoa_to_sheet(aoa);
    const wb = XLSXLib.utils.book_new();
    XLSXLib.utils.book_append_sheet(wb, ws, 'Folha_11_2026');
    const xlsxArray = XLSXLib.write(wb, { type: 'array', bookType: 'xlsx' });

    const batch = await parsePayrollFileInput(
      { fileName: 'Folha_Novembro_2026.xlsx', buffer: new Uint8Array(xlsxArray) },
      { collaborators: SAMPLE_COLLABORATORS }
    );

    assert.equal(batch.ok, true);
    assert.equal(batch.competence, '2026-11');
    assert.equal(batch.entries.length, 2);
    assert.equal(batch.totals.totalInssPatronalCents, 94700);
    assert.equal(batch.totals.totalInssEmployeeCents, 46441 + 22305);

    const karina = batch.entries[0];
    assert.equal(karina.profileId, 'uuid-karina');
    assert.equal(karina.matchedBy, 'accounting_code');
    assert.equal(karina.overtime50Hours, 12.5);
    assert.equal(karina.overtimeCents, 37500);
    assert.equal(karina.nightHours, 18);
    assert.equal(karina.nightShiftCents, 16000);
    assert.equal(karina.inssBaseCents, 473500);
    assert.equal(karina.inssDiscountCents, 46441);

    // CPF numérico do Excel com 10 dígitos ("9876543210") recebe zero à esquerda -> "09876543210" (100% match!)
    const leo = batch.entries[1];
    assert.equal(leo.collaboratorCpf, '09876543210');
    assert.equal(leo.profileId, 'uuid-leonardo');
    assert.equal(leo.matchedBy, 'cpf');
    assert.equal(leo.matchConfidence, 100);
  });
});

describe('hrPayrollParser — Client-Side PDF FlateDecode Extractor & Accounting Delegation', () => {
  it('extracts FlateDecode PDF streams and parses Holerites (with 2-copy dedup), GFD FGTS, and DARF 1082/0561 in a combined batch', async () => {
    const holeriteLines = [
      'BURGUER PLUS HAMBURGUERIA LTDA',
      '39.768.487/0001-92',
      'Demonstrativo de Pagamento de Salario',
      'Periodo: 01/12/2026 a 31/12/2026',
      'Codigo Nome do Funcionario',
      '005 LEONARDO MARTINS',
      '513205 CHAPEIRO 01/03/2024 1',
      '001 Salario Base 210,00 2.600,00',
      '050 Horas Extras 50% 15,00 278,57',
      '020 Adicional Noturno 20,00 99,05',
      '301 INSS Folha 243,66',
      '310 Vale Transporte 156,00',
      'Valor Liquido 2.577,96',
      'Salario Base 2.600,00',
      'F.G.T.S. do Mes 238,21',
      // Segunda via idêntica na mesma página (deve ser deduplicada!)
      'Demonstrativo de Pagamento de Salario',
      'Periodo: 01/12/2026 a 31/12/2026',
      'Codigo Nome do Funcionario',
      '005 LEONARDO MARTINS',
      '513205 CHAPEIRO 01/03/2024 1',
      '001 Salario Base 210,00 2.600,00',
      '050 Horas Extras 50% 15,00 278,57',
      '020 Adicional Noturno 20,00 99,05',
      '301 INSS Folha 243,66',
      '310 Vale Transporte 156,00',
      'Valor Liquido 2.577,96',
      'Salario Base 2.600,00',
      'F.G.T.S. do Mes 238,21'
    ];

    const gfdLines = [
      'GFD - Guia do FGTS Digital',
      'CPF/CNPJ DO EMPREGADOR',
      '39.768.487/0001-92',
      'NOME/RAZAO SOCIAL DO EMPREGADOR',
      'BURGUER PLUS HAMBURGUERIA LTDA',
      'PAGAR ESTE DOCUMENTO ATE',
      '20/01/2027',
      'VALOR A RECOLHER',
      '3.075,49',
      '3.075,49  0,00  3.075,49  0,00  0,00  12/2026  11'
    ];

    const darfLines = [
      'Documento de Arrecadacao de Receitas Federais',
      '39.768.487/0001-92 BURGUER PLUS HAMBURGUERIA LTDA',
      'PA: 12/2026',
      'Pagar este documento ate 20/01/2027',
      'Valor Total do Documento 2.450,80',
      '1082 CP SEGURADOS EMPREGADOS 2.110,30',
      '0561 IRRF RENDIMENTO DO TRABALHO 340,50'
    ];

    const holeritePdf = buildSyntheticFlatePdfBuffer(holeriteLines);
    const gfdPdf = buildSyntheticFlatePdfBuffer(gfdLines, { useTjArray: true });
    const darfPdf = buildSyntheticFlatePdfBuffer(darfLines);

    const pdfCheck = await extractTextFromPdfBuffer(holeritePdf);
    assert.equal(pdfCheck.usedFlate, true);
    assert.ok(pdfCheck.text.includes('LEONARDO MARTINS'));

    const combined = await parsePayrollBatch(
      [
        { fileName: 'Holerites_12_2026.pdf', buffer: holeritePdf },
        { fileName: 'GFD_FGTS_12_2026.pdf', buffer: gfdPdf },
        { fileName: 'DARF_12_2026.pdf', buffer: darfPdf }
      ],
      { collaborators: SAMPLE_COLLABORATORS }
    );

    assert.equal(combined.ok, true);
    assert.equal(combined.detectedFormat, 'mixed_batch');
    assert.equal(combined.competence, '2026-12');
    assert.equal(combined.cnpj, '39768487000192');
    assert.equal(combined.entries.length, 1); // 2ª via deduplicada!
    assert.equal(combined.guides.length, 2);

    const entry = combined.entries[0];
    assert.equal(entry.profileId, 'uuid-leonardo');
    assert.equal(entry.overtime50Hours, 15);
    assert.equal(entry.overtimeCents, 27857);
    assert.equal(entry.nightShiftCents, 9905);
    assert.equal(entry.vtDiscountCents, 15600);
    assert.equal(entry.inssDiscountCents, 24366);
    assert.equal(entry.fgtsCents, 23821);

    assert.equal(combined.totals.gfdFgtsCents, 307549);
    assert.equal(combined.totals.gfdDueDate, '2027-01-20');
    assert.equal(combined.totals.darfTotalCents, 245080);
    assert.equal(combined.totals.darfDueDate, '2027-01-20');
  });
});

describe('hrPayrollParser — Collaborator Matching Cascade & Confidence Scores', () => {
  it('matches in exact priority order: CPF (100) -> accountingCode (98..99) -> exact accent-free name (95) -> partial name (75..85) -> unmatched (0)', () => {
    assert.equal(normalizeCpfDigits('123.456.789-01'), '12345678901');
    assert.equal(normalizeCpfDigits('111.111.111-11'), '');
    assert.equal(detectCompetenceFromText('Folha_Dezembro_2026.xlsx'), '2026-12');

    const rawEntries = [
      // 1. CPF ganha mesmo com nome divergente
      { collaboratorName: 'JULIA C. CASADA', collaboratorCpf: '12345678901', accountingCode: '999' },
      // 2. accountingCode ('012' -> '12')
      { collaboratorName: 'K. OLIVEIRA', collaboratorCpf: null, accountingCode: '012' },
      // 3. Nome exato sem acento
      { collaboratorName: 'JULIA CONCEICAO', collaboratorCpf: null, accountingCode: null },
      // 4. Primeiro nome único ('Gabriel' no perfil vs 'GABRIEL FERREIRA LIMA' na folha)
      { collaboratorName: 'GABRIEL FERREIRA LIMA', collaboratorCpf: null, accountingCode: null },
      // 5. Desconhecido
      { collaboratorName: 'NOVO CONTRATADO EXTERNO', collaboratorCpf: '54321098765', accountingCode: '88' }
    ];

    const matched = matchParsedEntriesToCollaborators(rawEntries, SAMPLE_COLLABORATORS);

    assert.equal(matched[0].profileId, 'uuid-julinha');
    assert.equal(matched[0].matchedBy, 'cpf');
    assert.equal(matched[0].matchConfidence, 100);

    assert.equal(matched[1].profileId, 'uuid-karina');
    assert.equal(matched[1].matchedBy, 'accounting_code');
    assert.equal(matched[1].matchConfidence, 98);

    assert.equal(matched[2].profileId, 'uuid-julinha');
    assert.equal(matched[2].matchedBy, 'exact_name');
    assert.equal(matched[2].matchConfidence, 95);

    assert.equal(matched[3].profileId, 'uuid-gabriel');
    assert.equal(matched[3].matchedBy, 'partial_name');
    assert.equal(matched[3].matchConfidence, 75);

    assert.equal(matched[4].profileId, null);
    assert.equal(matched[4].matchedBy, 'unmatched');
    assert.equal(matched[4].matchConfidence, 0);
  });
});
