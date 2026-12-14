// vm1/spa/src/lib/ag-ui/events.ts
/**
 * Контекст: маппинг канонических событий AG-UI в модель ленты
 * (interfaces.md v0.3 §7, §8).
 *
 * Роль: единственный источник истины для интерфейсного слоя о том, что
 * происходит в ране. События генерирует адаптер воркера, шлюз отдаёт их
 * прозрачно; здесь они сворачиваются в ленту, шаги и состояние.
 *
 * Ключевые ограничения:
 *  - модуль чистый: без сети, DOM и таймеров — покрывается модульными тестами;
 *  - дедуп по идентификатору потока: повторный кадр после реконнекта не
 *    удваивает сообщения (§7, порядок «живой хвост → снапшот → дедуп»);
 *  - форма контроля приходит вызовом инструмента с именем a2ui.form и
 *    рендерится собственным компонентом; экспериментальные паузы клиентского
 *    адаптера не используются (§7);
 *  - снимок состояния заменяет состояние целиком, дельта применяется как
 *    JSON Patch; неизвестные события игнорируются, а не ломают ленту;
 *  - строки интерфейса здесь не формируются — только данные (§14).
 */

export const HITL_TOOL_NAME = 'a2ui.form'

export type AgUiEvent =
  | { type: 'RUN_STARTED'; threadId: string; runId: string }
  | { type: 'RUN_FINISHED'; threadId: string; runId: string; result?: unknown }
  | { type: 'RUN_ERROR'; message: string; code?: string }
  | { type: 'STEP_STARTED'; stepName: string }
  | { type: 'STEP_FINISHED'; stepName: string }
  | { type: 'TEXT_MESSAGE_START'; messageId: string; role?: string }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: string; delta: string }
  | { type: 'TEXT_MESSAGE_END'; messageId: string }
  | { type: 'TOOL_CALL_START'; toolCallId: string; toolCallName: string }
  | { type: 'TOOL_CALL_ARGS'; toolCallId: string; delta: string }
  | { type: 'TOOL_CALL_END'; toolCallId: string }
  | { type: 'TOOL_CALL_RESULT'; messageId?: string; toolCallId: string; content: string }
  | { type: 'STATE_SNAPSHOT'; snapshot: Record<string, unknown> }
  | { type: 'STATE_DELTA'; delta: PatchOperation[] }
  | { type: 'MESSAGES_SNAPSHOT'; messages: SnapshotMessage[] }
  | { type: 'CUSTOM'; name: string; value: unknown }

export interface SnapshotMessage {
  id: string
  role: string
  content?: string
}

export interface PatchOperation {
  op: 'add' | 'replace' | 'remove'
  path: string
  value?: unknown
}

export type RunStatus = 'idle' | 'running' | 'waiting_hitl' | 'done' | 'failed'
export type HitlStatus = 'pending' | 'locked' | 'approved' | 'rejected'
export type ToolStatus = 'running' | 'done' | 'error'

export type FeedItem =
  | { kind: 'message'; id: string; role: string; text: string; streaming: boolean }
  | { kind: 'reasoning'; id: string; text: string }
  | {
      kind: 'tool'
      id: string
      name: string
      rawArgs: string
      result: string | null
      status: ToolStatus
    }
  | {
      kind: 'hitl'
      id: string
      rawArgs: string
      args: Record<string, unknown> | null
      result: string | null
      status: HitlStatus
    }
  | { kind: 'error'; id: string; message: string; code: string | null }

export interface RunStep {
  name: string
  state: 'active' | 'done'
}

export interface RunFeed {
  items: FeedItem[]
  steps: RunStep[]
  state: Record<string, unknown>
  status: RunStatus
  error: string | null
  lastEventId: string | null
}

export function createInitialFeed(): RunFeed {
  return { items: [], steps: [], state: {}, status: 'idle', error: null, lastEventId: null }
}

/** Идентификатор кадра Redis Stream: «миллисекунды-порядковый номер». */
export function compareStreamIds(a: string, b: string): number {
  const [aMs, aSeq] = a.split('-')
  const [bMs, bSeq] = b.split('-')
  const msDiff = Number(aMs) - Number(bMs)
  if (msDiff !== 0) return msDiff < 0 ? -1 : 1
  const seqDiff = Number(aSeq ?? 0) - Number(bSeq ?? 0)
  return seqDiff === 0 ? 0 : seqDiff < 0 ? -1 : 1
}

function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function pointerSegments(path: string): string[] {
  return path
    .split('/')
    .slice(1)
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
}

/** Подмножество RFC 6902: add / replace / remove по указателю объекта. */
export function applyPatch(
  target: Record<string, unknown>,
  operations: PatchOperation[],
): Record<string, unknown> {
  let root: Record<string, unknown> = { ...target }
  for (const operation of operations) {
    const segments = pointerSegments(operation.path)
    if (segments.length === 0) {
      if (operation.op !== 'remove' && operation.value && typeof operation.value === 'object') {
        root = { ...(operation.value as Record<string, unknown>) }
      }
      continue
    }
    const next: Record<string, unknown> = { ...root }
    let cursor: Record<string, unknown> = next
    for (let i = 0; i < segments.length - 1; i += 1) {
      const key = segments[i]
      const child = cursor[key]
      const copy =
        child && typeof child === 'object' && !Array.isArray(child)
          ? { ...(child as Record<string, unknown>) }
          : {}
      cursor[key] = copy
      cursor = copy
    }
    const leaf = segments[segments.length - 1]
    if (operation.op === 'remove') delete cursor[leaf]
    else cursor[leaf] = operation.value
    root = next
  }
  return root
}

function decideHitlStatus(result: string): HitlStatus {
  const parsed = parseObject(result)
  if (!parsed) return 'locked'
  if (parsed.approved === true || parsed.signed === true) return 'approved'
  if (parsed.approved === false || parsed.signed === false) return 'rejected'
  return 'locked'
}

function replaceItem(items: FeedItem[], id: string, updater: (item: FeedItem) => FeedItem): FeedItem[] {
  const index = items.findIndex((item) => item.id === id)
  if (index === -1) return items
  const next = [...items]
  next[index] = updater(items[index])
  return next
}

/**
 * Сворачивает одно событие в ленту. Повторный или устаревший кадр
 * игнорируется по идентификатору потока — реконнект не удваивает вывод.
 */
export function applyEvent(feed: RunFeed, event: AgUiEvent, eventId?: string): RunFeed {
  if (eventId && feed.lastEventId && compareStreamIds(eventId, feed.lastEventId) <= 0) {
    return feed
  }
  const base: RunFeed = { ...feed, lastEventId: eventId ?? feed.lastEventId }

  switch (event.type) {
    case 'RUN_STARTED':
      return { ...base, status: 'running', error: null }

    case 'RUN_FINISHED':
      return { ...base, status: 'done' }

    case 'RUN_ERROR':
      return {
        ...base,
        status: 'failed',
        error: event.message,
        items: [
          ...base.items,
          { kind: 'error', id: `error-${eventId ?? base.items.length}`, message: event.message, code: event.code ?? null },
        ],
      }

    case 'STEP_STARTED':
      return {
        ...base,
        steps: [...base.steps.filter((s) => s.name !== event.stepName), { name: event.stepName, state: 'active' }],
      }

    case 'STEP_FINISHED':
      return {
        ...base,
        steps: base.steps.map((s) => (s.name === event.stepName ? { ...s, state: 'done' } : s)),
      }

    case 'TEXT_MESSAGE_START':
      return {
        ...base,
        items: [
          ...base.items,
          { kind: 'message', id: event.messageId, role: event.role ?? 'assistant', text: '', streaming: true },
        ],
      }

    case 'TEXT_MESSAGE_CONTENT':
      return {
        ...base,
        items: replaceItem(base.items, event.messageId, (item) =>
          item.kind === 'message' ? { ...item, text: item.text + event.delta } : item,
        ),
      }

    case 'TEXT_MESSAGE_END':
      return {
        ...base,
        items: replaceItem(base.items, event.messageId, (item) =>
          item.kind === 'message' ? { ...item, streaming: false } : item,
        ),
      }

    case 'TOOL_CALL_START': {
      if (event.toolCallName === HITL_TOOL_NAME) {
        return {
          ...base,
          status: 'waiting_hitl',
          items: [
            ...base.items,
            { kind: 'hitl', id: event.toolCallId, rawArgs: '', args: null, result: null, status: 'pending' },
          ],
        }
      }
      return {
        ...base,
        items: [
          ...base.items,
          { kind: 'tool', id: event.toolCallId, name: event.toolCallName, rawArgs: '', result: null, status: 'running' },
        ],
      }
    }

    case 'TOOL_CALL_ARGS':
      return {
        ...base,
        items: replaceItem(base.items, event.toolCallId, (item) =>
          item.kind === 'tool' || item.kind === 'hitl'
            ? { ...item, rawArgs: item.rawArgs + event.delta }
            : item,
        ),
      }

    case 'TOOL_CALL_END':
      return {
        ...base,
        items: replaceItem(base.items, event.toolCallId, (item) =>
          item.kind === 'hitl' ? { ...item, args: parseObject(item.rawArgs) } : item,
        ),
      }

    case 'TOOL_CALL_RESULT':
      return {
        ...base,
        items: replaceItem(base.items, event.toolCallId, (item) => {
          if (item.kind === 'hitl') {
            return { ...item, result: event.content, status: decideHitlStatus(event.content) }
          }
          if (item.kind === 'tool') {
            const parsed = parseObject(event.content)
            const failed = parsed?.success === false
            return { ...item, result: event.content, status: failed ? 'error' : 'done' }
          }
          return item
        }),
      }

    case 'STATE_SNAPSHOT':
      return { ...base, state: event.snapshot }

    case 'STATE_DELTA':
      return { ...base, state: applyPatch(base.state, event.delta) }

    case 'MESSAGES_SNAPSHOT':
      return {
        ...base,
        items: [
          ...base.items.filter((item) => item.kind !== 'message'),
          ...event.messages.map<FeedItem>((m) => ({
            kind: 'message',
            id: m.id,
            role: m.role,
            text: m.content ?? '',
            streaming: false,
          })),
        ],
      }

    case 'CUSTOM': {
      if (event.name === 'reasoning') {
        const value = event.value as { text?: string } | null
        const text = value?.text ?? ''
        const last = base.items[base.items.length - 1]
        if (last && last.kind === 'reasoning') {
          return {
            ...base,
            items: replaceItem(base.items, last.id, (item) =>
              item.kind === 'reasoning' ? { ...item, text: item.text + text } : item,
            ),
          }
        }
        return {
          ...base,
          items: [...base.items, { kind: 'reasoning', id: `reasoning-${eventId ?? base.items.length}`, text }],
        }
      }
      if (event.name === 'error') {
        const value = event.value as { error?: string; error_type?: string } | null
        return {
          ...base,
          items: [
            ...base.items,
            {
              kind: 'error',
              id: `error-${eventId ?? base.items.length}`,
              message: value?.error ?? '',
              code: value?.error_type ?? null,
            },
          ],
        }
      }
      return base
    }

    default:
      return base
  }
}

/** Приведение кадра SSE к каноническому событию; мусор отбрасывается. */
export function parseEvent(data: string): AgUiEvent | null {
  const parsed = parseObject(data)
  if (!parsed || typeof parsed.type !== 'string') return null
  return parsed as unknown as AgUiEvent
}