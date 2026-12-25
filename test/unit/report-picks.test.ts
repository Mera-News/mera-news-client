// An error report or breadcrumb travels with the account id, so its data must never name what the
// reader picked or is reading: a publication, source, article, cluster, story or place.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import ts from 'typescript';

const LIB = join(__dirname, '../../lib');
const REPORT = /^(logger|ctx\.logger|Sentry)\.(info|warn|error|captureException|captureMessage|addBreadcrumb)$|reportQueryError$/;
const PICK_KEY = /^(publisher|publication|source|article|suggestion|candidate|cluster|stableCluster|story|place)(Id|Ids|Name|Names|Key)$|^(countryCode|country|city)$/;
// An article row's id is its article id, whatever the key is called.
const PICK_VALUE = /\b(candidate|c|call|anchor)\.id\b|\bserverId\b|\$\{id\}/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : files(path);
    return /\.tsx?$/.test(e.name) ? [path] : [];
  });
}

function offenders(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const flag = (node: ts.Node) =>
    found.push(`${path.slice(LIB.length + 1)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.getText()}`);
  const inArgs = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      if (PICK_KEY.test(node.name.getText())) return flag(node);
      if (ts.isPropertyAssignment(node) && PICK_VALUE.test(node.initializer.getText())) return flag(node);
    }
    if (ts.isTemplateExpression(node) && PICK_VALUE.test(node.getText())) return flag(node);
    ts.forEachChild(node, inArgs);
  };
  const walk = (node: ts.Node) => {
    if (ts.isCallExpression(node) && REPORT.test(node.expression.getText().replace(/\?\./g, '.'))) node.arguments.forEach(inArgs);
    ts.forEachChild(node, walk);
  };
  walk(source);
  return found;
}

it('no report or breadcrumb names a publication, source, article, cluster, story or place', () => {
  expect(files(LIB).flatMap(offenders)).toEqual([]);
});
