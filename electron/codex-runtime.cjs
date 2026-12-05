const fs = require('node:fs/promises');
const path = require('node:path');
const { existsSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

function pythonDirectory(userHome) {
  for (const manifest of [
    require('./runtime-homr-manifest.json'),
    require('./runtime-manifest.json'),
  ]) {
    const dir = path.join(
      userHome,
      '.surfacetab',
      'python',
      manifest.version + '-' + manifest.revision,
      'python',
    );
    if (existsSync(path.join(dir, 'python.exe'))) return dir;
  }
  return (process.env.PATH || '')
    .split(path.delimiter)
    .find(
      (dir) =>
        path.isAbsolute(dir) &&
        !/WindowsApps/i.test(dir) &&
        existsSync(path.join(dir, 'python.exe')),
    );
}

async function privateRuntime(profile, vendor, userHome) {
  const base = path.join(profile, 'codex-agent');
  const home = path.join(base, 'profile');
  const repo = path.join(base, 'python-repository');
  const state = path.join(base, 'state');
  const temp = path.join(base, 'tmp');
  const roaming = path.join(home, 'AppData', 'Roaming'),
    local = path.join(home, 'AppData', 'Local');
  for (const dir of [base, state, repo, home, temp, roaming, local]) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    if ((await fs.lstat(dir)).isSymbolicLink()) throw Error('Agent directory is a link: ' + dir);
  }
  const python = pythonDirectory(userHome);
  const exe = path.join(vendor, 'bin', 'codex.exe');
  await fs.access(exe);
  const env = {};
  for (const k of [
    'SystemRoot',
    'WINDIR',
    'ComSpec',
    'SystemDrive',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramData',
    'PROCESSOR_ARCHITECTURE',
    'NUMBER_OF_PROCESSORS',
    'USERNAME',
    'USERDOMAIN',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
  ]) {
    if (process.env[k]) env[k] = process.env[k];
  }
  Object.assign(env, {
    CODEX_HOME: state,
    HOME: home,
    USERPROFILE: home,
    APPDATA: roaming,
    LOCALAPPDATA: local,
    TEMP: temp,
    TMP: temp,
    XDG_CONFIG_HOME: roaming,
    XDG_CACHE_HOME: local,
    XDG_DATA_HOME: local,
    XDG_STATE_HOME: local,
    PYTHONNOUSERSITE: '1',
    PYTHONUTF8: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    PATH: [
      path.join(vendor, 'codex-path'),
      python,
      path.join(env.SystemRoot, 'System32'),
      path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0'),
    ]
      .filter(Boolean)
      .join(path.delimiter),
  });
  // Host config and credentials are outside the writable repository. Deny-by-default
  // reads also keep other Windows profiles and ambient Codex state outside shell tools.
  const filesystem = {
    ':root': 'deny',
    ':minimal': 'read',
    [repo]: 'write',
    [vendor]: 'read',
    ...(python ? { [python]: 'read' } : {}),
    [state]: 'deny',
  };
  const config = [
    'cli_auth_credentials_store="file"',
    'mcp_oauth_credentials_store="file"',
    'check_for_update_on_startup=false',
    'windows.sandbox="mxc"',
    'approval_policy="never"',
    'default_permissions="tixtab"',
    'permissions.tixtab.filesystem={' +
      Object.entries(filesystem)
        .map(([k, v]) => JSON.stringify(k) + '=' + JSON.stringify(v))
        .join(',') +
      '}',
    'permissions.tixtab.network.enabled=false',
    'shell_environment_policy.inherit="all"',
    'projects.' + JSON.stringify(repo) + '.trust_level="untrusted"',
  ];
  return {
    repo,
    base,
    python,
    exe,
    env,
    args: ['app-server', '--listen', 'stdio://', ...config.flatMap((v) => ['-c', v])],
  };
}

function connect(runtime, onMessage, onClose) {
  const child = spawn(runtime.exe, runtime.args, {
    cwd: runtime.base,
    env: runtime.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let sequence = 0,
    closed = false;
  const pending = new Map();
  const close = (reason) => {
    if (closed) return;
    closed = true;
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(Error(reason));
    }
    pending.clear();
    child.kill();
    onClose(reason);
  };
  child.on('error', (e) => close(e.message));
  child.once('exit', (code) => close('Codex CLI exited (' + code + ')'));
  child.stdin.on('error', (e) => close(e.message));
  child.stderr.resume();
  const send = (msg) => {
    if (closed) throw Error('Codex CLI disconnected');
    child.stdin.write(JSON.stringify(msg) + '\n');
  };
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.method) {
      onMessage(msg);
      return;
    }
    const job = pending.get(msg.id);
    if (!job) return;
    pending.delete(msg.id);
    clearTimeout(job.timer);
    if (msg.error)
      job.reject(Error(String(msg.error.message || 'Codex request failed').slice(0, 1500)));
    else job.resolve(msg.result);
  });
  return {
    send,
    close: () => close('Codex CLI disconnected'),
    request(method, params) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Error('Codex timed out: ' + method));
        }, 60000);
        pending.set(id, { timer, resolve, reject });
        try {
          send({ id, method, params });
        } catch (e) {
          clearTimeout(timer);
          pending.delete(id);
          reject(e);
        }
      });
    },
  };
}
module.exports = { privateRuntime, connect };
