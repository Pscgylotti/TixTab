const {
  app,
  BrowserWindow,
  session,
  protocol,
  net,
  shell,
  ipcMain,
  powerMonitor,
  powerSaveBlocker,
  nativeTheme,
  safeStorage,
  screen,
  dialog,
  clipboard,
  nativeImage,
  Menu,
} = require('electron');
const { attachNativePen } = require('./pen-native.cjs');
const { createPenHaptics } = require('./pen-haptics.cjs');
const penHapticWindows = new Map();
const { createProviderVault } = require('./provider-vault.cjs');
const { lowerPriority } = require('./low-priority.cjs');
const { createDesktopShortcut } = require('./desktop-shortcut.cjs');
const { createProviderRelay } = require('./provider-relay.cjs');
const { createModelLibrary } = require('./model-library.cjs');
const { createCacheManager } = require('./cache-manager.cjs');
const { createZotero } = require('./zotero.cjs');
const { createDictation } = require('./dictation.cjs');
const { createNeuralDictation } = require('./neural-dictation.cjs');
const { createWindowsSpeech, createSystemSpeechRouter } = require('./windows-speech.cjs');
const { createPenTailVoice } = require('./pen-tail-voice.cjs');
const { bindWindowLifecycle } = require('./window-lifecycle.cjs');
const { bindWindowFullscreen } = require('./window-fullscreen.cjs');
const { createRuntimeInstaller } = require('./runtime-installer.cjs');
const { createPdfEditor } = require('./pdf-editor.cjs');
const { createImageExport } = require('./image-export.cjs');
const { createChatGPT, createCredentialStore } = require('./chatgpt.cjs');
const modelCatalog = require('./model-catalog.json');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
let nativeProcess = null,
  nativeStarting = null;
app.on('before-quit', () => {
  nativeProcess?.kill();
  nativeProcess = null;
});
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'surfacetab',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);
if (process.env.SURFACETAB_PROFILE) app.setPath('userData', process.env.SURFACETAB_PROFILE);
else app.setPath('userData', path.join(app.getPath('appData'), 'surfacetab'));
app.setAppUserModelId('local.surfacetab.app');
let documentWindow = null;
const documentOpen = require('./document-open.cjs').createDocumentOpenQueue({
  notify: () => {
    if (documentWindow && !documentWindow.isDestroyed())
      documentWindow.webContents.send('document:open-request');
  },
});
documentOpen.enqueue(process.argv.slice(app.isPackaged ? 1 : 2));
app.on('open-file', (event, file) => {
  event.preventDefault();
  documentOpen.enqueue([file]);
});
const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();
else
  app.on('second-instance', (_event, argv, cwd) => {
    documentOpen.enqueue(argv.slice(app.isPackaged ? 1 : 2), cwd);
    const window = BrowserWindow.getAllWindows().find(
      (window) => !window.getParentWindow() && !window.isDestroyed(),
    );
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
app.whenReady().then(() => {
  if (!singleInstance) return;
  Menu.setApplicationMenu(null);
  const { displayDensities } = require('./display-density.cjs');
  const refreshInkDisplays = () => {
    if (documentWindow && !documentWindow.isDestroyed())
      documentWindow.webContents.send('ink:displays', displayDensities(screen));
  };
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed'])
    screen.on(event, refreshInkDisplays);
  const systemLanguageArguments = [
    '--tixtab-system-languages=' + JSON.stringify(app.getPreferredSystemLanguages()),
    '--tixtab-ink-displays=' + JSON.stringify(displayDensities(screen)),
  ];
  const batchPdf = require('./batch-pdf.cjs').createBatchPdf({
    showItemInFolder: (file) => shell.showItemInFolder(file),
    grantFile: path.join(app.getPath('userData'), 'batch-folders.json'),
    chooseDirectory: async (owner, output) => {
      const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(owner), {
        title: output ? 'Export annotated PDFs' : 'Open PDF folder',
        properties: ['openDirectory', ...(output ? ['createDirectory'] : [])],
      });
      return result.canceled ? null : result.filePaths[0];
    },
  });
  app.once('before-quit', () => batchPdf.dispose());
  const root = path.resolve(__dirname, '../dist');
  const appIcon = path.join(root, process.platform === 'win32' ? 'tixtab.ico' : 'tixtab.png');
  const modelRoot = path.join(app.getPath('userData'), 'model-library', 'v1');
  const modelLibrary = createModelLibrary({
    root: modelRoot,
    bundled: path.join(root, 'models'),
    catalog: modelCatalog,
    fetch: (url, options) => net.fetch(url, options),
    notify: (owner, value) => {
      if (!owner.isDestroyed()) owner.send('models:progress', value);
    },
  });
  app.once('before-quit', () => modelLibrary.dispose());
  protocol.handle('surfacetab', async (request) => {
    const url = new URL(request.url);
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (url.hostname !== 'app' || !file.startsWith(root + path.sep))
      return new Response('Not found', { status: 404 });
    const downloaded = url.pathname.startsWith('/models/')
      ? await modelLibrary.resolve(decodeURIComponent(url.pathname.slice(8)))
      : null;
    return net.fetch(pathToFileURL(downloaded || file).toString());
  });
  const trusted = (raw) => {
    try {
      const url = new URL(raw);
      return (
        (url.protocol === 'surfacetab:' && url.host === 'app') ||
        (process.env.SURFACETAB_DEV === '1' && url.origin === 'http://127.0.0.1:5173')
      );
    } catch {
      return false;
    }
  };
  const vault = createProviderVault({
    file: path.join(app.getPath('userData'), 'provider-settings.v1.enc'),
    safeStorage,
  });
  const providerSender = (event) =>
    event.senderFrame === event.sender.mainFrame && trusted(event.senderFrame.url);
  ipcMain.handle('document:open-next', (event) =>
    providerSender(event) && event.sender === documentWindow?.webContents
      ? documentOpen.next()
      : null,
  );
  const nativeOcr = require('./native-ocr.cjs').createNativeOcr({
    // Experimental developer build is opt-in; the lite installer ships CPU only.
    npu: app.isPackaged
      ? undefined
      : {
          executable: path.resolve(
            __dirname,
            '../.cache/native-ocr/npu-runtime/tixtab-ocr-npu.exe',
          ),
          modelsRoot: path.resolve(__dirname, '../.cache/native-ocr/npu-models'),
          cacheRoot: path.join(app.getPath('userData'), 'native-npu-cache'),
        },
    executable: app.isPackaged
      ? path.join(process.resourcesPath, '../native/ocr/tixtab-ocr.exe')
      : path.resolve(__dirname, '../.cache/native-ocr/runtime/tixtab-ocr.exe'),
    workingRoot: path.join(app.getPath('userData'), 'native-ocr-jobs'),
    resolveModel: async (name) => {
      const downloaded = await modelLibrary.resolve(name);
      if (downloaded) return downloaded;
      const bundled = path.join(root, 'models', name);
      return (await fs.stat(bundled).catch(() => null))?.isFile() ? bundled : null;
    },
  });
  app.once('before-quit', () => void nativeOcr.dispose());
  const windowsAiOcr = require('./windows-ai-ocr.cjs').createWindowsAiOcr({
    executable: app.isPackaged
      ? path.join(process.resourcesPath, '../native/windows-ai-ocr/TixTab.WindowsAI.Ocr.exe')
      : path.resolve(__dirname, '../.cache/windows-ai-ocr/runtime/TixTab.WindowsAI.Ocr.exe'),
    workingRoot: path.join(app.getPath('userData'), 'windows-ai-ocr-jobs'),
    registerScript: path
      .join(__dirname, 'windows-ai-register.ps1')
      .replace('app.asar', 'app.asar.unpacked'),
  });
  app.once('before-quit', () => void windowsAiOcr.dispose());
  ipcMain.handle('ocr:windows-ai', (event, request) =>
    providerSender(event)
      ? windowsAiOcr.run(event.sender, request)
      : { ok: false, error: 'untrusted' },
  );

  ipcMain.handle('ocr:native', (event, request) =>
    providerSender(event)
      ? nativeOcr.run(event.sender, request)
      : { ok: false, error: 'untrusted' },
  );
  ipcMain.handle('batch:run', (event, request) =>
    providerSender(event) ? batchPdf.run(event.sender, request) : { ok: false, error: 'untrusted' },
  );
  const {
    createClipboardShelf,
    clipboardSequence,
    attachClipboardNotifications,
  } = require('./clipboard-shelf.cjs');
  const clipboardShelf = createClipboardShelf({
    clipboard,
    nativeImage,
    sequence: clipboardSequence(),
    changed: () => {
      for (const window of BrowserWindow.getAllWindows()) {
        const contents = window.webContents;
        if (!contents.isDestroyed() && trusted(contents.getURL()))
          contents.send('clipboard:shelf-changed');
      }
    },
  });
  app.once('before-quit', () => clipboardShelf.dispose());
  ipcMain.handle('clipboard:shelf', async (event, action, value) => {
    if (!providerSender(event)) return null;
    if (action === 'memory' && typeof value === 'boolean') {
      clipboardShelf.memory(value);
      return null;
    }
    if (!BrowserWindow.fromWebContents(event.sender)?.isFocused()) return null;
    if (action === 'list') {
      await clipboardShelf.capture();
      return clipboardShelf.list(value);
    }
    if (action === 'get' && typeof value === 'string') return clipboardShelf.get(value);
    if (action === 'remove' && typeof value === 'string') clipboardShelf.remove(value);
    else if (action === 'clear') clipboardShelf.clear();
    else if (action === 'pause' && typeof value === 'boolean') clipboardShelf.pause(value);
    else return null;
    return clipboardShelf.list();
  });
  ipcMain.handle('pen:haptic', (event, action, value) => {
    if (!providerSender(event)) return 'unavailable';
    const owner = penHapticWindows.get(event.sender.id);
    if (!owner) return 'unavailable';
    if (action === 'configure' && typeof value === 'boolean') return owner.configure(value);
    if (action === 'intensity') return owner.intensity(value);
    if (action === 'stop') {
      owner.stop();
      return owner.status();
    }
    if (action === 'start' && BrowserWindow.fromWebContents(event.sender)?.isFocused())
      return owner.start(value);
    return owner.status();
  });
  const editWindows = new Set();
  const editSender = (event) =>
    providerSender(event) ||
    (editWindows.has(event.sender.id) &&
      event.senderFrame === event.sender.mainFrame &&
      event.senderFrame.url === 'about:blank');
  ipcMain.handle('edit:key', (event, key, select) => {
    const keys = {
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      Home: 'Home',
      End: 'End',
      Backspace: 'Backspace',
      Delete: 'Delete',
    };
    if (
      !editSender(event) ||
      typeof key !== 'string' ||
      !Object.hasOwn(keys, key) ||
      typeof select !== 'boolean' ||
      !BrowserWindow.fromWebContents(event.sender)?.isFocused()
    )
      return false;
    const input = { keyCode: keys[key], modifiers: select ? ['shift'] : [] };
    event.sender.sendInputEvent({ ...input, type: 'keyDown' });
    event.sender.sendInputEvent({ ...input, type: 'keyUp' });
    return true;
  });
  ipcMain.handle('edit:clipboard-history', (event) => {
    if (!editSender(event) || !BrowserWindow.fromWebContents(event.sender)?.isFocused())
      return false;
    return require('./clipboard-history.cjs').openClipboardHistory();
  });
  ipcMain.handle('app:desktop-shortcut', (event) =>
    providerSender(event)
      ? createDesktopShortcut({ app, shell })
      : { ok: false, error: 'untrusted' },
  );
  ipcMain.handle('document:reveal-pdf', async (event, request) => {
    if (!providerSender(event)) return { ok: false, error: 'untrusted' };
    return require('./document-location.cjs').revealPdf(request, {
      showItemInFolder: (file) => shell.showItemInFolder(file),
      chooseFile: async () => {
        const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
          title:
            request?.locale === 'en'
              ? 'Select the original PDF for this document'
              : '选择此文档对应的原始 PDF',
          properties: ['openFile'],
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        return result.canceled ? null : result.filePaths[0];
      },
    });
  });
  ipcMain.handle('document:open-url', async (event, value) => {
    if (!providerSender(event) || typeof value !== 'string' || value.length > 8192) return false;
    try {
      const url = new URL(value);
      if (!['https:', 'http:', 'mailto:'].includes(url.protocol) || url.username || url.password)
        return false;
      await shell.openExternal(url.href);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle('edit:command', (event, command) => {
    if (
      !(
        providerSender(event) ||
        (editWindows.has(event.sender.id) &&
          event.senderFrame === event.sender.mainFrame &&
          event.senderFrame.url === 'about:blank')
      ) ||
      !['selectAll', 'cut', 'copy', 'paste', 'undo', 'redo'].includes(command)
    )
      return false;
    event.sender[command]();
    return true;
  });
  const chatgpt = createChatGPT({
    fetch: (url, options) => net.fetch(url, options),
    shell,
    diagnose: (report) =>
      require('node:fs/promises').writeFile(
        path.join(app.getPath('userData'), 'chatgpt-last-error.json'),
        JSON.stringify(report, null, 2),
        'utf8',
      ),
    store: createCredentialStore({
      file: path.join(app.getPath('userData'), 'chatgpt.v1.enc'),
      safeStorage,
    }),
  });
  const backend = path.join(
    app.isPackaged ? path.dirname(app.getPath('exe')) : path.resolve(__dirname, '..'),
    'backend',
  );
  const runtimeInstaller = createRuntimeInstaller({
    root: path.join(app.getPath('home'), '.surfacetab'),
    backend,
    fetch: (url, options) => net.fetch(url, options),
    notify: (owner, value) => {
      if (!owner.isDestroyed()) owner.send('runtimes:progress', value);
    },
  });
  app.once('before-quit', () => runtimeInstaller.dispose());
  const runtimeOwners = new WeakSet();
  ipcMain.handle('runtimes:run', (event, request) => {
    if (
      !providerSender(event) ||
      !['openvino', 'speech', 'pdf', 'homr', 'copista', 'matchmaker'].includes(request?.id) ||
      !['status', 'install', 'cancel', 'diagnostics', 'sources', 'configure-sources'].includes(
        request?.action,
      )
    )
      return { ok: false, error: 'invalid' };
    const owner = event.sender;
    if (request.action === 'sources')
      return runtimeInstaller.downloadSources().then((sources) => ({ ok: true, sources }));
    if (request.action === 'configure-sources')
      return runtimeInstaller.configureSources(request.sources);
    if (!runtimeOwners.has(owner)) {
      runtimeOwners.add(owner);
      const cancel = () => runtimeInstaller.cancel(owner);
      owner.once('destroyed', cancel);
      owner.on('render-process-gone', cancel);
      owner.on('did-start-navigation', (_event, details) => {
        if (details.isMainFrame && !details.isSameDocument) cancel();
      });
    }
    if (request.action === 'status')
      return runtimeInstaller.status(request.id).then((data) => ({ ok: true, data }));
    if (request.action === 'diagnostics')
      return runtimeInstaller
        .diagnostics(owner, request.id)
        .then((diagnostics) => ({ ok: !!diagnostics, diagnostics }));
    if (request.action === 'cancel') return { ok: runtimeInstaller.cancel(owner) };
    return runtimeInstaller.install(owner, request.id);
  });
  const imageExport = createImageExport({
    chooseDirectory: async (owner) => {
      const window = BrowserWindow.fromWebContents(owner);
      if (!window) return null;
      const result = await dialog.showOpenDialog(window, {
        properties: ['openDirectory', 'createDirectory'],
        title: 'TixTab — Save images',
      });
      return result.canceled ? null : result.filePaths[0];
    },
  });
  const imageExportOwners = new WeakSet();
  app.once('before-quit', () => imageExport.dispose());
  ipcMain.handle('images:export', (event, request) => {
    if (!providerSender(event)) return { ok: false, error: 'invalid' };
    const owner = event.sender;
    if (!imageExportOwners.has(owner)) {
      imageExportOwners.add(owner);
      owner.once('destroyed', () => imageExport.cancel(owner));
      owner.on('render-process-gone', () => imageExport.cancel(owner));
      owner.on('did-start-navigation', (_event, details) => {
        if (details.isMainFrame && !details.isSameDocument) imageExport.cancel(owner);
      });
    }
    return imageExport.run(owner, request);
  });
  const pdfEditor = createPdfEditor({
    runtime: path.join(app.getPath('home'), '.surfacetab/pdf-runtime'),
    backend,
    temporary: path.join(app.getPath('temp'), 'tixtab-pdf-editor'),
  });
  const documentTools = require('./local-document-tools.cjs').createLocalDocumentTools({
    root: path.join(app.getPath('home'), '.surfacetab'),
    backend,
    resolveModel: (name) =>
      modelLibrary
        .resolve(name)
        .then(
          (file) =>
            file ||
            (existsSync(path.join(root, 'models', name)) ? path.join(root, 'models', name) : null),
        ),
  });
  app.once('before-quit', () => documentTools.dispose());
  const musicOutput = require('./music-midi.cjs').createMusicMidi({
    notify: (owner, value) => {
      if (!owner.isDestroyed() && trusted(owner.getURL())) owner.send('music:output-state', value);
    },
  });
  const musicFollow = require('./music-follow.cjs').createMusicFollow({
    root: path.join(app.getPath('home'), '.surfacetab'),
    backend,
    resolveModel: (name) =>
      modelLibrary
        .resolve(name)
        .then(
          (file) =>
            file ||
            (existsSync(path.join(root, 'models', name)) ? path.join(root, 'models', name) : null),
        ),
    notify: (owner, value) => {
      if (!owner.isDestroyed() && trusted(owner.getURL())) owner.send('music:follow-state', value);
    },
  });
  app.once('before-quit', () => musicFollow.dispose());
  const followOwners = new WeakSet();
  ipcMain.handle('music:follow', (event, request) => {
    if (!providerSender(event)) return { ok: false, error: 'untrusted' };
    const owner = event.sender;
    if (!followOwners.has(owner)) {
      followOwners.add(owner);
      const cancel = () => void musicFollow.cancel(owner);
      owner.once('destroyed', cancel);
      owner.on('render-process-gone', cancel);
      owner.on('did-start-navigation', (_e, _u, _i, mainFrame) => {
        if (mainFrame) cancel();
      });
    }
    return musicFollow.run(owner, request);
  });
  const musicOwners = new WeakSet();
  app.once('before-quit', () => musicOutput.dispose());
  ipcMain.handle('music:output', (event, request) => {
    if (!providerSender(event)) return { ok: false, error: 'untrusted' };
    const owner = event.sender;
    if (!musicOwners.has(owner)) {
      musicOwners.add(owner);
      const cancel = () => musicOutput.cancel(owner);
      owner.once('destroyed', cancel);
      owner.on('render-process-gone', cancel);
      owner.on('did-start-navigation', (_event, _url, _inPlace, mainFrame) => {
        if (mainFrame) cancel();
      });
    }
    return musicOutput.run(owner, request);
  });
  const documentToolOwners = new WeakSet();
  ipcMain.handle('document:local-tools', (event, request) => {
    if (!providerSender(event)) return { ok: false, error: 'untrusted' };
    if (!documentToolOwners.has(event.sender)) {
      documentToolOwners.add(event.sender);
      const cancel = () => documentTools.cancel(event.sender);
      event.sender.once('destroyed', cancel);
      event.sender.on('render-process-gone', cancel);
      event.sender.on('did-start-navigation', (_event, _url, _inPlace, mainFrame) => {
        if (mainFrame) cancel();
      });
    }
    return documentTools.run(event.sender, request);
  });
  const pdfOwners = new WeakSet();
  app.once('before-quit', () => pdfEditor.dispose());
  ipcMain.handle('pdf-editor:run', (event, request) => {
    if (!providerSender(event)) return { ok: false, error: 'invalid' };
    const owner = event.sender;
    if (!pdfOwners.has(owner)) {
      pdfOwners.add(owner);
      owner.once('destroyed', () => pdfEditor.cancel(owner));
      owner.on('render-process-gone', () => pdfEditor.cancel(owner));
      owner.on('did-start-navigation', (_event, details) => {
        if (details.isMainFrame && !details.isSameDocument) pdfEditor.cancel(owner);
      });
    }
    return pdfEditor.run(owner, request);
  });
  const legacyDictation = createDictation({
    helper: path.join(
      __dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked'),
      'dictation.ps1',
    ),
  });
  const nativeWindowsSpeech = createWindowsSpeech({
    executable: app.isPackaged
      ? path.join(process.resourcesPath, '../native/windows-ai-speech/TixTab.WindowsAI.Speech.exe')
      : path.resolve(__dirname, '../.cache/windows-ai-speech/runtime/TixTab.WindowsAI.Speech.exe'),
    registerScript: path.join(
      __dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked'),
      'windows-ai-register.ps1',
    ),
    microphones: (owner) => legacyDictation.run(owner, { action: 'microphones' }),
    onProgress: (owner, value) => {
      if (!owner.isDestroyed() && trusted(owner.getURL())) owner.send('dictation:progress', value);
    },
  });
  const dictation = createNeuralDictation({
    backend,
    runtimeInstaller,
    runtime: path.join(app.getPath('home'), '.surfacetab/asr-runtime'),
    modelRoot,
    bundled: path.join(root, 'models'),
    models: modelLibrary,
    system: createSystemSpeechRouter(legacyDictation, nativeWindowsSpeech),
  });
  app.once('before-quit', () => dictation.dispose());
  const dictationOwners = new WeakSet();
  ipcMain.handle('dictation:run', (event, request) => {
    if (!providerSender(event)) return { ok: false, error: 'invalid' };
    const owner = event.sender;
    if (!dictationOwners.has(owner)) {
      dictationOwners.add(owner);
      const cancel = () => dictation.cancel(owner);
      owner.once('destroyed', cancel);
      owner.on('render-process-gone', cancel);
      owner.on('did-start-navigation', () => cancel());
    }
    if (request?.action === 'windows-cancel') {
      nativeWindowsSpeech.cancel(owner);
      return { ok: true };
    }
    if (['windows-status', 'windows-prepare', 'windows-register'].includes(request?.action))
      return nativeWindowsSpeech.run(owner, { ...request, action: request.action.slice(8) });
    return dictation.run(owner, request);
  });
  const tailOwners = new Set();
  const tailVoice = createPenTailVoice((gesture) => {
    for (const owner of tailOwners)
      if (!owner.isDestroyed() && trusted(owner.getURL())) {
        owner.send('pen:tail-voice', gesture);
        break;
      }
  });
  ipcMain.handle('pen:tail-voice-configure', (event, enabled) => {
    if (!providerSender(event) || typeof enabled !== 'boolean')
      return { ok: false, error: 'invalid' };
    const owner = event.sender;
    if (enabled && !tailOwners.has(owner)) {
      tailOwners.add(owner);
      owner.once('destroyed', () => {
        tailOwners.delete(owner);
        tailVoice.configure(tailOwners.size > 0);
      });
    } else if (!enabled) tailOwners.delete(owner);
    return tailVoice.configure(tailOwners.size > 0);
  });
  app.once('before-quit', () => tailVoice.dispose());
  const chatOwners = new WeakSet();
  const codexAgent = require('./codex-agent.cjs').createCodexAgent({
    profile: app.getPath('userData'),
    userHome: app.getPath('home'),
    vendor: app.isPackaged
      ? path.join(path.dirname(app.getPath('exe')), 'native', 'codex')
      : path.resolve(
          __dirname,
          '../node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc',
        ),
    shell,
  });
  app.once('before-quit', () => codexAgent.dispose());
  ipcMain.handle('agent:run', async (event, request) => {
    if (!providerSender(event) || event.sender !== documentWindow?.webContents)
      return { ok: false, error: 'Invalid window' };
    try {
      return { ok: true, data: await codexAgent.run(event.sender, request) };
    } catch (e) {
      return { ok: false, error: String(e.message).slice(0, 1500) };
    }
  });
  app.once('before-quit', () => chatgpt.dispose());
  ipcMain.handle('chatgpt:run', async (event, request) => {
    if (!providerSender(event)) return { ok: false, error: 'invalid' };
    const owner = event.sender;
    if (!chatOwners.has(owner)) {
      chatOwners.add(owner);
      const cancel = () => chatgpt.cancel(owner);
      owner.once('destroyed', cancel);
      owner.on('render-process-gone', cancel);
      owner.on('did-start-navigation', (_event, details) => {
        if (details.isMainFrame && !details.isSameDocument) cancel();
      });
    }
    return chatgpt.run(owner, request);
  });
  const zotero = createZotero({ shell, clipboard: require('electron').clipboard });
  app.once('before-quit', () => zotero.dispose());
  ipcMain.handle('zotero:cancel', (event) =>
    providerSender(event) ? zotero.cancel(event.sender) : false,
  );
  ipcMain.handle('zotero:run', async (event, request) => {
    if (!providerSender(event)) throw new Error('Untrusted Zotero request');
    const owner = event.sender,
      cancel = () => zotero.cancel(owner),
      navigation = (_event, details) => {
        if (details.isMainFrame && !details.isSameDocument) cancel();
      };
    owner.once('destroyed', cancel);
    owner.once('render-process-gone', cancel);
    owner.on('did-start-navigation', navigation);
    try {
      return await zotero.run(owner, request);
    } finally {
      owner.removeListener('destroyed', cancel);
      owner.removeListener('render-process-gone', cancel);
      owner.removeListener('did-start-navigation', navigation);
    }
  });
  const cacheManager = createCacheManager();
  app.once('before-quit', () => cacheManager.dispose());
  const cacheJob = async (event, action, id, token) => {
    if (!providerSender(event)) throw new Error('Untrusted cache request');
    const owner = event.sender,
      cancel = () => cacheManager.cancel(owner),
      navigation = (_event, details) => {
        if (details.isMainFrame && !details.isSameDocument) cancel();
      };
    owner.once('destroyed', cancel);
    owner.once('render-process-gone', cancel);
    owner.on('did-start-navigation', navigation);
    try {
      return await (action === 'list'
        ? cacheManager.list(owner)
        : cacheManager.clear(owner, id, token));
    } finally {
      owner.removeListener('destroyed', cancel);
      owner.removeListener('render-process-gone', cancel);
      owner.removeListener('did-start-navigation', navigation);
    }
  };
  ipcMain.handle('caches:list', (event) => cacheJob(event, 'list'));
  ipcMain.handle('caches:clear', (event, id, token) => cacheJob(event, 'clear', id, token));
  ipcMain.handle('caches:cancel', (event) =>
    providerSender(event) ? cacheManager.cancel(event.sender) : false,
  );
  ipcMain.handle('models:list', (event) => {
    if (!providerSender(event)) throw new Error('Untrusted model request');
    return modelLibrary.list();
  });
  ipcMain.handle('models:cancel', (event) => {
    if (!providerSender(event)) return false;
    return modelLibrary.cancel(event.sender);
  });
  ipcMain.handle('models:run', async (event, id, action) => {
    if (!providerSender(event)) throw new Error('Untrusted model request');
    const owner = event.sender,
      cancel = () => modelLibrary.cancel(owner),
      navigation = (_event, details) => {
        if (details.isMainFrame && !details.isSameDocument) cancel();
      };
    owner.once('destroyed', cancel);
    owner.once('render-process-gone', cancel);
    owner.on('did-start-navigation', navigation);
    try {
      return await modelLibrary.run(owner, id, action);
    } finally {
      owner.removeListener('destroyed', cancel);
      owner.removeListener('render-process-gone', cancel);
      owner.removeListener('did-start-navigation', navigation);
    }
  });
  const relay = createProviderRelay({
    fetch: (url, options) => net.fetch(url, options),
    allowedSender: providerSender,
  });
  ipcMain.handle('providers:http-start', (event, request) => relay.start(event, request));
  ipcMain.handle('providers:http-read', (event, id) => relay.read(event, id));
  ipcMain.handle('providers:http-cancel', (event, id) => relay.cancel(event, id));
  app.once('before-quit', () => relay.dispose());
  ipcMain.handle('providers:load', (event, feature) => {
    if (!providerSender(event)) throw new Error('Untrusted settings request');
    return vault.read(feature);
  });
  ipcMain.handle('providers:save', (event, feature, data) => {
    if (!providerSender(event)) throw new Error('Untrusted settings request');
    return vault.write(feature, data);
  });
  ipcMain.handle('power:battery', (event) =>
    trusted(event.sender.getURL()) ? powerMonitor.isOnBatteryPower() : false,
  );
  ipcMain.handle('window:visible', (event) => {
    const win = trusted(event.sender.getURL()) && BrowserWindow.fromWebContents(event.sender);
    return !!win && win.isVisible() && !win.isMinimized();
  });
  ipcMain.handle('theme:night', (event, night) => {
    if (trusted(event.sender.getURL())) nativeTheme.themeSource = night === true ? 'dark' : 'light';
  });
  const broadcastPower = (value) => {
    for (const win of BrowserWindow.getAllWindows())
      if (trusted(win.webContents.getURL())) win.webContents.send('power:changed', value);
  };
  powerMonitor.on('on-battery', () => broadcastPower(true));
  powerMonitor.on('on-ac', () => broadcastPower(false));
  ipcMain.handle('texo:start-native', async (event) => {
    if (!trusted(event.sender.getURL())) throw new Error('Untrusted native service request');
    if (nativeStarting) return nativeStarting;
    nativeStarting = (async () => {
      const python = path.join(
        app.getPath('home'),
        '.surfacetab/openvino-runtime/Scripts/python.exe',
      );
      const backend = path.join(
        app.isPackaged ? path.dirname(app.getPath('exe')) : path.resolve(__dirname, '..'),
        'backend',
      );
      if (!existsSync(python) || !existsSync(path.join(backend, 'openvino_app.py')))
        return { available: false };
      if (!nativeProcess) {
        nativeProcess = spawn(
          python,
          [
            '-m',
            'uvicorn',
            'openvino_app:app',
            '--app-dir',
            backend,
            '--host',
            '127.0.0.1',
            '--port',
            '8766',
            '--no-access-log',
          ],
          {
            windowsHide: true,
            stdio: 'ignore',
            env: { ...process.env, SURFACETAB_MANAGED_MODELS: modelRoot },
          },
        );
        const child = nativeProcess;
        lowerPriority(child);
        child.on('error', () => {
          if (nativeProcess === child) nativeProcess = null;
        });
        child.on('exit', () => {
          if (nativeProcess === child) nativeProcess = null;
        });
      }
      for (let attempt = 0; attempt < 40; attempt++) {
        try {
          const response = await fetch('http://127.0.0.1:8766/health', {
            signal: AbortSignal.timeout(500),
          });
          const data = await response.json();
          if (response.ok && data.engine === 'Texo OpenVINO') return { available: true };
        } catch {}
        if (!nativeProcess) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return { available: false };
    })();
    try {
      return await nativeStarting;
    } finally {
      nativeStarting = null;
    }
  });
  ipcMain.handle('window:fullscreen', (event) => {
    if (!trusted(event.sender.getURL())) return false;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return false;
    const active = !window.isFullScreen();
    window.setFullScreen(active);
    return active;
  });
  ipcMain.handle('window:fullscreen-state', (event, active) => {
    if (!trusted(event.sender.getURL())) return false;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return false;
    if (typeof active === 'boolean') window.setFullScreen(active);
    return window.isFullScreen();
  });
  const { localMediaPermission } = require('./local-media-permission.cjs');
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) =>
    callback(
      trusted(wc.getURL()) &&
        trusted(details?.requestingUrl || wc.getURL()) &&
        (['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission) ||
          localMediaPermission(permission, details)),
    ),
  );
  session.defaultSession.setPermissionCheckHandler(
    (wc, permission, _origin, details) =>
      !!wc &&
      trusted(wc.getURL()) &&
      trusted(details?.requestingUrl || wc.getURL()) &&
      (['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(permission) ||
        localMediaPermission(permission, details, true)),
  );
  const win = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 560,
    minHeight: 600,
    show: false,
    title: 'TixTab',
    icon: appIcon,
    backgroundColor: '#00000000',
    backgroundMaterial: 'mica',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: systemLanguageArguments,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  documentWindow = win;
  win.webContents.on('did-finish-load', refreshInkDisplays);
  const captureDrag = require('./capture-drag.cjs').createCaptureDrag({
    BrowserWindow,
    nativeImage,
    screen,
    owner: win,
    root: path.join(app.getPath('temp'), 'tixtab-capture-drag'),
  });
  ipcMain.handle('capture:drag', (event, request) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !trusted(event.sender.getURL())
    )
      return { ok: false };
    if (request?.action === 'prepare') return captureDrag.prepare(request);
    if (request?.action === 'start') return captureDrag.start(request.token);
    if (request?.action === 'release') captureDrag.release(request.token);
    return { ok: false };
  });
  ipcMain.on('capture:drag-drop', (event, token, action) =>
    captureDrag.drop(event.sender, token, action),
  );
  app.once('before-quit', () => captureDrag.dispose());
  win.once('closed', () => captureDrag.dispose());
  win.webContents.on('render-process-gone', () => captureDrag.dispose(true));
  const projectDrag = require('./project-drag.cjs').createProjectDrag({
    owner: win,
    screen,
    root: path.join(app.getPath('temp'), 'tixtab-project-drag'),
    library: app.isPackaged
      ? path.join(path.dirname(app.getPath('exe')), 'native', 'TixTab.ProjectDrag.dll')
      : path.resolve(
          __dirname,
          '..',
          '.cache',
          'project-drag',
          'Release',
          'TixTab.ProjectDrag.dll',
        ),
  });
  ipcMain.handle('project:drag', (event, request) => {
    if (
      process.platform !== 'win32' ||
      event.sender !== win.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !trusted(event.sender.getURL())
    )
      return { ok: false };
    if (request?.action === 'begin') return projectDrag.begin(request.region);
    if (request?.action === 'drop')
      return projectDrag.drop(request.token, request.name, request.data);
    if (request?.action === 'release') projectDrag.release(request.token);
    return { ok: false };
  });
  win.webContents.on('render-process-gone', projectDrag.reset);
  win.webContents.on('did-start-loading', projectDrag.reset);
  win.once('closed', () => {
    ipcMain.removeHandler('project:drag');
    projectDrag.reset();
  });
  bindWindowLifecycle(win, app);
  const fullscreenControls = bindWindowFullscreen(win, app, powerSaveBlocker);
  ipcMain.handle('window:fullscreen-keep-awake', (event, enabled) => {
    if (event.sender !== win.webContents || !trusted(event.sender.getURL())) return false;
    return fullscreenControls.configureKeepAwake(enabled);
  });
  const detachClipboard = attachClipboardNotifications(win, clipboardShelf.capture);
  app.once('before-quit', detachClipboard);
  const penHaptics = createPenHaptics({
    notify: (status) => {
      if (!win.webContents.isDestroyed()) win.webContents.send('pen:haptic-status', status);
    },
  });
  const hapticWindowId = win.webContents.id;
  penHapticWindows.set(hapticWindowId, penHaptics);
  attachNativePen(win, { screen, trusted, observe: (sample) => penHaptics.sample(sample) });
  win.on('blur', () => penHaptics.reset());
  win.on('hide', () => penHaptics.reset());
  win.webContents.on('render-process-gone', () => penHaptics.reset());
  win.on('closed', () => {
    penHapticWindows.delete(hapticWindowId);
    penHaptics.dispose();
  });
  const visibility = () =>
    win.webContents.send('window:visibility', win.isVisible() && !win.isMinimized());
  for (const event of ['hide', 'show', 'minimize', 'restore']) win.on(event, visibility);
  win.on('enter-full-screen', () => win.webContents.send('window:fullscreen-changed', true));
  win.on('leave-full-screen', () => win.webContents.send('window:fullscreen-changed', false));
  let chatWindow = null;
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (
      url === 'about:blank' &&
      frameName === 'surfacetab-chat-floating' &&
      (!chatWindow || chatWindow.isDestroyed())
    ) {
      return {
        action: 'allow',
        outlivesOpener: false,
        overrideBrowserWindowOptions: {
          parent: win,
          skipTaskbar: true,
          width: 480,
          height: 780,
          minWidth: 340,
          minHeight: 460,
          title: 'TixTab · ChatGPT',
          icon: appIcon,
          autoHideMenuBar: true,
          backgroundMaterial: 'mica',
          webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            additionalArguments: systemLanguageArguments,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    try {
      if (
        ['https://translate.google.com'].includes(new URL(url).origin) ||
        url === 'https://github.com/Pscgylotti/TixTab' ||
        modelCatalog.models.some((m) => m.source === url)
      )
        void shell.openExternal(url);
    } catch {}
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child, details) => {
    if (details.frameName !== 'surfacetab-chat-floating') return;
    chatWindow = child;
    editWindows.add(child.webContents.id);
    const editWindowId = child.webContents.id;
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    child.once('closed', () => {
      editWindows.delete(editWindowId);
      chatWindow = null;
    });
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('surfacetab://app/') && !url.startsWith('http://127.0.0.1:5173'))
      event.preventDefault();
  });
  if (process.env.SURFACETAB_DEV === '1') win.loadURL('http://127.0.0.1:5173');
  else win.loadURL('surfacetab://app/index.html');
});
app.on('window-all-closed', () => app.quit());
