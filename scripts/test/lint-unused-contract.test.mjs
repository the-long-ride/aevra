import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

test('all tsconfig lint configs enable noUnusedLocals and noUnusedParameters', () => {
  for (const file of [
    'tsconfig.typecheck.json',
    'apps/web-react/tsconfig.json',
    'apps/extension/tsconfig.json',
  ]) {
    const cfg = readJson(file);
    assert.equal(cfg.compilerOptions?.noUnusedLocals, true, `${file} missing noUnusedLocals`);
    assert.equal(
      cfg.compilerOptions?.noUnusedParameters,
      true,
      `${file} missing noUnusedParameters`,
    );
  }
});

test('lint script routes through lint:unused and CI quality gate invokes npm run lint', () => {
  const pkg = readJson('package.json');
  const workflow = readFileSync('.github/workflows/quality-gate.yml', 'utf8');
  assert.match(pkg.scripts['lint:unused'] ?? '', /tsconfig\.typecheck\.json/);
  assert.match(pkg.scripts['lint:unused'] ?? '', /apps\/web-react run typecheck/);
  assert.match(pkg.scripts['lint:unused'] ?? '', /apps\/extension\/tsconfig\.json/);
  assert.match(pkg.scripts['lint:unused'] ?? '', /lint:dead/);
  assert.match(pkg.scripts.lint ?? '', /lint:unused/);
  assert.match(pkg.scripts['test:gate'] ?? '', /npm run lint/);
  assert.match(workflow, /npm run lint/);
});

test('TypeScript unused-code flags reject unused locals and parameters', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aevra-unused-'));
  try {
    const badFile = path.join(dir, 'bad.ts');
    const okFile = path.join(dir, 'ok.ts');
    writeFileSync(
      badFile,
      'export function f(unusedParam: number) {\n  const unusedLocal = 1;\n  return 0;\n}\n',
    );
    writeFileSync(okFile, 'export function f(_ignored: number) {\n  return 1;\n}\n');

    const runTsc = (file) => {
      const cfgPath = path.join(dir, 'tsconfig.json');
      writeFileSync(
        cfgPath,
        JSON.stringify({
          compilerOptions: {
            noEmit: true,
            strict: true,
            skipLibCheck: true,
            types: [],
            noUnusedLocals: true,
            noUnusedParameters: true,
            target: 'ES2022',
          },
          files: [path.basename(file)],
        }),
      );
      return spawnSync(
        process.execPath,
        [path.resolve('node_modules/typescript/bin/tsc'), '-p', cfgPath],
        { encoding: 'utf8' },
      );
    };

    const bad = runTsc(badFile);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stdout + bad.stderr, /TS6133/);

    const ok = runTsc(okFile);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
