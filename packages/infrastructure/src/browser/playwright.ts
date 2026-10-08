import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  chromium,
  type BrowserContext,
  type Page,
  type Frame,
  type ElementHandle,
  type JSHandle,
} from 'playwright-core';
import { applicationUrlSchema } from '../../../contracts/src/sources/index.js';
import { resumeExportOutput, formControlPolicy, validNumericAnswer } from '../../../contracts/src/materials/index.js';
import { DomainError } from '../../../domain/src/common.js';
import type {
  BrowserPort,
  BrowserBinding,
  BrowserOpenRequest,
  BrowserObservation,
  ObservedControl,
  BrowserWriteContext,
  BrowserWriteResult,
  BrowserItemResult,
  BrowserFileResolver,
  BrowserFile,
} from '../../../application/src/ports/browser.js';

type Target = { frame: Frame; elements: ElementHandle[]; membership: number[] };
type ControlRegistry = {
  ids: WeakMap<object, number>; next: number;
  uploads: Map<HTMLElement, { input: HTMLInputElement; files: File[] }>;
  uploadOwners: WeakMap<HTMLInputElement, HTMLElement>;
};
type FrameIdentity = {
  id: string;
  registry: JSHandle<ControlRegistry>;
};
type Session = {
  id: string;
  taskId: string;
  jobId: string;
  page: Page;
  hosts: Set<string>;
  queue: Promise<unknown>;
  targets: Map<string, Target>;
  ids: Map<string, string>;
  structure?: string;
  snapshotId: string;
  blocked?: string;
  redirects: Map<Frame, string>;
  submissionUrl?: string;
  verificationSeen?: boolean;
};
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(code: string, message: string): never {
  throw new DomainError(code, message);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class PlaywrightBrowser implements BrowserPort {
  private submissions = new Map<string, { session: Session; input: BrowserWriteContext; element: ElementHandle }>();
  private context?: Promise<BrowserContext>;
  private sessions = new Map<string, Session>();
  private frames = new WeakMap<Frame, FrameIdentity>();
  private closing = false;
  private challenges = new Map<string, { id: string; frame: Frame; input: ElementHandle<HTMLInputElement> }>();
  constructor(
    private dataDir: string,
    private resolveFile?: BrowserFileResolver,
  ) {}

  private allowed(url: string, hosts: Set<string>) {
    const parsed = applicationUrlSchema.safeParse(url);
    return parsed.success && hosts.has(new URL(parsed.data).hostname.toLowerCase());
  }
  /** Provider frames load normally, but never supply application controls or submission targets. */
  private auxiliaryFrame(url: string) {
    const parsed = applicationUrlSchema.safeParse(url);
    if (!parsed.success) return false;
    const u = new URL(parsed.data);
    return (u.hostname === 'www.recaptcha.net' && u.pathname.startsWith('/recaptcha/')) ||
      (u.hostname === 'content.googleapis.com' && u.pathname === '/static/proxy.html');
  }
  private launch() {
    if (this.closing) fail('BROWSER_SESSION_CLOSED', '浏览器适配器已关闭');
    if (!this.context) {
      this.context = chromium
        .launchPersistentContext(join(this.dataDir, 'browser', 'chrome'), {
          channel: 'chrome',
          headless: false,
          chromiumSandbox: true,
          serviceWorkers: 'block',
          timeout: 30000,
        })
        .then((context) => {
          context.setDefaultTimeout(10000);
          context.setDefaultNavigationTimeout(30000);
          context.on('close', () => {
            this.sessions.clear();
            this.context = undefined;
          });
          return context;
        })
        .catch((error: unknown) => {
          this.context = undefined;
          const message = error instanceof Error ? error.message : '';
          if (/executable.*(?:exist|found)|distribution.*not found/i.test(message))
            fail('BROWSER_NOT_INSTALLED', '本机 Chrome 未安装');
          if (/ProcessSingleton|profile.*(?:use|lock)|SingletonLock/i.test(message))
            fail('BROWSER_PROFILE_IN_USE', '泡池浏览器资料目录已被占用');
          fail('BROWSER_START_FAILED', 'Chrome 启动失败');
        });
    }
    return this.context;
  }
  private session(binding: BrowserBinding) {
    const s = this.sessions.get(binding.browserSessionId);
    if (!s || s.page.isClosed()) fail('BROWSER_SESSION_CLOSED', '浏览器会话已关闭，请重新打开');
    if (s.taskId !== binding.taskId || s.jobId !== binding.jobId)
      fail('SUBJECT_MISMATCH', '浏览器会话不属于当前任务或岗位');
    return s;
  }
  private serial<T>(s: Session, signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    const operation = s.queue
      .catch(() => {})
      .then(async () => {
        signal.throwIfAborted();
        if (s.page.isClosed()) fail('BROWSER_SESSION_CLOSED', '浏览器会话已关闭');
        const abort = () => {
          void s.page.close().catch(() => {});
        };
        signal.addEventListener('abort', abort, { once: true });
        try {
          const result = await action();
          signal.throwIfAborted();
          return result;
        } catch (error) {
          signal.throwIfAborted();
          throw error;
        } finally {
          signal.removeEventListener('abort', abort);
        }
      });
    s.queue = operation;
    return operation;
  }
  async open(input: BrowserOpenRequest, signal: AbortSignal): Promise<BrowserObservation> {
    signal.throwIfAborted();
    const hosts = new Set(input.allowedHosts.map((host) => host.toLowerCase()));
    if (!this.allowed(input.pageUrl, hosts))
      fail('BROWSER_TARGET_REJECTED', '申请页面必须是允许域内的 HTTPS URL');
    const context = await this.launch();
    signal.throwIfAborted();
    const page = await context.newPage();
    const s: Session = {
      id: randomUUID(),
      taskId: input.taskId,
      jobId: input.jobId,
      page,
      hosts,
      queue: Promise.resolve(),
      targets: new Map(),
      ids: new Map(),
      snapshotId: randomUUID(),
      redirects: new Map(),
    };
    this.sessions.set(s.id, s);
    page.on('close', () => {
      this.sessions.delete(s.id);
    });
    page.on('framenavigated', (frame) => {
      const old = this.frames.get(frame);
      // Greenhouse uses same-document history navigation while rendering. Keep
      // the live registry in that case; disposing it races an ongoing read.
      if (old) void frame.evaluate(() => true, old.registry).catch(() => {
        if (this.frames.get(frame) === old) this.frames.delete(frame);
      });
    });
    page.on('popup', (popup) => {
      s.blocked = '网页打开了未绑定的新窗口，需要接管';
      void popup.close().catch(() => {});
    });
    await page.route('**/*', async (route) => {
      try {
        if (!route.request().isNavigationRequest()) {
          await route.continue();
          return;
        }
        const auxiliary = route.request().frame() !== page.mainFrame() && this.auxiliaryFrame(route.request().url());
        if (!this.allowed(route.request().url(), hosts) && !auxiliary) {
          s.blocked = '网页导航或 iframe 超出允许域';
          await route.abort('blockedbyclient');
          return;
        }
        // Inspect each redirect response before allowing Chrome to follow its Location.
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 30000 });
        const location = response.headers().location;
        if (response.status() >= 300 && response.status() < 400 && location) {
          const destination = new URL(location, response.url()).href;
          if (!this.allowed(destination, hosts) && !(auxiliary && this.auxiliaryFrame(destination))) {
            s.blocked = '网页重定向超出允许域';
            await route.abort('blockedbyclient');
          } else if ([307, 308].includes(response.status()) && route.request().method() !== 'GET') {
            s.blocked = '需要重放写入请求的重定向必须由用户处理';
            await route.abort('blockedbyclient');
          } else {
            // Chromium does not route subsequent redirect hops. Finish this response without
            // Location, then follow each validated hop explicitly during the next observation.
            s.redirects.set(route.request().frame(), destination);
            await route.fulfill({ status: 200, contentType: 'text/html', body: '' });
          }
        } else await route.fulfill({ response });
      } catch {
        // Closing/aborting a Page can dispose a pending route.fetch. Consume that
        // rejection here; the owning navigation reports its failure to the caller.
        await route.abort('failed').catch(() => {});
      }
    });
    try {
      return await this.serial(s, signal, async () => {
        await page.goto(input.pageUrl, { waitUntil: 'domcontentloaded' });
        return this.read(s);
      });
    } catch (error) {
      await page.close().catch(() => {});
      if (s.blocked) fail('BROWSER_TARGET_REJECTED', s.blocked);
      signal.throwIfAborted();
      if (error instanceof DomainError) throw error;
      fail('BROWSER_NAVIGATION_FAILED', '申请页面打开失败或超时');
    }
  }
  async observe(binding: BrowserBinding, signal: AbortSignal) {
    const s = this.session(binding);
    return this.serial(s, signal, () => this.read(s));
  }

  private async read(s: Session): Promise<BrowserObservation> {
    let hops = 0;
    while (s.redirects.size) {
      if (++hops > 10) fail('BROWSER_TARGET_REJECTED', '网页重定向次数过多');
      const redirects = [...s.redirects];
      s.redirects.clear();
      for (const [frame, destination] of redirects) {
        if (!frame.isDetached()) await frame.goto(destination, { waitUntil: 'domcontentloaded' });
      }
    }
    if (!this.allowed(s.page.url(), s.hosts)) fail('BROWSER_TARGET_REJECTED', '当前页面超出允许域');
    const targets = new Map<string, Target>();
    const controls: ObservedControl[] = [];
    const issues: string[] = s.blocked ? [s.blocked] : [];
    let login = false,
      captcha = false;
    const websiteIssues: string[] = [];
    for (const frame of s.page.frames()) {
      if (frame !== s.page.mainFrame() && this.auxiliaryFrame(frame.url())) continue;
      if (!this.allowed(frame.url(), s.hosts)) {
        if (frame !== s.page.mainFrame() && frame.url() === 'about:blank') {
          const element = await frame.frameElement();
          const empty = await element.evaluate(node => {
            const e = node as HTMLIFrameElement;
            const rect = e.getBoundingClientRect();
            return !e.getAttribute('src') && !e.getAttribute('srcdoc') && !rect.width && !rect.height;
          });
          await element.dispose();
          if (empty) continue;
        }
        if (frame !== s.page.mainFrame()) issues.push('iframe 尚未加载或不在允许域内');
        continue;
      }
      let identity = this.frames.get(frame);
      if (frame === s.page.mainFrame()) {
        const action = await frame.locator('form#application_form,form#application-form,form[data-testid=application-form]').evaluateAll(forms =>
          forms.length === 1 ? (forms[0] as HTMLFormElement).action : undefined);
        if (action && this.allowed(action, s.hosts)) s.submissionUrl = action;
      }
      if (identity) {
        try { await frame.evaluate(() => true, identity.registry); }
        catch { this.frames.delete(frame); identity = undefined; }
      }
      if (!identity) {
        identity = {
          id: randomUUID(),
          registry: await frame.evaluateHandle(() => {
            const registry: ControlRegistry = { ids: new WeakMap(), next: 0,
              uploads: new Map(), uploadOwners: new WeakMap() };
            // Capture the browser's actual File objects before React removes the input.
            document.addEventListener('change', event => {
              const input = event.target;
              if (!(input instanceof HTMLInputElement) || input.type !== 'file') return;
              const owner = input.closest<HTMLElement>('.file-upload[role=group][aria-labelledby]');
              if (!owner) return;
              registry.uploadOwners.set(input, owner);
              registry.uploads.set(owner, { input, files: [...(input.files ?? [])] });
            }, true);
            return registry;
          }),
        };
        this.frames.set(frame, identity);
      }
      const state = await frame.evaluate(() => ({
        login: [...document.querySelectorAll('input[type=password]')].some(
          (node) => { const e = node as HTMLInputElement;
            return e.getClientRects().length > 0 && e.autocomplete !== 'one-time-code' &&
              !/security[\s_-]*code|verification[\s_-]*code|验证码|安全码/i.test([e.id, e.name, e.getAttribute('aria-label'), ...[...(e.labels ?? [])].map(l => l.textContent)].join(' ')); },
        ),
        captcha: [
          ...document.querySelectorAll(
            '[data-sitekey],iframe[src*="recaptcha"],iframe[src*="hcaptcha"],input[name*="captcha" i]',
          ),
        ].some((e) => {
          const rect = e.getBoundingClientRect();
          const style = getComputedStyle(e);
          if (!rect.width || !rect.height || style.display === 'none' || style.visibility === 'hidden') return false;
          if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
          if (e instanceof HTMLInputElement && e.type === 'hidden') return false;
          if (e instanceof HTMLIFrameElement && /recaptcha/i.test(e.src)) {
            try {
              const url = new URL(e.src);
              // An invisible anchor badge is not a user challenge. A visible bframe is.
              if (url.pathname.endsWith('/anchor') && url.searchParams.get('size') === 'invisible') return false;
            } catch { /* Unknown visible widgets require takeover. */ }
          }
          return true;
        }),
        errors: [...document.querySelectorAll('[role=alert],[aria-live=assertive]')]
          .filter((e) => e.getClientRects().length > 0)
          .map((e) => e.textContent || '')
          .filter((text) => text.trim().length > 0),
      }));
      login ||= state.login;
      captcha ||= state.captcha;
      // Verification errors may echo the secret; never return their raw text.
      const hasSecretInput = await frame.locator('input').evaluateAll(nodes => nodes.some(node => {
        const e = node as HTMLInputElement;
        return e.autocomplete === 'one-time-code' || /security[\s_-]*code|verification[\s_-]*code|验证码|安全码/i.test(
          [e.name, e.id, e.getAttribute('aria-label'), ...[...(e.labels ?? [])].map(l => l.textContent)].join(' '));
      }));
      s.verificationSeen ||= hasSecretInput;
      if (!s.verificationSeen) websiteIssues.push(...state.errors);
      const elements = await frame
        .locator(
          'input,textarea,select,[role=combobox],[role=textbox],[role=checkbox],[role=radio],[role=listbox],[contenteditable=true]',
        )
        .elementHandles();
      const detachedUploads = await frame.evaluateHandle(registry => [...registry.uploads]
        .filter(([owner, upload]) => owner.isConnected && !upload.input.isConnected &&
          !owner.querySelector('input[type=file]') && !!owner.querySelector('.file-upload__filename'))
        .map(([, upload]) => upload.input), identity.registry);
      for (const handle of (await detachedUploads.getProperties()).values()) {
        const element = handle.asElement();
        if (element) elements.push(element);
        else await handle.dispose();
      }
      await detachedUploads.dispose();
      for (const element of elements) {
        let combo: { choices: string[]; value: string; required: boolean } | undefined;
        const isCombo = await element.evaluate(node => { const e = node as HTMLInputElement; return e.getAttribute('role') === 'combobox' && e.tagName === 'INPUT' && e.type !== 'hidden' && e.getClientRects().length > 0; });
        if (isCombo) {
          const multi = await element.evaluate(node => { const e = node as HTMLElement; return !!e.closest('[class*="multi-value"], [data-multiple=true]') || !!e.parentElement?.parentElement?.querySelector('[class*="multiValue"],[class*="multi-value"]'); });
          if (!multi) {
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                const selected = await element.evaluate(node => { const e = node as HTMLElement; return { value: e.closest('[class*="control"]')?.querySelector('[class*="singleValue"],[class*="single-value"]')?.textContent || '', required: e.getAttribute('aria-required') === 'true' }; });
                await element.click();
                await frame.waitForFunction(node => {
                  const id = (node as HTMLElement).getAttribute('aria-controls');
                  return !!id && !!document.getElementById(id)?.querySelector('[role=option]');
                }, element, { timeout: 5000 });
                const listId = await element.getAttribute('aria-controls');
                const multiList = await frame.locator('[role=listbox]').evaluateAll((lists, id) => lists.some(e => e.id === id && e.getAttribute('aria-multiselectable') === 'true'), listId);
                const menu = await frame.locator('[role=option]').evaluateAll((options, id) => {
                  const members = options.filter(node => node.closest('[role=listbox]')?.id === id && node.getAttribute('aria-disabled') !== 'true');
                  const chosen = members.filter(node => node.getAttribute('aria-selected') === 'true');
                  return { choices: members.map(node => (node as HTMLElement).innerText.trim()),
                    selected: chosen.length === 1 ? (chosen[0] as HTMLElement).innerText.trim() : undefined };
                }, listId);
                const choices = menu.choices;
                await element.press('Escape');
                if (!multiList && choices.length && new Set(choices).size === choices.length)
                  combo = { ...selected, value: menu.selected ?? selected.value, choices };
              } catch {
                // A missed open/async render may leave the menu closed or half-open.
                await element.press('Escape').catch(() => {});
              }
              if (combo) break;
            }
          }
        }
        const raw = await element.evaluate(async (node, registry) => {
          const e = node as HTMLInputElement;
          const uploadOwner = e.type === 'file' ?
            e.closest<HTMLElement>('.file-upload[role=group][aria-labelledby]') || registry.uploadOwners.get(e) : undefined;
          if (uploadOwner && e.isConnected) {
            registry.uploadOwners.set(e, uploadOwner);
            registry.uploads.set(uploadOwner, { input: e, files: [...(e.files ?? [])] });
          }
          if (
            ['hidden', 'submit', 'button', 'reset', 'image'].includes(e.type) ||
            (e.getAttribute('aria-hidden') === 'true' && e.tabIndex === -1 && !!e.closest('.select-shell')?.querySelector('[role=combobox]')) ||
            (!e.getClientRects().length && e.type !== 'file')
          )
            return null;
          // Object methods stay self-contained when tsx preserves function names.
          const { identity } = { identity(value: object) {
            let key = registry.ids.get(value);
            if (!key) {
              key = ++registry.next;
              registry.ids.set(value, key);
            }
            return key;
          } };
          const tag = e.tagName.toLowerCase();
          const { labelText } = { labelText(label: HTMLLabelElement) {
            const copy = label.cloneNode(true) as HTMLLabelElement;
            copy
              .querySelectorAll('input,textarea,select,button')
              .forEach((control) => control.remove());
            return copy.textContent?.trim() || '';
          } };
          const uploadLabel = e.type === 'file' && e.id ? document.getElementById(`upload-label-${e.id}`)?.textContent?.trim() : undefined;
          const label = uploadLabel || (e.labels?.length
            ? [...e.labels].map(labelText).join(' ')
            : e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.name || e.id || '');
          if (e.autocomplete === 'one-time-code' || /security[\s_-]*code|verification[\s_-]*code|验证码|安全码/i.test([label, e.name, e.id].join(' '))) return null;
          const members =
            e.type === 'radio' && e.name
              ? [...document.querySelectorAll<HTMLInputElement>('input[type=radio]')].filter(
                  (r) => r.name === e.name && r.form === e.form,
                )
              : [e];
          const key =
            e.type === 'radio' && e.name
              ? `radio:${e.form ? identity(e.form) : 0}:${e.name}:${members.map(identity).join(',')}`
              : String(identity(uploadOwner || e));
          const { memberLabel } = { memberLabel(r: HTMLInputElement) {
            return r.labels?.[0] ? labelText(r.labels[0]) : r.getAttribute('aria-label') || r.value;
          } };
          const choices =
            tag === 'select'
              ? [...(node as HTMLSelectElement).options].map((o) => o.label)
              : e.type === 'radio'
                ? members.map(memberLabel)
                : [];
          const choiceValues =
            tag === 'select'
              ? [...(node as HTMLSelectElement).options].map((o) => o.value)
              : e.type === 'radio'
                ? members.map((r) => r.value)
                : [];
          const choiceDisabled =
            tag === 'select'
              ? [...(node as HTMLSelectElement).options].map(
                  (o) =>
                    o.disabled ||
                    (o.parentElement instanceof HTMLOptGroupElement && o.parentElement.disabled),
                )
              : e.type === 'radio'
                ? members.map((r) => r.disabled)
                : [];
          const type =
            tag === 'textarea' ||
            (tag === 'input' && ['text', 'email', 'tel', 'search', 'number'].includes(e.type))
              ? 'TEXT'
              : tag === 'input' && e.type === 'url'
                ? 'URL'
                : (tag === 'select' && !(node as HTMLSelectElement).multiple) || e.type === 'radio'
                  ? 'CHOICE'
                  : tag === 'input' && e.type === 'file' && !e.multiple
                    ? 'FILE'
                    : 'UNSUPPORTED';
          const value =
            e.type === 'password'
              ? ''
              : tag === 'select'
                ? ((node as HTMLSelectElement).selectedOptions[0]?.label ?? '')
                : e.type === 'radio'
                  ? members.find((r) => r.checked)
                    ? memberLabel(members.find((r) => r.checked)!)
                    : ''
                  : typeof e.value === 'string'
                    ? e.value
                    : (node.textContent ?? '');
          const retained = uploadOwner && !e.isConnected ? registry.uploads.get(uploadOwner)?.files : undefined;
          const attachedName = uploadOwner?.querySelector<HTMLElement>('.file-upload__filename p');
          const actualFiles = retained ?
            (attachedName?.checkVisibility() && retained.length === 1 && attachedName.innerText.trim() === retained[0].name ? retained : []) :
            [...(e.type === 'file' ? (e.files ?? []) : [])];
          const files = await Promise.all(
            actualFiles.map(async (file) => ({
              name: file.name,
              mimeType: file.type,
              byteLength: file.size,
              sha256: [
                ...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
              ]
                .map((b) => b.toString(16).padStart(2, '0'))
                .join(''),
            })),
          );
          const max = Number(e.getAttribute('data-max-bytes'));
          return {
            key,
            members: uploadOwner ? [identity(uploadOwner)] : members.map(identity),
            label,
            required: members.some((r) => r.required || r.getAttribute('aria-required') === 'true') || !!uploadLabel?.endsWith('*'),
            type,
            controlType: `${tag}:${e.type || e.getAttribute('role') || 'custom'}`,
            value,
            choices,
            choiceValues,
            choiceDisabled,
            maxLength: e.maxLength >= 0 ? e.maxLength : undefined,
            minLength: e.minLength >= 0 ? e.minLength : undefined,
            pattern: e.getAttribute('pattern') ?? undefined,
            numeric: e.type === 'number' ? {
              ...(e.min && Number.isFinite(Number(e.min)) ? { min: Number(e.min) } : {}),
              ...(e.max && Number.isFinite(Number(e.max)) ? { max: Number(e.max) } : {}),
              step: e.step === 'any' ? 'any' as const : Number(e.step) > 0 ? Number(e.step) : 1,
            } : undefined,
            accept: (e.accept || '')
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean),
            maxBytes: Number.isSafeInteger(max) && max > 0 ? max : undefined,
            files,
            validationMessage: members
              .map((r) =>
                [
                  r.validationMessage || '',
                  ...(r.getAttribute('aria-invalid') === 'true'
                    ? (r.getAttribute('aria-errormessage') || '')
                        .split(/\s+/)
                        .map((id) => document.getElementById(id)?.textContent || '')
                    : []),
                ]
                  .filter(Boolean)
                  .join('\n'),
              )
              .filter(Boolean)
              .join('\n'),
            disabled: members.some((r) => r.disabled),
            readOnly: !!e.readOnly,
          };
        }, identity.registry);
        if (raw && combo) {
          raw.type = 'CHOICE'; raw.controlType = 'greenhouse:combobox'; raw.choices = combo.choices;
          raw.choiceValues = combo.choices; raw.choiceDisabled = combo.choices.map(() => false);
          raw.value = combo.value; raw.required ||= combo.required;
        } else if (raw && isCombo) raw.type = 'UNSUPPORTED';
        if (!raw) {
          await element.dispose();
          continue;
        }
        const ref = `${identity.id}:${raw.key}`;
        const existing = targets.get(ref);
        if (existing) {
          existing.elements.push(element);
          continue;
        }
        targets.set(ref, { frame, elements: [element], membership: raw.members });
        let id = s.ids.get(ref);
        if (!id) {
          id = randomUUID();
          s.ids.set(ref, id);
        }
        const { key: _key, members: _members, ...data } = raw;
        const validChoices =
          raw.type !== 'CHOICE' ||
          (raw.choices.length > 0 && raw.choices.length <= formControlPolicy.maxObservedChoices && raw.choices.every(c => c.trim().length > 0 && c.length <= 300) && new Set(raw.choices).size === raw.choices.length);
        controls.push({
          ...data,
          controlType: validChoices ? data.controlType : `${data.controlType}:choices-outside-contract`,
          id,
          fieldRef: ref,
          type: validChoices ? raw.type : 'UNSUPPORTED',
        } as ObservedControl);
      }
    }
    if (controls.length > 120) fail('FORM_VALIDATION_FAILED', '网页控件数量超出观察范围');
    const ordered = [...controls].sort((a, b) => a.fieldRef.localeCompare(b.fieldRef));
    const structure = digest(
      ordered.map(
        ({ value: _value, files: _files, validationMessage: _validation, ...control }) => ({
          ...control,
          membership: targets.get(control.fieldRef)!.membership,
        }),
      ),
    );
    if (s.structure !== structure) {
      s.snapshotId = randomUUID();
      s.structure = structure;
    }
    for (const target of s.targets.values())
      for (const element of target.elements) await element.dispose().catch(() => {});
    s.targets = targets;
    const access = captcha
      ? 'CAPTCHA_REQUIRED'
      : login
        ? 'LOGIN_REQUIRED'
        : issues.length || !controls.length
          ? 'USER_TAKEOVER_REQUIRED'
          : 'AVAILABLE';
    // Explicit website errors are review data, not a reason to deny corrective filling.
    issues.push(...websiteIssues);
    return {
      id: s.snapshotId,
      observationId: randomUUID(),
      binding: {
        taskId: s.taskId,
        jobId: s.jobId,
        browserSessionId: s.id,
        pageUrl: s.page.url(),
        pageRevision: digest({ url: s.page.url(), structure, controls: ordered, access, issues }),
      },
      observedAt: new Date().toISOString(),
      controls,
      access,
      issues,
    };
  }
  private async validate(s: Session, input: BrowserWriteContext) {
    const observation = await this.read(s);
    if (
      input.formSnapshotId !== observation.id ||
      input.binding.pageUrl !== observation.binding.pageUrl ||
      input.binding.pageRevision !== observation.binding.pageRevision
    )
      fail('FORM_REFERENCE_STALE', '网页已变化，请重新读取');
    if (observation.access !== 'AVAILABLE') fail('BROWSER_TAKEOVER_REQUIRED', '网页需要用户接管');
    return observation;
  }
  private itemError(
    fieldRef: string,
    error: unknown,
    fallback = 'FORM_VALIDATION_FAILED',
  ): BrowserItemResult {
    const code = error instanceof DomainError ? error.code : fallback;
    return {
      fieldRef,
      status:
        code === 'BROWSER_TAKEOVER_REQUIRED' || code === 'FORM_FIELD_UNSUPPORTED'
          ? 'NEEDS_USER'
          : 'FAILED',
      code,
      message: error instanceof DomainError ? error.message : '网页操作失败或超时',
    };
  }
  private async finish(
    s: Session,
    observation: BrowserObservation,
    results: BrowserItemResult[],
  ): Promise<BrowserWriteResult> {
    try {
      return { observation: await this.read(s), observationState: 'CURRENT', results };
    } catch {
      return {
        observation: {
          ...observation,
          access: 'USER_TAKEOVER_REQUIRED',
          issues: [
            ...observation.issues,
            '操作后无法重新观察；以下为最后一次已知状态，请重新打开页面核对',
          ],
        },
        observationState: 'LAST_KNOWN',
        results,
      };
    }
  }
  async fill(
    input: BrowserWriteContext & {
      fields: Array<{ fieldRef: string; expectedValue: string; answer: string }>;
    },
    signal: AbortSignal,
  ): Promise<BrowserWriteResult> {
    const s = this.session(input.binding);
    return this.serial(s, signal, async () => {
      let observation = await this.validate(s, input);
      const results: BrowserItemResult[] = [];
      const seen = new Set<string>();
      for (const field of input.fields) {
        signal.throwIfAborted();
        try {
          const before = seen.size === 0 ? observation : await this.validate(s, {
            binding: observation.binding,
            formSnapshotId: observation.id,
          });
          const control = before.controls.find((c) => c.fieldRef === field.fieldRef);
          if (!control || seen.has(field.fieldRef))
            fail('FORM_REFERENCE_STALE', '控件引用失效或重复');
          seen.add(field.fieldRef);
          if (control.value !== field.expectedValue)
            fail('FORM_REFERENCE_STALE', '用户已修改字段，请重新核对');
          if (!['TEXT', 'URL', 'CHOICE'].includes(control.type))
            fail('FORM_FIELD_UNSUPPORTED', '不支持此控件');
          if (control.disabled || control.readOnly)
            fail('BROWSER_TAKEOVER_REQUIRED', '控件不可编辑');
          if (control.numeric && !validNumericAnswer(field.answer, control.numeric))
            fail('FORM_VALIDATION_FAILED', '答案不满足网页数字范围或步长');
          if (
            Array.from(field.answer).length > 10000 ||
            (control.maxLength !== undefined && field.answer.length > control.maxLength)
          )
            fail('FORM_VALIDATION_FAILED', '答案超出网页长度限制');
          if (
            control.type === 'URL' &&
            field.answer &&
            !applicationUrlSchema.safeParse(field.answer).success
          )
            fail('FORM_VALIDATION_FAILED', '链接答案须为不含凭据的 HTTPS URL');
          const target = s.targets.get(field.fieldRef)!;
          if (control.type === 'CHOICE') {
            const index = control.choices.indexOf(field.answer);
            if (index < 0) fail('FORM_VALIDATION_FAILED', '答案不在原始选项中');
            if (control.choiceDisabled[index]) fail('FORM_VALIDATION_FAILED', '该选项不可选择');
            if (control.controlType.startsWith('select:'))
              await target.elements[0].selectOption({ index });
            else if (control.controlType === 'greenhouse:combobox') {
              await target.elements[0].click();
              await target.frame.waitForFunction(node => {
                const id = (node as HTMLElement).getAttribute('aria-controls');
                return !!id && !!document.getElementById(id)?.querySelector('[role=option]');
              }, target.elements[0], { timeout: 5000 });
              const listId = await target.elements[0].getAttribute('aria-controls');
              const options = await target.frame.locator('[role=option]').elementHandles();
              try {
                const matches: ElementHandle[] = [];
                for (const option of options)
                  if (await option.evaluate((node, input) => { const e = node as HTMLElement; return e.closest('[role=listbox]')?.id === input.id && e.textContent?.trim() === input.answer && e.getAttribute('aria-disabled') !== 'true'; }, { id: listId, answer: field.answer })) matches.push(option);
                if (matches.length !== 1) fail('FORM_REFERENCE_STALE', '单选选项已改变');
                await matches[0].click();
              } finally { await Promise.all(options.map(o => o.dispose())); }
            }
            else await target.elements[index].check();
          } else await target.elements[0].fill(field.answer);
          signal.throwIfAborted();
          observation = await this.read(s);
          const readback = observation.controls.find((c) => c.fieldRef === field.fieldRef)?.value;
          if (readback === undefined) fail('FORM_REFERENCE_STALE', '操作后控件已被替换');
          results.push({ fieldRef: field.fieldRef, status: 'FILLED', readback });
        } catch (error) {
          signal.throwIfAborted();
          results.push(this.itemError(field.fieldRef, error));
        }
      }
      return results.every(result => result.status === 'FILLED')
        ? { observation, observationState: 'CURRENT', results }
        : this.finish(s, observation, results);
    });
  }
  private async file(file: BrowserFile, signal: AbortSignal) {
    if (!this.resolveFile) fail('ATTACHMENT_UPLOAD_FAILED', '尚未接入受认证的文件能力');
    const parsed = resumeExportOutput.safeParse(file);
    if (!parsed.success) fail('ATTACHMENT_UPLOAD_FAILED', '文件元数据无效');
    const fileSignal = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
    const resolved = await new Promise<{ file: BrowserFile; bytes: Uint8Array }>(
      (resolve, reject) => {
        const abort = () => reject(fileSignal.reason);
        fileSignal.addEventListener('abort', abort, { once: true });
        this.resolveFile!(file, fileSignal)
          .then(resolve, reject)
          .finally(() => fileSignal.removeEventListener('abort', abort));
      },
    );
    signal.throwIfAborted();
    if (
      !same(resumeExportOutput.safeParse(resolved.file).data, parsed.data) ||
      resolved.bytes.byteLength !== file.byteLength ||
      /[\\/\x00]/.test(file.fileName)
    )
      fail('ATTACHMENT_UPLOAD_FAILED', '实际文件或源版本与元数据不符');
    const bytes = Buffer.from(resolved.bytes);
    if (file.format === 'TXT') {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        fail('ATTACHMENT_UPLOAD_FAILED', 'TXT 文件不是有效 UTF-8');
      }
      if (bytes.subarray(0, 5).toString() === '%PDF-')
        fail('ATTACHMENT_UPLOAD_FAILED', '文件内容与 TXT 类型不符');
    } else if (
      !bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
      !bytes.subarray(-1024).includes(Buffer.from('%%EOF'))
    ) {
      fail('ATTACHMENT_UPLOAD_FAILED', '文件内容与 PDF 类型不符');
    }
    return bytes;
  }
  async upload(
    input: BrowserWriteContext & {
      attachments: Array<{
        fieldRef: string;
        expectedFiles: import('../../../application/src/ports/browser.js').ObservedFile[];
        file: BrowserFile;
      }>;
    },
    signal: AbortSignal,
  ): Promise<BrowserWriteResult> {
    const s = this.session(input.binding);
    return this.serial(s, signal, async () => {
      let observation = await this.validate(s, input);
      const results: BrowserItemResult[] = [];
      const seen = new Set<string>();
      for (const item of input.attachments) {
        signal.throwIfAborted();
        try {
          const bytes = await this.file(item.file, signal);
          const before = await this.validate(s, {
            binding: observation.binding,
            formSnapshotId: observation.id,
          });
          const control = before.controls.find((c) => c.fieldRef === item.fieldRef);
          if (!control || seen.has(item.fieldRef))
            fail('FORM_REFERENCE_STALE', '附件控件引用失效或重复');
          seen.add(item.fieldRef);
          if (control.type !== 'FILE') fail('FORM_FIELD_UNSUPPORTED', '不支持此附件控件');
          if (control.disabled) fail('BROWSER_TAKEOVER_REQUIRED', '附件控件不可编辑');
          if (!same(control.files, item.expectedFiles))
            fail('FORM_REFERENCE_STALE', '用户已修改附件');
          if (control.maxBytes !== undefined && bytes.length > control.maxBytes)
            fail('ATTACHMENT_UPLOAD_FAILED', '文件超出网站大小限制');
          if (
            control.accept.length &&
            !control.accept.some(
              (a) =>
                a.toLowerCase() === item.file.mimeType ||
                (a.startsWith('.') && item.file.fileName.toLowerCase().endsWith(a.toLowerCase())) ||
                (a.endsWith('/*') && item.file.mimeType.startsWith(a.slice(0, -1))),
            )
          )
            fail('ATTACHMENT_UPLOAD_FAILED', '网站不接受此文件类型');
          const uploadTarget = s.targets.get(item.fieldRef)!;
          const uploadInput = uploadTarget.elements[0];
          if (!await uploadInput.evaluate(e => e.isConnected))
            fail('BROWSER_TAKEOVER_REQUIRED', '网站已收起附件控件，需先移除当前附件后重试');
          const owner = await uploadInput.evaluateHandle(e => (e as HTMLElement).closest('.file-upload[role=group][aria-labelledby]'));
          try {
            await uploadInput.setInputFiles({
              name: item.file.fileName,
              mimeType: item.file.mimeType,
              buffer: bytes,
            });
            if (owner.asElement()) await uploadTarget.frame.waitForFunction(node => {
              const name = (node as HTMLElement).querySelector<HTMLElement>('.file-upload__filename p');
              return !!name?.checkVisibility();
            }, owner, { timeout: 10000 });
          } finally { await owner.dispose(); }
          signal.throwIfAborted();
          observation = await this.read(s);
          const observed = observation.controls.find((c) => c.fieldRef === item.fieldRef)?.files;
          if (
            observed?.length !== 1 ||
            observed[0].name !== item.file.fileName ||
            observed[0].mimeType !== item.file.mimeType ||
            observed[0].byteLength !== bytes.length ||
            observed[0].sha256 !== createHash('sha256').update(bytes).digest('hex')
          )
            fail('ATTACHMENT_UPLOAD_FAILED', '附件实际内容回读不匹配');
          results.push({
            fieldRef: item.fieldRef,
            status: 'UPLOADED',
            file: item.file,
            observedFile: observed[0],
          });
        } catch (error) {
          signal.throwIfAborted();
          results.push(this.itemError(item.fieldRef, error, 'ATTACHMENT_UPLOAD_FAILED'));
        }
      }
      return this.finish(s, observation, results);
    });
  }
  async closeSession(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const s = this.sessions.get(id);
    await this.challenges.get(id)?.input.dispose().catch(() => {});
    this.challenges.delete(id);
    if (s) await s.page.close();
  }
  async prepareSubmission(input: BrowserWriteContext, signal: AbortSignal) {
    const s = this.session(input.binding);
    return this.serial(s, signal, async () => {
      await this.validate(s, input);
      const candidates: ElementHandle[] = [];
      for (const frame of s.page.frames()) {
        if (!this.allowed(frame.url(), s.hosts)) continue;
        const buttons = await frame.locator('form#application_form button[type=submit],form#application_form input[type=submit],form#application-form button[type=submit],form[data-testid=application-form] button[type=submit]').elementHandles();
        for (const button of buttons) {
          if (await button.evaluate(node => { const e = node as HTMLButtonElement; return !!e.getClientRects().length && !e.disabled && /submit|apply|提交|申请/i.test(e.textContent || e.value); })) candidates.push(button);
          else await button.dispose();
        }
      }
      if (candidates.length !== 1) {
        await Promise.all(candidates.map(e => e.dispose()));
        fail('BROWSER_TAKEOVER_REQUIRED', '无法唯一识别 Greenhouse 提交目标');
      }
      const token = randomUUID();
      this.submissions.set(token, { session: s, input, element: candidates[0] });
      return token;
    });
  }
  async submitPrepared(token: string, signal: AbortSignal, beforeClick: () => void) {
    const prepared = this.submissions.get(token);
    this.submissions.delete(token);
    if (!prepared) fail('FORM_REFERENCE_STALE', '提交目标已失效');
    const { session: s, input, element } = prepared;
    try {
      await this.serial(s, signal, async () => {
        await this.validate(s, input);
        if (!await element.evaluate(node => { const e = node as HTMLButtonElement; return e.isConnected && !!e.getClientRects().length && !e.disabled; })) fail('FORM_REFERENCE_STALE', '提交按钮已变化');
        signal.throwIfAborted(); beforeClick();
        await element.click({ timeout: 10000 });
      });
    } finally { await element.dispose().catch(() => {}); }
  }
  private async verificationTarget(s: Session) {
    const found: Array<{ frame: Frame; input: ElementHandle<HTMLInputElement> }> = [];
    for (const frame of s.page.frames()) {
      if (!this.allowed(frame.url(), s.hosts)) continue;
      const prompted = await frame.evaluate(() => /(?:verification|security) code (?:was |has been )?sent|enter (?:the |your |an? )?8[- ]character code|验证码.*(?:发送|已发)/i.test(document.body.innerText));
      if (!prompted) continue;
      for (const input of await frame.locator('input').elementHandles()) {
        const matches = await input.evaluate(node => {
          const e = node as HTMLInputElement;
          const label = [e.name, e.id, e.getAttribute('aria-label'), ...[...(e.labels ?? [])].map(l => l.textContent)].join(' ');
          return e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
            (e.autocomplete === 'one-time-code' || /security[\s_-]*code|verification[\s_-]*code|验证码|安全码/i.test(label));
        });
        if (matches) found.push({ frame, input: input as ElementHandle<HTMLInputElement> });
        else await input.dispose();
      }
    }
    if (found.length !== 1) { await Promise.all(found.map(t => t.input.dispose())); return undefined; }
    const target = found[0], old = this.challenges.get(s.id);
    const unchanged = old && old.frame === target.frame && await target.input.evaluate((node, previous) => node === previous, old.input).catch(() => false);
    if (unchanged) { await target.input.dispose(); return old; }
    await old?.input.dispose().catch(() => {});
    const challenge = { ...target, id: randomUUID() };
    this.challenges.set(s.id, challenge);
    return challenge;
  }
  async verificationChallenge(binding: BrowserBinding, signal: AbortSignal) {
    const s = this.session(binding);
    return this.serial(s, signal, async () => {
      const observation = await this.read(s);
      if (observation.access !== 'AVAILABLE') return undefined;
      const target = await this.verificationTarget(s);
      return target ? { id: target.id } : undefined;
    });
  }
  async continueVerification(input: { binding: BrowserBinding; challengeId: string; code: string; expected: BrowserObservation }, signal: AbortSignal, beforeClick: () => void) {
    const s = this.session(input.binding);
    return this.serial(s, signal, async () => {
      const verify = async () => {
        const current = await this.read(s);
        const values = (o: BrowserObservation) => o.controls.map(({ validationMessage: _v, disabled: _d, ...c }) => c).sort((a,b) => a.fieldRef.localeCompare(b.fieldRef));
        if (current.access !== 'AVAILABLE' || current.binding.pageUrl !== input.expected.binding.pageUrl || !same(values(current), values(input.expected)))
          fail('APPLICATION_REVIEW_STALE', '申请内容或会话已变化，请重新审阅');
        const target = await this.verificationTarget(s);
        if (!target || target.id !== input.challengeId) fail('VERIFICATION_CHALLENGE_STALE', '验证码挑战已失效');
        return target;
      };
      let clicked = false;
      try {
        const target = await verify();
        const valid = await target.input.evaluate((node, code) => {
          const e = node as HTMLInputElement;
          if (e.disabled || e.readOnly || (e.minLength > 0 && code.length < e.minLength) || (e.maxLength > 0 && code.length > e.maxLength)) return false;
          if (/8[- ]character code/i.test(document.body.innerText) && code.length !== 8) return false;
          if (e.pattern) { try { if (!new RegExp(`^(?:${e.pattern})$`, 'v').test(code)) return false; } catch { return false; } }
          return true;
        }, input.code);
        if (!valid) fail('VERIFICATION_CODE_INVALID', '验证码格式不符合网页要求');
        await target.input.fill(input.code);
        const selector = 'form#application_form button[type=submit],form#application_form input[type=submit],form#application-form button[type=submit],form[data-testid=application-form] button[type=submit]';
        try {
          const ready = await target.frame.waitForFunction(selector => [...document.querySelectorAll(selector)]
            .filter(node => { const e = node as HTMLButtonElement;
              return e.checkVisibility() && !e.disabled && /submit|apply|提交|申请/i.test(e.textContent || e.value);
            }).length === 1, selector, { timeout: 10000 });
          await ready.dispose();
        } catch {
          if (s.page.isClosed()) fail('BROWSER_SESSION_CLOSED', '浏览器会话已关闭');
          fail('VERIFICATION_INTERRUPTED', '网站尚未允许提交，本次未点击，请检查页面后重试');
        }
        await verify();
        const buttons = target.frame.locator(selector);
        const enabled: ElementHandle[] = [];
        for (const button of await buttons.elementHandles()) {
          if (await button.evaluate(node => { const e = node as HTMLButtonElement; return e.checkVisibility() && !e.disabled && /submit|apply|提交|申请/i.test(e.textContent || e.value); })) enabled.push(button);
          else await button.dispose();
        }
        if (enabled.length !== 1) { await Promise.all(enabled.map(e => e.dispose())); fail('VERIFICATION_INTERRUPTED', '网站尚未允许提交，本次未点击，请检查页面后重试'); }
        try {
          signal.throwIfAborted(); beforeClick(); clicked = true;
          const destination = new URL(s.submissionUrl ?? input.binding.pageUrl);
          const response = s.page.waitForResponse(r => r.request().method() === 'POST' &&
            this.allowed(r.url(), s.hosts) && new URL(r.url()).pathname === destination.pathname, { timeout: 20000 });
          // Attach a rejection handler before clicking, including on click failures.
          const received = response.catch(() => undefined);
          await enabled[0].click({ timeout: 10000 });
          // AJAX submissions may finish after click resolves. Wait for a visible
          // outcome without returning any website text or secret to the caller.
          const outcome = s.page.waitForFunction(() => /\/confirmation\/?$/.test(location.pathname) ||
            [...document.querySelectorAll('#application_confirmation,[data-testid=application-confirmation],#application_error,[data-testid=application-rejection]')]
              .some(e => e.checkVisibility() && !!e.textContent?.trim()), undefined, { timeout: 20000 })
            .then(handle => handle.dispose());
          await Promise.race([outcome, received.then(async reply => {
            if (reply && [400, 428].includes(reply.status()) && await this.verificationTarget(s))
              fail('VERIFICATION_REJECTED', '网站要求重新输入验证码');
            return outcome;
          })]);
        }
        finally { await enabled[0].dispose().catch(() => {}); }
      } catch (error) {
        if (error instanceof DomainError) throw error;
        fail('VERIFICATION_INTERRUPTED', '验证执行中断，请核实网站结果');
      } finally {
        input.code = '';
        const target = this.challenges.get(s.id);
        await target?.input.fill('', { timeout: 1000 }).catch(() => {});
        if (clicked) { await target?.input.dispose().catch(() => {}); this.challenges.delete(s.id); }
      }
    });
  }
  async submissionEvidence(binding: BrowserBinding, signal: AbortSignal) {
    const s = this.session(binding);
    return this.serial(s, signal, async () => {
      await this.read(s);
      const evidence: import('../../../application/src/ports/application-v2.js').SubmissionResult['evidence'] = [];
      for (const frame of s.page.frames()) {
        if (!this.allowed(frame.url(), s.hosts)) continue;
        const expected = new URL(binding.pageUrl), actual = new URL(frame.url());
        const path = expected.pathname.replace(/\/$/, '');
        const submission = s.submissionUrl ? new URL(s.submissionUrl) : undefined;
        if (!((actual.host === expected.host && [path, `${path}/confirmation`].includes(actual.pathname.replace(/\/$/, ''))) ||
          (submission && actual.host === submission.host && actual.pathname === submission.pathname))) continue;
        const observations = await frame.evaluate(() => {
          const { read } = { read(selector: string) {
            return [...document.querySelectorAll(selector)].filter(e => e.getClientRects().length > 0).map(e => e.textContent?.trim() || '').filter(Boolean);
          } };
          const verification = [...document.querySelectorAll('input')].some(node => { const e = node as HTMLInputElement;
            return e.autocomplete === 'one-time-code' || /security[\s_-]*code|verification[\s_-]*code/i.test([e.id, e.name, e.getAttribute('aria-label'), ...[...(e.labels ?? [])].map(l => l.textContent)].join(' ')); });
          const success = read('#application_confirmation,[data-testid=application-confirmation]');
          if (!verification && /\/confirmation\/?$/.test(location.pathname) &&
            read('h1').some(text => /thank you for applying/i.test(text)) &&
            /your application has been received/i.test(document.body.innerText))
            success.push('Thank you for applying. Your application has been received.');
          return { success: verification ? [] : success, rejection: verification ? [] : read('#application_error,[data-testid=application-rejection]') };
        });
        for (const text of observations.success)
          if (/thank you for applying|application (?:has been |was |is )?(?:received|submitted)|successfully submitted/i.test(text)) evidence.push({ kind: 'CONFIRMATION_PAGE', pageUrl: frame.url(), observedAt: new Date().toISOString(), text: s.verificationSeen ? 'Thank you for applying. Your application has been received.' : text.slice(0, 3000) });
        for (const text of observations.rejection) evidence.push({ kind: 'SITE_REJECTION', pageUrl: frame.url(), observedAt: new Date().toISOString(), text: s.verificationSeen ? '网站明确拒绝申请' : text.slice(0, 3000) });
      }
      return evidence;
    });
  }
  async close() {
    this.closing = true;
    await Promise.all([...this.challenges.values()].map(c => c.input.dispose().catch(() => {})));
    this.challenges.clear();
    if (this.context) await (await this.context).close();
    this.sessions.clear();
  }
}
