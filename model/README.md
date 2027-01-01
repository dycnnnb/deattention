# DeAttention：模型与实验

**新课题主线：[会话状态模型 v1](SESSION_STATE.md)**：用清华曝光日志预测下一次已记录曝光是否观看超过 3 秒。下文是旧的首帧视觉研究，包括独立的 [Static v2](STATIC_DEATTENTION.md) 和 [多时间窗 v1](DEATTENTION.md)，不参与状态模型训练。

输入是视频的第一张可解码画面，或直接输入 RGB 图片。输出是二维空间概率分布，不输入后续帧、音频、观看时长或个人眼动历史。模型是独立的轻量基线：ImageNet ResNet-18 特征、显著性预测头、可学习的中心先验权重和空间归一化。DeepGaze IIE 是冻结的对照，不是这个模型的初始化权重。

## 数据与评估协议

- [项目 Drive](https://drive.google.com/drive/folders/1oNLrCxr8lZmcM3fdYGj91Jj3SKqPwS78) 下的 [dataset](https://drive.google.com/drive/folders/1-27CBDzMq1jJHhsm8sXhcnCl2VfQZTPj) 里，CrowdSAL 的两份注视 JSON 已与本地 `0001`、`3001` 做 SHA-256 比对，内容完全相同。与视频配对的试跑数据来自 [CrowdSAL](https://huggingface.co/datasets/ANDRYHA/CrowdSAL) 固定版本 `b68bdf1ffa5e4d3f5e13c55c9e4b659f7971e89a`。
- 标注是**鼠标模拟注视**，不是眼动仪数据。读取 JSON 第 0 项，点的原始顺序为 `[y, x]`，转换成首帧像素对应的 `[x, y]`。保留重复观测，检查越界并记录无首帧标注的 ID。保持画面显示比例，训练和评分都屏蔽为凑方形而加的边框。没有把源视频自带的边框误当成可自动裁掉的区域。
- 官方 `Test` 始终保留用于测试；官方 `Train` 中 ID 能被 5 整除的样本是验证集。按视频宏平均，分别报告横屏和竖屏；最佳 checkpoint 由验证集 NLL 决定。CC 比较的是概率图和在训练网格上平滑后的标注密度。NSS 在原始注视点取样。IG 是相对固定高斯中心先验的每点比特数。
- 清华 ShortVideo 可用作应用端首帧推理，不当作有标签训练集。KuaiRand / KuaiRec 的行为日志不提供空间注视标签。扩大样本时先核对可用许可、纵横比例、原始视频 ID 和近重复片段，避免不同数据集或切片跨集合泄漏。

## 本机与复现

本机已建 `.venv`，继承现有的 Python 3.11 和 PyTorch `2.11.0+cu128`；`torchvision 0.26.0+cu128` 安装在虚拟环境内。RTX 5060 Laptop GPU 实测可训练。换机器时按 [PyTorch 官方指引](https://pytorch.org/get-started/locally/) 安装匹配的 `torch` 和 `torchvision`，再安装 `requirements.txt`。默认训练使用预训练特征并冻结编码器；首次使用需要 ResNet-18 权重，缓存放在 `weights/torch/hub/checkpoints/`。现有 `hf` 可用，不需要 `irm | iex`。

已下载的试跑样本在 `raw-data/crowdsal/`：`Train/{Videos,Fixations}/0001…0016` 和 `Test/{Videos,Fixations}/3001…3006`，用相同 ID 配对 `.mp4` 和 `.json`。只按文件下载需要的片段，不下载整个数据集：

```powershell
.\fetch-crowdsal.ps1         # 下载下方命令所需的试跑样本（本机已完成）
.\fetch-crowdsal.ps1 -TrainIds 20,25,30 -TestIds 3007,3008 -DryRun
```

在 `F:\deattention\model` 执行；复跑请用新的输出路径，避免覆盖现有记录：

```powershell
$p = '.\.venv\Scripts\python.exe'
& $p prepare.py --out prepared/crowdsal-next
& $p firstframe.py train --manifest prepared/crowdsal-next/manifest.json --out runs/crowdsal-next --epochs 6 --device cuda
& $p firstframe.py eval --manifest prepared/crowdsal-next/manifest.json --checkpoint runs/crowdsal-next/best.pt --out runs/crowdsal-next/test.json
& $p firstframe.py predict --checkpoint runs/crowdsal-pilot/best.pt --input raw-data/crowdsal/Test/Videos/3001.mp4 --grid 288x512 --out runs/example.npy
& $p -m unittest -v
```

推理结果是 `float32`、形状 `[高度, 宽度]`、非负且总和为 1 的 `.npy`。视频默认保留显示方向和显示尺寸；`--grid` 适合导出统一的项目坐标网格。同一显示布局的两条视频才能直接用 `np.minimum(p1, p2).sum()` 比较。不要把不同内容裁切或不同 UI 留边的概率图直接重叠。

## DeepGaze IIE 对照

[Drive 权重](https://drive.google.com/file/d/1etn0MFyzPx9iSuiGlhyYxWB0DqzF8r_g/view) 对应 [DeepGaze 官方发布](https://github.com/matthias-k/DeepGaze/releases/tag/v1.0.0)，目标位置为 `weights/deepgaze2e.pth`。校验 SHA-256：`49b65724184f43a2b60426c29c12fd2b743b47ad9eb3435d3dd28e50ea4e2585`。对照入口使用官方 `v1.1.0` Python 实现，严格载入本地权重；不另行下载旧 backbone，不修改权重。注意对照读取的是同一预处理首帧，去掉人为边框后以长边 512 推理，再还原到同一评分网格；不拿此数值与使用原始高清图的论文结果直接比较。默认均匀先验，可显式使用 `--centerbias weights/centerbias_mit1003.npy`。

```powershell
& $p firstframe.py eval --manifest prepared/crowdsal-pilot/manifest.json --checkpoint runs/crowdsal-pilot/best.pt --deepgaze-weights weights/deepgaze2e.pth --out runs/crowdsal-pilot/test-vs-iie.json
```

重建对照环境时安装官方 tag：`& $p -m pip install --no-deps https://codeload.github.com/matthias-k/DeepGaze/zip/refs/tags/v1.1.0`。未确认 DeepGaze 代码与权重的再分发授权，不随项目公开分发。

## DeepGaze IIE 首轮微调

冻结原模型全部参数，只训练一个共享倍率，缩放所有 DeepGaze finalizer 对 MIT1003 中心先验的权重。只用训练集反传，以验证 NLL 选轮次，未修改的原版权重（倍率为 1）也参与验证比较。原始 `.pth` 不被改写。`adapter.json` 是选中的版本，`candidate.json` 是微调轮次中验证最好的实验版，即使它没有超过原版也会保留。

```powershell
$p = '.\.venv\Scripts\python.exe'
& $p finetune_deepgaze.py train --manifest prepared/crowdsal-pilot/manifest.json --out runs/deepgaze-next-ft --device cuda
& $p finetune_deepgaze.py predict --adapter runs/deepgaze-pilot-ft/candidate.json --input raw-data/crowdsal/Test/Videos/3001.mp4 --grid 288x512 --out runs/example-tuned.npy
```

首轮在 RTX 5060 上训练了 8 轮。原版验证 NLL 是 `8.7612`，最好的微调候选（第 1 轮，倍率 `1.0672`）是 `8.7628`，因此选中的 `adapter.json` 保留原版。`runs/deepgaze-pilot-ft/` 包含候选、例图、逐轮的 `training.json` 和只在选定轮次后生成的 `test.json`。测试报告中选中模型和原版相同，是因为未通过验证的候选没有被选用。这里复用的是试跑测试集，不是新的盲测；验证集只有 3 条横屏片段。

## 蒸馏训练

冻结 DeepGaze IIE，用 MIT1003 先验生成训练首帧的软标签。保持原先的 ResNet-18 学生架构、训练划分和验证选模标准，试跑损失为 `0.25 × 注视点 NLL + 0.75 × KL(教师概率 || 学生概率)`。教师只为训练集生成缓存，边框不进入损失。预测时学生独立运行，不需要 DeepGaze 权重或教师缓存。

```powershell
$p = '.\.venv\Scripts\python.exe'
& $p distillation.py --manifest prepared/crowdsal-pilot/manifest.json --out prepared/crowdsal-teacher-next --device cuda
& $p firstframe.py train --manifest prepared/crowdsal-pilot/manifest.json --teacher-cache prepared/crowdsal-teacher-next --teacher-weight 0.75 --epochs 6 --out runs/crowdsal-distilled-next --device cuda
& $p firstframe.py predict --checkpoint runs/crowdsal-pilot-distilled/best.pt --input raw-data/crowdsal/Test/Videos/3001.mp4 --grid 288x512 --out runs/example-distilled.npy
```

试跑在 `runs/crowdsal-pilot-distilled/`。第 2 轮按验证 NLL 入选，验证 NLL 为 `8.853`，不及纯监督版的 `8.688`。复用的 6 条试跑测试视频上，IG（相对中心先验，bits/点）从 `+0.220` 升到 `+0.328`，两条竖屏从 `−0.087` 升到 `+0.084`；DeepGaze IIE 对照仍是 `+0.746` 和 `+1.134`。这是轻量学生值得继续验证的信号，不是泛化或替换教师的证据。

## 蒸馏学生的分层微调

从蒸馏版 `best.pt` 开始，训练数据和蒸馏损失不变。比较两种策略：只训练显著性预测头（`head_only`），或同时解冻最后一个残差块的两个卷积（`last_block`）；冻结中心先验和所有 BatchNorm，预测头学习率 `2e-4`，解冻卷积 `2e-5`。原始学生和各策略均用竖屏验证集 NLL 比较，选定后才计算竖屏测试分数。

额外准备了 9 条竖屏验证视频和 7 条竖屏测试视频，未进入训练或上次试跑。来源索引核对了 YouTube/Vimeo 原视频 ID；脚本另拦截重复的样本 ID 与相同首帧。只用于同一 CrowdSAL 数据集内的探索性比较，不代表真实眼动或其他平台上的表现。

```powershell
$p = '.\.venv\Scripts\python.exe'
.\fetch-crowdsal.ps1 -TrainIds 45,140,180,200,240,245,275,295,370 -TestIds 3008,3010,3016,3018,3020,3024,3029 -Destination raw-data/crowdsal-portrait-holdout
& $p prepare.py --root raw-data/crowdsal-portrait-holdout --out prepared/crowdsal-portrait-next
& $p finetune_student.py --manifest prepared/crowdsal-pilot/manifest.json --portrait-manifest prepared/crowdsal-portrait-next/manifest.json --parent runs/crowdsal-pilot-distilled/best.pt --teacher-cache prepared/crowdsal-pilot-teacher --out runs/crowdsal-portrait-next --device cuda
```

本次结果在 `runs/crowdsal-portrait-ft/`。竖屏验证 NLL 原版 `9.4016`、只调预测头 `9.3804`、解冻末块 `9.3780`；后者第 6 轮按验证入选。新竖屏测试的 IG 为 `+1.059` bits/点，低于未微调蒸馏版的 `+1.136` 和 DeepGaze IIE 的 `+1.256`，因此暂不替换当前模型。`validation.json`、`test.json` 和导出的 `3008.npy` 可用于检查本次实验。

## 内容与屏幕先验：平移一致性训练

为短视频切换的重叠分析重新训练一个显著性预测头，使用冻结的 ImageNet ResNet-18 视觉特征，不修改 DeepGaze 的参数。输出两张概率图：`P_content = softmax(g(首帧))`，`P_fix = softmax(g(首帧) + α log P_screen)`。前者无显式屏幕先验，但不保证完全没有中心偏差。后者继续拟合原始注视点。

[DeepGaze IIE](https://openaccess.thecvf.com/content/ICCV2021/papers/Linardos_DeepGaze_IIE_Calibrated_Prediction_in_and_Out-of-Domain_for_State-of-the-Art_Saliency_ICCV_2021_paper.pdf) 已经使用内容显著性和中心先验；本项目比较的是**对内容图单独蒸馏并约束其平移一致性**，再用两种概率图分别计算切换重叠。训练时只让内容图跟随画面水平平移，屏幕先验不动。平移损失用重叠有效像素上的 Jensen–Shannon 散度，避免循环回绕和新增空白边缘进入目标；不会伪造平移后的人工注视点。

三个变体共用数据、初始化和架构：`standard` 蒸馏含 MIT1003 先验的总图；`content` 改为蒸馏输入均匀先验的教师内容图；`content_shift` 再加平移一致性约束。验证仍以人工点 NLL 选轮次，单独报告总图 IG 与内容图的平移误差（总变差，越低越好）。

```powershell
$p = '.\.venv\Scripts\python.exe'
.\fetch-crowdsal.ps1 -TrainIds 18,23,46,48,49,52,77,78,108,129,132 -TestIds @()
& $p prepare.py --root raw-data/crowdsal --out prepared/crowdsal-content-next
& $p distillation.py --manifest prepared/crowdsal-content-next/manifest.json --out prepared/crowdsal-mit-next --device cuda
& $p distillation.py --manifest prepared/crowdsal-content-next/manifest.json --uniform-prior --out prepared/crowdsal-uniform-next --device cuda
& $p content_attention.py train --manifest prepared/crowdsal-content-next/manifest.json --holdout prepared/crowdsal-portrait-holdout/manifest.json --standard-teacher prepared/crowdsal-mit-next --uniform-teacher prepared/crowdsal-uniform-next --out runs/crowdsal-content-next --device cuda
```

在同一屏幕网格上分别对 `P_fix` 和 `P_content` 计算 `sum(min(P_i, P_j))`，可以展示重叠对屏幕先验的敏感性。数值之差不是先验的因果效应；本实验使用鼠标模拟标注，留出集没有实际连续划动，也不是重新采集的盲测。

本次在 `runs/crowdsal-content/`，训练 24 条（其中 14 条竖屏），沿用 9 条竖屏验证和 7 条竖屏测试。三个变体各训练 8 轮。测试的内容图平移误差分别为 `0.0908`、`0.0830`、`0.0815`；总图 IG 分别为 `+1.061`、`+1.051`、`+1.051` bits/点，DeepGaze IIE 为 `+1.256`。平移一致性改善是小样本工程结果，不是注视预测精度提升或文献首创的证据。

```powershell
& $p content_attention.py predict --checkpoint runs/crowdsal-content/content_shift.pt --input raw-data/crowdsal-portrait-holdout/Test/Videos/3008.mp4 --grid 288x512 --content-out runs/example-content.npy --total-out runs/example-total.npy
```

无需教师或缓存即可推理。`report.json` 是消融结果，`overlap-example.json` 用两条非连续观看的样例演示两个重叠值的算法。

## 独立竖屏留出验证

直接使用三个已保存的权重，不重新训练或选参数。按 MP4 元数据从此前未使用的官方测试样本中选取 16 条 9:16 视频，排除已使用的 YouTube/Vimeo 原视频 ID、样本 ID 与相同首帧。使用 [CrowdSAL 的鼠标模拟注视](https://videoprocessing.ai/datasets/crowdsal.html)，将第 0 帧点分布平滑并投到同一 144×256 网格。对 16 条的 120 个不同视频配对，比较模型图重叠和标签图重叠的 Spearman 排名相关；配对共享视频，不能当作 120 个独立样本。

在 `runs/content-blind-audit/report.json` 中，主设置（平滑 σ=4，在 256 输入网格上）内容图 `ρ=0.391`，总图 `ρ=0.288`，DeepGaze IIE `ρ=0.382`。将带宽换到 2、8 像素时，内容图仍优于同模型总图；轮流排除一个视频后差值仍为正（`+0.043` 至 `+0.144`，**不是置信区间**）。DeepGaze IIE 在不同带宽下不总落后。三个变体的内容图平移误差依次是 `0.0949`、`0.0897`、`0.0883`；单帧注视 IG 为 `+0.667`（平移版）对 `+0.841`（DeepGaze IIE）。证据只支持此留出集上的离线重叠，不支持真实划动、因果或观看时长结论。

```powershell
$p = '.\.venv\Scripts\python.exe'
& $p prepare.py --root raw-data/crowdsal-blind-audit --out prepared/crowdsal-blind-next
& $p validate_content.py --manifest prepared/crowdsal-blind-next/manifest.json --exclude prepared/crowdsal-content/manifest.json prepared/crowdsal-portrait-holdout/manifest.json --out runs/content-blind-next --device cuda
```

真实切换验证尚未做：目前项目目录和给定 Drive 中未找到同时包含匿名前后视频 ID、切换时间、同步注视时间及屏幕坐标、且能对齐对应视频首帧的记录。模拟眼动演示不能作为真值。

## 视频对排序续训

在已有 `content_shift.pt` 上做一次受控续训。对同一锚点视频 A，当鼠标标注显示 `overlap(A, B) - overlap(A, C) >= 0.04` 时，要求模型也将 B 排在 C 前。训练损失采用 [成对排序](https://www.microsoft.com/en-us/research/publication/learning-to-rank-using-gradient-descent/)式的平滑惩罚，重叠仍是归一化概率图的[像素最小值之和](https://openaccess.thecvf.com/content_ECCV_2018/papers/Matthias_Kummerer_Saliency_Benchmarking_Made_ECCV_2018_paper.pdf)。只重新训练预测头及先验系数，保留原有注视点、内容蒸馏和平移约束；`continuation` 是同初始化、样本、轮数和学习率的无排序对照。

只使用已有 14 条竖屏训练样本。用原有 9 条竖屏验证样本选模型：总图 NLL 不得比未续训版高 `0.05`，再选内容图配对 Spearman 最高的一轮。不看测试选轮次或调权重。新增留出测试不复用之前的 16 条，并加入两种推理对照：普通蒸馏模型不加先验、DeepGaze IIE 用均匀先验。

```powershell
$p = '.\.venv\Scripts\python.exe'
.\fetch-crowdsal.ps1 -TrainIds @() -TestIds 3092,3104,3105,3108,3109,3110,3121,3133,3134,3147,3154,3161,3165,3172 -Destination raw-data/crowdsal-pairwise-audit
& $p prepare.py --root raw-data/crowdsal-pairwise-audit --out prepared/crowdsal-pairwise-next
& $p pairwise_attention.py --manifest prepared/crowdsal-content/manifest.json --validation prepared/crowdsal-portrait-holdout/manifest.json --old-audit prepared/crowdsal-blind-audit/manifest.json --test prepared/crowdsal-pairwise-next/manifest.json --uniform-cache prepared/crowdsal-content-uniform --out runs/crowdsal-pairwise-next --device cuda
```

主测试在 `runs/crowdsal-pairwise/report.json`：14 条新竖屏视频、91 个相互依赖的配对。主设置（σ=4）的 Spearman：未续训 `0.216`，普通续训 `0.204`，排序版 `0.221`，普通蒸馏仅在推理时去先验 `0.274`，DeepGaze IIE + MIT1003 `0.286`，DeepGaze IIE + 均匀先验 `0.248`。排序和普通续训的差为 `+0.017`，逐个排除视频后区间跨零（`−0.005` 至 `+0.036`）；不是稳定胜出。这里的数值之差不代表真实划动行为。

用先前已查看的 16 条做冻结复核（`secondary-overlap.json`），相同顺序为 `0.391 / 0.316 / 0.343 / 0.376 / 0.382 / 0.340`。排序版在两批都高于普通续训，但均落后于仅在推理时去先验的普通蒸馏模型；未续训的内容模型在旧批次领先，在新批次没有复现。当前不替换未续训版，也不将去掉中心先验视为通用改进。排序版权重和两张 `3092` 概率图保留作实验产物。

## 竖屏训练集扩容

在旧的 24 条训练视频上增加 32 条 CrowdSAL 竖屏 Shorts，只选择来源索引标为允许复用、显示接近 9:16、且原视频 ID 未用过的样本。另按同一规则抽取 14 条全新官方测试片段；此前两个测试集都不参与训练、选轮次或本轮评分。验证仍是原来的 9 条竖屏片段。三种训练方法各用相同的模型、初始种子、损失和 8 轮上限，按验证 NLL 选轮次。扩容后每轮更新步数较多，所以比较的是扩容后的训练方案，而非严格隔离训练数据量和优化步数的因果实验。

```powershell
$p = '.\.venv\Scripts\python.exe'
& $p prepare.py --root raw-data/crowdsal --extra-root raw-data/crowdsal-expansion-train --out prepared/crowdsal-expanded-next
& $p prepare.py --root raw-data/crowdsal-expansion-test --out prepared/crowdsal-expansion-test-next
& $p distillation.py --manifest prepared/crowdsal-expanded-next/manifest.json --reuse-manifest prepared/crowdsal-content/manifest.json --reuse-cache prepared/crowdsal-content-mit --out prepared/crowdsal-expanded-mit-next --device cuda
& $p distillation.py --manifest prepared/crowdsal-expanded-next/manifest.json --uniform-prior --reuse-manifest prepared/crowdsal-content/manifest.json --reuse-cache prepared/crowdsal-content-uniform --out prepared/crowdsal-expanded-uniform-next --device cuda
& $p content_attention.py train --manifest prepared/crowdsal-expanded-next/manifest.json --holdout prepared/crowdsal-portrait-holdout/manifest.json --test-manifest prepared/crowdsal-expansion-test-next/manifest.json --standard-teacher prepared/crowdsal-expanded-mit-next --uniform-teacher prepared/crowdsal-expanded-uniform-next --out runs/crowdsal-expanded-next --device cuda
& $p compare_training_scale.py --manifest prepared/crowdsal-expanded-next/manifest.json --old-manifest prepared/crowdsal-content/manifest.json --validation prepared/crowdsal-portrait-holdout/manifest.json --test prepared/crowdsal-expansion-test-next/manifest.json --exclude prepared/crowdsal-blind-audit/manifest.json prepared/crowdsal-pairwise-audit/manifest.json --run runs/crowdsal-expanded-next --out runs/crowdsal-expansion-audit-next --device cuda
```

教师缓存只在权重、中心先验、画面 PNG 的 SHA-256 和有效画面框都一致时重用。比较脚本在评分前验证旧训练样本完整保留、额外样本均为竖屏，并按来源 ID 与首帧检查测试集与既有样本不重合。

本轮完成 56 条训练（46 条竖屏），每套缓存复用旧 24 张，新增计算 32 张。`runs/crowdsal-expansion-audit/report.json` 使用相同的 14 条新测试做比较。内容加平移版的单帧 IG 从 `+1.091` 提升到 `+1.175` bits/点（同批 DeepGaze IIE `+1.181`），但配对重叠 Spearman 从 `0.644` 降到 `0.549`；扩容后的普通蒸馏不加显式先验为 `0.576`。更换平滑带宽、逐个移除测试视频，扩容版的配对排序仍低于原版（`robustness.json`）。因此新版是单帧预测候选，不替换用于重叠比较的旧版。所有分数均来自 CrowdSAL 鼠标代理标注，不代表真实划动眼动。

## 试跑产物

- `prepared/crowdsal-pilot/manifest.json`：13 训练 / 3 验证 / 6 测试。竖屏分别是 3 / 0 / 2 条，不能据此做竖屏效果结论。
- `runs/crowdsal-pilot/best.pt`（第 3 轮）、`training.json`、`test.json` 和首帧概率图 `3001.npy`。测试集整体 IG 为 `+0.220` bits/点；竖屏两个样本的 IG 为 `-0.087` bits/点，未胜过中心先验。
- DeepGaze IIE 的本地 `.pth` 与 Drive 文件的 SHA-256 一致。对照报告 `test-vs-iie.json`（均匀先验）和 `test-vs-iie-mit1003.json`（MIT1003 先验）均已在 CUDA 上生成。后者整体 IG `+0.746`，竖屏 IG `+1.134`；这些是试跑结果，不用于声称跨数据集性能。
- 下一轮优先补齐竖屏训练和独立验证样本，再扩大测试集；定稿前用目标产品的首帧和独立采集的眼动数据复核。不要把第 0 帧鼠标位置解释成真实用户划入后的凝视反应。
