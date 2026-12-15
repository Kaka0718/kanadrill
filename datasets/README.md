# datasets/ - 真人手写笔迹数据集

本目录存放手写假名笔迹样本，用于**离线评估** `recog.js` 的识别质量，以及为后续算法工作
预留训练数据。全部数据只存本地 / 仓库内，**任何工具都不会把笔迹上传到远程服务**。

## 目录结构

```
datasets/
  README.md                  # 本文件：数据格式与采集规范
  real/                      # 真人手写数据（一个书写者一个文件）
    w-3f9a2c1d.json
    ...
  synthetic/                 # 合成数据（tools/gen-synthetic-dataset.js 生成，无真人笔迹）
    w-xxxx.json
```

`real` 与 `synthetic` 由**所在目录**决定，报告永远分开统计。同一 `writerId` 只允许出现在
一个 set 里（导入与评估工具都会拒绝冲突）。

## Writer 文件格式

每个书写者一个 JSON 文件，文件名就是 writerId：

```json
{
  "formatVersion": 1,
  "writerId": "w-3f9a2c1d",
  "source": "real",
  "records": [ { ...记录... } ]
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| formatVersion | 是 | 固定为 `1` |
| writerId | 是 | 匿名书写者 ID，格式 `w-` + 8~64 位小写十六进制 |
| source | 建议 | `"real"` 或 `"synthetic"`，必须与所在目录一致 |
| records | 是 | 记录数组，见下 |

## 单条记录格式（record）

每条记录**必须**包含以下六个字段：

```json
{
  "writerId": "w-3f9a2c1d",
  "expected": "あ",
  "script": "hiragana",
  "strokes": [[[31, 33], [33, 34], [40, 35]], [[50, 18], [51, 22], [48, 90]]],
  "device": "finger",
  "createdAt": "2026-12-14T21:00:00Z"
}
```

### 字段说明

| 字段 | 必填 | 规则 |
|---|---|---|
| `writerId` | 是 | 匿名 ID，`/^w-[0-9a-f]{8,64}$/`。**禁止真实姓名、账号、邮箱、手机号**——格式校验会直接拒绝。由采集端生成（见下）或导入时用 `--new-writer` 分配 |
| `expected` | 是 | 目标假名，单字符，必须存在于 `strokes.js` 模板池（157 个假名） |
| `script` | 是 | `"hiragana"` 或 `"katakana"`，必须与 `expected` 的类别一致（`ー` 两者皆可）。不接受 `"all"`——每条记录都要明确书写类别 |
| `strokes` | 是 | 笔迹数组：每笔是一个点序列，每点 `[x, y]` 或 `[x, y, t]`（t 为可选毫秒时间戳）。坐标为任意局部坐标系的有限数值（识别前会按包围盒归一化），绝对值 ≤ 1e5。至少 1 笔、总共 ≥ 2 个点。`NaN` / `Infinity` / 字符串坐标会整条拒绝 |
| `device` | 是 | 字符串：`finger` / `stylus` / `mouse` / `touchpad` / `trackpad` / `other`；或对象 `{"type": "finger", "os": "Android 14", "browser": "Chrome"}`（对象允许携带非个人身份的硬件/浏览器信息） |
| `createdAt` | 是 | ISO 8601 时间（如 `2026-12-14T21:00:00Z`），不得早于 2020、不得晚于当前时间 + 24h |
| `recordId` | 否 | 记录 ID，非空字符串，便于溯源 |

坐标示例基于 KanjiVG 的 109×109 盒子（与 `strokes.js` 模板同坐标系），但**不是硬性要求**——
任意坐标系都可以，识别管线自带尺度归一化。

## 校验与判重

导入工具 `tools/import-dataset.js` 做三件事：

1. **格式校验**：上述所有规则，任何一条失败即整批拒绝，并逐条列出错误原因。
2. **精确判重**：`expected + strokes` 规范化后取 SHA-256。同一笔迹（哪怕换了个文件名、
   换个 writerId）再次导入会被拒绝。
3. **结构判重**：笔数 + 每笔点数 + 每笔弧长（0.1 量化）。复制一份笔迹再微调几个坐标也会
   被抓住。判重范围是**整个数据集**，不限单个人。

被拒绝的重复样本可用 `--skip-duplicates` 跳过（其余样本照常导入）。

## 匿名 writerId 生成

```bash
# 采集端生成
node -e "console.log('w-' + require('crypto').randomBytes(4).toString('hex'))"

# 或导入时分配
node tools/import-dataset.js --in today.json --set real --new-writer
```

**不要**在记录、文件名或目录名里出现任何能对回真人的信息。如果需要自己备注是谁写的，
把映射记在本地（`writers.local.json` 之类，**加入 .gitignore，不要提交**）。

## 导入命令

```bash
# 单条 / 数组 / writer 文件 / 导出包四种输入都支持
node tools/import-dataset.js --in path/to/records.json --set real

# 采集端没写 writerId 时统一分配
node tools/import-dataset.js --in today.json --set real --writer-id w-3f9a2c1d

# 生成合成示例数据（评估管线冒烟用，不是真人数据）
# writerId 由 seed 派生：同一命令重新生成的文件逐字节一致，不会与旧数据撞判重
node tools/gen-synthetic-dataset.js
```

导入带 source 标记的输入（writer 文件 / 导出包）时，标记必须与 `--set` 一致；
**合成数据不会被允许改标成真人数据**，反之亦然。

## 导出命令

```bash
# 导出全部数据（备份 / 迁移）
node tools/export-dataset.js --out backup.json

# 只导出一个 set 或一个书写者
node tools/export-dataset.js --out real-backup.json --set real
node tools/export-dataset.js --out one-writer.json --writer-id w-3f9a2c1d
```

导出包结构：`{ formatVersion, tool, exportedAt, set, writers: [{ writerId, source, records }], summary }`。
导出前强制校验数据集：存在非法记录、重复笔迹或 writerId 跨 set 时直接拒绝，不打包脏数据。
导出包可直接回读导入，做到备份 → 恢复无损 round-trip：

```bash
node tools/import-dataset.js --in real-backup.json --set real
```

导出文件包含匿名笔迹数据：仅存本地，**未经书写者同意不要上传或分享**。

## 评估命令

```bash
# 完整评估：writer 划分 + 全部指标 + 混淆矩阵，报告写入 reports/
node tools/evaluate-recognition.js

# 自定义划分种子 / 评估比例 / 冒充采样数
node tools/evaluate-recognition.js --seed 42 --eval-fraction 0.5 --imposter-k 3

# 单独渲染混淆矩阵
node tools/confusion-matrix.js --in reports/xxx.predictions.json --set real --format md
node tools/confusion-matrix.js --in reports/xxx.predictions.json --set synthetic --format csv
```

输出物：

| 文件 | 内容 |
|---|---|
| `reports/eval-*.json` | 评估报告（划分清单、Top-1/Top-3、Macro-F1、FAR、FRR、P95 延迟、混淆矩阵） |
| `reports/eval-*.predictions.json` | 每条记录的判定明细（供混淆矩阵工具重新渲染） |
| `reports/eval-*.confusion-<set>.md/.csv` | 分 set 的混淆矩阵 |

### 关键纪律

- **训练 / 测试按 writerId 划分**：同一书写者的笔迹永远只进一个池，划分后双重断言，
  违反即拒绝评估。报告里列出完整的 train / eval writer 清单。
- **real 与 synthetic 永远分开报告**：报告不提供混合准确率——混合数字会把合成数据
  的得分伪装成真人水平。synthetic 一节自带醒目免责声明。
- **报告可复现**：固定 `--seed` 且数据不变时，除 `meta`（生成时间 / Node 版本 / 耗时）
  与延迟数字外，报告逐字节一致。数据指纹 `datasetFingerprint` 用于核对数据未变。

## 采集建议

- **设备多样化**：finger（手机触屏）、stylus（手写笔）、mouse 至少覆盖前两类；真人数据
  集中在一种输入方式会高估/低估真实场景表现。
- **每个字符多写几遍**：同一字符同一人建议 3–5 遍，中间夹着写别的字，避免连续写同一个
  字导致笔迹高度雷同。
- **覆盖易混对**：ぬ/め、れ/ね/わ、シ/ツ、ソ/ン、清浊对（か/が、は/ば/ぱ）多采；
  这些是识别质量的主要风险点。
- **小假名**：っ、ゃ、ゅ、ょ按自然习惯写（大形缩小即可，识别按同形处理）。
- **不要摆拍**：按平时手感写，故意写标准形会让 real 数据失去意义。
- **单人单文件**：一个书写者的所有记录合并进一个 `<writerId>.json`，导入工具会自动
  合并排序。
- **先同意后采集**：采集前确认书写者知晓笔迹会进入数据集；未同意的笔迹不要导入。
