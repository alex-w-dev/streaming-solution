import { useState } from 'react'
import type { FormEvent, SyntheticEvent } from 'react'
import { errorMessage, platforms, streamingApi } from './api'
import type { ConnectionValues, Connections, Platform } from './api'

const connectionFields = [
  { name: 'url', label: 'RTMP URL' },
  { name: 'key', label: 'Ключ трансляции' },
  { name: 'verticalUrl', label: 'RTMP URL (вертикальный эфир)' },
  { name: 'verticalKey', label: 'Ключ (вертикальный эфир)' },
  { name: 'videoId', label: 'ID видео' },
] as const

type FieldName = (typeof connectionFields)[number]['name']
type FieldValues = Record<FieldName, string>

const emptyFields: FieldValues = {
  url: '',
  key: '',
  verticalUrl: '',
  verticalKey: '',
  videoId: '',
}

type Props = {
  platform: Platform
  connections?: Connections
  refresh: () => Promise<void>
}

function fieldsFromValues(values: ConnectionValues): FieldValues {
  return {
    url: values.url ?? '',
    key: values.key ?? '',
    verticalUrl: values.verticalUrl ?? '',
    verticalKey: values.verticalKey ?? '',
    videoId: values.videoId ?? '',
  }
}

export default function ConnectionForm({ platform, connections, refresh }: Props) {
  const [saving, setSaving] = useState(false)
  const [showKeys, setShowKeys] = useState(false)
  const [fields, setFields] = useState<FieldValues>(emptyFields)
  const [loaded, setLoaded] = useState<FieldValues>(emptyFields)
  const [result, setResult] = useState<{ error: boolean; message: string }>()
  const connection = connections?.destinations[platform]
  const visibleFields = connectionFields.filter(({ name }) => platform === 'youtube' || name === 'url' || name === 'key')
  const savedMarks = visibleFields.map(({ name, label }) => ({
    name,
    label,
    saved: Boolean(connection?.saved?.[name]),
  }))
  const anySaved = savedMarks.some((item) => item.saved)

  async function loadSavedValues() {
    setSaving(true)
    setResult(undefined)
    try {
      const next = fieldsFromValues(await streamingApi.connectionValues(platform))
      setFields(next)
      setLoaded(next)
    } catch (error) {
      setResult({ error: true, message: errorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  function toggleManual(event: SyntheticEvent<HTMLDetailsElement>) {
    if (event.currentTarget.open) void loadSavedValues()
    else {
      setFields(emptyFields)
      setLoaded(emptyFields)
      setShowKeys(false)
    }
  }

  async function sync() {
    setSaving(true)
    setResult(undefined)
    try {
      await streamingApi.syncConnection(platform)
      setResult({
        error: false,
        message: platform === 'youtube'
          ? 'Основной и вертикальный ключи сохранены на сервере'
          : 'Адрес и ключ сохранены на сервере',
      })
      await refresh()
    } catch (error) {
      setResult({ error: true, message: errorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function loginStudio() {
    setSaving(true)
    setResult(undefined)
    try {
      await streamingApi.loginYoutubeStudio()
      setResult({ error: false, message: 'Вход в YouTube Studio сохранён для канала панели' })
      await refresh()
    } catch (error) {
      setResult({ error: true, message: errorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function endBroadcasts() {
    if (!window.confirm('Завершить идущие эфиры и удалить незапущенные эфиры YouTube? Удалённый эфир нельзя восстановить.'))
      return
    setSaving(true)
    setResult(undefined)
    try {
      const response = await streamingApi.endYoutubeBroadcasts()
      const result = await response.json() as { completed: number; deleted: number; remaining: number }
      setResult({
        error: false,
        message: result.completed || result.deleted
          ? `Завершено эфиров: ${result.completed}. Удалено: ${result.deleted}.`
          : 'Незавершённых эфиров YouTube не было.',
      })
      await refresh()
    } catch (error) {
      setResult({ error: true, message: errorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = Object.fromEntries(connectionFields.flatMap(({ name }) => {
      const value = fields[name].trim()
      return value && value !== loaded[name] ? [[name, value]] : []
    }))
    if (!Object.keys(values).length) {
      setResult({ error: false, message: 'Сохранённые значения не менялись' })
      return
    }

    setSaving(true)
    setResult(undefined)
    try {
      await streamingApi.saveConnection({ platform, ...values })
      const next = fieldsFromValues(await streamingApi.connectionValues(platform))
      setFields(next)
      setLoaded(next)
      setResult({ error: false, message: 'Ручные значения сохранены на сервере' })
      await refresh()
    } catch (error) {
      const message = [values.key, values.verticalKey]
        .filter((value): value is string => typeof value === 'string' && Boolean(value))
        .sort((a, b) => b.length - a.length)
        .reduce((text, key) => text.replaceAll(key, '••••'), errorMessage(error))
      setResult({ error: true, message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <details className="stream-connection">
      <summary>
        <strong>{platforms[platform]}</strong>
        <span>
          {connection
            ? (
              <>
                {connection.configured ? 'Настроено' : 'Не настроено'}
                {' · '}
                <span className={connection.authorized ? 'stream-authorized' : undefined}>
                  {connection.authorized ? 'Вход выполнен' : 'Вход не выполнен'}
                </span>
              </>
            )
            : 'Нет данных о подключении'}
        </span>
      </summary>
      <div className="stream-connection-body">
        {connections?.oauth[platform] && (
          <a className="stream-oauth" href={streamingApi.oauthUrl(platform)}>
            {connection?.authorized ? 'Войти заново через' : 'Войти через'} {platforms[platform]}
          </a>
        )}
        {connections?.oauth[platform] && connection?.authorized && (
          <div className="stream-connection-save">
            <button type="button" disabled={saving} onClick={() => void sync()}>
              {saving ? 'Получаем…' : 'Получить адрес и ключ из аккаунта'}
            </button>
            {platform === 'youtube' && (
              <>
                <button type="button" disabled={saving} onClick={() => void loginStudio()}>
                  {saving ? 'Ждём вход…' : 'Войти в YouTube Studio'}
                </button>
                <button type="button" disabled={saving} onClick={() => void endBroadcasts()}>
                  Завершить старые эфиры
                </button>
              </>
            )}
          </div>
        )}
        <p className="stream-note">
          {anySaved
            ? 'Значения уже сохранены на сервере. Их создают вход, кнопки подключения и создание эфира, вручную менять не нужно.'
            : 'После входа и создания эфира значения сохранятся на сервере. Ручной ввод нужен только если кнопки не сработали.'}
        </p>
        {connection?.imported && (
          <p className="stream-note">Адрес и {platform === 'youtube' ? 'ключи основного и вертикального эфира' : 'ключ'} получены из аккаунта.</p>
        )}
        {platform === 'youtube' && (
          <p className="stream-note">Вертикальный ключ панель создаёт сама. Копировать ключи из YouTube Studio не нужно.</p>
        )}
        <ul className="stream-saved">
          {savedMarks.map(({ name, label, saved }) => (
            <li key={name} className={saved ? 'stream-saved-yes' : undefined}>
              {label}: {saved ? 'сохранён на сервере' : 'ещё нет'}
            </li>
          ))}
        </ul>
        <details className="stream-manual" onToggle={toggleManual}>
          <summary>Изменить вручную</summary>
          <form autoComplete="off" onSubmit={(event) => void save(event)}>
            <fieldset className="stream-form-grid" disabled={saving}>
              {visibleFields.map(({ name, label }) => (
                <label className="stream-field" key={name}>
                  {label}
                  <input
                    type={!showKeys && (name === 'key' || name === 'verticalKey') ? 'password' : 'text'}
                    name={name}
                    value={fields[name]}
                    onChange={(event) => setFields((current) => ({ ...current, [name]: event.target.value }))}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
              ))}
              <div className="stream-connection-save">
                <button type="button" onClick={() => setShowKeys((current) => !current)}>
                  {showKeys ? 'Скрыть ключи' : 'Показать ключи'}
                </button>
                <button type="submit">{saving ? 'Сохранение…' : 'Сохранить подключение'}</button>
              </div>
            </fieldset>
          </form>
        </details>
        {result && (
          <p className={result.error ? 'stream-error' : 'stream-note'} role={result.error ? 'alert' : 'status'}>
            {result.message}
          </p>
        )}
      </div>
    </details>
  )
}
