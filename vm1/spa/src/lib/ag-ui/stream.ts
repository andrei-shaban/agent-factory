// vm1/spa/src/lib/ag-ui/stream.ts
/**
 * Контекст: подписка на событийный поток прогона (interfaces.md v0.3 §7, §18).
 *
 * Роль: единственный владелец живой ленты. Транспорт — нативный EventSource:
 * он сам ведёт заголовок Last-Event-ID при переподключении внутри сессии,
 * а при пересоздании подписки последний идентификатор передаётся запросом.
 * Кадры сворачиваются чистым редьюсером events.ts, дедуп — по идентификатору
 * кадра, поэтому реконнект не удваивает вывод.
 *
 * Ключевые ограничения:
 *  - шлюз отдаёт именованные события (event: RUN_STARTED и т.д.), поэтому
 *    onmessage не срабатывает: слушатели регистрируются на каждый канонический
 *    тип, иначе лента осталась бы пустой;
 *  - имя «error» пересекается со служебным событием EventSource: кадр с данными
 *    — это ошибка прогона от шлюза, без данных — обрыв соединения;
 *  - терминальный кадр закрывает подписку осознанно, а не по обрыву: повторные
 *    подключения к завершённому рану не создаются;
 *  - пересоздание подписки идёт с растущей задержкой и пределом, таймер и
 *    подписка снимаются при размонтировании и смене прогона;
 *  - отказ без сессии по SSE не читается: 401 обрабатывает REST-запрос деталей
 *    прогона в lib/api.ts, здесь только состояние соединения.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import {
  applyEvent,
  createInitialFeed,
  parseEvent,
  type AgUiEvent,
  type RunFeed,
} from './events'

export type StreamConnection = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed'

const EVENT_TYPES: AgUiEvent['type'][] = [
  'RUN_STARTED',
  'RUN_FINISHED',
  'RUN_ERROR',
  'STEP_STARTED',
  'STEP_FINISHED',
  'TEXT_MESSAGE_START',
  'TEXT_MESSAGE_CONTENT',
  'TEXT_MESSAGE_END',
  'TOOL_CALL_START',
  'TOOL_CALL_ARGS',
  'TOOL_CALL_END',
  'TOOL_CALL_RESULT',
  'STATE_SNAPSHOT',
  'STATE_DELTA',
  'MESSAGES_SNAPSHOT',
  'CUSTOM',
]

const TERMINAL_TYPES = new Set<string>(['RUN_FINISHED', 'RUN_ERROR'])
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 15000

function eventsUrl(runId: string, lastEventId: string | null): string {
  const base = `/api/runs/${encodeURIComponent(runId)}/events`
  return lastEventId ? `${base}?last_event_id=${encodeURIComponent(lastEventId)}` : base
}

export interface RunStream {
  feed: RunFeed
  connection: StreamConnection
  error: string | null
  reconnect: () => void
}

export function useRunStream(runId: string | null): RunStream {
  const feedRef = useRef<RunFeed>(createInitialFeed())
  const [feed, setFeed] = useState<RunFeed>(feedRef.current)
  const [connection, setConnection] = useState<StreamConnection>('idle')
  const [error, setError] = useState<string | null>(null)

  const sourceRef = useRef<EventSource | null>(null)
  const timerRef = useRef<number | null>(null)
  const attemptRef = useRef(0)
  const intentionalRef = useRef(false)
  const openRef = useRef<(lastEventId: string | null) => void>(() => undefined)

  const teardown = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (sourceRef.current) {
      sourceRef.current.close()
      sourceRef.current = null
    }
  }, [])

  const open = useCallback(
    (lastEventId: string | null) => {
      if (!runId) return
      teardown()
      intentionalRef.current = false
      setConnection(attemptRef.current === 0 ? 'connecting' : 'reconnecting')

      const source = new EventSource(eventsUrl(runId, lastEventId), { withCredentials: true })
      sourceRef.current = source

      source.onopen = () => {
        attemptRef.current = 0
        setError(null)
        setConnection('open')
      }

      const handleFrame = (raw: MessageEvent<string>) => {
        const event = parseEvent(raw.data)
        if (!event) return
        const next = applyEvent(feedRef.current, event, raw.lastEventId || undefined)
        if (next !== feedRef.current) {
          feedRef.current = next
          setFeed(next)
        }
        if (TERMINAL_TYPES.has(event.type)) {
          intentionalRef.current = true
          teardown()
          setConnection('closed')
        }
      }

      for (const type of EVENT_TYPES) {
        source.addEventListener(type, handleFrame as EventListener)
      }

      source.addEventListener('error', ((raw: Event) => {
        const frame = raw as MessageEvent<string>
        if (typeof frame.data === 'string' && frame.data.length > 0) {
          try {
            const payload: unknown = JSON.parse(frame.data)
            const message =
              payload && typeof payload === 'object' && 'message' in payload
                ? String((payload as { message: unknown }).message)
                : frame.data
            setError(message)
          } catch {
            setError(frame.data)
          }
          return
        }

        if (intentionalRef.current) return

        if (source.readyState === EventSource.CLOSED) {
          const attempt = attemptRef.current
          attemptRef.current = attempt + 1
          const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS)
          setConnection('reconnecting')
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null
            openRef.current(feedRef.current.lastEventId)
          }, delay)
        } else {
          setConnection('reconnecting')
        }
      }) as EventListener)
    },
    [runId, teardown],
  )

  useEffect(() => {
    openRef.current = open
  }, [open])

  useEffect(() => {
    feedRef.current = createInitialFeed()
    setFeed(feedRef.current)
    attemptRef.current = 0
    setError(null)

    if (!runId) {
      setConnection('idle')
      return
    }

    open(null)
    return () => {
      intentionalRef.current = true
      teardown()
    }
  }, [runId, open, teardown])

  const reconnect = useCallback(() => {
    attemptRef.current = 0
    setError(null)
    open(feedRef.current.lastEventId)
  }, [open])

  return { feed, connection, error, reconnect }
}