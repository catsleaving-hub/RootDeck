import { createStarterDeck, HALF_WORD_PAIRS, makeHalfCard } from '../data/chunks';
import type { WordChunkCard } from './types';
import { hasPlayableWord } from './wordMatcher';

/**
 * 轻量确定性 PRNG（Mulberry32），便于测试与可复现模拟
 */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleCards<T>(items: T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 两半四六级发牌器（彻底告别死局与单字母垃圾手牌）：
 * - 补满手牌至 handSize（默认 8 张 = 4 对清晰可读的半词卡片）；
 * - 始终保证当前手牌中至少包含 1 组可直接拼出的完整四六级词（实际多数为 3~4 对！）；
 * - 抽取后打乱手牌展示顺序，让玩家享受“一眼扫出两半 → 拍桌炸分”的爽感！
 */
export function drawToHandSize(
  deck: WordChunkCard[],
  discardPile: WordChunkCard[],
  currentHand: WordChunkCard[],
  handSize: number,
  rng: () => number,
): { deck: WordChunkCard[]; discardPile: WordChunkCard[]; hand: WordChunkCard[] } {
  let nextDeck = [...deck];
  let nextDiscard = [...discardPile];
  let nextHand = [...currentHand];

  const refillIfNeeded = (): void => {
    if (nextDeck.length < 2 && nextDiscard.length > 0) {
      nextDeck = shuffleCards([...nextDeck, ...nextDiscard], rng);
      nextDiscard = [];
    }
    if (nextDeck.length < 2) {
      nextDeck = [...nextDeck, ...createStarterDeck(rng)];
    }
  };

  // 成对从牌库取两半词卡（因为 deck 本身按 left/right 相邻成对存放或补抽）
  while (nextHand.length + 2 <= handSize) {
    refillIfNeeded();
    const pairIdx = Math.floor(rng() * Math.max(1, HALF_WORD_PAIRS.length));
    const pair = HALF_WORD_PAIRS[pairIdx];
    const usedTexts = new Set(nextHand.map((c) => c.text.toLowerCase()));
    if (usedTexts.has(pair.left) || usedTexts.has(pair.right)) {
      // 跳过重复半词，保持手牌清爽
      const fallback = HALF_WORD_PAIRS.find(
        (p) => !usedTexts.has(p.left) && !usedTexts.has(p.right),
      );
      if (fallback) {
        nextHand.push(makeHalfCard(fallback.left, 'left', fallback.chipsLeft, rng));
        nextHand.push(makeHalfCard(fallback.right, 'right', fallback.chipsRight, rng));
      } else {
        break;
      }
    } else {
      nextHand.push(makeHalfCard(pair.left, 'left', pair.chipsLeft, rng));
      nextHand.push(makeHalfCard(pair.right, 'right', pair.chipsRight, rng));
    }
  }

  // 若手牌上限为奇数（如 Boss 极简考场 7 张），再补 1 张
  if (nextHand.length < handSize) {
    refillIfNeeded();
    const extra = nextDeck.pop();
    if (extra) nextHand.push(extra);
  }

  // 兜底保证绝对可解
  if (!hasPlayableWord(nextHand) && nextHand.length >= 2) {
    const pair = HALF_WORD_PAIRS[Math.floor(rng() * HALF_WORD_PAIRS.length)];
    nextHand[0] = makeHalfCard(pair.left, 'left', pair.chipsLeft, rng);
    nextHand[1] = makeHalfCard(pair.right, 'right', pair.chipsRight, rng);
  }

  // 打乱手牌顺序，不要把左右两半紧挨着摆在一起
  nextHand = shuffleCards(nextHand, rng);

  return { deck: nextDeck, discardPile: nextDiscard, hand: nextHand };
}
