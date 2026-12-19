import { useEffect, useId, useState } from 'react'
import { errorMessage, streamingApi } from './api'
import type { CategoryOption, Platform } from './api'

type Props = {
  platform: Platform
  value: string
  label: string
  disabled?: boolean
  onChange: (categoryId: string, categoryName: string) => void
}

export default function CategoryPicker({
  platform,
  value,
  label,
  disabled,
  onChange,
}: Props) {
  const listId = useId()
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<CategoryOption[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const searchable = platform !== 'youtube'

  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(() => {
      setBusy(true)
      setError('')
      void streamingApi
        .listCategories(platform, searchable ? query : '')
        .then((response) => {
          if (cancelled) return
          setOptions(response.categories)
        })
        .catch((err: unknown) => {
          if (cancelled) return
          setOptions([])
          setError(errorMessage(err))
        })
        .finally(() => {
          if (!cancelled) setBusy(false)
        })
    }, searchable ? 250 : 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [platform, query, searchable])

  useEffect(() => {
    setQuery('')
    setOptions([])
    setError('')
    setOpen(false)
  }, [platform])

  if (!searchable) {
    return (
      <label className="stream-field">
        Категория
        <select
          value={value}
          disabled={disabled || busy}
          onChange={(event) => {
            const id = event.target.value
            const match = options.find((item) => item.id === id)
            onChange(id, match?.name ?? '')
          }}
        >
          <option value="">Без смены категории</option>
          {options.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        {busy && <span className="stream-note">Загружаем категории…</span>}
        {error && <span className="stream-error" role="alert">{error}</span>}
      </label>
    )
  }

  const selectedLabel =
    label || options.find((item) => item.id === value)?.name || value

  return (
    <div className="stream-field stream-category-picker">
      <span id={listId}>Категория</span>
      {value && (
        <div className="stream-actions">
          <span className="stream-badge" data-state="ready">{selectedLabel}</span>
          <button type="button" disabled={disabled} onClick={() => onChange('', '')}>
            Сбросить
          </button>
        </div>
      )}
      <input
        role="combobox"
        aria-expanded={open}
        aria-controls={`${listId}-list`}
        aria-labelledby={listId}
        placeholder="Начните вводить название…"
        value={query}
        disabled={disabled}
        onChange={(event) => {
          setQuery(event.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setTimeout(() => setOpen(false), 150)
        }}
      />
      {busy && <p className="stream-note">Ищем категории…</p>}
      {error && <p className="stream-error" role="alert">{error}</p>}
      {open && options.length > 0 && (
        <ul id={`${listId}-list`} className="stream-category-list" role="listbox">
          {options.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                role="option"
                aria-selected={item.id === value}
                disabled={disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onChange(item.id, item.name)
                  setQuery('')
                  setOpen(false)
                }}
              >
                {item.name}
                {item.type ? ` · ${item.type}` : ''}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && !busy && !error && options.length === 0 && (
        <p className="stream-note">
          {query.trim() ? 'Ничего не найдено' : 'Введите название или выберите из топа'}
        </p>
      )}
    </div>
  )
}
