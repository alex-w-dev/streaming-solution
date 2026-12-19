import { ChatRing, frames, timestamp, watchdog } from './chat';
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
  request,
  type StreamPresence,
} from './core';

const api = 'https://api.twitch.tv/helix/';
const socketUrl = 'wss://eventsub.wss.twitch.tv/ws';

interface Identity {
  client_id: string;
  login: string;
  user_id: string;
  scopes: string[];
}

interface EventSub {
  metadata?: { message_type?: string; message_timestamp?: string };
  payload?: {
    session?: {
      id?: string;
      keepalive_timeout_seconds?: number;
      reconnect_url?: string;
    };
    subscription?: { type?: string };
    event?: {
      broadcaster_user_id?: string;
      message_id?: string;
      chatter_user_name?: string;
      message?: { text?: string };
    };
  };
}

function handoff(raw: unknown) {
  try {
    const url = new URL(typeof raw === 'string' ? raw : '');
    if (
      url.origin === 'wss://eventsub.wss.twitch.tv' &&
      !url.username &&
      !url.password
    )
      return url.href;
  } catch {
    // Ignore malformed reconnect instructions.
  }
}

export class Twitch {
  private cached?: { token: string; identity: Identity; until: number };
  private generation = 0;

  constructor(
    private readonly oauth: OAuth,
    private readonly chat: ChatRing,
  ) {}

  private call<T>(
    operation: string,
    path: string,
    query: Record<string, string> = {},
    init?: RequestInit,
  ) {
    return this.oauth.call<T>(
      'twitch',
      operation,
      endpoint(api, path, query),
      init,
    );
  }

  private identity(signal?: AbortSignal) {
    return this.oauth.use('twitch', async (token) => {
      if (this.cached?.token === token && Date.now() < this.cached.until)
        return this.cached.identity;
      const identity = await request<Identity>(
        'twitch',
        'проверка аккаунта',
        'https://id.twitch.tv/oauth2/validate',
        {
          headers: { Authorization: `OAuth ${token}` },
          signal,
        },
      );
      if (
        identity?.client_id !== this.oauth.settings('twitch').clientId ||
        !/^\d+$/.test(identity.user_id) ||
        !/^[a-zA-Z0-9_]+$/.test(identity.login) ||
        !identity.scopes?.includes('channel:manage:broadcast') ||
        !identity.scopes?.includes('user:read:chat')
      )
        throw new PlatformError(
          'Twitch: подключите аккаунт с правами на управление эфиром и чтение чата',
        );
      this.cached = { token, identity, until: Date.now() + 55 * 60_000 };
      return identity;
    });
  }

  private connected() {
    const { accessToken, refreshToken } = this.oauth.credentials('twitch');
    return Boolean(accessToken || refreshToken);
  }

  async listCategories(query = ''): Promise<CategoryOption[]> {
    if (!this.connected())
      throw new PlatformError('Twitch: сначала войдите через Twitch');
    const needle = query.trim();
    if (needle) {
      const result = await this.call<{
        data?: { id: string; name: string }[];
      }>('поиск категорий', 'search/categories', {
        query: needle,
        first: '50',
      });
      return (result.data ?? []).map((item) => ({
        id: item.id,
        name: item.name,
      }));
    }
    const result = await this.call<{
      data?: { id: string; name: string }[];
    }>('топ категорий', 'games/top', { first: '50' });
    return (result.data ?? []).map((item) => ({
      id: item.id,
      name: item.name,
    }));
  }

  async existing(): Promise<StreamPresence> {
    if (!this.connected())
      return {
        exists: false,
        needsCreate: false,
        canStart: false,
        message: 'Сначала войдите через Twitch',
      };
    const identity = await this.identity();
    const result = await this.call<{
      data?: { user_id: string; type: string }[];
    }>('проверка эфира', 'streams', { user_id: identity.user_id });
    const live = Boolean(
      result.data?.some(
        (stream) =>
          stream.user_id === identity.user_id && stream.type === 'live',
      ),
    );
    return {
      exists: live,
      needsCreate: false,
      canStart: true,
      live,
      message: live
        ? 'Twitch уже в эфире'
        : 'Twitch начинает эфир по сигналу, отдельное создание не нужно',
      url: `https://www.twitch.tv/${identity.login}`,
    };
  }

  async activeDetails(): Promise<ActiveStreamDetails> {
    const supports = {
      description: false,
      tags: true,
      category: true,
      thumbnail: false,
    } as const;
    if (!this.connected())
      return {
        platform: 'twitch',
        connected: false,
        live: false,
        message: 'Сначала войдите через Twitch',
        supports,
      };
    const identity = await this.identity();
    const url = `https://www.twitch.tv/${identity.login}`;
    const [streams, channels] = await Promise.all([
      this.call<{
        data?: {
          user_id: string;
          type: string;
          title?: string;
          game_name?: string;
          tags?: string[];
        }[];
      }>('проверка эфира', 'streams', { user_id: identity.user_id }),
      this.call<{
        data?: {
          title?: string;
          game_name?: string;
          game_id?: string;
          tags?: string[];
        }[];
      }>('чтение канала', 'channels', { broadcaster_id: identity.user_id }),
    ]);
    const liveStream = streams.data?.find(
      (stream) =>
        stream.user_id === identity.user_id && stream.type === 'live',
    );
    const channel = channels.data?.[0];
    const live = Boolean(liveStream);
    return {
      platform: 'twitch',
      connected: true,
      live,
      title: liveStream?.title || channel?.title,
      tags: liveStream?.tags ?? channel?.tags ?? [],
      category: liveStream?.game_name || channel?.game_name || channel?.game_id,
      message: live
        ? 'Twitch уже в эфире'
        : 'Twitch сейчас не в эфире',
      url,
      supports,
    };
  }

  async ingest() {
    const identity = await this.identity();
    if (!identity.scopes.includes('channel:read:stream_key'))
      throw new PlatformError(
        'Twitch: войдите заново и разрешите чтение ключа трансляции',
      );
    const result = await this.call<{ data?: { stream_key?: string }[] }>(
      'получение ключа трансляции',
      'streams/key',
      { broadcaster_id: identity.user_id },
    );
    return encoderIngest(
      'twitch',
      'rtmps://ingest.global-contribute.live-video.net/app',
      result?.data?.[0]?.stream_key,
    );
  }

  async prepare(metadata: Metadata) {
    if (!this.connected()) return;
    await this.updateMetadata(metadata);
  }

  async updateMetadata(metadata: Metadata) {
    if (!this.connected())
      throw new PlatformError('Twitch: сначала войдите через Twitch');
    const { user_id } = await this.identity();
    if ([...metadata.title].length > 140)
      throw new PlatformError(
        'Twitch: название должно быть не длиннее 140 символов',
      );
    const category = metadata.category.trim();
    let gameId: string | undefined;
    if (category) {
      const byId = /^\d+$/.test(category);
      const result = await this.call<{ data?: { id: string; name: string }[] }>(
        'поиск категории',
        'games',
        byId ? { id: category } : { name: category },
      );
      gameId = result.data?.find((game) =>
        byId
          ? game.id === category
          : game.name.toLowerCase() === category.toLowerCase(),
      )?.id;
      if (!gameId)
        throw new PlatformError(
          'Twitch: укажите точное название или ID категории Twitch',
        );
    }
    const normalized = metadata.tags
      .map((tag) =>
        [...tag.replace(/[^\p{L}\p{N}]/gu, '')].slice(0, 25).join(''),
      )
      .filter(Boolean);
    const tags = [
      ...new Map(normalized.map((tag) => [tag.toLowerCase(), tag])).values(),
    ].slice(0, 10);
    await this.call(
      'сохранение метаданных',
      'channels',
      { broadcaster_id: user_id },
      json('PATCH', {
        title: metadata.title,
        ...(gameId && { game_id: gameId }),
        tags,
      }),
    );
  }

  async verify(): Promise<PlatformStatus> {
    const generation = this.generation;
    if (!this.connected())
      return {
        state: 'waiting',
        message: 'Подключите Twitch для проверки эфира и чата',
        url: 'https://dashboard.twitch.tv/',
      };
    const identity = await this.identity();
    const result = await this.call<{
      data?: { user_id: string; type: string }[];
    }>('проверка эфира', 'streams', { user_id: identity.user_id });
    if (generation === this.generation)
      this.chat.start('twitch', identity.user_id, async (signal, healthy) => {
        const account = await this.identity(signal);
        if (account.user_id !== identity.user_id || signal.aborted) return;
        await this.eventSub(account.user_id, signal, healthy);
      });
    const url = `https://www.twitch.tv/${identity.login}`;
    return result.data?.some(
      (stream) => stream.user_id === identity.user_id && stream.type === 'live',
    )
      ? { state: 'live', url }
      : { state: 'waiting', message: 'Twitch ещё не подтвердил эфир', url };
  }

  stop() {
    ++this.generation;
    this.chat.stop('twitch');
    // Helix has no operation to end an RTMP broadcast.
  }

  private eventSub(userId: string, signal: AbortSignal, healthy: () => void) {
    return new Promise<void>((resolve, reject) => {
      const sockets = new Map<WebSocket, ReturnType<typeof watchdog>>();
      let active: WebSocket | undefined;
      let replacement: WebSocket | undefined;
      let done = false;
      let validation: NodeJS.Timeout | undefined;
      const remove = (ws: WebSocket) => {
        sockets.get(ws)?.close();
        sockets.delete(ws);
        ws.close();
      };
      const finish = (retry: boolean) => {
        if (done) return;
        done = true;
        clearInterval(validation);
        signal.removeEventListener('abort', abort);
        for (const ws of sockets.keys()) remove(ws);
        if (retry && !signal.aborted)
          reject(new Error('EventSub disconnected'));
        else resolve();
      };
      const abort = () => finish(false);
      const fail = () => finish(true);
      const connect = (url: string, moved: boolean) => {
        const ws = new WebSocket(url);
        const timer = watchdog(fail, 12_000);
        sockets.set(ws, timer);
        const lost = () => {
          if (!sockets.has(ws)) return;
          if (ws === active && replacement) {
            remove(ws);
            active = undefined;
          } else fail();
        };
        ws.addEventListener('close', lost);
        ws.addEventListener('error', lost);
        let welcomed = false;
        let keepalive = 12_000;
        ws.addEventListener('message', (message) => {
          if (!sockets.has(ws) || done) return;
          for (const frame of frames(message.data)) {
            const event = frame as EventSub | null;
            const payload = event?.payload;
            const kind = event?.metadata?.message_type;
            if (
              kind === 'session_welcome' &&
              !welcomed &&
              payload?.session?.id
            ) {
              welcomed = true;
              keepalive =
                Math.max(
                  10,
                  Math.min(
                    600,
                    payload.session.keepalive_timeout_seconds ?? 10,
                  ),
                ) *
                  1000 +
                3000;
              timer.touch(keepalive);
              if (moved) {
                if (active) remove(active);
                active = ws;
                replacement = undefined;
                healthy();
              } else {
                void this.call(
                  'подключение чата',
                  'eventsub/subscriptions',
                  {},
                  {
                    ...json('POST', {
                      type: 'channel.chat.message',
                      version: '1',
                      condition: {
                        broadcaster_user_id: userId,
                        user_id: userId,
                      },
                      transport: {
                        method: 'websocket',
                        session_id: payload.session.id,
                      },
                    }),
                    signal,
                  },
                ).then(() => {
                  if (sockets.has(ws)) healthy();
                }, fail);
              }
            } else if (
              kind === 'session_reconnect' &&
              ws === active &&
              !replacement
            ) {
              const next = handoff(payload?.session?.reconnect_url);
              if (!next) return fail();
              timer.touch(30_000);
              try {
                replacement = connect(next, true);
              } catch {
                fail();
              }
            } else if (kind === 'session_keepalive' && welcomed) {
              timer.touch(keepalive);
            } else if (kind === 'revocation') {
              return fail();
            } else if (kind === 'notification' && welcomed) {
              timer.touch(keepalive);
              const line = payload?.event;
              if (
                payload?.subscription?.type === 'channel.chat.message' &&
                line?.broadcaster_user_id === userId &&
                line.message_id &&
                line.chatter_user_name &&
                line.message?.text
              ) {
                this.chat.push({
                  platform: 'twitch',
                  id: line.message_id,
                  author: line.chatter_user_name,
                  text: line.message.text,
                  timestamp: timestamp(event?.metadata?.message_timestamp),
                });
              }
            }
          }
        });
        return ws;
      };
      if (signal.aborted) return resolve();
      try {
        active = connect(socketUrl, false);
        signal.addEventListener('abort', abort, { once: true });
        validation = setInterval(() => {
          void this.identity(signal).then((account) => {
            if (account.user_id !== userId) fail();
          }, fail);
        }, 55 * 60_000);
        validation.unref();
      } catch {
        fail();
      }
    });
  }
}
