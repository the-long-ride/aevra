import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const workflow = readFileSync('.github/workflows/quality-gate.yml', 'utf8');
const nodeRunner = readFileSync('scripts/test.mjs', 'utf8');
const coverageRunner = readFileSync('scripts/test-coverage-node.mjs', 'utf8');
const gitignore = readFileSync('.gitignore', 'utf8');

test('full repository gate runs each expensive validation path once', () => {
  const gate = pkg.scripts['test:gate'];
  for (const command of [
    'format:check',
    'lint',
    'typecheck',
    'test:scripts',
    'test:coverage',
    'npm run build',
    'test:package',
    'test:ui-parity:only',
  ]) {
    assert.match(gate, new RegExp(command.replace(':', '\\:')));
  }
  assert.doesNotMatch(gate, /npm test(?:\s|$)/);
  assert.equal(pkg.scripts['test:scripts'], 'node scripts/test.mjs scripts');
  assert.equal(pkg.scripts['test:package'], 'node scripts/verify-package-runtime.mjs');
  assert.equal(pkg.scripts['test:ui-parity:only'], 'playwright test');
  assert.match(pkg.scripts['test:portability'], /npm run build && npm run test:package/);
  assert.match(pkg.scripts['test:ui-parity'], /npm run build/);
  assert.match(pkg.scripts['test:ui-parity'], /test:ui-parity:only/);
  assert.equal(pkg.scripts.prepack, 'npm run build');
  assert.equal(pkg.scripts.prepare, undefined);
  assert.equal(pkg.scripts.prepublishOnly, undefined);
});

test('quality gate parallelizes validation and runs portability across Windows macOS and Linux', () => {
  assert.match(workflow, /pull_request:/);
  // Branch pushes are covered by their pull request; main always runs in full.
  assert.match(workflow, /push:\s*\n\s*branches:\s*\n\s*-\s*main\s*\n/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /ubuntu-latest/);
  assert.match(workflow, /windows-latest/);
  assert.match(workflow, /macos-latest/);
  assert.match(workflow, /static-checks:/);
  assert.match(workflow, /node-coverage:/);
  assert.match(workflow, /web-coverage:/);
  assert.match(workflow, /browser-parity:/);
  assert.match(workflow, /portability:/);
  assert.match(workflow, /os: \[windows-latest, macos-latest, ubuntu-latest\]/);
  assert.match(workflow, /actions\/checkout@v6/);
  assert.match(workflow, /actions\/setup-node@v6/);
  assert.match(workflow, /node-version:\s*24/);
  assert.match(workflow, /cancel-in-progress:\s*true/);
  assert.match(workflow, /npm ci --ignore-scripts/);
  assert.match(workflow, /npm run test:scripts/);
  assert.match(workflow, /npm run test:coverage:node/);
  assert.match(workflow, /npm run test:coverage:web/);
  assert.match(workflow, /npm run test:ui-parity:only/);
  assert.match(workflow, /npm run test:portability/);
  const nodeCoverage = workflow.slice(
    workflow.indexOf('  node-coverage:'),
    workflow.indexOf('  web-coverage:'),
  );
  const portability = workflow.slice(
    workflow.indexOf('  portability:'),
    workflow.indexOf('  desktop-helper:'),
  );
  assert.match(nodeCoverage, /playwright install --with-deps chromium/);
  assert.match(portability, /playwright install chromium/);
  assert.doesNotMatch(workflow, /npm run test:gate/);
  assert.doesNotMatch(workflow, /ci-skip|Exclude unchanged|mv packages\/executor\/test/);
});

test('pull requests run only the jobs their changed areas need', () => {
  assert.match(workflow, /  changes:[\s\S]*fetch-depth: 0[\s\S]*node scripts\/ci-changes\.mjs/);
  assert.match(workflow, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  const start = (name) => workflow.search(new RegExp(`^  ${name}:\\r?$`, 'm'));
  const job = (name, next) => workflow.slice(start(name), start(next));
  assert.doesNotMatch(job('static-checks', 'node-coverage'), /if:/);
  for (const [name, next, area] of [
    ['node-coverage', 'web-coverage', 'node'],
    ['web-coverage', 'extension', 'web'],
    ['extension', 'browser-parity', 'extension'],
    ['browser-parity', 'portability', 'web'],
    ['portability', 'desktop-helper', 'node'],
    ['desktop-helper', 'gate', 'helper'],
  ]) {
    assert.match(
      job(name, next),
      new RegExp(`if: needs\\.changes\\.outputs\\.${area} == 'true'`),
      name,
    );
  }
});

test('one always-running result job fails on any failed or cancelled job', () => {
  const gate = workflow.slice(workflow.indexOf('  gate:'));
  assert.match(gate, /if: always\(\)/);
  for (const name of [
    'changes',
    'static-checks',
    'node-coverage',
    'web-coverage',
    'extension',
    'browser-parity',
    'portability',
    'desktop-helper',
  ]) {
    assert.match(gate, new RegExp(`- ${name}\\r?\\n`), name);
  }
  assert.match(gate, /join\(needs\.\*\.result, ' '\)/);
  assert.match(gate, /failure \|\| "\$result" == cancelled/);
});

test('quality gate builds native helpers on all supported desktop operating systems', () => {
  const helper = workflow.slice(workflow.indexOf('  desktop-helper:'), workflow.indexOf('  gate:'));
  assert.match(helper, /os: \[windows-latest, macos-latest, ubuntu-latest\]/);
  assert.match(helper, /cargo build --locked --release/);
  assert.match(helper, /cargo test --locked --release/);
  assert.match(helper, /Swatinem\/rust-cache@v2/);
  assert.match(helper, /desktop-helper-\$\{\{ steps\.package\.outputs\.slug \}\}/);
  assert.match(helper, /libwayland-dev/);
  assert.match(helper, /libxkbcommon-dev/);
});

test('node coverage batches tests, merges one complete V8 report, and requires 85 percent', () => {
  assert.match(coverageRunner, /TEST_BATCH_SIZE\s*=\s*20/);
  assert.match(coverageRunner, /NODE_V8_COVERAGE/);
  assert.match(coverageRunner, /toolEntries\.c8,\s*'report'/s);
  assert.match(coverageRunner, /--check-coverage/);
  for (const metric of ['--lines', '--statements', '--functions', '--branches']) {
    assert.match(coverageRunner, new RegExp(`${metric}',\\s*'85'`));
  }
  assert.match(gitignore, /^\.coverage-v8\/$/m);
});

test('node test runners bound leaked handles and identify the suspect files', () => {
  assert.match(nodeRunner, /TEST_RUN_TIMEOUT_MS\s*=\s*120_000/);
  assert.match(coverageRunner, /TEST_BATCH_TIMEOUT_MS\s*=\s*120_000/);
  for (const runner of [nodeRunner, coverageRunner]) {
    assert.match(runner, /ETIMEDOUT/);
    assert.match(runner, /Suspect files/);
  }
});

test('release publishes only an exact SHA already validated by the quality workflow', () => {
  const releaseWorkflow = readFileSync('.github/workflows/release.yml', 'utf8');
  assert.match(releaseWorkflow, /tags:\s*\n\s*-\s*['"]v\*\.\*\.\*['"]/);
  assert.match(releaseWorkflow, /workflow_dispatch:/);
  assert.match(releaseWorkflow, /actions\/checkout@v6/);
  assert.match(releaseWorkflow, /actions\/setup-node@v6/);
  assert.match(releaseWorkflow, /node-version:\s*24/);
  assert.match(releaseWorkflow, /id-token:\s*write/);
  assert.match(releaseWorkflow, /actions:\s*read/);
  assert.match(releaseWorkflow, /wait-for-quality-gate:/);
  assert.match(releaseWorkflow, /quality-gate\.yml\/runs/);
  assert.match(releaseWorkflow, /head_sha=.*RELEASE_SHA/);
  assert.match(releaseWorkflow, /WAIT_SECONDS=7200/);
  assert.match(releaseWorkflow, /sleep 30/);
  assert.match(releaseWorkflow, /\.event == "push"/);
  assert.match(releaseWorkflow, /STATUS.*==.*"completed"/);
  assert.match(releaseWorkflow, /CONCLUSION.*!=.*"success"/);
  assert.match(releaseWorkflow, /needs: wait-for-quality-gate/);
  assert.match(releaseWorkflow, /needs\.wait-for-quality-gate\.outputs\.run-id/);
  assert.doesNotMatch(releaseWorkflow, /pull_request_review|reviews\/|review\.state/);
  assert.match(releaseWorkflow, /npm ci --ignore-scripts/);
  assert.match(releaseWorkflow, /npm publish --provenance --access public/);
  assert.match(releaseWorkflow, /contents:\s*write/);
  assert.match(releaseWorkflow, /node scripts\/release-notes\.mjs/);
  assert.match(releaseWorkflow, /gh release create/);
  assert.doesNotMatch(releaseWorkflow, /playwright install/);
  assert.doesNotMatch(releaseWorkflow, /npm run test:gate/);
  assert.doesNotMatch(releaseWorkflow, /npm run build/);
});

test('the gate builds and publishes the extension archive the CLI asks for', () => {
  assert.match(workflow, /npm run test:extension/);
  assert.match(workflow, /npm run build:extension/);
  assert.match(workflow, /name: aevra-extension/);
  assert.match(workflow, /aevra-extension\.zip/);
  assert.match(workflow, /aevra-extension-firefox\.zip/);
  assert.match(workflow, /if-no-files-found: error/);
});

test('release stages and publishes the validated native helper artifacts', () => {
  const releaseWorkflow = readFileSync('.github/workflows/release.yml', 'utf8');
  assert.match(releaseWorkflow, /--pattern 'desktop-helper-\*'/);
  assert.match(releaseWorkflow, /stage-desktop-helpers\.mjs helper-artifacts dist\/helper/);
  assert.match(releaseWorkflow, /desktop-helper-release-assets\/\*/);
  assert.ok(pkg.files.includes('dist/helper'));
});

test('the release attaches the extension the gate built, never a fresh build', () => {
  const releaseWorkflow = readFileSync('.github/workflows/release.yml', 'utf8');
  // The no-rebuild rule above is what forces this: the asset has to come out of
  // the run that already passed at the release SHA.
  assert.match(releaseWorkflow, /gh run download/);
  assert.match(releaseWorkflow, /--name aevra-extension/);
  assert.match(releaseWorkflow, /gh release upload/);
  assert.match(releaseWorkflow, /aevra-extension\.zip/);
  assert.match(releaseWorkflow, /aevra-extension-firefox\.zip/);
});

test('nothing signs a crx, because a browser would refuse to install one', () => {
  const releaseWorkflow = readFileSync('.github/workflows/release.yml', 'utf8');
  const packer = readFileSync('scripts/pack-extension.mjs', 'utf8');
  for (const source of [workflow, releaseWorkflow]) {
    assert.doesNotMatch(source, /\.crx/);
    assert.doesNotMatch(source, /CRX_PRIVATE_KEY|AEVRA_CRX_KEY/);
  }
  // Matched on what the packer does rather than on the word: its comment
  // explains why there is no signed package, and that explanation should stay.
  assert.doesNotMatch(packer, /aevra-extension\.crx/);
  assert.doesNotMatch(packer, /createSign|generateKeyPair|privateKey/);
  // A stored, sorted, fixed-timestamp archive is byte-identical for identical
  // input, which is what lets a published download be checked against source.
  assert.match(readFileSync('scripts/lib/zip.mjs', 'utf8'), /0x0021/);
});

test('native helper CI enforces Rust format/strict Clippy and explicit Node 24', () => {
  const jobs = workflow.replaceAll('\r\n', '\n');
  const helper = jobs.slice(jobs.indexOf('  desktop-helper:'), jobs.indexOf('  wayland-gnome:'));
  assert.match(helper, /cargo fmt --check/);
  assert.match(helper, /cargo clippy --all-targets --locked -- -D warnings/);
  assert.match(helper, /rustup toolchain install stable.*--component rustfmt.*--component clippy/);
  for (const [name, next] of [
    ['changes', 'static-checks'],
    ['desktop-helper', 'wayland-gnome'],
    ['wayland-gnome', 'wayland-kde'],
  ]) {
    const job = jobs.slice(jobs.indexOf(`  ${name}:`), jobs.indexOf(`  ${next}:`));
    assert.match(job, /uses: actions\/setup-node@v6/);
    assert.match(job, /node-version: 24/);
  }
});

test('package runtime check can fetch registry metadata for the packed dependencies', () => {
  const verifier = readFileSync('scripts/verify-package-runtime.mjs', 'utf8');
  // npm ci caches tarballs, not registry metadata, so an --offline install of the packed tarball
  // fails with ENOTCACHED on a fresh runner.
  assert.doesNotMatch(verifier, /'--offline'/);
  assert.match(verifier, /'--prefer-offline'/);
});

test('Code Mode runner is required in portability before release collects validated artifacts', () => {
  const portability = workflow.slice(
    workflow.indexOf('  portability:'),
    workflow.indexOf('  desktop-helper:'),
  );
  assert.match(portability, /rustup toolchain install 1\.97\.1[^\n]*wasm32-wasip1/);
  assert.match(
    portability,
    /RUSTUP_TOOLCHAIN=1\.97\.1 npm run build:code-mode[\s\S]*npm run test:portability[\s\S]*AEVRA_REQUIRE_CODE_MODE_TESTS: '1'/,
  );
  assert.match(
    portability,
    /code-mode-runner-\$\{\{ runner\.os \}\}[\s\S]*if-no-files-found: error/,
  );
  const release = readFileSync('.github/workflows/release.yml', 'utf8');
  assert.match(
    release,
    /gh run download "\$QUALITY_GATE_RUN_ID" --pattern 'code-mode-runner-\*'[\s\S]*stage-code-mode-runners[\s\S]*npm publish --provenance/,
  );
});
