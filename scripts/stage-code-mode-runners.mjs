import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const families = { Linux: 'linux', macOS: 'darwin', Windows: 'win32' };
const source = process.argv[2];
if (!source) throw new Error('Use stage-code-mode-runners.mjs <downloaded CI artifact root>.');
for (const [runnerOS, platform] of Object.entries(families)) {
  const artifact = join(source, 'code-mode-runner-' + runnerOS);
  const folder = readdirSync(artifact, { withFileTypes: true });
  const match = new RegExp('^' + platform + '-(x64|arm64)$');
  if (folder.length !== 1 || !folder[0].isDirectory() || !match.test(folder[0].name)) {
    throw new Error('Missing or unexpected authenticated CI runner for ' + platform);
  }
  const dirname = folder[0].name;
  const native = platform === 'win32' ? 'aevra-code-mode.exe' : 'aevra-code-mode';
  const files = join(artifact, dirname);
  const binary = join(files, native);
  const manifest = join(files, 'manifest.json');
  const info = lstatSync(binary);
  const metadata = lstatSync(manifest);
  if (
    !info.isFile() ||
    info.size === 0 ||
    info.size > 96 * 1024 * 1024 ||
    !metadata.isFile() ||
    metadata.size > 1024
  ) {
    throw new Error('Unexpected Code Mode artifact extent for ' + dirname);
  }
  const record = JSON.parse(readFileSync(manifest, 'utf8'));
  const hash = createHash('sha256').update(readFileSync(binary)).digest('hex');
  if (record?.protocol !== 1 || record?.sha256 !== hash)
    throw new Error('Code Mode artifact integrity failed for ' + dirname);
  const destination = join('code-mode-bin', dirname);
  mkdirSync(destination, { recursive: true });
  copyFileSync(binary, join(destination, native));
  copyFileSync(manifest, join(destination, 'manifest.json'));
  chmodSync(join(destination, native), 0o755);
}
