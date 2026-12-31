import type { CardEdition, CardEnhancement, DictionaryEntry, WordChunkCard } from '../core/types';
import type { BankSelection, CustomWordEntry } from '../core/vocabBank';
import { customEntriesToDictionaryEntries } from '../core/vocabBank';
import cet6WordsRaw from './cet6_words.json';
import gkFullRaw from './gk_full.json';
import { DICTIONARY_MAP, UNIQUE_DICTIONARY_LIST } from './dictionary';

const CET6_WORD_SET = new Set<string>(cet6WordsRaw as string[]);
const GK_WORD_SET = new Set<string>((gkFullRaw as Array<[string, string, string[]]>).map((r) => r[0].toLowerCase()));

export interface HalfWordPair {
  word: string;
  left: string;
  right: string;
  tier: 'GK' | 'CET4' | 'CET6' | 'CUSTOM';
  chipsLeft: number;
  chipsRight: number;
}

function pairFromEntry(
  entry: DictionaryEntry,
  tier: HalfWordPair['tier'],
): HalfWordPair | null {
  const w = entry.word.toLowerCase();
  if (w.length < 4 || w.length > 14 || !/^[a-z]+$/.test(w)) return null;
  const mid = Math.ceil(w.length / 2);
  const left = w.slice(0, mid);
  const right = w.slice(mid);
  if (left.length < 2 || right.length < 2) return null;
  return {
    word: w,
    left,
    right,
    tier,
    chipsLeft: 6 + left.length * 2,
    chipsRight: 6 + right.length * 2,
  };
}

function buildBuiltinPools(): { gk: HalfWordPair[]; cet4: HalfWordPair[]; cet6: HalfWordPair[] } {
  const gk: HalfWordPair[] = [];
  const cet4: HalfWordPair[] = [];
  const cet6: HalfWordPair[] = [];
  const seenGk = new Set<string>();
  const seen4 = new Set<string>();
  const seen6 = new Set<string>();

  for (const entry of UNIQUE_DICTIONARY_LIST) {
    const key = entry.word.toLowerCase();
    if (GK_WORD_SET.has(key) && !seenGk.has(key)) {
      const p = pairFromEntry(entry, 'GK');
      if (p) {
        seenGk.add(key);
        gk.push(p);
      }
    }
    if (entry.tier === 'CET4' && !seen4.has(key)) {
      const p = pairFromEntry(entry, 'CET4');
      if (p) {
        seen4.add(key);
        cet4.push(p);
      }
    }
    if ((entry.tier === 'CET6' || CET6_WORD_SET.has(key)) && !seen6.has(key)) {
      const p = pairFromEntry(entry, 'CET6');
      if (p) {
        seen6.add(key);
        cet6.push(p);
      }
    }
  }
  return { gk, cet4, cet6 };
}

const BUILTIN_POOLS = buildBuiltinPools();
export const BUILTIN_HALF_PAIRS: HalfWordPair[] = [...BUILTIN_POOLS.gk, ...BUILTIN_POOLS.cet4, ...BUILTIN_POOLS.cet6];
export let HALF_WORD_PAIRS: HalfWordPair[] = [...BUILTIN_POOLS.cet4];

const BUILTIN_WORD_KEYS = new Set(UNIQUE_DICTIONARY_LIST.map((e) => e.word.toLowerCase()));

/**
 * 同步玩家勾选的词库（可叠加：高中 3500 + 四级 + 六级 + 持久化自定义导入词库）
 */
export function syncActiveVocabBank(
  selection: BankSelection,
  customWords: CustomWordEntry[],
): { gkCount: number; cet4Count: number; cet6Count: number; customCount: number; activeCount: number } {
  for (const key of Array.from(DICTIONARY_MAP.keys())) {
    if (!BUILTIN_WORD_KEYS.has(key)) {
      DICTIONARY_MAP.delete(key);
    }
  }

  const customDictEntries = customEntriesToDictionaryEntries(customWords);
  for (const entry of customDictEntries) {
    if (!DICTIONARY_MAP.has(entry.word)) {
      DICTIONARY_MAP.set(entry.word, entry);
    }
  }
  UNIQUE_DICTIONARY_LIST.length = 0;
  UNIQUE_DICTIONARY_LIST.push(...DICTIONARY_MAP.values());

  const customPairs: HalfWordPair[] = [];
  for (const entry of customDictEntries) {
    const p = pairFromEntry(entry, 'CUSTOM');
    if (p) customPairs.push(p);
  }

  const active: HalfWordPair[] = [];
  const seen = new Set<string>();
  const pushUnique = (list: HalfWordPair[]): void => {
    for (const p of list) {
      if (!seen.has(p.word)) {
        seen.add(p.word);
        active.push(p);
      }
    }
  };

  if (selection.gk) pushUnique(BUILTIN_POOLS.gk);
  if (selection.cet4) pushUnique(BUILTIN_POOLS.cet4);
  if (selection.cet6) pushUnique(BUILTIN_POOLS.cet6);
  if (selection.custom) pushUnique(customPairs);

  if (active.length === 0) {
    pushUnique(BUILTIN_POOLS.cet4);
  }

  HALF_WORD_PAIRS = active;

  return {
    gkCount: BUILTIN_POOLS.gk.length,
    cet4Count: BUILTIN_POOLS.cet4.length,
    cet6Count: BUILTIN_POOLS.cet6.length,
    customCount: customPairs.length,
    activeCount: active.length,
  };
}

const ENH_POOL: CardEnhancement[] = ['none', 'none', 'none', 'none', 'bonus', 'mult', 'gold', 'steel', 'glass'];
const ED_POOL: CardEdition[] = ['base', 'base', 'base', 'base', 'base', 'base', 'foil', 'holographic', 'polychrome'];

let cardSeq = 1;

export function makeHalfCard(
  text: string,
  side: 'left' | 'right',
  chips: number,
  rng: () => number,
): WordChunkCard {
  const roll = rng();
  // 变比率惊喜：随机刷出闪电 ×2 / 幸运 +4G / 炸弹拆弹卡
  const tactic: WordChunkCard['tactic'] =
    roll < 0.14 ? 'lightning' : roll < 0.25 ? 'lucky' : roll < 0.31 ? 'bomb' : 'none';
  return {
    id: `h_${cardSeq++}_${side}`,
    text,
    kind: side === 'left' ? 'prefix' : 'suffix',
    chips,
    enhancement: ENH_POOL[Math.floor(rng() * ENH_POOL.length)],
    edition: ED_POOL[Math.floor(rng() * ED_POOL.length)],
    tactic,
    bombTurns: tactic === 'bomb' ? 3 : undefined,
  };
}

export function createStarterDeck(rng?: () => number): WordChunkCard[] {
  const rand = rng ?? Math.random;
  const shuffledPairs = [...HALF_WORD_PAIRS];
  for (let i = shuffledPairs.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffledPairs[i], shuffledPairs[j]] = [shuffledPairs[j], shuffledPairs[i]];
  }
  const chosen = shuffledPairs.slice(0, Math.min(36, shuffledPairs.length));
  const deck: WordChunkCard[] = [];
  for (const p of chosen) {
    deck.push(makeHalfCard(p.left, 'left', p.chipsLeft, rand));
    deck.push(makeHalfCard(p.right, 'right', p.chipsRight, rand));
  }
  return deck;
}

export function createEmergencyPatchCard(prefix = 'em'): WordChunkCard {
  return {
    id: `${prefix}_${cardSeq++}_wild`,
    text: '*',
    kind: 'wild',
    chips: 12,
    enhancement: 'none',
    edition: 'base',
    isWild: true,
    wildPattern: 'any1',
  };
}
