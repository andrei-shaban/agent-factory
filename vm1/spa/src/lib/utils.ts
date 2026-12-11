// vm1/spa/src/lib/utils.ts
/**
 * Контекст: утилита слияния классов для shadcn/ui-компонентов.
 *
 * Роль: единая точка `cn()` — clsx собирает условные классы, tailwind-merge
 * снимает конфликты утилит Tailwind. Компоненты хранятся локально в репозитории
 * (interfaces.md v0.3 §10), поэтому утилита живёт в src/lib и импортируется
 * через алиас @/lib/utils (resolve.alias в vite.config.ts, paths в tsconfig.json).
 *
 * Ограничения: никаких сторонних CSS-in-JS рантаймов (§10); только clsx и
 * tailwind-merge, оба уже в зависимостях. Стилевой слой — globals.css.
 */

import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}