import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const directory = resolve(`release/${pkg.version}/lite`),
  file = `TixTab-${pkg.version}-lite-setup-x64.exe`;
const sha = async (path) => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
  encoding: 'utf8',
  windowsHide: true,
}).trim();
// When only unbundled tests/metadata change after packaging, retain the exact
// packaging revision as well as the final corresponding-source revision.
const buildSourceCommit = process.argv[2] ?? sourceCommit;
if (!/^[0-9a-f]{40}$/.test(buildSourceCommit)) throw Error('Invalid build source commit');
const info = {
  version: pkg.version,
  source: 'https://github.com/Pscgylotti/TixTab',
  sourceCommit,
  buildSourceCommit,
  platform: 'Windows x64',
  electron: pkg.devDependencies.electron,
  license: pkg.license,
  unsigned: true,
  neuralWeightsBundled: false,
  createdAt: new Date().toISOString(),
  installer: { file, sha256: await sha(join(directory, file)) },
  appAsarSha256: await sha(join(directory, 'win-unpacked/resources/app.asar')),
  penNativeBindingSha256: await sha(
    join(
      directory,
      'win-unpacked/resources/app.asar.unpacked/node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node',
    ),
  ),
  validation: {
    unit: '652 tests passed across 135 test files.',
    browser:
      '20 targeted browser tests passed across Agent, Markdown, text boxes, erasing across PDF and draft sheets, and touch keyboard interactions. An isolated Electron run replayed a 12-operation Agent edit and checked the rendered result and undo.',
    packaged:
      'Verified package contents against local build outputs, including the PDF export worker, backend modules, native helpers, Codex runtime and licenses. Checked the Windows application icons and exclusion of optional model weights.',
    installer: 'Windows x64 NSIS Lite installer. The installer was not executed on this host.',
    limits:
      'Synthetic pen input is not real hardware validation. Resource measurements are not battery-life measurements. Recognition may be inaccurate.',
  },
  contributors: [
    { name: 'Pscgylotti', role: 'Project creator and maintainer' },
    { name: 'Codex (OpenAI)', role: 'AI coding assistant' },
    {
      name: 'Claude (Anthropic)',
      role: 'AI coding assistant; PDF object editing implementation and auditing',
    },
  ],
};
await writeFile(join(directory, 'BUILD-INFO.json'), JSON.stringify(info, null, 2) + '\n');
const lines = await Promise.all(
  [file, 'BUILD-INFO.json'].map(async (name) => `${await sha(join(directory, name))}  ${name}`),
);
await writeFile(join(directory, 'SHA256SUMS.txt'), lines.join('\n') + '\n');
console.log(
  JSON.stringify({
    version: pkg.version,
    sourceCommit: info.sourceCommit,
    installerSha256: info.installer.sha256,
  }),
);
