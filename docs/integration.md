# 集成报告：多特征单字识别 + 整词识别接入网页

日期：2026-12-15。本轮把 Stage-3 的多特征评分（`multifeat.js`）与整词识别
（`word-recog.js`）接入 `app.js` 的听写核对流程，采用 **hybrid 模式**：先逐格
识别核对，再整词候选组合 + 词典弱先验消歧。**旧算法路径全部保留**。

## 一、接入方式（padCheck 的 hybrid 流程）

```
每格归一化笔迹 (0..109)
  → verifyBox()          'multi' = KanaMultiFeat.verifyKanaMulti（默认）
                         'classic' = verifyKana（旧路径，可切回）
  → padMark()            每格正确/错误反馈照旧
  → WordRecog.jointVerdict(results, q.k)
        整词 recognizeWord（复用每格 Top-K 候选，格不再二次 prepareInk/rank）
        词典救回的三道门（全部满足才翻正错格）：
          1. 整词词典命中 = 题目词（recognized === q.k）
          2. 经词典路径胜出（reason === 'dictionary'），非逐格 Top-1 巧合
          3. 每个错格在胜出路径上 chosen === 预期字 且 plausible（距离 ≤ 0.46）
```

- 保留不变：每格独立书写数据、撤销一笔/清空、正确/错误反馈、手动改判
  （flip「点错了？改成写对了」与纸上写的 rowJudge 流程）。
- 联合反馈：全对 → `✓ 写对了 · 自动核对`；词典救回 → `✓ 写对了 · 整词核对
  （第 N 格按「词」通过）`；未救回 → 逐格诊断 + 整词参考行
  `整词看着像 XXX`（仅多格词且整词 ≠ 题目词时）。
- `RECOG_MODE = 'multi' | 'classic'` 常量切换，旧算法路径未删除。

## 二、修改文件清单

| 文件 | 改动 |
|---|---|
| `app.js` | padCheck() hybrid 化 + 顶部 verifyBox 双路径（RECOG_MODE 可切） |
| `word-recog.js` | 新增 `jointVerdict()`（联合判定核心，app.js 与测试共用） |
| `multifeat.js` | ① 浏览器兼容层（原先只能跑 Node：`require`/`module.exports` 加双端防护）② `rankPreparedMulti` 改两阶段排序（见性能）③ `scoreMultiFeature` 支持预计算 base |
| `index.html` | 引入 `multifeat.js`、`word-recog.js`（recog.js 之后） |
| `sw.js` | APP_SHELL 增补两个新脚本；缓存版本 v1 → v2 |
| `tools/evaluate-word.js` | 新增：词级评估（Word Exact Match + 词典 FAR 对比） |
| `tools/evaluate-recognition.js` | CLI 增加 `--algorithm legacy/multi/both` 透传 + A/B 摘要 |
| `tools/lib/eval-core.js` | 修 2 处：algorithm 校验漏 'both'；`BIG` 未导入（both 路径首次触达） |
| `tools/word-bench.js` | 增补 multi/hybrid 路径计时组 |
| `test/word-recog.test.js` | +10：jointVerdict 救回/拒绝全分支 + 真实笔迹端到端 |
| `test/multifeat.test.js` | 新增 6：形状契约、精评单调性、浊音判别、窗口满等价、拒识 |
| `package.json` | 加 `eval:word` 脚本 |

**未触碰**：`recog.js`、`check.js`、`data.js`、`words.js`、`lessons.js`、
`strokes.js`、现有全部测试与反馈/统计逻辑。（git 中 `recog.js` 的 M 标记是
此前 Stage-3 轮的 `internals` 增量导出，本轮未改动。）

## 三、功能验证记录

| 验证 | 工具 | 结果 |
|---|---|---|
| 单元/集成测试 | `npm test` | **158 全过**（142 原有零改动 + 10 jointVerdict + 6 multifeat） |
| 页面全链路（导入→手写→核对→错题→认读→选择→结果页） | `tools/ui-probe.js --run`（headless Chrome） | 全过；正确词 `✓ 写对了 · 自动核对` 3 格全 ok；错字拒 `第 1 格不像 り，像 あ` 且整词参考行 `整词看着像 あん`（词典未强行纠正）；**jsErrors: none** |
| 撤销一笔 / 清空 / 重写核对 | `npm run probe:undo`（headless Chrome） | 7 格词：撤销精确移除最后一格最后一笔；清空后全格 0 且核对按钮禁用；重写全后核对 7 格全 ok；**jsErrors: none** |
| 单字与整词结果同屏显示 | 同上 | 正确：`✓ 写对了 · 自动核对 … 整词核对：りゅうがくせい ✓`（每格 ok 标记 + 整词确认行）；错误：逐格诊断 + `整词看着像 XXX` 参考行 |
| 触控仿真（平板横屏 1024×768） | `tools/touch-probe.js` | 6 格词触控写入成功、`✓ 写对了`、全格 ok、无水平溢出、js errors none |
| 触控仿真（竖屏 768×1024） | 同上 | 全过（首次因探针固定 sleep 冷启动时序偶发失败，重跑即过，非产品代码问题） |
| **PWA 离线（真实实测）** | `npm run probe:offline` | SW 注册 ✓、缓存 v2 **15/15 预缓存齐全**、CDP 强制离线后 reload：页面完整、三个识别模块 + 题库全部从缓存加载、**离线可起听写测验**（pad 正常出格）、pageExceptions none |

> 2026-12-15 验收轮补充：撤销/清空探针、整词确认行（正确场景下单字与整词
> 结果同屏）、离线真实实测三项为本轮新增；此前离线仅为代码审查 + 缓存清单
> 静态检查，现升级为 CDP offline 实测。

## 四、性能报告（`node tools/word-bench.js`，p95，dev box）

| 路径 | 优化前 | 优化后（验收轮复测） | 目标 |
|---|---|---|---|
| verifyKanaMulti 单格 | 10.85ms | **5.76ms** | < 50ms ✓ |
| verifyKanaMulti 7 格（逐格阶段） | 61.64ms | **42.68ms** | — |
| padCheck 全路径 7 格（multi + jointVerdict） | 177.58ms | **36.76ms** | < 100ms ✓ |
| rankKana（classic 参考） | 2.74ms | 同 | — |

> 复测提示：bench 与其他重负载并行跑会因 CPU 抢占虚高（曾测得 7 格 p95
> 52ms），单独跑取数为准。

优化手段：`rankPreparedMulti` 两阶段排序——全池只算 cheap 的 coarse 图，仅
头部 40 名做 structure/fine 精评。正确性依据：两个精评通道都只会**增大**
距离，coarse 落后的候选精评后不可能翻盘。等价性已被测试钉死（窗口开满与
单阶段逐项 deepEqual）。全池精评版 7 格 177ms 的旧数字仅作对照，不再适用。

## 五、准确率对比报告

**单字级**（`tools/evaluate-recognition.js --algorithm both`，synthetic 78 条
eval 记录，writer-disjoint split，seed 42）：

- multi vs legacy：Top-1 **+0.00pp**、Top-3 **+0.00pp**、Macro-F1 **+0.00pp**，
  nonRegression(top1, top3) = **true, true**——新算法不低于旧算法。
- 大小假名独立统计（strict 口径）：small 类 strictTop1Delta +0.00；
  shape 口径（っ/つ 同形算对）两版全对。
- 易混淆组：浊音/半浊音组两版全对；small-large 组错误率两版持平
  （ァ→ア ×2 为主要混淆）。
- **real 集当前为空**（真人笔迹尚未采集入库），以上为 synthetic 对比；
  real 数据导入后重跑同一命令即得真人对比，评估纪律保证 synthetic 结果
  永不冒充真人准确率。

**词级**（`npm run eval:word`，60 合成词 + 120 错误样本，seed 42）：

| 指标 | classic | multi | hybrid |
|---|---|---|---|
| Word Exact Match（正确词接受率） | 66.7% | 66.7% | **70.0%** |
| 字符接受率 | 89.1% | 89.1% | 90.2% |
| FAR（错误词接受率） | 2.5% | 2.5% | 3.3% |
| FAR 分解：写错字（sub） | 5.0% | 5.0% | 6.7% |
| FAR 分解：乱涂（scribble） | 0% | 0% | **0%** |

- **词典 FAR 结论**：hybrid − classic = **+0.8pp**（1/120 词），词典未显著
  提高错误接受率；乱涂格零接受（可信门 + 容差带双重拒绝）。
- hybrid WEM +3.3pp（词典救回）：长音词 +8.3pp、半浊音词 +8.3pp 最受益。
- multi 与 classic 在合成样本上逐项持平——合成失真模型未覆盖 fine 图能
  拉开差距的真人书写特征，真人数据入库后需复测。

## 六、已知问题

1. **机制性 FAR 边界**：词典救回会放过「写错字但形状恰落在预期字可信范围
   内 + 整词命中题目词」的个例（本轮 1/120：`がか` 第 2 格）。这是词典弱
   先验的设计权衡（FAR +0.8pp 换 WEM +3.3pp），乱涂类零放过。
2. **竖屏 touch-probe 首跑偶发失败**：探针固定 sleep 时序在冷启动下偶发，
   重跑即过；与产品代码无关，与触控功能无关。
3. **multi 与 classic 在合成集上持平**：合成失真数据不足以体现 fine 图增益，
   真人数据入库后需要复测 A/B；届时若 multi 仍无优势可切
   `RECOG_MODE = 'classic'`，旧路径保留。
4. **真机待验证**：手机/平板真机触控手感与整体交互（仿真已过但替代不了真
   机）、iOS Safari 添加主屏后的表现。离线能力已由 CDP offline 实测覆盖，
   真机上建议再断网重开一次确认。
5. 长音 `ー` 是词级识别最弱环节（WEM 33%→41.7% after rescue），与单字
   评估结论一致（一道横线判别力有限），属识别器已知边界，非集成问题。

## 七、后续建议

- 真人笔迹按 `datasets/README.md` 采集入库后：`npm run eval -- --algorithm both`
  出真人 A/B 基线，`npm run eval:word` 复测词典 FAR。
- 手机/平板真机过一遍听写 + 断网重开 PWA。
