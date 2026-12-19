import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function oauthLog(message: string) {
  if (process.env.NODE_ENV === 'test') return;
  console.log(`[streaming-oauth] ${message}`);
  try {
    const directory = resolve(
      process.env.STREAMING_DATA_DIR ?? '.streaming-data',
    );
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    appendFileSync(
      join(directory, 'oauth.log'),
      `${new Date().toISOString()} ${message}\n`,
      { mode: 0o600 },
    );
  } catch {
    // A log write must not interrupt login.
  }
}

export function oauthFailure(error: unknown) {
  if (error instanceof PlatformError) {
    return [
      error.message,
      error.status ? `HTTP ${error.status}` : '',
      error.code ? `code=${error.code}` : '',
      error.detail ? `provider=${error.detail}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
  }
  if (error instanceof Error && error.message)
    return error.message.replace(/\s+/g, ' ').slice(0, 200);
  return 'неизвестная ошибка';
}

function safeProviderDetail(data: unknown) {
  if (!data || typeof data !== 'object') return undefined;
  const body = data as { error?: unknown; error_description?: unknown };
  const parts: string[] = [];
  if (
    typeof body.error === 'string' &&
    /^[A-Za-z0-9._-]{1,80}$/.test(body.error)
  )
    parts.push(body.error);
  if (typeof body.error_description === 'string') {
    const text = body.error_description
      .replace(/https?:\/\/\S+/gi, '[url]')
      .replace(/[A-Za-z0-9._~+/=-]{24,}/g, '[redacted]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);
    if (text) parts.push(text);
  }
  return parts.length ? parts.join(': ') : undefined;
}

export type OAuthPlatform = 'youtube' | 'twitch' | 'vk';
export type Platform = OAuthPlatform;

export interface Ingest {
  url: string;
  key: string;
}

export interface PlatformConnection {
  url?: string;
  key?: string;
  ingest?: Ingest;
  verticalUrl?: string;
  verticalKey?: string;
  videoId?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  /** Private session selection, distinct from the user-configured videoId. */
  preparedVideoId?: string;
}

export interface Options {
  load: () => Record<string, PlatformConnection>;
  save: (platform: string, patch: Partial<PlatformConnection>) => void;
}

export interface Metadata {
  title: string;
  description: string;
  tags: string[];
  category: string;
  coverId?: string;
}

export interface Cover {
  body: Buffer;
  type: string;
}

export interface PlatformStatus {
  state: string;
  message?: string;
  url?: string;
}

export interface StreamPresence {
  exists: boolean;
  needsCreate: boolean;
  canStart: boolean;
  live?: boolean;
  videoId?: string;
  title?: string;
  message?: string;
  url?: string;
}

export interface ActiveStreamSupports {
  description: boolean;
  tags: boolean;
  category: boolean;
  thumbnail: boolean;
}

export interface ActiveStreamDetails {
  platform: OAuthPlatform;
  connected: boolean;
  live: boolean;
  url?: string;
  videoId?: string;
  title?: string;
  description?: string;
  tags?: string[];
  category?: string;
  thumbnailUrl?: string;
  message?: string;
  supports: ActiveStreamSupports;
}

export interface CategoryOption {
  id: string;
  name: string;
  type?: string;
}

export const labels = {
  youtube: 'YouTube',
  twitch: 'Twitch',
  vk: 'VK Live',
};

const providers = {
  youtube: {
    authorization: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/youtube.force-ssl',
  },
  twitch: {
    authorization: 'https://id.twitch.tv/oauth2/authorize',
    token: 'https://id.twitch.tv/oauth2/token',
    scope: 'channel:manage:broadcast user:read:chat channel:read:stream_key',
  },
  vk: {
    authorization: 'https://auth.live.vkvideo.ru/app/oauth2/authorize',
    token: 'https://api.live.vkvideo.ru/oauth/server/token',
    scope: 'channel:stream:settings channel:credentials',
  },
};

export function isOAuth(platform: string): platform is OAuthPlatform {
  return Object.hasOwn(providers, platform);
}

export function endpoint(
  base: string,
  path: string,
  query: Record<string, string> = {},
) {
  const url = new URL(path, base);
  url.search = new URLSearchParams(query).toString();
  return url;
}

export function json(method: string, data: object): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  };
}

const knownCodes = new Set([
  'invalid_grant',
  'invalidTransition',
  'redundantTransition',
  'errorStreamInactive',
  'liveChatEnded',
  'liveChatDisabled',
  'liveChatNotFound',
  'rateLimitExceeded',
  'quotaExceeded',
]);

export class PlatformError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

export const reconnect = (platform: OAuthPlatform) =>
  new PlatformError(`${labels[platform]}: подключите аккаунт заново`, 401);

export function encoderIngest(
  platform: OAuthPlatform,
  url: unknown,
  key: unknown,
): Ingest {
  const parsed =
    typeof url === 'string' && URL.canParse(url) ? new URL(url) : undefined;
  if (
    !parsed ||
    !['rtmp:', 'rtmps:'].includes(parsed.protocol) ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    typeof key !== 'string' ||
    !key ||
    /[\s/?#\\]/.test(key)
  )
    throw new PlatformError(
      `${labels[platform]}: API не выдал сервер RTMP(S) и ключ вещания`,
    );
  return { url: parsed.href, key };
}

function providerCode(data: unknown): string | undefined {
  const error = (data as { error?: unknown } | null)?.error;
  if (typeof error === 'string')
    return knownCodes.has(error) ? error : undefined;
  const reason = (error as { errors?: { reason?: unknown }[] } | null)
    ?.errors?.[0]?.reason;
  return typeof reason === 'string' && knownCodes.has(reason)
    ? reason
    : undefined;
}

/** Never surface provider payloads, headers, URLs or causes in user-facing errors. */
export async function request<T>(
  platform: OAuthPlatform,
  operation: string,
  url: URL | string,
  init?: RequestInit,
): Promise<T> {
  const label = `${labels[platform]}: ${operation}`;
  let response: Response | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeout = AbortSignal.timeout(12_000);
    const signal = init?.signal
      ? AbortSignal.any([timeout, init.signal])
      : timeout;
    try {
      response = await fetch(url, { ...init, signal, redirect: 'error' });
      break;
    } catch {
      if (attempt === 1 || init?.signal?.aborted)
        throw new PlatformError(`${label} — нет ответа от API`);
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  if (!response) throw new PlatformError(`${label} — нет ответа от API`);
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code = providerCode(data);
    const detail =
      code === 'quotaExceeded'
        ? 'исчерпана квота API'
        : response.status === 403
          ? 'недостаточно прав или API недоступен аккаунту'
          : `HTTP ${response.status}`;
    throw new PlatformError(
      `${label} — ${detail}`,
      response.status,
      code,
      safeProviderDetail(data),
    );
  }
  if (data === undefined)
    throw new PlatformError(`${label} — некорректный ответ API`);
  return data as T;
}

type Settings = { clientId: string; clientSecret: string; redirectUri: string };
type Pending = { platform: OAuthPlatform; expires: number; verifier?: string };
type Tokens = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
};

export class OAuth {
  private readonly pending = new Map<string, Pending>();
  private readonly refreshing = new Map<OAuthPlatform, Promise<string>>();

  constructor(private readonly options: Options) {}

  settings(platform: OAuthPlatform): Settings {
    const prefix = platform.toUpperCase();
    const clientId = process.env[`${prefix}_CLIENT_ID`]?.trim();
    const clientSecret = process.env[`${prefix}_CLIENT_SECRET`]?.trim();
    if (!clientId || !clientSecret)
      throw new PlatformError(`${labels[platform]}: OAuth не настроен`);
    const originValue = process.env.STREAMING_ORIGIN || 'http://localhost:5173';
    const origin = URL.canParse(originValue) ? new URL(originValue) : undefined;
    if (
      !origin ||
      !['http:', 'https:'].includes(origin.protocol) ||
      origin.username ||
      origin.password
    )
      throw new PlatformError('Некорректный STREAMING_ORIGIN');
    return {
      clientId,
      clientSecret,
      redirectUri: new URL(`/api/streaming/oauth/${platform}/callback`, origin)
        .href,
    };
  }

  available(platform: string) {
    if (!isOAuth(platform)) return false;
    try {
      this.settings(platform);
      return true;
    } catch {
      return false;
    }
  }

  credentials(platform: Platform) {
    return this.options.load()[platform] ?? {};
  }

  authorize(platform: string) {
    if (!isOAuth(platform)) throw new PlatformError('OAuth не поддерживается');
    let settings: Settings;
    try {
      settings = this.settings(platform);
    } catch {
      throw new PlatformError(`${labels[platform]}: OAuth не настроен`);
    }
    const now = Date.now();
    for (const [state, request] of this.pending)
      if (request.expires <= now) this.pending.delete(state);
    if (this.pending.size >= 64) {
      for (const oldest of this.pending.keys()) {
        this.pending.delete(oldest);
        break;
      }
    }

    const state = randomBytes(32).toString('base64url');
    const verifier =
      platform === 'youtube'
        ? randomBytes(48).toString('base64url')
        : undefined;
    this.pending.set(state, { platform, expires: now + 600_000, verifier });
    oauthLog(
      `authorize start platform=${platform} redirect=${settings.redirectUri} pending=${this.pending.size}`,
    );
    const params = new URLSearchParams({
      client_id: settings.clientId,
      redirect_uri: settings.redirectUri,
      response_type: 'code',
      scope: providers[platform].scope,
      state,
    });
    if (verifier) {
      params.set('access_type', 'offline');
      params.set('prompt', 'consent');
      params.set('code_challenge_method', 'S256');
      params.set(
        'code_challenge',
        createHash('sha256').update(verifier).digest('base64url'),
      );
    }
    return `${providers[platform].authorization}?${params}`;
  }

  async callback(platform: string, code: string, state: string) {
    const pending = this.pending.get(state);
    const reason = !isOAuth(platform)
      ? 'platform'
      : !code
        ? 'code'
        : !pending
          ? 'state'
          : pending.platform !== platform
            ? 'platform-mismatch'
            : pending.expires <= Date.now()
              ? 'expired'
              : undefined;
    if (reason || !pending || !isOAuth(platform)) {
      oauthLog(
        `callback rejected platform=${platform} reason=${reason ?? 'state'} pending=${this.pending.size} matched=${Boolean(pending)}`,
      );
      throw new PlatformError(
        'Запрос OAuth недействителен. Подключите аккаунт заново',
      );
    }
    this.pending.delete(state);
    try {
      const tokens = await this.token(platform, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.settings(platform).redirectUri,
        ...(pending.verifier && { code_verifier: pending.verifier }),
      });
      this.store(platform, tokens, undefined, true);
      oauthLog(
        `token saved platform=${platform} refresh=${Boolean(tokens.refresh_token)}`,
      );
    } catch (error) {
      oauthLog(
        `token exchange failed platform=${platform} ${oauthFailure(error)}`,
      );
      throw error;
    }
  }

  private async token(platform: OAuthPlatform, fields: Record<string, string>) {
    const settings = this.settings(platform);
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    if (platform === 'vk') {
      headers.Authorization = `Basic ${Buffer.from(
        `${settings.clientId}:${settings.clientSecret}`,
      ).toString('base64')}`;
    } else {
      fields.client_id = settings.clientId;
      fields.client_secret = settings.clientSecret;
    }
    return request<Tokens>(
      platform,
      'обмен OAuth-токена',
      providers[platform].token,
      { method: 'POST', headers, body: new URLSearchParams(fields) },
    );
  }

  private store(
    platform: OAuthPlatform,
    tokens: Tokens,
    priorRefresh?: string,
    newLogin = false,
  ) {
    if (typeof tokens?.access_token !== 'string' || !tokens.access_token)
      throw new PlatformError(`${labels[platform]}: API не выдал OAuth-токен`);
    this.options.save(platform, {
      // Imported credentials belong to the previous account after a new login.
      ...(newLogin && { ingest: undefined }),
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || priorRefresh,
      expiresAt:
        typeof tokens.expires_in === 'number' && tokens.expires_in > 0
          ? Date.now() + tokens.expires_in * 1000
          : undefined,
    });
    return tokens.access_token;
  }

  private clear(platform: OAuthPlatform, token?: string) {
    if (this.credentials(platform).accessToken === token)
      this.options.save(platform, {
        accessToken: undefined,
        refreshToken: undefined,
        expiresAt: undefined,
      });
  }

  private refresh(platform: OAuthPlatform): Promise<string> {
    const running = this.refreshing.get(platform);
    if (running) return running;
    const previous = this.credentials(platform);
    const { refreshToken, accessToken } = previous;
    if (!refreshToken) {
      this.clear(platform, accessToken);
      return Promise.reject(reconnect(platform));
    }
    const current = () => {
      const saved = this.credentials(platform);
      return (
        saved.accessToken === accessToken && saved.refreshToken === refreshToken
      );
    };
    const result = this.token(platform, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      ...(platform === 'vk' && {
        redirect_uri: this.settings(platform).redirectUri,
      }),
    })
      .then((tokens) => {
        if (current()) return this.store(platform, tokens, refreshToken);
        const latest = this.credentials(platform).accessToken;
        if (!latest) throw reconnect(platform);
        return latest;
      })
      .catch((error: unknown) => {
        if (!current()) {
          const latest = this.credentials(platform).accessToken;
          if (latest) return latest;
          throw reconnect(platform);
        }
        if (
          error instanceof PlatformError &&
          (error.code === 'invalid_grant' ||
            error.status === 401 ||
            // Twitch returns HTTP 400 for an invalid refresh token.
            ((platform === 'twitch' || platform === 'vk') &&
              error.status === 400))
        ) {
          this.clear(platform, accessToken);
          throw reconnect(platform);
        }
        throw error;
      })
      .finally(() => this.refreshing.delete(platform));
    this.refreshing.set(platform, result);
    return result;
  }

  async use<T>(
    platform: OAuthPlatform,
    call: (token: string) => Promise<T>,
  ): Promise<T> {
    const entry = this.credentials(platform);
    let token = entry.accessToken;
    if (
      (!token && entry.refreshToken) ||
      (token &&
        entry.expiresAt !== undefined &&
        entry.expiresAt <= Date.now() + 60_000)
    )
      token = await this.refresh(platform);
    if (!token) throw reconnect(platform);
    try {
      return await call(token);
    } catch (error) {
      if (!(error instanceof PlatformError) || error.status !== 401)
        throw error;
    }
    const latest = this.credentials(platform).accessToken;
    token = latest && latest !== token ? latest : await this.refresh(platform);
    try {
      return await call(token);
    } catch (error) {
      if (!(error instanceof PlatformError) || error.status !== 401)
        throw error;
      this.clear(platform, token);
      throw reconnect(platform);
    }
  }

  call<T>(
    platform: OAuthPlatform,
    operation: string,
    url: URL | string,
    init?: RequestInit,
  ) {
    return this.use(platform, (token) => {
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Bearer ${token}`);
      if (platform === 'twitch')
        headers.set('Client-Id', this.settings(platform).clientId);
      return request<T>(platform, operation, url, { ...init, headers });
    });
  }
}
