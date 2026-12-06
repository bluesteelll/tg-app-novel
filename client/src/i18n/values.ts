// The values runtime's UI strings (per-player §5.6): their own table, imported only by the engine chunk's modules, so
// these texts ship with the engine and never in the entry. Russian first (its keys are the contract), English second.
import type { Lang } from './index.ts';

/** Every values-runtime string, in Russian. */
export const valuesRu = {
  'values.failed': 'Не удалось получить код. Попробуйте ещё раз.',
  'values.retry': 'Повторить',
  'values.changed': 'Код изменился.',
} as const;

/** A key of the values table; valuesRu defines the set. */
export type ValuesKey = keyof typeof valuesRu;

/** Every values-runtime string, in English: a key missing here is TS2741 and an extra one TS2353. */
export const valuesEn: Readonly<Record<ValuesKey, string>> = {
  'values.failed': 'The code could not be fetched. Please try again.',
  'values.retry': 'Retry',
  'values.changed': 'The code has changed.',
};

const TABLES: Readonly<Record<Lang, Readonly<Record<ValuesKey, string>>>> = { ru: valuesRu, en: valuesEn };

/** The values string under `key` in `lang`; none of these texts holds a placeholder, so none is replaced. */
export function vt(lang: Lang, key: ValuesKey): string {
  return TABLES[lang][key];
}
