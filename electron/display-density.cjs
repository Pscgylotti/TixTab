// Electron reports display bounds in DIPs. Windows supplies the panel's raw
// pixel density separately from the user's desktop scaling preference.
function displayDensities(screen) {
  if (process.platform !== 'win32') return [];
  try {
    const koffi = require('koffi');
    const monitorAt = koffi
      .load('user32.dll')
      .func('void * __stdcall MonitorFromRect(void *rect, uint32_t flags)');
    const dpiOf = koffi
      .load('shcore.dll')
      .func(
        'int32_t __stdcall GetDpiForMonitor(void *monitor, int type, _Out_ uint32_t *x, _Out_ uint32_t *y)',
      );
    return screen.getAllDisplays().flatMap(({ bounds, scaleFactor }) => {
      const point = screen.dipToScreenPoint({
        x: Math.floor(bounds.x + bounds.width / 2),
        y: Math.floor(bounds.y + bounds.height / 2),
      });
      const rect = Buffer.alloc(16);
      [point.x, point.y, point.x + 1, point.y + 1].forEach((v, i) => rect.writeInt32LE(v, i * 4));
      const monitor = monitorAt(rect, 2),
        x = [0],
        y = [0];
      if (
        !monitor ||
        dpiOf(monitor, 2, x, y) !== 0 ||
        x[0] < 30 ||
        x[0] > 1200 ||
        y[0] < 30 ||
        y[0] > 1200
      )
        return [];
      return [{ ...bounds, dipPerInch: Math.sqrt(x[0] * y[0]) / scaleFactor }];
    });
  } catch {
    return [];
  }
}
module.exports = { displayDensities };
