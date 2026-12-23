import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isPlaceholderContactName } from '../../src/utils/contactName.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const CHAT_DASHBOARD_PATH = path.join(ROOT_DIR, 'src/pages/ChatDashboard.tsx');
const MESSAGE_BUBBLE_PATH = path.join(ROOT_DIR, 'src/components/chat/MessageBubble.tsx');

function parseTsxFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  return { content, sourceFile };
}

function loadChatDashboardContactHelpers() {
  const { content, sourceFile } = parseTsxFile(CHAT_DASHBOARD_PATH);
  const targetNames = new Set([
    'getContactDisplayName',
    'formatPhoneNumber',
    'formatDisplayPhone'
  ]);
  const extractedSnippets = [];

  for (const stmt of sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && targetNames.has(stmt.name.text)) {
      const raw = content.slice(stmt.getStart(sourceFile), stmt.getEnd());
      extractedSnippets.push(raw.replace(/^export\s+/, ''));
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && targetNames.has(decl.name.text)) {
          const raw = content.slice(stmt.getStart(sourceFile), stmt.getEnd());
          extractedSnippets.push(raw.replace(/^export\s+/, ''));
        }
      }
    }
  }

  assert.equal(
    extractedSnippets.length,
    3,
    `Expected to extract getContactDisplayName, formatPhoneNumber, and formatDisplayPhone from ChatDashboard.tsx, found ${extractedSnippets.length}`
  );

  const combinedTs = `
    ${extractedSnippets.join('\n\n')}
    return { getContactDisplayName, formatPhoneNumber, formatDisplayPhone };
  `;

  const transpiled = ts.transpileModule(combinedTs, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext
    }
  }).outputText;

  const factory = new Function('isPlaceholderContactName', transpiled);
  return factory(isPlaceholderContactName);
}

test('AST Audit — zero single-arg getContactDisplayName calls or contact-object .trim() risks in ChatDashboard.tsx and MessageBubble.tsx', () => {
  const forbiddenObjectReceivers = new Set([
    'activeChat',
    'contact',
    'c',
    'participantContact',
    'quotedContact',
    'otherUnreadInfo.latestContact',
    'targetChatSnapshot'
  ]);

  for (const filePath of [CHAT_DASHBOARD_PATH, MESSAGE_BUBBLE_PATH]) {
    const relPath = path.relative(ROOT_DIR, filePath);
    const { content, sourceFile } = parseTsxFile(filePath);
    const getContactCalls = [];
    const badGetContactCalls = [];
    const unsafeTrimCalls = [];

    function visit(node) {
      if (ts.isCallExpression(node)) {
        if (ts.isIdentifier(node.expression) && node.expression.text === 'getContactDisplayName') {
          const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          const callText = node.getText(sourceFile);
          getContactCalls.push({ line: line + 1, argsCount: node.arguments.length, callText });

          if (node.arguments.length < 3) {
            badGetContactCalls.push(`${relPath}:${line + 1} -> ${callText}`);
          } else {
            const firstArgText = node.arguments[0].getText(sourceFile).trim();
            if (forbiddenObjectReceivers.has(firstArgText)) {
              badGetContactCalls.push(
                `${relPath}:${line + 1} passes contact object as 1st arg -> ${callText}`
              );
            }
          }
        }

        if (
          (ts.isPropertyAccessExpression(node.expression) ||
            (ts.isPropertyAccessChain && ts.isPropertyAccessChain(node.expression))) &&
          node.expression.name.text === 'trim'
        ) {
          const receiverText = node.expression.expression.getText(sourceFile).trim();
          const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          if (forbiddenObjectReceivers.has(receiverText)) {
            unsafeTrimCalls.push(`${relPath}:${line + 1} -> ${node.getText(sourceFile)}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);

    assert.ok(getContactCalls.length > 0, `Expected getContactDisplayName calls in ${relPath}`);
    assert.deepEqual(
      badGetContactCalls,
      [],
      `Found invalid getContactDisplayName call(s): ${badGetContactCalls.join('; ')}`
    );
    assert.deepEqual(
      unsafeTrimCalls,
      [],
      `Found unsafe .trim() call(s) on contact object: ${unsafeTrimCalls.join('; ')}`
    );

    if (filePath === CHAT_DASHBOARD_PATH) {
      assert.ok(
        content.includes(
          "chatMode === 'ai_steering'"
        ),
        'ChatDashboard.tsx must contain the Conversar com IA (ai_steering) workspace branch'
      );
      assert.ok(
        !content.includes('getContactDisplayName(activeChat)'),
        'ChatDashboard.tsx must never call getContactDisplayName(activeChat) with the contact object'
      );
    }
  }
});

test('Runtime Safety — getContactDisplayName handles strings, null/undefined/numbers, and full activeChat objects without ever throwing TypeError: .trim is not a function', () => {
  const { getContactDisplayName } = loadChatDashboardContactHelpers();

  // 1. Standard (name, pushName, phone) strings
  assert.equal(
    getContactDisplayName('  Cristina Barreto  ', 'Cris', '5511988887777'),
    'Cristina Barreto'
  );
  assert.equal(
    getContactDisplayName('   ', '  Ronaldo Push  ', '5511975960999'),
    'Ronaldo Push'
  );
  assert.equal(
    getContactDisplayName('Cliente', 'Novo Contato', '5511947758860'),
    '(11) 94775-8860'
  );
  assert.equal(
    getContactDisplayName('undefined', 'null', 'NO_PHONE_abc123'),
    'Contato Sem Telefone'
  );
  assert.equal(getContactDisplayName('', '', ''), 'Contato Desconhecido');

  // 2. Null, undefined, numbers, booleans, arrays (never throws .trim is not a function)
  assert.equal(getContactDisplayName(null, undefined, null), 'Contato Desconhecido');
  assert.equal(getContactDisplayName(undefined, null, 5511988887777), '(11) 98888-7777');
  assert.equal(getContactDisplayName(123456, true, false), '123456');
  assert.equal(getContactDisplayName([], undefined, undefined), 'Contato Desconhecido');

  // 3. Full activeChat Contact object passed accidentally as first argument
  assert.equal(
    getContactDisplayName({
      id: 'contact-1',
      custom_name: '  Maria Clara  ',
      name: '5511999991111',
      push_name: 'Maria',
      phone: '5511999991111'
    }),
    'Maria Clara'
  );

  assert.equal(
    getContactDisplayName({
      id: 'contact-2',
      custom_name: '',
      name: 'Cliente',
      push_name: '  João da Silva  ',
      phone: '5511977776666'
    }),
    'João da Silva'
  );

  assert.equal(
    getContactDisplayName({
      id: 'contact-3',
      custom_name: null,
      name: 'Novo Contato',
      push_name: null,
      phone: '5511947758860@s.whatsapp.net'
    }),
    '(11) 94775-8860'
  );

  assert.equal(
    getContactDisplayName({
      id: 'contact-4',
      custom_name: null,
      name: null,
      push_name: null,
      phone: 'NO_PHONE_888'
    }),
    'Contato Sem Telefone'
  );

  assert.equal(getContactDisplayName({}), 'Contato Desconhecido');
});

test('Runtime Safety — formatPhoneNumber and formatDisplayPhone safely handle strings, JIDs, numbers, null/undefined, and objects', () => {
  const { formatPhoneNumber, formatDisplayPhone } = loadChatDashboardContactHelpers();

  assert.equal(formatPhoneNumber('5511947758860@s.whatsapp.net'), '(11) 94775-8860');
  assert.equal(formatPhoneNumber(5511975960999), '(11) 97596-0999');
  assert.equal(formatPhoneNumber({ phone: '5511988887777' }), '(11) 98888-7777');
  assert.equal(formatPhoneNumber(null), '');
  assert.equal(formatPhoneNumber(undefined), '');
  assert.equal(formatPhoneNumber({}), '');

  assert.equal(formatDisplayPhone('5511947758860'), '(11) 94775-8860');
  assert.equal(formatDisplayPhone('551134567890'), '(11) 3456-7890');
  assert.equal(formatDisplayPhone(5511975960999), '(11) 97596-0999');
  assert.equal(formatDisplayPhone({ phone: '5511988887777@s.whatsapp.net' }), '(11) 98888-7777');
  assert.equal(formatDisplayPhone(null), '');
  assert.equal(formatDisplayPhone(undefined), '');
  assert.equal(formatDisplayPhone({}), '');
});
