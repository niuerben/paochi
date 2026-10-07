import { chromium, type Browser } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import type { ResumeRenderer } from '../../../application/src/ports/application-v2.js';
import { DomainError } from '../../../domain/src/common.js';

export class ChromeResumeRenderer implements ResumeRenderer {
  private browsers = new Set<Browser>();
  async render(text: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const browser = await chromium
      .launch({ channel: 'chrome', headless: true, chromiumSandbox: true, timeout: 30000 })
      .catch(() => {
        throw new DomainError(
          'EXPORT_FORMAT_UNAVAILABLE',
          '本机 Chrome 无法启动，PDF 导出不可用',
          501,
        );
      });
    this.browsers.add(browser);
    const abort = () => {
      void browser.close();
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      const page = await browser.newPage();
      await page.route('**/*', (route) => route.abort());
      const escaped = text.replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
      );
      await page.setContent(
        `<html lang="zh"><meta charset="utf-8"><style>@page{size:A4;margin:18mm}body{font:11pt "Microsoft YaHei",sans-serif;line-height:1.55}article{white-space:pre-wrap;overflow-wrap:anywhere}</style><article>${escaped}</article></html>`,
      );
      const bytes = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
      });
      const parsed = await PDFDocument.load(bytes, { ignoreEncryption: false });
      if (
        !parsed.getPageCount() ||
        parsed
          .getPages()
          .some(
            (p) =>
              !Number.isFinite(p.getWidth()) ||
              !Number.isFinite(p.getHeight()) ||
              p.getWidth() <= 0 ||
              p.getHeight() <= 0,
          )
      )
        throw new Error('Invalid PDF pages');
      signal.throwIfAborted();
      return bytes;
    } catch (error) {
      signal.throwIfAborted();
      throw new DomainError('EXPORT_FORMAT_UNAVAILABLE', 'PDF 生成或解析验证失败', 501);
    } finally {
      signal.removeEventListener('abort', abort);
      this.browsers.delete(browser);
      await browser.close();
    }
  }
  async close() {
    await Promise.all([...this.browsers].map((b) => b.close()));
  }
}
