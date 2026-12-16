import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage } from './api'

export function useStreamResource<T>(load: (signal: AbortSignal) => Promise<T>, interval: number) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)

  const refresh = useCallback(async () => {
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    try {
      const result = await load(request.signal)
      if (!request.signal.aborted) {
        setData(result)
        setError('')
      }
    } catch (error) {
      if (!request.signal.aborted) setError(errorMessage(error))
    } finally {
      if (pending.current === request) pending.current = null
    }
  }, [load])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      if (!pending.current) void refresh()
    }, interval)
    return () => {
      window.clearInterval(timer)
      pending.current?.abort()
      pending.current = null
    }
  }, [interval, refresh])

  return { data, error, refresh }
}
