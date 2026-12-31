export type PartOfSpeech = 'n' | 'v' | 'adj' | 'adv' | 'det' | 'prep' | 'conj' | 'pron';
export type ExamTier = 'COMMON' | 'CET4' | 'CET6' | 'KY' | 'TOEFL' | 'IELTS';
export type ChunkKind = 'prefix' | 'root' | 'suffix' | 'word' | 'wild';
export type CardEnhancement = 'none' | 'gold' | 'glass' | 'steel' | 'bonus' | 'mult';
export type CardEdition = 'base' | 'foil' | 'holographic' | 'polychrome';
export type CardTactic = 'none' | 'lightning' | 'lucky' | 'bomb';

export type StorageKey =
  | 'rootdeck.dict.version'
  | 'rootdeck.save.version'
  | 'rootdeck.save.run'
  | 'rootdeck.save.meta';

export const STORAGE_KEYS = {
  DICT_VERSION: 'rootdeck.dict.version' as StorageKey,
  SAVE_VERSION: 'rootdeck.save.version' as StorageKey,
  SAVE_RUN: 'rootdeck.save.run' as StorageKey,
  SAVE_META: 'rootdeck.save.meta' as StorageKey,
} as const;

export const DICT_VERSION = '1.0.0';
export const SAVE_VERSION = '1';

export interface WordChunkCard {
  id: string;
  text: string;
  kind: ChunkKind;
  chips: number;
  enhancement: CardEnhancement;
  edition: CardEdition;
  tactic?: CardTactic;
  bombTurns?: number;
  fogged?: boolean;
  locked?: boolean;
  isWild?: boolean;
  wildPattern?: 'any1' | 'vowel' | 'any2';
}

export interface DictionaryEntry {
  word: string;
  zh: string;
  pos: PartOfSpeech[];
  tier: ExamTier;
  freqRank?: number;
  weight: number;
  synonyms?: string[];
  antonyms?: string[];
}

export type MorphRule = 'drop_e' | 'y_to_i' | 'double_consonant';

export interface WordCandidate {
  word: string;
  entry: DictionaryEntry;
  usedWildCount: number;
  mutated: boolean;
  morphRule?: MorphRule;
}

export type PrimaryChainKind = 'none' | 'ant' | 'syn' | 'pos';

export interface ChainResult {
  primary: PrimaryChainKind;
  primaryLabel: string;
  nextPosStreak: number;
  promptHit: boolean;
  promptLabel: string;
}

export interface PlayedWordRecord {
  id: string;
  word: string;
  entry: DictionaryEntry;
  usedWildCount: number;
  mutated: boolean;
  morphRule?: MorphRule;
  score: number;
  chips: number;
  mult: number;
  primaryChain: PrimaryChainKind;
  promptHit: boolean;
}

export type JokerTag = 'length' | 'exam' | 'chain' | 'sentence' | 'economy' | 'wild' | 'morph';

export interface JokerDef {
  id: string;
  name: string;
  desc: string;
  rarity: 'common' | 'uncommon' | 'rare';
  price: number;
  tags: JokerTag[];
}

export interface JokerState {
  def: JokerDef;
  counter: number; // 例如语法铁链永久累计倍率
}

export type ScoreEventKind =
  | 'init'
  | 'chunk_chips'
  | 'card_enhancement'
  | 'card_edition'
  | 'held_steel'
  | 'chain_primary'
  | 'prompt_bounty'
  | 'joker_trigger'
  | 'glass_break'
  | 'final_total';

export interface ScoreEvent {
  seq: number;
  kind: ScoreEventKind;
  sourceId?: string;
  label: string;
  deltaChips?: number;
  deltaMultAdd?: number;
  factorMult?: number;
  deltaGold?: number;
  chipsAfter: number;
  multAddAfter: number;
  multMulAfter: number;
  comboIndex?: number;
}

export interface ScoreResult {
  finalScore: number;
  chips: number;
  multAdd: number;
  multMul: number;
  totalMult: number;
  goldEarned: number;
  events: ScoreEvent[];
  brokenCardIds: string[];
  chain: ChainResult;
}

export type SentenceTier = 'NONE' | 'C' | 'B' | 'A' | 'S';

export interface SentenceMatchResult {
  tier: SentenceTier;
  label: string;
  multFactor: number;
  chipsPerWord: number;
  examBonusChips: number;
  bonusScore: number;
  matchedPos: PartOfSpeech[];
  usedWords: string[];
}

export type BossRule =
  | 'mute_prefix'
  | 'mute_suffix'
  | 'hand_minus_one'
  | 'require_chain_for_mul'
  | 'min_length_five'
  | 'no_wild_bonus'
  | 'double_penalty'
  | 'fog_card'
  | 'lock_card';

export interface BlindConfig {
  ante: number;
  level: number;
  name: string;
  targetScore: number;
  hands: number;
  discards: number;
  rewardGold: number;
  promptWord: string;
  promptMaxHits: number;
  bossRule?: BossRule;
  bossDesc?: string;
}

export type GamePhase =
  | 'MENU'
  | 'STARTER_JOKER'
  | 'BLIND_SELECT'
  | 'PLAYING'
  | 'SCORING'
  | 'SENTENCE_FORGE'
  | 'SHOP'
  | 'ROUND_WIN'
  | 'GAME_OVER';

export interface ShopItem {
  id: string;
  kind: 'joker' | 'enhance_pack';
  name: string;
  desc: string;
  price: number;
  sold: boolean;
  jokerDef?: JokerDef;
}

export interface GameState {
  phase: GamePhase;
  ante: number;
  blindIndex: number;
  blind: BlindConfig;
  score: number;
  gold: number;
  handsLeft: number;
  discardsLeft: number;
  promptHitsUsed: number;
  posStreak: number;
  deck: WordChunkCard[];
  hand: WordChunkCard[];
  selectedIds: string[];
  discardPile: WordChunkCard[];
  tray: PlayedWordRecord[];
  jokers: JokerState[];
  lastPlayed: PlayedWordRecord | null;
  bestWordScore: number;
  longestWord: string;
  wordsPlayedCount: number;
  playedHistory: Array<{ word: string; zh: string; score: number }>;
  comboLights: { adj: boolean; n: boolean; v: boolean; adv: boolean };
  lastComboBurst: string;
  shopItems: ShopItem[];
  rngState: number;
}
