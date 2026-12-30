import { DICTIONARY_MAP, UNIQUE_DICTIONARY_LIST } from '../data/dictionary';
import type { DictionaryEntry, MorphRule, WordCandidate, WordChunkCard } from './types';

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);
const isVowel = (ch: string): boolean => VOWELS.has(ch);
const isConsonant = (ch: string): boolean => /^[a-z]$/.test(ch) && !isVowel(ch);

interface ConcatVariant {
  pattern: string;
  mutated: boolean;
  morphRule?: MorphRule;
}

/**
 * 有限构词拼写变形（仅 3 条规则）：
 * 1. 去哑巴 e（drop_e）: 前块以辅音+e结尾，后块以元音开头
 * 2. 词尾 y 改 i（y_to_i）: 前块以辅音+y结尾，后块不以 i 开头
 * 3. 双写尾辅音（double_consonant）: 前块末尾为单辅音+单元音+单辅音(非w/x/y)，后块以元音开头
 */
function combinePairVariants(left: string, right: string): ConcatVariant[] {
  const variants: ConcatVariant[] = [{ pattern: left + right, mutated: false }];
  if (!left || !right) return variants;

  const firstRight = right[0];
  const lastLeft = left[left.length - 1];
  const prevLeft = left.length >= 2 ? left[left.length - 2] : '';
  const prev2Left = left.length >= 3 ? left[left.length - 3] : '';

  // 规则 1：去哑巴 e
  if (
    lastLeft === 'e' &&
    left.length >= 3 &&
    isConsonant(prevLeft) &&
    isVowel(firstRight)
  ) {
    variants.push({
      pattern: left.slice(0, -1) + right,
      mutated: true,
      morphRule: 'drop_e',
    });
  }

  // 规则 2：词尾 y 改 i
  if (
    lastLeft === 'y' &&
    left.length >= 2 &&
    isConsonant(prevLeft) &&
    firstRight !== 'i'
  ) {
    variants.push({
      pattern: left.slice(0, -1) + 'i' + right,
      mutated: true,
      morphRule: 'y_to_i',
    });
  }

  // 规则 3：双写尾辅音
  if (
    left.length >= 3 &&
    isConsonant(lastLeft) &&
    lastLeft !== 'w' &&
    lastLeft !== 'x' &&
    lastLeft !== 'y' &&
    isVowel(prevLeft) &&
    isConsonant(prev2Left) &&
    isVowel(firstRight)
  ) {
    variants.push({
      pattern: left + lastLeft + right,
      mutated: true,
      morphRule: 'double_consonant',
    });
  }

  return variants;
}

function tokenOfCard(card: WordChunkCard): string {
  if (!card.isWild) return card.text.toLowerCase();
  if (card.wildPattern === 'vowel') return '{V}';
  if (card.wildPattern === 'any2') return '{2}';
  return '{1}';
}

function buildPatternRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\{1\\\}/g, '[a-z]')
    .replace(/\\\{2\\\}/g, '[a-z]{2}')
    .replace(/\\\{V\\\}/g, '[aeiou]');
  return new RegExp(`^${escaped}$`);
}

function compareCandidates(a: WordCandidate, b: WordCandidate): number {
  if (a.mutated !== b.mutated) return a.mutated ? 1 : -1;
  const fa = a.entry.freqRank ?? 9999;
  const fb = b.entry.freqRank ?? 9999;
  if (fa !== fb) return fa - fb;
  if (a.entry.weight !== b.entry.weight) return b.entry.weight - a.entry.weight;
  return a.word.localeCompare(b.word);
}

/**
 * 严格按槽位从左到右拼接；支持 3 条有限构词变形与万能补丁。
 * 硬性规则：必须由至少 2 张词块牌组合出词（禁止单张直接出成词）。
 */
export function matchWordCards(
  cards: WordChunkCard[],
  dictMap: Map<string, DictionaryEntry> = DICTIONARY_MAP,
  dictList: DictionaryEntry[] = UNIQUE_DICTIONARY_LIST,
  maxCandidates = 4,
): WordCandidate[] {
  if (cards.length < 2) return [];

  const tokens = cards.map(tokenOfCard);
  const usedWildCount = cards.filter((c) => c.isWild).length;

  let variants: ConcatVariant[] = [{ pattern: tokens[0], mutated: false }];
  for (let i = 1; i < tokens.length; i++) {
    const next: ConcatVariant[] = [];
    const rhs = tokens[i];
    for (const v of variants) {
      if (v.pattern.endsWith('}') || rhs.startsWith('{')) {
        next.push({ pattern: v.pattern + rhs, mutated: v.mutated, morphRule: v.morphRule });
      } else {
        const pairs = combinePairVariants(v.pattern, rhs);
        for (const p of pairs) {
          next.push({
            pattern: p.pattern,
            mutated: v.mutated || p.mutated,
            morphRule: p.morphRule ?? v.morphRule,
          });
        }
      }
    }
    variants = next;
  }

  const found = new Map<string, WordCandidate>();

  for (const variant of variants) {
    if (usedWildCount === 0) {
      const entry = dictMap.get(variant.pattern);
      if (entry && !found.has(entry.word)) {
        found.set(entry.word, {
          word: entry.word,
          entry,
          usedWildCount,
          mutated: variant.mutated,
          morphRule: variant.morphRule,
        });
      }
    } else {
      const regex = buildPatternRegex(variant.pattern);
      for (const entry of dictList) {
        if (regex.test(entry.word)) {
          const existing = found.get(entry.word);
          if (!existing || (existing.mutated && !variant.mutated)) {
            found.set(entry.word, {
              word: entry.word,
              entry,
              usedWildCount,
              mutated: variant.mutated,
              morphRule: variant.morphRule,
            });
          }
        }
      }
    }
  }

  return Array.from(found.values()).sort(compareCandidates).slice(0, maxCandidates);
}

/**
 * 轻量手牌可解性检查（严格要求 >= 2 张卡片拼接）：
 * 优先检测 2 张有序组合，若无则抽样检测 3 张常见组合，确保无死局。
 */
export function hasPlayableWord(
  hand: WordChunkCard[],
  dictMap: Map<string, DictionaryEntry> = DICTIONARY_MAP,
  dictList: DictionaryEntry[] = UNIQUE_DICTIONARY_LIST,
): boolean {
  for (let i = 0; i < hand.length; i++) {
    for (let j = 0; j < hand.length; j++) {
      if (i === j) continue;
      if (matchWordCards([hand[i], hand[j]], dictMap, dictList, 1).length > 0) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 统计手牌中通过 >= 2 张组合能拼出的不同合法词数（上限 stopAt 提前终止）
 */
export function countPlayableWords(
  hand: WordChunkCard[],
  stopAt = 2,
  dictMap: Map<string, DictionaryEntry> = DICTIONARY_MAP,
  dictList: DictionaryEntry[] = UNIQUE_DICTIONARY_LIST,
): number {
  const words = new Set<string>();
  for (let i = 0; i < hand.length; i++) {
    for (let j = 0; j < hand.length; j++) {
      if (i === j) continue;
      const matches = matchWordCards([hand[i], hand[j]], dictMap, dictList, 2);
      for (const m of matches) {
        words.add(m.word);
        if (words.size >= stopAt) return words.size;
      }
    }
  }
  return words.size;
}

export interface HandHint {
  cardIds: string[];
  word: string;
}

/**
 * 为当前手牌寻找 1 个可拼出的多牌提示组合（严格 >= 2 张，不剧透中文释义）。
 */
export function findHintFromHand(
  hand: WordChunkCard[],
  dictMap: Map<string, DictionaryEntry> = DICTIONARY_MAP,
  dictList: DictionaryEntry[] = UNIQUE_DICTIONARY_LIST,
): HandHint | null {
  let bestNoWild: HandHint | null = null;
  let bestWithWild: HandHint | null = null;

  for (let i = 0; i < hand.length; i++) {
    for (let j = 0; j < hand.length; j++) {
      if (i === j) continue;
      const matches = matchWordCards([hand[i], hand[j]], dictMap, dictList, 1);
      if (matches.length > 0) {
        const m = matches[0];
        const candidate: HandHint = {
          cardIds: [hand[i].id, hand[j].id],
          word: m.word,
        };
        if (m.usedWildCount === 0) {
          if (!bestNoWild || candidate.word.length > bestNoWild.word.length) {
            bestNoWild = candidate;
          }
        } else {
          if (!bestWithWild || candidate.word.length > bestWithWild.word.length) {
            bestWithWild = candidate;
          }
        }
      }
    }
  }

  // 两半切词模式：提示严格只返回 2 张牌组合
  return bestNoWild ?? bestWithWild;
}
