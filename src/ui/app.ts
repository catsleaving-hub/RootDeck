import { SoundEngine } from '../audio/sfx';
import {
  applyInvalidWordPenalty,
  buyShopItem,
  clearSelection,
  createInitialGameState,
  discardSelected,
  enterShop,
  finishSentenceForge,
  getHintCost,
  getPromptEntry,
  getSelectedCards,
  HINT_GOLD_COST,
  playCandidate,
  previewSelectedCandidates,
  reorderSelectedCard,
  reorderTray,
  requestHint,
  rerollShop,
  resolveAfterScoring,
  SHOP_REROLL_COST,
  startNextBlind,
  toggleSelectCard,
} from '../core/gameEngine';
import { getBlindConfig } from '../data/blinds';
import { syncActiveVocabBank } from '../data/chunks';
import { DICTIONARY_MAP } from '../data/dictionary';
import {
  loadBankSelection,
  loadCustomWords,
  mergeCustomWords,
  parseCustomWordsWithReport,
  saveBankSelection,
  saveCustomWords,
} from '../core/vocabBank';
import type { BankSelection, CustomWordEntry } from '../core/vocabBank';
import { evaluateSentence } from '../core/sentence';
import { DICT_VERSION, SAVE_VERSION, STORAGE_KEYS } from '../core/types';
import { JOKER_DEFS } from '../core/jokers';
import type {
  GameState,
  JokerDef,
  ScoreEvent,
  SentenceMatchResult,
  WordCandidate,
  WordChunkCard,
} from '../core/types';
import { ParticleLayer } from './particles';

const ENH_LABEL: Record<WordChunkCard['enhancement'], string> = {
  none: '',
  gold: '镀金',
  glass: '玻璃',
  steel: '钢牌',
  bonus: '橡木',
  mult: '荧光',
};

const ED_LABEL: Record<WordChunkCard['edition'], string> = {
  base: '',
  foil: '铜箔',
  holographic: '全息',
  polychrome: '彩绘',
};

const ENH_DESC: Record<WordChunkCard['enhancement'], string> = {
  none: '',
  gold: '镀金：打出结算时 +3 金币',
  glass: '玻璃：×2 倍率，但结算后 25% 碎裂',
  steel: '钢牌：留在手牌中未打出时 ×1.5 倍率',
  bonus: '橡木：打出结算时 +30 筹码',
  mult: '荧光：打出结算时 +4 加法倍率',
};

const ED_DESC: Record<WordChunkCard['edition'], string> = {
  base: '',
  foil: '铜箔版本：+50 筹码',
  holographic: '全息版本：+10 加法倍率',
  polychrome: '彩绘版本：×1.5 倍率',
};

function formatNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 100_000) return `${(n / 1000).toFixed(1)}k`;
  return Math.round(n).toLocaleString('en-US');
}

/** Nocturne 极光毛玻璃背景层（无像素块，漂浮青绿极光 + 细腻噪点） */
const AURORA_BACKDROP = `
<div class="noc-backdrop" aria-hidden="true">
  <div class="noc-radial"></div>
  <div class="noc-orb o1"></div>
  <div class="noc-orb o2"></div>
  <div class="noc-orb o3"></div>
  <div class="noc-vignette"></div>
  <div class="noc-noise"></div>
</div>
`;

export class RootDeckApp {
  private root: HTMLElement;
  private sfx = new SoundEngine();
  private particles: ParticleLayer | null = null;
  private state: GameState;

  private activeCandidateIndex = 0;
  private displayChips = 0;
  private displayMult = 0;
  private eventText = '';
  private toastText = '';
  private toastTimer: number | null = null;
  private invalidShake = false;
  private scoringSkip = false;
  private pulsingJokerId: string | null = null;
  private pulsingJokerPop = '';
  private pulsingCardId: string | null = null;
  private dealAnimIds = new Set<string>();
  private sweepOutIds = new Set<string>();
  private benchCharging = false;
  private lastPlayedCardId: string | null = null;

  // 只在点击【出牌】后才揭晓当前单词中文短义
  private revealedWord: { word: string; zh: string; tier: string; score: number } | null = null;
  private lastSentenceResult: SentenceMatchResult | null = null;
  private hintedCardIds = new Set<string>();
  private validStreak = 0;

  // 词库选择与可叠加自定义词库（持久化）
  private bankSelection: BankSelection;
  private customWords: CustomWordEntry[];
  private bankStats = { gkCount: 0, cet4Count: 0, cet6Count: 0, customCount: 0, activeCount: 0 };
  private bankModalOpen = false;
  private bankView: 'select' | 'import' = 'select';
  private bankFromStart = false;
  private bankDraftText = '';
  private savedRun: GameState | null = null;
  private deckModalOpen = false;
  private infoTimer: number | null = null;
  private pressTimer: number | null = null;

  // 开局词灵三选一（海克斯机制：每张槽位独立限刷 1 次，且刷掉的牌永不再出现）
  private starterOptions: JokerDef[] = [];
  private starterRerolledSlots = new Set<number>();
  private starterSeenIds = new Set<string>();
  private selectedStarterId: string | null = null;

  private forgeExcludedIds = new Set<string>();
  private dragTrayIdx: number | null = null;
  private dragBenchIdx: number | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.syncStorageVersions();
    this.bankSelection = loadBankSelection();
    this.customWords = loadCustomWords();
    // 没导入任何自定义词时，自动取消「我的词库」勾选
    if (this.customWords.length === 0 && this.bankSelection.custom) {
      this.bankSelection.custom = false;
      if (!this.bankSelection.gk && !this.bankSelection.cet4 && !this.bankSelection.cet6) {
        this.bankSelection.cet4 = true;
      }
      saveBankSelection(this.bankSelection);
    }
    this.bankStats = syncActiveVocabBank(this.bankSelection, this.customWords);
    this.savedRun = this.loadSavedRun();
    this.state = { ...createInitialGameState(Date.now(), 0), phase: 'MENU' };
    this.renderShell();
    const canvas = this.root.querySelector<HTMLCanvasElement>('.rd-particles');
    if (canvas) {
      this.particles = new ParticleLayer(canvas);
    }
    // 浏览器允许的首次用户交互时自动解锁并启动草地背景音乐
    const unlockOnce = (): void => {
      this.sfx.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce);
    window.addEventListener('keydown', unlockOnce);

    this.render();
  }

  private syncStorageVersions(): void {
    try {
      if (localStorage.getItem(STORAGE_KEYS.DICT_VERSION) !== DICT_VERSION) {
        localStorage.setItem(STORAGE_KEYS.DICT_VERSION, DICT_VERSION);
      }
      if (localStorage.getItem(STORAGE_KEYS.SAVE_VERSION) !== SAVE_VERSION) {
        localStorage.setItem(STORAGE_KEYS.SAVE_VERSION, SAVE_VERSION);
      }
    } catch {
      // 无痕/受限环境忽略
    }
  }

  private showToast(msg: string): void {
    this.toastText = msg;
    const toast = this.root.querySelector<HTMLElement>('#rd-toast');
    if (toast) {
      toast.textContent = msg;
      toast.classList.add('show');
    }
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      const el = this.root.querySelector<HTMLElement>('#rd-toast');
      el?.classList.remove('show');
    }, 2400);
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="rd-scene">
        ${AURORA_BACKDROP}
        <canvas class="rd-particles"></canvas>
        <div class="rd-toast" id="rd-toast">${this.toastText}</div>
        <div class="rd-layout">
          <div class="rd-table" id="rd-table"></div>
        </div>
        <div id="rd-overlay-host"></div>
      </div>
    `;
  }

  private triggerDealAnim(cardIds: string[]): void {
    this.dealAnimIds = new Set(cardIds);
    cardIds.forEach((_, idx) => {
      window.setTimeout(() => this.sfx.cardSelect(), idx * 62);
    });
    const clearMs = cardIds.length * 65 + 420;
    window.setTimeout(() => {
      this.dealAnimIds.clear();
    }, clearMs);
  }

  private triggerTableSlam(): void {
    const tbl = this.root.querySelector<HTMLElement>('#rd-table');
    if (tbl) {
      tbl.classList.remove('table-slam');
      void tbl.offsetWidth;
      tbl.classList.add('table-slam');
    }
  }

  private patchScoreDisplay(chips: number, mult: number, label: string, jokerId: string | null, cardId: string | null): void {
    const chipsEl = this.root.querySelector<HTMLElement>('.pill-chips');
    const multEl = this.root.querySelector<HTMLElement>('.pill-mult');
    const eventEl = this.root.querySelector<HTMLElement>('.event-line');
    if (chipsEl) {
      chipsEl.textContent = formatNum(chips);
      chipsEl.classList.remove('pill-pop');
      void chipsEl.offsetWidth;
      chipsEl.classList.add('pill-pop');
    }
    if (multEl) {
      multEl.textContent = String(Number(mult.toFixed(1)));
      multEl.classList.remove('pill-pop');
      void multEl.offsetWidth;
      multEl.classList.add('pill-pop');
    }
    if (eventEl) {
      eventEl.textContent = label;
    }
    this.root.querySelectorAll<HTMLElement>('.joker-slot.pulse').forEach((el) => {
      el.classList.remove('pulse');
      el.querySelector('.joker-pop-tag')?.remove();
    });
    if (jokerId) {
      const jkEl = this.root.querySelector<HTMLElement>(`[data-joker-id="${jokerId}"]`);
      if (jkEl) {
        jkEl.classList.add('pulse');
        if (label) {
          const pop = document.createElement('div');
          pop.className = 'joker-pop-tag';
          pop.textContent = label;
          jkEl.appendChild(pop);
        }
      }
    }
    this.root.querySelectorAll<HTMLElement>('.word-card.scoring-hit').forEach((el) => {
      el.classList.remove('scoring-hit');
    });
    if (cardId) {
      this.root.querySelector<HTMLElement>(`[data-card-id="${cardId}"]`)?.classList.add('scoring-hit');
    }
  }

  private async playScoreAnimation(events: ScoreEvent[]): Promise<void> {
    this.scoringSkip = false;
    const totalBudget = 1650;
    const perStepRaw =
      events.length > 0 ? Math.min(165, Math.max(55, Math.floor(totalBudget / events.length))) : 70;

    const skipHandler = (): void => {
      this.scoringSkip = true;
    };
    window.addEventListener('pointerdown', skipHandler, { once: true });

    try {
      for (let i = 0; i < events.length; i++) {
        const evt = events[i];
        this.displayChips = evt.chipsAfter;
        this.displayMult = evt.multAddAfter * evt.multMulAfter;
        this.eventText = evt.label;
        const isJokerLike = evt.kind === 'joker_trigger' || (evt.kind === 'chain_primary' && Boolean(evt.sourceId));
        this.pulsingJokerId = isJokerLike ? evt.sourceId ?? null : null;
        this.pulsingJokerPop = isJokerLike ? evt.label : '';
        this.pulsingCardId =
          evt.kind === 'chunk_chips' ||
          evt.kind === 'card_enhancement' ||
          evt.kind === 'card_edition' ||
          evt.kind === 'held_steel'
            ? evt.sourceId ?? null
            : null;

        if (!this.scoringSkip) {
          if (evt.kind === 'glass_break') {
            this.sfx.glassBreak();
            this.triggerTableSlam();
            this.particles?.burst(window.innerWidth * 0.5, window.innerHeight * 0.52, '#b3e5fc', 20, 'shard');
          } else if (evt.kind === 'chain_primary' && evt.sourceId) {
            this.sfx.retriggerBoom(evt.comboIndex ?? 6);
            this.triggerTableSlam();
            this.particles?.burst(window.innerWidth * 0.5, window.innerHeight * 0.34, '#7DE3E0', 22, 'spark');
          } else if (evt.kind === 'chain_primary') {
            this.sfx.chainChime(evt.label.includes('对冲'));
            this.triggerTableSlam();
            this.particles?.burst(window.innerWidth * 0.5, window.innerHeight * 0.48, '#7DE3E0', 16, 'spark');
          } else if (evt.factorMult && evt.factorMult > 1) {
            this.sfx.multBell(evt.comboIndex ?? 0);
            this.particles?.burst(window.innerWidth * 0.65, window.innerHeight * 0.45, '#fb7185', 12, 'spark');
            if (evt.factorMult >= 2) this.triggerTableSlam();
          } else if (evt.deltaChips || evt.deltaMultAdd) {
            this.sfx.chipTick(evt.comboIndex ?? 0);
          }
          // 局部 DOM 原地更新，告别每帧重建整桌 DOM 导致的安卓端卡顿
          this.patchScoreDisplay(
            this.displayChips,
            this.displayMult,
            this.eventText,
            this.pulsingJokerId,
            this.pulsingCardId,
          );
          const stepMs = Math.max(55, Math.round(perStepRaw * Math.pow(0.93, i)));
          await new Promise((r) => setTimeout(r, stepMs));
        }
      }
    } finally {
      window.removeEventListener('pointerdown', skipHandler);
      this.pulsingJokerId = null;
      this.pulsingJokerPop = '';
      this.pulsingCardId = null;
    }
  }

  private async handlePlay(): Promise<void> {
    if (this.state.phase !== 'PLAYING') return;
    if (this.state.selectedIds.length < 2) {
      this.sfx.invalidWord();
      this.invalidShake = true;
      this.showToast('至少需要 2 张词块组合出词');
      this.render();
      setTimeout(() => {
        this.invalidShake = false;
        this.render();
      }, 280);
      return;
    }
    const candidates = previewSelectedCandidates(this.state);
    if (candidates.length === 0) {
      this.sfx.invalidWord();
      this.invalidShake = true;
      this.validStreak = 0;
      const { nextState, consolationScore, newCardIds } = applyInvalidWordPenalty(this.state);
      this.state = nextState;
      this.saveRun(this.state);
      if (newCardIds.length > 0 && this.state.phase === 'PLAYING') {
        this.triggerDealAnim(newCardIds);
      }
      this.eventText = `差一点 +${consolationScore} 保底分`;
      this.showToast(`未收录 · 已消耗本次出牌并换新牌（+${consolationScore} 保底分）`);
      this.render();
      setTimeout(() => {
        this.invalidShake = false;
        this.render();
      }, 280);
      return;
    }

    const chosen: WordCandidate =
      candidates[Math.min(this.activeCandidateIndex, candidates.length - 1)];

    // 聚力 90ms → 拍桌 Hit-Stop 45ms → 桌震 + 粒子迸射 → 分段爆点计分
    this.benchCharging = true;
    this.render();
    await new Promise((r) => setTimeout(r, 90));
    this.benchCharging = false;

    this.sfx.tableSlam();
    this.triggerTableSlam();
    this.particles?.burst(window.innerWidth * 0.46, window.innerHeight * 0.52, '#ffd54f', 16, 'spark');
    this.particles?.burst(window.innerWidth * 0.52, window.innerHeight * 0.52, '#7ed321', 8, 'leaf');
    await new Promise((r) => setTimeout(r, 45));

    const prevHandIds = new Set(this.state.hand.map((c) => c.id));
    const scoringSnapshot: GameState = { ...this.state, phase: 'SCORING' };
    this.state = scoringSnapshot;
    const { nextState, scoreResult } = playCandidate(scoringSnapshot, chosen);

    // 只有点击【出牌】后才揭晓中文短义
    this.revealedWord = {
      word: chosen.word,
      zh: chosen.entry.zh,
      tier: chosen.entry.tier,
      score: scoreResult.finalScore,
    };

    this.render();
    await this.playScoreAnimation(scoreResult.events);

    this.state = resolveAfterScoring(nextState);
    this.activeCandidateIndex = 0;
    this.hintedCardIds.clear();
    this.validStreak += 1;

    const newCardIds = this.state.hand.filter((c) => !prevHandIds.has(c.id)).map((c) => c.id);
    if (newCardIds.length > 0 && this.state.phase === 'PLAYING') {
      this.triggerDealAnim(newCardIds);
    }

    const praise =
      scoreResult.finalScore >= 800
        ? '彻底失控！！'
        : scoreResult.finalScore >= 450
          ? '暴走爆发！'
          : this.validStreak >= 4
            ? `手感火热 ×${this.validStreak}`
            : this.validStreak >= 2
              ? `漂亮连击 ×${this.validStreak}`
              : '不错！';
    const chainTag = scoreResult.chain.primaryLabel ? ` · ${scoreResult.chain.primaryLabel}` : '';
    this.eventText = `${praise} +${scoreResult.finalScore}${chainTag}`;

    if (this.state.phase === 'ROUND_WIN') {
      this.sfx.winFanfare();
      this.particles?.celebrate();
      this.showToast(`击杀成功！${chosen.word}（${chosen.entry.zh}）+${scoreResult.finalScore}`);
    } else if (this.state.phase === 'SENTENCE_FORGE') {
      this.showToast('出牌耗尽，进入造句爆发结算！');
    } else if (this.state.lastComboBurst) {
      this.sfx.retriggerBoom(8);
      this.particles?.celebrate();
      this.showToast(`${this.state.lastComboBurst} · ${chosen.word} +${scoreResult.finalScore}`);
    } else {
      this.showToast(`${praise} ${chosen.word} · ${chosen.entry.zh}  +${scoreResult.finalScore}${chainTag}`);
    }
    this.saveRun(this.state);
    this.render();
  }

  private async handleDiscard(): Promise<void> {
    if (this.state.phase !== 'PLAYING') return;
    if (this.state.discardsLeft <= 0 || this.state.selectedIds.length === 0) return;
    const prevHandIds = new Set(this.state.hand.map((c) => c.id));
    this.sweepOutIds = new Set(this.state.selectedIds);
    this.sfx.cardShuffle();
    this.render();
    await new Promise((r) => setTimeout(r, 170));
    this.sweepOutIds.clear();

    this.state = discardSelected(this.state);
    this.activeCandidateIndex = 0;
    this.revealedWord = null;
    this.hintedCardIds.clear();
    this.eventText = '';
    const newCardIds = this.state.hand.filter((c) => !prevHandIds.has(c.id)).map((c) => c.id);
    if (newCardIds.length > 0) this.triggerDealAnim(newCardIds);
    this.showToast('已弃牌重抽');
    this.render();
  }

  private handleHint(): void {
    if (this.state.phase !== 'PLAYING') return;
    const { nextState, hint, paidBy } = requestHint(this.state);
    if (!hint || paidBy === 'none') {
      this.sfx.invalidWord();
      this.showToast('金币与弃牌次数不足，无法提示');
      return;
    }
    this.state = nextState;
    this.hintedCardIds.clear();
    this.hintedCardIds = new Set(hint.cardIds.slice(0, 2));
    this.sfx.chainChime(false);
    const costText = paidBy === 'gold' ? `-${HINT_GOLD_COST}G` : '-1弃';
    const orderHint = hint.cardIds
      .map((id) => this.state.hand.find((c) => c.id === id)?.text ?? '')
      .filter(Boolean)
      .join(' + ');
    // 出牌前不剧透中文短义，但给清楚的顺序与词块组合提示
    this.eventText = `提示(${costText})：${orderHint}`;
    this.showToast(`提示已消耗 ${costText} · 按顺序尝试：${orderHint}`);
    this.render();
  }

  private handleClear(): void {
    if (this.state.phase !== 'PLAYING') return;
    this.sfx.cardSelect();
    this.state = clearSelection(this.state);
    this.activeCandidateIndex = 0;
    this.render();
  }

  private handleToggleCard(cardId: string): void {
    if (this.state.phase !== 'PLAYING') return;
    const target = this.state.hand.find((c) => c.id === cardId);
    if (!target) return;
    if (target.locked) {
      this.sfx.invalidWord();
      this.showToast('被铁锁怪锁住，先打出其他词解锁');
      return;
    }
    if (target.fogged) {
      this.sfx.cardSelect();
      this.state = toggleSelectCard(this.state, cardId);
      this.showToast('已揭开迷雾牌');
      this.render();
      return;
    }
    this.sfx.cardSelect();
    this.revealedWord = null;
    this.eventText = '';
    const wasSelected = this.state.selectedIds.includes(cardId);
    this.lastPlayedCardId = wasSelected ? null : cardId;
    this.state = toggleSelectCard(this.state, cardId);
    this.activeCandidateIndex = 0;
    this.render();
  }

  private formatActiveBankSummary(): string {
    const parts: string[] = [];
    if (this.bankSelection.gk) parts.push(`高中(${this.bankStats.gkCount})`);
    if (this.bankSelection.cet4) parts.push(`四级(${this.bankStats.cet4Count})`);
    if (this.bankSelection.cet6) parts.push(`六级(${this.bankStats.cet6Count})`);
    if (this.bankSelection.custom && this.bankStats.customCount > 0) {
      parts.push(`自导(${this.bankStats.customCount})`);
    }
    if (parts.length === 0) return `四级(${this.bankStats.cet4Count})`;
    return `${parts.join(' + ')} · 共 ${this.bankStats.activeCount} 词`;
  }

  private showInfoPopover(text: string): void {
    if (!text) return;
    let pop = this.root.querySelector<HTMLElement>('#rd-info-popover');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'rd-info-popover';
      pop.className = 'rd-info-popover';
      this.root.appendChild(pop);
    }
    pop.textContent = text;
    pop.style.display = 'block';
    if (this.infoTimer !== null) window.clearTimeout(this.infoTimer);
    this.infoTimer = window.setTimeout(() => {
      const el = this.root.querySelector<HTMLElement>('#rd-info-popover');
      if (el) el.style.display = 'none';
    }, 3200);
  }

  private bindLongPressInfo(el: HTMLElement, text: string): void {
    if (!text) return;
    const start = (): void => {
      if (this.pressTimer !== null) window.clearTimeout(this.pressTimer);
      this.pressTimer = window.setTimeout(() => {
        this.showInfoPopover(text);
      }, 380);
    };
    const cancel = (): void => {
      if (this.pressTimer !== null) {
        window.clearTimeout(this.pressTimer);
        this.pressTimer = null;
      }
    };
    el.addEventListener('pointerdown', start);
    el.addEventListener('pointerup', cancel);
    el.addEventListener('pointerleave', cancel);
    el.addEventListener('pointercancel', cancel);
  }

  private handleToggleBank(key: keyof BankSelection): void {
    if (key === 'custom' && this.customWords.length === 0) {
      this.sfx.invalidWord();
      this.showToast('我的词库目前为 0 词，请先点击「＋ 我要导入新词」导入');
      return;
    }
    const next: BankSelection = {
      ...this.bankSelection,
      [key]: !this.bankSelection[key],
    };
    if (!next.gk && !next.cet4 && !next.cet6 && !next.custom) {
      this.showToast('至少需要保留 1 个词库');
      this.sfx.invalidWord();
      return;
    }
    this.bankSelection = next;
    saveBankSelection(next);
    this.bankStats = syncActiveVocabBank(this.bankSelection, this.customWords);
    this.sfx.cardSelect();
    this.render();
  }

  private handleImportCustomText(raw: string): void {
    const report = parseCustomWordsWithReport(raw, DICTIONARY_MAP);
    if (report.entries.length === 0) {
      this.sfx.invalidWord();
      this.showToast(`导入失败：${report.errorReason ?? '格式不支持'}`);
      return;
    }
    const { merged, addedCount, updatedCount } = mergeCustomWords(this.customWords, report.entries);
    this.customWords = merged;
    saveCustomWords(merged);
    this.bankSelection = { ...this.bankSelection, custom: true };
    saveBankSelection(this.bankSelection);
    this.bankStats = syncActiveVocabBank(this.bankSelection, this.customWords);
    this.bankDraftText = '';
    this.sfx.sentenceSuccess();
    const skipNote = report.skippedCount > 0 ? `，跳过 ${report.skippedCount} 行不合规` : '';
    this.showToast(`导入成功：+${addedCount} 新词，更新 ${updatedCount} 词${skipNote}（共 ${merged.length} 词）`);
    this.render();
  }

  private handleClearCustomWords(): void {
    this.customWords = [];
    saveCustomWords([]);
    this.bankSelection = { ...this.bankSelection, custom: false };
    if (!this.bankSelection.gk && !this.bankSelection.cet4 && !this.bankSelection.cet6) {
      this.bankSelection.cet4 = true;
    }
    saveBankSelection(this.bankSelection);
    this.bankStats = syncActiveVocabBank(this.bankSelection, this.customWords);
    this.sfx.cardShuffle();
    this.showToast('已清空自导词库');
    this.render();
  }

  private handleToggleBgm(): void {
    this.sfx.setBgmEnabled(!this.sfx.isBgmEnabled());
    this.render();
  }

  private handleFinishForge(): void {
    const activeIds = this.state.tray
      .filter((r) => !this.forgeExcludedIds.has(r.id))
      .map((r) => r.id);
    const { nextState, result } = finishSentenceForge(this.state, activeIds);
    this.lastSentenceResult = result;
    this.state = nextState;
    if (result.tier !== 'NONE') {
      this.sfx.sentenceSuccess();
      this.particles?.celebrate();
    } else {
      this.sfx.cardSelect();
    }
    if (this.state.phase === 'ROUND_WIN') {
      this.sfx.winFanfare();
    }
    this.render();
  }

  private handleNextBlind(): void {
    this.sfx.cardShuffle();
    this.lastSentenceResult = null;
    this.revealedWord = null;
    this.hintedCardIds.clear();
    this.validStreak = 0;
    this.eventText = '';
    this.state = { ...startNextBlind(this.state), phase: 'BLIND_SELECT' };
    this.displayChips = 0;
    this.displayMult = 0;
    this.render();
  }

  private handleEnterShop(): void {
    this.sfx.cardSelect();
    this.state = enterShop(this.state);
    this.render();
  }

  private saveRun(state: GameState): void {
    try {
      if (state.phase === 'GAME_OVER' || state.phase === 'MENU') {
        localStorage.removeItem(STORAGE_KEYS.SAVE_RUN);
        this.savedRun = null;
        return;
      }
      localStorage.setItem(STORAGE_KEYS.SAVE_RUN, JSON.stringify(state));
      this.savedRun = state;
    } catch {
      // 忽略受限环境
    }
  }

  private loadSavedRun(): GameState | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SAVE_RUN);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as GameState;
      if (!parsed || !parsed.blind || !Array.isArray(parsed.hand)) return null;
      if (parsed.phase === 'GAME_OVER' || parsed.phase === 'MENU' || parsed.phase === 'SCORING') {
        return null;
      }
      // 自动清理已移除的旧词灵牌
      if (Array.isArray(parsed.jokers)) {
        parsed.jokers = parsed.jokers.filter((j) => j?.def?.id !== 'j_triple_craft');
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private handleGoHome(): void {
    this.saveRun(this.state);
    this.bankModalOpen = false;
    this.bankFromStart = false;
    this.sfx.cardSelect();
    this.state = { ...this.state, phase: 'MENU' };
    this.render();
  }

  private handleContinueSavedRun(): void {
    if (!this.savedRun) return;
    this.sfx.unlock();
    this.sfx.cardShuffle();
    this.state = this.savedRun;
    this.showToast(`继续存档：Ante ${this.state.ante} · ${this.state.blind.name}`);
    this.render();
  }

  private handleStartFromMenu(): void {
    this.sfx.unlock();
    this.sfx.cardSelect();
    // 开始新游戏：进入简洁的 4 选项「选择词库」页面（不含导入文本框）
    this.bankFromStart = true;
    this.bankView = 'select';
    this.bankModalOpen = true;
    this.render();
  }

  private rollStarterJokers(): void {
    const pool = [...JOKER_DEFS];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    this.starterOptions = pool.slice(0, 3);
    this.starterRerolledSlots.clear();
    this.starterSeenIds = new Set(this.starterOptions.map((j) => j.id));
    this.selectedStarterId = null;
  }

  private rerollStarterSlot(slotIndex: number): void {
    if (this.starterRerolledSlots.has(slotIndex)) return;
    // 严格排除本轮已出现过或已刷掉的所有词灵牌，杜绝在第二个槽位重复刷出
    const available = JOKER_DEFS.filter((j) => !this.starterSeenIds.has(j.id));
    if (available.length === 0) return;
    const replacement = available[Math.floor(Math.random() * available.length)];
    const prevId = this.starterOptions[slotIndex]?.id;
    this.starterOptions[slotIndex] = replacement;
    this.starterSeenIds.add(replacement.id);
    this.starterRerolledSlots.add(slotIndex);
    if (this.selectedStarterId === prevId) {
      this.selectedStarterId = null;
    }
    this.sfx.cardShuffle();
  }

  private handleProceedToBlindSelect(): void {
    if (
      this.bankSelection.custom &&
      this.customWords.length === 0 &&
      !this.bankSelection.gk &&
      !this.bankSelection.cet4 &&
      !this.bankSelection.cet6
    ) {
      this.sfx.invalidWord();
      this.showToast('我的词库为空，请先导入单词或勾选内置词库');
      return;
    }
    this.bankModalOpen = false;
    this.bankFromStart = false;
    this.bankStats = syncActiveVocabBank(this.bankSelection, this.customWords);
    this.sfx.cardShuffle();
    this.rollStarterJokers();
    this.state = { ...createInitialGameState(Date.now(), 0), phase: 'STARTER_JOKER' };
    this.render();
  }

  private handleConfirmStarterJoker(): void {
    const chosen = this.starterOptions.find((j) => j.id === this.selectedStarterId);
    if (!chosen) {
      this.sfx.invalidWord();
      this.showToast('请先选择 1 张开局词灵牌');
      return;
    }
    this.sfx.sentenceSuccess();
    this.state = {
      ...this.state,
      jokers: [{ def: chosen, counter: 0 }],
      phase: 'BLIND_SELECT',
    };
    this.saveRun(this.state);
    this.showToast(`已选择开局词灵：${chosen.name}`);
    this.render();
  }

  private handleConfirmBlind(): void {
    this.sfx.cardShuffle();
    this.state = { ...this.state, phase: 'PLAYING' };
    this.triggerDealAnim(this.state.hand.map((c) => c.id));
    this.showToast(`第 ${this.state.blind.level} 关 · ${this.state.blind.name}`);
    this.render();
  }

  private handleBuyShopItem(itemId: string): void {
    const { nextState, note } = buyShopItem(this.state, itemId);
    if (nextState !== this.state) {
      this.sfx.chainChime(false);
      this.state = nextState;
    } else {
      this.sfx.invalidWord();
    }
    if (note) this.showToast(note);
    this.render();
  }

  private handleRerollShop(): void {
    const next = rerollShop(this.state);
    if (next !== this.state) {
      this.sfx.cardShuffle();
      this.state = next;
      this.showToast(`已刷新商店 (-${SHOP_REROLL_COST}G)`);
    } else {
      this.sfx.invalidWord();
      this.showToast('金币不足，无法刷新');
    }
    this.render();
  }

  private handleRestart(): void {
    this.sfx.cardShuffle();
    this.lastSentenceResult = null;
    this.revealedWord = null;
    this.hintedCardIds.clear();
    this.validStreak = 0;
    this.eventText = '';
    this.forgeExcludedIds.clear();
    this.rollStarterJokers();
    this.state = { ...createInitialGameState(Date.now(), 0), phase: 'STARTER_JOKER' };
    this.displayChips = 0;
    this.displayMult = 0;
    this.render();
  }

  private render(): void {
    const table = this.root.querySelector<HTMLElement>('#rd-table');
    const overlayHost = this.root.querySelector<HTMLElement>('#rd-overlay-host');
    if (!table || !overlayHost) return;

    const s = this.state;
    if (s.phase === 'MENU') {
      table.style.visibility = 'hidden';
      this.renderOverlay(overlayHost);
      return;
    }
    table.style.visibility = 'visible';
    const selectedCards = getSelectedCards(s);
    const candidates = previewSelectedCandidates(s);
    const activeCandidate =
      candidates.length > 0
        ? candidates[Math.min(this.activeCandidateIndex, candidates.length - 1)]
        : null;
    const previewRaw = selectedCards.map((c) => (c.isWild ? `[${c.text}]` : c.text)).join('');
    const promptEntry = getPromptEntry(s);
    const bossHpLeft = Math.max(0, s.blind.targetScore - s.score);
    const bossHpPct = Math.max(0, Math.min(100, Math.round((bossHpLeft / s.blind.targetScore) * 100)));
    const lights = s.comboLights ?? { adj: false, n: false, v: false, adv: false };

    // 筹码×倍率显示（出牌前保持 0 × 0 不剧透对错，仅出牌结算时逐项跳动）
    const chipsShown = s.phase === 'SCORING' ? this.displayChips : 0;
    const multShown = s.phase === 'SCORING' ? Number(this.displayMult.toFixed(1)) : 0;

    // 顶部词灵槽
    const jokerSlotsHtml = Array.from({ length: 5 }, (_, idx) => {
      const jk = s.jokers[idx];
      if (!jk) {
        return `<div class="joker-slot"><span class="joker-empty-label">词灵槽 ${idx + 1}</span></div>`;
      }
      const pulseClass = this.pulsingJokerId === jk.def.id ? 'pulse' : '';
      const popHtml =
        this.pulsingJokerId === jk.def.id && this.pulsingJokerPop
          ? `<div class="joker-pop-tag">${this.pulsingJokerPop}</div>`
          : '';
      return `
        <div class="joker-slot filled ${pulseClass}" data-joker-id="${jk.def.id}" style="--jk-delay:${(idx * -0.55).toFixed(2)}s;">
          ${popHtml}
          <div class="joker-name">${jk.def.name}</div>
          <div class="joker-desc">${jk.def.desc}</div>
          ${jk.counter > 0 ? `<div class="joker-counter">已叠 +${jk.counter}</div>` : ''}
        </div>
      `;
    }).join('');

    // 造句托盘（已出牌的词可展示中文短义）
    const trayHtml =
      s.tray.length === 0
        ? `<div class="tray-placeholder">造句槽（0/6）· 已打出单词在此汇集</div>`
        : s.tray
            .map(
              (rec) => `
              <div class="tray-chip" title="${rec.word} ${rec.entry.zh}">
                <span class="tray-chip-word">${rec.word}</span>
                <span class="tray-chip-pos">${rec.entry.pos[0]}.</span>
                <span class="tray-chip-zh">${rec.entry.zh}</span>
              </div>
            `,
            )
            .join('');

    // 工作台凹槽（两半拼词默认 2 大格清晰卡位骨架，超出自动扩展）
    const minSockets = Math.max(2, selectedCards.length);
    const benchSlotsHtml = Array.from({ length: minSockets }, (_, idx) => {
      const c = selectedCards[idx];
      if (!c) {
        return `<div class="bench-socket">${idx + 1}</div>`;
      }
      return `
        <div
          class="bench-chip ${c.isWild ? 'wild' : ''} ${this.lastPlayedCardId === c.id ? 'fly-in' : ''}"
          draggable="true"
          data-bench-idx="${idx}"
          data-remove-id="${c.id}"
          title="点击退回，拖动重排"
        >${c.text}</div>
      `;
    }).join('');

    // 万能补丁多解候选条（出牌前只显示英文候选词，不剧透中文短义）
    const candidateBarHtml =
      candidates.length > 1
        ? `<div class="candidate-bar">${candidates
            .map(
              (c, i) => `
              <button class="candidate-btn ${i === this.activeCandidateIndex ? 'active' : ''}" data-cand-idx="${i}">
                ${c.word}
              </button>
            `,
            )
            .join('')}</div>`
        : '';

    // 顶部单词状态行：出牌前保持中性色不剧透对错与词义，仅出牌后揭晓
    let wordBarHtml = '';
    if (this.revealedWord && selectedCards.length === 0) {
      wordBarHtml = `
        <span class="bench-word-text valid">${this.revealedWord.word}</span>
        <span class="bench-zh">${this.revealedWord.zh}</span>
        ${this.revealedWord.tier !== 'COMMON' ? `<span class="tier-badge">${this.revealedWord.tier}</span>` : ''}
      `;
    } else if (selectedCards.length === 1) {
      wordBarHtml = `
        <span class="bench-word-text">${previewRaw}</span>
        <span class="bench-zh hidden-hint">需再拼 ≥1 张词块</span>
      `;
    } else if (selectedCards.length > 0) {
      wordBarHtml = `<span class="bench-word-text">${activeCandidate ? activeCandidate.word : previewRaw}</span>`;
    } else {
      wordBarHtml = `<span class="bench-word-text">等待拼词</span>`;
    }

    // 底部手牌
    const handCount = s.hand.length;
    const mid = (handCount - 1) / 2;
    const handHtml = s.hand
      .map((card, i) => {
        const isSelected = s.selectedIds.includes(card.id);
        const offset = i - mid;
        const rot = (offset * 1.1).toFixed(2);
        const dropY = Math.round(Math.abs(offset) * 2);
        const enh = ENH_LABEL[card.enhancement];
        const ed = ED_LABEL[card.edition];
        const tag = [enh, ed].filter(Boolean).join('·');
        const pulse = this.pulsingCardId === card.id ? 'scoring-hit' : '';
        const hintClass = this.hintedCardIds.has(card.id) && !isSelected ? 'hint-glow' : '';
        const dealIdx = this.dealAnimIds.has(card.id) ? i : -1;
        const dealClass = dealIdx >= 0 ? 'deal-in' : '';
        const sweepClass = this.sweepOutIds.has(card.id) ? 'sweep-out' : '';
        const tacticClass = card.tactic && card.tactic !== 'none' ? `tactic-${card.tactic}` : '';
        const fogClass = card.fogged ? 'is-fogged' : '';
        const lockClass = card.locked ? 'is-locked' : '';
        const tacticBadge = card.locked
          ? '<span class="tactic-badge">🔒</span>'
          : card.fogged
            ? '<span class="tactic-badge">?</span>'
            : card.tactic === 'lightning'
              ? '<span class="tactic-badge">⚡×2</span>'
              : card.tactic === 'lucky'
                ? '<span class="tactic-badge">🎁4G</span>'
                : card.tactic === 'bomb'
                  ? `<span class="tactic-badge">💣${card.bombTurns ?? 1}</span>`
                  : '';
        return `
          <div
            class="word-card kind-${card.kind} enh-${card.enhancement} ed-${card.edition} ${tacticClass} ${fogClass} ${lockClass} ${isSelected ? 'selected' : ''} ${pulse} ${hintClass} ${dealClass} ${sweepClass}"
            style="--fan-rot:${rot}deg; --fan-y:${dropY}px; --deal-delay:${dealIdx >= 0 ? dealIdx * 65 : 0}ms;"
            data-card-id="${card.id}"
          >
            ${tacticBadge}
            <div class="card-text ${card.text.length >= 6 ? 'long' : ''}">${card.fogged ? '???' : card.text}</div>
            <div class="card-meta">
              <span class="card-chips">+${card.chips}</span>
              ${tag ? `<span class="card-enh-tag">${tag}</span>` : '<span></span>'}
            </div>
          </div>
        `;
      })
      .join('');

    table.innerHTML = `
      <header class="rd-top">
        <section class="wood-bay blind-box">
          <div class="blind-title">Ante ${s.ante} · ${s.blind.name}</div>
          <div class="score-bar-row">
            <span class="score-now">HP ${formatNum(bossHpLeft)}</span>
            <span class="score-target">/ ${formatNum(s.blind.targetScore)}</span>
          </div>
          <div class="boss-hp-track"><div class="boss-hp-fill ${bossHpPct <= 30 ? 'low' : ''}" style="width:${bossHpPct}%"></div></div>
          <div class="blind-stats">
            <span>出牌 <b>${s.handsLeft}</b></span>
            <span>弃牌 <b>${s.discardsLeft}</b></span>
            ${this.validStreak >= 2 ? `<span class="streak-pill">连击 ×${this.validStreak}</span>` : `<span class="deck-link" id="btn-view-deck">牌堆 ${s.deck.length}</span>`}
          </div>
          ${s.blind.bossDesc ? `<div class="boss-tag">${s.blind.bossDesc}</div>` : ''}
        </section>

        <section class="wood-bay joker-rack">
          ${jokerSlotsHtml}
        </section>

        <section class="wood-bay hud-right">
          <div class="gold-badge">● ${s.gold} G</div>
          <div class="hud-btns">
            <button class="px-btn small" id="btn-home">主页</button>
            <button class="px-btn small" id="btn-open-bank">词库</button>
            <button class="px-btn small ${this.sfx.isBgmEnabled() ? '' : 'is-muted'}" id="btn-bgm">${this.sfx.isBgmEnabled() ? '♪' : '静'}</button>
          </div>
        </section>
      </header>

      <section class="rd-tray-row">
        <div class="wood-bay sentence-tray">
          <div class="tray-head">
            <span>连招灯（${s.tray.length}/6）</span>
            <span class="combo-lights">
              <span class="combo-bulb ${lights.adj ? 'lit' : ''}">adj.</span>
              <span class="combo-bulb ${lights.n ? 'lit' : ''}">n.</span>
              <span class="combo-bulb ${lights.v ? 'lit' : ''}">v.</span>
            </span>
          </div>
          <div class="tray-slots">${trayHtml}</div>
        </div>

        <div class="wood-bay prompt-plaque">
          <div class="prompt-label">提示词赏金</div>
          <div class="prompt-word">${promptEntry ? promptEntry.word : s.blind.promptWord}</div>
          <div class="prompt-zh">${promptEntry ? promptEntry.zh : ''}</div>
          <div class="prompt-hits">剩余 ${Math.max(0, s.blind.promptMaxHits - s.promptHitsUsed)} 次</div>
        </div>
      </section>

      <section class="wood-bay rd-bench ${this.invalidShake ? 'shake' : ''} ${this.benchCharging ? 'charge' : ''}">
        <div class="bench-left">
          <div class="bench-word-bar">${wordBarHtml}</div>
          <div class="bench-slots">${benchSlotsHtml}</div>
          ${candidateBarHtml}
        </div>

        <div class="bench-right">
          <div class="formula-box">
            <div class="pill-chips ${s.phase === 'SCORING' ? 'pill-pop' : ''}">${formatNum(chipsShown)}</div>
            <span class="pill-x">×</span>
            <div class="pill-mult ${s.phase === 'SCORING' ? 'pill-pop' : ''}">${multShown}</div>
          </div>
          <div class="event-line">${this.eventText}</div>
          <div class="bench-actions">
            <button class="px-btn primary" id="btn-play" ${s.phase !== 'PLAYING' || selectedCards.length < 2 ? 'disabled' : ''}>出牌</button>
            <button class="px-btn gold" id="btn-hint" ${s.phase !== 'PLAYING' || getHintCost(s) === 'none' ? 'disabled' : ''}>提示${getHintCost(s) === 'gold' ? `-${HINT_GOLD_COST}G` : getHintCost(s) === 'discard' ? '-1弃' : ''}</button>
            <button class="px-btn" id="btn-clear" ${s.phase !== 'PLAYING' || selectedCards.length === 0 ? 'disabled' : ''}>清空</button>
            <button class="px-btn danger" id="btn-discard" ${s.phase !== 'PLAYING' || s.discardsLeft <= 0 || selectedCards.length === 0 ? 'disabled' : ''}>弃牌</button>
          </div>
        </div>
      </section>

      <section class="rd-hand-wrap">
        <div class="hand-row">${handHtml}</div>
      </section>
    `;

    // 绑定事件
    table.querySelectorAll<HTMLElement>('[data-card-id]').forEach((el) => {
      const id = el.dataset.cardId;
      const card = id ? s.hand.find((c) => c.id === id) : undefined;
      if (card) {
        const desc = [ENH_DESC[card.enhancement], ED_DESC[card.edition]].filter(Boolean).join(' ｜ ');
        if (desc) this.bindLongPressInfo(el, `${card.text}：${desc}`);
      }
      el.addEventListener('click', () => {
        if (id) this.handleToggleCard(id);
      });
    });

    table.querySelector('#btn-view-deck')?.addEventListener('click', () => {
      this.sfx.cardSelect();
      this.deckModalOpen = true;
      this.render();
    });

    table.querySelectorAll<HTMLElement>('[data-remove-id]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.removeId;
        if (id) this.handleToggleCard(id);
      });
      el.addEventListener('dragstart', () => {
        this.dragBenchIdx = Number(el.dataset.benchIdx);
      });
      el.addEventListener('dragover', (e) => e.preventDefault());
      el.addEventListener('drop', (e) => {
        e.preventDefault();
        const toIdx = Number(el.dataset.benchIdx);
        if (this.dragBenchIdx !== null && this.dragBenchIdx !== toIdx) {
          this.state = reorderSelectedCard(this.state, this.dragBenchIdx, toIdx);
          this.activeCandidateIndex = 0;
          this.sfx.cardSelect();
          this.render();
        }
        this.dragBenchIdx = null;
      });
    });

    table.querySelectorAll<HTMLElement>('[data-cand-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        this.activeCandidateIndex = Number(el.dataset.candIdx);
        this.sfx.cardSelect();
        this.render();
      });
    });

    table.querySelector('#btn-play')?.addEventListener('click', () => void this.handlePlay());
    table.querySelector('#btn-hint')?.addEventListener('click', () => this.handleHint());
    table.querySelector('#btn-clear')?.addEventListener('click', () => this.handleClear());
    table.querySelector('#btn-discard')?.addEventListener('click', () => this.handleDiscard());
    table.querySelector('#btn-home')?.addEventListener('click', () => this.handleGoHome());
    table.querySelector('#btn-open-bank')?.addEventListener('click', () => {
      this.sfx.cardSelect();
      this.bankFromStart = false;
      this.bankView = 'select';
      this.bankModalOpen = true;
      this.render();
    });
    table.querySelector('#btn-bgm')?.addEventListener('click', () => this.handleToggleBgm());

    this.renderOverlay(overlayHost);
  }

  private renderBankModal(host: HTMLElement): void {
    // 独立子页面：点击「我要导入新词」后才展示导入文本框
    if (this.bankView === 'import') {
      const batchMap = new Map<string, number>();
      for (const w of this.customWords) {
        batchMap.set(w.addedDate, (batchMap.get(w.addedDate) ?? 0) + 1);
      }
      const batchesHtml =
        batchMap.size === 0
          ? ''
          : `<div class="bank-batches">${Array.from(batchMap.entries())
              .sort(([a], [b]) => b.localeCompare(a))
              .slice(0, 6)
              .map(([d, n]) => `<span class="bank-batch-pill">${d} · ${n}词</span>`)
              .join('')}</div>`;

      host.innerHTML = `
        <div class="rd-overlay">
          <div class="rd-modal">
            <h2>导入自定义词库</h2>
            <p>今天导入的词会自动永久保存本地，明天再导入会自动叠加（按词去重）</p>
            ${batchesHtml}
            <textarea
              class="bank-textarea"
              id="bank-input"
              placeholder="每行粘贴一个单词（空格/逗号/Tab分隔，或直接上传 GitHub 下载的 JSON）：&#10;abandon 放弃/抛弃&#10;perspective,视角&#10;resilient 坚韧的"
            >${this.bankDraftText}</textarea>
            <div class="modal-actions">
              <button class="px-btn" id="btn-bank-back">← 返回选词库</button>
              <label class="px-btn" style="display:inline-flex;align-items:center;padding:0 16px;">
                导入文件(.txt/.csv/.json)
                <input type="file" id="bank-file" accept=".txt,.csv,.json" style="display:none;" />
              </label>
              <button class="px-btn danger" id="btn-bank-clear" ${this.customWords.length === 0 ? 'disabled' : ''}>清空重导</button>
              <button class="px-btn primary" id="btn-bank-import">叠加导入</button>
            </div>
          </div>
        </div>
      `;

      const inputEl = host.querySelector<HTMLTextAreaElement>('#bank-input');
      inputEl?.addEventListener('input', () => {
        this.bankDraftText = inputEl.value;
      });
      host.querySelector('#btn-bank-back')?.addEventListener('click', () => {
        this.bankView = 'select';
        this.sfx.cardSelect();
        this.renderOverlay(host);
      });
      host.querySelector('#btn-bank-import')?.addEventListener('click', () => {
        const val = inputEl?.value ?? this.bankDraftText;
        this.handleImportCustomText(val);
      });
      const fileInput = host.querySelector<HTMLInputElement>('#bank-file');
      fileInput?.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const text = await file.text();
        this.handleImportCustomText(text);
      });
      host.querySelector('#btn-bank-clear')?.addEventListener('click', () => this.handleClearCustomWords());
      return;
    }

    // 主界面：极简干净的 4 张大按钮卡片（无文本框干扰！）
    host.innerHTML = `
      <div class="rd-overlay">
        <div class="rd-modal">
          <h2>${this.bankFromStart ? '选择本局词库' : '词库设置'}</h2>
          <p>点击勾选要挑战的词库（可多选叠加）</p>
          <div class="bank-toggles">
            <button class="bank-toggle ${this.bankSelection.gk ? 'active' : ''}" data-bank-key="gk">
              <span class="bt-title">${this.bankSelection.gk ? '✓ ' : ''}高中 3500 词</span>
              <span class="bt-count">${this.bankStats.gkCount} 词</span>
            </button>
            <button class="bank-toggle ${this.bankSelection.cet4 ? 'active' : ''}" data-bank-key="cet4">
              <span class="bt-title">${this.bankSelection.cet4 ? '✓ ' : ''}四级词库 (CET-4)</span>
              <span class="bt-count">${this.bankStats.cet4Count} 词</span>
            </button>
            <button class="bank-toggle ${this.bankSelection.cet6 ? 'active' : ''}" data-bank-key="cet6">
              <span class="bt-title">${this.bankSelection.cet6 ? '✓ ' : ''}六级词库 (CET-6)</span>
              <span class="bt-count">${this.bankStats.cet6Count} 词</span>
            </button>
            <button class="bank-toggle ${this.bankSelection.custom && this.customWords.length > 0 ? 'active' : ''} ${this.customWords.length === 0 ? 'is-empty' : ''}" data-bank-key="custom">
              <span class="bt-title">${this.bankSelection.custom && this.customWords.length > 0 ? '✓ ' : ''}我的词库（已存）</span>
              <span class="bt-count">${this.customWords.length > 0 ? `${this.bankStats.customCount} 词` : '0 词 · 先导入'}</span>
            </button>
          </div>
          <div class="modal-actions">
            <button class="px-btn" id="btn-go-import">＋ 我要导入新词</button>
            ${this.bankFromStart ? `<button class="px-btn" id="btn-bank-cancel">返回</button>` : ''}
            <button class="px-btn primary" id="btn-bank-confirm">${this.bankFromStart ? '下一步：选词灵 →' : '完成'}</button>
          </div>
        </div>
      </div>
    `;

    host.querySelectorAll<HTMLElement>('[data-bank-key]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = el.dataset.bankKey as keyof BankSelection | undefined;
        if (key) this.handleToggleBank(key);
      });
    });

    host.querySelector('#btn-go-import')?.addEventListener('click', () => {
      this.bankView = 'import';
      this.sfx.cardSelect();
      this.renderOverlay(host);
    });

    host.querySelector('#btn-bank-cancel')?.addEventListener('click', () => {
      this.bankModalOpen = false;
      this.bankFromStart = false;
      this.sfx.cardSelect();
      this.render();
    });

    host.querySelector('#btn-bank-confirm')?.addEventListener('click', () => {
      if (this.bankFromStart) {
        this.handleProceedToBlindSelect();
      } else {
        this.bankModalOpen = false;
        this.sfx.cardSelect();
        this.render();
      }
    });
  }

  private renderDeckModal(host: HTMLElement): void {
    const s = this.state;
    const total = s.deck.length;
    const cardsHtml = s.deck
      .map((c) => {
        const tag = [ENH_LABEL[c.enhancement], ED_LABEL[c.edition]].filter(Boolean).join('·');
        return `
          <div class="deck-mini-card enh-${c.enhancement}" data-deck-desc="${[ENH_DESC[c.enhancement], ED_DESC[c.edition]].filter(Boolean).join(' ｜ ')}">
            <div>${c.text}</div>
            <div class="deck-mini-meta">+${c.chips}${tag ? ` · ${tag}` : ''}</div>
          </div>
        `;
      })
      .join('');
    host.innerHTML = `
      <div class="rd-overlay">
        <div class="rd-modal" style="width:min(780px,94vw);">
          <h2>当前牌堆（剩余 ${total} 张）</h2>
          <p>点击或长按任意增强牌查看效果解析</p>
          <div class="deck-grid">${cardsHtml}</div>
          <div class="modal-actions">
            <button class="px-btn primary" id="btn-deck-close">返回牌桌</button>
          </div>
        </div>
      </div>
    `;
    host.querySelectorAll<HTMLElement>('[data-deck-desc]').forEach((el) => {
      const desc = el.dataset.deckDesc;
      if (desc) {
        el.addEventListener('click', () => this.showInfoPopover(desc));
      }
    });
    host.querySelector('#btn-deck-close')?.addEventListener('click', () => {
      this.deckModalOpen = false;
      this.sfx.cardSelect();
      this.render();
    });
  }

  private renderOverlay(host: HTMLElement): void {
    if (this.deckModalOpen) {
      this.renderDeckModal(host);
      return;
    }
    if (this.bankModalOpen) {
      this.renderBankModal(host);
      return;
    }

    const s = this.state;
    if (s.phase === 'PLAYING' || s.phase === 'SCORING') {
      host.innerHTML = '';
      return;
    }

    if (s.phase === 'MENU') {
      host.innerHTML = `
        <div class="rd-title-screen">
          <div class="title-cards-fan">
            <div class="title-demo-card left">
              <span></span>
              <span style="font-size:28px;">pred</span>
              <span style="font-size:11px;color:var(--accent);">+30</span>
            </div>
            <div class="title-demo-card center">
              <span></span>
              <span style="font-size:26px;">cons</span>
              <span style="font-size:11px;color:var(--accent);">+30</span>
            </div>
            <div class="title-demo-card right">
              <span></span>
              <span style="font-size:26px;">truct</span>
              <span style="font-size:11px;color:var(--accent);">+34</span>
            </div>
          </div>
          <div class="title-emblem">
            <div class="title-logo">RootDeck</div>
            <div class="title-sub">两半构词肉鸽 · 可叠加自导词库</div>
          </div>
          <div class="menu-actions">
            ${this.savedRun ? `<button class="px-btn primary title-start-btn" id="btn-continue-run">继续游戏</button>` : ''}
            <button class="px-btn ${this.savedRun ? '' : 'primary'} title-start-btn" id="btn-start-menu">新游戏</button>
          </div>
          <div class="menu-bank-summary">${this.savedRun ? `存档：Ante ${this.savedRun.ante} · ${this.savedRun.blind.name}  |  ` : ''}当前词库：${this.formatActiveBankSummary()}</div>
        </div>
      `;
      host.querySelector('#btn-continue-run')?.addEventListener('click', () => this.handleContinueSavedRun());
      host.querySelector('#btn-start-menu')?.addEventListener('click', () => this.handleStartFromMenu());
      return;
    }

    if (s.phase === 'STARTER_JOKER') {
      const optionsHtml = this.starterOptions
        .map((j, idx) => {
          const isPicked = this.selectedStarterId === j.id;
          const usedReroll = this.starterRerolledSlots.has(idx);
          return `
            <div style="display:flex;flex-direction:column;gap:8px;">
              <button
                class="blind-choice hex-${j.rarity} ${isPicked ? 'current' : ''}"
                data-starter-id="${j.id}"
                style="cursor:pointer;opacity:${isPicked ? '1' : '0.88'};text-align:center;flex:1;"
              >
                <div class="bc-name">${isPicked ? '✓ ' : ''}${j.name}</div>
                <div class="bc-meta" style="color:var(--ink);min-height:36px;">${j.desc}</div>
                <div class="bc-meta">${j.rarity === 'rare' ? '◆ 棱彩' : j.rarity === 'uncommon' ? '◆ 黄金' : '◆ 白银'}</div>
              </button>
              <button
                class="px-btn small"
                data-reroll-slot="${idx}"
                ${usedReroll ? 'disabled' : ''}
              >${usedReroll ? '已刷新' : '↻ 刷新'}</button>
            </div>
          `;
        })
        .join('');
      host.innerHTML = `
        <div class="rd-overlay">
          <div class="rd-modal">
            <h2>选择你的开局词灵牌</h2>
            <p>海克斯三选一：每张词灵下方可单独刷新 1 次，挑选 1 张开启本局构筑</p>
            <div class="blind-select-grid">${optionsHtml}</div>
            <div class="modal-actions">
              <button class="px-btn primary" id="btn-starter-confirm" ${this.selectedStarterId ? '' : 'disabled'}>确认流派，去选盲注 →</button>
            </div>
          </div>
        </div>
      `;
      host.querySelectorAll<HTMLElement>('[data-starter-id]').forEach((el) => {
        const jid = el.dataset.starterId;
        const jdef = JOKER_DEFS.find((d) => d.id === jid);
        if (jdef) {
          const extra =
            jdef.id === 'j_affix_duet'
              ? '（增强卡：玻璃×2但25%碎、荧光+4倍、镀金+3G、钢牌留手×1.5、橡木+30筹码）'
              : '';
          this.bindLongPressInfo(el, `${jdef.name}：${jdef.desc}${extra}`);
        }
        el.addEventListener('click', () => {
          this.selectedStarterId = jid ?? null;
          this.sfx.cardSelect();
          this.renderOverlay(host);
        });
      });
      host.querySelectorAll<HTMLElement>('[data-reroll-slot]').forEach((el) => {
        el.addEventListener('click', () => {
          const idx = Number(el.dataset.rerollSlot);
          if (!Number.isNaN(idx)) {
            this.rerollStarterSlot(idx);
            this.renderOverlay(host);
          }
        });
      });
      host.querySelector('#btn-starter-confirm')?.addEventListener('click', () => this.handleConfirmStarterJoker());
      return;
    }

    if (s.phase === 'BLIND_SELECT') {
      const anteStart = Math.floor(s.blindIndex / 3) * 3;
      const cardsHtml = [0, 1, 2]
        .map((offset) => {
          const idx = anteStart + offset;
          const cfg = getBlindConfig(idx);
          const isCurrent = idx === s.blindIndex;
          const isDone = idx < s.blindIndex;
          return `
            <div class="blind-choice ${isCurrent ? 'current' : ''} ${isDone ? 'done' : ''}">
              <div class="bc-name">${cfg.name}</div>
              <div class="bc-score">${formatNum(cfg.targetScore)}</div>
              <div class="bc-meta">赏金 ${cfg.rewardGold}G · 提示词 <b>${cfg.promptWord}</b></div>
              ${cfg.bossDesc ? `<div class="bc-boss">${cfg.bossDesc}</div>` : `<div class="bc-meta">出牌 ${cfg.hands} · 弃牌 ${cfg.discards}</div>`}
            </div>
          `;
        })
        .join('');
      host.innerHTML = `
        <div class="rd-overlay">
          <div class="rd-modal">
            <h2>Ante ${s.ante} · 选择盲注</h2>
            <p>金币 <b>${s.gold} G</b> · 词灵槽 <b>${s.jokers.length}/5</b></p>
            <div class="blind-select-grid">${cardsHtml}</div>
            <div class="modal-actions">
              <button class="px-btn primary" id="btn-confirm-blind">挑战当前盲注</button>
            </div>
          </div>
        </div>
      `;
      host.querySelector('#btn-confirm-blind')?.addEventListener('click', () => this.handleConfirmBlind());
      return;
    }

    if (s.phase === 'SHOP') {
      const itemsHtml = s.shopItems
        .map(
          (item) => `
          <div class="shop-card ${item.sold ? 'sold' : ''}">
            <div class="sc-name">${item.name}</div>
            <div class="sc-desc">${item.desc}</div>
            <div class="sc-price">● ${item.price} G</div>
            <button
              class="px-btn gold small"
              data-buy-id="${item.id}"
              ${item.sold || s.gold < item.price ? 'disabled' : ''}
            >${item.sold ? '已售出' : '购买'}</button>
          </div>
        `,
        )
        .join('');
      host.innerHTML = `
        <div class="rd-overlay">
          <div class="rd-modal">
            <h2>橡木词灵商店</h2>
            <p>当前金币 <b>${s.gold} G</b> · 词灵槽 <b>${s.jokers.length}/5</b></p>
            <div class="shop-grid">${itemsHtml}</div>
            <div class="modal-actions">
              <button class="px-btn" id="btn-shop-reroll" ${s.gold < SHOP_REROLL_COST ? 'disabled' : ''}>刷新 -${SHOP_REROLL_COST}G</button>
              <button class="px-btn primary" id="btn-shop-next">前往下一盲注</button>
            </div>
          </div>
        </div>
      `;
      host.querySelectorAll<HTMLElement>('[data-buy-id]').forEach((el) => {
        el.addEventListener('click', () => {
          const id = el.dataset.buyId;
          if (id) this.handleBuyShopItem(id);
        });
      });
      host.querySelector('#btn-shop-reroll')?.addEventListener('click', () => this.handleRerollShop());
      host.querySelector('#btn-shop-next')?.addEventListener('click', () => this.handleNextBlind());
      return;
    }

    if (s.phase === 'SENTENCE_FORGE') {
      const activeRecords = s.tray.filter((r) => !this.forgeExcludedIds.has(r.id));
      const preview = evaluateSentence(activeRecords);
      host.innerHTML = `
        <div class="rd-overlay">
          <div class="rd-modal">
            <h2>造句爆发结算</h2>
            <p>拖动词牌调整顺序；单击可切换参与/作废</p>
            <div class="forge-zone">
              ${s.tray
                .map((r, idx) => {
                  const excluded = this.forgeExcludedIds.has(r.id);
                  return `
                    <div
                      class="tray-chip draggable ${excluded ? 'excluded' : ''}"
                      draggable="true"
                      data-forge-idx="${idx}"
                      data-forge-id="${r.id}"
                    >
                      <span class="tray-chip-word">${r.word}</span>
                      <span class="tray-chip-pos">${r.entry.pos[0]}.</span>
                      <span class="tray-chip-zh">${r.entry.zh}</span>
                    </div>
                  `;
                })
                .join('')}
            </div>
            <div class="forge-preview">
              ${preview.tier === 'NONE' ? '尚未命中句型' : `${preview.label} · +${preview.bonusScore} 分`}
            </div>
            <div class="modal-actions">
              <button class="px-btn primary" id="btn-forge-confirm">确认结算</button>
              <button class="px-btn" id="btn-forge-skip">跳过</button>
            </div>
          </div>
        </div>
      `;

      host.querySelectorAll<HTMLElement>('[data-forge-idx]').forEach((el) => {
        el.addEventListener('click', () => {
          const id = el.dataset.forgeId;
          if (!id) return;
          if (this.forgeExcludedIds.has(id)) this.forgeExcludedIds.delete(id);
          else this.forgeExcludedIds.add(id);
          this.sfx.cardSelect();
          this.renderOverlay(host);
        });
        el.addEventListener('dragstart', () => {
          this.dragTrayIdx = Number(el.dataset.forgeIdx);
        });
        el.addEventListener('dragover', (e) => e.preventDefault());
        el.addEventListener('drop', (e) => {
          e.preventDefault();
          const toIdx = Number(el.dataset.forgeIdx);
          if (this.dragTrayIdx !== null && this.dragTrayIdx !== toIdx) {
            this.state = reorderTray(this.state, this.dragTrayIdx, toIdx);
            this.sfx.cardSelect();
            this.renderOverlay(host);
          }
          this.dragTrayIdx = null;
        });
      });

      host.querySelector('#btn-forge-confirm')?.addEventListener('click', () => this.handleFinishForge());
      host.querySelector('#btn-forge-skip')?.addEventListener('click', () => {
        this.forgeExcludedIds = new Set(this.state.tray.map((r) => r.id));
        this.handleFinishForge();
      });
      return;
    }

    const isWin = s.phase === 'ROUND_WIN';
    const sentNote =
      this.lastSentenceResult && this.lastSentenceResult.tier !== 'NONE'
        ? `造句加成：${this.lastSentenceResult.label}（+${this.lastSentenceResult.bonusScore}）`
        : '';
    const historyList = s.playedHistory ?? [];
    const historyHtml =
      historyList.length === 0
        ? ''
        : `
          <div style="text-align:left;font-size:11px;font-family:var(--font-mono);color:var(--ink-muted);">
            本局拼出单词（${historyList.length}）
          </div>
          <div class="forge-zone" style="max-height:132px;overflow-y:auto;padding:10px;min-height:48px;">
            ${historyList
              .map(
                (item) => `
                <div class="tray-chip">
                  <span class="tray-chip-word">${item.word}</span>
                  <span class="tray-chip-zh">${item.zh}</span>
                </div>
              `,
              )
              .join('')}
          </div>
        `;

    host.innerHTML = `
      <div class="rd-overlay">
        <div class="rd-modal">
          <h2>${isWin ? '盲注通关！' : '本局结束'}</h2>
          <p>${isWin ? `击败「${s.blind.name}」` : `未达目标分 ${formatNum(s.blind.targetScore)}`}${sentNote ? `<br>${sentNote}` : ''}</p>
          <div class="modal-stats">
            <div class="stat-card"><div class="k">本关得分</div><div class="v">${formatNum(s.score)}</div></div>
            <div class="stat-card"><div class="k">最高单词分</div><div class="v">${formatNum(s.bestWordScore)}</div></div>
            <div class="stat-card"><div class="k">最长单词</div><div class="v">${s.longestWord || '-'}</div></div>
          </div>
          ${historyHtml}
          <div class="modal-actions">
            ${isWin ? `<button class="px-btn gold" id="btn-enter-shop">前往商店</button>` : ''}
            <button class="px-btn primary" id="btn-again">${isWin ? '重新开局' : '再来一局'}</button>
          </div>
        </div>
      </div>
    `;

    host.querySelector('#btn-enter-shop')?.addEventListener('click', () => this.handleEnterShop());
    host.querySelector('#btn-again')?.addEventListener('click', () => this.handleRestart());
  }
}
