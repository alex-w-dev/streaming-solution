import { useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { errorMessage } from '../streaming/api'
import { useStreamResource } from '../streaming/useStreamResource'
import './Stream.css'
import './VehicleBackgrounds.css'

type VehicleStatus = {
  nation?: string
  tag?: string
  name?: string
  level?: number
  context?: 'hangar' | 'battle'
  imageUrl: string
  usingDefault: boolean
  obsUpdated: boolean
  error?: string
}

type VisitedVehicle = {
  nation: string
  tag: string
  name: string
  level?: number
  context?: 'hangar' | 'battle'
  lastSeen: string
  hasBackground: boolean
  fileName?: string
  imageUrl?: string
  current: boolean
}

type VehicleLibrary = {
  folder: string
  current: VehicleStatus
  vehicles: VisitedVehicle[]
}

const loadLibrary = async (signal: AbortSignal) => {
  const response = await fetch('/api/game/vehicles', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Не удалось получить список танков')
  return response.json() as Promise<VehicleLibrary>
}

function vehicleLabel(vehicle: Pick<VisitedVehicle, 'name' | 'tag' | 'level' | 'context'>) {
  return `${vehicle.name || vehicle.tag}${vehicle.level ? ` · ${vehicle.level} ур.` : ''}${
    vehicle.context ? ` · ${vehicle.context === 'battle' ? 'бой' : 'ангар'}` : ''
  }`
}

export default function VehicleBackgrounds() {
  const { data, error, refresh } = useStreamResource(loadLibrary, 1000)
  const [busyKey, setBusyKey] = useState('')
  const [actionError, setActionError] = useState('')
  const [urls, setUrls] = useState<Record<string, string>>({})

  async function upload(vehicle: VisitedVehicle, event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    const key = `${vehicle.nation}:${vehicle.tag}`
    setBusyKey(key)
    setActionError('')
    try {
      const body = new FormData()
      body.set('file', file)
      const response = await fetch(
        `/api/game/vehicles/${encodeURIComponent(vehicle.nation)}/${encodeURIComponent(vehicle.tag)}/background`,
        { method: 'POST', body },
      )
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null
        throw new Error(payload?.message || 'Не удалось сохранить фон')
      }
      await refresh()
    } catch (uploadError) {
      setActionError(errorMessage(uploadError))
    } finally {
      setBusyKey('')
    }
  }

  async function uploadUrl(vehicle: VisitedVehicle, event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const key = `${vehicle.nation}:${vehicle.tag}`
    const url = urls[key]?.trim() ?? ''
    if (!url) {
      setActionError('Вставьте ссылку на изображение')
      return
    }
    setBusyKey(key)
    setActionError('')
    try {
      const response = await fetch(
        `/api/game/vehicles/${encodeURIComponent(vehicle.nation)}/${encodeURIComponent(vehicle.tag)}/background-url`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
        },
      )
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null
        throw new Error(payload?.message || 'Не удалось сохранить фон по ссылке')
      }
      setUrls((previous) => ({ ...previous, [key]: '' }))
      await refresh()
    } catch (uploadError) {
      setActionError(errorMessage(uploadError))
    } finally {
      setBusyKey('')
    }
  }

  async function clear(vehicle: VisitedVehicle) {
    const key = `${vehicle.nation}:${vehicle.tag}`
    setBusyKey(key)
    setActionError('')
    try {
      const response = await fetch(
        `/api/game/vehicles/${encodeURIComponent(vehicle.nation)}/${encodeURIComponent(vehicle.tag)}/background`,
        { method: 'DELETE' },
      )
      if (!response.ok) throw new Error('Не удалось убрать фон')
      await refresh()
    } catch (clearError) {
      setActionError(errorMessage(clearError))
    } finally {
      setBusyKey('')
    }
  }

  const current = data?.current
  const currentVehicle = data?.vehicles.find((item) => item.current)

  return (
    <main className="stream backgrounds">
      <header className="stream-header">
        <div>
          <p className="stream-eyebrow">Панель управления</p>
          <h1>Фоны танков</h1>
        </div>
        <Link to="/stream">К трансляции</Link>
      </header>

      <section className="stream-panel" aria-labelledby="backgrounds-current">
        <h2 id="backgrounds-current">Сейчас в игре</h2>
        {error && <p className="stream-error" role="alert">{error}</p>}
        {current?.imageUrl && (
          <img
            className="backgrounds-preview"
            alt={current.usingDefault ? 'Фон интерьера по умолчанию' : current.name || 'Текущий танк'}
            src={current.imageUrl}
          />
        )}
        <p className="stream-note">
          {current?.name
            ? vehicleLabel({
                name: current.name,
                tag: current.tag || current.name,
                level: current.level,
                context: current.context,
              })
            : 'Моды ещё не прислали танк. Показан фон по умолчанию.'}
        </p>
        {current?.usingDefault && current.name && (
          <p className="stream-note">Для этого танка нет своего фона, стоит картинка по умолчанию.</p>
        )}
        {current?.obsUpdated
          ? <p className="stream-note">OBS показывает этот фон.</p>
          : <p className="stream-note">OBS ещё не подтвердил смену фона.</p>}
        {current?.error && <p className="stream-error" role="alert">{current.error}</p>}
        {currentVehicle && (
          <div className="backgrounds-actions">
            <label className="stream-field">
              Загрузить фон для текущего танка
              <input
                type="file"
                accept="image/*,.webp,.gif,.bmp,.tif,.tiff,.avif,.svg"
                disabled={Boolean(busyKey)}
                onChange={(event) => void upload(currentVehicle, event)}
              />
            </label>
            <form className="backgrounds-url" onSubmit={(event) => void uploadUrl(currentVehicle, event)}>
              <label className="stream-field">
                Или вставьте ссылку на изображение
                <input
                  type="url"
                  inputMode="url"
                  placeholder="https://example.com/tank.webp"
                  value={urls[`${currentVehicle.nation}:${currentVehicle.tag}`] ?? ''}
                  disabled={Boolean(busyKey)}
                  onChange={(event) => {
                    const key = `${currentVehicle.nation}:${currentVehicle.tag}`
                    setUrls((previous) => ({ ...previous, [key]: event.target.value }))
                  }}
                />
              </label>
              <button type="submit" disabled={Boolean(busyKey)}>Загрузить по ссылке</button>
            </form>
            {currentVehicle.hasBackground && (
              <button type="button" disabled={Boolean(busyKey)} onClick={() => void clear(currentVehicle)}>
                Убрать фон
              </button>
            )}
          </div>
        )}
      </section>

      <section className="stream-panel" aria-labelledby="backgrounds-list">
        <h2 id="backgrounds-list">Посещённые и заменённые танки</h2>
        <p className="stream-note">
          Список собирается из танков, которые уже выбирались в игре, и из файлов в локальной папке.
          Имя файла: нация-тег, например <code>ussr-R04_T-34.jpg</code>. Можно выбрать файл или вставить ссылку.
          JPEG, PNG, WebP, GIF, BMP, TIFF, AVIF и другие форматы сервер сам переведёт в PNG или JPEG, до 20 МБ.
        </p>
        {data?.folder && <p className="stream-note">Папка: {data.folder}</p>}
        {actionError && <p className="stream-error" role="alert">{actionError}</p>}
        {!data?.vehicles.length && (
          <p className="stream-note">Выберите танк в игре — он появится здесь, и для него можно загрузить фон.</p>
        )}
        <ul className="backgrounds-list">
          {data?.vehicles.map((vehicle) => {
            const key = `${vehicle.nation}:${vehicle.tag}`
            return (
              <li key={key} className="backgrounds-item" data-current={vehicle.current || undefined}>
                <div className="backgrounds-copy">
                  <strong>{vehicleLabel(vehicle)}</strong>
                  <span className="stream-note">{`${vehicle.nation}:${vehicle.tag}`}</span>
                  {vehicle.current && <span className="stream-badge" data-state="live">Сейчас</span>}
                  <span className="stream-note">
                    {vehicle.hasBackground
                      ? `Свой фон: ${vehicle.fileName}`
                      : 'Своего фона нет, в OBS будет фон по умолчанию'}
                  </span>
                </div>
                {vehicle.imageUrl
                  ? <img className="backgrounds-thumb" alt={`Фон ${vehicle.name}`} src={vehicle.imageUrl} />
                  : <div className="backgrounds-thumb backgrounds-empty">Нет фона</div>}
                <div className="backgrounds-actions">
                  <label className="stream-field">
                    {vehicle.hasBackground ? 'Заменить' : 'Загрузить'}
                    <input
                      type="file"
                      accept="image/*,.webp,.gif,.bmp,.tif,.tiff,.avif,.svg"
                      disabled={Boolean(busyKey)}
                      onChange={(event) => void upload(vehicle, event)}
                    />
                  </label>
                  <form className="backgrounds-url" onSubmit={(event) => void uploadUrl(vehicle, event)}>
                    <label className="stream-field">
                      Ссылка
                      <input
                        type="url"
                        inputMode="url"
                        placeholder="https://…"
                        value={urls[key] ?? ''}
                        disabled={Boolean(busyKey)}
                        onChange={(event) => setUrls((previous) => ({ ...previous, [key]: event.target.value }))}
                      />
                    </label>
                    <button type="submit" disabled={Boolean(busyKey)}>По ссылке</button>
                  </form>
                  {vehicle.hasBackground && (
                    <button type="button" disabled={Boolean(busyKey)} onClick={() => void clear(vehicle)}>
                      Убрать
                    </button>
                  )}
                  {busyKey === key && <p className="stream-note" role="status">Сохраняем…</p>}
                </div>
              </li>
            )
          })}
        </ul>
      </section>
    </main>
  )
}
