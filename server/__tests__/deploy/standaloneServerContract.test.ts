import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { CLIENT_EVENTS, SERVER_EVENTS } from '../../src/socket/messaging';
import { CLIENT_EVENTS as sharedClientEvents, SERVER_EVENTS as sharedServerEvents } from '../../../packages/messaging/src/events';

const root = path.resolve(__dirname, '../..');

it('keeps the server-local socket event names aligned with the client contract', () => {
  expect(CLIENT_EVENTS).toEqual(sharedClientEvents);
  expect(SERVER_EVENTS).toEqual(sharedServerEvents);
});

it('does not import workspace-only packages into the standalone server build', () => {
  const workspace = JSON.parse(fs.readFileSync(path.join(root, '../package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const workspaceNames = workspace.workspaces.map((directory: string) =>
    JSON.parse(fs.readFileSync(path.join(root, '..', directory, 'package.json'), 'utf8')).name as string);
  const sources = (directory: string): string[] => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sources(path.join(directory, entry.name))
      : entry.name.endsWith('.ts') ? [path.join(directory, entry.name)] : []);
  const violations: string[] = [];
  for (const file of sources(path.join(root, 'src'))) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      let specifier: string | undefined;
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
        && ts.isStringLiteral(node.moduleSpecifier)) specifier = node.moduleSpecifier.text;
      if (ts.isCallExpression(node) && (node.expression.getText(source) === 'require' || node.expression.kind === ts.SyntaxKind.ImportKeyword)
        && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) specifier = node.arguments[0].text;
      if (specifier && workspaceNames.some((name: string) => specifier === name || specifier.startsWith(`${name}/`))) {
        const dependency = Object.keys(manifest.dependencies ?? {}).find(name => specifier === name || specifier.startsWith(`${name}/`));
        if (!dependency || /^(file:|workspace:)/.test(manifest.dependencies[dependency])) {
          violations.push(`${path.relative(root, file)}: ${specifier}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(violations).toEqual([]);
});
