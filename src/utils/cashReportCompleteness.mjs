/**
 * Catálogo oficial e validador adaptativo de completude dos relatórios recomendados
 * para conciliação SaaS multi-tenant: DataDivas + Banco(s)/Maquininhas ativos por empresa.
 */

import {
  extractBankMetaFromParsedFile,
  normalizeRoutineProfile
} from './cashCompanyRoutineHelper.mjs';
import { normalizePdvPayment } from './cashFormulaRules.mjs';

export const DATADIVAS_REPORT_SPECS = Object.freeze([
  {
    fileType: 'pdv_vendas',
    label: 'PlanilhaRecebimento (Pagamentos PDV)',
    shortLabel: 'Recebimentos',
    priority: 'essential',
    hint: 'Pagamentos recebidos por pedido, forma de pagamento, operador e turno'
  },
  {
    fileType: 'pdv_itens_vendidos',
    label: 'Itens Vendidos (Consumo Detalhado)',
    shortLabel: 'Itens Vendidos',
    priority: 'detail',
    hint: 'Produtos por comanda/mesa, garçom, taxa 10% e remoções de taxa'
  },
  {
    fileType: 'pdv_cancelamentos',
    label: 'Cancelamentos Detalhados',
    shortLabel: 'Cancelamentos',
    priority: 'audit',
    hint: 'Produtos cancelados com mesa, operador, motivo e justificativa'
  },
  {
    fileType: 'pdv_descontos',
    label: 'Descontos & Motivos Detalhados',
    shortLabel: 'Descontos',
    priority: 'audit',
    hint: 'Descontos aplicados, funcionário autorizador e origem'
  },
  {
    fileType: 'rel_conferencia',
    label: 'RelConferencia (Espelho de Caixa)',
    shortLabel: 'RelConferencia',
    priority: 'essential',
    hint: 'Quadro consolidado Sistema x Real e bloco de entradas/saídas em dinheiro'
  },
  {
    fileType: 'fechamento_txt',
    label: 'Fita Movimento de Caixa (.txt)',
    shortLabel: 'Mov.Caixa (.txt)',
    priority: 'essential',
    hint: 'Suprimento/fundo de caixa, sangrias, saídas e notas pendentes nominais'
  },
  {
    fileType: 'fechamento_resumo_txt',
    label: 'Fita Fechamento & Controle (.txt)',
    shortLabel: 'Fechamento (.txt)',
    priority: 'audit',
    hint: 'Faturamento líquido, descontos por pedido, CMV consumo interno e mesas reabertas'
  }
]);

export const BANK_REPORT_SPECS = Object.freeze([
  {
    fileType: 'extrato_ofx',
    acceptedTypes: ['extrato_ofx', 'extrato_generico'],
    label: 'Extrato Bancário (OFX / Planilha)',
    shortLabel: 'Extrato Banco (OFX)',
    priority: 'essential',
    hint: 'Pix recebidos em conta corrente (C6 Bank / Itaú)'
  },
  {
    fileType: 'adquirente_rede',
    acceptedTypes: ['adquirente_rede'],
    label: 'Maquininha Rede',
    shortLabel: 'Rede',
    priority: 'essential',
    hint: 'Vendas crédito, débito, voucher e Pix na adquirente Rede'
  },
  {
    fileType: 'adquirente_c6pay',
    acceptedTypes: ['adquirente_c6pay'],
    label: 'Maquininha C6 Pay',
    shortLabel: 'C6 Pay',
    priority: 'essential',
    hint: 'Relatorio-Vendas-C6Pay_Detalhado com taxas MDR e pós-corte'
  }
]);

function buildBankItemFromRoutine(bankEntry, present) {
  const bankLabel = bankEntry.bankLabel || bankEntry.bankKey;
  return {
    fileType: 'extrato_ofx',
    acceptedTypes: ['extrato_ofx', 'extrato_generico'],
    bankKey: bankEntry.bankKey,
    bankCode: bankEntry.bankCode || '',
    bankLabel,
    acctLast4: bankEntry.acctLast4 || '',
    label: `Extrato ${bankLabel} (OFX)`,
    shortLabel: `${bankLabel} (OFX)`,
    priority: 'essential',
    hint: bankEntry.acctLast4
      ? `Extrato bancário conta ••••${bankEntry.acctLast4} — Pix recebidos em conta corrente`
      : 'Extrato bancário (OFX / planilha) — Pix recebidos em conta corrente',
    present: Boolean(present),
    isLearnedBank: true,
    isHabitual: bankEntry.enabled !== false,
    seenCount: Number(bankEntry.seenCount || 0),
    lastSeenDate: bankEntry.lastSeenDate || '',
    enabled: bankEntry.enabled !== false
  };
}

const OPTIONAL_AUDIT_SYSTEM_TYPES = new Set([
  'fechamento_txt',
  'pdv_itens_vendidos',
  'pdv_cancelamentos',
  'pdv_descontos'
]);

function inspectUploadedFinancialSignals(parsedFiles = []) {
  let hasPdvCardSales = false;
  let hasPdvPixSales = false;
  let hasPosPixCoverage = false;

  for (const item of parsedFiles || []) {
    const parsed = item?.parsed || item;
    if (!parsed || parsed.status !== 'ok' || !parsed.fileType) continue;

    if (parsed.fileType === 'pdv_vendas') {
      for (const row of parsed.rows || []) {
        const amt = Number(row?.amountCents || 0);
        if (amt <= 0) continue;
        let cat = row?.category || 'outros';
        if (cat === 'outros' && row?.subType !== 'consumo_interno' && row?.subType !== 'sem_bandeira') {
          const healed = normalizePdvPayment(row?.formaPagto || '', row?.administradora || '');
          if (healed.category && healed.category !== 'outros') cat = healed.category;
        }
        if (cat === 'cartao' || cat === 'ticket') hasPdvCardSales = true;
        else if (cat === 'pix') hasPdvPixSales = true;
      }
    } else if (parsed.fileType === 'rel_conferencia') {
      const sysRows = parsed.summary?.systemRows || {};
      if (Number(sysRows.cartao || 0) > 0 || Number(sysRows.ticket || 0) > 0) hasPdvCardSales = true;
      if (Number(sysRows.pix || 0) > 0) hasPdvPixSales = true;
    } else if (parsed.fileType === 'adquirente_rede' || parsed.fileType === 'adquirente_c6pay') {
      for (const row of parsed.rows || []) {
        if (row?.isApproved !== false && row?.category === 'pix' && Number(row?.amountCents || 0) > 0) {
          hasPosPixCoverage = true;
          break;
        }
      }
    }
  }

  return { hasPdvCardSales, hasPdvPixSales, hasPosPixCoverage };
}

/**
 * Avalia quais relatórios do DataDivas e Banco(s)/Maquininhas foram importados com sucesso
 * e gera alertas claros para os faltantes, respeitando a rotina aprendida da empresa quando informada
 * sem cobrar C6 Pay, Extrato OFX ou Caixa Cego de quem não opera com esses arquivos.
 */
export function assessCashReportCompleteness(parsedFiles = [], companyProfile = null) {
  const presentTypes = new Set();
  const attemptedTypes = new Set();
  const presentBankFilesByKey = new Map();
  let hasUnidentifiedBankUpload = false;

  for (const item of parsedFiles || []) {
    const parsed = item?.parsed || item;
    if (!parsed || !parsed.fileType) continue;
    if (parsed.status !== 'ok') {
      attemptedTypes.add(parsed.fileType);
      continue;
    }
    presentTypes.add(parsed.fileType);

    if (parsed.fileType === 'extrato_ofx' || parsed.fileType === 'extrato_generico') {
      const bankMeta = extractBankMetaFromParsedFile(item);
      if (bankMeta?.bankKey) {
        if (!presentBankFilesByKey.has(bankMeta.bankKey)) {
          presentBankFilesByKey.set(bankMeta.bankKey, bankMeta);
        }
      } else {
        hasUnidentifiedBankUpload = true;
      }
    }
  }

  const { hasPdvCardSales, hasPdvPixSales, hasPosPixCoverage } = inspectUploadedFinancialSignals(parsedFiles);

  const profile = companyProfile && typeof companyProfile === 'object'
    ? normalizeRoutineProfile(companyProfile)
    : null;
  const learnedBankEntries = profile ? Object.values(profile.banks || {}) : [];
  const hasLearnedBanksRecord = learnedBankEntries.length > 0;
  const hasLearnedReportsRecord = Boolean(profile && Object.keys(profile.reports || {}).length > 0);
  const hasLearnedRoutine = hasLearnedBanksRecord || hasLearnedReportsRecord;

  const optionalAvailableItems = [];
  const pushOptionalSpec = (spec, reportEntry = null) => {
    if (reportEntry && reportEntry.enabled === false) return;
    optionalAvailableItems.push({
      ...spec,
      present: false,
      isLearnedBank: false,
      isHabitual: false,
      seenCount: reportEntry ? Number(reportEntry.seenCount || 0) : 0,
      lastSeenDate: reportEntry?.lastSeenDate || '',
      enabled: false,
      isOptionalAvailable: true
    });
  };

  const mapCatalogSpec = (spec) => {
    const types = spec.acceptedTypes || [spec.fileType];
    const present = types.some((t) => presentTypes.has(t));
    const reportEntry = profile?.reports?.[spec.fileType];
    const enabled = reportEntry ? reportEntry.enabled !== false : true;
    return {
      ...spec,
      present,
      isLearnedBank: false,
      isHabitual: Boolean(reportEntry && enabled),
      seenCount: reportEntry ? Number(reportEntry.seenCount || 0) : 0,
      lastSeenDate: reportEntry?.lastSeenDate || '',
      enabled
    };
  };

  // 1. Bloco DataDivas Adaptativo
  // - fechamento_resumo_txt (Caixa Cego): NUNCA cobrado como faltante por padrão (só entra em systemItems se present === true)
  // - fechamento_txt e auditoria (itens, cancelamentos, descontos): entram se presentes OU já aprendidos/habilitados na rotina
  // - pdv_vendas e rel_conferencia: núcleo padrão de vendas (a menos que explicitamente dispensados)
  const systemItems = [];
  for (const spec of DATADIVAS_REPORT_SPECS) {
    const mapped = mapCatalogSpec(spec);
    const reportEntry = profile?.reports?.[spec.fileType];

    if (spec.fileType === 'fechamento_resumo_txt') {
      if (mapped.present) {
        systemItems.push(mapped);
      } else {
        pushOptionalSpec(spec, reportEntry);
      }
      continue;
    }

    if (OPTIONAL_AUDIT_SYSTEM_TYPES.has(spec.fileType)) {
      const isAttempted = (spec.acceptedTypes || [spec.fileType]).some((t) => attemptedTypes.has(t));
      const isLearnedAndEnabled = Boolean(reportEntry && reportEntry.enabled !== false);
      if (mapped.present || isAttempted || isLearnedAndEnabled) {
        systemItems.push(mapped);
      } else if (!reportEntry) {
        pushOptionalSpec(spec, null);
      }
      continue;
    }

    if (reportEntry && !mapped.enabled && !mapped.present) {
      continue;
    }
    systemItems.push(mapped);
  }

  // 2. Bloco Banco & Maquininhas Adaptativo
  const bankItems = [];
  const defaultOfxSpec = BANK_REPORT_SPECS[0];
  const ofxTypes = defaultOfxSpec.acceptedTypes || [defaultOfxSpec.fileType];
  const ofxPresent = ofxTypes.some((t) => presentTypes.has(t));
  const ofxAttempted = ofxTypes.some((t) => attemptedTypes.has(t));

  if (!hasLearnedBanksRecord) {
    const ofxReportEntry = profile?.reports?.extrato_ofx;
    const ofxExplicitlyDismissed = Boolean(ofxReportEntry && ofxReportEntry.enabled === false);
    const needsOfxForUncoveredPix = hasPdvPixSales && !hasPosPixCoverage;
    if (ofxPresent || ofxAttempted || (!ofxExplicitlyDismissed && needsOfxForUncoveredPix)) {
      bankItems.push({
        ...defaultOfxSpec,
        present: ofxPresent,
        isLearnedBank: false,
        isHabitual: false,
        seenCount: 0,
        lastSeenDate: '',
        enabled: true
      });
    } else if (!ofxExplicitlyDismissed) {
      pushOptionalSpec(defaultOfxSpec, ofxReportEntry);
    }
  } else {
    const enabledBanks = learnedBankEntries
      .filter((b) => b && b.enabled !== false)
      .sort((a, b) => String(a.bankLabel || a.bankKey).localeCompare(String(b.bankLabel || b.bankKey), 'pt-BR'));

    const includedBankKeys = new Set();
    for (const bankEntry of enabledBanks) {
      includedBankKeys.add(bankEntry.bankKey);
      bankItems.push(buildBankItemFromRoutine(bankEntry, presentBankFilesByKey.has(bankEntry.bankKey)));
    }

    // Exibe também novos bancos enviados no upload ativo antes de consolidar no perfil (ou bancos reenviados)
    for (const [uploadedKey, meta] of presentBankFilesByKey.entries()) {
      if (includedBankKeys.has(uploadedKey)) continue;
      const existingInProfile = profile?.banks?.[uploadedKey];
      bankItems.push({
        fileType: 'extrato_ofx',
        acceptedTypes: ['extrato_ofx', 'extrato_generico'],
        bankKey: meta.bankKey,
        bankCode: meta.bankCode || '',
        bankLabel: meta.bankLabel || meta.bankKey,
        acctLast4: meta.acctLast4 || '',
        label: `Extrato ${meta.bankLabel || meta.bankKey} (OFX)`,
        shortLabel: `${meta.bankLabel || meta.bankKey} (OFX)`,
        priority: 'essential',
        hint: meta.acctLast4
          ? `Extrato bancário conta ••••${meta.acctLast4} — importado nesta conferência`
          : 'Extrato bancário importado nesta conferência',
        present: true,
        isLearnedBank: Boolean(existingInProfile),
        isHabitual: Boolean(existingInProfile && existingInProfile.enabled !== false),
        seenCount: existingInProfile ? Number(existingInProfile.seenCount || 0) : 0,
        lastSeenDate: existingInProfile?.lastSeenDate || '',
        enabled: existingInProfile ? existingInProfile.enabled !== false : true
      });
    }

    if (hasUnidentifiedBankUpload && bankItems.length === 0) {
      bankItems.push({
        ...defaultOfxSpec,
        present: true,
        isLearnedBank: false,
        isHabitual: false,
        seenCount: 0,
        lastSeenDate: '',
        enabled: true
      });
    }
  }

  // Adquirentes (Rede / C6 Pay): cobra apenas os presentes/tentados na sessão ou aprendidos na rotina
  const acquirerSpecs = BANK_REPORT_SPECS.slice(1);
  const acquirerEval = acquirerSpecs.map((spec) => {
    const mapped = mapCatalogSpec(spec);
    const reportEntry = profile?.reports?.[spec.fileType];
    const isAttempted = (spec.acceptedTypes || [spec.fileType]).some((t) => attemptedTypes.has(t));
    const isLearnedActive = Boolean(
      reportEntry && reportEntry.enabled !== false && (Number(reportEntry.seenCount || 0) > 0 || reportEntry.enabled === true)
    );
    return { spec, mapped, reportEntry, isAttempted, isLearnedActive };
  });

  const hasAnyActiveOrLearnedAcquirer = acquirerEval.some(
    (a) => a.mapped.present || a.isAttempted || a.isLearnedActive
  );

  if (hasAnyActiveOrLearnedAcquirer) {
    for (const acq of acquirerEval) {
      if (acq.mapped.present || acq.isAttempted || acq.isLearnedActive) {
        bankItems.push(acq.mapped);
      } else {
        pushOptionalSpec(acq.spec, acq.reportEntry);
      }
    }
  } else {
    const allAcquirersDismissed = acquirerEval.every((a) => a.reportEntry && a.reportEntry.enabled === false);
    if (hasPdvCardSales && !allAcquirersDismissed) {
      bankItems.push({
        fileType: 'adquirente_cartao',
        acceptedTypes: ['adquirente_rede', 'adquirente_c6pay'],
        label: 'Maquininha de Cartão',
        shortLabel: 'Maquininha de Cartão',
        priority: 'essential',
        hint: 'Relatório de vendas em cartão da maquininha utilizada pela loja (ex.: Rede ou C6 Pay)',
        present: false,
        isLearnedBank: false,
        isHabitual: false,
        seenCount: 0,
        lastSeenDate: '',
        enabled: true
      });
    } else {
      for (const acq of acquirerEval) {
        pushOptionalSpec(acq.spec, acq.reportEntry);
      }
    }
  }

  const summarizeBlock = (items) => {
    const present = items.filter((i) => i.present);
    const missing = items.filter((i) => !i.present);
    return {
      totalExpected: items.length,
      presentCount: present.length,
      items,
      present,
      missing
    };
  };

  const system = summarizeBlock(systemItems);
  const bank = summarizeBlock(bankItems);

  const totalExpected = system.totalExpected + bank.totalExpected;
  const totalPresent = system.presentCount + bank.presentCount;
  const percent = totalExpected > 0 ? Math.round((totalPresent / totalExpected) * 100) : 100;

  const warnings = [];
  if (system.missing.length > 0) {
    warnings.push(
      `Faltam ${system.missing.length} de ${system.totalExpected} relatório(s) do sistema DataDivas: ${system.missing.map((m) => m.shortLabel).join(', ')}.`
    );
  }
  if (bank.missing.length > 0) {
    const missingLearnedBanks = bank.missing.filter((m) => m.isLearnedBank);
    const missingOtherBanks = bank.missing.filter((m) => !m.isLearnedBank);

    for (const lb of missingLearnedBanks) {
      warnings.push(
        `Falta o extrato do ${lb.bankLabel || lb.shortLabel} (OFX) — banco aprendido na rotina diária desta empresa.`
      );
    }
    if (missingOtherBanks.length > 0) {
      warnings.push(
        `Faltam ${missingOtherBanks.length} de ${bank.totalExpected} relatório(s) de Banco/Maquininha: ${missingOtherBanks.map((m) => m.shortLabel).join(', ')}.`
      );
    }
  }

  const allItems = [...system.items, ...bank.items];
  const habitualItems = allItems.filter((i) => i.isHabitual);
  const habitualPresent = habitualItems.filter((i) => i.present);
  const habitualMissing = habitualItems.filter((i) => !i.present);

  const activeChannels = {
    hasOfx: ofxPresent,
    hasRede: presentTypes.has('adquirente_rede'),
    hasC6Pay: presentTypes.has('adquirente_c6pay'),
    expectsOfx: bankItems.some((i) => i.fileType === 'extrato_ofx'),
    expectsRede: bankItems.some((i) => i.fileType === 'adquirente_rede'),
    expectsC6Pay: bankItems.some((i) => i.fileType === 'adquirente_c6pay'),
    expectsCaixaCego: systemItems.some((i) => i.fileType === 'fechamento_resumo_txt'),
    expectsMovCaixaTxt: systemItems.some((i) => i.fileType === 'fechamento_txt')
  };

  return {
    totalExpected,
    totalPresent,
    percent,
    isComplete: system.missing.length === 0 && bank.missing.length === 0,
    hasLearnedRoutine,
    habitualExpectedCount: habitualItems.length,
    habitualPresentCount: habitualPresent.length,
    habitualMissingCount: habitualMissing.length,
    learnedBanks: learnedBankEntries,
    optionalAvailableItems,
    activeChannels,
    system,
    bank,
    warnings
  };
}

/**
 * Resolve se o painel de Alertas de Auditoria deve estar expandido.
 * Inicia sempre recolhido por padrão (mesmo com alertas) para manter a tela limpa e discreta,
 * expandindo apenas quando o usuário clicar explicitamente para inspecionar os detalhes.
 */
export function resolveAuditWarningsExpandState(_hasCriticalError, userOverride = null) {
  if (typeof userOverride === 'boolean') return userOverride;
  return false;
}

/**
 * Preserva o estado escolhido pelo usuário enquanto a assinatura de erros críticos
 * não mudar; só reseta para automático quando surgem novos erros ou todos somem.
 */
export function resolveNextAuditWarningsUserOverride(prevCriticalSig, nextCriticalSig, prevUserOverride = null) {
  if (String(prevCriticalSig || '') === String(nextCriticalSig || '')) {
    return prevUserOverride;
  }
  return null;
}
