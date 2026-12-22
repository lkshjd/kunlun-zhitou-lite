const ts = require('typescript');
const { readFileSync, readdirSync } = require('node:fs');
const { join, relative, sep } = require('node:path');
const { runInNewContext } = require('node:vm');

const exposure = {};
const invoked = new Set();
const sent = new Set();
const ipcRenderer = {
  invoke(channel) { invoked.add(channel); return Promise.resolve(); },
  send(channel) { sent.add(channel); },
  on() {},
  removeListener() {},
};
runInNewContext(readFileSync('electron/preload.cjs', 'utf8'), {
  require: () => ({
    ipcRenderer,
    contextBridge: { exposeInMainWorld(name, value) { exposure[name] = value; } },
  }),
  process: { platform: process.platform },
});

function leaves(value, prefix = '') {
  return Object.entries(value).flatMap(([key, item]) => {
    const name = prefix ? prefix + '.' + key : key;
    return item && typeof item === 'object' ? leaves(item, name) : [[name, item]];
  });
}

const surfaces = new Map(Object.entries(exposure).map(([name, value]) => [name, new Map(leaves(value))]));
const exposed = surfaces.get('yibiao');
const upstream = process.argv.includes('--upstream');
const src = upstream ? '.cache/frontend-upstream/client/src' : 'src';
const aliases = new Set([...surfaces.keys(), 'electronAPI']);
const matching = [];
const missing = [];

function walkFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => (
    entry.isDirectory() ? walkFiles(join(directory, entry.name)) : [join(directory, entry.name)]
  ));
}

const files = walkFiles(src).filter(file => /\.(?:[cm]?ts|tsx|mjs|js)$/.test(file));
const program = ts.createProgram(files, {
  allowJs: true,
  noResolve: true,
  noLib: true,
  jsx: ts.JsxEmit.Preserve,
});
const checker = program.getTypeChecker();

function annotatedPath(type) {
  if (!type) return undefined;
  if (ts.isTypeReferenceNode(type) && type.typeName.getText() === 'DesktopBridge') return ['yibiao'];
  if (ts.isImportTypeNode(type) && type.qualifier?.getText() === 'DesktopBridge') return ['yibiao'];
  if (ts.isIndexedAccessTypeNode(type) && ts.isLiteralTypeNode(type.indexType) && ts.isStringLiteral(type.indexType.literal)) {
    const base = annotatedPath(type.objectType);
    return base && [...base, type.indexType.literal.text];
  }
  return undefined;
}

function bridgePath(node, visited = new Set()) {
  if (!node || visited.has(node)) return undefined;
  visited.add(node);
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)) {
    return bridgePath(node.expression, visited);
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const name = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : node.argumentExpression && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text;
    if (name && ts.isIdentifier(node.expression) && ['window', 'globalThis'].includes(node.expression.text)) {
      return aliases.has(name) ? [name] : undefined;
    }
    const base = bridgePath(node.expression, visited);
    return base && [...base, name || '<dynamic>'];
  }
  if (!ts.isIdentifier(node)) return undefined;
  const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (!declaration) return undefined;
  if (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration)) {
    return bridgePath(declaration.initializer, visited) ?? annotatedPath(declaration.type ?? ts.getJSDocType(declaration));
  }
  if (ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent)) {
    const owner = declaration.parent.parent;
    const key = declaration.propertyName ?? declaration.name;
    if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) {
      const base = bridgePath(owner.initializer, visited);
      if (base) return [...base, key.text];
      if (owner.type && ts.isTypeLiteralNode(owner.type)) {
        const property = owner.type.members.find(member => member.name?.getText() === key.text);
        return annotatedPath(property?.type);
      }
    }
  }
  return undefined;
}

for (const source of program.getSourceFiles().filter(file => !file.isDeclarationFile)) {
  function visit(node) {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const [alias, ...tokens] = bridgePath(node) ?? [];
      if (alias && tokens.length) {
        const name = tokens.join('.');
        const surface = surfaces.get(alias) ?? (upstream ? exposed : new Map());
        const isLeaf = surface.has(name);
        const isNamespace = [...surface.keys()].some(method => method.startsWith(name + '.'));
        if (!isNamespace) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          const record = { file: relative(src, source.fileName).split(sep).join('/'), line: line + 1, alias, method: name };
          (isLeaf ? matching : missing).push(record);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

const declaration = program.getSourceFiles().find(file => file.fileName.endsWith('/types/electron-api.d.ts'));
const desktopBridge = declaration?.statements.find(statement => ts.isInterfaceDeclaration(statement) && statement.name.text === 'DesktopBridge');
function declaredLeaves(members, prefix = '') {
  return members.flatMap(member => {
    const name = prefix + member.name.getText();
    return member.type && ts.isTypeLiteralNode(member.type) ? declaredLeaves(member.type.members, name + '.') : [name];
  });
}
const declared = new Set(desktopBridge ? declaredLeaves(desktopBridge.members) : []);
const declarationDrift = upstream ? [] : [
  ...[...exposed.keys()].filter(method => !declared.has(method)).map(method => 'missing ' + method),
  ...[...declared].filter(method => !exposed.has(method)).map(method => 'unexpected ' + method),
];
const usedMethods = new Set(matching.map(({ method }) => method));
for (const method of usedMethods) {
  const fn = exposed.get(method);
  if (typeof fn === 'function') fn(() => {});
}
const { ipc } = require('../tests/refactor-contracts.snapshot.json');
const main = readFileSync('electron/main.cjs', 'utf8');
const handlers = new Set([...ipc.handlers, ...Array.from(main.matchAll(/ipcMain\.handle\('([^']+)'/gu), match => match[1])]);
const missingHandlers = [
  ...[...invoked].filter(channel => !handlers.has(channel)),
  ...[...sent].filter(channel => !ipc.listeners.includes(channel)),
];

const unique = records => [...new Map(records.map(row => [row.file + ':' + row.line + ':' + row.alias + ':' + row.method, row])).values()];
const summary = {
  exposed: [...exposed.keys()].sort(),
  matching: unique(matching),
  missing: unique(missing),
  invoked: [...invoked].sort(),
  missingHandlers,
  declarationDrift,
};
if (process.argv.includes('--json')) console.log(JSON.stringify(summary, null, 2));
else {
  for (const row of summary.missing) console.error(row.file + ':' + row.line + ': ' + row.alias + '.' + row.method);
  for (const channel of missingHandlers) console.error('Missing main IPC registration: ' + channel);
  for (const method of declarationDrift) console.error('Bridge declaration: ' + method);
  console.log('IPC audit: ' + summary.matching.length + ' matched references, ' + usedMethods.size + ' members, ' +
    invoked.size + ' invoke channels; ' + summary.missing.length + ' missing references, ' + missingHandlers.length + ' missing handlers, ' + declarationDrift.length + ' declaration differences');
}
if (!upstream && (missing.length || missingHandlers.length || declarationDrift.length)) process.exitCode = 1;
