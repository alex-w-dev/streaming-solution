import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { PlatformError } from './platforms/core';

const chromeCandidates = () =>
  [
    process.env.CHROME_PATH,
    process.env.ProgramFiles &&
      join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    process.env['ProgramFiles(x86)'] &&
      join(
        process.env['ProgramFiles(x86)'],
        'Microsoft/Edge/Application/msedge.exe',
      ),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((path): path is string => Boolean(path));

export function youtubeStudioChromePath() {
  return chromeCandidates().find((path) => existsSync(path));
}

export function youtubeStudioNeedsLogin(url: string) {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === 'accounts.google.com' ||
      (parsed.hostname.endsWith('.google.com') &&
        /(?:signin|ServiceLogin|oauth)/i.test(
          `${parsed.pathname}${parsed.search}`,
        ))
    );
  } catch {
    return false;
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
    server.on('error', reject);
  });
}

class Cdp {
  private id = 0;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (!message.id) return;
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error)
        waiter.reject(new Error(message.error.message || 'CDP error'));
      else waiter.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const waiter of this.pending.values())
        waiter.reject(new Error('Chrome DevTools закрылся'));
      this.pending.clear();
    });
  }

  send<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ) {
    const id = ++this.id;
    this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
    });
  }
}

function studioEncoderHelpers() {
  return `
    const text = (el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
    const visible = (el) => {
      const view = el.ownerDocument?.defaultView;
      if (!view) return false;
      const style = view.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
    };
    const walk = function* (root) {
      for (const node of root.querySelectorAll('*')) {
        yield node;
        if (node.shadowRoot) yield* walk(node.shadowRoot);
      }
    };
    const nodes = () => [...walk(document)].filter(visible);
    const short = (el) => {
      const value = text(el);
      return value && value.length <= 90 ? value : '';
    };
    const encoderState = (title) => {
      const keys = [...walk(document)]
        .filter((el) => el.tagName === 'YTLS-INGESTION-DROPDOWN-TRIGGER-RENDERER')
        .map((el) => {
          const input = [...walk(el.shadowRoot || el)].find((node) => node.tagName === 'INPUT');
          return String(input?.value || '');
        });
      const modes = [...walk(document)]
        .filter((el) => el.tagName === 'YTCP-DROPDOWN-TRIGGER')
        .map((el) => text(el));
      const encoder = modes.some((value) => /^(Видеокодер|Encoder)$/i.test(value));
      const selected = keys.some((value) => value.includes(title));
      return { ok: encoder && selected, encoder, selected };
    };
  `;
}

function readyScript(streamTitle: string) {
  return `(() => {
    const title = ${JSON.stringify(streamTitle)};
    ${studioEncoderHelpers()}
    if (/accounts\\.google\\.com|войдите|sign in/i.test(location.href) && !/studio\\.youtube\\.com/.test(location.href))
      return { ok: false, reason: 'login' };
    return encoderState(title);
  })()`;
}

function configureScript(streamTitle: string) {
  return `(() => {
    const title = ${JSON.stringify(streamTitle)};
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    ${studioEncoderHelpers()}
    const find = (pattern) => nodes().find((el) => pattern.test(short(el)));
    const click = async (el) => {
      el.click();
      await sleep(500);
    };
    const clickMatch = async (pattern) => {
      const el = find(pattern);
      if (!el) return false;
      await click(el);
      return true;
    };
    const pageText = () => document.body?.innerText || '';
    const keySelected = () => encoderState(title).selected;
    return (async () => {
      if (/accounts\\.google\\.com|войдите|sign in/i.test(location.href + pageText()) && !/studio\\.youtube\\.com/.test(location.href))
        return { ok: false, reason: 'login' };
      if (encoderState(title).ok) return encoderState(title);
      await clickMatch(/^(Трансляции|Stream)$/i);
      await sleep(800);
      const dual = find(/dual stream|двойн(ая|ую) трансляц/i);
      if (dual) {
        const toggle = dual.closest('[role=switch], ytcp-checkbox-lit, tp-yt-paper-toggle-button, label') || dual;
        const checked = toggle.getAttribute?.('aria-checked') || toggle.getAttribute?.('checked');
        if (checked !== 'true' && checked !== '') await click(toggle);
      }
      await sleep(600);
      if (!encoderState(title).encoder) {
        const verticalMode = find(/^(Авто|Auto|Вертикальный макет|Vertical canvas|Источник)$/i)
          || find(/вертикальн|vertical canvas|auto/i);
        if (verticalMode) await click(verticalMode);
        await sleep(400);
        await clickMatch(/^(Видеокодер|Encoder)$/i);
        await sleep(400);
        await clickMatch(/RTMP\\(S\\)|RTMPS|RTMP/i);
      }
      if (!keySelected()) {
        const keyMenu = nodes().find((el) => el.tagName === 'YTLS-INGESTION-DROPDOWN-TRIGGER-RENDERER' && !String([...walk(el.shadowRoot || el)].find((node) => node.tagName === 'INPUT')?.value || '').includes(title));
        if (keyMenu) await click(keyMenu);
        await sleep(400);
        const option = nodes().find((el) => short(el).includes(title) || text(el).includes(title));
        if (option) await click(option);
      }
      await sleep(800);
      const state = encoderState(title);
      return {
        ok: state.ok,
        reason: state.ok ? undefined : 'controls',
        encoder: state.encoder,
        selected: state.selected,
      };
    })();
  })()`;
}

export class YoutubeStudio {
  constructor(private readonly directory: string) {}

  private profile() {
    const directory = resolve(this.directory, 'youtube-studio-profile');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    return directory;
  }

  private async launch(visible: boolean) {
    const executable = youtubeStudioChromePath();
    if (!executable)
      throw new PlatformError(
        'YouTube Studio: не найден Chrome. Укажите CHROME_PATH',
      );
    const port = await freePort();
    const child = spawn(
      executable,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${this.profile()}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-blink-features=AutomationControlled',
        visible ? '--new-window' : '--start-minimized',
        '--window-size=1280,900',
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    const socket = await this.connect(port, child);
    return { child, socket, cdp: new Cdp(socket) };
  }

  private async connect(port: number, child: ChildProcess) {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (child.exitCode !== null)
        throw new PlatformError('YouTube Studio: Chrome завершился');
      try {
        const version = (await (
          await fetch(`http://127.0.0.1:${port}/json/version`)
        ).json()) as { webSocketDebuggerUrl?: string };
        if (version.webSocketDebuggerUrl) {
          const socket = new WebSocket(version.webSocketDebuggerUrl);
          await new Promise<void>((resolve, reject) => {
            socket.addEventListener('open', () => resolve());
            socket.addEventListener('error', () =>
              reject(new Error('Не удалось открыть Chrome DevTools')),
            );
          });
          return socket;
        }
      } catch {
        await pause(100);
      }
    }
    child.kill();
    throw new PlatformError('YouTube Studio: Chrome не ответил');
  }

  private async page(cdp: Cdp) {
    const { targetId } = await cdp.send<{ targetId: string }>(
      'Target.createTarget',
      { url: 'about:blank' },
    );
    const { sessionId } = await cdp.send<{ sessionId: string }>(
      'Target.attachToTarget',
      { targetId, flatten: true },
    );
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    return sessionId;
  }

  private async evaluate<T>(cdp: Cdp, sessionId: string, expression: string) {
    const result = await cdp.send<{
      result?: { value?: T; description?: string };
      exceptionDetails?: { text?: string };
    }>(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      sessionId,
    );
    if (result.exceptionDetails)
      throw new PlatformError(
        result.result?.description ||
          result.exceptionDetails.text ||
          'YouTube Studio: ошибка сценария',
      );
    return result.result?.value as T;
  }

  private async close(
    child: ChildProcess,
    socket: WebSocket,
    cdp: Cdp,
  ) {
    await cdp.send('Browser.close').catch(() => undefined);
    socket.close();
    if (child.exitCode === null) child.kill();
  }

  private async pageState(cdp: Cdp, sessionId: string) {
    return this.evaluate<{ href: string; text: string }>(
      cdp,
      sessionId,
      `({ href: location.href, text: (document.body?.innerText || '').replace(/\\s+/g, ' ') })`,
    );
  }

  private channelReady(
    state: { href: string; text: string },
    channel: { id: string; title: string },
  ) {
    return (
      state.href.includes(channel.id) &&
      !/нет доступа к этой странице/i.test(state.text)
    );
  }

  private async ensureChannel(
    cdp: Cdp,
    sessionId: string,
    channel: { id: string; title: string },
  ) {
    await cdp.send(
      'Page.navigate',
      { url: `https://studio.youtube.com/channel/${channel.id}` },
      sessionId,
    );
    await pause(8000);
    const state = await this.pageState(cdp, sessionId);
    if (youtubeStudioNeedsLogin(state.href))
      throw new PlatformError(
        'YouTube Studio: сначала войдите в Studio через панель',
      );
    if (!this.channelReady(state, channel))
      throw new PlatformError(
        `YouTube Studio открыт не на канале «${channel.title}». Войдите в аккаунт этого канала и переключитесь на него`,
      );
  }

  async login(channel: { id: string; title: string }) {
    const session = await this.launch(true);
    try {
      const page = await this.page(session.cdp);
      await session.cdp.send(
        'Page.navigate',
        { url: 'https://studio.youtube.com/' },
        page,
      );
      const deadline = Date.now() + 5 * 60_000;
      while (Date.now() < deadline) {
        if (session.child.exitCode !== null)
          throw new PlatformError(
            'YouTube Studio: окно входа закрыто до завершения входа',
          );
        const href = await this.evaluate<string>(
          session.cdp,
          page,
          'location.href',
        );
        if (
          href.includes('studio.youtube.com') &&
          !youtubeStudioNeedsLogin(href)
        ) {
          const state = await this.pageState(session.cdp, page);
          if (this.channelReady(state, channel)) return;
          if (!state.href.includes(channel.id))
            await session.cdp.send(
              'Page.navigate',
              { url: `https://studio.youtube.com/channel/${channel.id}` },
              page,
            );
        }
        await pause(1000);
      }
      throw new PlatformError(
        `YouTube Studio: войдите в аккаунт канала «${channel.title}» и переключитесь на него`,
      );
    } finally {
      await this.close(session.child, session.socket, session.cdp);
    }
  }

  async configure(
    videoId: string,
    streamTitle: string,
    channel: { id: string; title: string },
  ) {
    const session = await this.launch(false);
    try {
      const page = await this.page(session.cdp);
      await this.ensureChannel(session.cdp, page, channel);
      await session.cdp.send(
        'Page.navigate',
        {
          url: `https://studio.youtube.com/video/${videoId}/livestreaming`,
        },
        page,
      );
      await pause(8000);
      const state = await this.pageState(session.cdp, page);
      if (youtubeStudioNeedsLogin(state.href) || !state.href.includes('studio.youtube.com'))
        throw new PlatformError(
          'YouTube Studio: сначала войдите в Studio через панель',
        );
      if (/недоступна|нет доступа/i.test(state.text))
        throw new PlatformError(
          `YouTube Studio: эфир недоступен на текущем канале. Откройте канал «${channel.title}»`,
        );
      let result:
        | { ok?: boolean; reason?: string; snippet?: string }
        | undefined;
      for (let attempt = 0; attempt < 8; attempt++) {
        result = await this.evaluate(
          session.cdp,
          page,
          configureScript(streamTitle),
        );
        if (result?.ok) return;
        if (result?.reason === 'login')
          throw new PlatformError(
            'YouTube Studio: сначала войдите в Studio через панель',
          );
        await pause(1000);
      }
      throw new PlatformError(
        'YouTube Studio: не удалось включить Dual Stream и вертикальный Encoder',
      );
    } finally {
      await this.close(session.child, session.socket, session.cdp);
    }
  }

  async ready(
    videoId: string,
    streamTitle: string,
    _channel: { id: string; title: string },
  ) {
    const session = await this.launch(false);
    try {
      const page = await this.page(session.cdp);
      await session.cdp.send(
        'Page.navigate',
        {
          url: `https://studio.youtube.com/video/${videoId}/livestreaming`,
        },
        page,
      );
      await pause(10000);
      const state = await this.pageState(session.cdp, page);
      if (
        youtubeStudioNeedsLogin(state.href) ||
        !state.href.includes('studio.youtube.com')
      )
        return false;
      if (/недоступна|нет доступа|временно недоступна/i.test(state.text))
        return false;
      for (let attempt = 0; attempt < 6; attempt++) {
        const result = await this.evaluate<{ ok?: boolean; reason?: string }>(
          session.cdp,
          page,
          readyScript(streamTitle),
        );
        if (result?.ok) return true;
        if (result?.reason === 'login') return false;
        await pause(1000);
      }
      return false;
    } catch {
      return false;
    } finally {
      await this.close(session.child, session.socket, session.cdp);
    }
  }
}
