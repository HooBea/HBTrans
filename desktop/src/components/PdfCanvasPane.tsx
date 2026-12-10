import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { Loader2, AlertTriangle } from 'lucide-react';

// Resolve bundled worker cleanly in both Vite dev and packaged Electron file:// builds
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

interface PdfCanvasPaneProps {
  data: ArrayBuffer | null;
  loading: boolean;
  error: string | null;
  zoom: number;
  fitWidth: boolean;
  targetPage: number | null;
  scrollRatioExternal: number | null;
  onNumPages?: (n: number) => void;
  onVisiblePageChange?: (page: number) => void;
  onScrollRatioChange?: (ratio: number) => void;
}

interface PageMeta {
  pageNum: number;
  width: number;
  height: number;
}

const PdfSinglePage: React.FC<{
  doc: pdfjsLib.PDFDocumentProxy;
  pageNum: number;
  scale: number;
  placeholderWidth: number;
  placeholderHeight: number;
}> = ({ doc, pageNum, scale, placeholderWidth, placeholderHeight }) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(pageNum <= 3);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
        }
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const draw = async () => {
      try {
        const page = await doc.getPage(pageNum);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
      } catch {
        // Ignore cancellation errors on rapid zoom/task switches
      }
    };

    void draw();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
    };
  }, [doc, pageNum, scale, visible]);

  return (
    <div
      ref={wrapperRef}
      data-page-num={pageNum}
      className="pdf-page-wrapper"
      style={{
        width: `${Math.floor(placeholderWidth * scale)}px`,
        height: `${Math.floor(placeholderHeight * scale)}px`,
      }}
    >
      <canvas ref={canvasRef} style={{ display: 'block' }} />
      <span className="pdf-page-badge">P.{pageNum}</span>
    </div>
  );
};

export const PdfCanvasPane: React.FC<PdfCanvasPaneProps> = ({
  data,
  loading,
  error,
  zoom,
  fitWidth,
  targetPage,
  scrollRatioExternal,
  onNumPages,
  onVisiblePageChange,
  onScrollRatioChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [doc, setDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<PageMeta[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(560);
  const suppressScrollRef = useRef(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      setContainerWidth(Math.max(260, el.clientWidth - 40));
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    if (!data) {
      setDoc(null);
      setPages([]);
      setParseError(null);
      return;
    }

    const load = async () => {
      try {
        setParseError(null);
        // Copy bytes because pdf.js may transfer/detach the buffer to its worker
        const bytes = new Uint8Array(data.slice(0));
        const loadingTask = pdfjsLib.getDocument({ data: bytes });
        loadedDoc = await loadingTask.promise;
        if (!active) {
          void loadedDoc.destroy();
          return;
        }
        const total = loadedDoc.numPages;
        onNumPages?.(total);

        const firstPage = await loadedDoc.getPage(1);
        const firstVp = firstPage.getViewport({ scale: 1 });
        const meta: PageMeta[] = [];
        for (let i = 1; i <= total; i++) {
          if (i === 1) {
            meta.push({ pageNum: 1, width: firstVp.width, height: firstVp.height });
          } else {
            // Query exact viewport for first 12 pages, reuse first page size for very long docs
            if (i <= 12) {
              const p = await loadedDoc.getPage(i);
              const vp = p.getViewport({ scale: 1 });
              meta.push({ pageNum: i, width: vp.width, height: vp.height });
            } else {
              meta.push({ pageNum: i, width: firstVp.width, height: firstVp.height });
            }
          }
        }
        if (!active) return;
        setDoc(loadedDoc);
        setPages(meta);
      } catch (err) {
        if (!active) return;
        setParseError(err instanceof Error ? err.message : 'PDF 解析渲染失败');
        setDoc(null);
        setPages([]);
      }
    };

    void load();

    return () => {
      active = false;
      if (loadedDoc) {
        void loadedDoc.destroy();
      }
    };
  }, [data]);

  // External page jump
  useEffect(() => {
    if (!targetPage || !containerRef.current) return;
    const targetEl = containerRef.current.querySelector(
      `[data-page-num="${targetPage}"]`,
    ) as HTMLElement | null;
    if (targetEl) {
      suppressScrollRef.current = true;
      targetEl.scrollIntoView({ behavior: 'auto', block: 'start' });
      window.setTimeout(() => {
        suppressScrollRef.current = false;
      }, 120);
    }
  }, [targetPage]);

  // External synchronized scroll ratio
  useEffect(() => {
    if (scrollRatioExternal === null || !containerRef.current) return;
    const el = containerRef.current;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    suppressScrollRef.current = true;
    el.scrollTop = Math.round(scrollRatioExternal * maxScroll);
    window.setTimeout(() => {
      suppressScrollRef.current = false;
    }, 60);
  }, [scrollRatioExternal]);

  const handleScroll = () => {
    if (suppressScrollRef.current || !containerRef.current) return;
    const el = containerRef.current;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const ratio = el.scrollTop / maxScroll;
    onScrollRatioChange?.(ratio);

    // Find closest page to top
    const nodes = el.querySelectorAll<HTMLElement>('[data-page-num]');
    const topAnchor = el.scrollTop + 40;
    let current = 1;
    for (const node of nodes) {
      if (node.offsetTop <= topAnchor) {
        current = Number(node.dataset.pageNum || 1);
      } else {
        break;
      }
    }
    onVisiblePageChange?.(current);
  };

  if (loading) {
    return (
      <div className="empty-state" style={{ flex: 1, justifyContent: 'center' }}>
        <Loader2 size={24} className="spin" color="var(--accent)" />
        <span>正在加载 PDF 页面...</span>
      </div>
    );
  }

  if (error || parseError) {
    return (
      <div className="empty-state" style={{ flex: 1, justifyContent: 'center' }}>
        <AlertTriangle size={24} color="var(--danger)" />
        <span>{error || parseError}</span>
      </div>
    );
  }

  if (!doc || pages.length === 0) {
    return (
      <div className="empty-state" style={{ flex: 1, justifyContent: 'center' }}>
        <span>暂无可预览的 PDF 文档</span>
      </div>
    );
  }

  const basePageWidth = pages[0]?.width || 595;
  const effectiveScale = fitWidth
    ? Math.max(0.45, Math.min(2.6, (containerWidth / basePageWidth) * zoom))
    : Math.max(0.5, Math.min(2.6, zoom * 1.15));

  return (
    <div ref={containerRef} className="pdf-scroll-container" onScroll={handleScroll}>
      {pages.map((meta) => (
        <PdfSinglePage
          key={`${meta.pageNum}`}
          doc={doc}
          pageNum={meta.pageNum}
          scale={effectiveScale}
          placeholderWidth={meta.width}
          placeholderHeight={meta.height}
        />
      ))}
    </div>
  );
};
