import { execFileSync } from 'node:child_process';
import path from 'node:path';
if (process.platform === 'win32') {
  const options = { windowsHide: true, encoding: 'utf8' };
  const install = execFileSync(
    path.join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio/Installer/vswhere.exe'),
    [
      '-latest',
      '-products',
      '*',
      '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property',
      'installationPath',
    ],
    options,
  ).trim();
  const cmake = path.join(
    install,
    'Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe',
  );
  const out = '.cache/project-drag';
  execFileSync(cmake, ['-S', 'native/project-drag', '-B', out, '-A', 'x64'], options);
  execFileSync(cmake, ['--build', out, '--config', 'Release'], { ...options, stdio: 'inherit' });
}
