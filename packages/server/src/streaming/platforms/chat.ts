import { setTimeout as delay } from 'node:timers/promises';
import type { OAuthPlatform } from './core';

export interface ChatMessage {
  id: string;
  platform: OAuthPlatform;
  author: string;
  text: string;
  timestamp: string;
}

export function timestamp(value?: string | number) {
  const date = new Date(value ?? Date.now());
  return Number.isNaN(date.getTime())
    ? new Date().toISOString()
    : date.toISOString();
}

type Worker = (signal: AbortSignal, healthy: () => void) => Promise<void>;

export async function pause(ms: number, signal: AbortSignal) {
  await delay(ms, undefined, { signal, ref: false }).catch(() => undefined);
}

export class ChatRing {
  private readonly entries: ChatMessage[] = [];
  private readonly seen = new Set<string>();
  private readonly workers = new Map<
    OAuthPlatform,
    { source: string; abort: AbortController }
  >();

  push(message: ChatMessage) {
    if (
      typeof message.id !== 'string' ||
      typeof message.author !== 'string' ||
      typeof message.text !== 'string' ||
      !message.id ||
      !message.author ||
      !message.text
    )
      return;
    const key = `${message.platform}:${message.id}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (this.seen.size > 4096) {
      for (const oldest of this.seen) {
        this.seen.delete(oldest);
        break;
      }
    }
    this.entries.push({
      ...message,
      author: message.author.slice(0, 128),
      text: message.text.slice(0, 2000),
    });
    if (this.entries.length > 200) {
      // Reconnects may replay old pages. Don't evict fresher messages from
      // another platform just because the old page arrived later.
      let oldest = 0;
      for (let i = 1; i < this.entries.length; i++)
        if (this.entries[i].timestamp < this.entries[oldest].timestamp)
          oldest = i;
      this.entries.splice(oldest, 1);
    }
  }

  messages() {
    return this.entries
      .map((entry) => ({ ...entry }))
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }

  start(platform: OAuthPlatform, source: string, worker: Worker) {
    if (this.workers.get(platform)?.source === source) return;
    this.stop(platform);
    const abort = new AbortController();
    this.workers.set(platform, { source, abort });
    void this.run(abort.signal, worker).finally(() => {
      if (this.workers.get(platform)?.abort === abort)
        this.workers.delete(platform);
    });
  }

  stop(platform: OAuthPlatform) {
    this.workers.get(platform)?.abort.abort();
    this.workers.delete(platform);
  }

  close() {
    for (const platform of this.workers.keys()) this.stop(platform);
    this.entries.length = 0;
    this.seen.clear();
  }

  private async run(signal: AbortSignal, worker: Worker) {
    let wait = 1000;
    while (!signal.aborted) {
      try {
        await worker(signal, () => {
          wait = 1000;
        });
        return;
      } catch {
        if (!signal.aborted) await pause(wait, signal);
        wait = Math.min(wait * 2, 60_000);
      }
    }
  }
}

export function frames(data: unknown): unknown[] {
  if (typeof data !== 'string') return [];
  return data.split('\n').flatMap((line): unknown[] => {
    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });
}

/** Reset on each protocol-level keepalive, not just on socket open. */
export function watchdog(fail: () => void, initial: number) {
  let timer: NodeJS.Timeout;
  const touch = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(fail, ms);
    timer.unref();
  };
  touch(initial);
  return { touch, close: () => clearTimeout(timer) };
}
