import type { PartOfSpeech, PlayedWordRecord, SentenceMatchResult, SentenceTier } from './types';

const TIER_RANK: Record<SentenceTier, number> = {
  NONE: 0,
  C: 1,
  B: 2,
  A: 3,
  S: 4,
};

const POS_PRIORITY: PartOfSpeech[] = ['v', 'n', 'adj', 'adv', 'det', 'pron', 'prep', 'conj'];
const EXAM_BONUS_TIERS = new Set(['CET6', 'KY', 'TOEFL', 'IELTS']);

function posRank(pos: PartOfSpeech): number {
  const idx = POS_PRIORITY.indexOf(pos);
  return idx === -1 ? 99 : idx;
}

interface TemplateRule {
  tier: Exclude<SentenceTier, 'NONE'>;
  label: string;
  multFactor: number;
  chipsPerWord: number;
  match: (seq: PartOfSpeech[]) => boolean;
}

function consumeAdj(seq: PartOfSpeech[], idx: number): number {
  while (idx < seq.length && seq[idx] === 'adj') idx++;
  return idx;
}

function matchFullCompound(seq: PartOfSpeech[]): boolean {
  if (seq.length < 3) return false;
  let i = 0;
  if (seq[i] === 'det') i++;
  i = consumeAdj(seq, i);
  if (seq[i] !== 'n' && seq[i] !== 'pron') return false;
  i++;
  if (seq[i] === 'adv') i++;
  if (seq[i] !== 'v') return false;
  i++;
  if (seq[i] === 'det') i++;
  i = consumeAdj(seq, i);
  if (seq[i] !== 'n' && seq[i] !== 'pron') return false;
  i++;
  if (seq[i] === 'adv') i++;
  return i === seq.length && seq.length >= 4;
}

function matchSVOorSVC(seq: PartOfSpeech[]): boolean {
  if (seq.length < 3) return false;
  // (pron|n) v (det)? (adj)* n
  {
    let i = 0;
    if (seq[i] === 'det') i++;
    if (seq[i] === 'pron' || seq[i] === 'n') {
      i++;
      if (seq[i] === 'v') {
        i++;
        if (seq[i] === 'det') i++;
        i = consumeAdj(seq, i);
        if (seq[i] === 'n' && i === seq.length - 1) return true;
      }
    }
  }
  // (det)? n v (adv)? adj
  {
    let i = 0;
    if (seq[i] === 'det') i++;
    if (seq[i] === 'n' || seq[i] === 'pron') {
      i++;
      if (seq[i] === 'v') {
        i++;
        if (seq[i] === 'adv') i++;
        if (seq[i] === 'adj' && i === seq.length - 1) return true;
      }
    }
  }
  return false;
}

function matchSVAdv(seq: PartOfSpeech[]): boolean {
  let i = 0;
  if (seq[i] === 'det') i++;
  i = consumeAdj(seq, i);
  if (seq[i] !== 'n' && seq[i] !== 'pron') return false;
  i++;
  if (seq[i] !== 'v') return false;
  i++;
  if (seq[i] !== 'adv') return false;
  i++;
  return i === seq.length;
}

function matchCorePhrase(seq: PartOfSpeech[]): boolean {
  if (seq.length === 2) {
    const key = `${seq[0]}+${seq[1]}`;
    return ['adj+n', 'adv+v', 'v+n', 'v+adv', 'adv+adj', 'det+n', 'pron+v'].includes(key);
  }
  if (seq.length === 3) {
    const key = `${seq[0]}+${seq[1]}+${seq[2]}`;
    return ['det+adj+n', 'adj+adj+n', 'adv+adj+n', 'v+adj+n', 'v+det+n', 'pron+adv+v'].includes(key);
  }
  return false;
}

const TEMPLATES: TemplateRule[] = [
  { tier: 'S', label: 'S级 · 完整复合句', multFactor: 2.8, chipsPerWord: 45, match: matchFullCompound },
  { tier: 'A', label: 'A级 · 主谓宾/主系表', multFactor: 2.2, chipsPerWord: 35, match: matchSVOorSVC },
  { tier: 'B', label: 'B级 · 主谓修饰句', multFactor: 1.8, chipsPerWord: 25, match: matchSVAdv },
  { tier: 'C', label: 'C级 · 有效核心短语', multFactor: 1.35, chipsPerWord: 15, match: matchCorePhrase },
];

function posPrioritySum(seq: PartOfSpeech[]): number {
  return seq.reduce((acc, p, idx) => acc + posRank(p) * (seq.length - idx), 0);
}

/**
 * 离线造句语法模板匹配引擎（多词性回溯消歧优先级）：
 * 1. 模板等级：S > A > B > C
 * 2. 参与单词数：越多越优
 * 3. 默认词性优先级：v > n > adj > adv > det > pron > prep > conj
 */
export function evaluateSentence(records: PlayedWordRecord[]): SentenceMatchResult {
  const empty: SentenceMatchResult = {
    tier: 'NONE',
    label: '未成句',
    multFactor: 1,
    chipsPerWord: 0,
    examBonusChips: 0,
    bonusScore: 0,
    matchedPos: [],
    usedWords: records.map((r) => r.word),
  };

  if (records.length < 2) return empty;

  let bestRule: TemplateRule | null = null;
  let bestSeq: PartOfSpeech[] = [];

  const chosen: PartOfSpeech[] = [];

  function backtrack(idx: number): void {
    if (idx === records.length) {
      for (const rule of TEMPLATES) {
        if (rule.match(chosen)) {
          const better =
            !bestRule ||
            TIER_RANK[rule.tier] > TIER_RANK[bestRule.tier] ||
            (TIER_RANK[rule.tier] === TIER_RANK[bestRule.tier] &&
              posPrioritySum(chosen) < posPrioritySum(bestSeq));
          if (better) {
            bestRule = rule;
            bestSeq = [...chosen];
          }
          break;
        }
      }
      return;
    }

    const posList = records[idx].entry.pos;
    for (const p of posList) {
      chosen.push(p);
      backtrack(idx + 1);
      chosen.pop();
    }
  }

  backtrack(0);

  if (!bestRule) return empty;

  const matchedRule: TemplateRule = bestRule;
  const examCount = records.filter((r) => EXAM_BONUS_TIERS.has(r.entry.tier)).length;
  const examBonusChips = examCount * 30;
  const baseChips = records.length * matchedRule.chipsPerWord + examBonusChips;
  const bonusScore = Math.round(baseChips * matchedRule.multFactor * 1.6);

  return {
    tier: matchedRule.tier,
    label: matchedRule.label,
    multFactor: matchedRule.multFactor,
    chipsPerWord: matchedRule.chipsPerWord,
    examBonusChips,
    bonusScore,
    matchedPos: bestSeq,
    usedWords: records.map((r) => r.word),
  };
}
