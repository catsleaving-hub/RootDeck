import { evaluateChains } from './chains';
import type {
  BlindConfig,
  DictionaryEntry,
  ExamTier,
  JokerState,
  ScoreEvent,
  ScoreResult,
  WordCandidate,
  WordChunkCard,
} from './types';

const EXAM_BASE_MULT_BONUS: Record<ExamTier, number> = {
  COMMON: 0,
  CET4: 1,
  CET6: 2,
  KY: 3,
  TOEFL: 3,
  IELTS: 3,
};

export interface ScoreInput {
  candidate: WordCandidate;
  playedCards: WordChunkCard[];
  heldCards: WordChunkCard[];
  previousEntry: DictionaryEntry | null;
  prevPosStreak: number;
  promptEntry: DictionaryEntry | null;
  promptHitsUsed: number;
  blind: BlindConfig;
  jokers: JokerState[];
  handsLeft?: number;
  gold?: number;
  rng: () => number;
}

/**
 * 确定性 6 步计分流水线（零 DOM 依赖）：
 * 1. 初始化 B_chips & B_mult（含考纲加成）
 * 2. 打出词块（从左到右）：C_chunks → 增强 → 版本（含 Boss 哑巴前缀/沉默后缀）
 * 3. 手牌留存（从左到右）：steel 钢牌 ×1.5
 * 4. 唯一主连携（ant > syn > pos）
 * 5. 提示词独立赏金（不计入主连携层数）
 * 6. 小丑牌（槽位从左到右，18 张全部实装）→ Boss 修正 → 玻璃碎裂判定 → 取整快照
 */
export function computeScore(input: ScoreInput): ScoreResult {
  const {
    candidate,
    playedCards,
    heldCards,
    previousEntry,
    prevPosStreak,
    promptEntry,
    promptHitsUsed,
    blind,
    jokers,
    handsLeft,
    gold = 0,
    rng,
  } = input;

  const events: ScoreEvent[] = [];
  let seq = 0;
  let comboIndex = 0;

  let chips = 5 * candidate.word.length;
  const examBonus = EXAM_BASE_MULT_BONUS[candidate.entry.tier] ?? 0;
  let multAdd = 1 + examBonus;
  let multMul = 1;
  let goldEarned = 0;
  const glassCandidates: WordChunkCard[] = [];
  const brokenCardIds: string[] = [];

  const pushEvent = (
    evt: Omit<ScoreEvent, 'seq' | 'chipsAfter' | 'multAddAfter' | 'multMulAfter'>,
  ): void => {
    events.push({
      seq: seq++,
      chipsAfter: chips,
      multAddAfter: multAdd,
      multMulAfter: Number(multMul.toFixed(4)),
      ...evt,
    });
  };

  // 步骤 1：初始化
  pushEvent({
    kind: 'init',
    label: examBonus > 0 ? `${candidate.entry.tier} +${examBonus}倍` : `词长 ${candidate.word.length}`,
    deltaChips: chips,
    deltaMultAdd: multAdd,
  });

  // 步骤 2：打出词块（从左到右）
  for (const card of playedCards) {
    const mutePrefix = blind.bossRule === 'mute_prefix' && card.kind === 'prefix';
    const muteSuffix = blind.bossRule === 'mute_suffix' && card.kind === 'suffix';
    if (mutePrefix) {
      pushEvent({
        kind: 'chunk_chips',
        sourceId: card.id,
        label: '哑巴前缀 0',
        deltaChips: 0,
      });
    } else if (muteSuffix) {
      pushEvent({
        kind: 'chunk_chips',
        sourceId: card.id,
        label: '沉默后缀 0',
        deltaChips: 0,
      });
    } else {
      chips += card.chips;
      pushEvent({
        kind: 'chunk_chips',
        sourceId: card.id,
        label: `+${card.chips}`,
        deltaChips: card.chips,
        comboIndex: comboIndex++,
      });
    }

    // 增强
    if (card.enhancement === 'bonus') {
      chips += 30;
      pushEvent({
        kind: 'card_enhancement',
        sourceId: card.id,
        label: '橡木 +30',
        deltaChips: 30,
        comboIndex: comboIndex++,
      });
    } else if (card.enhancement === 'mult') {
      multAdd += 4;
      pushEvent({
        kind: 'card_enhancement',
        sourceId: card.id,
        label: '荧光 +4倍',
        deltaMultAdd: 4,
        comboIndex: comboIndex++,
      });
    } else if (card.enhancement === 'gold') {
      goldEarned += 3;
      pushEvent({
        kind: 'card_enhancement',
        sourceId: card.id,
        label: '镀金 +3G',
        deltaGold: 3,
        comboIndex: comboIndex++,
      });
    } else if (card.enhancement === 'glass') {
      multMul *= 2;
      glassCandidates.push(card);
      pushEvent({
        kind: 'card_enhancement',
        sourceId: card.id,
        label: '玻璃 ×2',
        factorMult: 2,
        comboIndex: comboIndex++,
      });
    }

    // 版本
    if (card.edition === 'foil') {
      chips += 50;
      pushEvent({
        kind: 'card_edition',
        sourceId: card.id,
        label: '铜箔 +50',
        deltaChips: 50,
        comboIndex: comboIndex++,
      });
    } else if (card.edition === 'holographic') {
      multAdd += 10;
      pushEvent({
        kind: 'card_edition',
        sourceId: card.id,
        label: '全息 +10倍',
        deltaMultAdd: 10,
        comboIndex: comboIndex++,
      });
    } else if (card.edition === 'polychrome') {
      multMul *= 1.5;
      pushEvent({
        kind: 'card_edition',
        sourceId: card.id,
        label: '彩绘 ×1.5',
        factorMult: 1.5,
        comboIndex: comboIndex++,
      });
    }

    // 战术卡即时爆点（闪电 / 幸运 / 炸弹拆弹）
    if (card.tactic === 'lightning') {
      multMul *= 2;
      pushEvent({
        kind: 'card_enhancement',
        sourceId: card.id,
        label: '⚡闪电 ×2',
        factorMult: 2,
        comboIndex: comboIndex++,
      });
    } else if (card.tactic === 'lucky') {
      goldEarned += 4;
      pushEvent({
        kind: 'card_enhancement',
        sourceId: card.id,
        label: '幸运 +4G',
        deltaGold: 4,
        comboIndex: comboIndex++,
      });
    } else if (card.tactic === 'bomb') {
      chips += 40;
      goldEarned += 5;
      pushEvent({
        kind: 'card_enhancement',
        sourceId: card.id,
        label: '拆弹 +40 +5G',
        deltaChips: 40,
        deltaGold: 5,
        comboIndex: comboIndex++,
      });
    }
  }

  // 步骤 3：手牌留存钢牌（从左到右）
  for (const card of heldCards) {
    if (card.enhancement === 'steel') {
      multMul *= 1.5;
      pushEvent({
        kind: 'held_steel',
        sourceId: card.id,
        label: '钢牌 ×1.5',
        factorMult: 1.5,
        comboIndex: comboIndex++,
      });
    }
  }

  // 步骤 4：检测连携关系（仅作触发标记，不再白给基础加分；全部加成归入词灵牌）
  const chain = evaluateChains(
    candidate.entry,
    previousEntry,
    prevPosStreak,
    promptEntry,
    promptHitsUsed,
    blind.promptMaxHits,
  );
  if (chain.primary !== 'none') {
    pushEvent({
      kind: 'chain_primary',
      label: chain.primaryLabel,
    });
  }

  // 步骤 5：提示词独立赏金（不计入主连携层数）
  if (chain.promptHit) {
    goldEarned += 2;
    multAdd += 4;
    pushEvent({
      kind: 'prompt_bounty',
      label: '赏金 +2G +4倍',
      deltaGold: 2,
      deltaMultAdd: 4,
      comboIndex: comboIndex++,
    });
  }

  // 预计算两半构筑特征供词灵牌判定
  const heldEnhancedCount = heldCards.filter((c) => c.enhancement !== 'none').length;
  const wordLen = candidate.word.length;

  // 步骤 6：小丑牌（槽位从左到右）
  let glassBreakChance = 0.25;
  for (const joker of jokers) {
    const id = joker.def.id;
    if (id === 'j_short' && candidate.word.length <= 4) {
      chips += 40;
      multAdd += 4;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '短诗 +40 +4倍',
        deltaChips: 40,
        deltaMultAdd: 4,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_long' && candidate.word.length >= 8) {
      multAdd += 15;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '长卷 +15倍',
        deltaMultAdd: 15,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_giant' && candidate.word.length >= 10) {
      multMul *= 2.5;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '泰坦 ×2.5',
        factorMult: 2.5,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_cet4' && candidate.entry.tier === 'CET4') {
      chips += 30;
      multAdd += 3;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '四级 +30 +3倍',
        deltaChips: 30,
        deltaMultAdd: 3,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_cet6' && candidate.entry.tier === 'CET6') {
      multAdd += 12;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '六级 +12倍',
        deltaMultAdd: 12,
        comboIndex: comboIndex++,
      });
    } else if (
      id === 'j_kaoyan' &&
      ['CET6', 'KY', 'TOEFL', 'IELTS'].includes(candidate.entry.tier)
    ) {
      multMul *= 1.5;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '红宝书 ×1.5',
        factorMult: 1.5,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_chain_pos') {
      if (chain.primary === 'pos') {
        joker.counter += 2;
      }
      if (joker.counter > 0) {
        multAdd += joker.counter;
        pushEvent({
          kind: 'joker_trigger',
          sourceId: id,
          label: `铁链 +${joker.counter}倍`,
          deltaMultAdd: joker.counter,
          comboIndex: comboIndex++,
        });
      }
    } else if (id === 'j_syn_echo' && chain.primary === 'syn') {
      multAdd += 16;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '同义 +16倍',
        deltaMultAdd: 16,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_ant_clash' && chain.primary === 'ant') {
      multMul *= 2.5;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '反义 ×2.5',
        factorMult: 2.5,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_combo_gold' && chain.primary !== 'none') {
      goldEarned += 2;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '连胜 +2G',
        deltaGold: 2,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_morph_master' && wordLen % 2 === 1) {
      multMul *= 1.5;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '奇数 ×1.5',
        factorMult: 1.5,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_vowel_spring' && wordLen % 2 === 0) {
      chips += 35;
      multAdd += 6;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '对称 +35 +6倍',
        deltaChips: 35,
        deltaMultAdd: 6,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_affix_duet' && heldEnhancedCount > 0) {
      const addC = heldEnhancedCount * 12;
      const addM = heldEnhancedCount * 2;
      chips += addC;
      multAdd += addM;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: `双翼 +${addC} +${addM}倍`,
        deltaChips: addC,
        deltaMultAdd: addM,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_patch_smith' && gold >= 5) {
      const multGain = Math.min(15, Math.floor(gold / 5) * 3);
      multAdd += multGain;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: `复利 +${multGain}倍`,
        deltaMultAdd: multGain,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_glass_safe' && glassCandidates.length > 0) {
      glassBreakChance = 0.1;
      chips += 15 * glassCandidates.length;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: `钢化 +${15 * glassCandidates.length}`,
        deltaChips: 15 * glassCandidates.length,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_gold_nib' && candidate.word.length >= 6) {
      goldEarned += 1;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '金笔 +1G',
        deltaGold: 1,
        comboIndex: comboIndex++,
      });
    } else if (id === 'j_echo_dice' && chain.primary !== 'none') {
      if (chain.primary === 'ant') {
        multMul *= 2;
        pushEvent({
          kind: 'chain_primary',
          sourceId: id,
          label: '回声再触发! ×2',
          factorMult: 2,
          comboIndex: comboIndex++,
        });
      } else if (chain.primary === 'syn') {
        multAdd += 12;
        pushEvent({
          kind: 'chain_primary',
          sourceId: id,
          label: '回声再触发! +12倍',
          deltaMultAdd: 12,
          comboIndex: comboIndex++,
        });
      } else {
        const bonus = 4 * chain.nextPosStreak;
        multAdd += bonus;
        pushEvent({
          kind: 'chain_primary',
          sourceId: id,
          label: `回声再触发! +${bonus}倍`,
          deltaMultAdd: bonus,
          comboIndex: comboIndex++,
        });
      }
    } else if (id === 'j_all_in' && handsLeft === 1) {
      multMul *= 2.5;
      pushEvent({
        kind: 'joker_trigger',
        sourceId: id,
        label: '孤注一掷! ×2.5',
        factorMult: 2.5,
        comboIndex: comboIndex++,
      });
    }
  }

  // Boss 限制收尾
  if (blind.bossRule === 'require_chain_for_mul' && chain.primary === 'none') {
    multMul = 1;
  }
  if (blind.bossRule === 'no_wild_bonus' && candidate.usedWildCount > 0) {
    multAdd = Math.max(1, Math.floor(multAdd / 2));
    pushEvent({
      kind: 'joker_trigger',
      label: '纯净考场 倍率减半',
    });
  }
  if (blind.bossRule === 'min_length_five' && candidate.word.length < 5) {
    multMul *= 0.5;
    pushEvent({
      kind: 'joker_trigger',
      label: '长词审判 ×0.5',
      factorMult: 0.5,
    });
  }

  // 玻璃碎裂判定
  for (const glassCard of glassCandidates) {
    if (rng() < glassBreakChance) {
      brokenCardIds.push(glassCard.id);
      pushEvent({
        kind: 'glass_break',
        sourceId: glassCard.id,
        label: '玻璃碎裂!',
      });
    }
  }

  const totalMult = multAdd * multMul;
  const finalScore = Math.round(chips * totalMult);

  pushEvent({
    kind: 'final_total',
    label: `${finalScore}`,
  });

  return {
    finalScore,
    chips,
    multAdd,
    multMul,
    totalMult,
    goldEarned,
    events,
    brokenCardIds,
    chain,
  };
}
