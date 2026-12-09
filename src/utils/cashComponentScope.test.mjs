import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const UNDECLARED_OR_TDZ_CODES = new Set([
  2304, // Cannot find name 'X'
  2448, // Block-scoped variable 'X' used before its declaration
  2454, // Variable 'X' is used before being assigned
  2552, // Cannot find name 'X'. Did you mean 'Y'?
  2686  // 'X' refers to a UMD global, but current file is a module
]);

function collectCashReconciliationTsxFiles() {
  const dir = path.join(ROOT_DIR, 'src/components/cash-reconciliation');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.tsx'))
    .map((entry) => path.join(dir, entry.name));
  files.push(path.join(ROOT_DIR, 'src/pages/CashReconciliationPage.tsx'));
  return files;
}

let cachedTsxContext = null;

function getCashTsxProgramContext() {
  if (cachedTsxContext) return cachedTsxContext;
  const tsconfigPath = path.join(ROOT_DIR, 'tsconfig.app.json');
  const rawConfig = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  assert.equal(Boolean(rawConfig.error), false, 'tsconfig.app.json deve ser válido');

  const parsedConfig = ts.parseJsonConfigFileContent(rawConfig.config, ts.sys, ROOT_DIR);
  const targetFiles = collectCashReconciliationTsxFiles();
  const program = ts.createProgram(targetFiles, {
    ...parsedConfig.options,
    skipLibCheck: true,
    noEmit: true
  });
  const targetNormalized = new Set(targetFiles.map((f) => path.resolve(f).toLowerCase()));
  cachedTsxContext = { program, targetNormalized };
  return cachedTsxContext;
}

test('todos os componentes TSX de Conferência de Caixa não possuem identificadores fora de escopo (TS2304/TS2448/TS2552)', () => {
  const { program, targetNormalized } = getCashTsxProgramContext();
  const diagnostics = [];

  for (const sourceFile of program.getSourceFiles()) {
    const normalized = path.resolve(sourceFile.fileName).toLowerCase();
    if (!targetNormalized.has(normalized)) continue;

    for (const diag of program.getSemanticDiagnostics(sourceFile)) {
      if (!UNDECLARED_OR_TDZ_CODES.has(diag.code)) continue;
      const lineChar = diag.file && typeof diag.start === 'number'
        ? diag.file.getLineAndCharacterOfPosition(diag.start)
        : { line: 0, character: 0 };
      const rel = path.relative(ROOT_DIR, sourceFile.fileName);
      const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
      diagnostics.push(`${rel}:${lineChar.line + 1}:${lineChar.character + 1} [TS${diag.code}] ${msg}`);
    }
  }

  assert.deepEqual(
    diagnostics,
    [],
    `Encontradas referências indefinidas que causam ReferenceError em produção:\n${diagnostics.join('\n')}`
  );
});

test('componentes TSX de Conferência de Caixa não renderizam objetos não-ReactNode nem reasons brutos de drawerDiagnosis (prevenção React Error #31)', () => {
  const { program, targetNormalized } = getCashTsxProgramContext();
  const reactNodeViolations = [];

  for (const sourceFile of program.getSourceFiles()) {
    const normalized = path.resolve(sourceFile.fileName).toLowerCase();
    if (!targetNormalized.has(normalized)) continue;
    const rel = path.relative(ROOT_DIR, sourceFile.fileName);

    for (const diag of program.getSemanticDiagnostics(sourceFile)) {
      if (diag.code !== 2322) continue;
      const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
      if (!msg.includes("not assignable to type 'ReactNode'")) continue;
      const lineChar = diag.file && typeof diag.start === 'number'
        ? diag.file.getLineAndCharacterOfPosition(diag.start)
        : { line: 0, character: 0 };
      reactNodeViolations.push(`${rel}:${lineChar.line + 1}:${lineChar.character + 1} [TS2322] ${msg}`);
    }

    const srcText = sourceFile.getFullText();
    const rawFirstReasonRegex = /\{(?:drawer\.drawerDiagnosis|diag)\.reasons\[0\]\s*\|\|/g;
    let match;
    while ((match = rawFirstReasonRegex.exec(srcText)) !== null) {
      const lc = sourceFile.getLineAndCharacterOfPosition(match.index);
      reactNodeViolations.push(
        `${rel}:${lc.line + 1}:${lc.character + 1} [RAW_REASON_OBJECT] Renderização direta de reasons[0] ({code,title,detail}) em JSX causa React Error #31`
      );
    }

    const rawMappedReasonRegex = /(?:drawer\.drawerDiagnosis|diag)\.reasons\.map\(\s*\(\s*([A-Za-z_$][\w$]*)(?:\s*,[^)]*)?\)\s*=>\s*\(\s*<p[^>]*>[^<]*\{\s*\1\s*\}/g;
    while ((match = rawMappedReasonRegex.exec(srcText)) !== null) {
      const lc = sourceFile.getLineAndCharacterOfPosition(match.index);
      reactNodeViolations.push(
        `${rel}:${lc.line + 1}:${lc.character + 1} [RAW_REASON_MAP] Renderização direta de item de reasons ({code,title,detail}) em <p> causa React Error #31`
      );
    }
  }

  assert.deepEqual(
    reactNodeViolations,
    [],
    `Detectada renderização direta de objeto em JSX (React Error #31):\n${reactNodeViolations.join('\n')}`
  );
});
