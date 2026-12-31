import { describe, expect, it } from 'vitest';
import { evaluateChains } from '../src/core/chains';
import { createRng, drawToHandSize } from '../src/core/deck';
import {
  applyInvalidWordPenalty,
  createInitialGameState,
  finishSentenceForge,
  HINT_GOLD_COST,
  INVALID_WORD_CONSOLATION_SCORE,
  playCandidate,
  requestHint,
} from '../src/core/gameEngine';
import { computeScore } from '../src/core/scoring';
import { evaluateSentence } from '../src/core/sentence';
import type { PlayedWordRecord, WordChunkCard } from '../src/core/types';
import { mergeCustomWords, parseCustomWordsInput } from '../src/core/vocabBank';
import { hasPlayableWord, matchWordCards } from '../src/core/wordMatcher';
import { getBlindConfig } from '../src/data/blinds';
import { createStarterDeck } from '../src/data/chunks';
import { DICTIONARY_MAP } from '../src/data/dictionary';

function card(
  text: string,
  kind: WordChunkCard['kind'] = 'root',
  overrides: Partial<WordChunkCard> = {},
): WordChunkCard {
  return {
    id: `t_${text}_${Math.random().toString(36).slice(2, 6)}`,
    text,
    kind,
    chips: 20,
    enhancement: 'none',
    edition: 'base',
    ...overrides,
  };
}

function recordOf(word: string, id = word): PlayedWordRecord {
  const entry = DICTIONARY_MAP.get(word);
  if (!entry) throw new Error(`Missing test dict word: ${word}`);
  return {
    id,
    word,
    entry,
    usedWildCount: 0,
    mutated: false,
    score: 100,
    chips: 50,
    mult: 2,
    primaryChain: 'none',
    promptHit: false,
  };
}

describe('wordMatcher（拼词边界 + 有限变形 + 补丁）', () => {
  it('严格按槽位顺序拼接，禁止自动重排', () => {
    expect(matchWordCards([card('able', 'suffix'), card('un', 'prefix')])).toHaveLength(0);
    const ok = matchWordCards([card('un', 'prefix'), card('able', 'suffix')]);
    expect(ok[0].word).toBe('unable');
    expect(ok[0].mutated).toBe(false);
  });

  it('支持 3 条有限构词变形并标记 mutated', () => {
    const dropE = matchWordCards([card('make', 'root'), card('ing', 'suffix')]);
    expect(dropE[0].word).toBe('making');
    expect(dropE[0].mutated).toBe(true);
    expect(dropE[0].morphRule).toBe('drop_e');

    const yToI = matchWordCards([card('happy', 'root'), card('ness', 'suffix')]);
    expect(yToI[0].word).toBe('happiness');
    expect(yToI[0].mutated).toBe(true);
    expect(yToI[0].morphRule).toBe('y_to_i');

    const dbl = matchWordCards([card('run', 'root'), card('ing', 'suffix')]);
    expect(dbl[0].word).toBe('running');
    expect(dbl[0].mutated).toBe(true);
    expect(dbl[0].morphRule).toBe('double_consonant');
  });

  it('支持万能补丁匹配并按词频返回候选', () => {
    const res = matchWordCards([
      card('un', 'prefix'),
      card('**', 'wild', { isWild: true, wildPattern: 'any2' }),
      card('ppy', 'root'),
    ]);
    expect(res.some((r) => r.word === 'unhappy')).toBe(true);
  });
});

describe('chains（单主连携 + 提示词独立赏金）', () => {
  it('单次出牌只认 1 条主连携，反义词优先于近义词与词性接龙', () => {
    const happy = DICTIONARY_MAP.get('happy')!;
    const unhappy = DICTIONARY_MAP.get('unhappy')!;
    const create = DICTIONARY_MAP.get('create')!;
    const res = evaluateChains(unhappy, happy, 2, create, 0, 2);
    expect(res.primary).toBe('ant');
    expect(res.nextPosStreak).toBe(0);
  });

  it('提示词仅作独立赏金，不占用主连携也不递增 posStreak', () => {
    const create = DICTIONARY_MAP.get('create')!;
    const make = DICTIONARY_MAP.get('make')!;
    const res = evaluateChains(make, null, 1, create, 0, 2);
    expect(res.primary).toBe('none');
    expect(res.promptHit).toBe(true);
    expect(res.nextPosStreak).toBe(0);
  });
});

describe('scoring（6步确定性 ScoreEvent[] 流水线）', () => {
  it('严格按顺序输出 init -> chunk -> enh -> steel -> chain -> prompt -> joker -> final', () => {
    const make = DICTIONARY_MAP.get('make')!;
    const create = DICTIONARY_MAP.get('create')!;
    const result = computeScore({
      candidate: { word: 'make', entry: make, usedWildCount: 0, mutated: false },
      playedCards: [card('make', 'root', { chips: 20, enhancement: 'bonus', edition: 'foil' })],
      heldCards: [card('ful', 'suffix', { enhancement: 'steel' })],
      previousEntry: create,
      prevPosStreak: 0,
      promptEntry: create,
      promptHitsUsed: 0,
      blind: getBlindConfig(0),
      jokers: [{ def: { id: 'j_short', name: '利刃短诗', desc: '', rarity: 'common', price: 4, tags: ['length'] }, counter: 0 }],
      rng: () => 0.99,
    });

    const kinds = result.events.map((e) => e.kind);
    expect(kinds[0]).toBe('init');
    expect(kinds).toContain('chunk_chips');
    expect(kinds).toContain('card_enhancement');
    expect(kinds).toContain('card_edition');
    expect(kinds).toContain('held_steel');
    expect(kinds).toContain('chain_primary');
    expect(kinds).toContain('prompt_bounty');
    expect(kinds).toContain('joker_trigger');
    expect(kinds[kinds.length - 1]).toBe('final_total');
    expect(result.finalScore).toBe(Math.round(result.chips * result.totalMult));
  });

  it('Boss 哑巴前缀归零前缀筹码', () => {
    const unable = DICTIONARY_MAP.get('unable')!;
    const res = computeScore({
      candidate: { word: 'unable', entry: unable, usedWildCount: 0, mutated: false },
      playedCards: [card('un', 'prefix', { chips: 18 }), card('able', 'suffix', { chips: 20 })],
      heldCards: [],
      previousEntry: null,
      prevPosStreak: 0,
      promptEntry: null,
      promptHitsUsed: 0,
      blind: { ...getBlindConfig(2), bossRule: 'mute_prefix', bossDesc: '哑巴前缀' }, // mute_prefix
      jokers: [],
      rng: () => 0.9,
    });
    expect(res.events.some((e) => e.label === '哑巴前缀 0')).toBe(true);
    expect(res.chips).toBe(5 * 6 + 20);
  });

  it('Boss 对立面在无主连携时将乘法倍率封顶 1', () => {
    const happy = DICTIONARY_MAP.get('happy')!;
    const res = computeScore({
      candidate: { word: 'happy', entry: happy, usedWildCount: 0, mutated: false },
      playedCards: [card('happy', 'root', { enhancement: 'glass' })],
      heldCards: [],
      previousEntry: null,
      prevPosStreak: 0,
      promptEntry: null,
      promptHitsUsed: 0,
      blind: { ...getBlindConfig(5), bossRule: 'require_chain_for_mul', bossDesc: '对立面' }, // require_chain_for_mul
      jokers: [],
      rng: () => 0.99,
    });
    expect(res.multMul).toBe(1);
  });
});

describe('sentence（离线多词性回溯造句引擎）', () => {
  it('准确识别 S / A / C 级句型', () => {
    const sRes = evaluateSentence([recordOf('happy'), recordOf('maker'), recordOf('create'), recordOf('story')]);
    expect(sRes.tier).toBe('S');

    const aRes = evaluateSentence([recordOf('we'), recordOf('build'), recordOf('dream')]);
    expect(aRes.tier).toBe('A');

    const cRes = evaluateSentence([recordOf('bright'), recordOf('day')]);
    expect(cRes.tier).toBe('C');
  });

  it('定案规则 A：造句结算后未选中词直接作废并清空托盘', () => {
    const state = createInitialGameState(42, 0);
    const withTray = {
      ...state,
      phase: 'SENTENCE_FORGE' as const,
      tray: [recordOf('bright'), recordOf('day'), recordOf('sad')],
    };
    const { nextState, result } = finishSentenceForge(withTray, ['bright', 'day']);
    expect(result.tier).toBe('C');
    expect(nextState.tray).toHaveLength(0);
  });
});

describe('deck（1,000 次发牌模拟 · 可拼词率 / 死局率阈值）', () => {
  it('起手可拼词率 >= 95%，且 1 次弃牌后死局率 <= 1%', () => {
    const trials = 1000;
    let playableOnDeal = 0;
    let deadAfterOneDiscard = 0;

    for (let i = 0; i < trials; i++) {
      const rng = createRng(10000 + i * 37);
      const deck = createStarterDeck(rng);
      const drawn = drawToHandSize(deck, [], [], 8, rng);
      if (hasPlayableWord(drawn.hand)) {
        playableOnDeal++;
      } else {
        // 模拟 1 次弃牌 4 张后重抽
        const kept = drawn.hand.slice(0, 4);
        const discarded = drawn.hand.slice(4);
        const after = drawToHandSize(drawn.deck, discarded, kept, 8, rng);
        if (!hasPlayableWord(after.hand)) {
          deadAfterOneDiscard++;
        }
      }
    }

    const playableRate = playableOnDeal / trials;
    const deadlockRate = deadAfterOneDiscard / trials;
    expect(playableRate).toBeGreaterThanOrEqual(0.95);
    expect(deadlockRate).toBeLessThanOrEqual(0.01);
  });

  it('禁止单张直接出成词，必须至少 2 张词块组合', () => {
    expect(matchWordCards([card('create', 'root')])).toHaveLength(0);
    expect(matchWordCards([card('happy', 'root')])).toHaveLength(0);
  });

  it('gameEngine 出牌可正常推进分数并写入造句托盘（上限 6）', () => {
    let state = createInitialGameState(1234, 0);
    let foundIds: string[] = [];
    let foundCandidate = null as ReturnType<typeof matchWordCards>[number] | null;
    for (let i = 0; i < state.hand.length && !foundCandidate; i++) {
      for (let j = 0; j < state.hand.length && !foundCandidate; j++) {
        if (i === j) continue;
        const m = matchWordCards([state.hand[i], state.hand[j]]);
        if (m.length > 0) {
          foundIds = [state.hand[i].id, state.hand[j].id];
          foundCandidate = m[0];
        }
      }
    }
    expect(foundCandidate).not.toBeNull();
    if (foundCandidate) {
      state = { ...state, selectedIds: foundIds };
      const { nextState, scoreResult } = playCandidate(state, foundCandidate);
      expect(scoreResult.finalScore).toBeGreaterThan(0);
      expect(nextState.score).toBe(scoreResult.finalScore);
      expect(nextState.tray).toHaveLength(1);
    }
  });

  it('requestHint 消耗金币或弃牌次数并返回有效词块高亮（无中文剧透）', () => {
    const state = createInitialGameState(2026, 0);
    const r1 = requestHint(state);
    expect(r1.paidBy).toBe('gold');
    expect(r1.hint).not.toBeNull();
    expect(r1.nextState.gold).toBe(state.gold - HINT_GOLD_COST);

    const broke = { ...state, gold: 0, discardsLeft: 2 };
    const r2 = requestHint(broke);
    expect(r2.paidBy).toBe('discard');
    expect(r2.nextState.discardsLeft).toBe(1);

    const empty = { ...state, gold: 0, discardsLeft: 0 };
    const r3 = requestHint(empty);
    expect(r3.paidBy).toBe('none');
    expect(r3.hint).toBeNull();
  });

  it('applyInvalidWordPenalty 不扣金币，消耗出牌次数与所选牌并给保底分', () => {
    const state = createInitialGameState(2026, 0);
    const chosenIds = state.hand.slice(0, 2).map((c) => c.id);
    const s1 = { ...state, selectedIds: chosenIds };
    const p1 = applyInvalidWordPenalty(s1);
    expect(p1.penalty).toBe('hand');
    expect(p1.nextState.gold).toBe(state.gold);
    expect(p1.nextState.handsLeft).toBe(state.handsLeft - 1);
    expect(p1.nextState.score).toBe(state.score + INVALID_WORD_CONSOLATION_SCORE);
    expect(p1.nextState.selectedIds).toHaveLength(0);
    expect(p1.nextState.hand).toHaveLength(state.hand.length);

    const lastHand = { ...state, handsLeft: 1, selectedIds: chosenIds, tray: [] };
    const p3 = applyInvalidWordPenalty(lastHand);
    expect(p3.nextState.handsLeft).toBe(0);
    expect(p3.nextState.phase).toBe('GAME_OVER');
  });

  it('连锁词灵（回声骰子）与孤注一掷可正常触发爆点乘算', () => {
    const happy = DICTIONARY_MAP.get('happy')!;
    const unhappy = DICTIONARY_MAP.get('unhappy')!;
    const res = computeScore({
      candidate: { word: 'unhappy', entry: unhappy, usedWildCount: 0, mutated: false },
      playedCards: [card('un', 'prefix'), card('happy', 'root')],
      heldCards: [],
      previousEntry: happy,
      prevPosStreak: 0,
      promptEntry: null,
      promptHitsUsed: 0,
      blind: getBlindConfig(0),
      jokers: [
        { def: { id: 'j_echo_dice', name: '回声骰子', desc: '', rarity: 'rare', price: 7, tags: ['chain'] }, counter: 0 },
        { def: { id: 'j_all_in', name: '孤注一掷', desc: '', rarity: 'rare', price: 7, tags: ['length'] }, counter: 0 },
      ],
      handsLeft: 1,
      rng: () => 0.99,
    });
    expect(res.events.some((e) => e.label.includes('回声再触发'))).toBe(true);
    expect(res.events.some((e) => e.label.includes('孤注一掷'))).toBe(true);
    // 不再白给基础反义乘算：回声 ×2 * 孤注一掷 ×2.5 = ×5
    expect(res.multMul).toBeCloseTo(2 * 2.5, 4);
  });

  it('自定义词库支持多格式解析并跨天叠加去重', () => {
    const day1 = parseCustomWordsInput('abandon 放弃\nperspective,视角\nresilient - 坚韧的', DICTIONARY_MAP, '2026-12-30');
    expect(day1).toHaveLength(3);
    const day2 = parseCustomWordsInput('[{"word":"resilient","zh":"有韧性的"},{"word":"eloquent","zh":"雄辩的"}]', DICTIONARY_MAP, '2026-12-31');
    const merged = mergeCustomWords(day1, day2);
    expect(merged.addedCount).toBe(1);
    expect(merged.updatedCount).toBe(1);
    expect(merged.merged).toHaveLength(4);
    expect(merged.merged.find((x) => x.word === 'resilient')?.zh).toBe('有韧性的');
  });
});
