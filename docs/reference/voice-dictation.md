# 离线语音口述（voice dictation）

> **状态**：已落地。引擎是 **sherpa-onx + X-ASR**（换过一代，见 §2 与 §12），
> 会话是**边说边出字**（流式预览 + 逐句定稿）。
> 旧引擎（whisper.cpp / `whisper-cpp-node`）的实现与实测记录见 §13。

目标：**离线把话说成字**，按钮触发，说完自动停，文本交给上层决定怎么用。
平台**只产出文本**——不写库、不建链接、不做检索、不自动记忆。

---

## 1. 约束（使用者定）

1. 全程离线 ASR。
2. **实时**：边说边出字（不是说完才出一段）。
3. **中文识别要强**。
4. **中英混说**（"昨天是 Monday，today is 礼拜二"这种）要能直接通吃。
5. ~~专有名词矫正：确定性替换表~~ ⇒ **2026-12 撤回**（使用者："那就都不要了，替换没用"）。
   理由记在 §13，别再加回来。
6. 输出：识别文本，供上层调用；**保存 / 发送 / 建链接都由上层决定**。
7. 第三方的现成方案优于自己造（引擎用社区包，本仓库只做流水线）。

---

## 2. 为什么是"两个引擎"而不是一个

第 2 条（实时）与第 3 条（中文强）**在模型层面互相拉扯**：

- 中文最强的几档（SenseVoice、Qwen3-ASR、Fun-ASR-Nano、Paraformer）都是"整句编码 → 一次
  解码"的**非流式**架构，天生给不出"说到一半的结果"；
- 能流式的中文模型（zipformer transducer）会**低一档**。

所以流水线用**同一个模型家族的两个档**（X-ASR，Apache-2.0，0.16B，中英联合）：

| 档 | 干什么 | 何时加载 | 实测 |
|---|---|---|---|
| **流式 480ms punct int8**（`x-asr-480ms`，127.7 MiB 包） | 出**预览**：录音期间一直喂帧，随时给"这句到现在为止的样子" | 会话开始（~1.7 s） | RTF 0.10–0.17 |
| **离线 punct int8**（`x-asr-offline`，130.1 MiB 包） | 出**定稿**：一句话停顿之后，把那一句整段重解一遍 | **首次定稿时才加载**（~2.4 s） | RTF **0.03**（33 倍实时） |

**为什么值得两套**（不是"保险"）：同一段音频（官方 `test_wavs/2.wav`），流式把
**「频繁」**认成**「平凡」**，离线认对。预览只要"看懂个大概"，定稿必须准——两档的差距
正好用在这两处。

实测（M1 / macOS 15.6 / Node 24 / sherpa-onx-node 2.0.3，官方 `test_wavs` 全中文混英文）：

```
0.wav 10.05s → 292 ms  「昨天是 Monday, today is 礼拜二， the day after tomorrow 是星期三。」
1.wav  5.10s → 146 ms  「这是第一种， 第二种叫呃与 always， always 什么意思啊？」
2.wav  4.69s → 135 ms  「这个是频繁的啊， 不认识记下来， frequently 频繁的。」
3.wav  8.83s → 245 ms  「第一句是个什么时态？ 加了 yes 是一般现代时态， 我们把它时态写上。」
```

标点、英文大小写、中英混说**都是模型自己给的**——平台不做标点后处理（补错比不补更糟）。

---

## 3. 为什么采集在 daemon 侧

一开始选的是"页面采集（decibri 的浏览器 entry）+ daemon 只做识别"。核包之后改了，理由是
**浏览器版 decibri 缺三样东西**：

| | daemon 侧（Node 版） | 页面侧（浏览器版） |
|---|---|---|
| 静音自动结束 | **Silero VAD**，模型 2.2 MiB 随包内置、离线 | 只有 `energy`（RMS 阈值）：要开场标定，噪声环境仍误判 |
| 音频前处理 | `highpass` / `denoise`(fastenhancer) / `agc` / `limiter` / `aec` | **全部不支持** |
| 音频边界 | 不出进程（帧直接进引擎） | WAV 编解码 + 上传 + 体积上限 |

最后一条现在是**决定性的**：流式引擎要"一直喂帧"，页面上采集等于给每一帧加一次上传。

⚠️ 采集仍然是一层端口（`CaptureFactory`）：将来真要"页面采集 + 音频传到 daemon"，
只换实现，会话与引擎一行不用动。`capture.ts` 出的就是 **16 kHz 单声道 Int16 帧**。

---

## 4. 模块

```
apps/daemon/src/voice/
  paths.ts        落点约定（settings.json / models/<id>/ / models.lock.json）
  models.ts       两个模型包：.tar.bz2 下载、解包、字节数+词表哈希锁定
  transcriber.ts  引擎端口 + sherpa-onx 实现（流式 / 离线两路，懒加载）
  capture.ts      采集端口 + decibri 实现（Silero VAD）
  session.ts      会话状态机（预览 + 逐句定稿 + 三条闸）
  text.ts         排版收拾与句间拼接（**不改词**；全流程唯一会碰字的一步）
  settings.ts     灵敏度 / denoise / 输出方式
  capability.ts   能力探测与**逐环归因**
  service.ts      装配点（单例会话、引擎缓存）——**不认识 store / skill / run**
  defaults.ts     真实实现的默认值（避免循环引用）
```

**一条硬纪律**：`voice/` 里没有任何写库、建 run、调 skill 的路径。约束 6 在代码里就是这句话。

---

## 5. 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/voice/capability` | 能不能用、为什么不能、**两个包**在不在、目录在哪 |
| GET/PATCH | `/api/voice/settings` | 灵敏度 / denoise / 输出方式 |
| GET | `/api/voice/models` | 两个包各自的体积与"在不在"（**没有"选档"**） |
| POST | `/api/voice/models/ensure` | 一次把**两个包**都备齐 ⇒ `{models:[{modelId,dir,bytes,downloaded,source}]}`；失败 502 + 人话 |
| GET | `/api/voice/models/progress` | 下载进度（没有在下载 ⇒ `null`） |
| POST | `/api/voice/sessions` | 开录音 ⇒ 201 + `{id, state}`；已在录 ⇒ **409** |
| GET | `/api/voice/sessions/{id}` | 轮询：`recording` / `transcribing` / `done` / `failed` / `cancelled` |
| POST | `/api/voice/sessions/{id}/stop` | 手动结束 ⇒ 202（最后一句在后台定稿） |
| POST | `/api/voice/sessions/{id}/cancel` | 丢弃这段音频（不定稿） |

能力标志：`/api/identity` 的 `capabilities` 里有 `voice-dictation`。

**快照的形状**（与旧实现的差别是本文件最要紧的一处）：

```ts
{ id, state, elapsedMs, level, phase,
  text?: string,       // ★ 已定稿部分：录音中就会增长（每停顿一次追加一句）
  partial?: string,    // ★ 当前这句的预览（流式引擎的中间结果）
  raw?: string,        // 未经替换的原始文本
  corrections?: [{from, to, count}],
  endedBy?, truncated?, error? }
```

⚠️ `text` 的语义**变了**：旧的是"全部录完才有的结果"，现在它在录音中就在长。

---

## 6. 状态机

```
idle ──start──▶ recording:waiting-speech ──首个 speech──▶ recording:speaking
                    │                                       ├─ silence ⇒ **定稿这一句**（仍在录）
                    │                                       ├─ 某句 > 15s ⇒ 强制切段定稿
                    │                                       ├─ 停顿后 8s 没再开口 ⇒ done
                    │                                       ├─ 手动 stop ⇒ transcribing ⇒ done
                    │                                       └─ > 120s ⇒ done（truncated）
                    └─ 8s 没开口 ⇒ failed("没听到声音")
```

四颗闸，每颗都对着一种真实的错法：

- **静音计时只在"说过话之后"启动**：一按按钮就开始计时是"点一下就没"的根因。
- **没开口超时 8s**：防"点了按钮就走开"把麦克风占着。
- **说完一句之后 8s 没再开口 ⇒ 自动收工**（`idleEndMs`）：停顿现在只定稿一句、**不再结束
  会话**，所以必须有这颗闸，否则"说一句就去开会"会把麦克风占到 120 秒上限。
- **最长录音 120s**：到点**定稿**（不是丢弃）并标 `truncated`。
- **没声音兜底**：2 秒内一帧非零都没有 ⇒ 失败并叫人检查麦克风（比"录完什么都没发生"好）。
- **单句上限 15s**（`maxSegmentMs`）：离线解码是**同步阻塞**的（sherpa 的 `decode` 是同步 C
  调用），一句 15 s ≈ 450 ms；不切段就会在一次定稿里把事件循环按住。

引擎在会话开始后**异步加载**，这期间到达的帧先积压、就绪后一次补喂——否则人说的第一句话
开头几个字会丢（而且只在"本次 daemon 的第一次录音"发生，最难查的那种）。

---

## 7. 矫正：整条退场了（2026-12，使用者："替换没用"）

这条决定要连起来读：

旧实现是两层：① whisper 的 `initialPrompt`（软提示）；② 本地的确定性替换表。
**① 早就没有了**：X-ASR 的 decoder 不接受提示词。

想过用**解码期热词**（hotwords / contextual biasing）代替它，**实测不通**：

- sherpa 的 BPE 热词需要模型包里带 **`bpe.vocab`** 才能把词映射成 token 序列；X-ASR 包里只有
  `bpe.model`，没有 `bpe.vocab`；
- 拿 `tokens.txt` 当 `bpeVocab` 试过：配置被接受、解码正常，但热词**完全不生效**（同一段音频
  里「频繁」照样被认成「平凡」，`hotwordsScore` 2.0 / 3.0 都一样）；
- 要真用上得跑上游的 `export_bpe_vocab.py`（Python）——为一个"可能有用"的偏置把 Python 变成
  运行时依赖，不值。

于是只剩替换表。它守着三条纪律（每条都对应一种会咬人的错法）：只许字面串不给正则、区间不重叠
长串优先、英文按词边界中文按整串。但真用起来是**第四条**把这条路判死的：

- **它不提高听辨能力**。它能做的只是"引擎认错成的那个形态恰好被你预言中了，就改回来"。换一套
  说法还是错（同一个词在句中/句首/带口音时错法不一样）⇒ 规则得一条条追着错法跑，而人会以为
  "加进去它就学会了"。
- **它治不了一开始就该做的事**。使用者补词时真正想要的是"让模型听对"（热词/提示词），而不是
  事后改字；前者这条路根本没有（见上面三条）。
- **它还要一层界面**（加/删规则、坏条目提示、"改了几处"回显、一键加词的 chip）。收益抵不上这层
  成本 ⇒ 整层删除。

所以**现在的口径**：识别文本 = 引擎输出 + 排版收拾（`text.ts`，只动空格与全半角，**不改词**）。
没有词典、没有替换表、没有「专有名词」那一节、没有 `vocab.json`、没有 `/api/voice/vocab`。
想让某个词认得准，唯一的办法是**换更好的模型**（这条写在这里，免得有人再从"加个替换表"开始）。

---

## 8. 模型包与落点

| 项 | 值 |
|---|---|
| 落点 | `~/.agentdeck/asr/`（`--asr-root` 可覆盖）：`settings.json` / `models/<id>/` / `models.lock.json` |
| 包里是什么 | `encoder` + `decoder` + `joiner` + `tokens.txt`（transducer 四件套），上游发 `.tar.bz2` |
| 校验 | 解包成功时记下**每个文件的精确字节数** + `tokens.txt` 的 sha256；之后逐项比 |
| 上游 | **代理优先**（`gh-proxy.org`）→ **官方 GitHub release** 兜底；`--asr-model-base` 给了就**只用它、不回落** |
| 平台 | macOS（Apple Silicon / Intel）、Linux（x64 / arm64）、Windows（x64 / arm64 / ia32）——sherpa 的预编译覆盖这些 |
| 总量 | 两个包合计约 **258 MiB**（首次下载一次，之后全离线） |

**为什么顺序是"代理优先"**（与旧实现相反，实测换来的）：

- 本机直连 `github.com` 的 release 资源只有 **~14 KB/s**（163 MiB 要爬三个多小时）；
- 同一个包走 `gh-proxy` 有 **~1 MB/s**（两分半）；
- ⚠️ 关键：慢**不会报错**，它只是一直慢慢爬 ⇒ "等它自己失败再回落"永远等不到。
  所以慢源必须排在后面，而不是当作首选。

**为什么用精确字节数而不是 sha256**：encoder 有 155 MiB，每次开机算一遍哈希是几百毫秒的
纯浪费；而精确字节数能抓住"截断 / 半途覆盖"。`tokens.txt` 只有 58 KB，它的哈希照算——词表换
过是最难查的一类（声学模型对、词表不对 ⇒ 每个字都错得很有规律）。

**bz2 不是 gzip**：Node 的 zlib 只认 gzip/br，所以解包靠 `unbzip2-stream` + `tar-stream`
（两个纯 JS 包）。只写四件套，`test_wavs/`、`README.md` 一律丢掉；**先落在 `<id>.part/` 再
rename**，中途失败不会留下一个"看起来在、其实少两个文件"的目录。

---

## 9. 能力探测：逐环归因

四环：平台 → 采集模块 → 引擎模块 → **两个模型包**（各自存在/完整/哈希）。第一个不成立的
就是 `reason`——只说一个，因为修法只有一条路。

⚠️ **探测不许有副作用**：绝不 `Microphone.open()`（那会在 macOS 上弹系统授权窗，而"我只是
打开设置页看看"不该触发权限申请）。所以 `mic` 永远是 `unknown`；麦克风的真实状态只能由
使用者按「试录」来确定（那时才有 user gesture）。

---

## 10. 测试（在 `pnpm run check` 里）

不碰真麦克风、不加载真模型、不联网——采集 / 引擎 / fetch / 平台 / 时钟全部注入：

- `voice-models.test.ts`：**真** `.tar.bz2` 夹具（`voice/testdata/`，414 字节）过一遍解包；
  HTML 错误页、缺 Content-Length、回退链、截断的 encoder、被换掉的词表
- `voice-capability.test.ts`：七个平台、四环归因、两个包分别缺时说的是谁
- `voice-session.test.ts`：预览/定稿/积压补喂/单句上限/空闲收工/三条闸/取消/去重
- `voice-api.test.ts`：路由、单例 409、结束后仍可查、取消不留文本、两个包一起下

⚠️ `voice-api.test.ts` 必须注入 `voiceProbeNative` / `voiceModelStateOf` / `voiceEngineLoader`
——否则同一份测试在 macOS 上会走完会话流程、在别处"提前 return"，绿得毫无意义。

---

## 11. 界面

**麦克风按钮**（`apps/web/src/components/VoiceButton.svelte`，走 `ChatComposer` 的 `extra` 槽位，
与「发送」同高）：

- 四态：`idle` / `recording`（红点按电平脉动 + 已录秒数）/ `transcribing` / 不可用（虚线 + 灰）
- 再点一下 = 提前结束；`Esc` = 取消这一次（不产出文本）
- **实时预览**：录音中每 200 ms 轮询，把 `{committed, partial}` 交给页面，输入框**跟着长字**
- 识别完**只回填输入框**（接在已写的字后面），复焦，**不发送**
- 失败/不可用的原因一律走 **toast**（`position: fixed`，不占栏脚高度——批 285 定下的口径）
- 只有 daemon 报出 `voice-dictation` 能力时才渲染

**预览的接法**（`apps/web/src/views/Chat.svelte`，三条纪律）：
① 预览期只是**渲染**，`voiceBase` 记着这次开始前输入框原样；定稿时整段换成结果，**不二次追加**；
② 人中途动过笔（`input !== voiceRendered`）就不覆盖，定稿改走"追加"；
③ 预览是**整段重写**（`committed + partial` 每次都可能变），不做差量拼接。

**设置面板**（聊天页「设置」里的「语音输入」一节）：

- 状态行说实话：能用 / 不能用的**原因**
- **两个包的状态表**（名字 + 一句话说明 + 体积 + 已就绪/未下载）——**没有下拉**，不再让人选档
- 缺包时一颗「下载引擎（两个包，约 258 MiB）」+ 进度条 + `x / y MiB`；有包时换「试录 3 秒」
- 灵敏度 `稳 / 中 / 快`；降噪开关（默认关：它会削掉轻声）；输出方式（只放输入框 / 先替你发一条）
- ~~「专有名词」子块~~：**整节已删**（理由见 §7）——那一节里唯一还剩的东西就是替换规则，
  而替换表整层都不要了

---

## 12. 换引擎换掉了什么（写在这里免得有人加回来）

| 删掉的东西 | 为什么 |
|---|---|
| `settings.model` / `settings.language` | 两个包固定搭配，没有"选一个"；X-ASR 是中英联合模型，没有语言开关 |
| `settings.useContextTerms`、`context-terms.ts`、`POST /api/voice/context-terms`、"取词 N"面板 | 它们存在的唯一用途是往 `initialPrompt` 里塞词，而引擎不接受提示词（§7） |
| `vocab.promptTerms`、`buildPrompt`、`PROMPT_CHAR_BUDGET` | 同上（**热词**那条替代路实测不通） |
| `models` 目录里的 `small-q5_1` / `small` / `base-q5_1` | 换成 X-ASR 的两个包 |
| 「选模型」下拉、`current` / `default` 字段 | 不再有可选档 |
| **替换表整层**：`vocab.ts`、`vocab.json`、`GET/PATCH /api/voice/vocab`、`applyVocabRules`、快照里的 `raw` / `corrections`、「编辑了几处」回执 | **2026-12 使用者决定**（"那就都不要了，替换没用"）——理由四条见 §7：不提高听辨、只追着错法跑、治不了"让模型听对"这件事、还得配一层界面 |
| 「专有名词」子块（规则列表/加删/坏条目提示） | 同上；那一节里唯一还剩的东西就是替换表 |
| 识别完手动改字 →「这是你改的，记进词典」chip（`lib/dictation.ts` + `suggestRule`） | 同上：它存在的唯一目的就是往替换表里加一条 |

⚠️ 顺带修掉了一个**真缺陷**：旧设置里 `model: "small"` 而磁盘上只有 `small-q5_1.bin` 时，
`/api/voice/capability` 报 `available:false`——麦克风按钮一直是灰的，原因却写着"还没有语音
模型"。"选了一个没下载的档"这个类别现在**不存在**了（没有可选的档）。

---

## 13. 历史：whisper.cpp 那一代（已退场）

### 13.1 旧引擎怎么跑的

`whisper-cpp-node`（`ggml-small-q5_1.bin` 181 MiB，默认）——整段音频一次转写，**非流式**：
`recording → transcribing → done`，人说完才看到字。实测 4.96 s 音频 0.78 s（约 6 倍实时），
比 X-ASR 的 33 倍慢一个数量级；混说能勉强用，中文错字明显（`离线与音识别` = "语音"差一字）。

### 13.2 那一代踩过的坑（仍然值得记住的）

0. **ggml 魔数是按小端整数写的**：文件头是 `6c 6d 67 67`（读出来 "lmgg"），不是 ASCII 的
   `ggml`。第一版拿 `Buffer.from('ggml')` 去比 ⇒ **每个真模型都被判成"不是模型"**，下载永远
   失败在最后一步，报错还说"可能返回了错误页"（指向完全错误的方向）。
   ⚠️ 换 ONNX 之后这条判据没了：ONNX 没有可认的魔数，所以失败点前移到"bz2 解不解得开"——
   那正是我们想要的：早失败、报得清。
1. **`import('whisper-cpp-node')` 是坏的**（0.2.12）：`exports.import` 指向不存在的
   `dist/index.mjs`。必须 `createRequire(...)` 拿 CJS 入口。——这条结论**继续适用**（sherpa
   同样用 `createRequire`，理由见 `transcriber.ts` 文件头）。
2. **`new Microphone()` 会阻塞 event loop**（同步做 Silero 模型加载）⇒ 一律 `Microphone.open()`。
   daemon 里还挂着 SSE 长连接，一次录音会把整页卡住。
3. **`Buffer` 的 `byteOffset` 不保证偶数** ⇒ 直接 `new Int16Array(buf.buffer, …)` 会抛
   `RangeError`；拷贝一份再当 Int16 看。
4. **浏览器版 decibri 关不掉 `echoCancellation`/`noiseSuppression`** ——它对 ASR 有害。
5. **模型的"下了一半"是最常见的失败**：反代/镜像返回 200 + HTML。
6. **会话取消时的空指针**：`cancel()` 会同步触发 `onChange` → `retire()` 把 `active` 置空，
   之后再 `this.active.snapshot()` 就是 500（实测踩到）。

### 13.3 那一代的"用对话里的词"实测（结论：整段上下文没用）

用 `base-q5_1` + TTS 实测三句含标识符的话：

| 条件 | `wiki capture 那条链路` | `distilly 技能` | `agent deck 昨天的任务` | 命中 |
|---|---|---|---|---|
| 不带 prompt | `Wiki Capture` | `Distly` | `Agent Deck` | 0/3 |
| 只放 3 个标识符 | `capturne` | **`distilly` ✓** | **`AgentDeck` ✓** | 2/3 |
| 3 个 + 20 个无关词 | `toucher` | `distilly` ✓ | `AgentDeck` ✓ | 2/3 |
| **上一轮整句话**当 prompt | `Wiki Capture` | `Distley` | `Agent Deck` | **0/3** |

结论：**抽"标识符"有用，塞整段上下文没用**（后者只是噪声）。可惜换成 X-ASR 之后连"软提示"
这条路都没有了（§7），所以这一整块（含 `context-terms.ts`）已经删掉。

### 13.4 替换表那一代（也退场了）

它活到了 X-ASR 换代之后，是"软提示没了、热词不通"之后**唯一剩下的矫正手段**。它自己的纪律
（字面串、区间不重叠、英文词边界、中文整串）是对的，测试也确实钉住了误伤反例（`我家的 deck`
不许变成 `我家的 AgentDeck`、`captured` 不许被 `capture` 咬掉）。但那是"少出错"的纪律，不是
"认得更准"的能力——2026-12 使用者一句话判了它："那就都不要了，替换没用"。整层删除的完整理由
见 §7。

### 13.4 那一代的模型档实测（为什么删掉了 `base`）

`small-q5_1` 与 `base-q5_1` 同一句话（用 pnpm 装一下 distilly，然后跑 VAD 测试）：
小档**全对**，base 档是 `用 pm、tm、装衣下 distilly,然后跑达的测试。`——`pnpm`、`VAD` 全毁。
速度小档约 8 倍实时、base 约 17 倍实时。所以 294 批把 base 从目录里删了。

---

## 14. 还没做

- 任务输入条的麦克风按钮（`VoiceButton` 不认识聊天，直接接即可）
- `via-skill` 输出方式的**边界**：现在只发一条聊天消息 + 3 秒可撤销；平台不自己调 skill
- 单句 15 s 上限是写死的：说长句的人会觉得被切得早（可考虑跟灵敏度联动）
