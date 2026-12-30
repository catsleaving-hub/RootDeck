# 04 · 技术架构与跨平台打包方案

## 1. 技术选型（单套代码 → `.apk` + `.exe`）

| 层次 | 选择 | 理由 |
| :--- | :--- | :--- |
| 核心前端 | **TypeScript + Vite** | 类型安全、热更新快、逻辑与 UI 解耦清晰 |
| UI 渲染 | **轻量语义化 DOM + CSS Pixel 主题 + 粒子 Canvas 层** | 拖拽排序、中文排版、横屏适配、手机触控响应远比纯 Canvas 省力且清晰 |
| 音效引擎 | **Web Audio API（纯程序化合成）** | 零音频文件体积、延迟极低、无英语朗读 |
| 离线存档 | **`localStorage`（抽象为 `StorageAdapter`）** | 浏览器 / `.exe` / `.apk` 无缝兼容 |
| Android 打包 | **Capacitor → Gradle → `.apk`** | 成熟稳定、原生触控/横屏锁定/安全区适配完善 |
| Windows 打包 | **Tauri（优先，包体小）或 Electron** | 一键产出独立 `.exe` 离线安装包 |

> **关键原则**：**`src/core/` 必须完全不依赖 DOM / 浏览器 API**，这样计分、词典校验、连携判定、造句匹配都能用纯函数单元测试覆盖，极易长期维护。

## 2. 推荐目录结构

```text
d:\money\the game for english\
├─ README.md                 # 项目总览与红线原则
├─ docs\                     # 全部设计与任务文档（本目录）
├─ src\
│  ├─ core\                  # 【纯逻辑层，无 DOM 依赖】
│  │  ├─ types.ts            # 全部核心数据结构
│  │  ├─ scoring.ts          # 筹码×倍率结算流水线（含逐步动画事件队列）
│  │  ├─ chains.ts           # 词性接龙 / 近反义词 / 提示词连携判定
│  │  ├─ sentence.ts         # 离线造句语法模板匹配引擎
│  │  ├─ jokers.ts           # 小丑牌注册表与触发钩子
│  │  ├─ deck.ts             # 牌库生成、洗牌、抽牌、弃牌、商店池
│  │  └─ gameEngine.ts       # 单局状态机（出牌→结算→造句→商店→下一关）
│  ├─ data\                  # 【离线词库与配置】
│  │  ├─ chunks.ts           # 初始词块牌池（前缀/词根/后缀/短词/补丁）
│  │  ├─ dictionary.ts       # 离线词典与近反义词索引（后期可换压缩 JSON）
│  │  └─ blinds.ts           # 关卡目标分与 Boss 规则
│  ├─ audio\                 # 【音效层，无 TTS】
│  │  └─ sfx.ts              # 纸牌/木桌/筹码/倍率/碎裂程序化音效
│  ├─ ui\                    # 【泰拉瑞亚像素横屏界面层】
│  │  ├─ theme.css           # 配色 tokens、木板、苔藓边、青铜框
│  │  ├─ app.ts              # 视图总控与屏幕路由（主菜单/牌桌/商店/结算）
│  │  ├─ components\         # 卡牌、小丑槽、造句拖拽托盘、计分跳字
│  │  └─ particles.ts        # 阳光光粒/木屑/叶片/玻璃碎片 Canvas 层
│  └─ main.ts                # 入口
├─ tests\                    # core 层单元测试
└─ package.json
```

## 3. 核心契约：`ScoreEvent[]` 与状态机

### 3.1 状态机流转

`MENU` → `PLAYING`（抽牌/拼词/出牌/弃牌）→ `SCORING`（逐项动画回放）→ `SENTENCE_FORGE`（拖拽排序造句）→ `SHOP`（买小丑/增强/删牌）→ `ROUND_WIN` / `GAME_OVER`

### 3.2 `ScoreEvent[]` 结算事件契约

`scoring.ts` 不直接操作动画或音效，而是严格按 `03-DATA-SCORING-SPEC.md` 的 6 步顺序输出一份不可变的 `ScoreEvent[]`。UI 层与音效层只消费该数组：

```ts
export type ScoreEventKind =
  | 'init'             // 步骤 1：基础筹码 B_chips 与基础倍率 B_mult（含考纲加成）
  | 'chunk_chips'      // 步骤 2：词块自身筹码 C_chunks
  | 'card_enhancement' // 步骤 2：增强（bonus / mult / gold / glass）
  | 'card_edition'     // 步骤 2：版本（foil / holographic / polychrome）
  | 'held_steel'       // 步骤 3：手牌留存钢牌 ×1.5
  | 'chain_primary'    // 步骤 4：唯一主连携（ant / syn / pos）
  | 'prompt_bounty'    // 步骤 5：提示词独立赏金（不计连携层数）
  | 'joker_trigger'    // 步骤 6：小丑牌按槽位从左到右触发
  | 'glass_break'      // 步骤 6 尾：玻璃牌碎裂标记与移除
  | 'final_total';     // 步骤 6 尾：取整后的最终得分快照

export interface ScoreEvent {
  seq: number;                // 递增序号（从 0 开始）
  kind: ScoreEventKind;
  sourceId?: string;          // 触发卡牌/小丑牌 ID，供 UI 高亮定位
  label: string;              // 简短跳字文本（如 "+30", "×1.5", "对冲"）
  deltaChips?: number;        // 筹码增量
  deltaMultAdd?: number;      // 加法倍率增量
  factorMult?: number;        // 乘法倍率因子（如 1.5, 2）
  deltaGold?: number;         // 金币增量
  chipsAfter: number;         // 当前累计总筹码快照
  multAddAfter: number;       // 当前累计加法倍率快照（含 B_mult）
  multMulAfter: number;       // 当前累计乘法倍率快照
  comboIndex?: number;        // 连击序号（供音高 +1 半音递增，上限 +12）
}
```

## 4. 离线存储与版本号键名（解耦设计）

词库升级与玩家存档迁移相互独立，禁止混用同一个版本号：

| 用途 | 存储键名 | 示例值 | 说明 |
| :--- | :--- | :--- | :--- |
| **词库版本号** | `rootdeck.dict.version` | `"1.0.0"` | 词典数据/词频/近反义词表 schema 版本，变更时触发缓存重建 |
| **存档版本号** | `rootdeck.save.version` | `"1"` | 玩家进度存档结构版本，变更时走迁移函数 |
| **当前单局存档** | `rootdeck.save.run` | JSON | 进行中的单局牌库、小丑、盲注进度 |
| **永久图鉴与设置** | `rootdeck.save.meta` | JSON | 最高分、解锁记录、音效开关与音量 |

## 5. 平台适配清单

- **横屏锁定（非红线，属平台默认配置）**：
  - Android（`.apk`）：`AndroidManifest.xml` 设置 `android:screenOrientation="sensorLandscape"`，启用全屏沉浸式。
  - Windows（`.exe`）：默认窗口 `1280×720`（最小 `960×540`），支持 `F11` 全屏切换。
- **触控与鼠标双兼容**：使用 Pointer Events（`pointerdown/move/up`）统一处理拖拽，一套交互同时适配鼠标与手指。
