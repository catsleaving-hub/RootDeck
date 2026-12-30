# 03 · 数据与数值规范（Data & Scoring Spec）

## 1. 计分核心公式与结算先后顺序

### 1.1 变量定义与公式

| 变量 | 含义 | 初值/来源 |
| :--- | :--- | :--- |
| `B_chips` | 基础筹码 | `10 × 单词字母数` |
| `C_chunks` | 词块筹码之和 | 打出词块卡的 `chips` 总和（Boss 规则可归零某类） |
| `C_bonus` | 加成筹码之和 | 卡牌增强 `bonus`、版本 `foil`、小丑 `+筹码` 等 |
| `B_mult` | 基础倍率 | `1 + 考纲等级加成` |
| `M_add` | 加法倍率之和 | 卡牌增强 `mult`、版本 `holographic`、主连携 `+倍率`、提示词 `+倍率`、小丑 `+倍率` |
| `M_mul` | 乘法倍率之积 | 卡牌增强 `glass`、留存 `steel`、版本 `polychrome`、主连携 `×倍率`、小丑 `×倍率`（无触发时为 `1`） |

$$\text{单次出牌得分} = \text{round}\!\left( (B_{\text{chips}} + C_{\text{chunks}} + C_{\text{bonus}}) \times \big( (B_{\text{mult}} + M_{\text{add}}) \times M_{\text{mul}} \big) \right)$$

> **重要语义**：所有加法倍率（`M_add`）先与 `B_mult` 相加，再统一与全部乘法倍率之积（`M_mul`）相乘，最终结果四舍五入取整。

### 1.2 严格结算先后顺序（对应 `ScoreEvent[]`）

1. **初始化阶段**：写入 `B_chips`、`B_mult`（含考纲加成）。
2. **打出词块阶段（从左到右逐张）**：
   - 该卡 `chips` → 增强（`bonus` / `mult` / `gold` / `glass`）→ 版本（`foil` / `holographic` / `polychrome`）。
3. **手牌留存阶段（从左到右逐张）**：
   - 结算未打出的 `steel` 钢牌（`×1.5`）。
4. **主连携阶段（最多仅 1 条）**：
   - 严格按 `反义词【对冲】 > 近义词【同频】 > 词性接龙` 优先级判定并只触发 1 条。
5. **提示词赏金阶段（独立目标）**：
   - 命中本回合提示词关系时发放赏金（`+2` 金币 & `+4` 倍率），**不计入主连携层数**。
6. **小丑牌阶段（槽位从左到右逐张）→ 终局收尾**：
   - 依次触发满足条件的小丑牌钩子（包含修改玻璃碎裂概率的小丑牌）。
   - 执行最终得分取整、写入造句托盘，并对标记碎裂的 `glass` 卡牌执行移除。

### 1.3 考纲、连携与赏金数值（初稿）

- **考纲等级加成（计入 `B_mult`）**：`COMMON +0` / `CET4 +1` / `CET6 +2` / `KY +3` / `TOEFL 或 IELTS +4`。
- **主连携加成（单手最多 1 条）**：
  - 反义词【对冲】：`M_mul ×= 1.5`
  - 近义词【同频】：`M_add += 6`
  - 词性接龙（连续第 `k` 次）：`M_add += 2 × k`
- **提示词赏金（独立目标）**：默认每关最多触发 `2` 次，每次 `+2` 金币 & `M_add += 4`。

## 2. 核心数据结构（TypeScript 接口蓝图）

```ts
export type PartOfSpeech = 'n' | 'v' | 'adj' | 'adv' | 'det' | 'prep' | 'conj' | 'pron';
export type ExamTier = 'COMMON' | 'CET4' | 'CET6' | 'KY' | 'TOEFL' | 'IELTS';
export type ChunkKind = 'prefix' | 'root' | 'suffix' | 'word' | 'wild';
export type CardEnhancement = 'none' | 'gold' | 'glass' | 'steel' | 'bonus' | 'mult';
export type CardEdition = 'base' | 'foil' | 'holographic' | 'polychrome';

export interface WordChunkCard {
  id: string;
  text: string;           // 如 "un", "predict", "able", "*"
  kind: ChunkKind;
  chips: number;          // 基础筹码
  enhancement: CardEnhancement;
  edition: CardEdition;
  isWild?: boolean;       // 万能补丁标记
  wildPattern?: 'any1' | 'vowel' | 'any2';
}

export interface DictionaryEntry {
  word: string;           // 小写原词
  zh: string;             // 简洁中文短义（≤ 10 汉字，仅显示这一项！）
  pos: PartOfSpeech[];    // 支持多词性，按常见度从高到低排列
  tier: ExamTier;         // 最高考纲标签
  freqRank?: number;      // 语料库词频排名（越小越常见，用于补丁多解排序）
  weight: number;         // 发牌/提示词抽取权重（正整数，默认 1–100）
  synonyms?: string[];    // 近义词列表
  antonyms?: string[];    // 反义词列表
}

export interface PlayedWordRecord {
  word: string;
  entry: DictionaryEntry;
  usedWildCount: number;
  score: number;
  chips: number;
  mult: number;
  chains: ('pos' | 'syn' | 'ant' | 'prompt')[];
}

export interface JokerDef {
  id: string;
  name: string;
  desc: string;
  rarity: 'common' | 'uncommon' | 'rare';
  price: number;
  tags: ('length' | 'exam' | 'chain' | 'sentence' | 'economy' | 'wild')[];
}
```

## 3. 首批核心小丑牌（MVP 12 张规划）

| ID | 名称 | 流派 | 效果（初稿） | 稀有度 |
| :--- | :--- | :--- | :--- | :--- |
| `j_long` | 长卷之书 | 长度流 | 单词长度 ≥ 9 时，`+15` 倍率 | 常见 |
| `j_giant` | 词典泰坦 | 长度流 | 单词长度 ≥ 11 时，`×2.5` 倍率 | 稀有 |
| `j_short` | 利刃短诗 | 长度流 | 单词长度 ≤ 4 时，`+40` 筹码，`+4` 倍率 | 常见 |
| `j_kaoyan` | 考研红宝书 | 考纲流 | 命中考研/六级词时，`×1.5` 倍率 | 罕见 |
| `j_ielts` | 雅思通行证 | 考纲流 | 命中雅思/托福词时，`×2.2` 倍率 | 稀有 |
| `j_chain_pos` | 语法铁链 | 连携流 | 每次触发词性接龙，永久 `+1` 倍率 | 常见 |
| `j_syn_echo` | 同义回响 | 连携流 | 触发近义词【同频】时，额外 `+12` 倍率 | 罕见 |
| `j_ant_clash` | 反义暴击 | 连携流 | 触发反义词【对冲】时，`×2` 倍率 | 稀有 |
| `j_sent_arch` | 造句建筑师 | 造句流 | 回合末造句成功时，总造句分 `×2` | 罕见 |
| `j_patch_smith` | 补丁铁匠 | 补丁流 | 每次使用万能补丁拼词成功，获得 `+2` 金币 | 常见 |
| `j_glass_safe` | 钢化玻璃 | 增强流 | 玻璃牌碎裂概率降至 10%，且每次玻璃结算 `+10` 筹码 | 罕见 |
| `j_combo_gold` | 连胜钱袋 | 经济流 | 连续 2 手触发任意连携，获得 `+3` 金币 | 常见 |

## 4. 离线造句语法模板引擎（无大模型方案）

回合末，玩家把造句托盘中的单词拖拽排好序，按每个词的 `pos[]`（支持多词性回溯匹配）校验是否命中下列任一模板：

| 句型等级 | 名称 | 示例词性模板 | 奖励倍率（初稿） |
| :--- | :--- | :--- | :--- |
| S | 完整复合句 | `(det)? (adj)* n (adv)? v (det)? (adj)* n (adv)?` | `×2.8` + 每词 `+45` 筹码 |
| A | 完整主谓宾/主系表 | `(pron\|n) v (det)? (adj)* n` / `(det)? n v (adv)? adj` | `×2.2` + 每词 `+35` 筹码 |
| B | 完整主谓+修饰 | `(det)? (adj)* n v adv` / `pron v adv` | `×1.8` + 每词 `+25` 筹码 |
| C | 有效核心短语 | `adj n` / `adv v` / `v n` / `v adv` / `adv adj` | `×1.35` + 每词 `+15` 筹码 |

- **多词性回溯消歧优先级**（当参与造句的单词拥有多个 `pos[]` 时）：
  1. **模板等级优先**：命中 `S > A > B > C` 中最高等级。
  2. **参与词数优先**：同等级下取参与单词数量最多的匹配方案。
  3. **默认词性优先级**：以上仍并列时，按词性优先级 **`v > n > adj > adv > det > pron > prep > conj`** 取最先命中者；若仍并列，采用词典 `entry.pos[0]`。
- **额外加分**：参与造句的单词中，每包含 1 个 `CET6/KY/TOEFL/IELTS` 词，造句总筹码额外 `+30`。
- **交互体验**：玩家拖拽时，托盘下方实时显示当前排序的命中状态预览（如 `未成句` / `C级短语 ×1.35` / `S级完整句 ×2.8`），爽感直接拉满！

## 5. 盲注目标分参考曲线（待模拟器调优初稿，非终值）

| 层级 (Ante) | 小盲注 | 大盲注 | Boss 盲注 | Boss 示例效果 |
| :--- | :--- | :--- | :--- | :--- |
| Ante 1 | 250 | 450 | 700 | 「哑巴前缀」本关前缀牌不计 `C_chunks` |
| Ante 2 | 1,200 | 2,000 | 3,200 | 「极简考场」手牌上限 -1 |
| Ante 3 | 5,000 | 8,500 | 14,000 | 「对立面」未触发反义词或词性接龙时 `M_mul` 封顶 `1` |
| Ante 4+ | 指数增长 | 指数增长 | 指数增长 | 无尽挑战随机组合词缀 |

## 6. 词库构建与 MVP 种子词块防死局约束（纯离线）

- **MVP 阶段（Phase 1）**：精选 **400–600** 个高频大学生词（覆盖四六级/考研/托福/雅思代表词），带完整中文短义、词性、`weight` 权重、精选近反义词簇。
- **扩展阶段（Phase 4）**：利用开源离线英语词典数据脚本清洗生成 `20,000+` 词条的压缩 JSON（保留 `word, zh, pos, tier, freqRank, weight`），体积控制在 `1.5 MB` 以内，打包进 `.apk` 和 `.exe` 秒开零卡顿。
- **MVP 种子词块防死局约束**：
  1. **初始牌库构成配比**：前缀 `15%`、词根/核心块 `30%`、后缀 `25%`、独立短词 `20%`、万能补丁 `10%`（所有种子词根至少与 `≥ 3` 个词缀构成合法词典词）。
  2. **发牌可解性校验**：每次补满手牌（8 张）后，本地轻量校验器检查当前手牌是否至少存在 **`≥ 2` 个可拼合法词**（或至少 `1` 个合法词且手牌中含 `≥ 1` 张 `word` 独立词）。
  3. **保底兜底**：若未达标，最多自动重洗补抽 **3 次**；仍未达标则强制从牌堆/补丁池换入 **1 张 `any1` 万能补丁牌 + 1 张高频 `root/word` 牌**，确保极低死局率。
