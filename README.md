# kanadrill

练日语假名读音的网页。给假名写罗马字，或者给罗马字手写假名、自动核对。

> **平板优化版**（基于 [ShaoTH-C/kanadrill](https://github.com/ShaoTH-C/kanadrill) 修改，供个人使用）：
> - **手机 / 平板同一套页面自适应**：手机单列、宽度撑满；平板竖屏（700–899px）撑满宽度、正文 16.5px；
>   平板横屏（≥900px）首页左右两栏（左侧出题、右侧单词表 / 错题本 / 成绩），内容最大 1280px
> - **手写格子按屏幕算，分行也均衡**：手机 112px（长词省空间时降到 84px）、平板竖屏 160px、横屏 200px；
>   一行放不下就按「每行等分」折行，不会出现 5+1 那种一个格子孤零零掉到下一行
> - **核对按钮贴底**（≥700px）：测验页撑满视口高度，操作区（核对 / 撤销 / 清空）停在屏幕底边，握笔时不用滚屏找按钮
> - 触控细节：`touch-action:manipulation` 去双击缩放、手写画布 `touch-action:none` 防滚动误触、撤销/清空/读音做成 ≥44px 胶囊按钮、选择题在宽屏排 4 列
> - **自定义词表**：粘贴文本或导入 TXT/CSV 文件，自动推罗马字与难度，去重合并，支持导出备份、清空、单条删除；选「我的词表」即可出题
> - **认教材词表**：`1 中国（ちゅうごく）①［名］` 这种默写本格式直接能用——自动拆出汉字、读音、音调、词性，释义栏空着也能出题；也认 `かばん,书包` 和 `学校 がっこう 学校`
> - **看汉字写假名**：听写题面优先出汉字（有释义时一并显示），罗马字默认收起，点「提示读音」或按 H 才给
> - **选择题模式**：看释义/汉字选假名（4 选项，同体系干扰项优先），支持数字键 1-4，错题进独立错题本
> - 新增 PWA：manifest + 图标（`tools/gen-icons.js` 生成），平板"添加到主屏幕"后全屏运行
> - 新增 GitHub Actions 自动部署：`.github/workflows/deploy.yml`，推送到 main 即发布
> - 部署步骤：仓库 Settings → Pages → Source 选 **GitHub Actions**，之后访问 `https://<用户名>.github.io/<仓库名>/`

在线用（原版）：https://shaoth-c.github.io/kanadrill/

## Android APK（Capacitor 云端构建）

保留原 Web 应用与识别算法，用 Capacitor 8 把站点封成 Android 应用，由 GitHub Actions 云端打包：

- **自动构建**：push 到 `main`、PR、`workflow_dispatch`（手动触发）均会构建；推送 `v*` Tag 还会创建 Release 并附上 APK。
- **下载 APK**：进入仓库 Actions → 对应 **Build Android APK** 运行 → Artifacts → `KanaDrill-Android-APK`（含 `KanaDrill-debug.apk` 与 `build-info.txt`，保留 14 天）。
- **安装**：下载后把 APK 传到 Android 手机，允许「安装未知来源应用」后打开安装（Debug 版无需签名密钥）。
- **应用信息**：名称 `KanaDrill`，包名 `com.kanadrill.app`，minSdk 24 / targetSdk 36。
- **本地构建**（可选，需 Android SDK + JDK 21）：`npm ci && npm run prepare:web && npx cap sync android && cd android && ./gradlew assembleDebug`。
- Web 资源由 `tools/prepare-web.js` 从仓库根目录白名单复制到 `www/`（不含 node_modules、测试与数据工具），`npx cap sync android` 再同步到 Android 工程。改了页面/脚本后重新执行上述命令即可。

## 能干什么

- 认读：屏幕出假名（单词或单个假名），输入罗马字，自动批改。接受 Hepburn / 训令式 / 长音符号 / nn 这些写法，答错时逐个假名标注读音，告诉你错在哪一个。
- 听写：屏幕出罗马字和词义，你在格子里一格一个手写假名，点"核对"自动判。判错了告诉你哪一格不对、像哪个假名，并把标准字形垫在你写的字下面。也可以在纸上写，点"直接看答案"自己判。两种都能改判。
- 五十音图：清音、浊音、半浊音、拗音、外来语专用音，平假名 / 片假名 / 对照三种显示。有日语语音包的设备可以点格子发音。每一区都能勾几行直接出题。
- 错题本按题型分开记，连对两次自动移出；没做过的词优先出。
- 全部存在浏览器 localStorage 里，没有后端。

## 题库

`data.js` 里 2346 个词（平假名 1415，片假名 931），全部是纯假名写法，附中文释义。
难度分入门 / 进阶 / 挑战三档，按拍数、浊音、拗音、促音、长音自动算，不是手标的。

罗马字由 `check.js` 从假名推出来，所以词表里只需要维护假名和释义。加词后跑一次 `npm test`，
会检查每个词能被批改器接受、没有重复、难度标签对得上。

## 手写核对

`recog.js` 把笔迹按方向分到一张 10x10 的网格上（4 个方向通道，高斯模糊），跟 `strokes.js` 里的
假名骨架比余弦距离，取最近的。浊点和半浊点分不开的时候换 16x16 的细网格再比一次差异加权距离。
笔顺、笔画数、连笔、拆笔都不影响判定，写歪写扁靠 27 个小仿射预扭吸收。判定前按抖动量做自适应
平滑，不然鼠标手抖会把方向通道填满噪声。

前五行是 `npm test` 里的断言，157 个假名 × 7 档合成形变（抖动、旋转、拉扁、剪切、弹性变形、
连笔、拆笔、乱序）：

| | |
|---|---|
| 写对了被收下 | 98.7% |
| 写成同体系另一个假名 | 100% 拒 |
| 该写片假名却写了平假名（反之亦然） | 100% 拒 |
| 清音浊音写反 | 100% 拒 |
| 乱涂 | 100% 拒 |
| 单字耗时 | 9 ms |

下面两行是开发时另外量的，样本没进仓库所以 `npm test` 跑不到：把八种日文字体的字形细化成骨架
当作"另一种笔迹"，收下 97.9%（1256 个样本）；故意少写一笔，只有 63% 被判错。

判不了的：笔顺（方向栅格不看先后）、小写假名的大小（っ 和 つ 判为同一个）、
长音符 ー（一道大致水平的横就算对）。

## 整词识别

`word-recog.js` 在单字识别之上做整词组合：每格取 Top-K 候选，Beam Search 组合成词，
再用内置题库 + 我的词表（或调用方传入的词典）做**弱先验**消歧——词典只能在「每个格子
的笔迹都还说得过去」且「总距离差距在容差带（0.15）以内」时翻盘，错误笔迹永远不会被
词典强行纠正。Canvas 一格一个假名的输入方式不变。API、算法说明与性能数据见
[docs/word-recog.md](docs/word-recog.md)。

```js
const { recognizeWord } = WordRecog;                       // 浏览器全局
const r = recognizeWord(pad.boxes.map(st => st.strokes), { dictionary: [q.k] });
// r.recognized / r.reason / r.dictionaryMatch / r.margin / r.candidates
```

听写核对已按 hybrid 模式接入：每格多特征识别（`verifyKanaMulti`，可用
`app.js` 里的 `RECOG_MODE = 'classic'` 切回旧路径）+ 整词候选组合 + 词典弱
先验，词典只在「整词命中题目词且错格笔迹可信」时救回，乱涂与明显错字永不
被覆盖。接入细节、验证记录与性能/准确率对比见 [docs/integration.md](docs/integration.md)。

## 数据集与评估

上面表格的数字全部来自合成形变。要看**真人笔迹**下的真实表现，走 `datasets/` 的采集与评估
流程：笔迹 JSON 格式、匿名规则、导入/判重命令见 [datasets/README.md](datasets/README.md)。

```bash
node tools/import-dataset.js --in records.json --set real   # 导入 + 校验 + 判重
node tools/export-dataset.js --out backup.json              # 备份 / 导出（可原样导回）
node tools/evaluate-recognition.js                          # writer 划分 + 全套指标 + 混淆矩阵
node tools/confusion-matrix.js --in reports/xxx.predictions.json --set real
```

评估按书写者划分训练/评估两池（同一人绝不跨池），输出 Top-1 / Top-3 / Macro-F1 / FAR /
FRR / P95 延迟；真人与合成数据分开报告，合成数字永远不会被当成真人准确率。
`recog.js` 的识别逻辑不随数据集变化，评估只读不写。

## 导入自己的词表

「我的单词表」面板里三种写法都认，一行一个词：

| 写法 | 例子 | 说明 |
|---|---|---|
| 教材默写本格式 | `1	中国（ちゅうごく）①［名］` | 自动拆汉字 / 读音 / 音调 / 词性；序号、圈号、［词性］都能吃掉；中文释义栏空着也能用 |
| 假名 + 释义 | `かばん,书包` | 逗号 / TAB / 空格 / 全角逗号都行 |
| 三列 | `学校 がっこう 学校` | 汉字、假名、释义各占一列 |

- 罗马字和难度从假名自动推断，不用自己填。
- 含汉字的词要么写成 `汉字（假名）`，要么只写假名读音。
- 识别库只有 157 个假名（含小写 ゃゅょっ 和 ー），`ゔ`、`ぁぃぅぇぉ` 这类没有骨架的字会标出来，导入后只能用于认读 / 选择题。
- 扫描版 PDF 没有文字层，网页读不出来：用阅读器的「选择文字」复制后再粘贴，或先 OCR。
- `wordlists/` 里有一份示例（新标日初级上 第1课），面板上的「导入示例」按钮可以直接灌进去；新增课次改 `lessons.js` 后跑 `node tools/gen-wordlists.js` 重新生成 txt。

## 本地跑

没有构建，直接打开 `index.html` 就行。测试需要 node 20+：

```
npm test                      # 数据 + 识别 + 导入解析（33 例）
node tools/ui-probe.js --run  # 真浏览器跑一遍：导入 → 看汉字写假名 → 判分 → 结果页
node tools/touch-probe.js     # 模拟平板触屏（默认 1024x768，可传 768 1024 / 390 844）
node tools/shot.js 390 844 quiz shots/phone.png --cols   # 按真实设备视口截图 + 打印布局数据
```

`ui-probe.js` 会生成 `ui-probe.html`（已 gitignore），用无头 Chrome/Edge 跑完输出一份报告，
能抓到单元测试覆盖不到的 DOM 和交互问题。它自己起一个本地 HTTP 服务再打开页面：
`file://` 下跨域资源一失败，浏览器会把错误抹成没有文件名的 `Script error.`，看不到真正的原因。

`shot.js` 用 DevTools 协议设视口后截图。别用 `chrome --headless --window-size=390,844`：
Windows 上无头窗口有最小宽度，页面会按更宽的尺寸排版，截出来的图只是被裁掉，看着像布局坏了。
第三个参数是 `home` / `quiz` / `mcq` / `result`，`--cols` 会打印视口、scrollWidth、网格列和格子尺寸，
`--full` 截整页，`WORD=留学生` 可指定要看哪个词的题面。

`touch-probe.js` 通过 DevTools 协议把浏览器设成平板档（触屏 + DPR 2），用真实的
`touchStart/touchMove/touchEnd` 沿 KanjiVG 骨架把每个假名写进格子里，再点「核对」，
用来确认平板上真的能写、能判。手机尺寸（如 390 844）会走折行，一样能验。

这三个浏览器工具都需要本机有 Chrome（Edge 也行，`CHROME_PATH` 可覆盖），
`ui-probe.js` 自己起服务，`touch-probe.js` / `shot.js` 要先把仓库根目录用静态服务跑起来：
`python -m http.server 8798`（`PORT` 可覆盖）。

## 已知限制

- 发音靠系统的 Web Speech 日语语音，Windows 要在语言设置里装日语语音包，没有就不显示发音按钮。
- 假名字体走 Google Fonts，拉不到时退回系统日文字体。
- 手写核对只判字形，不判笔顺，也不判小写假名写得够不够小。

## 数据来源

`strokes.js` 的假名笔画骨架由 `tools/build-strokes.js` 从 [KanjiVG](https://kanjivg.tagaini.net)
导出，KanjiVG 是 CC BY-SA 3.0，这份导出数据同样按 CC BY-SA 3.0 使用。其余代码是 MIT。
