import type { BlindConfig } from '../core/types';

/**
 * 大学生实用难度曲线（以小丑牌节奏校准目标分）：
 * - Ante 1（第 1–3 关）：四级（CET-4）为主，单手约 150-300 分，需连携/造句通关
 * - Ante 2（第 4–6 关）：逐步混入六级（CET-6）核心词根词
 * - Ante 3+（第 7 关起）：六级（CET-6）打底，进阶构筑挑战
 */
export const BLINDS: BlindConfig[] = [
  {
    ante: 1,
    level: 1,
    name: '晨光草地 · 小盲注',
    targetScore: 900,
    hands: 5,
    discards: 3,
    rewardGold: 6,
    promptWord: 'create',
    promptMaxHits: 2,
  },
  {
    ante: 1,
    level: 2,
    name: '橡木营地 · 大盲注',
    targetScore: 1500,
    hands: 5,
    discards: 3,
    rewardGold: 8,
    promptWord: 'respect',
    promptMaxHits: 2,
  },
  {
    ante: 1,
    level: 3,
    name: '青铜祭坛 · Boss',
    targetScore: 2400,
    hands: 5,
    discards: 3,
    rewardGold: 11,
    promptWord: 'support',
    promptMaxHits: 2,
    bossRule: 'mute_prefix',
    bossDesc: '哑巴前缀：本关前缀牌不计基础筹码',
  },
  {
    ante: 2,
    level: 4,
    name: '雾林书屋 · 小盲注',
    targetScore: 5000,
    hands: 5,
    discards: 3,
    rewardGold: 10,
    promptWord: 'inspect',
    promptMaxHits: 2,
  },
  {
    ante: 2,
    level: 5,
    name: '石桥集市 · 大盲注',
    targetScore: 9000,
    hands: 5,
    discards: 3,
    rewardGold: 12,
    promptWord: 'construct',
    promptMaxHits: 2,
  },
  {
    ante: 2,
    level: 6,
    name: '回声塔楼 · Boss',
    targetScore: 14500,
    hands: 5,
    discards: 2,
    rewardGold: 15,
    promptWord: 'disrupt',
    promptMaxHits: 2,
    bossRule: 'require_chain_for_mul',
    bossDesc: '对立面：未触发主连携时乘法倍率封顶 1',
  },
  {
    ante: 3,
    level: 7,
    name: '学者长廊 · 小盲注',
    targetScore: 24000,
    hands: 5,
    discards: 2,
    rewardGold: 14,
    promptWord: 'transform',
    promptMaxHits: 2,
  },
  {
    ante: 3,
    level: 8,
    name: '钟楼高台 · 大盲注',
    targetScore: 40000,
    hands: 5,
    discards: 2,
    rewardGold: 17,
    promptWord: 'predictable',
    promptMaxHits: 2,
  },
  {
    ante: 3,
    level: 9,
    name: '苍穹圣殿 · Boss',
    targetScore: 62000,
    hands: 5,
    discards: 2,
    rewardGold: 22,
    promptWord: 'credible',
    promptMaxHits: 2,
    bossRule: 'hand_minus_one',
    bossDesc: '极简考场：本关手牌上限 -1',
  },
];

const ENDLESS_PROMPTS = ['predict', 'inspect', 'construct', 'disrupt', 'transform', 'credible'];
const ENDLESS_BOSSES: Array<{ rule: BlindConfig['bossRule']; desc: string }> = [
  { rule: 'mute_prefix', desc: '哑巴前缀：本关前缀牌不计基础筹码' },
  { rule: 'mute_suffix', desc: '沉默后缀：本关后缀牌不计基础筹码' },
  { rule: 'require_chain_for_mul', desc: '对立面：未触发主连携时乘法倍率封顶 1' },
  { rule: 'min_length_five', desc: '长词审判：词长 < 5 时得分 ×0.5' },
  { rule: 'no_wild_bonus', desc: '纯净考场：使用补丁时加法倍率减半' },
  { rule: 'double_penalty', desc: '严苛监考：拼错惩罚翻倍为 -4G' },
  { rule: 'hand_minus_one', desc: '极简考场：本关手牌上限 -1' },
];

export function getBlindConfig(index: number): BlindConfig {
  if (index < BLINDS.length) {
    return { ...BLINDS[index] };
  }
  const extra = index - BLINDS.length + 1;
  const isBoss = extra % 3 === 0;
  const boss = isBoss ? ENDLESS_BOSSES[Math.floor(extra / 3) % ENDLESS_BOSSES.length] : undefined;
  return {
    ante: 3 + Math.ceil(extra / 3),
    level: index + 1,
    name: `无尽荒野 · 第 ${index + 1} 关${isBoss ? ' Boss' : ''}`,
    targetScore: Math.round(24000 * Math.pow(1.6, extra)),
    hands: 5,
    discards: 2,
    rewardGold: 18 + extra * 2,
    promptWord: ENDLESS_PROMPTS[index % ENDLESS_PROMPTS.length],
    promptMaxHits: 2,
    bossRule: boss?.rule,
    bossDesc: boss?.desc,
  };
}
