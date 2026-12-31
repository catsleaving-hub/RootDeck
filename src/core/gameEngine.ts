import { getBlindConfig } from '../data/blinds';
import { createStarterDeck } from '../data/chunks';
import { DICTIONARY_MAP } from '../data/dictionary';
import { createRng, drawToHandSize } from './deck';
import { JOKER_DEFS } from './jokers';
import { computeScore } from './scoring';
import { evaluateSentence } from './sentence';
import type {
  CardEnhancement,
  DictionaryEntry,
  GameState,
  PlayedWordRecord,
  ScoreResult,
  SentenceMatchResult,
  ShopItem,
  WordCandidate,
  WordChunkCard,
} from './types';
import { findHintFromHand, matchWordCards } from './wordMatcher';
import type { HandHint } from './wordMatcher';

export const BASE_HAND_SIZE = 8;
export const SENTENCE_TRAY_CAPACITY = 6;
export const HINT_GOLD_COST = 3;
export const INVALID_WORD_GOLD_PENALTY = 0;
export const INVALID_WORD_CONSOLATION_SCORE = 15;

/**
 * 拼错出牌规则（不扣金币）：
 * - 消耗 1 次出牌机会
 * - 消耗本次打出的牌并从牌堆补发新牌
 * - 给予少量保底分（+15），保持正反馈节奏
 */
export function applyInvalidWordPenalty(
  state: GameState,
): { nextState: GameState; penalty: 'hand'; consolationScore: number; newCardIds: string[] } {
  const selectedSet = new Set(state.selectedIds);
  const consumed = state.hand.filter((c) => selectedSet.has(c.id));
  const kept = state.hand.filter((c) => !selectedSet.has(c.id));
  const prevHandIds = new Set(state.hand.map((c) => c.id));

  const nextSeed = (state.rngState + 1103515245) >>> 0;
  const rng = createRng(nextSeed);
  const drawn = drawToHandSize(
    state.deck,
    [...state.discardPile, ...consumed],
    kept,
    getHandSize(state),
    rng,
  );
  const newCardIds = drawn.hand.filter((c) => !prevHandIds.has(c.id)).map((c) => c.id);

  const nextHands = Math.max(0, state.handsLeft - 1);
  const nextState = resolveAfterScoring({
    ...state,
    score: state.score + INVALID_WORD_CONSOLATION_SCORE,
    handsLeft: nextHands,
    deck: drawn.deck,
    discardPile: drawn.discardPile,
    hand: drawn.hand,
    selectedIds: [],
    rngState: nextSeed,
  });

  return {
    nextState,
    penalty: 'hand',
    consolationScore: INVALID_WORD_CONSOLATION_SCORE,
    newCardIds,
  };
}
export const SHOP_REROLL_COST = 2;

export function generateShopItems(state: GameState, rng: () => number): ShopItem[] {
  const ownedIds = new Set(state.jokers.map((j) => j.def.id));
  const pool = JOKER_DEFS.filter((d) => !ownedIds.has(d.id));
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const items: ShopItem[] = shuffled.slice(0, 2).map((def, idx) => ({
    id: `shop_j_${def.id}_${idx}`,
    kind: 'joker',
    name: def.name,
    desc: def.desc,
    price: def.price,
    sold: false,
    jokerDef: def,
  }));
  items.push({
    id: `shop_pack_${Math.floor(rng() * 100000)}`,
    kind: 'enhance_pack',
    name: '词块强化包',
    desc: '随机为牌库 1 张普通牌赋予增强（镀金/玻璃/钢牌/橡木/荧光）',
    price: 4,
    sold: false,
  });
  return items;
}

export function enterShop(state: GameState): GameState {
  const nextSeed = (state.rngState + 31337) >>> 0;
  const rng = createRng(nextSeed);
  return {
    ...state,
    phase: 'SHOP',
    shopItems: generateShopItems(state, rng),
    rngState: nextSeed,
  };
}

export function rerollShop(state: GameState): GameState {
  if (state.phase !== 'SHOP' || state.gold < SHOP_REROLL_COST) return state;
  const nextSeed = (state.rngState + 9973) >>> 0;
  const rng = createRng(nextSeed);
  return {
    ...state,
    gold: state.gold - SHOP_REROLL_COST,
    shopItems: generateShopItems(state, rng),
    rngState: nextSeed,
  };
}

export function buyShopItem(
  state: GameState,
  itemId: string,
): { nextState: GameState; note: string } {
  if (state.phase !== 'SHOP') return { nextState: state, note: '' };
  const idx = state.shopItems.findIndex((x) => x.id === itemId && !x.sold);
  if (idx < 0) return { nextState: state, note: '' };
  const item = state.shopItems[idx];
  if (state.gold < item.price) return { nextState: state, note: '金币不足' };

  const nextItems = state.shopItems.map((x, i) => (i === idx ? { ...x, sold: true } : x));

  if (item.kind === 'joker' && item.jokerDef) {
    if (state.jokers.length >= 5) {
      return { nextState: state, note: '词灵槽已满（5/5）' };
    }
    return {
      nextState: {
        ...state,
        gold: state.gold - item.price,
        jokers: [...state.jokers, { def: item.jokerDef, counter: 0 }],
        shopItems: nextItems,
      },
      note: `已购入词灵：${item.jokerDef.name}`,
    };
  }

  // 强化包：随机强化牌库中 1 张普通卡
  const nextSeed = (state.rngState + 4241) >>> 0;
  const rng = createRng(nextSeed);
  const deckCopy = state.deck.map((c) => ({ ...c }));
  const plainIndices = deckCopy
    .map((c, i) => (c.enhancement === 'none' ? i : -1))
    .filter((i) => i >= 0);
  const enhPool: CardEnhancement[] = ['gold', 'glass', 'steel', 'bonus', 'mult'];
  const enhLabel: Record<CardEnhancement, string> = {
    none: '',
    gold: '镀金',
    glass: '玻璃',
    steel: '钢牌',
    bonus: '橡木',
    mult: '荧光',
  };
  let note = '牌库已强化';
  if (plainIndices.length > 0) {
    const pick = plainIndices[Math.floor(rng() * plainIndices.length)];
    const enh = enhPool[Math.floor(rng() * enhPool.length)];
    deckCopy[pick].enhancement = enh;
    note = `已将「${deckCopy[pick].text}」强化为 ${enhLabel[enh]}`;
  }
  return {
    nextState: {
      ...state,
      gold: state.gold - item.price,
      deck: deckCopy,
      shopItems: nextItems,
      rngState: nextSeed,
    },
    note,
  };
}

export function getHintCost(state: GameState): 'gold' | 'discard' | 'none' {
  if (state.gold >= HINT_GOLD_COST) return 'gold';
  if (state.discardsLeft > 0) return 'discard';
  return 'none';
}

export function requestHint(
  state: GameState,
): { nextState: GameState; hint: HandHint | null; paidBy: 'gold' | 'discard' | 'none' } {
  if (state.phase !== 'PLAYING') {
    return { nextState: state, hint: null, paidBy: 'none' };
  }
  const cost = getHintCost(state);
  if (cost === 'none') {
    return { nextState: state, hint: null, paidBy: 'none' };
  }
  const hint = findHintFromHand(state.hand);
  if (!hint) {
    return { nextState: state, hint: null, paidBy: 'none' };
  }
  return {
    nextState: {
      ...state,
      gold: cost === 'gold' ? state.gold - HINT_GOLD_COST : state.gold,
      discardsLeft: cost === 'discard' ? state.discardsLeft - 1 : state.discardsLeft,
    },
    hint,
    paidBy: cost,
  };
}

export function getHandSize(state: GameState): number {
  return state.blind.bossRule === 'hand_minus_one' ? BASE_HAND_SIZE - 1 : BASE_HAND_SIZE;
}

export function getPromptEntry(state: GameState): DictionaryEntry | null {
  return DICTIONARY_MAP.get(state.blind.promptWord.toLowerCase()) ?? null;
}

export function createInitialGameState(seed = Date.now(), blindIndex = 0): GameState {
  const rng = createRng(seed);
  const blind = getBlindConfig(blindIndex);
  const deck = createStarterDeck(rng);
  const handSize = blind.bossRule === 'hand_minus_one' ? BASE_HAND_SIZE - 1 : BASE_HAND_SIZE;
  const drawn = drawToHandSize(deck, [], [], handSize, rng);

  return {
    phase: 'PLAYING',
    ante: blind.ante,
    blindIndex,
    blind,
    score: 0,
    gold: 6,
    handsLeft: blind.hands,
    discardsLeft: blind.discards,
    promptHitsUsed: 0,
    posStreak: 0,
    deck: drawn.deck,
    hand: drawn.hand,
    selectedIds: [],
    discardPile: drawn.discardPile,
    tray: [],
    // 开局不再硬塞固定词灵牌，改为由玩家在 STARTER_JOKER 阶段自主选择
    jokers: [],
    lastPlayed: null,
    bestWordScore: 0,
    longestWord: '',
    wordsPlayedCount: 0,
    playedHistory: [],
    comboLights: { adj: false, n: false, v: false, adv: false },
    lastComboBurst: '',
    shopItems: [],
    rngState: seed >>> 0,
  };
}

export function getSelectedCards(state: GameState): WordChunkCard[] {
  const byId = new Map(state.hand.map((c) => [c.id, c]));
  return state.selectedIds
    .map((id) => byId.get(id))
    .filter((c): c is WordChunkCard => Boolean(c));
}

export function previewSelectedCandidates(state: GameState): WordCandidate[] {
  const selected = getSelectedCards(state);
  return matchWordCards(selected);
}

export function toggleSelectCard(state: GameState, cardId: string): GameState {
  if (state.phase !== 'PLAYING') return state;
  const target = state.hand.find((c) => c.id === cardId);
  if (!target) return state;
  if (target.locked) return state;
  if (target.fogged) {
    // 迷雾牌：首次点击先揭开迷雾
    return {
      ...state,
      hand: state.hand.map((c) => (c.id === cardId ? { ...c, fogged: false } : c)),
    };
  }
  const idx = state.selectedIds.indexOf(cardId);
  if (idx >= 0) {
    return {
      ...state,
      selectedIds: state.selectedIds.filter((id) => id !== cardId),
    };
  }
  return {
    ...state,
    selectedIds: [...state.selectedIds, cardId],
  };
}

export function clearSelection(state: GameState): GameState {
  if (state.phase !== 'PLAYING') return state;
  return { ...state, selectedIds: [] };
}

export function reorderSelectedCard(state: GameState, fromIndex: number, toIndex: number): GameState {
  if (state.phase !== 'PLAYING') return state;
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= state.selectedIds.length ||
    toIndex >= state.selectedIds.length ||
    fromIndex === toIndex
  ) {
    return state;
  }
  const next = [...state.selectedIds];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return { ...state, selectedIds: next };
}

export function discardSelected(state: GameState): GameState {
  if (state.phase !== 'PLAYING') return state;
  if (state.discardsLeft <= 0 || state.selectedIds.length === 0) return state;

  const selectedSet = new Set(state.selectedIds);
  const discarded = state.hand.filter((c) => selectedSet.has(c.id));
  const kept = state.hand.filter((c) => !selectedSet.has(c.id));

  const nextSeed = (state.rngState + 1013904223) >>> 0;
  const rng = createRng(nextSeed);
  const drawn = drawToHandSize(
    state.deck,
    [...state.discardPile, ...discarded],
    kept,
    getHandSize(state),
    rng,
  );

  return {
    ...state,
    discardsLeft: state.discardsLeft - 1,
    deck: drawn.deck,
    discardPile: drawn.discardPile,
    hand: drawn.hand,
    selectedIds: [],
    rngState: nextSeed,
  };
}

export function playCandidate(
  state: GameState,
  candidate: WordCandidate,
): { nextState: GameState; scoreResult: ScoreResult; record: PlayedWordRecord } {
  const selectedSet = new Set(state.selectedIds);
  const playedCards = getSelectedCards(state);
  const heldCards = state.hand.filter((c) => !selectedSet.has(c.id));
  const promptEntry = getPromptEntry(state);

  const nextSeed = (state.rngState + 1664525) >>> 0;
  const rng = createRng(nextSeed);

  const jokersCopy = state.jokers.map((j) => ({ ...j }));
  const scoreResult = computeScore({
    candidate,
    playedCards,
    heldCards,
    previousEntry: state.lastPlayed?.entry ?? null,
    prevPosStreak: state.posStreak,
    promptEntry,
    promptHitsUsed: state.promptHitsUsed,
    blind: state.blind,
    jokers: jokersCopy,
    handsLeft: state.handsLeft,
    gold: state.gold,
    rng,
  });

  const brokenSet = new Set(scoreResult.brokenCardIds);
  const survivedPlayed = playedCards.filter((c) => !brokenSet.has(c.id));

  const drawn = drawToHandSize(
    state.deck,
    [...state.discardPile, ...survivedPlayed],
    heldCards,
    getHandSize(state),
    rng,
  );

  const record: PlayedWordRecord = {
    id: `pw_${state.wordsPlayedCount + 1}_${candidate.word}`,
    word: candidate.word,
    entry: candidate.entry,
    usedWildCount: candidate.usedWildCount,
    mutated: candidate.mutated,
    morphRule: candidate.morphRule,
    score: scoreResult.finalScore,
    chips: scoreResult.chips,
    mult: scoreResult.totalMult,
    primaryChain: scoreResult.chain.primary,
    promptHit: scoreResult.chain.promptHit,
  };

  // 托盘容量上限 6 张，超额按 FIFO 保留最新 6 张
  const nextTray = [...state.tray, record];
  if (nextTray.length > SENTENCE_TRAY_CAPACITY) {
    nextTray.splice(0, nextTray.length - SENTENCE_TRAY_CAPACITY);
  }

  // 推进实时连招灯：点亮本词对应的词性灯；三灯全亮（adj + n + v）立刻炸一次连招奖励！
  const nextLights = { ...(state.comboLights ?? { adj: false, n: false, v: false, adv: false }) };
  let comboBurstGold = 0;
  let comboBurstDiscard = 0;
  let lastComboBurst = '';
  for (const p of candidate.entry.pos) {
    if (p === 'adj' || p === 'n' || p === 'v' || p === 'adv') {
      nextLights[p] = true;
    }
  }
  if (nextLights.adj && nextLights.n && nextLights.v) {
    comboBurstGold = 3;
    comboBurstDiscard = 1;
    lastComboBurst = '连招灯全亮! +3G +1弃牌';
    nextLights.adj = false;
    nextLights.n = false;
    nextLights.v = false;
  }

  // Boss 干扰技：迷雾怪/铁锁怪 & 炸弹倒计时
  const updatedHand = drawn.hand.map((c) => {
    const unlocked: WordChunkCard = { ...c, locked: false };
    if (unlocked.tactic === 'bomb' && unlocked.bombTurns !== undefined) {
      const nextTurns = unlocked.bombTurns - 1;
      if (nextTurns <= 0) {
        return { ...unlocked, tactic: 'none' as const, bombTurns: undefined };
      }
      return { ...unlocked, bombTurns: nextTurns };
    }
    return unlocked;
  });
  if (state.blind.bossRule === 'fog_card' && updatedHand.length > 0) {
    const idx = Math.floor(rng() * updatedHand.length);
    updatedHand[idx] = { ...updatedHand[idx], fogged: true };
  }
  if (state.blind.bossRule === 'lock_card' && updatedHand.length > 2) {
    const idx = Math.floor(rng() * updatedHand.length);
    updatedHand[idx] = { ...updatedHand[idx], locked: true };
  }

  const nextScore = state.score + scoreResult.finalScore;
  const nextHandsLeft = state.handsLeft - 1;
  const nextPromptHits = state.promptHitsUsed + (scoreResult.chain.promptHit ? 1 : 0);

  return {
    nextState: {
      ...state,
      score: nextScore,
      gold: state.gold + scoreResult.goldEarned + comboBurstGold,
      handsLeft: nextHandsLeft,
      discardsLeft: state.discardsLeft + comboBurstDiscard,
      promptHitsUsed: nextPromptHits,
      posStreak: scoreResult.chain.nextPosStreak,
      deck: drawn.deck,
      discardPile: drawn.discardPile,
      hand: updatedHand,
      selectedIds: [],
      tray: nextTray,
      jokers: jokersCopy,
      lastPlayed: record,
      bestWordScore: Math.max(state.bestWordScore, scoreResult.finalScore),
      longestWord:
        candidate.word.length > state.longestWord.length ? candidate.word : state.longestWord,
      wordsPlayedCount: state.wordsPlayedCount + 1,
      playedHistory: [
        ...(state.playedHistory ?? []),
        { word: candidate.word, zh: candidate.entry.zh, score: scoreResult.finalScore },
      ],
      comboLights: nextLights,
      lastComboBurst,
      rngState: nextSeed,
    },
    scoreResult,
    record,
  };
}

export function resolveAfterScoring(state: GameState): GameState {
  if (state.score >= state.blind.targetScore) {
    // 剩余出牌折算金币
    const bonusGold = state.blind.rewardGold + state.handsLeft;
    return {
      ...state,
      gold: state.gold + bonusGold,
      phase: 'ROUND_WIN',
    };
  }
  if (state.handsLeft <= 0) {
    if (state.tray.length >= 2) {
      return { ...state, phase: 'SENTENCE_FORGE' };
    }
    return { ...state, phase: 'GAME_OVER' };
  }
  return { ...state, phase: 'PLAYING' };
}

export function reorderTray(state: GameState, fromIndex: number, toIndex: number): GameState {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= state.tray.length ||
    toIndex >= state.tray.length ||
    fromIndex === toIndex
  ) {
    return state;
  }
  const next = [...state.tray];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return { ...state, tray: next };
}

export function finishSentenceForge(
  state: GameState,
  activeIds: string[],
): { nextState: GameState; result: SentenceMatchResult } {
  const byId = new Map(state.tray.map((r) => [r.id, r]));
  const ordered = activeIds
    .map((id) => byId.get(id))
    .filter((r): r is PlayedWordRecord => Boolean(r));

  const result = evaluateSentence(ordered);
  let bonus = result.bonusScore;
  const hasSentArch = state.jokers.some((j) => j.def.id === 'j_sent_arch');
  if (result.tier !== 'NONE' && hasSentArch) {
    bonus *= 2;
  }
  // 满载清屏炸分：造句托盘满 6 张且成句时，额外 ×1.5 爆发倍率
  const fullTrayOverdrive = state.tray.length >= SENTENCE_TRAY_CAPACITY && result.tier !== 'NONE';
  if (fullTrayOverdrive) {
    bonus = Math.round(bonus * 1.5);
  }

  const nextScore = state.score + bonus;
  const won = nextScore >= state.blind.targetScore;

  // 定案规则 A：未选中的词结算后一律直接作废，清空托盘
  return {
    nextState: {
      ...state,
      score: nextScore,
      gold: won ? state.gold + state.blind.rewardGold : state.gold,
      tray: [],
      phase: won ? 'ROUND_WIN' : 'GAME_OVER',
    },
    result: { ...result, bonusScore: bonus },
  };
}

export function startNextBlind(state: GameState): GameState {
  const nextIndex = state.blindIndex + 1;
  const blind = getBlindConfig(nextIndex);
  const nextSeed = (state.rngState + 7919) >>> 0;
  const rng = createRng(nextSeed);
  const allCards = [...state.deck, ...state.hand, ...state.discardPile];
  // 第 4 关（Ante 2）起逐步混入更多六级核心词根/后缀，以六级打底
  if (nextIndex === 3) {
    const seq = nextIndex * 100 + Math.floor(rng() * 50);
    allCards.push(
      { id: `cet6_${seq}_1`, text: 'disrupt', kind: 'root', chips: 32, enhancement: 'none', edition: 'base' },
      { id: `cet6_${seq}_2`, text: 'cred', kind: 'root', chips: 28, enhancement: 'mult', edition: 'base' },
      { id: `cet6_${seq}_3`, text: 'tion', kind: 'suffix', chips: 24, enhancement: 'none', edition: 'base' },
      { id: `cet6_${seq}_4`, text: 'inter', kind: 'prefix', chips: 28, enhancement: 'none', edition: 'base' },
    );
  }
  const shuffled = allCards.length > 0 ? allCards : createStarterDeck(rng);
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const handSize = blind.bossRule === 'hand_minus_one' ? BASE_HAND_SIZE - 1 : BASE_HAND_SIZE;
  const drawn = drawToHandSize(shuffled, [], [], handSize, rng);

  return {
    ...state,
    phase: 'PLAYING',
    ante: blind.ante,
    blindIndex: nextIndex,
    blind,
    score: 0,
    handsLeft: blind.hands,
    discardsLeft: blind.discards,
    promptHitsUsed: 0,
    posStreak: 0,
    deck: drawn.deck,
    discardPile: drawn.discardPile,
    hand: drawn.hand,
    selectedIds: [],
    tray: [],
    lastPlayed: null,
    comboLights: { adj: false, n: false, v: false, adv: false },
    lastComboBurst: '',
    rngState: nextSeed,
  };
}
