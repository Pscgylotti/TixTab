import { canvasPngDataUrl } from './canvasPng';
import type { LatexMacros } from './latexMacros';

export async function formulaSnapshot(element: HTMLElement) {
  const { default: html2canvas } = await import('html2canvas');
  await element.ownerDocument.fonts.ready;
  const { width, height } = element.getBoundingClientRect();
  if (!width || !height || width > 16000 || height > 16000)
    throw Error('Invalid formula dimensions');
  const scale = Math.min(
    8,
    16000 / Math.max(width, height),
    Math.sqrt(8_000_000 / (width * height)),
  );
  const canvas = await html2canvas(element, {
    backgroundColor: null,
    scale,
    onclone: (_doc, clone) => {
      clone.style.color = '#23324d';
    },
  });
  try {
    return {
      data: await canvasPngDataUrl(canvas),
      width: (canvas.width / scale) * 2,
      height: (canvas.height / scale) * 2,
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function renderAgentFormula(latex: string, macros: LatexMacros, fontSize: number) {
  const [{ default: katex }] = await Promise.all([
    import('katex'),
    import('katex/dist/katex.min.css'),
  ]);
  const host = document.createElement('div');
  host.style.cssText =
    'position:fixed;right:100%;top:0;width:max-content;color:#23324d;pointer-events:none';
  host.style.fontSize = fontSize + 'px';
  host.setAttribute('aria-hidden', 'true');
  try {
    katex.render(latex, host, {
      displayMode: true,
      throwOnError: true,
      trust: false,
      maxExpand: 1000,
      maxSize: 50,
      macros: { ...macros },
    });
    document.body.append(host);
    const element = host.querySelector<HTMLElement>('.katex')!;
    element.getBoundingClientRect(); // Trigger font loading before taking the snapshot.
    return await formulaSnapshot(element);
  } finally {
    host.remove();
  }
}
