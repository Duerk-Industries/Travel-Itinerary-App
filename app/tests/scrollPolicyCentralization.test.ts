import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

it('routes app scroll views and virtualized lists through the shared scrolling policy', () => {
  const appRoot = path.resolve(__dirname, '..');
  const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) return ['tests', 'e2e', 'node_modules', '.expo', 'dist'].includes(entry.name)
      ? [] : sources(path.join(dir, entry.name));
    return /\.tsx?$/.test(entry.name) ? [path.join(dir, entry.name)] : [];
  });
  const violations: string[] = [];
  for (const file of sources(appRoot)) {
    if (['SharedScrollView.tsx', 'SharedFlatList.tsx'].includes(path.basename(file))) continue;
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
        || statement.moduleSpecifier.text !== 'react-native') continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const binding of bindings.elements) {
        if (!binding.isTypeOnly && !statement.importClause?.isTypeOnly
          && ['ScrollView', 'FlatList', 'SectionList'].includes((binding.propertyName ?? binding.name).text)) {
          violations.push(path.relative(appRoot, file));
        }
      }
    }
  }
  expect(violations).toEqual([]);
});
