import { useEffect, useMemo, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { errorMessage } from '../streaming/api'
import { useStreamResource } from '../streaming/useStreamResource'
import TankPreview from './TankPreview'
import './Stream.css'
import './Decals.css'

type DecalItem = {
  id: string
  name: string
  image: string
  carrierTexture: string
  hasImage: boolean
  previewUrl: string | null
  applied: boolean
}

type HangarSlot = {
  slotId: number
  part: string
  tags: string[]
}

type HangarVehicle = {
  nation: string
  tag: string
  name: string
  level?: number
  slots: HangarSlot[]
}

type Placement = {
  decalId: string
  slotId: number
}

type DecalsStatus = {
  enabled: boolean
  gameDir: string
  gameExists: boolean
  version: string | null
  versionError?: string
  imagesDir: string
  canCreate: boolean
  note: string
  decals: DecalItem[]
  vehicles: Record<string, Placement[]>
  hangar: {
    current: { nation: string; tag: string; name: string; level?: number } | null
    vehicles: HangarVehicle[]
    updatedAt: string | null
    live: boolean
  }
}

const partLabels: Record<string, string> = {
  chassis: 'шасси',
  hull: 'корпус',
  turret: 'башня',
  gun: 'орудие',
}

const loadStatus = async (signal: AbortSignal) => {
  const response = await fetch('/api/game/decals', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Не удалось получить статус декалей')
  return response.json() as Promise<DecalsStatus>
}

function vehicleKey(vehicle: { nation: string; tag: string }) {
  return `${vehicle.nation}:${vehicle.tag}`
}

function slotLabel(slot: HangarSlot) {
  const tags = slot.tags
    .filter(
      (tag) =>
        ['front', 'left', 'right', 'safe'].includes(tag) ||
        tag.startsWith('formfactor_') ||
        tag.startsWith('direction_'),
    )
    .join(' · ')
  return `${partLabels[slot.part] || slot.part}${tags ? ` · ${tags}` : ''} · ${slot.slotId}`
}

export default function Decals({ hangar = false }: { hangar?: boolean }) {
  const { data, error, refresh } = useStreamResource(loadStatus, 1500)
  const [busy, setBusy] = useState('')
  const [actionError, setActionError] = useState('')
  const [newName, setNewName] = useState('')
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [names, setNames] = useState<Record<string, string>>({})
  const [selectedKey, setSelectedKey] = useState('')
  const [selectedSlot, setSelectedSlot] = useState<number | null>(null)
  const [editorDecal, setEditorDecal] = useState('')
  const [slotFilter, setSlotFilter] = useState<'all' | 'square' | 'rect'>(
    'square',
  )

  useEffect(() => {
    if (!hangar) return
    const previousTitle = document.title
    document.title = 'Декали'
    document.body.classList.add('decals-embedded')
    return () => {
      document.title = previousTitle
      document.body.classList.remove('decals-embedded')
    }
  }, [hangar])

  const hangarVehicles = data?.hangar.vehicles ?? []
  const selected =
    hangarVehicles.find((item) => vehicleKey(item) === selectedKey) ??
    hangarVehicles.find(
      (item) =>
        data?.hangar.current &&
        item.nation === data.hangar.current.nation &&
        item.tag === data.hangar.current.tag,
    ) ??
    hangarVehicles[0] ??
    null
  const listedVehicles = selected
    ? [
        selected,
        ...hangarVehicles.filter(
          (item) => vehicleKey(item) !== vehicleKey(selected),
        ),
      ]
    : hangarVehicles
  const selectedPlacements = selected
    ? (data?.vehicles[vehicleKey(selected)] ?? [])
    : []
  const previewKey = selectedPlacements
    .map((item) => `${item.decalId}:${item.slotId}`)
    .join('|')
  const previewMarks = useMemo(
    () =>
      selectedPlacements.map((placement) => {
        const decal = data?.decals.find((item) => item.id === placement.decalId)
        return {
          slotId: placement.slotId,
          previewUrl: decal?.previewUrl?.split('?')[0] ?? null,
          name: decal?.name || placement.decalId,
        }
      }),
    // Ключ держит сцену, пока установки и картинки не изменились.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [previewKey, data?.decals.map((item) => `${item.id}:${item.hasImage}`).join('|')],
  )

  async function parseError(response: Response, fallback: string) {
    const payload = (await response.json().catch(() => null)) as {
      message?: string
    } | null
    throw new Error(payload?.message || fallback)
  }

  async function createDecal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = newName.trim()
    if (!name) {
      setActionError('Укажите имя декали')
      return
    }
    setBusy('create')
    setActionError('')
    try {
      const response = await fetch('/api/game/decals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      if (!response.ok) await parseError(response, 'Не удалось создать декаль')
      setNewName('')
      await refresh()
    } catch (createError) {
      setActionError(errorMessage(createError))
    } finally {
      setBusy('')
    }
  }

  async function rename(decal: DecalItem) {
    const name = (names[decal.id] ?? decal.name).trim()
    if (!name || name === decal.name) return
    setBusy(decal.id)
    setActionError('')
    try {
      const response = await fetch(`/api/game/decals/${decal.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      if (!response.ok) await parseError(response, 'Не удалось переименовать декаль')
      await refresh()
    } catch (renameError) {
      setActionError(errorMessage(renameError))
    } finally {
      setBusy('')
    }
  }

  async function upload(decal: DecalItem, event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    setBusy(decal.id)
    setActionError('')
    try {
      const body = new FormData()
      body.set('file', file)
      const response = await fetch(`/api/game/decals/${decal.id}/image`, {
        method: 'POST',
        body,
      })
      if (!response.ok) await parseError(response, 'Не удалось сохранить декаль')
      await refresh()
    } catch (uploadError) {
      setActionError(errorMessage(uploadError))
    } finally {
      setBusy('')
    }
  }

  async function uploadUrl(decal: DecalItem, event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const url = urls[decal.id]?.trim() ?? ''
    if (!url) {
      setActionError('Вставьте ссылку на изображение')
      return
    }
    setBusy(decal.id)
    setActionError('')
    try {
      const response = await fetch(`/api/game/decals/${decal.id}/url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      })
      if (!response.ok) await parseError(response, 'Не удалось сохранить по ссылке')
      setUrls((previous) => ({ ...previous, [decal.id]: '' }))
      await refresh()
    } catch (uploadError) {
      setActionError(errorMessage(uploadError))
    } finally {
      setBusy('')
    }
  }

  async function removeDecal(decal: DecalItem) {
    setBusy(decal.id)
    setActionError('')
    try {
      const response = await fetch(`/api/game/decals/${decal.id}`, {
        method: 'DELETE',
      })
      if (!response.ok) throw new Error('Не удалось удалить декаль')
      await refresh()
    } catch (removeError) {
      setActionError(errorMessage(removeError))
    } finally {
      setBusy('')
    }
  }

  async function savePlacements(vehicle: HangarVehicle, placements: Placement[]) {
    setBusy(vehicleKey(vehicle))
    setActionError('')
    try {
      const response = await fetch(
        `/api/game/decals/vehicles/${encodeURIComponent(vehicle.nation)}/${encodeURIComponent(vehicle.tag)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ placements }),
        },
      )
      if (!response.ok) await parseError(response, 'Не удалось сохранить установки')
      await refresh()
      return true
    } catch (saveError) {
      setActionError(errorMessage(saveError))
      return false
    } finally {
      setBusy('')
    }
  }

  function closeSlotEditor() {
    setSelectedSlot(null)
    setEditorDecal('')
  }

  function openSlotEditor(slotId: number) {
    const current = selectedPlacements.find((item) => item.slotId === slotId)
    setSelectedSlot(slotId)
    setEditorDecal(current?.decalId ?? '')
    setActionError('')
  }

  async function saveSlotEditor() {
    if (!selected || selectedSlot == null || !editorDecal) return
    const saved = await savePlacements(selected, [
      ...selectedPlacements.filter((item) => item.slotId !== selectedSlot),
      { decalId: editorDecal, slotId: selectedSlot },
    ])
    if (saved) closeSlotEditor()
  }

  async function clearSlotEditor() {
    if (!selected || selectedSlot == null) return
    const saved = await savePlacements(
      selected,
      selectedPlacements.filter((item) => item.slotId !== selectedSlot),
    )
    if (saved) closeSlotEditor()
  }

  return (
    <main className={hangar ? 'stream decals decals-hangar' : 'stream decals'}>
      <header className="stream-header">
        <div>
          <p className="stream-eyebrow">{hangar ? 'Ангар' : 'Панель управления'}</p>
          <h1>Декали</h1>
        </div>
        {!hangar && <Link to="/stream">К трансляции</Link>}
      </header>

      {!hangar && (
      <section className="stream-panel" aria-labelledby="decals-help">
        <h2 id="decals-help">Как это работает</h2>
        {error && (
          <p className="stream-error" role="alert">
            {error}
          </p>
        )}
        {actionError && (
          <p className="stream-error" role="alert">
            {actionError}
          </p>
        )}
        <p className="stream-note">{data?.note}</p>
        <p className="stream-note">
          Клиент: {data?.gameDir || '…'}
          {data?.version ? ` · версия ${data.version}` : ''}
          {data?.gameExists === false ? ' · не найден' : ''}
        </p>
        {data?.versionError && (
          <p className="stream-error" role="alert">
            {data.versionError}
          </p>
        )}
        {data?.imagesDir && (
          <p className="stream-note">Картинки: {data.imagesDir}</p>
        )}
        <p className="stream-note">
          {data?.hangar.live
            ? 'Клиент в ангаре, список танков обновляется. Место декали выбирается на модели танка.'
            : 'Запустите клиент и зайдите в ангар, чтобы увидеть танки и слоты.'}
        </p>
      </section>
      )}

      {!hangar && (
      <section className="stream-panel" aria-labelledby="decals-library">
        <h2 id="decals-library">Библиотека декалей</h2>
        <form className="decals-create" onSubmit={(event) => void createDecal(event)}>
          <label className="stream-field">
            Новая декаль
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Например, аватар стрима"
              disabled={Boolean(busy) || data?.canCreate === false}
            />
          </label>
          <button type="submit" disabled={Boolean(busy) || data?.canCreate === false}>
            Создать
          </button>
        </form>
        {data?.canCreate === false && (
          <p className="stream-note">Свободных носителей для новой декали больше нет.</p>
        )}
        <ul className="decals-list">
          {data?.decals.map((decal) => (
            <li key={decal.id} className="decals-item">
              <div className="decals-copy">
                <strong>{decal.name}</strong>
                <span className="stream-note">{decal.id}</span>
                <span className="stream-note">
                  {decal.hasImage
                    ? decal.applied
                      ? 'Картинка записана в res_mods'
                      : 'Файл есть, но в res_mods ещё не применён'
                    : 'Картинки нет'}
                </span>
              </div>
              <div className="decals-pick">
                {decal.previewUrl ? (
                  <img
                    className="decals-thumb"
                    alt={`Декаль ${decal.name}`}
                    src={decal.previewUrl}
                  />
                ) : (
                  <div className="decals-thumb decals-empty">Нет картинки</div>
                )}
              </div>
              <div className="decals-actions">
                <label className="stream-field">
                  Имя
                  <input
                    value={names[decal.id] ?? decal.name}
                    disabled={Boolean(busy)}
                    onChange={(event) =>
                      setNames((previous) => ({
                        ...previous,
                        [decal.id]: event.target.value,
                      }))
                    }
                    onBlur={() => void rename(decal)}
                  />
                </label>
                <label className="stream-field">
                  {decal.hasImage ? 'Заменить картинку' : 'Загрузить картинку'}
                  <input
                    type="file"
                    accept="image/*,.webp,.gif,.bmp,.tif,.tiff,.avif,.svg"
                    disabled={Boolean(busy)}
                    onChange={(event) => void upload(decal, event)}
                  />
                </label>
                <form
                  className="decals-url"
                  onSubmit={(event) => void uploadUrl(decal, event)}
                >
                  <label className="stream-field">
                    Ссылка
                    <input
                      type="url"
                      inputMode="url"
                      placeholder="https://…"
                      value={urls[decal.id] ?? ''}
                      disabled={Boolean(busy)}
                      onChange={(event) =>
                        setUrls((previous) => ({
                          ...previous,
                          [decal.id]: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <button type="submit" disabled={Boolean(busy)}>
                    По ссылке
                  </button>
                </form>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void removeDecal(decal)}
                >
                  Удалить
                </button>
                {busy === decal.id && (
                  <p className="stream-note" role="status">
                    Сохраняем…
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
      )}

      <section className="stream-panel" aria-labelledby="decals-hangar">
        <h2 id="decals-hangar">Установка на танк</h2>
        {hangar && error && (
          <p className="stream-error" role="alert">
            {error}
          </p>
        )}
        {hangar && actionError && selectedSlot == null && (
          <p className="stream-error" role="alert">
            {actionError}
          </p>
        )}
        <p className="stream-note">
          {hangar
            ? 'Нажмите место на модели и выберите декаль. Сохранение сразу применяется к танку в ангаре.'
            : 'Чтобы увидеть результат, выбранный танк должен стоять в ангаре.'}
        </p>
        {!hangarVehicles.length && (
          <p className="stream-note">Список ангара пока пуст.</p>
        )}
        <div className="decals-layout">
          <ul className="decals-vehicles">
            {listedVehicles.map((vehicle) => {
              const key = vehicleKey(vehicle)
              const current =
                data?.hangar.current?.nation === vehicle.nation &&
                data?.hangar.current?.tag === vehicle.tag
              const count = data?.vehicles[key]?.length ?? 0
              return (
                <li key={key}>
                  <button
                    type="button"
                    className={
                      selected && vehicleKey(selected) === key
                        ? 'decals-vehicle is-selected'
                        : 'decals-vehicle'
                    }
                    onClick={() => {
                      setSelectedKey(key)
                      closeSlotEditor()
                    }}
                  >
                    <strong>
                      {vehicle.name}
                      {vehicle.level ? ` · ${vehicle.level} ур.` : ''}
                    </strong>
                    <span className="stream-note">
                      {vehicle.nation}:{vehicle.tag}
                      {current ? ' · сейчас в ангаре' : ''}
                      {count ? ` · установок: ${count}` : ''}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          {selected && (
            <div className="decals-assign">
              <h3>
                {selected.name}
                {selected.level ? ` · ${selected.level} ур.` : ''}
              </h3>
              {selectedPlacements.length ? (
                <ul className="decals-placements">
                  {selectedPlacements.map((placement) => {
                    const decal = data?.decals.find((item) => item.id === placement.decalId)
                    const slot = selected.slots.find((item) => item.slotId === placement.slotId)
                    return (
                      <li key={`${placement.decalId}-${placement.slotId}`}>
                        <span>
                          {decal?.name || placement.decalId} →{' '}
                          {slot ? slotLabel(slot) : `слот ${placement.slotId}`}
                        </span>
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            void savePlacements(
                              selected,
                              selectedPlacements.filter(
                                (item) => item.slotId !== placement.slotId,
                              ),
                            )
                          }
                        >
                          Снять
                        </button>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="stream-note">На этом танке пока нет наших декалей.</p>
              )}
              <p className="stream-note">
                Нажмите место на модели, чтобы выбрать или снять декаль.
              </p>
              <div className="decals-filters">
                {(
                  [
                    ['all', 'Все места'],
                    ['square', 'Квадрат'],
                    ['rect', 'Полоса'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={slotFilter === value ? 'is-selected' : ''}
                    onClick={() => setSlotFilter(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <TankPreview
                nation={selected.nation}
                tag={selected.tag}
                placements={previewMarks}
                selectedSlot={selectedSlot}
                filter={slotFilter}
                onPick={openSlotEditor}
              />
            </div>
          )}
        </div>
      </section>
      {selected && selectedSlot != null && (
        <div
          className="decals-dialog-backdrop"
          onClick={closeSlotEditor}
          onKeyDown={(event) => {
            if (event.key === 'Escape') closeSlotEditor()
          }}
        >
          <div
            className="decals-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="decals-slot-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="decals-slot-title">Слот декали</h2>
            <p className="stream-note">
              {(() => {
                const slot = selected.slots.find((item) => item.slotId === selectedSlot)
                return slot ? slotLabel(slot) : `слот ${selectedSlot}`
              })()}
            </p>
            {selectedPlacements.find((item) => item.slotId === selectedSlot) && (
              <p className="stream-note">
                Сейчас:{' '}
                {data?.decals.find(
                  (item) =>
                    item.id ===
                    selectedPlacements.find((row) => row.slotId === selectedSlot)
                      ?.decalId,
                )?.name || 'декаль'}
              </p>
            )}
            <div className="stream-field">
              Декаль
              <div className="decals-choice" role="listbox" aria-label="Декаль">
                {(data?.decals ?? [])
                  .filter(
                    (decal) =>
                      decal.hasImage ||
                      decal.id === editorDecal ||
                      selectedPlacements.some(
                        (item) =>
                          item.slotId === selectedSlot && item.decalId === decal.id,
                      ),
                  )
                  .map((decal) => (
                    <button
                      key={decal.id}
                      type="button"
                      role="option"
                      aria-selected={editorDecal === decal.id}
                      className={editorDecal === decal.id ? 'is-selected' : undefined}
                      disabled={Boolean(busy)}
                      onClick={() => setEditorDecal(decal.id)}
                    >
                      {decal.name}
                    </button>
                  ))}
              </div>
            </div>
            {data?.decals.find((item) => item.id === editorDecal)?.previewUrl && (
              <img
                className="decals-dialog-preview"
                alt=""
                src={
                  data.decals.find((item) => item.id === editorDecal)?.previewUrl ??
                  undefined
                }
              />
            )}
            {!(data?.decals ?? []).some((decal) => decal.hasImage) && (
              <p className="stream-note">
                Сначала создайте декаль и загрузите картинку в библиотеке.
              </p>
            )}
            <div className="decals-dialog-actions">
              <button
                type="button"
                className="stream-primary"
                disabled={Boolean(busy) || !editorDecal}
                onClick={() => void saveSlotEditor()}
              >
                Сохранить
              </button>
              {selectedPlacements.some((item) => item.slotId === selectedSlot) && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void clearSlotEditor()}
                >
                  Снять декаль
                </button>
              )}
              <button type="button" disabled={Boolean(busy)} onClick={closeSlotEditor}>
                Отмена
              </button>
            </div>
            {busy === vehicleKey(selected) && (
              <p className="stream-note" role="status">
                Сохраняем…
              </p>
            )}
            {actionError && (
              <p className="stream-error" role="alert">
                {actionError}
              </p>
            )}
          </div>
        </div>
      )}
    </main>
  )
}
