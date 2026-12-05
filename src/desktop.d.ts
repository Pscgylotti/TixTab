interface Window {
  surfaceDesktop?: {
    systemLanguages?: readonly string[];
    screenCssPixelsPerInch?: (screenX: number, screenY: number) => number;
    projectDrag?: {
      begin: (region: {
        x: number;
        y: number;
        width: number;
        height: number;
        workBottom: number;
      }) => Promise<{ ok: boolean; token?: string }>;
      drop: (token: string, name: string, data: string) => Promise<{ ok: boolean }>;
      release: (token: string) => Promise<unknown>;
    };
    captureDrag?: {
      prepare: (image: string, locale: string) => Promise<{ ok: boolean; token?: string }>;
      start: (token: string) => Promise<{ ok: boolean; action?: 'cancel' | 'insert' | 'external' }>;
      release: (token: string) => Promise<unknown>;
    };
    setUiScale?: (value: number) => boolean;
    penHaptics?: {
      run: (
        action: 'configure' | 'start' | 'stop' | 'status' | 'intensity',
        value?: boolean | string | number,
      ) => Promise<import('./usePenHaptics').HapticStatus>;
      onStatus: (callback: (status: import('./usePenHaptics').HapticStatus) => void) => () => void;
    };
    imageExport?: import('./imageExport').ImageExportBridge;
    batchPdf?: import('./batchWorkspace').BatchBridge;
    windowsAiOcr?: import('./windowsAiOcr').WindowsAiOcrBridge;
    nativeOcr?: import('./nativeCppOcr').NativeCppOcrBridge;
    pdfEditor?: import('./pdfNativeTypes').PdfEditorBridge;
    documentTools?: import('./localDocumentTools').LocalDocumentToolsBridge;
    musicOutput?: import('./musicOutput').MusicOutputBridge;
    musicFollow?: import('./matchmakerFollow').MatchmakerBridge;
    onNativePen?: (
      callback: (sample: import('./penInteraction').NativePenSample) => void,
    ) => () => void;
    createDesktopShortcut?: () => Promise<{ ok: boolean; error?: string; path?: string }>;
    openDocumentUrl?: (url: string) => Promise<boolean>;
    getPdfFilePath?: (file: File) => string;
    documentOpen?: import('./pdfAssociation').DocumentOpenBridge;
    revealPdf?: (request: { path?: string }) => Promise<{
      ok: boolean;
      path?: string;
      cancelled?: boolean;
      error?: string;
    }>;
    editKey?: (key: import('./keyboardSelection').EditKey, select: boolean) => Promise<boolean>;
    openClipboardHistory?: () => Promise<boolean>;
    clipboardShelf?: import('./clipboardShelf').ClipboardShelfBridge;
    editCommand?: (
      command: 'selectAll' | 'cut' | 'copy' | 'paste' | 'undo' | 'redo',
    ) => Promise<boolean>;
    runtimes?: import('./runtimeBridge').RuntimeBridge;
    dictation?: {
      onProgress?: (callback: (progress: { stage: string; value: number }) => void) => () => void;
      run: (
        request: Record<string, unknown>,
      ) => Promise<{ ok: boolean; data?: any; error?: string; hresult?: string }>;
    };
    chatgpt?: import('./chatgpt').ChatBridge;
    codexAgent?: import('./codexAgent').AgentBridge;
    zotero?: import('./zotero').ZoteroBridge;
    caches?: import('./cacheLibrary').CacheLibraryBridge;
    models?: import('./modelLibrary').ModelLibraryBridge;
    providerHttp?: import('./providerTransport').ProviderHttpBridge;
    loadProviderSettings?: (
      feature: import('./providerSettings').ProviderSettingsFeature,
    ) => Promise<{
      status: 'encrypted' | 'session' | 'error';
      data: import('./providerSettings').ProviderRecord | null;
    }>;
    saveProviderSettings?: (
      feature: import('./providerSettings').ProviderSettingsFeature,
      data: import('./providerSettings').ProviderRecord,
    ) => Promise<{ status: 'encrypted' | 'session' | 'error' }>;
    getWindowVisible?: () => Promise<boolean>;
    onWindowVisibility?: (callback: (visible: boolean) => void) => () => void;
    getOnBattery?: () => Promise<boolean>;
    setNight?: (active: boolean) => Promise<void>;
    onPower?: (callback: (active: boolean) => void) => () => void;
    startNativeTexo: () => Promise<{ available: boolean }>;
    toggleFullscreen: () => Promise<boolean>;
    fullscreenState?: (active?: boolean) => Promise<boolean>;
    setFullscreenKeepAwake?: (enabled: boolean) => Promise<boolean>;
    penTailVoice?: {
      configure: (enabled: boolean) => Promise<{ ok: boolean; error?: string }>;
      onPress: (callback: (gesture?: 'press' | 'send') => void) => () => void;
    };
    onFullscreen: (callback: (active: boolean) => void) => () => void;
  };
}
