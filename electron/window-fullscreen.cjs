/** Keep native shortcuts and display-sleep requests tied to the editor window. */
function bindWindowFullscreen(win, app, powerSaveBlocker) {
  const contents = win.webContents;
  let enabled = true;
  let rendererReady = true;
  let disposed = false;
  let blocker = null;
  const release = () => {
    if (blocker === null) return;
    powerSaveBlocker.stop(blocker);
    blocker = null;
  };
  const sync = () => {
    if (
      !disposed &&
      enabled &&
      rendererReady &&
      !win.isDestroyed() &&
      win.isFullScreen() &&
      win.isVisible() &&
      !win.isMinimized()
    ) {
      if (blocker === null) blocker = powerSaveBlocker.start('prevent-display-sleep');
    } else release();
  };
  const input = (event, key) => {
    if (key.type !== 'keyDown') return;
    if (
      key.key === 'F4' &&
      key.alt &&
      !key.control &&
      !key.meta &&
      !key.shift &&
      win.isFullScreen()
    ) {
      // Chromium's fullscreen keyboard handling must not swallow the OS close shortcut.
      event.preventDefault();
      if (!key.isAutoRepeat) win.close();
      return;
    }
    if (key.alt || key.control || key.meta || key.shift) return;
    if (key.key === 'F11' || (key.key === 'Escape' && win.isFullScreen())) {
      event.preventDefault();
      if (!key.isAutoRepeat) win.setFullScreen(key.key === 'F11' ? !win.isFullScreen() : false);
    }
  };
  const suspended = () => {
    rendererReady = false;
    release();
  };
  const events = ['enter-full-screen', 'leave-full-screen', 'show', 'hide', 'minimize', 'restore'];
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    release();
    for (const event of events) win.removeListener(event, sync);
    win.removeListener('closed', dispose);
    contents.removeListener('before-input-event', input);
    contents.removeListener('render-process-gone', suspended);
    contents.removeListener('did-start-loading', suspended);
    app.removeListener('before-quit', dispose);
  };
  for (const event of events) win.on(event, sync);
  contents.on('before-input-event', input);
  contents.on('render-process-gone', suspended);
  contents.on('did-start-loading', suspended);
  win.once('closed', dispose);
  app.once('before-quit', dispose);
  sync();
  return {
    configureKeepAwake(value) {
      if (disposed || typeof value !== 'boolean') return false;
      enabled = value;
      rendererReady = true;
      sync();
      return enabled;
    },
  };
}
module.exports = { bindWindowFullscreen };
