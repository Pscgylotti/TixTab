import { useEffect, useRef, useState, type DragEvent } from 'react';
import { t, useLocale } from './i18n';
import type { ImportedImage } from './svgImport';

export function useCaptureDrag(
  image: string,
  onInsert: (image: ImportedImage) => void,
  onStatus: (message: string) => void,
) {
  const locale = useLocale();
  const bridge = window.surfaceDesktop?.captureDrag;
  const [token, setToken] = useState<string>();
  const dragging = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!bridge) return;
    let alive = true,
      prepared: string | undefined;
    setToken(undefined);
    void bridge
      .prepare(image, locale)
      .then((result) => {
        prepared = result.token;
        if (!alive) {
          if (prepared) void bridge.release(prepared).catch(() => {});
          return;
        }
        if (result.ok && prepared) setToken(prepared);
        else onStatus(t('图片拖动失败，请重试。'));
      })
      .catch(() => {
        if (alive) onStatus(t('图片拖动失败，请重试。'));
      });
    return () => {
      alive = false;
      if (prepared) void bridge.release(prepared).catch(() => {});
    };
  }, [image, locale, bridge]);
  return {
    draggable: true,
    title: bridge
      ? t(token ? '拖到其它应用，或拖到顶部横条取消 / 插入当前页。' : '正在准备拖动…')
      : undefined,
    onDragStart: (event: DragEvent<HTMLImageElement>) => {
      if (!bridge) return;
      event.preventDefault();
      if (!token || dragging.current) return;
      dragging.current = true;
      const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
      void bridge
        .start(token)
        .then((result) => {
          if (!mounted.current) return;
          if (!result.ok) onStatus(t('图片拖动失败，请重试。'));
          else if (result.action === 'insert') onInsert({ data: image, width, height });
        })
        .catch(() => {
          if (mounted.current) onStatus(t('图片拖动失败，请重试。'));
        })
        .finally(() => {
          dragging.current = false;
        });
    },
  };
}
