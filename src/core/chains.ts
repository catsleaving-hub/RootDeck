import type { ChainResult, DictionaryEntry, PartOfSpeech } from './types';

function isAntonym(a: DictionaryEntry, b: DictionaryEntry): boolean {
  const aw = a.word.toLowerCase();
  const bw = b.word.toLowerCase();
  if (aw === bw) return false;
  return Boolean(
    a.antonyms?.some((x) => x.toLowerCase() === bw) ||
      b.antonyms?.some((x) => x.toLowerCase() === aw),
  );
}

function isSynonym(a: DictionaryEntry, b: DictionaryEntry): boolean {
  const aw = a.word.toLowerCase();
  const bw = b.word.toLowerCase();
  if (aw === bw) return false;
  return Boolean(
    a.synonyms?.some((x) => x.toLowerCase() === bw) ||
      b.synonyms?.some((x) => x.toLowerCase() === aw),
  );
}

const VALID_POS_TRANSITIONS = new Set<string>([
  'det>adj',
  'det>n',
  'pron>v',
  'pron>adv',
  'adj>n',
  'n>v',
  'v>n',
  'v>adv',
  'adv>v',
  'adv>adj',
  'n>adj',
]);

export function hasPosChain(prevPos: PartOfSpeech[], currPos: PartOfSpeech[]): boolean {
  for (const p of prevPos) {
    for (const c of currPos) {
      if (VALID_POS_TRANSITIONS.has(`${p}>${c}`)) return true;
    }
  }
  return false;
}

/**
 * 严格遵循单主连携规则（防刷分）：
 * 优先级：反义词【对冲】 > 近义词【同频】 > 词性接龙
 * 提示词（Blind Prompt）仅作独立赏金，不占主连携名额、不递增 posStreak。
 */
export function evaluateChains(
  current: DictionaryEntry,
  previous: DictionaryEntry | null,
  prevPosStreak: number,
  promptEntry: DictionaryEntry | null,
  promptHitsUsed: number,
  promptMaxHits: number,
): ChainResult {
  let primary: ChainResult['primary'] = 'none';
  let primaryLabel = '';
  let nextPosStreak = 0;

  if (previous) {
    if (isAntonym(previous, current)) {
      primary = 'ant';
      primaryLabel = '对冲 · 反义连携';
      nextPosStreak = 0;
    } else if (isSynonym(previous, current)) {
      primary = 'syn';
      primaryLabel = '同频 · 近义连携';
      nextPosStreak = 0;
    } else if (hasPosChain(previous.pos, current.pos)) {
      primary = 'pos';
      nextPosStreak = prevPosStreak + 1;
      primaryLabel = `词性接龙 ×${nextPosStreak}`;
    }
  }

  let promptHit = false;
  let promptLabel = '';
  if (promptEntry && promptHitsUsed < promptMaxHits) {
    if (
      isAntonym(promptEntry, current) ||
      isSynonym(promptEntry, current) ||
      hasPosChain(promptEntry.pos, current.pos)
    ) {
      promptHit = true;
      promptLabel = `提示词赏金 (${promptEntry.word})`;
    }
  }

  return {
    primary,
    primaryLabel,
    nextPosStreak,
    promptHit,
    promptLabel,
  };
}
