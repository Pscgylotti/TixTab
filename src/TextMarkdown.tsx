import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { useLayoutEffect, useRef } from 'react';
import { normalizeChatMath } from './chatMarkdownText';
import 'katex/dist/katex.min.css';
import type { TextBox } from './model';
import { t } from './i18n';
import './textMarkdown.css';
const plugins = [remarkGfm, remarkMath];
const mathOptions = { trust: false, strict: 'ignore', maxExpand: 500, maxSize: 20 } as const;
export function fitMarkdownMath(root: HTMLElement) {
  for (const math of root.querySelectorAll<HTMLElement>('.katex-display > .katex')) {
    math.style.removeProperty('font-size');
    const glyphs = math.querySelector<HTMLElement>('.katex-html');
    const natural = glyphs?.getBoundingClientRect().width ?? 0;
    if (math.clientWidth > 0 && natural > math.clientWidth)
      math.style.fontSize =
        (parseFloat(getComputedStyle(math).fontSize) * math.clientWidth) / natural + 'px';
  }
}
/** Text objects never fetch remote images or execute embedded HTML. */
export default function TextMarkdown({ box }: { box: TextBox }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el?.querySelector('.katex-display')) return;
    const fit = () => {
      if (el.isConnected) fitMarkdownMath(el);
    };
    fit();
    void el.ownerDocument.fonts.ready.then(fit);
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [box.content, box.fontSize]);
  return (
    <div
      ref={root}
      className="text-markdown"
      style={{ fontSize: box.fontSize, color: box.color, fontWeight: box.bold ? 600 : 400 }}
    >
      <Markdown
        remarkPlugins={plugins}
        rehypePlugins={[[rehypeKatex, mathOptions]]}
        skipHtml
        components={{
          a: ({ children }) => <span className="markdown-link">{children}</span>,
          img: ({ alt }) => <span>{alt || t('图片')}</span>,
          input: ({ checked }) => <span>{checked ? '☑' : '☐'}</span>,
        }}
      >
        {normalizeChatMath(box.content)}
      </Markdown>
    </div>
  );
}
