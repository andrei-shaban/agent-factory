// vm1/spa/src/lib/run-status.ts
/**
 * Контекст: словарь статусов прогона для интерфейса (interfaces.md v0.3 §5).
 *
 * Роль: единственное место сопоставления статуса реестра с бейджем и ключом
 * словаря. Статус приходит из REST-реестра; живая лента использует свои
 * состояния потока и здесь не смешивается (§7).
 *
 * Ключевые ограничения:
 *  - значения объявлены as const: t() со строгими ключами принимает только
 *    литеральные ключи, расширение до string ломает проверку типов;
 *  - satisfies проверяет полноту по всем статусам реестра, не расширяя типы;
 *  - порядок статусов задан один раз и используется фильтрами;
 *  - активность определяется здесь же, чтобы страницы не расходились
 *    в трактовке «ран ещё идёт».
 */

import type { RunStatus } from '@/lib/api'

/** Порядок статусов для фильтров: от ожидания к терминальным. */
export const RUN_STATUS_ORDER = [
  'QUEUED',
  'RUNNING',
  'WAITING_HUMAN',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
] as const satisfies readonly RunStatus[]

/** Состояние бейджа из globals.css для каждого статуса реестра. */
export const RUN_STATUS_BADGE = {
  QUEUED: 'queued',
  RUNNING: 'running',
  WAITING_HUMAN: 'waiting-hitl',
  SUCCEEDED: 'done',
  FAILED: 'failed',
  CANCELLED: 'queued',
} as const satisfies Record<RunStatus, string>

/** Ключ словаря подписи статуса; литеральные типы обязательны для t(). */
export const RUN_STATUS_LABEL = {
  QUEUED: 'states.queued',
  RUNNING: 'states.running',
  WAITING_HUMAN: 'states.waiting_hitl',
  SUCCEEDED: 'states.done',
  FAILED: 'states.failed',
  CANCELLED: 'states.cancelled',
} as const satisfies Record<RunStatus, string>

const ACTIVE_STATUSES: readonly RunStatus[] = ['QUEUED', 'RUNNING', 'WAITING_HUMAN']

/** Ран ещё исполняется или ждёт решения — отмена и тик длительности уместны. */
export function isRunActive(status: RunStatus | undefined): boolean {
  return status !== undefined && ACTIVE_STATUSES.includes(status)
}