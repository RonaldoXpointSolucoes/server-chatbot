/**
 * Motor puro e 100% read-only para inspeção individual dos relatórios reais importados na Conferência de Caixa.
 * Regra de Ouro: Jamais muta `parsed.rows` ou `parsed.summary` e jamais mistura ajustes/reclassificações de outros arquivos.
 */

import {
  formatPosTerminalDisplay,
  normalizePosTerminalCode,
  resolvePosNicknameFromMap
} from './cashPosTerminalHelper.mjs';
import { normalizeRede12hRows } from './cashFormulaRules.mjs';

export const RAW_REPORT_TYPE_TITLES = {
  pdv_vendas: 'PDV Vendas (Recebimentos)',
  pdv_itens_vendidos: 'PDV Itens Vendidos',
  pdv_cancelamentos: 'PDV Cancelamentos',
  pdv_descontos: 'PDV Descontos',
  rel_conferencia: 'Planilha de Conferência (RelConferencia)',
  fechamento_txt: 'Fita Mov.Caixa (.txt)',
  fechamento_resumo_txt: 'Fita Fechamento & Controle Cego (.txt)',
  extrato_ofx: 'Extrato Bancário (OFX)',
  extrato_generico: 'Extrato Bancário (Planilha)',
  adquirente_rede: 'Relatório Maquininha Rede',
  adquirente_c6pay: 'Relatório Maquininha C6 Pay',
  unknown: 'Arquivo Importado'
};

const REL_CONF_CATEGORY_LABELS = {
  saldo_dinheiro: 'Saldo em Dinheiro',
  cartao: 'Crédito, Débito e Voucher (Cartão)',
  pix: 'PIX',
  pendentes: 'Pendentes / Notas a Prazo',
  credito: 'Crédito',
  debito: 'Débito',
  voucher: 'Voucher / Vale',
  ifood: 'iFood / Online',
  gastrofood: 'GastroFood Online',
  outros: 'Outros',
  total: 'TOTAL GERAL DA PLANILHA'
};

export function formatIsoDateBr(isoStr) {
  const s = String(isoStr || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return s;
}

export function formatBrlFromCents(cents) {
  const num = Number(cents || 0) / 100;
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatFileSizeLabel(bytes) {
  const b = Number(bytes || 0);
  if (!Number.isFinite(b) || b <= 0) return '';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(b / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

function formatPeriodRange(periodStart, periodEnd) {
  const start = formatIsoDateBr(periodStart);
  const end = formatIsoDateBr(periodEnd);
  if (start && end && start !== end) return `${start} a ${end}`;
  return start || end || '';
}

function buildFacetOptions(rows, extractor) {
  const counts = new Map();
  for (const r of rows) {
    const rawVal = extractor(r);
    const val = String(rawVal ?? '').trim();
    if (!val) continue;
    counts.set(val, (counts.get(val) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'))
    .map(([value, count]) => ({ value, label: value, count }));
}

function buildDistinctDates(rows) {
  const counts = new Map();
  for (const r of rows) {
    const dt = String(r?.dateStr || '').trim();
    if (!dt) continue;
    counts.set(dt, (counts.get(dt) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([value, count]) => ({
      value,
      label: formatIsoDateBr(value),
      count
    }));
}

function matchesSearchText(haystackParts, queryLower) {
  if (!queryLower) return true;
  const text = haystackParts
    .map((p) => {
      if (typeof p === 'number' && Number.isFinite(p)) {
        const br = (p / 100).toFixed(2).replace('.', ',');
        const us = (p / 100).toFixed(2);
        return `${br} ${us}`;
      }
      return String(p ?? '');
    })
    .join(' ')
    .toLowerCase();
  return text.includes(queryLower);
}

function sortTabularRows(list, sortBy, amountGetter) {
  if (!sortBy || sortBy === 'original') return list;
  const copy = [...list];
  copy.sort((a, b) => {
    if (sortBy === 'amount_desc') return amountGetter(b) - amountGetter(a);
    if (sortBy === 'amount_asc') return amountGetter(a) - amountGetter(b);
    const dateCmp = String(a?.dateStr || '').localeCompare(String(b?.dateStr || ''));
    const secA = Number(a?.secondsOfDay || 0);
    const secB = Number(b?.secondsOfDay || 0);
    if (sortBy === 'time_desc') return -dateCmp || secB - secA;
    if (sortBy === 'time_asc') return dateCmp || secA - secB;
    return 0;
  });
  return copy;
}

const DEFAULT_SORT_OPTIONS = [
  { key: 'original', label: 'Ordem Original do Arquivo' },
  { key: 'amount_desc', label: 'Maior Valor' },
  { key: 'amount_asc', label: 'Menor Valor' },
  { key: 'time_asc', label: 'Horário (Crescente)' },
  { key: 'time_desc', label: 'Horário (Decrescente)' }
];

function buildTabularPdvVendas(baseMeta, rows, opts) {
  const facets = [
    { key: 'modulo', label: 'Módulo', options: buildFacetOptions(rows, (r) => r.modulo) },
    { key: 'formaPagto', label: 'Forma Pagto', options: buildFacetOptions(rows, (r) => r.formaPagto) },
    { key: 'operador', label: 'Operador', options: buildFacetOptions(rows, (r) => r.operador) }
  ].filter((f) => f.options.length > 0);

  const filtered = rows.filter((r) => {
    if (opts.dateFilter && String(r.dateStr || '') !== opts.dateFilter) return false;
    if (opts.activeFilterFacet && opts.activeFilterValue) {
      if (opts.activeFilterFacet === 'modulo' && String(r.modulo || '').trim() !== opts.activeFilterValue) return false;
      if (opts.activeFilterFacet === 'formaPagto' && String(r.formaPagto || '').trim() !== opts.activeFilterValue) return false;
      if (opts.activeFilterFacet === 'operador' && String(r.operador || '').trim() !== opts.activeFilterValue) return false;
    }
    return matchesSearchText(
      [
        r.numero,
        r.modulo,
        r.origem,
        r.formaPagto,
        r.administradora,
        r.operador,
        r.nomeMaquina,
        r.timeStr,
        formatIsoDateBr(r.dateStr),
        Number(r.amountCents || 0),
        r.receivedCents != null ? Number(r.receivedCents) : ''
      ],
      opts.queryLower
    );
  });

  const sorted = sortTabularRows(filtered, opts.sortBy, (r) => Number(r.amountCents || 0));
  const sumAmount = sorted.reduce((acc, r) => acc + Number(r.amountCents || 0), 0);
  const sumReceived = sorted.reduce((acc, r) => acc + Number(r.receivedCents != null ? r.receivedCents : r.amountCents || 0), 0);
  const sumChange = sorted.reduce((acc, r) => acc + Number(r.changeCents || 0), 0);
  const sumHouseDisc = sorted.reduce((acc, r) => acc + Number(r.descontoCasaCents || 0), 0);

  const columns = [
    { key: 'rowIndex', label: '#', align: 'center' },
    { key: 'dateTime', label: 'Data / Hora', align: 'left' },
    { key: 'numero', label: 'Nº / Mesa', align: 'left' },
    { key: 'modulo', label: 'Módulo / Origem', align: 'left' },
    { key: 'formaPagto', label: 'Forma Pagto (Real)', align: 'left' },
    { key: 'administradora', label: 'Administradora', align: 'left' },
    { key: 'amount', label: 'Valor', align: 'right' },
    { key: 'received', label: 'Recebido', align: 'right' },
    { key: 'change', label: 'Troco', align: 'right' },
    { key: 'houseDisc', label: 'Desc. Casa', align: 'right' },
    { key: 'operador', label: 'Operador / Máquina', align: 'left' }
  ];

  const tableRows = sorted.map((r, idx) => ({
    id: `pdv_v_${r.rowIndex || idx}_${r.numero || ''}_${r.timeStr || ''}`,
    rawRowIndex: Number(r.rowIndex ?? idx + 1),
    rawRef: String(r.numero || ''),
    rawAmountCents: Number(r.amountCents || 0),
    rawTimeStr: String(r.timeStr || ''),
    tone: Number(r.amountCents || 0) === 0 ? 'warning' : 'default',
    cells: [
      { key: 'rowIndex', text: String(r.rowIndex ?? idx + 1) },
      {
        key: 'dateTime',
        text: r.timeStr || '-',
        subText: formatIsoDateBr(r.dateStr)
      },
      { key: 'numero', text: r.numero || '-' },
      {
        key: 'modulo',
        text: r.modulo || '-',
        subText: r.origem && r.origem !== r.modulo ? r.origem : ''
      },
      { key: 'formaPagto', text: r.formaPagto || '-', badgeTone: 'indigo' },
      { key: 'administradora', text: r.administradora || '-' },
      { key: 'amount', text: formatBrlFromCents(r.amountCents), amountCents: Number(r.amountCents || 0) },
      {
        key: 'received',
        text: r.receivedCents != null ? formatBrlFromCents(r.receivedCents) : 'Em branco',
        badgeTone: r.recebidoEmBranco ? 'amber' : undefined
      },
      { key: 'change', text: Number(r.changeCents || 0) > 0 ? formatBrlFromCents(r.changeCents) : '-' },
      { key: 'houseDisc', text: Number(r.descontoCasaCents || 0) > 0 ? formatBrlFromCents(r.descontoCasaCents) : '-' },
      {
        key: 'operador',
        text: r.operador || '-',
        subText: [r.nomeMaquina, r.turno ? `T${r.turno}` : ''].filter(Boolean).join(' • ')
      }
    ]
  }));

  return {
    ...baseMeta,
    kind: 'tabular',
    totalRowsCount: rows.length,
    filteredRowsCount: sorted.length,
    distinctDates: buildDistinctDates(rows),
    facets,
    sortOptions: DEFAULT_SORT_OPTIONS,
    columns,
    kpis: [
      { id: 'count', label: 'Registros Exibidos', valueText: `${sorted.length} de ${rows.length}` },
      { id: 'total_amount', label: 'Soma Coluna VALOR', amountCents: sumAmount, tone: 'emerald' },
      { id: 'total_received', label: 'Soma Coluna RECEBIDO', amountCents: sumReceived, tone: 'cyan' },
      { id: 'total_change', label: 'Soma Troco Calculado', amountCents: sumChange, tone: 'default' },
      ...(sumHouseDisc > 0
        ? [{ id: 'total_house_disc', label: 'Soma Desc. Casa', amountCents: sumHouseDisc, tone: 'amber' }]
        : [])
    ],
    tableRows
  };
}

function buildTabularPdvItensVendidos(baseMeta, rows, opts) {
  const specialOptions = [];
  const zeroCount = rows.filter((r) => !r.isAggregateRow && Number(r.totalCents || 0) === 0).length;
  const feeRemCount = rows.filter((r) => Boolean(r.feeRemovalReason || r.feeRemovalDetails)).length;
  const discCount = rows.filter((r) => Number(r.discountCents || 0) > 0).length;
  const aggCount = rows.filter((r) => Boolean(r.isAggregateRow)).length;
  if (zeroCount > 0) specialOptions.push({ value: 'zero_price', label: 'Itens R$ 0,00', count: zeroCount });
  if (feeRemCount > 0) specialOptions.push({ value: 'fee_removed', label: 'Taxa Removida', count: feeRemCount });
  if (discCount > 0) specialOptions.push({ value: 'with_discount', label: 'Com Desconto', count: discCount });
  if (aggCount > 0) specialOptions.push({ value: 'aggregate_only', label: 'Resumo Complementos', count: aggCount });

  const facets = [
    { key: 'module', label: 'Módulo', options: buildFacetOptions(rows, (r) => r.module) },
    { key: 'group', label: 'Grupo', options: buildFacetOptions(rows, (r) => r.group || r.subGroup) },
    { key: 'waiter', label: 'Garçom', options: buildFacetOptions(rows, (r) => r.waiter) },
    ...(specialOptions.length > 0 ? [{ key: 'special', label: 'Auditoria', options: specialOptions }] : [])
  ].filter((f) => f.options.length > 0);

  const filtered = rows.filter((r) => {
    if (opts.dateFilter && String(r.dateStr || '') !== opts.dateFilter) return false;
    if (opts.activeFilterFacet && opts.activeFilterValue) {
      if (opts.activeFilterFacet === 'module' && String(r.module || '').trim() !== opts.activeFilterValue) return false;
      if (opts.activeFilterFacet === 'group' && String(r.group || r.subGroup || '').trim() !== opts.activeFilterValue) return false;
      if (opts.activeFilterFacet === 'waiter' && String(r.waiter || '').trim() !== opts.activeFilterValue) return false;
      if (opts.activeFilterFacet === 'special') {
        if (opts.activeFilterValue === 'zero_price' && (r.isAggregateRow || Number(r.totalCents || 0) !== 0)) return false;
        if (opts.activeFilterValue === 'fee_removed' && !r.feeRemovalReason && !r.feeRemovalDetails) return false;
        if (opts.activeFilterValue === 'with_discount' && Number(r.discountCents || 0) <= 0) return false;
        if (opts.activeFilterValue === 'aggregate_only' && !r.isAggregateRow) return false;
      }
    }
    return matchesSearchText(
      [
        r.code,
        r.product,
        r.group,
        r.subGroup,
        r.orderNumber,
        r.module,
        r.origin,
        r.waiter,
        r.operator,
        r.machineName,
        r.feeRemovalReason,
        r.feeRemovalDetails,
        r.discountReason,
        r.timeStr,
        Number(r.totalCents || 0)
      ],
      opts.queryLower
    );
  });

  const sorted = sortTabularRows(filtered, opts.sortBy, (r) => Number(r.totalCents || 0));
  const sumQty = sorted.filter((r) => !r.isAggregateRow).reduce((acc, r) => acc + Number(r.qty || 0), 0);
  const sumTotal = sorted.reduce((acc, r) => acc + Number(r.totalCents || 0), 0);
  const sumFee = sorted.reduce((acc, r) => acc + Number(r.serviceFeeCents || 0), 0);
  const sumDisc = sorted.reduce((acc, r) => acc + Number(r.discountCents || 0), 0);

  const columns = [
    { key: 'dateTime', label: 'Data / Hora', align: 'left' },
    { key: 'orderNumber', label: 'Pedido / Módulo', align: 'left' },
    { key: 'product', label: 'Código & Produto', align: 'left' },
    { key: 'group', label: 'Grupo / Subgrupo', align: 'left' },
    { key: 'qty', label: 'Qtd', align: 'right' },
    { key: 'unit', label: 'Unitário', align: 'right' },
    { key: 'fee', label: 'Taxa Serv.', align: 'right' },
    { key: 'discount', label: 'Desconto', align: 'right' },
    { key: 'total', label: 'Total', align: 'right' },
    { key: 'staff', label: 'Garçom / Operador', align: 'left' },
    { key: 'audit', label: 'Obs. Taxa / Desconto', align: 'left' }
  ];

  const tableRows = sorted.map((r, idx) => {
    const auditNotes = [
      r.isAggregateRow ? 'Linha Resumo/Complementos da Planilha' : '',
      r.feeRemovalReason || r.feeRemovalDetails
        ? `Taxa removida: ${[r.feeRemovalReason, r.feeRemovalDetails, r.feeRemovalOperator].filter(Boolean).join(' • ')}`
        : '',
      r.discountReason || r.discountDetails
        ? `Desc.: ${[r.discountReason, r.discountDetails, r.discountOperator].filter(Boolean).join(' • ')}`
        : ''
    ]
      .filter(Boolean)
      .join(' | ');

    return {
      id: `pdv_it_${idx}_${r.code || ''}_${r.orderNumber || ''}`,
      rawRowIndex: Number(r.rowIndex ?? idx + 1),
      rawRef: String(r.orderNumber || r.code || ''),
      rawAmountCents: Number(r.totalCents || 0),
      rawTimeStr: String(r.timeStr || ''),
      tone: r.isAggregateRow ? 'muted' : Number(r.totalCents || 0) === 0 ? 'warning' : 'default',
      cells: [
        { key: 'dateTime', text: r.timeStr || '-', subText: formatIsoDateBr(r.dateStr) },
        {
          key: 'orderNumber',
          text: r.orderNumber ? `#${r.orderNumber}` : '-',
          subText: [r.module, r.origin && r.origin !== r.module ? r.origin : ''].filter(Boolean).join(' • ')
        },
        {
          key: 'product',
          text: r.product || '-',
          subText: r.code ? `Cód: ${r.code}` : ''
        },
        {
          key: 'group',
          text: r.group || '-',
          subText: r.subGroup && r.subGroup !== r.group ? r.subGroup : ''
        },
        { key: 'qty', text: r.isAggregateRow ? '-' : String(r.qty ?? 0) },
        { key: 'unit', text: r.isAggregateRow ? '-' : formatBrlFromCents(r.unitCents) },
        { key: 'fee', text: Number(r.serviceFeeCents || 0) > 0 ? formatBrlFromCents(r.serviceFeeCents) : '-' },
        { key: 'discount', text: Number(r.discountCents || 0) > 0 ? formatBrlFromCents(r.discountCents) : '-' },
        { key: 'total', text: formatBrlFromCents(r.totalCents), amountCents: Number(r.totalCents || 0) },
        {
          key: 'staff',
          text: r.waiter ? `Garçom: ${r.waiter}` : r.operator || '-',
          subText: [r.operator ? `Op: ${r.operator}` : '', r.machineName].filter(Boolean).join(' • ')
        },
        { key: 'audit', text: auditNotes || '-' }
      ]
    };
  });

  return {
    ...baseMeta,
    kind: 'tabular',
    totalRowsCount: rows.length,
    filteredRowsCount: sorted.length,
    distinctDates: buildDistinctDates(rows),
    facets,
    sortOptions: DEFAULT_SORT_OPTIONS,
    columns,
    kpis: [
      { id: 'count', label: 'Linhas Exibidas', valueText: `${sorted.length} de ${rows.length}` },
      { id: 'qty', label: 'Quantidade de Itens', valueText: String(Math.round(sumQty * 100) / 100) },
      { id: 'total_amount', label: 'Soma Coluna TOTAL', amountCents: sumTotal, tone: 'emerald' },
      { id: 'total_fee', label: 'Soma Taxa Serviço', amountCents: sumFee, tone: 'cyan' },
      ...(sumDisc > 0 ? [{ id: 'total_disc', label: 'Soma Descontos', amountCents: sumDisc, tone: 'amber' }] : [])
    ],
    tableRows
  };
}

function buildTabularPdvCancelamentos(baseMeta, rows, opts) {
  const facets = [
    { key: 'module', label: 'Módulo', options: buildFacetOptions(rows, (r) => r.module) },
    { key: 'waiter', label: 'Quem Lançou (Garçom)', options: buildFacetOptions(rows, (r) => r.waiter) },
    { key: 'operator', label: 'Operador Exclusão', options: buildFacetOptions(rows, (r) => r.operator) }
  ].filter((f) => f.options.length > 0);

  const filtered = rows.filter((r) => {
    if (opts.dateFilter && String(r.dateStr || '') !== opts.dateFilter) return false;
    if (opts.activeFilterFacet && opts.activeFilterValue) {
      if (opts.activeFilterFacet === 'module' && String(r.module || '').trim() !== opts.activeFilterValue) return false;
      if (opts.activeFilterFacet === 'waiter' && String(r.waiter || '').trim() !== opts.activeFilterValue) return false;
      if (opts.activeFilterFacet === 'operator' && String(r.operator || '').trim() !== opts.activeFilterValue) return false;
    }
    return matchesSearchText(
      [
        r.code,
        r.product,
        r.group,
        r.orderNumber,
        r.module,
        r.origin,
        r.waiter,
        r.operator,
        r.machineName,
        r.reason,
        r.reasonDetails,
        r.timeStr,
        Number(r.totalCents || 0)
      ],
      opts.queryLower
    );
  });

  const sorted = sortTabularRows(filtered, opts.sortBy, (r) => Number(r.totalCents || 0));
  const sumQty = sorted.reduce((acc, r) => acc + Number(r.qty || 0), 0);
  const sumTotal = sorted.reduce((acc, r) => acc + Number(r.totalCents || 0), 0);

  const columns = [
    { key: 'dateTime', label: 'Data / Hora', align: 'left' },
    { key: 'orderNumber', label: 'Nº / Módulo', align: 'left' },
    { key: 'product', label: 'Código & Produto', align: 'left' },
    { key: 'qty', label: 'Qtd', align: 'right' },
    { key: 'unit', label: 'Unitário', align: 'right' },
    { key: 'total', label: 'Total Cancelado', align: 'right' },
    { key: 'waiter', label: 'Garçom (Lançou)', align: 'left' },
    { key: 'operator', label: 'Operador / Máquina', align: 'left' },
    { key: 'reason', label: 'Motivo & Detalhes Originais', align: 'left' }
  ];

  const tableRows = sorted.map((r, idx) => ({
    id: `pdv_canc_${idx}_${r.code || ''}_${r.timeStr || ''}`,
    rawRowIndex: Number(r.rowIndex ?? idx + 1),
    rawRef: String(r.orderNumber || r.code || ''),
    rawAmountCents: Number(r.totalCents || 0),
    rawTimeStr: String(r.timeStr || ''),
    tone: 'danger',
    cells: [
      { key: 'dateTime', text: r.timeStr || '-', subText: formatIsoDateBr(r.dateStr) },
      {
        key: 'orderNumber',
        text: r.orderNumber ? `#${r.orderNumber}` : '-',
        subText: [r.module, r.origin && r.origin !== r.module ? r.origin : ''].filter(Boolean).join(' • ')
      },
      {
        key: 'product',
        text: r.product || '-',
        subText: [r.code ? `Cód: ${r.code}` : '', r.group].filter(Boolean).join(' • ')
      },
      { key: 'qty', text: String(r.qty ?? 1) },
      { key: 'unit', text: formatBrlFromCents(r.unitCents) },
      { key: 'total', text: formatBrlFromCents(r.totalCents), amountCents: Number(r.totalCents || 0) },
      { key: 'waiter', text: r.waiter || '-' },
      {
        key: 'operator',
        text: r.operator || '-',
        subText: [r.machineName, r.turn ? `T${r.turn}` : ''].filter(Boolean).join(' • ')
      },
      {
        key: 'reason',
        text: r.reason || '-',
        subText: r.reasonDetails || ''
      }
    ]
  }));

  return {
    ...baseMeta,
    kind: 'tabular',
    totalRowsCount: rows.length,
    filteredRowsCount: sorted.length,
    distinctDates: buildDistinctDates(rows),
    facets,
    sortOptions: DEFAULT_SORT_OPTIONS,
    columns,
    kpis: [
      { id: 'count', label: 'Cancelamentos Exibidos', valueText: `${sorted.length} de ${rows.length}` },
      { id: 'qty', label: 'Itens Cancelados', valueText: String(Math.round(sumQty * 100) / 100) },
      { id: 'total_amount', label: 'Valor Total Cancelado', amountCents: sumTotal, tone: 'rose' }
    ],
    tableRows
  };
}

function buildTabularPdvDescontos(baseMeta, rows, opts) {
  const facets = [
    { key: 'origin', label: 'Origem', options: buildFacetOptions(rows, (r) => r.origin) },
    { key: 'employee', label: 'Funcionário', options: buildFacetOptions(rows, (r) => r.employee) }
  ].filter((f) => f.options.length > 0);

  const filtered = rows.filter((r) => {
    if (opts.dateFilter && String(r.dateStr || '') !== opts.dateFilter) return false;
    if (opts.activeFilterFacet && opts.activeFilterValue) {
      if (opts.activeFilterFacet === 'origin' && String(r.origin || '').trim() !== opts.activeFilterValue) return false;
      if (opts.activeFilterFacet === 'employee' && String(r.employee || '').trim() !== opts.activeFilterValue) return false;
    }
    return matchesSearchText(
      [r.orderNumber, r.origin, r.employee, r.reason, r.details, r.timeStr, Number(r.discountCents || 0)],
      opts.queryLower
    );
  });

  const sorted = sortTabularRows(filtered, opts.sortBy, (r) => Number(r.discountCents || 0));
  const sumDisc = sorted.reduce((acc, r) => acc + Number(r.discountCents || 0), 0);

  const columns = [
    { key: 'dateTime', label: 'Data / Hora', align: 'left' },
    { key: 'orderNumber', label: 'Pedido / Origem', align: 'left' },
    { key: 'reason', label: 'Motivo', align: 'left' },
    { key: 'details', label: 'Detalhes do Motivo', align: 'left' },
    { key: 'employee', label: 'Funcionário / Turno', align: 'left' },
    { key: 'discount', label: 'Valor Desconto', align: 'right' }
  ];

  const tableRows = sorted.map((r, idx) => ({
    id: `pdv_disc_${idx}_${r.orderNumber || ''}_${r.timeStr || ''}`,
    rawRowIndex: Number(r.rowIndex ?? idx + 1),
    rawRef: String(r.orderNumber || ''),
    rawAmountCents: Number(r.discountCents || 0),
    rawTimeStr: String(r.timeStr || ''),
    tone: 'default',
    cells: [
      { key: 'dateTime', text: r.timeStr || '-', subText: formatIsoDateBr(r.dateStr) },
      { key: 'orderNumber', text: r.orderNumber ? `#${r.orderNumber}` : '-', subText: r.origin || '' },
      { key: 'reason', text: r.reason || '-' },
      { key: 'details', text: r.details || '-' },
      { key: 'employee', text: r.employee || '-', subText: r.turn ? `Turno ${r.turn}` : '' },
      { key: 'discount', text: formatBrlFromCents(r.discountCents), amountCents: Number(r.discountCents || 0) }
    ]
  }));

  return {
    ...baseMeta,
    kind: 'tabular',
    totalRowsCount: rows.length,
    filteredRowsCount: sorted.length,
    distinctDates: buildDistinctDates(rows),
    facets,
    sortOptions: DEFAULT_SORT_OPTIONS,
    columns,
    kpis: [
      { id: 'count', label: 'Descontos Exibidos', valueText: `${sorted.length} de ${rows.length}` },
      { id: 'total_amount', label: 'Soma Total de Descontos', amountCents: sumDisc, tone: 'amber' }
    ],
    tableRows
  };
}

function buildTabularAcquirer(baseMeta, rawRows, opts) {
  const rows = baseMeta.fileType === 'adquirente_rede' ? normalizeRede12hRows(rawRows) : rawRows;
  const statusOptions = [
    { value: 'approved', label: 'Aprovadas', count: rows.filter((r) => Boolean(r.isApproved)).length },
    { value: 'denied', label: 'Negadas / Canceladas', count: rows.filter((r) => !r.isApproved).length }
  ].filter((o) => o.count > 0);

  const facets = [
    ...(statusOptions.length > 0 ? [{ key: 'statusGroup', label: 'Status', options: statusOptions }] : []),
    {
      key: 'subType',
      label: 'Modalidade',
      options: buildFacetOptions(rows, (r) => String(r.subType || r.category || '').toUpperCase())
    },
    { key: 'bandeira', label: 'Bandeira', options: buildFacetOptions(rows, (r) => r.bandeira) }
  ].filter((f) => f.options.length > 0);

  const filtered = rows.filter((r) => {
    if (opts.dateFilter && String(r.dateStr || '') !== opts.dateFilter) return false;
    if (opts.activeFilterFacet && opts.activeFilterValue) {
      if (opts.activeFilterFacet === 'statusGroup') {
        if (opts.activeFilterValue === 'approved' && !r.isApproved) return false;
        if (opts.activeFilterValue === 'denied' && r.isApproved) return false;
      }
      if (
        opts.activeFilterFacet === 'subType' &&
        String(r.subType || r.category || '').toUpperCase() !== opts.activeFilterValue
      ) {
        return false;
      }
      if (opts.activeFilterFacet === 'bandeira' && String(r.bandeira || '').trim() !== opts.activeFilterValue) {
        return false;
      }
    }
    return matchesSearchText(
      [
        r.statusRaw,
        r.subType,
        r.category,
        r.bandeira,
        r.nsu,
        r.transactionId,
        r.idPdc,
        r.terminalCode,
        r.timeStr,
        formatIsoDateBr(r.dateStr),
        Number(r.amountCents || 0),
        Number(r.netCents || 0)
      ],
      opts.queryLower
    );
  });

  const sorted = sortTabularRows(filtered, opts.sortBy, (r) => Number(r.amountCents || 0));
  const approvedInView = sorted.filter((r) => Boolean(r.isApproved));
  const deniedInView = sorted.filter((r) => !r.isApproved);
  const sumGrossApproved = approvedInView.reduce((acc, r) => acc + Number(r.amountCents || 0), 0);
  const sumFeesApproved = approvedInView.reduce((acc, r) => acc + Number(r.feeCents || 0), 0);
  const sumNetApproved = approvedInView.reduce((acc, r) => acc + Number(r.netCents || 0), 0);
  const sumDeniedCents = deniedInView.reduce((acc, r) => acc + Number(r.amountCents || 0), 0);

  const columns = [
    { key: 'rowIndex', label: '#', align: 'center' },
    { key: 'dateTime', label: 'Data / Hora', align: 'left' },
    { key: 'status', label: 'Status Original', align: 'left' },
    { key: 'modality', label: 'Modalidade', align: 'left' },
    { key: 'bandeira', label: 'Bandeira', align: 'left' },
    { key: 'nsu', label: 'NSU / ID', align: 'left' },
    { key: 'terminal', label: 'Maquininha', align: 'left' },
    { key: 'gross', label: 'Valor Bruto', align: 'right' },
    { key: 'fee', label: 'Taxa MDR', align: 'right' },
    { key: 'net', label: 'Valor Líquido', align: 'right' }
  ];

  const tableRows = sorted.map((r, idx) => {
    const cleanPdc = normalizePosTerminalCode(r.idPdc || r.terminalCode || '');
    const cleanSerial = normalizePosTerminalCode(r.terminalCode || '');
    const acquirer = baseMeta.fileType === 'adquirente_rede' ? 'rede' : 'c6pay';
    const nickname = resolvePosNicknameFromMap(opts.posNicknames, cleanPdc || cleanSerial);
    const terminalDisplay =
      nickname && (cleanPdc || cleanSerial)
        ? formatPosTerminalDisplay({
            code: cleanPdc || cleanSerial,
            nickname,
            acquirer
          })
        : cleanSerial && cleanPdc && cleanSerial !== cleanPdc
          ? `${cleanSerial} • PDC ${cleanPdc}`
          : cleanPdc
            ? (acquirer === 'c6pay' ? `PDC ${cleanPdc}` : cleanPdc)
            : cleanSerial || '-';

    return {
      id: `acq_${r.rowIndex || idx}_${r.nsu || r.transactionId || ''}_${r.timeStr || ''}`,
      rawRowIndex: Number(r.rowIndex ?? idx + 1),
      rawRef: String(r.nsu || r.transactionId || ''),
      rawAmountCents: Number(r.amountCents || 0),
      rawTimeStr: String(r.timeStr || ''),
      rawOrigTimeStr: String(r.rawTimeStr || r.timeStr || ''),
      rawTerminalCode: cleanPdc || cleanSerial,
      rawAcquirer: acquirer,
      tone: r.isApproved ? 'default' : 'danger',
      cells: [
        { key: 'rowIndex', text: String(r.rowIndex ?? idx + 1) },
        {
          key: 'dateTime',
          text: r.timeStr || '-',
          subText:
            r.rede12hNormalized && r.rawTimeStr && r.rawTimeStr !== r.timeStr
              ? `${formatIsoDateBr(r.dateStr)} • CSV 12h: ${r.rawTimeStr}`
              : formatIsoDateBr(r.dateStr)
        },
        {
          key: 'status',
          text: r.statusRaw || (r.isApproved ? 'APROVADA' : 'NÃO APROVADA'),
          badgeTone: r.isApproved ? 'emerald' : 'rose'
        },
        { key: 'modality', text: String(r.subType || r.category || '-').toUpperCase() },
        { key: 'bandeira', text: r.bandeira || '-' },
        {
          key: 'nsu',
          text: r.nsu || '-',
          subText: r.transactionId || (cleanPdc ? `PDC ${cleanPdc}` : '')
        },
        {
          key: 'terminal',
          text: terminalDisplay,
          subText: nickname && cleanSerial && cleanPdc && cleanSerial !== cleanPdc ? `Série: ${cleanSerial}` : '',
          badgeTone: nickname ? 'emerald' : undefined
        },
        { key: 'gross', text: formatBrlFromCents(r.amountCents), amountCents: Number(r.amountCents || 0) },
        { key: 'fee', text: formatBrlFromCents(r.feeCents) },
        { key: 'net', text: formatBrlFromCents(r.netCents), amountCents: Number(r.netCents || 0) }
      ]
    };
  });

  return {
    ...baseMeta,
    kind: 'tabular',
    totalRowsCount: rows.length,
    filteredRowsCount: sorted.length,
    distinctDates: buildDistinctDates(rows),
    facets,
    sortOptions: DEFAULT_SORT_OPTIONS,
    columns,
    kpis: [
      { id: 'count', label: 'Transações Exibidas', valueText: `${sorted.length} de ${rows.length}` },
      { id: 'gross_approved', label: 'Bruto (Aprovadas)', amountCents: sumGrossApproved, tone: 'emerald' },
      { id: 'fees_approved', label: 'Taxas MDR', amountCents: sumFeesApproved, tone: 'amber' },
      { id: 'net_approved', label: 'Líquido (Aprovadas)', amountCents: sumNetApproved, tone: 'cyan' },
      ...(deniedInView.length > 0
        ? [
            {
              id: 'denied_total',
              label: `Negadas/Cancel. (${deniedInView.length})`,
              amountCents: sumDeniedCents,
              tone: 'rose'
            }
          ]
        : [])
    ],
    tableRows
  };
}

function buildTabularOfxOrBank(baseMeta, rows, summary, opts) {
  const natureOptions = [
    { value: 'credit', label: 'Entradas / Créditos (+)', count: rows.filter((r) => Number(r.amountCents || 0) > 0).length },
    { value: 'debit', label: 'Saídas / Débitos (-)', count: rows.filter((r) => Number(r.amountCents || 0) < 0).length }
  ].filter((o) => o.count > 0);

  const classLabel = (cls, isCredit) => {
    if (cls === 'pix_cliente') return 'PIX Cliente';
    if (cls === 'debito_saida' || !isCredit) return 'Saída / Débito';
    return cls ? `Liquidação / ${String(cls).toUpperCase()}` : 'Crédito Bancário';
  };

  const facets = [
    ...(natureOptions.length > 0 ? [{ key: 'nature', label: 'Natureza', options: natureOptions }] : []),
    {
      key: 'ofxClass',
      label: 'Tipo Lançamento',
      options: buildFacetOptions(rows, (r) => classLabel(r.ofxClass, r.isCredit ?? Number(r.amountCents || 0) > 0))
    }
  ].filter((f) => f.options.length > 0);

  const filtered = rows.filter((r) => {
    if (opts.dateFilter && String(r.dateStr || '') !== opts.dateFilter) return false;
    if (opts.activeFilterFacet && opts.activeFilterValue) {
      if (opts.activeFilterFacet === 'nature') {
        if (opts.activeFilterValue === 'credit' && Number(r.amountCents || 0) <= 0) return false;
        if (opts.activeFilterValue === 'debit' && Number(r.amountCents || 0) >= 0) return false;
      }
      if (opts.activeFilterFacet === 'ofxClass') {
        const lbl = classLabel(r.ofxClass, r.isCredit ?? Number(r.amountCents || 0) > 0);
        if (lbl !== opts.activeFilterValue) return false;
      }
    }
    return matchesSearchText(
      [
        r.memo,
        r.trnType,
        r.fitid,
        r.refnum,
        r.ofxClass,
        r.timeStr,
        formatIsoDateBr(r.dateStr),
        Math.abs(Number(r.amountCents || 0))
      ],
      opts.queryLower
    );
  });

  const sorted = sortTabularRows(filtered, opts.sortBy, (r) => Math.abs(Number(r.amountCents || 0)));
  const creditsCents = sorted
    .filter((r) => Number(r.amountCents || 0) > 0)
    .reduce((acc, r) => acc + Number(r.amountCents || 0), 0);
  const debitsCents = sorted
    .filter((r) => Number(r.amountCents || 0) < 0)
    .reduce((acc, r) => acc + Number(r.amountCents || 0), 0);
  const netBalanceCents = creditsCents + debitsCents;

  const extraChips = [...baseMeta.headerChips];
  if (summary?.bankLabel || summary?.bankName) {
    extraChips.push({
      label: 'Banco',
      value: [summary.bankLabel || summary.bankName, summary.bankCode ? `(${summary.bankCode})` : '']
        .filter(Boolean)
        .join(' ')
    });
  }
  if (summary?.acctId || summary?.acctLast4) {
    extraChips.push({
      label: 'Conta',
      value: summary.acctId ? String(summary.acctId) : `••••${summary.acctLast4}`
    });
  }
  if (summary?.dtEndTime) {
    extraChips.push({
      label: 'Corte OFX (DTEND)',
      value: String(summary.dtEndTime)
    });
  }

  const columns = [
    { key: 'dateTime', label: 'Data / Hora', align: 'left' },
    { key: 'trnType', label: 'Tipo OFX', align: 'left' },
    { key: 'class', label: 'Classificação Leitura', align: 'left' },
    { key: 'memo', label: 'Histórico / MEMO Original', align: 'left' },
    { key: 'fitid', label: 'FITID / Documento', align: 'left' },
    { key: 'amount', label: 'Valor Real', align: 'right' }
  ];

  const tableRows = sorted.map((r, idx) => {
    const amt = Number(r.amountCents || 0);
    const isCred = amt >= 0;
    const lbl = classLabel(r.ofxClass, r.isCredit ?? isCred);
    return {
      id: `ofx_${idx}_${r.fitid || r.refnum || ''}_${r.dateStr || ''}`,
      rawRowIndex: Number(r.rowIndex ?? idx + 1),
      rawRef: String(r.fitid || r.refnum || ''),
      rawAmountCents: amt,
      rawTimeStr: String(r.timeStr || ''),
      tone: isCred ? 'default' : 'muted',
      cells: [
        { key: 'dateTime', text: formatIsoDateBr(r.dateStr) || '-', subText: r.timeStr || '' },
        {
          key: 'trnType',
          text: r.trnType || (isCred ? 'CREDIT' : 'DEBIT'),
          badgeTone: isCred ? 'emerald' : 'rose'
        },
        {
          key: 'class',
          text: lbl,
          badgeTone: r.ofxClass === 'pix_cliente' ? 'cyan' : isCred ? 'indigo' : 'amber'
        },
        { key: 'memo', text: r.memo || '-' },
        { key: 'fitid', text: r.fitid || r.refnum || '-', subText: r.fitid && r.refnum ? `Ref: ${r.refnum}` : '' },
        { key: 'amount', text: formatBrlFromCents(amt), amountCents: amt }
      ]
    };
  });

  return {
    ...baseMeta,
    headerChips: extraChips,
    kind: 'tabular',
    totalRowsCount: rows.length,
    filteredRowsCount: sorted.length,
    distinctDates: buildDistinctDates(rows),
    facets,
    sortOptions: DEFAULT_SORT_OPTIONS,
    columns,
    kpis: [
      { id: 'count', label: 'Lançamentos Exibidos', valueText: `${sorted.length} de ${rows.length}` },
      { id: 'credits', label: 'Total Créditos (+)', amountCents: creditsCents, tone: 'emerald' },
      { id: 'debits', label: 'Total Débitos (-)', amountCents: debitsCents, tone: 'rose' },
      { id: 'net', label: 'Saldo Líquido Seleção', amountCents: netBalanceCents, tone: 'cyan' }
    ],
    tableRows
  };
}

function buildStructuredRelConferencia(baseMeta, summary, opts) {
  const cashBlock = summary?.cashBlock || {};
  const systemRows = summary?.systemRows || {};
  const realRows = summary?.realRows || {};

  const cashItems = [
    { label: 'Fundo de Caixa Manhã (+)', amountCents: Number(cashBlock.fundoManhaCents || 0), tone: 'emerald' },
    { label: 'Venda em Dinheiro (+)', amountCents: Number(cashBlock.vendaDinheiroCents || 0), tone: 'emerald' },
    { label: 'Fundo de Caixa Noite (+)', amountCents: Number(cashBlock.fundoNoiteCents || 0), tone: 'emerald' },
    { label: 'Outras Entradas (+)', amountCents: Number(cashBlock.outrasEntradasCents || 0), tone: 'emerald' },
    { label: 'Sangria Manhã (-)', amountCents: -Math.abs(Number(cashBlock.sangriaManhaCents || 0)), tone: 'rose' },
    { label: 'Sangria Noite (-)', amountCents: -Math.abs(Number(cashBlock.sangriaNoiteCents || 0)), tone: 'rose' },
    { label: 'Saídas / Pagamentos (-)', amountCents: -Math.abs(Number(cashBlock.saidasPagamentosCents || 0)), tone: 'rose' },
    { label: 'Outras Saídas (-)', amountCents: -Math.abs(Number(cashBlock.outrasSaidasCents || 0)), tone: 'rose' }
  ].filter((it) => matchesSearchText([it.label, it.amountCents], opts.queryLower));

  const allKeys = Array.from(new Set([...Object.keys(systemRows), ...Object.keys(realRows)]));
  const nonTotalKeys = allKeys.filter((k) => k !== 'total');
  const orderedKeys = [...nonTotalKeys, ...(allKeys.includes('total') ? ['total'] : [])];

  const comparisonRows = orderedKeys
    .map((key) => {
      const sys = Number(systemRows[key] || 0);
      const real = Number(realRows[key] || 0);
      const diff = real - sys;
      const label = REL_CONF_CATEGORY_LABELS[key] || key.replace(/_/g, ' ').toUpperCase();
      return {
        key,
        label,
        systemCents: sys,
        realCents: real,
        diffCents: diff,
        isTotal: key === 'total'
      };
    })
    .filter((r) => matchesSearchText([r.label, r.key, r.systemCents, r.realCents, r.diffCents], opts.queryLower));

  const sysTotal = Number(systemRows.total ?? nonTotalKeys.reduce((acc, k) => acc + Number(systemRows[k] || 0), 0));
  const realTotal = Number(realRows.total ?? nonTotalKeys.reduce((acc, k) => acc + Number(realRows[k] || 0), 0));

  return {
    ...baseMeta,
    headerChips: [
      ...baseMeta.headerChips,
      ...(summary?.headerLabel ? [{ label: 'Cabeçalho da Planilha', value: String(summary.headerLabel) }] : [])
    ],
    kind: 'structured',
    kpis: [
      { id: 'sys_total', label: 'Total Coluna SISTEMA', amountCents: sysTotal, tone: 'indigo' },
      { id: 'real_total', label: 'Total Coluna REAL (Planilha)', amountCents: realTotal, tone: 'emerald' },
      { id: 'diff_total', label: 'Diferença na Planilha', amountCents: realTotal - sysTotal, tone: realTotal - sysTotal === 0 ? 'emerald' : 'amber' }
    ],
    sections: [
      {
        id: 'rel_comparison',
        title: 'Quadro Comparativo da Planilha (SISTEMA × REAL)',
        subtitle: 'Valores exatos lidos das colunas SISTEMA e REAL da planilha_conferencia.xlsx',
        type: 'comparison_table',
        headers: ['Forma / Linha da Planilha', 'Coluna SISTEMA', 'Coluna REAL', 'Diferença (REAL - SISTEMA)'],
        comparisonRows
      },
      {
        id: 'rel_cash_block',
        title: 'Bloco Movimento em Espécie (Entrada & Saídas Dinheiro)',
        subtitle: 'Composição física da gaveta registrada na planilha original',
        type: 'kv_list',
        items: cashItems
      }
    ]
  };
}

function buildStructuredFechamentoResumoTxt(baseMeta, summary, opts) {
  const chips = [...baseMeta.headerChips];
  if (summary?.storeName) chips.push({ label: 'Loja', value: String(summary.storeName) });
  if (summary?.operatorName) chips.push({ label: 'Operador', value: String(summary.operatorName) });
  if (summary?.turnLabel) chips.push({ label: 'Turno', value: String(summary.turnLabel) });
  if (summary?.machineName) chips.push({ label: 'Máquina', value: String(summary.machineName) });
  if (summary?.startTime || summary?.endTime) {
    chips.push({
      label: 'Movimento',
      value: [summary.startTime, summary.endTime].filter(Boolean).join(' até ')
    });
  }

  const cascadeItems = [
    { label: '1/2. Faturamento Bruto', amountCents: Number(summary?.faturamentoBrutoCents || 0), tone: 'default' },
    { label: '(-) Descontos 10%', amountCents: -Math.abs(Number(summary?.descontosCents || 0)), tone: 'amber' },
    { label: '(-) Vendas Pendentes', amountCents: -Math.abs(Number(summary?.pendentesCents || 0)), tone: 'amber' },
    { label: '(-) Consumo Interno', amountCents: -Math.abs(Number(summary?.consumoInternoCents || 0)), tone: 'amber' },
    ...(Number(summary?.consumoInternoCustoCents || 0) > 0
      ? [{ label: 'Obs.: Custo Consumo Interno (CMV)', amountCents: Number(summary.consumoInternoCustoCents), tone: 'muted' }]
      : []),
    { label: '3. Faturamento Líquido', amountCents: Number(summary?.faturamentoLiquidoCents || 0), tone: 'cyan', isTotal: true },
    { label: '(+) Suprimento de Caixa', amountCents: Number(summary?.suprimentoCaixaCents || 0), tone: 'emerald' },
    { label: '4. Receita', amountCents: Number(summary?.receitaCents || 0), tone: 'indigo', isTotal: true },
    { label: '(-) 5. Pagamento a Fornecedores', amountCents: -Math.abs(Number(summary?.pagamentoFornecedoresCents || 0)), tone: 'rose' },
    { label: 'Saldo Final da Fita', amountCents: Number(summary?.saldoFinalCents || 0), tone: 'emerald', isTotal: true }
  ].filter((it) => matchesSearchText([it.label, it.amountCents], opts.queryLower));

  const controleRaw = Array.isArray(summary?.controleRows) ? summary.controleRows : [];
  const controleComparison = [
    ...controleRaw.map((r, i) => ({
      key: `ctrl_${i}_${r.method}`,
      label: String(r.method || '-'),
      systemCents: Number(r.sistemaCents || 0),
      realCents: Number(r.informadoCents || 0),
      diffCents: Number(r.diffCents != null ? r.diffCents : Number(r.informadoCents || 0) - Number(r.sistemaCents || 0)),
      isTotal: false
    })),
    ...(summary?.controleTotalRow
      ? [
          {
            key: 'ctrl_total',
            label: 'TOTAL CONTROLE',
            systemCents: Number(summary.controleTotalRow.sistemaCents || 0),
            realCents: Number(summary.controleTotalRow.informadoCents || 0),
            diffCents: Number(summary.controleTotalRow.diffCents || 0),
            isTotal: true
          }
        ]
      : [])
  ].filter((r) => matchesSearchText([r.label, r.systemCents, r.realCents, r.diffCents], opts.queryLower));

  const sections = [
    {
      id: 'cego_cascade',
      title: 'Cascata Financeira do Turno (Itens 1 a 5)',
      subtitle: 'Valores exatos impressos no cabeçalho da Fita de Fechamento & Controle',
      type: 'kv_list',
      items: cascadeItems
    },
    {
      id: 'cego_controle',
      title: 'Quadro CONTROLE (Sistema × Informado × Diferença)',
      subtitle: 'Conferência cega digitada pelo operador no encerramento do caixa',
      type: 'comparison_table',
      headers: ['Forma Pagto (F.PAGTO)', 'SISTEMA', 'INFORMADO', 'DIFERENÇA'],
      comparisonRows: controleComparison
    }
  ];

  const discounts = (Array.isArray(summary?.caixaDescontos) ? summary.caixaDescontos : []).filter((d) =>
    matchesSearchText([d.pedido, d.mod, d.hora, d.discountCents], opts.queryLower)
  );
  if (discounts.length > 0) {
    sections.push({
      id: 'cego_descontos',
      title: `Caixa / Descontos (${discounts.length})`,
      type: 'mini_table',
      columns: [
        { key: 'pedido', label: 'Pedido', align: 'left' },
        { key: 'mod', label: 'Módulo / Mesa', align: 'left' },
        { key: 'hora', label: 'Hora', align: 'left' },
        { key: 'discount', label: 'Desconto', align: 'right' }
      ],
      rows: discounts.map((d, i) => ({
        id: `cd_${i}`,
        cells: [
          { key: 'pedido', text: String(d.pedido || '-') },
          { key: 'mod', text: String(d.mod || '-') },
          { key: 'hora', text: String(d.hora || '-') },
          { key: 'discount', text: formatBrlFromCents(d.discountCents), amountCents: Number(d.discountCents || 0) }
        ]
      }))
    });
  }

  const mesasTransf = (Array.isArray(summary?.mesasTransferidas) ? summary.mesasTransferidas : []).filter((m) =>
    matchesSearchText([typeof m === 'string' ? m : m.rawText, m?.table, m?.orderNumber], opts.queryLower)
  );
  if (mesasTransf.length > 0) {
    sections.push({
      id: 'cego_mesas',
      title: `Mesas Transferidas / Reabertas (${mesasTransf.length})`,
      type: 'mini_table',
      columns: [{ key: 'raw', label: 'Registro Original na Fita', align: 'left' }],
      rows: mesasTransf.map((m, i) => ({
        id: `mt_${i}`,
        cells: [{ key: 'raw', text: typeof m === 'string' ? m : String(m?.rawText || '-') }]
      }))
    });
  }

  const cancRows = (Array.isArray(summary?.cancelledRows) ? summary.cancelledRows : []).filter((c) =>
    matchesSearchText([c.orderNumber, c.mod, c.timeStr, c.rawText, c.amountCents], opts.queryLower)
  );
  if (cancRows.length > 0) {
    sections.push({
      id: 'cego_cancelamentos',
      title: `Cancelamentos na Fita (${cancRows.length})`,
      type: 'mini_table',
      columns: [
        { key: 'order', label: 'Pedido / Mód.', align: 'left' },
        { key: 'hora', label: 'Hora', align: 'left' },
        { key: 'raw', label: 'Linha Original', align: 'left' },
        { key: 'amt', label: 'Valor', align: 'right' }
      ],
      rows: cancRows.map((c, i) => ({
        id: `cc_${i}`,
        cells: [
          { key: 'order', text: [c.orderNumber, c.mod].filter(Boolean).join(' • ') || '-' },
          { key: 'hora', text: c.timeStr || '-' },
          { key: 'raw', text: c.rawText || '-' },
          { key: 'amt', text: formatBrlFromCents(c.amountCents), amountCents: Number(c.amountCents || 0) }
        ]
      }))
    });
  }

  return {
    ...baseMeta,
    headerChips: chips,
    kind: 'structured',
    kpis: [
      { id: 'bruto', label: 'Faturamento Bruto', amountCents: Number(summary?.faturamentoBrutoCents || 0), tone: 'indigo' },
      { id: 'liquido', label: 'Faturamento Líquido', amountCents: Number(summary?.faturamentoLiquidoCents || 0), tone: 'cyan' },
      { id: 'saldo', label: 'Saldo Final da Fita', amountCents: Number(summary?.saldoFinalCents || 0), tone: 'emerald' },
      ...(summary?.controleTotalRow
        ? [
            {
              id: 'ctrl_diff',
              label: 'Diferença CONTROLE',
              amountCents: Number(summary.controleTotalRow.diffCents || 0),
              tone: Number(summary.controleTotalRow.diffCents || 0) === 0 ? 'emerald' : 'rose'
            }
          ]
        : [])
    ],
    sections
  };
}

function buildStructuredFechamentoMovTxt(baseMeta, summary, opts) {
  const chips = [...baseMeta.headerChips];
  if (summary?.storeName) chips.push({ label: 'Loja', value: String(summary.storeName) });
  if (summary?.operatorName) chips.push({ label: 'Operador', value: String(summary.operatorName) });
  if (summary?.startTime || summary?.endTime) {
    chips.push({
      label: 'Janela da Fita',
      value: [summary.startTime, summary.endTime].filter(Boolean).join(' até ')
    });
  }

  const sections = [];

  const movBreakdown = (Array.isArray(summary?.movPaymentBreakdown) ? summary.movPaymentBreakdown : []).filter((m) =>
    matchesSearchText([m.label, m.amountCents], opts.queryLower)
  );
  sections.push({
    id: 'mov_pagamentos',
    title: 'Mov.Caixa — Vendas por Forma de Pagamento',
    subtitle: 'Bloco principal de faturamento por modalidade impresso na fita',
    type: 'kv_list',
    items: [
      ...movBreakdown.map((m) => ({
        label: String(m.label || '-'),
        amountCents: Number(m.amountCents || 0),
        tone: 'default'
      })),
      {
        label: 'VENDAS NO GERAL',
        amountCents: Number(summary?.vendasNoGeralCents || 0),
        tone: 'emerald',
        isTotal: true
      }
    ]
  });

  const outrosItems = [
    { label: 'Consumo Interno', amountCents: Number(summary?.consumoInternoCents || 0) },
    { label: 'Taxa Entrega Delivery', amountCents: Number(summary?.taxaEntregaCents || 0) },
    { label: 'Nota Pendente', amountCents: Number(summary?.notaPendenteCents || 0) },
    { label: 'Desconto 10%', amountCents: Number(summary?.descontosCents || 0) },
    { label: 'Taxa S. Casa', amountCents: Number(summary?.taxaCasaCents || 0) },
    { label: 'Quantidade Pessoas Mesa', valueText: String(summary?.guestCount || 0) },
    { label: 'Ticket Médio Mesas / Pessoas', amountCents: Number(summary?.mesaAvgTicketPerGuestCents || 0) },
    {
      label: `Cupons Fiscais Emitidos (${Number(summary?.cuponsQtd || 0)})`,
      amountCents: Number(summary?.cuponsCents || 0)
    }
  ].filter((it) => matchesSearchText([it.label, it.amountCents, it.valueText], opts.queryLower));

  sections.push({
    id: 'mov_outros_totais',
    title: 'Outros Totais & Cupons Fiscais',
    type: 'kv_list',
    items: outrosItems
  });

  const entradas = (Array.isArray(summary?.entradasBreakdown) ? summary.entradasBreakdown : []).filter((e) =>
    matchesSearchText([e.label, e.amountCents], opts.queryLower)
  );
  const saidas = (Array.isArray(summary?.saidasDetalhadas) ? summary.saidasDetalhadas : []).filter((s) =>
    matchesSearchText([s.label, s.detailNote, s.amountCents], opts.queryLower)
  );

  sections.push({
    id: 'mov_entradas_saidas',
    title: 'Entradas no Total, Saídas / Sangrias & Saldo Dinheiro',
    type: 'kv_list',
    items: [
      ...entradas.map((e) => ({ label: `(+) ${e.label}`, amountCents: Number(e.amountCents || 0), tone: 'emerald' })),
      ...(Number(summary?.entradasTotalCents || 0) > 0
        ? [{ label: 'TOTAL GERAL ENTRADAS', amountCents: Number(summary.entradasTotalCents), tone: 'cyan', isTotal: true }]
        : []),
      ...saidas.map((s) => ({
        label: `(-) ${s.label}`,
        amountCents: -Math.abs(Number(s.amountCents || 0)),
        tone: s.isSangria ? 'indigo' : 'rose'
      })),
      { label: 'TOTAL GERAL SAÍDAS', amountCents: -Math.abs(Number(summary?.saidasTotalCents || 0)), tone: 'rose', isTotal: true },
      ...(Number(summary?.resumoGeralCents || 0) !== 0
        ? [{ label: 'RESUMO: GERAL', amountCents: Number(summary.resumoGeralCents), tone: 'cyan', isTotal: true }]
        : []),
      { label: 'SALDO DINHEIRO (FITA)', amountCents: Number(summary?.saldoDinheiroCents || 0), tone: 'amber', isTotal: true }
    ]
  });

  const modules = (Array.isArray(summary?.moduleTotals) ? summary.moduleTotals : []).filter((m) =>
    matchesSearchText([m.module, m.qty, m.amountCents], opts.queryLower)
  );
  if (modules.length > 0) {
    sections.push({
      id: 'mov_modulos',
      title: `Totais por Módulo (${modules.length})`,
      type: 'mini_table',
      columns: [
        { key: 'module', label: 'Módulo', align: 'left' },
        { key: 'qty', label: 'Qtd', align: 'right' },
        { key: 'amount', label: 'Valor R$', align: 'right' }
      ],
      rows: modules.map((m, i) => ({
        id: `mod_${i}`,
        cells: [
          { key: 'module', text: String(m.module || '-') },
          { key: 'qty', text: String(m.qty ?? 0) },
          { key: 'amount', text: formatBrlFromCents(m.amountCents), amountCents: Number(m.amountCents || 0) }
        ]
      }))
    });
  }

  const waiters = (Array.isArray(summary?.waiterSummary) ? summary.waiterSummary : []).filter((w) =>
    matchesSearchText([w.waiter, w.salesCents, w.discountCents, w.commissionCents], opts.queryLower)
  );
  if (waiters.length > 0) {
    sections.push({
      id: 'mov_garcons',
      title: `Garçons — Atendimento, Descontos e Comissão (${waiters.length})`,
      type: 'mini_table',
      columns: [
        { key: 'waiter', label: 'Garçom', align: 'left' },
        { key: 'sales', label: 'Atend. R$', align: 'right' },
        { key: 'disc', label: 'Desc. R$', align: 'right' },
        { key: 'comm', label: 'Comi. R$', align: 'right' }
      ],
      rows: waiters.map((w, i) => ({
        id: `wt_${i}`,
        cells: [
          { key: 'waiter', text: String(w.waiter || '-') },
          { key: 'sales', text: formatBrlFromCents(w.salesCents), amountCents: Number(w.salesCents || 0) },
          { key: 'disc', text: formatBrlFromCents(w.discountCents) },
          { key: 'comm', text: formatBrlFromCents(w.commissionCents) }
        ]
      }))
    });
  }

  const groups = (Array.isArray(summary?.groupTotals) ? summary.groupTotals : []).filter((g) =>
    matchesSearchText([g.name, g.qty, g.amountCents], opts.queryLower)
  );
  if (groups.length > 0) {
    sections.push({
      id: 'mov_grupos',
      title: `Impressão Individual Grupos (${groups.length})`,
      type: 'mini_table',
      columns: [
        { key: 'name', label: 'Grupo', align: 'left' },
        { key: 'qty', label: 'Qtd.', align: 'right' },
        { key: 'amount', label: 'Valor R$', align: 'right' }
      ],
      rows: groups.map((g, i) => ({
        id: `grp_${i}`,
        cells: [
          { key: 'name', text: String(g.name || '-') },
          { key: 'qty', text: String(g.qty ?? 0) },
          { key: 'amount', text: formatBrlFromCents(g.amountCents), amountCents: Number(g.amountCents || 0) }
        ]
      }))
    });
  }

  const debtors = (Array.isArray(summary?.pendingDebtors) ? summary.pendingDebtors : []).filter((d) =>
    matchesSearchText([d.debtor, d.amountCents], opts.queryLower)
  );
  const recPend = (Array.isArray(summary?.receivedPendingPayments) ? summary.receivedPendingPayments : []).filter((d) =>
    matchesSearchText([d.debtor, d.method, d.amountCents], opts.queryLower)
  );
  if (debtors.length > 0 || recPend.length > 0) {
    sections.push({
      id: 'mov_pendentes',
      title: `Vendas Pendentes (${debtors.length}) & Recebimento de Pendências (${recPend.length})`,
      type: 'mini_table',
      columns: [
        { key: 'type', label: 'Bloco na Fita', align: 'left' },
        { key: 'debtor', label: 'Cliente / Colaborador', align: 'left' },
        { key: 'method', label: 'Forma', align: 'left' },
        { key: 'amount', label: 'Valor R$', align: 'right' }
      ],
      rows: [
        ...debtors.map((d, i) => ({
          id: `deb_${i}`,
          cells: [
            { key: 'type', text: 'VENDA PENDENTE' },
            { key: 'debtor', text: String(d.debtor || '-') },
            { key: 'method', text: 'NOTA PENDENTE' },
            { key: 'amount', text: formatBrlFromCents(d.amountCents), amountCents: Number(d.amountCents || 0) }
          ]
        })),
        ...recPend.map((r, i) => ({
          id: `rp_${i}`,
          cells: [
            { key: 'type', text: 'RECEB. PENDÊNCIA' },
            { key: 'debtor', text: String(r.debtor || '-') },
            { key: 'method', text: String(r.method || '-') },
            { key: 'amount', text: formatBrlFromCents(r.amountCents), amountCents: Number(r.amountCents || 0) }
          ]
        }))
      ]
    });
  }

  const soldProducts = (Array.isArray(summary?.soldProducts) ? summary.soldProducts : []).filter((p) =>
    matchesSearchText([p.name, p.qty, p.totalCents], opts.queryLower)
  );
  if (soldProducts.length > 0) {
    const prodRows = soldProducts.map((p, i) => ({
      id: `sp_${i}`,
      cells: [
        { key: 'name', text: String(p.name || '-') },
        { key: 'qty', text: String(p.qty ?? 0) },
        { key: 'total', text: formatBrlFromCents(p.totalCents), amountCents: Number(p.totalCents || 0) }
      ]
    }));
    if (Number(summary?.soldProductsComplementsCents || 0) > 0 && !opts.queryLower) {
      prodRows.push({
        id: 'sp_comp',
        cells: [
          { key: 'name', text: 'COMPLEMENTOS ---------->' },
          { key: 'qty', text: '-' },
          {
            key: 'total',
            text: formatBrlFromCents(summary.soldProductsComplementsCents),
            amountCents: Number(summary.soldProductsComplementsCents)
          }
        ]
      });
    }
    sections.push({
      id: 'mov_produtos_vendidos',
      title: `Produtos Vendidos na Fita (${soldProducts.length})`,
      subtitle:
        Number(summary?.soldProductsTotalCents || 0) > 0
          ? `Total Quant: ${summary.soldProductsTotalQty || 0} • Total Preço: ${formatBrlFromCents(summary.soldProductsTotalCents)}`
          : undefined,
      type: 'mini_table',
      columns: [
        { key: 'name', label: 'Descrição', align: 'left' },
        { key: 'qty', label: 'Qtd.', align: 'right' },
        { key: 'total', label: 'Total R$', align: 'right' }
      ],
      rows: prodRows
    });
  }

  return {
    ...baseMeta,
    headerChips: chips,
    kind: 'structured',
    kpis: [
      { id: 'vendas_geral', label: 'Vendas no Geral', amountCents: Number(summary?.vendasNoGeralCents || 0), tone: 'emerald' },
      { id: 'entradas_total', label: 'Entradas no Total', amountCents: Number(summary?.entradasTotalCents || 0), tone: 'cyan' },
      { id: 'saidas_total', label: 'Saídas / Sangrias', amountCents: Number(summary?.saidasTotalCents || 0), tone: 'rose' },
      { id: 'sangria', label: 'Sangria Lida', amountCents: Number(summary?.sangriaCents || 0), tone: 'indigo' }
    ],
    sections
  };
}

export function buildRawReportViewModel(fileItem = {}, options = {}) {
  const parsed = fileItem?.parsed || fileItem || {};
  const fileType = String(parsed?.fileType || 'unknown');
  const fileName = String(fileItem?.fileName || parsed?.fileName || 'relatorio');
  const rows = Array.isArray(parsed?.rows) ? parsed.rows : [];
  const summary = parsed?.summary && typeof parsed.summary === 'object' ? parsed.summary : {};
  const rawText = String(fileItem?.textContent || summary?.rawText || '');
  const periodLabel = formatPeriodRange(parsed?.periodStart, parsed?.periodEnd);
  const fileSizeLabel = formatFileSizeLabel(fileItem?.fileSizeBytes || parsed?.fileSizeBytes || 0);

  const opts = {
    queryLower: String(options?.searchQuery || '').trim().toLowerCase(),
    dateFilter: String(options?.dateFilter || '').trim(),
    activeFilterFacet: String(options?.activeFilterFacet || '').trim(),
    activeFilterValue: String(options?.activeFilterValue || '').trim(),
    sortBy: String(options?.sortBy || 'original').trim(),
    posNicknames: options?.posNicknames && typeof options.posNicknames === 'object' ? options.posNicknames : {}
  };

  const headerChips = [];
  if (periodLabel) headerChips.push({ label: 'Período no Arquivo', value: periodLabel });
  if (fileSizeLabel) headerChips.push({ label: 'Tamanho', value: fileSizeLabel });
  if (summary?.originalPeriodStart && summary?.originalPeriodEnd) {
    const origRange = formatPeriodRange(summary.originalPeriodStart, summary.originalPeriodEnd);
    if (origRange && origRange !== periodLabel) {
      headerChips.push({ label: 'Janela Bruta Original', value: origRange });
    }
  }

  const baseMeta = {
    fileName,
    fileType,
    reportTitle: RAW_REPORT_TYPE_TITLES[fileType] || RAW_REPORT_TYPE_TITLES.unknown,
    periodLabel,
    fileSizeLabel,
    rawText,
    warnings: Array.isArray(parsed?.warnings) ? parsed.warnings : [],
    headerChips
  };

  if (fileType === 'pdv_vendas') {
    return buildTabularPdvVendas(baseMeta, rows, opts);
  }
  if (fileType === 'pdv_itens_vendidos') {
    return buildTabularPdvItensVendidos(baseMeta, rows, opts);
  }
  if (fileType === 'pdv_cancelamentos') {
    return buildTabularPdvCancelamentos(baseMeta, rows, opts);
  }
  if (fileType === 'pdv_descontos') {
    return buildTabularPdvDescontos(baseMeta, rows, opts);
  }
  if (fileType === 'adquirente_c6pay' || fileType === 'adquirente_rede') {
    return buildTabularAcquirer(baseMeta, rows, opts);
  }
  if (fileType === 'extrato_ofx' || fileType === 'extrato_generico') {
    return buildTabularOfxOrBank(baseMeta, rows, summary, opts);
  }
  if (fileType === 'rel_conferencia') {
    return buildStructuredRelConferencia(baseMeta, summary, opts);
  }
  if (fileType === 'fechamento_resumo_txt') {
    return buildStructuredFechamentoResumoTxt(baseMeta, summary, opts);
  }
  if (fileType === 'fechamento_txt') {
    return buildStructuredFechamentoMovTxt(baseMeta, summary, opts);
  }

  return {
    ...baseMeta,
    kind: 'structured',
    kpis: [{ id: 'count', label: 'Registros Lidos', valueText: String(rows.length) }],
    sections: []
  };
}

/**
 * Verifica de forma determinística se uma linha tabular do relatório real corresponde
 * ao lançamento apontado pelo botão "Ver no Relatório" (priorizando nº linha + valor exato).
 */
export function isRawReportRowHighlighted(tableRow, highlightTarget) {
  if (!tableRow || !highlightTarget) return false;
  const rowAmt = Math.round(Number(tableRow.rawAmountCents ?? 0));
  const targetAmt = Math.round(Number(highlightTarget.amountCents ?? 0));
  const sameAmount = Math.abs(rowAmt - targetAmt) <= 1;

  const targetRowIdx = Number(highlightTarget.sourceRowIndex || 0);
  const rowIdx = Number(tableRow.rawRowIndex || 0);
  if (targetRowIdx > 0 && rowIdx > 0 && targetRowIdx === rowIdx && sameAmount) {
    return true;
  }

  const targetRef = String(highlightTarget.nsu || highlightTarget.referenceCode || '').trim();
  const rowRef = String(tableRow.rawRef || '').trim();
  if (targetRef && targetRef !== '-' && rowRef && rowRef === targetRef && sameAmount) {
    return true;
  }

  const targetTime = String(highlightTarget.timeStr || '').trim();
  const rowTime = String(tableRow.rawTimeStr || '').trim();
  const rowOrigTime = String(tableRow.rawOrigTimeStr || '').trim();
  if (sameAmount && targetTime && ((rowTime && targetTime === rowTime) || (rowOrigTime && targetTime === rowOrigTime))) {
    return true;
  }

  return false;
}
