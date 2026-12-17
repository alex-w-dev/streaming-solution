import { useEffect, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import ConnectionForm from '../streaming/ConnectionForm'
import { errorMessage, isPlatform, platformIds, platforms, streamingApi } from '../streaming/api'
import type { Chat, Connections, Platform, PlatformReadiness, StreamStatus } from '../streaming/api'
import { useStreamResource } from '../streaming/useStreamResource'
import './Stream.css'

type VehicleStatus = {
  nation?: string
  tag?: string
  name?: string
  level?: number
  context?: 'hangar' | 'battle'
  updatedAt?: string
  imageUrl: string
  usingDefault: boolean
  obsUpdated: boolean
  error?: string
}

const loadVehicle = async (signal: AbortSignal) => {
  const response = await fetch('/api/game/vehicle', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Не удалось получить текущий танк')
  return response.json() as Promise<VehicleStatus>
}

const draftKey = 'streaming:draft:v1'
type Draft = {
  title: string
  description: string
  tags: string
  category: string
  coverId: string
}

function readDraft(): Draft {
  let saved: Partial<Draft> | null = null
  try {
    saved = JSON.parse(localStorage.getItem(draftKey) ?? 'null')
  } catch {
    // The form still works without access to browser storage.
  }
  const text = (field: keyof Draft) => {
    const value = saved?.[field]
    return typeof value === 'string' ? value : ''
  }
  return {
    title: text('title'),
    description: text('description'),
    tags: text('tags'),
    category: text('category'),
    coverId: text('coverId'),
  }
}

const phaseLabels = {
  idle: 'Не в эфире',
  preparing: 'Создание эфира…',
  starting: 'Запуск…',
  live: 'Сессия запущена',
  stopping: 'Остановка…',
  error: 'Ошибка',
} satisfies Record<StreamStatus['phase'], string>

const destinationLabels: ReadonlyMap<string, string> = new Map([
  ['idle', 'Неактивно'],
  ['starting', 'Запуск…'],
  ['stopping', 'Остановка…'],
  ['media', 'Медиапоток активен'],
  ['media_ready', 'Медиапоток готов'],
  ['media_live', 'Медиапоток активен'],
  ['sending', 'Медиапоток активен'],
  ['waiting', 'Ожидание медиапотока'],
  ['live', 'В эфире'],
  ['error', 'Ошибка'],
  ['manual', 'Нужно ручное действие'],
  ['manual_required', 'Нужно ручное действие'],
  ['skipped', 'Пропущено'],
  ['not_configured', 'Не настроено'],
  ['stopped', 'Остановлено'],
  ['ready', 'Эфир создан'],
])

function platformSelectable(platform: Platform, connections?: Connections) {
  return Boolean(connections?.destinations[platform]?.authorized)
}

function safeLink(value?: string) {
  if (!value) return undefined
  try {
    const url = new URL(value, window.location.origin)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href
  } catch {
    return undefined
  }
}

function readinessLabel(platform: Platform, readiness?: PlatformReadiness) {
  if (!readiness) return 'Проверяем эфир…'
  if (readiness.live) return 'Уже в эфире'
  if (readiness.exists) return platform === 'youtube' ? 'Эфир уже есть' : 'Эфир идёт'
  if (readiness.needsCreate) return 'Эфира ещё нет'
  return 'Создание не нужно'
}

function encoderSetup(message?: string) {
  return Boolean(message && /Encoder/i.test(message))
}

function statusMessage(message?: string) {
  return message ? <p className={encoderSetup(message) ? 'stream-warning' : undefined}>{message}</p> : null
}

function studioSetupLink(message: string | undefined, url?: string) {
  const link = safeLink(url)
  if (!encoderSetup(message) || !link) return null
  return (
    <a className="stream-warning" href={link} target="_blank" rel="noopener noreferrer">
      Открыть эфир в YouTube Studio
    </a>
  )
}

function DestinationsStatus({ status }: { status?: StreamStatus }) {
  const obsState = (active?: boolean) => active === undefined ? '—' : active ? 'Активен' : 'Неактивен'
  return (
    <>
      <dl className="stream-obs">
        <div><dt>OBS · горизонтальный</dt><dd>{obsState(status?.obs.horizontal)}</dd></div>
        <div><dt>OBS · вертикальный</dt><dd>{obsState(status?.obs.vertical)}</dd></div>
      </dl>
      {status?.obs.error && <p className="stream-error" role="alert">{status.obs.error}</p>}
      <ul className="stream-destination-list" aria-label="Статусы площадок">
        {platformIds.map((platform) => {
          const entry = status?.destinations[platform]
          const readiness = status?.readiness?.[platform]
          const state = entry?.state.toLowerCase().replaceAll('-', '_')
          const link = safeLink(entry?.url || readiness?.url)
          return (
            <li key={platform}>
              <div className="stream-destination-heading">
                <strong>{platforms[platform]}</strong>
                <span className="stream-badge" data-state={state}>
                  {state ? destinationLabels.get(state) ?? entry?.state : readinessLabel(platform, readiness)}
                </span>
              </div>
              {statusMessage(entry?.message || readiness?.message)}
              {studioSetupLink(entry?.message || readiness?.message, entry?.url || readiness?.url)
                ?? (link && <a href={link} target="_blank" rel="noopener noreferrer">Открыть на площадке ↗</a>)}
            </li>
          )
        })}
      </ul>
    </>
  )
}

const chatTime = new Intl.DateTimeFormat('ru', { dateStyle: 'short', timeStyle: 'medium' })
const platformMarks: Record<Platform, string> = { youtube: '▶', twitch: 'T', vk: 'VK' }

function ChatHistory({ chat }: { chat?: Chat }) {
  if (!chat) return <p className="stream-note">Сообщения ещё не загружены.</p>
  if (!chat.messages.length) return <p className="stream-note">Пока нет сообщений.</p>
  const messages = chat.messages
    .map((message) => ({ ...message, time: new Date(message.timestamp) }))
    .sort((a, b) => (b.time.getTime() || 0) - (a.time.getTime() || 0))
  return (
    <ol className="stream-chat-list" aria-label="Сообщения чата: сначала новые" tabIndex={0}>
      {messages.map(({ id, platform, author, text, time, timestamp }) => (
        <li key={`${platform}:${id}`}>
          <div className="stream-chat-meta">
            <span className="stream-badge">
              {isPlatform(platform) && <span className="stream-platform-mark" data-platform={platform} aria-hidden="true">{platformMarks[platform]}</span>}
              {isPlatform(platform) ? platforms[platform] : platform}
            </span>
            <strong>{author}</strong>
            {Number.isNaN(time.getTime())
              ? <span>{timestamp}</span>
              : <time dateTime={time.toISOString()}>{chatTime.format(time)}</time>}
          </div>
          <p>{text}</p>
        </li>
      ))}
    </ol>
  )
}

export default function Stream() {
  const [search] = useSearchParams()
  const oauthResult = search.get('oauth')
  const ingestResult = search.get('ingest')
  const [draft, setDraft] = useState(readDraft)
  const [coverBusy, setCoverBusy] = useState(false)
  const [coverError, setCoverError] = useState('')
  const [brokenCover, setBrokenCover] = useState('')
  const [action, setAction] = useState<'prepare' | 'start' | 'stop' | 'studio'>()
  const [busyPlatform, setBusyPlatform] = useState<Platform>()
  const [actionError, setActionError] = useState('')
  const { data: status, error: statusError, refresh: refreshStatus } = useStreamResource(streamingApi.status, 2000)
  const { data: connections, error: connectionsError, refresh: refreshConnections } = useStreamResource(streamingApi.connections, 5000)
  const { data: chat, error: chatError } = useStreamResource(streamingApi.chat, 3000)
  const { data: vehicle, error: vehicleError } = useStreamResource(loadVehicle, 1000)

  useEffect(() => {
    try {
      localStorage.setItem(draftKey, JSON.stringify(draft))
    } catch {
      // Storage can be disabled or full without blocking streaming.
    }
  }, [draft])

  const draftTags = [...new Set(draft.tags.split(',').map((tag) => tag.trim()).filter(Boolean))]
  const preparedMatches = Boolean(status?.prepared
    && status.prepared.title === draft.title.trim()
    && status.prepared.description === draft.description.trim()
    && status.prepared.category === draft.category.trim()
    && status.prepared.coverId === draft.coverId
    && status.prepared.tags.join() === draftTags.join())
  const preparedVisible = Boolean(preparedMatches && (
    status?.phase === 'preparing'
    || Object.values(status?.prepared?.platforms ?? {}).some((entry) =>
      entry.state === 'ready' || entry.state === 'manual' || entry.state === 'error')
  ))
  const sessionIdle = status?.phase === 'idle' || status?.phase === 'error'
  const readyToPrepare = !action && !coverBusy && !statusError && sessionIdle && !status?.obs.horizontal && !status?.obs.vertical
  const readyToStop = !action && (status?.phase === 'live' || status?.phase === 'error')
  const needsYoutubeStudio = Boolean(
    platformSelectable('youtube', connections)
    && status?.prepared?.platforms.youtube
    && !status.prepared.youtubeStudio
    && (status.prepared.platforms.youtube.state === 'ready' || status.prepared.platforms.youtube.state === 'manual')
    && preparedMatches,
  )

  function canCreatePlatform(platform: Platform) {
    return Boolean(
      readyToPrepare
      && draft.title.trim()
      && platformSelectable(platform, connections)
      && status?.readiness?.[platform]?.canCreate !== false,
    )
  }

  function canStartPlatform(platform: Platform) {
    const liveState = status?.destinations[platform]?.state
    return Boolean(
      !action
      && !coverBusy
      && !statusError
      && draft.title.trim()
      && platformSelectable(platform, connections)
      && status?.readiness?.[platform]?.canStart
      && liveState !== 'live'
      && liveState !== 'sending'
      && (sessionIdle || status?.phase === 'live' || status?.phase === 'starting'),
    )
  }

  const updateText = (field: 'title' | 'description' | 'tags' | 'category', value: string) => {
    setDraft((previous) => ({ ...previous, [field]: value }))
  }

  async function uploadCover(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    if (!file) return
    event.currentTarget.value = ''
    setCoverBusy(true)
    setCoverError('')
    try {
      const { id } = await streamingApi.uploadCover(file)
      setDraft((previous) => ({ ...previous, coverId: id }))
      setBrokenCover('')
    } catch (error) {
      setCoverError(errorMessage(error))
    } finally {
      setCoverBusy(false)
    }
  }

  function streamOptions(destinations: Platform[]) {
    return {
      title: draft.title.trim(),
      description: draft.description,
      tags: draftTags,
      category: draft.category.trim(),
      ...(draft.coverId ? { coverId: draft.coverId } : {}),
      destinations,
    }
  }

  async function runAction(next: 'prepare' | 'start' | 'stop' | 'studio') {
    if (next === 'stop' ? !readyToStop : Boolean(action)) return
    setAction(next)
    setActionError('')
    try {
      if (next === 'studio') await streamingApi.markYoutubeVerticalReady()
      else await streamingApi.stop()
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      await Promise.all([refreshStatus(), refreshConnections()])
      setAction(undefined)
    }
  }

  async function runPlatform(platform: Platform, next: 'prepare' | 'start') {
    if (next === 'prepare' ? !canCreatePlatform(platform) : !canStartPlatform(platform)) return
    if (!draft.title.trim()) {
      setActionError('Укажите название эфира.')
      return
    }
    setAction(next)
    setBusyPlatform(platform)
    setActionError('')
    try {
      if (next === 'prepare') await streamingApi.prepare(streamOptions([platform]))
      else await streamingApi.start({ ...streamOptions([platform]), platform })
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      await Promise.all([refreshStatus(), refreshConnections()])
      setBusyPlatform(undefined)
      setAction(undefined)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
  }

  return (
    <main className="stream">
      <header className="stream-header">
        <div>
          <p className="stream-eyebrow">Панель управления</p>
          <h1>Трансляция</h1>
        </div>
        <span className="stream-badge stream-phase" role="status" data-state={status?.phase}>
          {status ? phaseLabels[status.phase] : statusError ? 'Статус недоступен' : 'Получаем статус…'}
        </span>
      </header>

      <div className="stream-grid">
        <section className="stream-panel stream-settings-panel" aria-labelledby="stream-settings">
          <h2 id="stream-settings">Настройки эфира</h2>
          <form className="stream-settings" onSubmit={submit}>
            <label className="stream-field">
              Название
              <input required value={draft.title} onChange={(event) => updateText('title', event.target.value)} />
            </label>
            <label className="stream-field">
              Описание
              <textarea rows={4} value={draft.description} onChange={(event) => updateText('description', event.target.value)} />
            </label>
            <div className="stream-form-grid">
              <label className="stream-field">
                Теги (через запятую)
                <input value={draft.tags} onChange={(event) => updateText('tags', event.target.value)} />
              </label>
              <label className="stream-field">
                Категория
                <input value={draft.category} onChange={(event) => updateText('category', event.target.value)} />
              </label>
            </div>
            <div className="stream-cover">
              <label className="stream-field">
                Обложка
                <input type="file" accept="image/png,image/jpeg" aria-describedby="stream-cover-help"
                  disabled={coverBusy || Boolean(action)} onChange={(event) => void uploadCover(event)} />
              </label>
              <p className="stream-note" id="stream-cover-help">PNG или JPEG, до 2 МБ.</p>
              {coverBusy && <p className="stream-note" role="status">Загружаем обложку…</p>}
              {coverError && <p className="stream-error" role="alert">{coverError}</p>}
              {draft.coverId && (
                <div className="stream-cover-preview">
                  {brokenCover === draft.coverId
                    ? <p className="stream-note">Предпросмотр недоступен. Замените или уберите обложку.</p>
                    : <img alt="Обложка эфира" src={streamingApi.coverUrl(draft.coverId)} onError={() => setBrokenCover(draft.coverId)} />}
                  <button type="button" disabled={coverBusy || Boolean(action)} onClick={() => {
                    setDraft((previous) => ({ ...previous, coverId: '' }))
                    setCoverError('')
                    setBrokenCover('')
                  }}>Убрать обложку</button>
                </div>
              )}
            </div>
            <ul className="stream-destination-list stream-platform-actions" aria-label="Площадки">
              {platformIds.map((platform) => {
                const readiness = status?.readiness?.[platform]
                const creating = action === 'prepare' && busyPlatform === platform
                const starting = action === 'start' && busyPlatform === platform
                const link = safeLink(readiness?.url)
                return (
                  <li key={platform} className="stream-platform-row" data-platform={platform}>
                    <div className="stream-destination-heading">
                      <strong>{platforms[platform]}</strong>
                      <span className="stream-badge" data-state={readiness?.live ? 'live' : readiness?.exists ? 'ready' : undefined}>
                        {readinessLabel(platform, readiness)}
                      </span>
                    </div>
                    {statusMessage(readiness?.message)}
                    {studioSetupLink(readiness?.message, readiness?.url)
                      ?? (link && <a href={link} target="_blank" rel="noopener noreferrer">Открыть на площадке ↗</a>)}
                    <div className="stream-actions">
                      <button type="button" className="stream-create stream-primary" disabled={!canCreatePlatform(platform)}
                        onClick={() => void runPlatform(platform, 'prepare')}>
                        {creating ? 'Создаём эфир…' : 'Создать эфир'}
                      </button>
                      <button type="button" className="stream-start" disabled={!canStartPlatform(platform)}
                        onClick={() => void runPlatform(platform, 'start')}>
                        {starting ? 'Запускаем…' : 'Запустить эфир'}
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
            <div className="stream-actions">
              <button type="button" disabled={!readyToStop} onClick={() => void runAction('stop')}>
                {action === 'stop' ? 'Останавливаем…' : 'Остановить эфир'}
              </button>
            </div>
            {needsYoutubeStudio && (
              <div className="stream-actions">
                <button type="button" disabled={Boolean(action)} onClick={() => void runAction('studio')}>
                  {action === 'studio' ? 'Сохраняем…' : 'Dual Stream уже включён вручную'}
                </button>
              </div>
            )}
            {status?.prepared && preparedVisible && (
              <ul className="stream-destination-list" aria-label="Готовность площадок">
                {status.prepared.destinations.map((platform) => {
                  const entry = status.prepared?.platforms[platform]
                  const link = safeLink(entry?.url)
                  return (
                    <li key={platform}>
                      <div className="stream-destination-heading">
                        <strong>{platforms[platform]}</strong>
                        <span className="stream-badge" data-state={entry?.state}>
                          {entry?.state === 'ready' ? 'Эфир создан' : entry?.state === 'manual' ? 'Нужно ручное действие' : entry?.state === 'error' ? 'Ошибка' : 'Создание…'}
                        </span>
                      </div>
                      {statusMessage(entry?.message)}
                      {studioSetupLink(entry?.message, entry?.url)
                        ?? (link && <a href={link} target="_blank" rel="noopener noreferrer">Открыть в Studio ↗</a>)}
                    </li>
                  )
                })}
              </ul>
            )}
            {actionError && <p className="stream-error" role="alert">{actionError}</p>}
          </form>
        </section>

        <section className="stream-panel stream-status-panel" aria-labelledby="stream-status">
          <h2 id="stream-status">Статус трансляции</h2>
          {statusError && <p className="stream-error" role="alert">Не удалось обновить статус: {statusError}</p>}
          {status?.error && status.error !== actionError && <p className="stream-error" role="alert">{status.error}</p>}
          <DestinationsStatus status={status} />
          <section className="stream-vehicle" aria-labelledby="stream-vehicle">
            <h3 id="stream-vehicle">Текущий танк</h3>
            {vehicleError && <p className="stream-error" role="alert">{vehicleError}</p>}
            {vehicle?.imageUrl && (
              <img
                className="stream-vehicle-preview"
                alt={vehicle.usingDefault ? 'Фон интерьера по умолчанию' : vehicle.name || 'Текущий танк'}
                src={vehicle.imageUrl}
              />
            )}
            <p className="stream-note">
              {vehicle?.name
                ? `${vehicle.name}${vehicle.level ? ` · ${vehicle.level} ур.` : ''} · ${vehicle.context === 'battle' ? 'бой' : 'ангар'}`
                : 'Моды ещё не прислали танк. Показан фон по умолчанию.'}
            </p>
            <p className="stream-note">
              {vehicle?.obsUpdated
                ? 'OBS обновил фон интерьера.'
                : 'OBS ещё не подтвердил смену фона.'}
            </p>
            {vehicle?.usingDefault && vehicle.name && (
              <p className="stream-note">Для этого танка нет своего фона, стоит картинка по умолчанию.</p>
            )}
            {vehicle?.error && <p className="stream-error" role="alert">{vehicle.error}</p>}
            <Link to="/backgrounds">Загрузить и заменить фоны танков</Link>
            <Link to="/damage-panel">Открыть панель повреждений</Link>
          </section>
        </section>

        <section className="stream-panel stream-connections-panel" aria-labelledby="stream-connections">
          <h2 id="stream-connections">Подключения</h2>
          <p className="stream-note">Адрес, ключи и ID хранятся на сервере. В подключениях видно, что уже сохранено; вручную их менять не нужно.</p>
          {oauthResult === 'error' && <p className="stream-error" role="alert">Не удалось войти через OAuth. Попробуйте ещё раз.</p>}
          {isPlatform(oauthResult) && connections?.destinations[oauthResult]?.authorized && (
            <p className="stream-note" role="status">Вход через {platforms[oauthResult]} выполнен.</p>
          )}
          {isPlatform(oauthResult) && ingestResult === 'error' && connections &&
            !connections.destinations[oauthResult]?.imported && !connections.destinations[oauthResult]?.configured && (
            <p className="stream-error" role="alert">
              Не удалось получить адрес и ключ {platforms[oauthResult]}. Откройте подключение и повторите получение или заполните поля вручную.
            </p>
          )}
          {connectionsError && <p className="stream-error" role="alert">Не удалось обновить подключения: {connectionsError}</p>}
          {platformIds.map((platform) => (
            <ConnectionForm key={platform} platform={platform} connections={connections} refresh={async () => {
              await Promise.all([refreshConnections(), refreshStatus()])
            }} />
          ))}
        </section>

        <section className="stream-panel stream-chat-panel" aria-labelledby="stream-chat">
          <h2 id="stream-chat">Единый чат</h2>
          <p className="stream-note">Сообщения с площадок · только чтение</p>
          {chatError && <p className="stream-error" role="alert">Не удалось обновить чат: {chatError}</p>}
          <ChatHistory chat={chat} />
        </section>
      </div>
    </main>
  )
}
