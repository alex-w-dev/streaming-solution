import { ChatRing, frames, pause, timestamp, watchdog } from './chat';
import {
  type ActiveStreamDetails,
  type CategoryOption,
  encoderIngest,
  endpoint,
  json,
  type Metadata,
  OAuth,
  PlatformError,
  type PlatformStatus,
  type StreamPresence,
} from './core';

const api = 'https://apidev.live.vkvideo.ru/v1/';
const socketUrl =
  'wss://pubsub-dev.live.vkvideo.ru/connection/websocket?format=json&cf_protocol_version=v2';

interface Channel {
  url?: string;
  status?: 'online' | 'offline' | 'wait';
  web_socket_channels?: { chat?: string; limited_chat?: string };
  stream?: {
    title?: string;
    category?: { id?: string; title?: string };
  };
  title?: string;
}

interface Category {
  id: string;
  title: string;
  cover_url: string;
  type: 'game' | 'irl';
}

interface VKMessage {
  id?: number;
  created_at?: number;
  is_private?: boolean;
  author?: { nick?: string };
  parts?: {
    text?: { content?: string };
    link?: { content?: string; url?: string };
    mention?: { nick?: string };
    smile?: { name?: string };
  }[];
}

interface Centrifugo {
  id?: number;
  error?: unknown;
  connect?: { ping?: number; pong?: boolean; expires?: boolean; ttl?: number };
  subscribe?: { expires?: boolean; ttl?: number };
  push?: {
    channel?: string;
    pub?: { data?: unknown };
    disconnect?: unknown;
    unsubscribe?: unknown;
  };
}

export class VK {
  private generation = 0;

  constructor(
    private readonly oauth: OAuth,
    private readonly chat: ChatRing,
  ) {}

  private async call<T>(
    operation: string,
    path: string,
    query: Record<string, string> = {},
    init?: RequestInit,
  ): Promise<T> {
    const body = await this.oauth.call<{ data?: T }>(
      'vk',
      operation,
      endpoint(api, path, query),
      init,
    );
    return body?.data as T;
  }

  private connected() {
    const { accessToken, refreshToken } = this.oauth.credentials('vk');
    return Boolean(accessToken || refreshToken);
  }

  private async channelUrl() {
    const data = await this.call<{ channel?: Channel; channels?: Channel[] }>(
      'проверка аккаунта',
      'current_user',
    );
    const channel =
      data?.channel?.url ??
      (data?.channels?.length === 1 ? data.channels[0].url : undefined);
    if (!channel || !/^[\p{L}\p{N}_.-]+$/u.test(channel))
      throw new PlatformError(
        'VK Live: у подключённого аккаунта нет основного канала',
      );
    return channel;
  }

  async existing(): Promise<StreamPresence> {
    if (!this.connected())
      return {
        exists: false,
        needsCreate: false,
        canStart: false,
        message: 'Сначала войдите через VK Live',
      };
    const channel = await this.channelUrl();
    const details = await this.call<{ channel?: Channel }>(
      'проверка эфира',
      'channel',
      { channel_url: channel },
    );
    const live = details?.channel?.status === 'online';
    return {
      exists: live,
      needsCreate: false,
      canStart: true,
      live,
      message: live
        ? 'VK Live уже в эфире'
        : 'VK Live начинает эфир по сигналу, отдельное создание не нужно',
      url: `https://live.vkvideo.ru/${encodeURIComponent(channel)}`,
    };
  }

  async activeDetails(): Promise<ActiveStreamDetails> {
    const supports = {
      description: false,
      tags: false,
      category: true,
      thumbnail: false,
    } as const;
    if (!this.connected())
      return {
        platform: 'vk',
        connected: false,
        live: false,
        message: 'Сначала войдите через VK Live',
        supports,
      };
    const channel = await this.channelUrl();
    const details = await this.call<{ channel?: Channel }>(
      'проверка эфира',
      'channel',
      { channel_url: channel },
    );
    const info = details?.channel;
    const live = info?.status === 'online';
    return {
      platform: 'vk',
      connected: true,
      live,
      title: info?.stream?.title || info?.title,
      category: info?.stream?.category?.title || info?.stream?.category?.id,
      message: live ? 'VK Live уже в эфире' : 'VK Live сейчас не в эфире',
      url: `https://live.vkvideo.ru/${encodeURIComponent(channel)}`,
      supports,
    };
  }

  async ingest() {
    const channelUrl = await this.channelUrl();
    const data = await this.call<{ url?: string; token?: string }>(
      'получение параметров вещания',
      'channel/credentials',
      { channel_url: channelUrl },
    ).catch((error: unknown) => {
      if (error instanceof PlatformError && error.status === 403)
        throw new PlatformError(
          'VK Live: войдите владельцем канала и разрешите чтение ключа трансляции (channel:credentials)',
        );
      throw error;
    });
    return encoderIngest('vk', data?.url, data?.token);
  }

  private async category(input: string) {
    const exact = (categories: Category[] | undefined) =>
      categories?.filter(
        (entry) =>
          entry.title.toLowerCase() === input.toLowerCase() ||
          entry.id === input,
      ) ?? [];
    if (/^\d+$/.test(input)) {
      const { category } = await this.call<{ category?: Category }>(
        'проверка категории',
        'category',
        { category_id: input },
      );
      if (category?.id === input) return category;
    } else {
      const query = { query: input, limit: '50' };
      const results = await Promise.all(
        ['game', 'irl'].map((type) =>
          this.call<{ categories?: Category[] }>(
            'поиск категории',
            'category/search',
            { ...query, type },
          ),
        ),
      );
      const matches = results.flatMap((result) => exact(result?.categories));
      if (matches.length === 1) return matches[0];
    }
    throw new PlatformError(
      'VK Live: укажите точное название или числовой ID категории VK',
    );
  }

  async listCategories(query = ''): Promise<CategoryOption[]> {
    if (!this.connected())
      throw new PlatformError('VK Live: сначала войдите через VK Live');
    const needle = query.trim();
    const results = await Promise.all(
      (['game', 'irl'] as const).map((type) =>
        this.call<{ categories?: Category[] }>(
          'поиск категории',
          'category/search',
          {
            ...(needle ? { query: needle } : {}),
            limit: '50',
            type,
          },
        ),
      ),
    );
    const seen = new Set<string>();
    const categories: CategoryOption[] = [];
    for (const result of results) {
      for (const entry of result?.categories ?? []) {
        if (!entry?.id || seen.has(entry.id)) continue;
        seen.add(entry.id);
        categories.push({
          id: entry.id,
          name: entry.title,
          type: entry.type,
        });
      }
    }
    return categories.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  async prepare(metadata: Metadata) {
    if (!this.connected()) return;
    await this.updateMetadata(metadata);
  }

  async updateMetadata(metadata: Metadata) {
    if (!this.connected())
      throw new PlatformError('VK Live: сначала войдите через VK Live');
    const channel = await this.channelUrl();
    const name = metadata.category.trim();
    if (!name) {
      await this.call(
        'сохранение метаданных',
        'channel/stream/edit',
        { channel_url: channel },
        json('POST', {
          stream: { title: metadata.title },
        }),
      );
      return;
    }
    const { id, title, type, cover_url } = await this.category(name);
    await this.call(
      'сохранение метаданных',
      'channel/stream/edit',
      { channel_url: channel },
      json('POST', {
        stream: {
          title: metadata.title,
          category: { id, title, type, cover_url },
        },
      }),
    );
  }

  async verify(): Promise<PlatformStatus> {
    const generation = this.generation;
    if (!this.connected())
      return {
        state: 'waiting',
        message: 'Подключите VK Live для проверки эфира и чата',
        url: 'https://live.vkvideo.ru/',
      };
    const channel = await this.channelUrl();
    const details = await this.call<{ channel?: Channel }>(
      'проверка эфира',
      'channel',
      { channel_url: channel },
    );
    const sockets = details?.channel?.web_socket_channels;
    if (generation === this.generation)
      this.watchChat(
        channel,
        sockets?.chat || sockets?.limited_chat,
        !sockets?.chat,
      );
    const url = `https://live.vkvideo.ru/${encodeURIComponent(channel)}`;
    if (details?.channel?.status === 'online') return { state: 'live', url };
    return {
      state: 'waiting',
      message:
        details?.channel?.status === 'wait'
          ? 'VK Live приостановил эфир из-за отсутствия сигнала'
          : 'VK Live ещё не подтвердил эфир',
      url,
    };
  }

  stop() {
    ++this.generation;
    this.chat.stop('vk');
    // DevAPI does not document ending RTMP streams.
  }

  private watchChat(
    channel: string,
    topic: string | undefined,
    limited: boolean,
  ) {
    this.chat.start(
      'vk',
      JSON.stringify([channel, topic, limited]),
      async (signal) => {
        const active = new AbortController();
        const scope = AbortSignal.any([signal, active.signal]);
        let interrupted: AbortController | undefined;
        const socket = topic
          ? this.watchSocket(topic, limited, scope, () => interrupted?.abort())
          : undefined;
        try {
          while (!scope.aborted) {
            try {
              const result = await this.call<{ chat_messages?: VKMessage[] }>(
                'чтение чата',
                'chat/messages',
                { channel_url: channel, limit: '200' },
                { signal: scope },
              );
              if (scope.aborted) return;
              const ordered = (result?.chat_messages ?? [])
                .slice()
                .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0));
              for (const message of ordered) this.addMessage(channel, message);
            } catch {
              await pause(15_000, scope);
              continue;
            }
            interrupted = new AbortController();
            await pause(5000, AbortSignal.any([scope, interrupted.signal]));
            interrupted = undefined;
            await pause(750, scope);
          }
        } finally {
          active.abort();
          await socket;
        }
      },
    );
  }

  private addMessage(channel: string, message: VKMessage) {
    if (
      message.is_private ||
      typeof message.id !== 'number' ||
      typeof message.created_at !== 'number' ||
      !message.author?.nick
    )
      return;
    const text = message.parts
      ?.map(
        (part) =>
          part.text?.content ??
          part.link?.content ??
          part.link?.url ??
          (part.mention?.nick
            ? `@${part.mention.nick}`
            : (part.smile?.name ?? '')),
      )
      .join('');
    if (!text) return;
    this.chat.push({
      platform: 'vk',
      id: `${channel}:${message.id}:${message.created_at}`,
      author: message.author.nick,
      text,
      timestamp: timestamp(message.created_at * 1000),
    });
  }

  private async watchSocket(
    topic: string,
    limited: boolean,
    signal: AbortSignal,
    onPublication: () => void,
  ) {
    let wait = 1000;
    while (!signal.aborted) {
      try {
        const options = { signal };
        const connection = await this.call<{ token?: string }>(
          'подключение чата',
          'websocket/token',
          {},
          options,
        );
        if (!connection?.token) throw new Error('Centrifugo token missing');
        let token: string | undefined;
        if (limited) {
          const result = await this.call<{
            channel_tokens?: { channel: string; token: string }[];
          }>(
            'подписка на чат',
            'websocket/subscription_token',
            { channels: topic },
            options,
          );
          token = result?.channel_tokens?.find(
            (entry) => entry.channel === topic,
          )?.token;
          if (!token) throw new Error('Centrifugo subscription token missing');
        }
        if (signal.aborted) return;
        await this.centrifugo(
          connection.token,
          topic,
          token,
          signal,
          onPublication,
          () => {
            wait = 1000;
          },
        );
      } catch {
        // The independently polled DevAPI history remains available.
      }
      if (!signal.aborted) await pause(wait, signal);
      wait = Math.min(wait * 2, 60_000);
    }
  }

  private centrifugo(
    connection: string,
    topic: string,
    token: string | undefined,
    signal: AbortSignal,
    onPublication: () => void,
    subscribed: () => void,
  ) {
    return new Promise<void>((resolve) => {
      const ws = new WebSocket(socketUrl);
      let done = false;
      let renewal: ReturnType<typeof watchdog> | undefined;
      const finish = () => {
        if (done) return;
        done = true;
        timer.close();
        renewal?.close();
        signal.removeEventListener('abort', finish);
        ws.close();
        resolve();
      };
      const timer = watchdog(finish, 12_000);
      let pingWait = 300_000;
      let pong = false;
      let connected = false;
      let expiresAt = Infinity;
      const renew = (reply: { expires?: boolean; ttl?: number }) => {
        if (reply.expires && typeof reply.ttl === 'number') {
          const at = Date.now() + Math.max(1000, (reply.ttl - 5) * 1000);
          if (at >= expiresAt) return;
          expiresAt = at;
          renewal?.close();
          renewal = watchdog(finish, Math.max(1000, at - Date.now()));
        }
      };
      const send = (payload: object) => {
        try {
          ws.send(JSON.stringify(payload));
        } catch {
          finish();
        }
      };
      ws.addEventListener('open', () =>
        send({ id: 1, connect: { token: connection } }),
      );
      ws.addEventListener('error', finish);
      ws.addEventListener('close', finish);
      ws.addEventListener('message', (message) => {
        if (done) return;
        for (const data of frames(message.data)) {
          if (!data || typeof data !== 'object' || Array.isArray(data))
            continue;
          const frame = data as Centrifugo;
          if (
            frame.error ||
            frame.push?.disconnect ||
            frame.push?.unsubscribe
          ) {
            finish();
            break;
          }
          if (frame.id === 1 && frame.connect) {
            connected = true;
            pingWait = frame.connect.ping
              ? frame.connect.ping * 1000 + 5000
              : 300_000;
            pong = frame.connect.pong === true;
            timer.touch(pingWait);
            renew(frame.connect);
            send({ id: 2, subscribe: { channel: topic, token } });
          } else if (frame.id === 2 && frame.subscribe) {
            renew(frame.subscribe);
            subscribed();
            onPublication();
          } else if (connected && Object.keys(frame).length === 0) {
            timer.touch(pingWait);
            if (pong) send({});
          } else if (frame.push?.channel === topic && frame.push.pub) {
            // VK documents the envelope, but not the chat event payload.
            // Fetch confirmed v1Message history rather than guessing event fields.
            onPublication();
          }
        }
      });
      signal.addEventListener('abort', finish, { once: true });
      if (signal.aborted) finish();
    });
  }
}
