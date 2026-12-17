/**
 * Motor puro deterministico de Colaboradores (DP + PDV) e Calculo de CMO / Prime Cost.
 * Correlaciona holerites/eventos DP com vales de caixa ("VALE FUNC. - ISAAC"),
 * notas pendentes de colaboradores e resumos de garcons sem dupla contagem de encargos.
 */

const GENERIC_PDV_OPERATOR_NAMES = new Set([
  '',
  'CAIXA',
  'BALCAO',
  'DELIVERY',
  'TOTEM',
  'SISTEMA',
  'PADRAO',
  'ADMIN',
  'GERAL',
  'ATENDENTE',
  'GARCON',
  'GARCOM',
  'IFOOD'
]);

function stripAccentsUpper(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

function round2(n) {
  const num = Number(n);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : 0;
}

function readField(obj, camelKey, snakeKey, fallback) {
  if (!obj || typeof obj !== 'object') return fallback;
  if (obj[camelKey] !== undefined && obj[camelKey] !== null) return obj[camelKey];
  if (obj[snakeKey] !== undefined && obj[snakeKey] !== null) return obj[snakeKey];
  return fallback;
}

/**
 * Normaliza nomes de colaboradores para chave de correlacao deterministica.
 */
export function normalizeEmployeeNameKey(name) {
  return stripAccentsUpper(name)
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractValeEmployeeToken(label) {
  const upper = stripAccentsUpper(label)
    .replace(/^\*+\s*/, '')
    .replace(/\([^)]*\)/g, ' ')
    .trim();

  if (!upper) return '';

  // Ex.: "VALE FUNC. - ISAAC", "VALE FUNCIONARIO: DAVID", "ADIANTAMENTO SALARIAL - MARIA"
  const valeMatch = upper.match(
    /^(?:VALE\s*(?:FUNC\.?|FUNCIONARIO|COLAB\.?|CAIXA)?|ADIANTAMENTO(?:\s+FUNC\.?)?)\s*[-:.]?\s*(.+)$/
  );
  if (valeMatch) {
    const candidate = valeMatch[1]
      .replace(/\b(?:FUNC\.?|FUNCIONARIO|VALE|CAIXA|SALARIO|DIA)\b/g, ' ')
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return candidate;
  }

  // Fallback se tiver hifen "ALGO - NOME" quando categoria ja for vale_funcionario
  const dashIdx = upper.lastIndexOf('-');
  if (dashIdx !== -1) {
    return upper
      .slice(dashIdx + 1)
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return normalizeEmployeeNameKey(upper);
}

function normalizeEmployeeRecord(raw, idx) {
  const fullName = String(readField(raw, 'fullName', 'full_name', '') || readField(raw, 'name', 'name', '')).trim();
  const normalizedName = normalizeEmployeeNameKey(
    readField(raw, 'normalizedName', 'normalized_name', '') || fullName
  );
  const rawAliases = readField(raw, 'pdvAliases', 'pdv_aliases', []);
  const pdvAliases = Array.isArray(rawAliases)
    ? Array.from(new Set(rawAliases.map((a) => normalizeEmployeeNameKey(a)).filter(Boolean)))
    : [];

  return {
    id: raw?.id || `emp-${idx + 1}-${normalizedName.toLowerCase().replace(/\s+/g, '-').slice(0, 24) || 'colab'}`,
    tenantId: readField(raw, 'tenantId', 'tenant_id', null),
    employeeCode: String(readField(raw, 'employeeCode', 'employee_code', '') || '').trim(),
    fullName,
    normalizedName,
    cpf: String(readField(raw, 'cpf', 'cpf', '') || '').replace(/\D/g, ''),
    cbo: String(readField(raw, 'cbo', 'cbo', '') || '').trim(),
    roleTitle: String(readField(raw, 'roleTitle', 'role_title', '') || '').trim(),
    department: String(readField(raw, 'department', 'department', '') || '').trim(),
    admissionDate: String(readField(raw, 'admissionDate', 'admission_date', '') || '').trim(),
    baseSalaryCents: Math.round(Number(readField(raw, 'baseSalaryCents', 'base_salary_cents', 0)) || 0),
    pdvAliases,
    status: String(readField(raw, 'status', 'status', 'active') || 'active').trim(),
    metadata: readField(raw, 'metadata', 'metadata', {}) || {}
  };
}

function findEmployeeMatchIndex(employees, { employeeCode = '', name = '', allowUniqueFirstName = true } = {}) {
  const code = String(employeeCode || '').trim();
  const norm = normalizeEmployeeNameKey(name);

  if (code) {
    const byCode = employees.findIndex((e) => e.employeeCode && e.employeeCode === code);
    if (byCode !== -1) return byCode;
  }

  if (!norm) return -1;

  const exactIdx = employees.findIndex((e) => e.normalizedName === norm);
  if (exactIdx !== -1) return exactIdx;

  const aliasIdx = employees.findIndex((e) => e.pdvAliases.includes(norm));
  if (aliasIdx !== -1) return aliasIdx;

  // Match por primeiro + ultimo token quando nome no DP e truncado (ex.: "FRANCISCA VITORIA RODRIGUES TR")
  const tokens = norm.split(' ').filter(Boolean);
  if (tokens.length >= 2) {
    const prefixMatches = employees
      .map((e, idx) => ({ idx, e }))
      .filter(({ e }) => e.normalizedName.startsWith(norm) || norm.startsWith(e.normalizedName));
    if (prefixMatches.length === 1) return prefixMatches[0].idx;
  }

  // Match por primeiro nome unico (ex.: "ISAAC" -> "ISAAC DINIZ CARLOS PRUDENCIO")
  if (allowUniqueFirstName && tokens.length === 1 && tokens[0].length >= 3) {
    const first = tokens[0];
    const candidates = employees
      .map((e, idx) => ({ idx, firstTok: (e.normalizedName.split(' ')[0] || '') }))
      .filter((c) => c.firstTok === first);
    if (candidates.length === 1) return candidates[0].idx;
  }

  return -1;
}

function extractSessionPayloads(session) {
  if (!session || typeof session !== 'object') return null;
  const rec = session.reconciled_summary || session.reconciledSummary || session;
  const drawer = rec.cashDrawerSummary || session.cashDrawerSummary || session.summary || {};
  const metrics = rec.financialMetrics || session.financialMetrics || session.summary || {};
  const audit = rec.auditInsights || session.auditInsights || {};

  const saidasDetalhadas = [
    ...(Array.isArray(drawer.saidasDetalhadas) ? drawer.saidasDetalhadas : []),
    ...(Array.isArray(session.summary?.saidasDetalhadas) ? session.summary.saidasDetalhadas : [])
  ];
  const waiterSummary = [
    ...(Array.isArray(audit.waiterSummary) ? audit.waiterSummary : []),
    ...(Array.isArray(session.waiterSummary) ? session.waiterSummary : []),
    ...(Array.isArray(session.summary?.waiterSummary) ? session.summary.waiterSummary : [])
  ];
  const pendingDebtors = [
    ...(Array.isArray(metrics.pendingDebtors) ? metrics.pendingDebtors : []),
    ...(Array.isArray(session.summary?.pendingDebtors) ? session.summary.pendingDebtors : [])
  ];

  // Suporta sessoes com files anexados
  for (const f of Array.isArray(session.files) ? session.files : []) {
    if (Array.isArray(f?.raw_summary?.saidasDetalhadas)) saidasDetalhadas.push(...f.raw_summary.saidasDetalhadas);
    if (Array.isArray(f?.summary?.saidasDetalhadas)) saidasDetalhadas.push(...f.summary.saidasDetalhadas);
    if (Array.isArray(f?.raw_summary?.waiterSummary)) waiterSummary.push(...f.raw_summary.waiterSummary);
    if (Array.isArray(f?.summary?.waiterSummary)) waiterSummary.push(...f.summary.waiterSummary);
    if (Array.isArray(f?.raw_summary?.pendingDebtors)) pendingDebtors.push(...f.raw_summary.pendingDebtors);
    if (Array.isArray(f?.summary?.pendingDebtors)) pendingDebtors.push(...f.summary.pendingDebtors);
  }

  const refDate = String(
    session.reference_date ||
      session.referenceDate ||
      session.periodStart ||
      rec.referenceDate ||
      ''
  ).slice(0, 10);
  const competence = refDate ? refDate.slice(0, 7) : '';
  const revenueCents = Math.round(
    Number(
      metrics.netBillingCents ||
        metrics.grossBillingCents ||
        session.system_total_cents ||
        session.systemTotalCents ||
        session.summary?.vendasNoGeralCents ||
        0
    ) || 0
  );

  return {
    sessionId: session.id || refDate || 'pdv-session',
    refDate,
    competence,
    revenueCents,
    saidasDetalhadas,
    waiterSummary,
    pendingDebtors
  };
}

/**
 * Unifica e enriquece o cadastro de colaboradores a partir de holerites, eventos DP e sessoes de caixa do PDV.
 */
export function mergeEmployeesFromSources({
  existingEmployees = [],
  payslips = [],
  pdvCashSessions = [],
  dpEvents = []
} = {}) {
  const employees = (Array.isArray(existingEmployees) ? existingEmployees : []).map(normalizeEmployeeRecord);
  const movements = [];
  const unmatchedPdvEntries = [];
  const seenMovementKeys = new Set();

  let createdCount = 0;
  let updatedCount = 0;
  let matchedFromPdvCount = 0;
  const touchedUpdates = new Set();

  const markUpdated = (emp) => {
    const k = emp.id || emp.normalizedName;
    if (!touchedUpdates.has(k)) {
      touchedUpdates.add(k);
      updatedCount += 1;
    }
  };

  const addMovement = (mov) => {
    const key = [
      mov.sourceOrigin,
      mov.competence,
      mov.occurredOn || '',
      mov.employeeKey,
      stripAccentsUpper(mov.description),
      mov.earningsCents,
      mov.discountsCents
    ].join('|');
    if (seenMovementKeys.has(key)) return;
    seenMovementKeys.add(key);
    movements.push(mov);
  };

  // 1. Holerites / DP (fonte oficial prioritaria)
  for (const slip of Array.isArray(payslips) ? payslips : []) {
    if (!slip || !slip.fullName) continue;
    let idx = findEmployeeMatchIndex(employees, {
      employeeCode: slip.employeeCode,
      name: slip.fullName,
      allowUniqueFirstName: false
    });

    if (idx === -1) {
      const nextEmp = normalizeEmployeeRecord(
        {
          employeeCode: slip.employeeCode,
          fullName: slip.fullName,
          cbo: slip.cbo,
          roleTitle: slip.roleTitle,
          admissionDate: slip.admissionDate,
          baseSalaryCents: slip.baseSalaryCents,
          status: 'active',
          metadata: { source: 'holerite' }
        },
        employees.length
      );
      idx = employees.length;
      employees.push(nextEmp);
      createdCount += 1;
    } else {
      const emp = employees[idx];
      let changed = false;
      if (slip.employeeCode && !emp.employeeCode) { emp.employeeCode = slip.employeeCode; changed = true; }
      if (slip.cbo && !emp.cbo) { emp.cbo = slip.cbo; changed = true; }
      if (slip.roleTitle && !emp.roleTitle) { emp.roleTitle = slip.roleTitle; changed = true; }
      if (slip.admissionDate && !emp.admissionDate) { emp.admissionDate = slip.admissionDate; changed = true; }
      if (slip.baseSalaryCents > 0 && emp.baseSalaryCents !== slip.baseSalaryCents) {
        emp.baseSalaryCents = slip.baseSalaryCents;
        changed = true;
      }
      if (emp.status === 'pdv_only') {
        emp.status = 'active';
        changed = true;
      }
      if (changed) markUpdated(emp);
    }

    const emp = employees[idx];
    addMovement({
      employeeId: emp.id,
      employeeKey: emp.normalizedName,
      employeeName: emp.fullName,
      competence: slip.competence || '',
      occurredOn: '',
      movementType: slip.payrollSubtype || 'holerite_mensal',
      description: `Folha (${slip.payrollSubtype || 'mensal'})`,
      code: slip.employeeCode || '',
      referenceHours: 0,
      earningsCents: Number(slip.earningsCents || 0) || 0,
      discountsCents: Number(slip.discountsCents || 0) || 0,
      netCents: Number(slip.netCents || 0) || 0,
      fgtsCents: Number(slip.fgtsCents || 0) || 0,
      inssWithheldCents: Number(slip.inssWithheldCents || 0) || 0,
      irrfWithheldCents: Number(slip.irrfWithheldCents || 0) || 0,
      overtimeCents: Number(slip.overtimeCents || 0) || 0,
      sourceOrigin: 'holerite'
    });
  }

  // 2. Eventos avulsos de DP (Ponto, Vales DP, Ferias)
  for (const ev of Array.isArray(dpEvents) ? dpEvents : []) {
    const rawName = ev?.employeeName || ev?.fullName || '';
    if (!rawName) continue;
    let idx = findEmployeeMatchIndex(employees, {
      employeeCode: ev.employeeCode,
      name: rawName,
      allowUniqueFirstName: true
    });
    if (idx === -1) {
      const nextEmp = normalizeEmployeeRecord(
        { employeeCode: ev.employeeCode || '', fullName: rawName, status: 'active', metadata: { source: 'dp_event' } },
        employees.length
      );
      idx = employees.length;
      employees.push(nextEmp);
      createdCount += 1;
    }
    const emp = employees[idx];
    addMovement({
      employeeId: emp.id,
      employeeKey: emp.normalizedName,
      employeeName: emp.fullName,
      competence: ev.competence || (ev.occurredOn ? ev.occurredOn.slice(0, 7) : ''),
      occurredOn: ev.occurredOn || '',
      movementType: ev.eventType || 'dp_event',
      description: ev.description || ev.eventType || 'Evento DP',
      code: ev.code || '',
      referenceHours: Number(ev.referenceHours || 0) || 0,
      earningsCents: Number(ev.earningsCents || 0) || 0,
      discountsCents: Number(ev.discountsCents || 0) || 0,
      netCents: Number(ev.netCents || 0) || 0,
      fgtsCents: 0,
      inssWithheldCents: 0,
      irrfWithheldCents: 0,
      overtimeCents: ev.eventType === 'ponto_horas' ? Number(ev.earningsCents || 0) : 0,
      sourceOrigin: ev.eventType || 'dp_event'
    });
  }

  // 3. Sessoes de Caixa do PDV (VALE FUNC., Garcons e Notas Pendentes de Colaboradores)
  for (const rawSession of Array.isArray(pdvCashSessions) ? pdvCashSessions : []) {
    const s = extractSessionPayloads(rawSession);
    if (!s) continue;

    // 3a. Vales na gaveta do PDV ("** VALE FUNC. - ISAAC")
    const seenOutflowsInSession = new Set();
    for (const out of s.saidasDetalhadas) {
      if (!out || out.isSangria || out.kind === 'sangria_fechamento' || out.kind === 'sangria_intermediaria') continue;
      const label = String(out.label || '').trim();
      const upperLabel = stripAccentsUpper(label);
      const isVale =
        out.outflowCategory === 'vale_funcionario' ||
        out.kind === 'pagamento_vale' ||
        /\bVALE\b/i.test(upperLabel);
      if (!isVale || upperLabel.includes('FORNECEDOR') || upperLabel.includes('CONTAS A PAGAR')) continue;

      const amt = Math.abs(Math.round(Number(out.amountCents || 0) || 0));
      if (amt <= 0) continue;
      const dedupOutKey = `${upperLabel}|${amt}|${out.occurrenceIndex ?? 0}`;
      if (seenOutflowsInSession.has(dedupOutKey)) continue;
      seenOutflowsInSession.add(dedupOutKey);

      const extractedToken = extractValeEmployeeToken(label);
      if (!extractedToken) continue;

      let idx = findEmployeeMatchIndex(employees, { name: extractedToken, allowUniqueFirstName: true });
      if (idx !== -1) {
        matchedFromPdvCount += 1;
        const emp = employees[idx];
        const aliasNorm = normalizeEmployeeNameKey(extractedToken);
        if (aliasNorm && aliasNorm !== emp.normalizedName && !emp.pdvAliases.includes(aliasNorm)) {
          emp.pdvAliases.push(aliasNorm);
          markUpdated(emp);
        }
      } else {
        const nextEmp = normalizeEmployeeRecord(
          {
            fullName: extractedToken,
            pdvAliases: [extractedToken],
            status: 'pdv_only',
            metadata: { source: 'pdv_vale' }
          },
          employees.length
        );
        idx = employees.length;
        employees.push(nextEmp);
        createdCount += 1;
        unmatchedPdvEntries.push({
          source: 'pdv_vale',
          label,
          extractedName: extractedToken,
          amountCents: amt,
          occurredOn: s.refDate
        });
      }

      const emp = employees[idx];
      addMovement({
        employeeId: emp.id,
        employeeKey: emp.normalizedName,
        employeeName: emp.fullName,
        competence: s.competence,
        occurredOn: s.refDate,
        movementType: 'vale_caixa_pdv',
        description: label,
        code: '',
        referenceHours: 0,
        earningsCents: amt,
        discountsCents: 0,
        netCents: amt,
        fgtsCents: 0,
        inssWithheldCents: 0,
        irrfWithheldCents: 0,
        overtimeCents: 0,
        sourceOrigin: 'pdv_vale',
        sessionId: s.sessionId
      });
    }

    // 3b. Garcons (waiterSummary)
    for (const w of s.waiterSummary) {
      const waiterName = String(w?.waiter || '').trim();
      const normWaiter = normalizeEmployeeNameKey(waiterName);
      if (!normWaiter || GENERIC_PDV_OPERATOR_NAMES.has(normWaiter)) continue;

      let idx = findEmployeeMatchIndex(employees, { name: normWaiter, allowUniqueFirstName: true });
      if (idx !== -1) {
        const emp = employees[idx];
        if (normWaiter !== emp.normalizedName && !emp.pdvAliases.includes(normWaiter)) {
          emp.pdvAliases.push(normWaiter);
          markUpdated(emp);
        }
        matchedFromPdvCount += 1;
      } else {
        const nextEmp = normalizeEmployeeRecord(
          {
            fullName: waiterName,
            roleTitle: 'ATENDENTE / GARCOM (PDV)',
            pdvAliases: [normWaiter],
            status: 'pdv_only',
            metadata: { source: 'pdv_waiter' }
          },
          employees.length
        );
        idx = employees.length;
        employees.push(nextEmp);
        createdCount += 1;
      }

      const commCents = Math.round(Number(w?.commissionCents || 0) || 0);
      if (commCents > 0) {
        const emp = employees[idx];
        addMovement({
          employeeId: emp.id,
          employeeKey: emp.normalizedName,
          employeeName: emp.fullName,
          competence: s.competence,
          occurredOn: s.refDate,
          movementType: 'comissao_garcom_pdv',
          description: `Comissao Garcom (${waiterName})`,
          code: '',
          referenceHours: 0,
          earningsCents: commCents,
          discountsCents: 0,
          netCents: commCents,
          fgtsCents: 0,
          inssWithheldCents: 0,
          irrfWithheldCents: 0,
          overtimeCents: 0,
          sourceOrigin: 'pdv_waiter',
          sessionId: s.sessionId
        });
      }
    }

    // 3c. Notas pendentes associadas a colaboradores
    for (const deb of s.pendingDebtors) {
      const rawDebtor = String(deb?.debtor || '').trim();
      const upperDeb = stripAccentsUpper(rawDebtor);
      const amt = Math.abs(Math.round(Number(deb?.amountCents || 0) || 0));
      if (!rawDebtor || amt <= 0) continue;

      const cleanDebName = rawDebtor.replace(/\([^)]*\)/g, '').replace(/\bFUNC\.?\b/gi, '').trim();
      const explicitFuncTag = /\b(FUNC|FUNCIONARIO|COLAB|VALE)\b/i.test(upperDeb);
      let idx = findEmployeeMatchIndex(employees, { name: cleanDebName, allowUniqueFirstName: true });

      if (idx === -1 && !explicitFuncTag) {
        // Evita transformar clientes comuns da lanchonete em funcionarios
        continue;
      }
      if (idx === -1 && explicitFuncTag) {
        const nextEmp = normalizeEmployeeRecord(
          {
            fullName: cleanDebName || rawDebtor,
            pdvAliases: [normalizeEmployeeNameKey(cleanDebName || rawDebtor)],
            status: 'pdv_only',
            metadata: { source: 'pdv_pending_debtor' }
          },
          employees.length
        );
        idx = employees.length;
        employees.push(nextEmp);
        createdCount += 1;
      } else {
        matchedFromPdvCount += 1;
      }

      const emp = employees[idx];
      addMovement({
        employeeId: emp.id,
        employeeKey: emp.normalizedName,
        employeeName: emp.fullName,
        competence: s.competence,
        occurredOn: s.refDate,
        movementType: 'nota_pendente_colaborador',
        description: `Nota Pendente PDV (${rawDebtor})`,
        code: '',
        referenceHours: 0,
        earningsCents: 0,
        discountsCents: amt,
        netCents: -amt,
        fgtsCents: 0,
        inssWithheldCents: 0,
        irrfWithheldCents: 0,
        overtimeCents: 0,
        sourceOrigin: 'pdv_pending',
        sessionId: s.sessionId
      });
    }
  }

  const pdvValesMovs = movements.filter((m) => m.sourceOrigin === 'pdv_vale');

  return {
    employees,
    movements,
    unmatchedPdvEntries,
    stats: {
      totalEmployees: employees.length,
      matchedFromPdvCount,
      createdCount,
      updatedCount,
      pdvValesCount: pdvValesMovs.length,
      pdvValesCents: pdvValesMovs.reduce((acc, m) => acc + m.earningsCents, 0)
    }
  };
}

function docMatchesCompetence(docCompetence, targetCompetence) {
  if (!targetCompetence || targetCompetence === 'all') return true;
  if (!docCompetence) return true;
  if (docCompetence === targetCompetence) return true;
  // Competencia 13o ("2026-13") integra dezembro ("2026-12")
  if (targetCompetence.endsWith('-12') && docCompetence === `${targetCompetence.slice(0, 4)}-13`) {
    return true;
  }
  return false;
}

/**
 * Calcula o painel completo de CMO (Custo de Mao de Obra) e Prime Cost (CMV + CMO).
 */
export function calculateCmoOverview({
  competence = '',
  revenueCents = 0,
  cmvPercent = 0,
  targetCmoPercent = 28,
  accountingDocs = [],
  employeeMovements = [],
  pdvCashSessions = [],
  employees = []
} = {}) {
  const targetComp = String(competence || '').trim();
  const targetPct = Number.isFinite(Number(targetCmoPercent)) && Number(targetCmoPercent) > 0
    ? Number(targetCmoPercent)
    : 28;
  const effectiveCmvPct = Number.isFinite(Number(cmvPercent)) ? Number(cmvPercent) : 0;

  // Deduplica documentos contabeis identicos passados no array
  const uniqueDocs = [];
  const seenDocFingerprints = new Set();
  const alerts = [];
  let duplicatedDocsIgnored = 0;

  for (const rawDoc of Array.isArray(accountingDocs) ? accountingDocs : []) {
    if (!rawDoc || rawDoc.ok === false) continue;
    const payload = rawDoc.parsed_payload || rawDoc;
    const docType = String(payload.docType || rawDoc.doc_type || 'unknown');
    const docComp = String(payload.competence || rawDoc.competence || '');
    if (!docMatchesCompetence(docComp, targetComp)) continue;

    const totalCents = Math.round(Number(payload.totalCents ?? rawDoc.total_cents ?? 0) || 0);
    const workersCount = Math.round(Number(payload.workersCount ?? rawDoc.workers_count ?? 0) || 0);
    const identifierCode = String(payload.identifierCode ?? rawDoc.identifier_code ?? payload.documentNumber ?? rawDoc.document_number ?? '').trim();
    const contentHash = String(rawDoc.content_hash || rawDoc.contentHash || '').trim();

    const fingerprint = contentHash
      ? `hash:${contentHash}`
      : identifierCode
        ? `id:${docType}|${docComp}|${identifierCode}`
        : `sum:${docType}|${docComp}|${totalCents}|${workersCount}`;

    if (seenDocFingerprints.has(fingerprint)) {
      duplicatedDocsIgnored += 1;
      continue;
    }
    seenDocFingerprints.add(fingerprint);
    uniqueDocs.push({
      id: rawDoc.id || fingerprint,
      docType,
      competence: docComp,
      dueDate: String(payload.dueDate || rawDoc.due_date || ''),
      totalCents,
      workersCount,
      fileName: String(rawDoc.fileName || rawDoc.file_name || ''),
      taxBreakdown: payload.taxBreakdown || {},
      payslips: Array.isArray(payload.payslips) ? payload.payslips : [],
      events: Array.isArray(payload.events) ? payload.events : []
    });
  }

  if (duplicatedDocsIgnored > 0) {
    alerts.push({
      code: 'DUPLICATE_ACCOUNTING_DOCS_IGNORED',
      severity: 'info',
      message: `${duplicatedDocsIgnored} documento(s) contabil(eis) duplicado(s) ignorado(s) para evitar soma dobrada.`
    });
  }

  // Faturamento do periodo (prioriza argumento explicito; fallback nas sessoes PDV)
  let effectiveRevenueCents = Math.round(Number(revenueCents || 0) || 0);
  if (effectiveRevenueCents <= 0 && Array.isArray(pdvCashSessions) && pdvCashSessions.length > 0) {
    for (const sess of pdvCashSessions) {
      const p = extractSessionPayloads(sess);
      if (!p) continue;
      if (!docMatchesCompetence(p.competence, targetComp)) continue;
      effectiveRevenueCents += p.revenueCents;
    }
  }

  // Consolida funcionarios e movimentos
  const existingPayslipsInDocs = uniqueDocs.flatMap((d) => d.payslips || []);
  const hasMaterializedHoleriteMovs = (employeeMovements || []).some(
    (m) => String(m?.sourceOrigin || m?.source_origin || '').startsWith('holerite')
  );
  const hasMaterializedPdvVales = (employeeMovements || []).some(
    (m) => (m?.sourceOrigin || m?.source_origin) === 'pdv_vale'
  );

  const merged = mergeEmployeesFromSources({
    existingEmployees: employees,
    payslips: hasMaterializedHoleriteMovs ? [] : existingPayslipsInDocs,
    pdvCashSessions: hasMaterializedPdvVales ? [] : pdvCashSessions,
    dpEvents: []
  });

  const allMovements = [
    ...(Array.isArray(employeeMovements) ? employeeMovements : []).map((m) => ({
      employeeId: readField(m, 'employeeId', 'employee_id', null),
      employeeKey: normalizeEmployeeNameKey(readField(m, 'employeeName', 'employee_name', '') || m?.employeeKey || ''),
      employeeName: String(readField(m, 'employeeName', 'employee_name', '') || ''),
      competence: String(readField(m, 'competence', 'competence', '') || ''),
      movementType: String(readField(m, 'movementType', 'movement_type', '') || ''),
      description: String(readField(m, 'description', 'description', '') || ''),
      earningsCents: Math.round(Number(readField(m, 'earningsCents', 'earnings_cents', 0)) || 0),
      discountsCents: Math.round(Number(readField(m, 'discountsCents', 'discounts_cents', 0)) || 0),
      netCents: Math.round(Number(readField(m, 'netCents', 'net_cents', 0)) || 0),
      fgtsCents: Math.round(Number(readField(m, 'fgtsCents', 'fgts_cents', 0)) || 0),
      inssWithheldCents: Math.round(Number(readField(m, 'inssWithheldCents', 'inss_withheld_cents', m?.inss_base_cents ? 0 : 0)) || 0),
      irrfWithheldCents: Math.round(Number(readField(m, 'irrfWithheldCents', 'irrf_withheld_cents', 0)) || 0),
      overtimeCents: Math.round(Number(readField(m, 'overtimeCents', 'overtime_cents', 0)) || 0),
      sourceOrigin: String(readField(m, 'sourceOrigin', 'source_origin', '') || '')
    })),
    ...merged.movements
  ].filter((m) => docMatchesCompetence(m.competence, targetComp));

  // Breakdown contabil por tipo
  let salariesGrossCents = 0;
  let salariesNetCents = 0;
  let advancesCents = 0;
  let thirteenthGrossCents = 0;
  let thirteenthNetCents = 0;
  let fgtsGfdCents = 0;
  let fgtsFromPayslipsFallbackCents = 0;
  let darfInssCents = 0;
  let darfIrrfCents = 0;
  let darfPatronalCents = 0;
  let darfTotalCents = 0;
  let holeriteWithheldTaxesCents = 0;
  const gfdCompetences = new Set();

  for (const doc of uniqueDocs) {
    const tb = doc.taxBreakdown || {};
    if (doc.docType === 'gfd_fgts') {
      fgtsGfdCents += doc.totalCents;
      if (doc.competence) gfdCompetences.add(doc.competence);
    } else if (doc.docType === 'darf') {
      darfTotalCents += doc.totalCents;
      darfInssCents += Number(tb.inssCents || 0);
      darfIrrfCents += Number(tb.irrfCents || 0);
      darfPatronalCents += Number(tb.inssPatronalCents || 0);
    } else if (doc.docType === 'holerite_mensal') {
      salariesGrossCents += Number(tb.grossTotalCents ?? doc.totalCents ?? 0);
      salariesNetCents += Number(tb.netTotalCents || 0);
      fgtsFromPayslipsFallbackCents += Number(tb.fgtsTotalCents || 0);
      holeriteWithheldTaxesCents += Number(tb.inssWithheldTotalCents || 0) + Number(tb.irrfWithheldTotalCents || 0);
    } else if (doc.docType === 'holerite_adiantamento') {
      advancesCents += Number(tb.grossTotalCents ?? doc.totalCents ?? 0);
      holeriteWithheldTaxesCents += Number(tb.inssWithheldTotalCents || 0) + Number(tb.irrfWithheldTotalCents || 0);
    } else if (doc.docType === 'holerite_13') {
      thirteenthGrossCents += Number(tb.grossTotalCents ?? doc.totalCents ?? 0);
      thirteenthNetCents += Number(tb.netTotalCents || 0);
      fgtsFromPayslipsFallbackCents += Number(tb.fgtsTotalCents || 0);
      holeriteWithheldTaxesCents += Number(tb.inssWithheldTotalCents || 0) + Number(tb.irrfWithheldTotalCents || 0);
    }
  }

  // Fallback se movimentos vieram sem uniqueDocs de holerite
  if (salariesGrossCents === 0 && advancesCents === 0 && thirteenthGrossCents === 0) {
    for (const m of allMovements) {
      if (m.movementType === 'holerite_mensal') {
        salariesGrossCents += m.earningsCents;
        salariesNetCents += m.netCents;
        fgtsFromPayslipsFallbackCents += m.fgtsCents;
        holeriteWithheldTaxesCents += m.inssWithheldCents + m.irrfWithheldCents;
      } else if (m.movementType === 'holerite_adiantamento') {
        advancesCents += m.earningsCents;
        holeriteWithheldTaxesCents += m.inssWithheldCents + m.irrfWithheldCents;
      } else if (m.movementType === 'holerite_13') {
        thirteenthGrossCents += m.earningsCents;
        thirteenthNetCents += m.netCents;
        fgtsFromPayslipsFallbackCents += m.fgtsCents;
        holeriteWithheldTaxesCents += m.inssWithheldCents + m.irrfWithheldCents;
      }
    }
  }

  let pdvValesCents = 0;
  let overtimeCents = 0;
  let vacationCents = 0;
  let commissionsCents = 0;

  for (const m of allMovements) {
    if (m.sourceOrigin === 'pdv_vale' || m.movementType === 'vale_caixa_pdv' || m.movementType === 'vales_dp') {
      pdvValesCents += m.earningsCents || Math.abs(m.discountsCents);
    } else if (m.movementType === 'ponto_horas') {
      overtimeCents += m.earningsCents;
    } else if (m.movementType === 'ferias') {
      vacationCents += m.earningsCents;
    } else if (m.movementType === 'comissao_garcom_pdv') {
      commissionsCents += m.earningsCents;
    }
  }

  const effectivePayrollBaseCents = salariesGrossCents > 0 ? salariesGrossCents : advancesCents;
  const effectiveFgtsCents = fgtsGfdCents > 0 ? fgtsGfdCents : fgtsFromPayslipsFallbackCents;

  // Evita dupla contagem de INSS/IRRF retido quando ja embutido nos vencimentos brutos dos holerites
  const nonPatronalDarfCents = Math.max(0, darfTotalCents - darfPatronalCents);
  const uncoveredDarfWithheldCents = Math.max(0, nonPatronalDarfCents - holeriteWithheldTaxesCents);
  const darfAddedToCmoCents = darfPatronalCents + uncoveredDarfWithheldCents;

  if (nonPatronalDarfCents > 0 && holeriteWithheldTaxesCents > 0) {
    alerts.push({
      code: 'DARF_WITHHOLDING_DEDUPLICATED',
      severity: 'info',
      message: `DARF INSS/IRRF retido (R$ ${(Math.min(nonPatronalDarfCents, holeriteWithheldTaxesCents) / 100).toFixed(2)}) ja esta embutido nos vencimentos brutos dos holerites — dupla contagem evitada.`
    });
  }

  const totalCmoCents =
    effectivePayrollBaseCents +
    thirteenthGrossCents +
    effectiveFgtsCents +
    darfAddedToCmoCents +
    pdvValesCents +
    overtimeCents +
    vacationCents +
    commissionsCents;

  const cmoPercent = effectiveRevenueCents > 0 ? round2((totalCmoCents / effectiveRevenueCents) * 100) : 0;
  const variancePercent = round2(cmoPercent - targetPct);
  const primeCostPercent = round2(effectiveCmvPct + cmoPercent);

  let status = 'on_target';
  if (effectiveRevenueCents <= 0) {
    status = 'no_revenue';
    alerts.push({
      code: 'MISSING_REVENUE',
      severity: 'warning',
      message: 'Faturamento do periodo nao informado ou zerado para calcular CMO %.'
    });
  } else if (cmoPercent > targetPct + 5) {
    status = 'critical';
    alerts.push({
      code: 'CMO_ABOVE_TARGET',
      severity: 'critical',
      message: `CMO em ${cmoPercent}% ultrapassou a meta de ${targetPct}% (+${variancePercent} pp).`
    });
  } else if (cmoPercent > targetPct) {
    status = 'attention';
    alerts.push({
      code: 'CMO_SLIGHTLY_ABOVE',
      severity: 'warning',
      message: `CMO em ${cmoPercent}% esta ${variancePercent} pp acima da meta (${targetPct}%).`
    });
  }

  if (primeCostPercent > 65 && effectiveRevenueCents > 0) {
    alerts.push({
      code: 'HIGH_PRIME_COST',
      severity: 'warning',
      message: `Prime Cost (CMV + CMO) atingiu ${primeCostPercent}%, acima do limite saudavel de 65%.`
    });
  }

  if (merged.unmatchedPdvEntries.length > 0) {
    alerts.push({
      code: 'UNMATCHED_PDV_VALES',
      severity: 'warning',
      message: `${merged.unmatchedPdvEntries.length} vale(s) do PDV sem vinculo com holerite cadastrado (${merged.unmatchedPdvEntries.map((u) => u.extractedName).join(', ')}).`
    });
  }

  // Ranking por colaborador
  const empByKey = new Map();
  for (const emp of merged.employees) {
    empByKey.set(emp.normalizedName, {
      employeeId: emp.id,
      employeeCode: emp.employeeCode,
      fullName: emp.fullName,
      roleTitle: emp.roleTitle,
      cbo: emp.cbo,
      grossEarningsCents: 0,
      netEarningsCents: 0,
      fgtsCents: 0,
      inssWithheldCents: 0,
      irrfWithheldCents: 0,
      pdvValesCents: 0,
      overtimeCents: 0,
      vacationCents: 0,
      commissionsCents: 0,
      totalCostCents: 0,
      sharePercent: 0,
      sources: new Set()
    });
  }

  for (const m of allMovements) {
    const key = m.employeeKey || normalizeEmployeeNameKey(m.employeeName);
    if (!key) continue;
    if (!empByKey.has(key)) {
      empByKey.set(key, {
        employeeId: m.employeeId,
        employeeCode: m.code || '',
        fullName: m.employeeName || key,
        roleTitle: '',
        cbo: '',
        grossEarningsCents: 0,
        netEarningsCents: 0,
        fgtsCents: 0,
        inssWithheldCents: 0,
        irrfWithheldCents: 0,
        pdvValesCents: 0,
        overtimeCents: 0,
        vacationCents: 0,
        commissionsCents: 0,
        totalCostCents: 0,
        sharePercent: 0,
        sources: new Set()
      });
    }
    const row = empByKey.get(key);
    row.sources.add(m.sourceOrigin || m.movementType);

    if (m.sourceOrigin === 'pdv_vale' || m.movementType === 'vale_caixa_pdv' || m.movementType === 'vales_dp') {
      const val = m.earningsCents || Math.abs(m.discountsCents);
      row.pdvValesCents += val;
      row.totalCostCents += val;
    } else if (m.movementType === 'ponto_horas') {
      row.overtimeCents += m.earningsCents;
      row.totalCostCents += m.earningsCents;
    } else if (m.movementType === 'ferias') {
      row.vacationCents += m.earningsCents;
      row.totalCostCents += m.earningsCents;
    } else if (m.movementType === 'comissao_garcom_pdv') {
      row.commissionsCents += m.earningsCents;
      row.totalCostCents += m.earningsCents;
    } else if (m.movementType !== 'nota_pendente_colaborador') {
      row.grossEarningsCents += m.earningsCents;
      row.netEarningsCents += m.netCents;
      row.fgtsCents += m.fgtsCents;
      row.inssWithheldCents += m.inssWithheldCents;
      row.irrfWithheldCents += m.irrfWithheldCents;
      row.totalCostCents += m.earningsCents + m.fgtsCents;
    }
  }

  const byEmployee = [...empByKey.values()]
    .filter((e) => e.totalCostCents > 0 || e.sources.size > 0)
    .map((e) => ({
      ...e,
      sharePercent: totalCmoCents > 0 ? round2((e.totalCostCents / totalCmoCents) * 100) : 0,
      sources: [...e.sources]
    }))
    .sort((a, b) => b.totalCostCents - a.totalCostCents);

  return {
    competence: targetComp || 'all',
    revenueCents: effectiveRevenueCents,
    totalCmoCents,
    cmoPercent,
    targetCmoPercent: targetPct,
    variancePercent,
    status,
    primeCostPercent,
    breakdown: {
      salariesGrossCents,
      salariesNetCents,
      advancesCents,
      thirteenthGrossCents,
      thirteenthNetCents,
      fgtsGfdCents,
      fgtsFromPayslipsFallbackCents,
      effectiveFgtsCents,
      darfInssCents,
      darfIrrfCents,
      darfPatronalCents,
      darfTotalCents,
      darfAddedToCmoCents,
      pdvValesCents,
      overtimeCents,
      vacationCents,
      commissionsCents
    },
    byEmployee,
    documentsIncluded: uniqueDocs.map((d) => ({
      id: d.id,
      docType: d.docType,
      competence: d.competence,
      dueDate: d.dueDate,
      totalCents: d.totalCents,
      workersCount: d.workersCount,
      fileName: d.fileName
    })),
    alerts
  };
}
