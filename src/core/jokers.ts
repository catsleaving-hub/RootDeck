import type { JokerDef, JokerState } from './types';

/**
 * 18 张全实装词灵牌（小丑牌）— 每一张都在 scoring.ts / gameEngine.ts 中真实生效
 */
export const JOKER_DEFS: JokerDef[] = [
  // —— 长度流 ——
  {
    id: 'j_short',
    name: '利刃短诗',
    desc: '词长≤4时 +40筹码 +4倍率',
    rarity: 'common',
    price: 4,
    tags: ['length'],
  },
  {
    id: 'j_long',
    name: '长卷之书',
    desc: '词长≥8时 +15倍率',
    rarity: 'common',
    price: 5,
    tags: ['length'],
  },
  {
    id: 'j_giant',
    name: '词典泰坦',
    desc: '词长≥10时 ×2.5倍率',
    rarity: 'rare',
    price: 8,
    tags: ['length'],
  },

  // —— 考纲流 ——
  {
    id: 'j_cet4',
    name: '四级基石',
    desc: '四级词 +30筹码 +3倍率',
    rarity: 'common',
    price: 4,
    tags: ['exam'],
  },
  {
    id: 'j_cet6',
    name: '六级金盾',
    desc: '六级词 +12倍率',
    rarity: 'uncommon',
    price: 6,
    tags: ['exam'],
  },
  {
    id: 'j_kaoyan',
    name: '考研红宝书',
    desc: '六级/考研/雅托词 ×1.5倍率',
    rarity: 'uncommon',
    price: 6,
    tags: ['exam'],
  },

  // —— 连携流 ——
  {
    id: 'j_chain_pos',
    name: '语法铁链',
    desc: '每次词性接龙 永久+1倍率',
    rarity: 'common',
    price: 5,
    tags: ['chain'],
  },
  {
    id: 'j_syn_echo',
    name: '同义回响',
    desc: '近义【同频】额外 +14倍率',
    rarity: 'uncommon',
    price: 6,
    tags: ['chain'],
  },
  {
    id: 'j_ant_clash',
    name: '反义暴击',
    desc: '反义【对冲】额外 ×2倍率',
    rarity: 'rare',
    price: 7,
    tags: ['chain'],
  },
  {
    id: 'j_combo_gold',
    name: '连胜钱袋',
    desc: '触发任意主连携 +2金币',
    rarity: 'common',
    price: 5,
    tags: ['chain', 'economy'],
  },

  // —— 节奏与对称流（适配两半切词） ——
  {
    id: 'j_morph_master',
    name: '奇数暴击',
    desc: '单词长度为奇数时 ×1.5倍率',
    rarity: 'uncommon',
    price: 6,
    tags: ['length'],
  },
  {
    id: 'j_vowel_spring',
    name: '对称美学',
    desc: '单词长度为偶数时 +35筹码 +6倍',
    rarity: 'common',
    price: 4,
    tags: ['length'],
  },
  {
    id: 'j_affix_duet',
    name: '晶莹双翼',
    desc: '手牌每留1张增强卡 +12筹码 +2倍',
    rarity: 'rare',
    price: 7,
    tags: ['economy'],
  },

  // —— 增强与经济流 ——
  {
    id: 'j_patch_smith',
    name: '复利学者',
    desc: '每持有5金币 +3倍率(上限+15)',
    rarity: 'common',
    price: 5,
    tags: ['economy'],
  },
  {
    id: 'j_glass_safe',
    name: '钢化玻璃',
    desc: '玻璃碎裂率降至10% 且+15筹码',
    rarity: 'uncommon',
    price: 5,
    tags: ['economy'],
  },
  {
    id: 'j_gold_nib',
    name: '黄金笔锋',
    desc: '词长≥6时每次出牌 +1金币',
    rarity: 'common',
    price: 4,
    tags: ['economy', 'length'],
  },

  // —— 造句与失控爆点流 ——
  {
    id: 'j_echo_dice',
    name: '回声骰子',
    desc: '触发主连携时 额外再结算一次连携',
    rarity: 'rare',
    price: 7,
    tags: ['chain'],
  },
  {
    id: 'j_all_in',
    name: '孤注一掷',
    desc: '最后1次出牌时 本手×2.5倍率',
    rarity: 'rare',
    price: 7,
    tags: ['length'],
  },
  {
    id: 'j_sent_arch',
    name: '造句建筑师',
    desc: '回合末造句成功 总分×2',
    rarity: 'uncommon',
    price: 6,
    tags: ['sentence'],
  },
];

export function createStarterJokers(): JokerState[] {
  // 开局即能体验到连锁爽点：短诗 + 语法铁链 + 回声骰子
  const starterIds = ['j_short', 'j_chain_pos', 'j_echo_dice'];
  return starterIds
    .map((id) => JOKER_DEFS.find((d) => d.id === id))
    .filter((d): d is JokerDef => Boolean(d))
    .map((def) => ({ def, counter: 0 }));
}
