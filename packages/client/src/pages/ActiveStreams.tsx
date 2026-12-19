import { useEffect, useState } from 'react'
import type { ChangeEvent } from 'react'
import { Link } from 'react-router-dom'
import CategoryPicker from '../streaming/CategoryPicker'
import {
  errorMessage,
  platformIds,
  platforms,
  streamingApi,
} from '../streaming/api'
import type {
  ActiveStreamDetails,
  Platform,
} from '../streaming/api'
import './Stream.css'

const draftKey = 'streaming:active-draft:v1'

type PlatformDraft = {
  tags: string
  category: string
  categoryName: string
}

type Draft = {
  title: string
  description: string
  coverDataUrl: string
  platforms: Record<Platform, PlatformDraft>
}

const emptyPlatform = (): PlatformDraft => ({
  tags: '',
  category: '',
  categoryName: '',
})

function emptyDraft(): Draft {
  return {
    title: '',
    description: '',
    coverDataUrl: '',
    platforms: {
      youtube: emptyPlatform(),
      twitch: emptyPlatform(),
      vk: emptyPlatform(),
    },
  }
}

function readDraft(): Draft {
  const fallback = emptyDraft()
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey) ?? 'null') as Partial<Draft> | null
    if (!saved || typeof saved !== 'object') return fallback
    const platformsDraft = platformIds.reduce(
      (acc, platform) => {
        const entry = saved.platforms?.[platform]
        acc[platform] = {
          tags: typeof entry?.tags === 'string' ? entry.tags : '',
          category: typeof entry?.category === 'string' ? entry.category : '',
          categoryName:
            typeof entry?.categoryName === 'string' ? entry.categoryName : '',
        }
        return acc
      },
      {} as Record<Platform, PlatformDraft>,
    )
    return {
      title: typeof saved.title === 'string' ? saved.title : '',
      description: typeof saved.description === 'string' ? saved.description : '',
      coverDataUrl: typeof saved.coverDataUrl === 'string' ? saved.coverDataUrl : '',
      platforms: platformsDraft,
    }
  } catch {
    return fallback
  }
}

function parseTags(value: string) {
  return [
    ...new Set(
      value
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ]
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

/** Ручные ссылки в кабинет площадки: список/панель и текущий эфир, если известен. */
function manageLinks(platform: Platform, details?: ActiveStreamDetails) {
  if (platform === 'youtube') {
    const videoId = details?.videoId
    return {
      list: {
        href: 'https://studio.youtube.com/',
        label: 'YouTube Studio · эфиры',
      },
      current: videoId
        ? {
            href: `https://studio.youtube.com/video/${encodeURIComponent(videoId)}/livestreaming`,
            label: 'Текущий эфир в Studio',
          }
        : undefined,
    }
  }
  if (platform === 'twitch') {
    const login = details?.url?.match(/twitch\.tv\/([^/?#]+)/i)?.[1]
    const manager = login
      ? `https://dashboard.twitch.tv/u/${encodeURIComponent(login)}/stream-manager`
      : 'https://dashboard.twitch.tv/stream-manager'
    return {
      list: {
        href: manager,
        label: 'Twitch · Stream Manager',
      },
      current: details?.live
        ? { href: manager, label: 'Текущий эфир (Stream Manager)' }
        : undefined,
    }
  }
  const channel = details?.url?.match(/live\.vkvideo\.ru\/([^/?#]+)/i)?.[1]
  return {
    list: {
      href: 'https://live.vkvideo.ru/app/',
      label: 'VK Live · Студия',
    },
    current: channel
      ? {
          href: `https://live.vkvideo.ru/${encodeURIComponent(decodeURIComponent(channel))}`,
          label: details?.live ? 'Текущий эфир канала' : 'Страница канала',
        }
      : undefined,
  }
}

function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Не удалось прочитать файл'))
    }
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'))
    reader.readAsDataURL(file)
  })
}

async function dataUrlToCoverId(dataUrl: string) {
  const response = await fetch(dataUrl)
  const blob = await response.blob()
  const type = blob.type === 'image/png' ? 'image/png' : 'image/jpeg'
  const file = new File([blob], type === 'image/png' ? 'cover.png' : 'cover.jpg', {
    type,
  })
  const { id } = await streamingApi.uploadCover(file)
  return id
}

function ManageLinks({
  platform,
  details,
}: {
  platform: Platform
  details?: ActiveStreamDetails
}) {
  const links = manageLinks(platform, details)
  const publicUrl = safeLink(details?.url)
  return (
    <div className="stream-manage-links">
      <a href={links.list.href} target="_blank" rel="noopener noreferrer">
        {links.list.label} ↗
      </a>
      {links.current && links.current.href !== links.list.href && (
        <a href={links.current.href} target="_blank" rel="noopener noreferrer">
          {links.current.label} ↗
        </a>
      )}
      {links.current && links.current.href === links.list.href && details?.live && (
        <span className="stream-note">{links.current.label}</span>
      )}
      {publicUrl && publicUrl !== links.list.href && publicUrl !== links.current?.href && (
        <a href={publicUrl} target="_blank" rel="noopener noreferrer">
          Публичная страница ↗
        </a>
      )}
    </div>
  )
}

function CurrentCard({
  platform,
  details,
}: {
  platform: Platform
  details?: ActiveStreamDetails
}) {
  const state = !details
    ? undefined
    : !details.connected
      ? 'offline'
      : details.live
        ? 'live'
        : 'ready'
  const stateLabel = !details
    ? 'Не синхронизировано'
    : !details.connected
      ? 'Не подключено'
      : details.live
        ? 'В эфире'
        : 'Не в эфире'
  return (
    <div className="stream-active-current">
      <div className="stream-destination-heading">
        <strong>{platforms[platform]}</strong>
        <span className="stream-badge" data-state={state === 'live' ? 'live' : undefined}>
          {stateLabel}
        </span>
      </div>
      <ManageLinks platform={platform} details={details} />
      {!details && (
        <p className="stream-note">
          Ссылки выше ведут в кабинет площадки. Синхронизация подтянет текущий эфир, если OAuth настроен.
        </p>
      )}
      {details?.message && <p className="stream-note">{details.message}</p>}
      {details?.title && (
        <p className="stream-note"><strong>Название:</strong> {details.title}</p>
      )}
      {details?.supports.description && details.description && (
        <p className="stream-note"><strong>Описание:</strong> {details.description}</p>
      )}
      {details?.supports.tags && details.tags && details.tags.length > 0 && (
        <p className="stream-note"><strong>Теги:</strong> {details.tags.join(', ')}</p>
      )}
      {details?.supports.category && details.category && (
        <p className="stream-note"><strong>Категория:</strong> {details.category}</p>
      )}
      {details?.thumbnailUrl && (
        <div className="stream-cover-preview">
          <img alt="Текущая обложка" src={details.thumbnailUrl} />
        </div>
      )}
    </div>
  )
}

export default function ActiveStreams() {
  const [draft, setDraft] = useState(readDraft)
  const [tab, setTab] = useState<Platform>('youtube')
  const [current, setCurrent] = useState<Partial<Record<Platform, ActiveStreamDetails>>>({})
  const [syncBusy, setSyncBusy] = useState(false)
  const [applyBusy, setApplyBusy] = useState<Platform | 'all' | null>(null)
  const [syncError, setSyncError] = useState('')
  const [applyError, setApplyError] = useState('')
  const [applyNote, setApplyNote] = useState('')
  const [coverError, setCoverError] = useState('')

  useEffect(() => {
    try {
      localStorage.setItem(draftKey, JSON.stringify(draft))
    } catch {
      // Draft still works in memory if storage is unavailable.
    }
  }, [draft])

  async function sync() {
    setSyncBusy(true)
    setSyncError('')
    try {
      const response = await streamingApi.activeStreams()
      const next: Partial<Record<Platform, ActiveStreamDetails>> = {}
      for (const entry of response.platforms) next[entry.platform] = entry
      setCurrent(next)
    } catch (error) {
      setSyncError(errorMessage(error))
    } finally {
      setSyncBusy(false)
    }
  }

  function updateCommon(field: 'title' | 'description', value: string) {
    setDraft((previous) => ({ ...previous, [field]: value }))
  }

  function updatePlatform(platform: Platform, field: keyof PlatformDraft, value: string) {
    setDraft((previous) => ({
      ...previous,
      platforms: {
        ...previous.platforms,
        [platform]: { ...previous.platforms[platform], [field]: value },
      },
    }))
  }

  function updateCategory(platform: Platform, categoryId: string, categoryName: string) {
    setDraft((previous) => ({
      ...previous,
      platforms: {
        ...previous.platforms,
        [platform]: {
          ...previous.platforms[platform],
          category: categoryId,
          categoryName,
        },
      },
    }))
  }

  async function onCover(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!/^image\/(?:png|jpeg)$/.test(file.type) || file.size > 2 * 1024 * 1024) {
      setCoverError('Нужен PNG или JPEG до 2 МБ')
      return
    }
    try {
      const coverDataUrl = await fileToDataUrl(file)
      setCoverError('')
      setDraft((previous) => ({ ...previous, coverDataUrl }))
    } catch (error) {
      setCoverError(errorMessage(error))
    }
  }

  async function payloadFor(platform: Platform) {
    const platformDraft = draft.platforms[platform]
    const coverId =
      platform === 'youtube' && draft.coverDataUrl
        ? await dataUrlToCoverId(draft.coverDataUrl)
        : undefined
    return {
      title: draft.title.trim(),
      description: draft.description,
      tags: parseTags(platformDraft.tags),
      category: platformDraft.category.trim(),
      ...(coverId && { coverId }),
    }
  }

  async function applyOne(platform: Platform) {
    if (!draft.title.trim()) {
      setApplyError('Введите название стрима')
      return
    }
    setApplyBusy(platform)
    setApplyError('')
    setApplyNote('')
    try {
      const body = await payloadFor(platform)
      const response = await streamingApi.updateActiveStream(platform, body)
      setCurrent((previous) => ({ ...previous, [platform]: response.platform }))
      setApplyNote(`${platforms[platform]}: обновлено`)
    } catch (error) {
      setApplyError(errorMessage(error))
    } finally {
      setApplyBusy(null)
    }
  }

  async function applyAll() {
    if (!draft.title.trim()) {
      setApplyError('Введите название стрима')
      return
    }
    setApplyBusy('all')
    setApplyError('')
    setApplyNote('')
    try {
      const coverId = draft.coverDataUrl
        ? await dataUrlToCoverId(draft.coverDataUrl)
        : undefined
      const connected = platformIds.filter((platform) => current[platform]?.connected)
      const destinations = connected.length ? connected : platformIds
      const response = await streamingApi.updateActiveStreams({
        title: draft.title.trim(),
        description: draft.description,
        tags: [],
        category: '',
        ...(coverId && { coverId }),
        destinations,
        platforms: Object.fromEntries(
          destinations.map((platform) => [
            platform,
            {
              tags: parseTags(draft.platforms[platform].tags),
              category: draft.platforms[platform].category.trim(),
            },
          ]),
        ),
      })
      const next: Partial<Record<Platform, ActiveStreamDetails>> = {}
      for (const entry of response.platforms) next[entry.platform] = entry
      setCurrent(next)
      const summary = destinations
        .map((platform) => {
          const result = response.results[platform]
          if (!result) return `${platforms[platform]}: нет ответа`
          return result.ok
            ? `${platforms[platform]}: ок`
            : `${platforms[platform]}: ${result.error || 'ошибка'}`
        })
        .join('; ')
      setApplyNote(summary)
      if (destinations.some((platform) => response.results[platform] && !response.results[platform]?.ok))
        setApplyError('Часть площадок не обновилась')
    } catch (error) {
      setApplyError(errorMessage(error))
    } finally {
      setApplyBusy(null)
    }
  }

  const active = current[tab]
  const busy = Boolean(applyBusy) || syncBusy

  return (
    <main className="stream">
      <header className="stream-header">
        <div>
          <p className="stream-eyebrow">Внешние эфиры (Restream и др.)</p>
          <h1>Активные стримы</h1>
        </div>
        <div className="stream-actions">
          <Link to="/stream">К панели трансляции</Link>
          <button type="button" className="stream-primary" disabled={busy} onClick={() => void sync()}>
            {syncBusy ? 'Синхронизация…' : 'Синхронизировать'}
          </button>
        </div>
      </header>

      {syncError && <p className="stream-error" role="alert">{syncError}</p>}

      <div className="stream-active-layout">
        <section className="stream-panel" aria-labelledby="active-current">
          <h2 id="active-current">Текущее состояние</h2>
          <p className="stream-note">Снимок с площадок после синхронизации. Форма ниже его не меняет.</p>
          <div className="stream-active-tabs" role="tablist" aria-label="Площадки">
            {platformIds.map((platform) => (
              <button
                key={platform}
                type="button"
                role="tab"
                aria-selected={tab === platform}
                className={tab === platform ? 'stream-primary' : undefined}
                onClick={() => setTab(platform)}
              >
                {platforms[platform]}
                {current[platform]?.live ? ' · live' : ''}
              </button>
            ))}
          </div>
          <CurrentCard platform={tab} details={active} />
        </section>

        <section className="stream-panel" aria-labelledby="active-new">
          <h2 id="active-new">Новое состояние</h2>
          <p className="stream-note">
            Черновик в localStorage. Без OAuth правьте эфир вручную по ссылкам площадки:
          </p>
          <ManageLinks platform={tab} details={active} />

          <div className="stream-settings">
            <label className="stream-field">
              Название
              <input
                required
                value={draft.title}
                onChange={(event) => updateCommon('title', event.target.value)}
              />
            </label>
            <label className="stream-field">
              Описание
              <textarea
                rows={4}
                value={draft.description}
                onChange={(event) => updateCommon('description', event.target.value)}
              />
            </label>
            {!active?.supports.description && active?.connected && (
              <p className="stream-note">
                {platforms[tab]} не принимает описание через API — поле общее, применится только там, где поддерживается.
              </p>
            )}

            <div className="stream-active-tabs" role="tablist" aria-label="Поля площадки">
              {platformIds.map((platform) => (
                <button
                  key={platform}
                  type="button"
                  role="tab"
                  aria-selected={tab === platform}
                  className={tab === platform ? 'stream-primary' : undefined}
                  onClick={() => setTab(platform)}
                >
                  {platforms[platform]}
                </button>
              ))}
            </div>

            {(tab === 'youtube' || tab === 'twitch') && (
              <label className="stream-field">
                Теги (через запятую)
                <input
                  value={draft.platforms[tab].tags}
                  onChange={(event) => updatePlatform(tab, 'tags', event.target.value)}
                />
              </label>
            )}

            <CategoryPicker
              platform={tab}
              value={draft.platforms[tab].category}
              label={draft.platforms[tab].categoryName}
              disabled={busy}
              onChange={(categoryId, categoryName) =>
                updateCategory(tab, categoryId, categoryName)
              }
            />

            {tab === 'youtube' && (
              <div className="stream-cover">
                <label className="stream-field">
                  Обложка
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    disabled={busy}
                    onChange={(event) => void onCover(event)}
                  />
                </label>
                <p className="stream-note">PNG или JPEG, до 2 МБ. Сохраняется в localStorage.</p>
                {coverError && <p className="stream-error" role="alert">{coverError}</p>}
                {draft.coverDataUrl && (
                  <div className="stream-cover-preview">
                    <img alt="Новая обложка" src={draft.coverDataUrl} />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setDraft((previous) => ({ ...previous, coverDataUrl: '' }))}
                    >
                      Убрать обложку
                    </button>
                  </div>
                )}
              </div>
            )}
            {tab !== 'youtube' && (
              <p className="stream-note">Обложка через API доступна только для YouTube.</p>
            )}

            <div className="stream-actions">
              <button
                type="button"
                className="stream-primary"
                disabled={busy}
                onClick={() => void applyOne(tab)}
              >
                {applyBusy === tab ? 'Применяем…' : `Применить · ${platforms[tab]}`}
              </button>
            </div>
          </div>

          <div className="stream-actions">
            <button type="button" disabled={busy} onClick={() => void applyAll()}>
              {applyBusy === 'all' ? 'Применяем ко всем…' : 'Применить ко всем'}
            </button>
          </div>
          {applyNote && <p className="stream-note" role="status">{applyNote}</p>}
          {applyError && <p className="stream-error" role="alert">{applyError}</p>}
        </section>
      </div>
    </main>
  )
}
