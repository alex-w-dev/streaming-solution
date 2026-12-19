export const platforms = {
  youtube: 'YouTube',
  twitch: 'Twitch',
  vk: 'VK Live',
}

export type Platform = keyof typeof platforms

export function isPlatform(value: unknown): value is Platform {
  return typeof value === 'string' && Object.hasOwn(platforms, value)
}

export const platformIds = Object.keys(platforms).filter(isPlatform)
const apiBase = '/api/streaming'

export type PlatformReadiness = {
  exists: boolean
  needsCreate: boolean
  canCreate: boolean
  canStart: boolean
  live?: boolean
  message?: string
  url?: string
  videoId?: string
  title?: string
}

export type StreamStatus = {
  phase: 'idle' | 'preparing' | 'starting' | 'live' | 'stopping' | 'error'
  obs: { horizontal?: boolean; vertical?: boolean; error?: string }
  destinations: Record<string, { state: string; message?: string; url?: string }>
  readiness?: Record<string, PlatformReadiness>
  error?: string
  prepared?: {
    ready: boolean
    title: string
    description: string
    tags: string[]
    category: string
    coverId: string
    destinations: Platform[]
    youtubeStudio: boolean
    platforms: Record<string, { state: string; message?: string; url?: string }>
  } | null
}

export type StreamOptions = {
  title: string
  description: string
  tags: string[]
  category: string
  coverId?: string
  destinations: Platform[]
}

export type ConnectionSaved = {
  url?: boolean
  key?: boolean
  verticalUrl?: boolean
  verticalKey?: boolean
  videoId?: boolean
}

export type ConnectionValues = {
  url?: string
  key?: string
  verticalUrl?: string
  verticalKey?: string
  videoId?: string
}

export type Connections = {
  destinations: Record<string, {
    configured: boolean
    authorized: boolean
    imported: boolean
    saved?: ConnectionSaved
  }>
  oauth: Record<string, boolean>
}

export type ConnectionOptions = {
  platform: Platform
  url?: string
  key?: string
  verticalUrl?: string
  verticalKey?: string
  videoId?: string
}

export type Chat = {
  messages: {
    id: string
    platform: string
    author: string
    text: string
    timestamp: string | number
  }[]
}

export type ActiveStreamSupports = {
  description: boolean
  tags: boolean
  category: boolean
  thumbnail: boolean
}

export type ActiveStreamDetails = {
  platform: Platform
  connected: boolean
  live: boolean
  url?: string
  videoId?: string
  title?: string
  description?: string
  tags?: string[]
  category?: string
  thumbnailUrl?: string
  message?: string
  supports: ActiveStreamSupports
}

export type ActiveStreamsResponse = {
  platforms: ActiveStreamDetails[]
}

export type ActiveStreamUpdate = {
  title: string
  description: string
  tags: string[]
  category: string
  coverId?: string
}

export type ActiveStreamsUpdate = ActiveStreamUpdate & {
  destinations?: Platform[]
  platforms?: Partial<Record<Platform, { tags?: string[]; category?: string }>>
}

export type ActiveUpdateResult = {
  ok: boolean
  error?: string
}

export type CategoryOption = {
  id: string
  name: string
  type?: string
}

async function request(path: string, init?: RequestInit, timeoutMs = 15_000): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs)
  let response: Response
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    })
  } catch (error) {
    if (init?.signal?.aborted) throw error
    throw new Error(timeout.aborted ? 'Сервер не ответил вовремя' : 'Нет связи с сервером трансляций')
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const message = body?.message
    const detail = Array.isArray(message)
      ? message.filter((entry): entry is string => typeof entry === 'string').join('; ')
      : (typeof message === 'string' ? message : '')
    throw new Error(detail || `Ошибка сервера (${response.status})`)
  }
  return response
}

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  return (await request(path, { signal, cache: 'no-store' })).json()
}

function post(path: string, body: object, timeoutMs?: number) {
  return request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, timeoutMs)
}

export const streamingApi = {
  status: (signal: AbortSignal) => read<StreamStatus>('/status', signal),
  connections: (signal: AbortSignal) => read<Connections>('/connections', signal),
  connectionValues: (platform: Platform) =>
    request(`/connections/${platform}`, { cache: 'no-store' }).then((response) => response.json() as Promise<ConnectionValues>),
  chat: (signal: AbortSignal) => read<Chat>('/chat', signal),
  prepare: (body: StreamOptions) => post('/prepare', body, 120_000),
  confirmYoutubeVertical: () => post('/prepare/youtube-vertical', {}, 90_000),
  markYoutubeVerticalReady: () => post('/prepare/youtube-vertical/manual', {}),
  loginYoutubeStudio: () => post('/connections/youtube/studio', {}, 360_000),
  start: (body: StreamOptions & { platform?: Platform }) => post('/start', body, 60_000),
  stop: () => post('/stop', {}, 60_000),
  saveConnection: (body: ConnectionOptions) => post('/connections', body),
  syncConnection: (platform: Platform) => post(`/connections/${platform}/sync`, {}, 90_000),
  endYoutubeBroadcasts: () => post('/connections/youtube/broadcasts/end', {}, 90_000),
  async uploadCover(file: File): Promise<{ id: string }> {
    const body = new FormData()
    body.set('file', file)
    return (await request('/cover', { method: 'POST', body })).json()
  },
  coverUrl: (id: string) => `${apiBase}/cover/${encodeURIComponent(id)}`,
  oauthUrl: (platform: Platform) => `${apiBase}/oauth/${platform}`,
  activeStreams: () =>
    request('/active', { cache: 'no-store' }, 60_000).then(
      (response) => response.json() as Promise<ActiveStreamsResponse>,
    ),
  updateActiveStream: (platform: Platform, body: ActiveStreamUpdate) =>
    post(`/active/${platform}`, body, 60_000).then(
      (response) => response.json() as Promise<{ platform: ActiveStreamDetails }>,
    ),
  updateActiveStreams: (body: ActiveStreamsUpdate) =>
    post('/active', body, 90_000).then(
      (response) =>
        response.json() as Promise<{
          results: Partial<Record<Platform, ActiveUpdateResult>>
          platforms: ActiveStreamDetails[]
        }>,
    ),
  listCategories: (platform: Platform, query = '') => {
    const params = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''
    return request(`/categories/${platform}${params}`, { cache: 'no-store' }, 30_000).then(
      (response) => response.json() as Promise<{ categories: CategoryOption[] }>,
    )
  },
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}
