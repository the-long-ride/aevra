import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const guest = join(root, 'tooling/code-mode/guest');
const runner = join(root, 'tooling/code-mode/runner');
const wasm = join(guest, 'target/wasm32-wasip1/release/aevra-code-mode-guest.wasm');
const executable = process.platform === 'win32' ? 'aevra-code-mode.exe' : 'aevra-code-mode';
const precompiler =
  process.platform === 'win32' ? 'aevra-code-mode-compile.exe' : 'aevra-code-mode-compile';
const precompiled = join(runner, 'target', 'guest.cwasm');
function build(project, extra, env = process.env) {
  const done = spawnSync(
    'cargo',
    [
      'build',
      '--locked',
      '--release',
      '--target-dir',
      join(project, 'target'),
      '--manifest-path',
      join(project, 'Cargo.toml'),
      ...extra,
    ],
    { cwd: root, env, stdio: 'inherit' },
  );
  if (done.error) throw done.error;
  if (done.status !== 0) process.exit(done.status ?? 1);
}
build(guest, ['--target', 'wasm32-wasip1']);
build(runner, ['--bin', 'aevra-code-mode-compile', '--features', 'compile-guest']);
const compile = spawnSync(join(runner, 'target/release', precompiler), [wasm, precompiled], {
  cwd: root,
  stdio: 'inherit',
});
if (compile.error) throw compile.error;
if (compile.status !== 0) process.exit(compile.status ?? 1);
build(runner, ['--bin', 'aevra-code-mode', '--features', 'embedded-guest'], {
  ...process.env,
  AEVRA_CODE_MODE_PRECOMPILED: precompiled,
});
const dir = join(root, 'code-mode-bin', process.platform + '-' + process.arch);
const target = join(dir, executable);
mkdirSync(dir, { recursive: true });
copyFileSync(join(runner, 'target/release', executable), target);
chmodSync(target, 0o755);
writeFileSync(
  join(dir, 'manifest.json'),
  JSON.stringify({
    protocol: 1,
    sha256: createHash('sha256').update(readFileSync(target)).digest('hex'),
  }) + '\n',
);
console.log('Staged local Code Mode runner:', target);
