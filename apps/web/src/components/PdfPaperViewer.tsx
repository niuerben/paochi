import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
} from 'react';
import { Download, Minus, Plus } from 'lucide-react';
import { GlobalWorkerOptions, TextLayer, getDocument, type PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import {
  mistySkyTokens,
  MISTY_SKY_TEXT_MUTED,
  MISTY_SKY_TEXT_SECONDARY,
} from '../theme/misty-sky.ts';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfPaperViewerProps {
  url: string | null;
  fileName: string;
  fallbackText?: string;
  compact?: boolean;
  highlightDiff?: boolean;
  compareText?: string;
  diffTint?: 'blue' | 'emerald';
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  onScrollContainer?: (e: UIEvent<HTMLDivElement>) => void;
}

function normalizeForDiff(raw: string): string {
  return raw.toLowerCase().replace(/[\s\p{P}]+/gu, '');
}

interface PdfPageCanvasProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  containerWidth: number;
  zoom: number;
  highlightDiff: boolean;
  normalizedCompareText: string;
  diffTint: 'blue' | 'emerald';
}

function PdfPageCanvas({
  doc,
  pageNumber,
  containerWidth,
  zoom,
  highlightDiff,
  normalizedCompareText,
  diffTint,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [pageSize, setPageSize] = useState<{ width: number; height: number; scale: number }>({
    width: 0,
    height: 0,
    scale: 1,
  });

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    let textLayerInstance: TextLayer | null = null;

    const renderPage = async () => {
      const page = await doc.getPage(pageNumber);
      if (cancelled) return;

      const baseViewport = page.getViewport({ scale: 1 });
      const availableWidth = Math.max(240, containerWidth - 36);
      const fitScale = Math.min(availableWidth / baseViewport.width, 1.45);
      const scale = Math.max(0.4, fitScale * zoom);
      const viewport = page.getViewport({ scale });

      setPageSize({ width: viewport.width, height: viewport.height, scale });

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;

      renderTask = page.render({
        canvas,
        canvasContext: ctx,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });

      try {
        await renderTask.promise;
      } catch (err) {
        if (cancelled) return;
        const name = (err as { name?: string })?.name;
        if (name === 'RenderingCancelledException') return;
        throw err;
      }

      if (cancelled) return;
      const textLayerEl = textLayerRef.current;
      if (!textLayerEl) return;

      textLayerEl.innerHTML = '';
      textLayerEl.style.setProperty('--scale-factor', String(viewport.scale));

      const textContent = await page.getTextContent();
      if (cancelled) return;

      textLayerInstance = new TextLayer({
        textContentSource: textContent,
        container: textLayerEl,
        viewport,
      });
      await textLayerInstance.render();
      if (cancelled) return;

      if (highlightDiff && normalizedCompareText) {
        const diffClass = diffTint === 'emerald' ? 'ms-pdf-diff-emerald' : 'ms-pdf-diff-blue';
        const spans = textLayerEl.querySelectorAll('span');
        spans.forEach((span) => {
          const norm = normalizeForDiff(span.textContent ?? '');
          if (norm.length >= 2 && !normalizedCompareText.includes(norm)) {
            span.classList.add(diffClass);
          }
        });
      }
    };

    void renderPage().catch(() => {
      // Errors handled gracefully by parent viewer state
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayerInstance?.cancel();
    };
  }, [doc, pageNumber, containerWidth, zoom, highlightDiff, normalizedCompareText, diffTint]);

  return (
    <div
      className="ms-pdf-page"
      data-testid="pdf-paper-page"
      style={{
        position: 'relative',
        width: pageSize.width > 0 ? `${pageSize.width}px` : '100%',
        height: pageSize.height > 0 ? `${pageSize.height}px` : '420px',
        backgroundColor: '#FFFFFF',
        borderRadius: '10px',
        border: `1px solid ${mistySkyTokens.dividerColor}`,
        boxShadow: '0 4px 20px rgba(15, 23, 42, 0.06)',
        overflow: 'hidden',
        flexShrink: 0,
      }}
    >
      <canvas ref={canvasRef} style={{ display: 'block' }} />
      <div
        ref={textLayerRef}
        className="textLayer"
        style={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
          lineHeight: 1,
        }}
      />
    </div>
  );
}

export function PdfPaperViewer({
  url,
  fileName,
  fallbackText,
  compact = false,
  highlightDiff = false,
  compareText = '',
  diffTint = 'blue',
  scrollContainerRef,
  onScrollContainer,
}: PdfPaperViewerProps) {
  const internalScrollRef = useRef<HTMLDivElement | null>(null);
  const containerRef = scrollContainerRef ?? internalScrollRef;
  const [containerWidth, setContainerWidth] = useState(640);
  const [zoom, setZoom] = useState(1);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedCompareText = useMemo(
    () => (highlightDiff && compareText ? normalizeForDiff(compareText) : ''),
    [highlightDiff, compareText],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateWidth = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);

  useEffect(() => {
    if (!url) {
      setDoc(null);
      setNumPages(0);
      setError(null);
      return;
    }

    let cancelled = false;
    let loadedDoc: PDFDocumentProxy | null = null;
    setLoading(true);
    setError(null);

    const loadingTask = getDocument({
      url,
      withCredentials: true,
    });

    void loadingTask.promise
      .then((pdf) => {
        if (cancelled) {
          if (typeof pdf?.destroy === 'function') {
            void pdf.destroy().catch(() => {});
          }
          return;
        }
        loadedDoc = pdf;
        setDoc(pdf);
        setNumPages(pdf.numPages);
      })
      .catch(() => {
        if (!cancelled) {
          setDoc(null);
          setNumPages(0);
          setError('PDF 预览加载失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (typeof loadingTask?.destroy === 'function') {
        void loadingTask.destroy().catch(() => {});
      }
      if (loadedDoc && typeof loadedDoc.destroy === 'function') {
        void loadedDoc.destroy().catch(() => {});
      }
    };
  }, [url]);

  const adjustZoom = (delta: number) => {
    setZoom((prev) => Math.max(0.6, Math.min(2.0, Number((prev + delta).toFixed(2)))));
  };

  if (!url) {
    return (
      <div
        ref={containerRef}
        onScroll={onScrollContainer}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: compact ? '16px' : '24px 32px',
          backgroundColor: mistySkyTokens.canvasBg,
          display: 'flex',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: '680px',
            padding: '28px 32px',
            borderRadius: '10px',
            backgroundColor: '#FFFFFF',
            border: `1px solid ${mistySkyTokens.dividerColor}`,
            boxShadow: '0 4px 20px rgba(15, 23, 42, 0.05)',
            fontSize: '13px',
            lineHeight: 1.8,
            whiteSpace: 'pre-line',
            color: mistySkyTokens.textPrimary,
            alignSelf: 'flex-start',
          }}
        >
          {fallbackText || '暂无简历正文'}
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: mistySkyTokens.canvasBg,
      }}
    >
      {/* Minimal misty-sky paper toolbar */}
      <div
        style={{
          height: compact ? '36px' : '40px',
          padding: compact ? '0 12px' : '0 18px',
          borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
          backgroundColor: '#FFFFFF',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexShrink: 0,
          fontSize: '12px',
          color: MISTY_SKY_TEXT_SECONDARY,
        }}
      >
        <span style={{ color: MISTY_SKY_TEXT_MUTED, fontSize: '11px' }}>
          {numPages > 0 ? `共 ${numPages} 页 · 可划词复制` : loading ? '加载纸面中...' : 'PDF 原件'}
        </span>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          <button
            type="button"
            aria-label="缩小"
            onClick={() => adjustZoom(-0.15)}
            style={{
              width: '24px',
              height: '24px',
              borderRadius: '6px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              color: mistySkyTokens.textPrimary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Minus size={12} />
          </button>
          <button
            type="button"
            aria-label="重置缩放"
            onClick={() => setZoom(1)}
            style={{
              minWidth: '44px',
              height: '24px',
              padding: '0 6px',
              borderRadius: '6px',
              border: 'none',
              backgroundColor: mistySkyTokens.canvasBg,
              color: mistySkyTokens.textPrimary,
              fontSize: '11px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="放大"
            onClick={() => adjustZoom(0.15)}
            style={{
              width: '24px',
              height: '24px',
              borderRadius: '6px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              color: mistySkyTokens.textPrimary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Plus size={12} />
          </button>

          <a
            href={url}
            download={fileName}
            title="下载原件"
            style={{
              marginLeft: '6px',
              height: '24px',
              padding: '0 8px',
              borderRadius: '6px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              color: MISTY_SKY_TEXT_SECONDARY,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '11px',
              textDecoration: 'none',
            }}
          >
            <Download size={11} />
            {!compact && <span>原件</span>}
          </a>
        </div>
      </div>

      {/* Pure white paper pages scroll area */}
      <div
        ref={containerRef}
        onScroll={onScrollContainer}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'auto',
          padding: compact ? '14px 12px 24px' : '18px 18px 28px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '16px',
        }}
      >
        {loading && !doc && (
          <div style={{ marginTop: '48px', fontSize: '12px', color: MISTY_SKY_TEXT_MUTED }}>
            正在渲染纯白纸面...
          </div>
        )}
        {error && !doc && (
          <div
            style={{
              width: '100%',
              maxWidth: '640px',
              padding: '24px 28px',
              borderRadius: '10px',
              backgroundColor: '#FFFFFF',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              fontSize: '13px',
              lineHeight: 1.8,
              whiteSpace: 'pre-line',
              color: mistySkyTokens.textPrimary,
            }}
          >
            {fallbackText || error}
          </div>
        )}
        {doc &&
          Array.from({ length: numPages }, (_, idx) => (
            <PdfPageCanvas
              key={`${url}-p-${idx + 1}`}
              doc={doc}
              pageNumber={idx + 1}
              containerWidth={containerWidth}
              zoom={zoom}
              highlightDiff={highlightDiff}
              normalizedCompareText={normalizedCompareText}
              diffTint={diffTint}
            />
          ))}
      </div>
    </div>
  );
}
