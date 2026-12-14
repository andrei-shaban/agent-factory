// vm1/spa/src/lib/ag-ui/events.test.ts
/**
 * Контекст: модульные тесты маппера канонических событий (interfaces.md v0.3 §7, §10).
 *
 * Роль: фиксирует контракт сворачивания ленты — дедуп по идентификатору кадра,
 * жизненный цикл сообщений и инструментов, переходы формы контроля, снимок и
 * дельта состояния. Это ядро живого процесса: дефект здесь ломает основной
 * опыт молча, поэтому проверяется без браузера и без сети.
 *
 * Ключевые ограничения:
 *  - импорты vitest явные: globals в конфиге отключены;
 *  - проверяется идентичность объекта ленты при дедупе — от неё зависит,
 *    что React не перерисовывает ленту на повторном кадре;
 *  - порядок шагов — порядок их старта: финиш меняет состояние на месте,
 *    а не переставляет шаг в списке;
 *  - переходы формы контроля проверяются по полям решения нашего графа
 *    (approved / signed), неразобранное содержимое даёт locked, а не исход.
 */

import { describe, expect, it } from 'vitest'

import {
  applyEvent,
  applyPatch,
  compareStreamIds,
  createInitialFeed,
  HITL_TOOL_NAME,
  parseEvent,
  type AgUiEvent,
  type RunFeed,
} from './events'

function feedWith(...events: AgUiEvent[]): RunFeed {
  return events.reduce((feed, event) => applyEvent(feed, event), createInitialFeed())
}

describe('compareStreamIds', () => {
  it('сравнивает миллисекунды численно, а не строково', () => {
    expect(compareStreamIds('999-0', '1000-0')).toBe(-1)
    expect(compareStreamIds('1000-0', '999-0')).toBe(1)
  })

  it('при равных миллисекундах сравнивает порядковый номер', () => {
    expect(compareStreamIds('1000-2', '1000-10')).toBe(-1)
    expect(compareStreamIds('1000-10', '1000-2')).toBe(1)
  })

  it('равные идентификаторы дают ноль', () => {
    expect(compareStreamIds('1000-0', '1000-0')).toBe(0)
  })

  it('отсутствующий порядковый номер трактуется как нулевой', () => {
    expect(compareStreamIds('1000', '1000-0')).toBe(0)
  })
})

describe('дедупликация по идентификатору кадра', () => {
  it('повторный кадр не меняет объект ленты', () => {
    const first = applyEvent(
      createInitialFeed(),
      { type: 'TEXT_MESSAGE_START', messageId: 'm1' },
      '1000-0',
    )
    const repeat = applyEvent(first, { type: 'TEXT_MESSAGE_START', messageId: 'm1' }, '1000-0')
    expect(repeat).toBe(first)
    expect(repeat.items).toHaveLength(1)
  })

  it('устаревший кадр отбрасывается', () => {
    const first = applyEvent(createInitialFeed(), { type: 'RUN_STARTED', threadId: 't', runId: 'r' }, '2000-0')
    const stale = applyEvent(first, { type: 'RUN_ERROR', message: 'поздний сбой' }, '1000-0')
    expect(stale).toBe(first)
    expect(stale.status).toBe('running')
  })

  it('кадр без идентификатора применяется и сохраняет последний известный', () => {
    const first = applyEvent(createInitialFeed(), { type: 'RUN_STARTED', threadId: 't', runId: 'r' }, '1000-0')
    const next = applyEvent(first, { type: 'RUN_FINISHED', threadId: 't', runId: 'r' })
    expect(next.status).toBe('done')
    expect(next.lastEventId).toBe('1000-0')
  })
})

describe('жизненный цикл прогона', () => {
  it('старт переводит в исполнение и снимает прежнюю ошибку', () => {
    const failed = feedWith({ type: 'RUN_ERROR', message: 'сбой' })
    const restarted = applyEvent(failed, { type: 'RUN_STARTED', threadId: 't', runId: 'r' })
    expect(restarted.status).toBe('running')
    expect(restarted.error).toBeNull()
  })

  it('ошибка прогона терминальна и попадает в ленту', () => {
    const feed = feedWith({ type: 'RUN_ERROR', message: 'нет ставки', code: 'MISSING_RATE' })
    expect(feed.status).toBe('failed')
    expect(feed.error).toBe('нет ставки')
    const item = feed.items.at(-1)
    expect(item?.kind).toBe('error')
    expect(item).toMatchObject({ message: 'нет ставки', code: 'MISSING_RATE' })
  })

  it('завершение закрывает ран без ошибки', () => {
    const feed = feedWith({ type: 'RUN_FINISHED', threadId: 't', runId: 'r', result: { ok: true } })
    expect(feed.status).toBe('done')
    expect(feed.error).toBeNull()
  })
})

describe('шаги графа', () => {
  it('старт шага добавляет активный, финиш гасит его на месте', () => {
    const feed = feedWith(
      { type: 'STEP_STARTED', stepName: 'ocr' },
      { type: 'STEP_STARTED', stepName: 'extract' },
      { type: 'STEP_FINISHED', stepName: 'ocr' },
    )
    expect(feed.steps).toEqual([
      { name: 'ocr', state: 'done' },
      { name: 'extract', state: 'active' },
    ])
  })

  it('повторный старт того же шага не дублирует его', () => {
    const feed = feedWith(
      { type: 'STEP_STARTED', stepName: 'ocr' },
      { type: 'STEP_STARTED', stepName: 'ocr' },
    )
    expect(feed.steps).toHaveLength(1)
  })
})

describe('текстовые сообщения', () => {
  it('стрим открывается, дописывается и фиксируется', () => {
    const feed = feedWith(
      { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Извлечено ' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: '12 позиций' },
    )
    const streaming = feed.items[0]
    expect(streaming).toMatchObject({ kind: 'message', text: 'Извлечено 12 позиций', streaming: true })

    const ended = applyEvent(feed, { type: 'TEXT_MESSAGE_END', messageId: 'm1' })
    expect(ended.items[0]).toMatchObject({ streaming: false })
  })

  it('роль по умолчанию — ассистент', () => {
    const feed = feedWith({ type: 'TEXT_MESSAGE_START', messageId: 'm1' })
    expect(feed.items[0]).toMatchObject({ role: 'assistant' })
  })

  it('содержимое неизвестного сообщения не создаёт пузырь', () => {
    const feed = feedWith({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'ghost', delta: 'текст' })
    expect(feed.items).toHaveLength(0)
  })
})

describe('вызовы инструментов', () => {
  it('аргументы накапливаются, успешный результат закрывает карточку', () => {
    const feed = feedWith(
      { type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'ocr.paddle.batch' },
      { type: 'TOOL_CALL_ARGS', toolCallId: 'c1', delta: '{"pages":' },
      { type: 'TOOL_CALL_ARGS', toolCallId: 'c1', delta: '3}' },
      { type: 'TOOL_CALL_END', toolCallId: 'c1' },
      { type: 'TOOL_CALL_RESULT', toolCallId: 'c1', content: '{"success":true}' },
    )
    expect(feed.items[0]).toMatchObject({
      kind: 'tool',
      name: 'ocr.paddle.batch',
      rawArgs: '{"pages":3}',
      status: 'done',
    })
  })

  it('результат с признаком неуспеха даёт ошибку инструмента', () => {
    const feed = feedWith(
      { type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'excel' },
      { type: 'TOOL_CALL_RESULT', toolCallId: 'c1', content: '{"success":false}' },
    )
    expect(feed.items[0]).toMatchObject({ kind: 'tool', status: 'error' })
  })

  it('нераспарсенный результат не считается ошибкой', () => {
    const feed = feedWith(
      { type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'excel' },
      { type: 'TOOL_CALL_RESULT', toolCallId: 'c1', content: 'готово' },
    )
    expect(feed.items[0]).toMatchObject({ status: 'done', result: 'готово' })
  })
})

describe('форма человеческого контроля', () => {
  const startForm: AgUiEvent = {
    type: 'TOOL_CALL_START',
    toolCallId: 'hitl-1',
    toolCallName: HITL_TOOL_NAME,
  }

  it('вызов формы переводит ран в ожидание решения', () => {
    const feed = feedWith({ type: 'RUN_STARTED', threadId: 't', runId: 'r' }, startForm)
    expect(feed.status).toBe('waiting_hitl')
    expect(feed.items.at(-1)).toMatchObject({ kind: 'hitl', status: 'pending', args: null })
  })

  it('аргументы разбираются на конце вызова', () => {
    const payload = '{"form_type":"a2ui/diff","interrupt_id":"i-1"}'
    const feed = feedWith(
      startForm,
      { type: 'TOOL_CALL_ARGS', toolCallId: 'hitl-1', delta: payload },
      { type: 'TOOL_CALL_END', toolCallId: 'hitl-1' },
    )
    expect(feed.items.at(-1)).toMatchObject({
      kind: 'hitl',
      args: { form_type: 'a2ui/diff', interrupt_id: 'i-1' },
    })
  })

  it('повреждённые аргументы дают null, а не падение', () => {
    const feed = feedWith(
      startForm,
      { type: 'TOOL_CALL_ARGS', toolCallId: 'hitl-1', delta: '{не json' },
      { type: 'TOOL_CALL_END', toolCallId: 'hitl-1' },
    )
    expect(feed.items.at(-1)).toMatchObject({ kind: 'hitl', args: null })
  })

  it('утверждение специалиста даёт approved', () => {
    const feed = feedWith(startForm, {
      type: 'TOOL_CALL_RESULT',
      toolCallId: 'hitl-1',
      content: '{"approved":true}',
    })
    expect(feed.items.at(-1)).toMatchObject({ status: 'approved' })
  })

  it('подпись утверждающего даёт approved', () => {
    const feed = feedWith(startForm, {
      type: 'TOOL_CALL_RESULT',
      toolCallId: 'hitl-1',
      content: '{"signed":true}',
    })
    expect(feed.items.at(-1)).toMatchObject({ status: 'approved' })
  })

  it('отказ даёт rejected', () => {
    const feed = feedWith(startForm, {
      type: 'TOOL_CALL_RESULT',
      toolCallId: 'hitl-1',
      content: '{"approved":false}',
    })
    expect(feed.items.at(-1)).toMatchObject({ status: 'rejected' })
  })

  it('неразобранный исход фиксируется как locked, а не угадывается', () => {
    const feed = feedWith(startForm, {
      type: 'TOOL_CALL_RESULT',
      toolCallId: 'hitl-1',
      content: 'принято',
    })
    expect(feed.items.at(-1)).toMatchObject({ status: 'locked' })
  })
})

describe('состояние', () => {
  it('снимок заменяет состояние целиком', () => {
    const feed = feedWith(
      { type: 'STATE_SNAPSHOT', snapshot: { a: 1, b: 2 } },
      { type: 'STATE_SNAPSHOT', snapshot: { c: 3 } },
    )
    expect(feed.state).toEqual({ c: 3 })
  })

  it('дельта применяется поверх снимка', () => {
    const feed = feedWith(
      { type: 'STATE_SNAPSHOT', snapshot: { status: 'running', nested: { x: 1 } } },
      { type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/status', value: 'done' }] },
    )
    expect(feed.state).toEqual({ status: 'done', nested: { x: 1 } })
  })

  it('снимок сообщений заменяет только сообщения, сохраняя остальную ленту', () => {
    const feed = feedWith(
      { type: 'TEXT_MESSAGE_START', messageId: 'old' },
      { type: 'TOOL_CALL_START', toolCallId: 'c1', toolCallName: 'ocr' },
      {
        type: 'MESSAGES_SNAPSHOT',
        messages: [{ id: 'new', role: 'assistant', content: 'восстановлено' }],
      },
    )
    expect(feed.items.map((i) => i.kind)).toEqual(['tool', 'message'])
    expect(feed.items.at(-1)).toMatchObject({ id: 'new', text: 'восстановлено', streaming: false })
  })
})

describe('пользовательские события', () => {
  it('размышление склеивается в один блок', () => {
    const feed = feedWith(
      { type: 'CUSTOM', name: 'reasoning', value: { text: 'Сверяю ' } },
      { type: 'CUSTOM', name: 'reasoning', value: { text: 'ставки' } },
    )
    expect(feed.items).toHaveLength(1)
    expect(feed.items[0]).toMatchObject({ kind: 'reasoning', text: 'Сверяю ставки' })
  })

  it('размышление после сообщения открывает новый блок', () => {
    const feed = feedWith(
      { type: 'CUSTOM', name: 'reasoning', value: { text: 'первое' } },
      { type: 'TEXT_MESSAGE_START', messageId: 'm1' },
      { type: 'CUSTOM', name: 'reasoning', value: { text: 'второе' } },
    )
    expect(feed.items.filter((i) => i.kind === 'reasoning')).toHaveLength(2)
  })

  it('ошибка узла не терминальна', () => {
    const feed = feedWith(
      { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
      { type: 'CUSTOM', name: 'error', value: { error: 'OCR пуст', error_type: 'ValueError' } },
    )
    expect(feed.status).toBe('running')
    expect(feed.items.at(-1)).toMatchObject({ kind: 'error', message: 'OCR пуст', code: 'ValueError' })
  })

  it('неизвестное имя события не меняет ленту', () => {
    const before = feedWith({ type: 'RUN_STARTED', threadId: 't', runId: 'r' })
    const after = applyEvent(before, { type: 'CUSTOM', name: 'телеметрия', value: {} })
    expect(after.items).toEqual(before.items)
  })

  it('неизвестный тип события не роняет сворачивание', () => {
    const unknown = { type: 'FUTURE_EVENT' } as unknown as AgUiEvent
    const feed = applyEvent(createInitialFeed(), unknown, '1000-0')
    expect(feed.items).toHaveLength(0)
    expect(feed.lastEventId).toBe('1000-0')
  })
})

describe('applyPatch', () => {
  it('добавляет, заменяет и удаляет по указателю', () => {
    const source = { a: 1, nested: { b: 2 } }
    expect(applyPatch(source, [{ op: 'add', path: '/c', value: 3 }])).toEqual({ a: 1, nested: { b: 2 }, c: 3 })
    expect(applyPatch(source, [{ op: 'replace', path: '/nested/b', value: 9 }])).toEqual({ a: 1, nested: { b: 9 } })
    expect(applyPatch(source, [{ op: 'remove', path: '/a' }])).toEqual({ nested: { b: 2 } })
  })

  it('не мутирует исходный объект', () => {
    const source = { nested: { b: 2 } }
    applyPatch(source, [{ op: 'replace', path: '/nested/b', value: 9 }])
    expect(source.nested.b).toBe(2)
  })

  it('создаёт промежуточные уровни при добавлении вглубь', () => {
    expect(applyPatch({}, [{ op: 'add', path: '/a/b', value: 1 }])).toEqual({ a: { b: 1 } })
  })

  it('раскодирует экранированные сегменты указателя', () => {
    expect(applyPatch({}, [{ op: 'add', path: '/a~1b', value: 1 }])).toEqual({ 'a/b': 1 })
    expect(applyPatch({}, [{ op: 'add', path: '/a~0b', value: 1 }])).toEqual({ 'a~b': 1 })
  })

  it('замена корня берёт объект из значения', () => {
    expect(applyPatch({ a: 1 }, [{ op: 'replace', path: '', value: { z: 9 } }])).toEqual({ z: 9 })
  })
})

describe('parseEvent', () => {
  it('принимает кадр с типом', () => {
    expect(parseEvent('{"type":"RUN_STARTED","threadId":"t","runId":"r"}')).toMatchObject({
      type: 'RUN_STARTED',
    })
  })

  it('отбрасывает мусор, массивы и кадры без типа', () => {
    expect(parseEvent('не json')).toBeNull()
    expect(parseEvent('[]')).toBeNull()
    expect(parseEvent('{"threadId":"t"}')).toBeNull()
    expect(parseEvent('{"type":42}')).toBeNull()
  })
})