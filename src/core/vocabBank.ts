import type { DictionaryEntry, PartOfSpeech } from './types';

export type BankSelection = {
  gk: boolean;
  cet4: boolean;
  cet6: boolean;
  custom: boolean;
};

export interface CustomWordEntry {
  word: string;
  zh: string;
  pos: PartOfSpeech[];
  addedDate: string; // YYYY-MM-DD
}

export const CUSTOM_WORDS_KEY = 'rootdeck.custom_words.v1';
export const BANK_SELECTION_KEY = 'rootdeck.bank_selection.v1';

export const DEFAULT_BANK_SELECTION: BankSelection = {
  gk: false,
  cet4: true,
  cet6: false,
  custom: true,
};

function todayStr(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 解析玩家粘贴或上传的自定义词表（零联网，支持多种常见格式）：
 * - `abandon 放弃`
 * - `abandon,放弃`
 * - `abandon\t放弃`
 * - `abandon - 放弃`
 * - `abandon`（自动复用内置词典短义或标为“自定义词”）
 * - JSON 数组 `[{ word, zh, pos }]`
 */
export interface ImportParseReport {
  entries: CustomWordEntry[];
  skippedCount: number;
  errorReason?: string;
}

/**
 * 带详细失败原因诊断的导入解析器（纯本地离线）
 */
export function parseCustomWordsWithReport(
  raw: string,
  builtinMap?: Map<string, DictionaryEntry>,
  dateOverride?: string,
): ImportParseReport {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { entries: [], skippedCount: 0, errorReason: '内容为空，请先粘贴单词或选择文件' };
  }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return { entries: [], skippedCount: 0, errorReason: 'JSON 根节点必须是数组 [...]' };
      }
      const entries = parseCustomWordsInput(trimmed, builtinMap, dateOverride);
      if (entries.length === 0) {
        return {
          entries: [],
          skippedCount: parsed.length,
          errorReason: 'JSON 中未找到合法的 word 字段（需 4–14 位纯英文字母）',
        };
      }
      return { entries, skippedCount: Math.max(0, parsed.length - entries.length) };
    } catch {
      return { entries: [], skippedCount: 0, errorReason: 'JSON 格式解析失败，请检查逗号、引号或括号' };
    }
  }

  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const entries = parseCustomWordsInput(trimmed, builtinMap, dateOverride);
  if (entries.length === 0) {
    return {
      entries: [],
      skippedCount: lines.length,
      errorReason: '未识别到合法单词：每行需以 4–14 位纯英文字母开头（如：abandon 放弃）',
    };
  }
  return { entries, skippedCount: Math.max(0, lines.length - entries.length) };
}

export function parseCustomWordsInput(
  raw: string,
  builtinMap?: Map<string, DictionaryEntry>,
  dateOverride?: string,
): CustomWordEntry[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const addedDate = dateOverride ?? todayStr();
  const results = new Map<string, CustomWordEntry>();

  // 尝试 JSON 格式
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as Array<{
        word?: string;
        zh?: string;
        meaning?: string;
        trans?: string;
        pos?: PartOfSpeech[];
      }>;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const w = (item.word ?? '').trim().toLowerCase();
          if (!/^[a-z]{3,16}$/.test(w)) continue;
          const builtin = builtinMap?.get(w);
          const zh = (item.zh ?? item.meaning ?? item.trans ?? builtin?.zh ?? '自定义词')
            .trim()
            .slice(0, 14);
          const pos = Array.isArray(item.pos) && item.pos.length > 0
            ? item.pos
            : (builtin?.pos ?? ['n', 'v']);
          results.set(w, { word: w, zh, pos, addedDate });
        }
        return Array.from(results.values());
      }
    } catch {
      // 解析失败回退按行文本解析
    }
  }

  // 按行文本解析
  const lines = trimmed.split(/\r?\n/);
  for (const line of lines) {
    const clean = line.trim();
    if (!clean) continue;
    // 支持 tab / 逗号 / 空格 / 横线 / 冒号分隔
    const match = clean.match(/^([A-Za-z]{4,14})(?:[\t,，:：\-—\s]+(.+))?$/);
    if (!match) continue;
    const w = match[1].toLowerCase();
    const rawZh = (match[2] ?? '').trim();
    const builtin = builtinMap?.get(w);
    const zh = (rawZh || builtin?.zh || '自定义词').slice(0, 14);
    const pos = builtin?.pos ?? ['n', 'v'];
    results.set(w, { word: w, zh, pos, addedDate });
  }

  return Array.from(results.values());
}

/**
 * 叠加合并自定义词库（按小写单词去重，新导入更新释义与日期，旧词保留）
 */
export function mergeCustomWords(
  existing: CustomWordEntry[],
  incoming: CustomWordEntry[],
): { merged: CustomWordEntry[]; addedCount: number; updatedCount: number } {
  const map = new Map<string, CustomWordEntry>();
  for (const item of existing) {
    map.set(item.word.toLowerCase(), item);
  }
  let addedCount = 0;
  let updatedCount = 0;
  for (const item of incoming) {
    const key = item.word.toLowerCase();
    if (map.has(key)) {
      updatedCount++;
    } else {
      addedCount++;
    }
    map.set(key, { ...item, word: key });
  }
  return {
    merged: Array.from(map.values()),
    addedCount,
    updatedCount,
  };
}

export function customEntriesToDictionaryEntries(custom: CustomWordEntry[]): DictionaryEntry[] {
  return custom.map((c) => ({
    word: c.word.toLowerCase(),
    zh: c.zh,
    pos: c.pos,
    tier: 'CET4',
    weight: 95,
    freqRank: 100,
  }));
}

export function loadCustomWords(): CustomWordEntry[] {
  try {
    const raw = localStorage.getItem(CUSTOM_WORDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomWords(words: CustomWordEntry[]): void {
  try {
    localStorage.setItem(CUSTOM_WORDS_KEY, JSON.stringify(words));
  } catch {
    // 忽略受限环境
  }
}

export function loadBankSelection(): BankSelection {
  try {
    const raw = localStorage.getItem(BANK_SELECTION_KEY);
    if (!raw) return { ...DEFAULT_BANK_SELECTION };
    const parsed = JSON.parse(raw) as Partial<BankSelection>;
    const next: BankSelection = {
      gk: parsed.gk ?? false,
      cet4: parsed.cet4 ?? true,
      cet6: parsed.cet6 ?? false,
      custom: parsed.custom ?? true,
    };
    if (!next.gk && !next.cet4 && !next.cet6 && !next.custom) {
      return { ...DEFAULT_BANK_SELECTION };
    }
    return next;
  } catch {
    return { ...DEFAULT_BANK_SELECTION };
  }
}

export function saveBankSelection(sel: BankSelection): void {
  try {
    localStorage.setItem(BANK_SELECTION_KEY, JSON.stringify(sel));
  } catch {
    // 忽略受限环境
  }
}
