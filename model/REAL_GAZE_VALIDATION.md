# 首帧模型 | 真人眼动验证

目标域采集已整理成[竖屏首帧眼动实验包](PORTRAIT_GAZE_LAB.md)。其中锁定了刺激、排程、对照输出和纳入规则，尚未采集真人结果。

目标仍是 **一张第一帧 RGB → 一张空间注视概率图**。本轮只评分，不训练、不挑轮次、不更新 `runs/deattention-static-v2` 权重。结果保存在 [report.json](runs/deattention-static-real-gaze/report.json) 和 [逐刺激结果](runs/deattention-static-real-gaze/per-stimulus.csv)。

## 数据是否能回答目标问题

| 来源 | 核查结果 | 本轮使用 |
| --- | --- | --- |
| [MIT1003](https://people.csail.mit.edu/tjudd/WherePeopleLook/) | 真人在静态刺激上的注视点。HF 固定版本实际有 224 对可解码、尺寸匹配的竖幅刺激及点图，未裁剪横图代替竖图。 | 真眼动 + 竖幅；**不是视频**，没有滑动或首帧时序。 |
| [SalTempto](https://arxiv.org/html/2610.03276v1) | 真人视频眼动。使用官方 10 条验证视频，仅取本地转换的 `images/0001.png` 和 `fixation/0001.png`，约为开场前 167 ms。预刺激中央十字强烈约束第一窗，部分旧转换缺少完整补帧记录。 | 真眼动 + 视频开场；**是横屏**，不是手机滑动。 |
| [竖/横电影对照数据](https://zenodo.org/records/20141989) | 发布眼动 CSV 及少量低清带水印剧照，非逐帧的完整原始刺激。 | 未能核实可无歧义配准的竖屏原始首帧及首帧眼动，不评分。 |
| [双屏 TikTok 数据](https://zenodo.org/records/21156389) | 发布注视分属电视/平板/屏外的兴趣区结果，原始眼动记录未发布。 | 兴趣区不是短视频画面内的像素真值，不评分。 |
| [EXIST 2026](https://nlp.uned.es/exist2026/) | 采集阶段确实有 TikTok 和眼动仪，但发布的辅助特征是区间聚合量而非原始时序，[参赛报告 §3.2](https://ceur-ws.org/Vol-4283/paper168.pdf#page=3)。 | 不能从公开特征复原首帧注视点，不评分。 |
| 清华校正版首帧 | 有 957 张校正首帧及部分行为关联，无同帧空间眼动坐标。 | 可演示，不能算空间注视精度。 |

没有核实到同时满足**原生竖屏短视频、确切展示的第一画面、可对齐的真人空间眼动**的公开评分集。两组诊断互补，不能拼成目标任务已完成验证。

## 冻结结果

单位为相对同一固定高斯中心的 bit/标注非零像素。先逐图算，再等权平均。关闭图像分支后的对照保留原模型的中心增益。SalTempto 训练集中心对照取自早期 v1 的训练集先验，仅用开场分量，从未用这 10 条视频拟合。MIT JPEG 点图以灰度 ≥128 取非零位置，不能还原每个观察者或同像素重复次数。因 DeepGaze IIE 的[发表协议](https://openaccess.thecvf.com/content/ICCV2021/papers/Linardos_DeepGaze_IIE_Calibrated_Prediction_in_and_Out-of-Domain_for_State-of-the-Art_Saliency_ICCV_2021_paper.pdf#page=4)使用 MIT1003，且本机中心图也来自 MIT1003，本轮不把 IIE 在 MIT 图上报作独立对照。

| 冻结方法 | MIT1003 竖图（224 张） | SalTempto 横屏首个时间窗（10 条） |
| --- | ---: | ---: |
| 仅 CrowdSAL 从零训练 | +0.305 | +0.829 |
| 仅 OSIE 真人静态预训练 | +0.497 | +0.112 |
| OSIE 后做 CrowdSAL 适配 | +0.499 | +0.726 |
| 适配版关闭图像分支 | +0.219 | +0.913 |
| SalTempto 开场训练集中心先验 | 未评分 | +4.724 |
| DeepGaze IIE 冻结对照 | 未评分 | +0.833 |

- **竖图有可量化的图像信息。** 适配版相对关闭图像分支平均 +0.280 bit/点，改善 165/224 张。相对只用 CrowdSAL 从零训练 +0.194 bit/点，按刺激配对重采样的描述性 95% 区间为 [+0.142, +0.245]。但适配版相对只训 OSIE 仅 +0.002 bit/点，区间 [-0.046, +0.050]，不证明鼠标微调有真人竖幅收益。
- **横屏眼动开场由采集条件主导。** 适配版加入图像后，相对关闭图像平均 -0.186 bit/点；相对真正匹配实验起点的训练集中心先验低 3.998 bit/点。这不能推断手机短视频也有同样强的中心偏差。两组基线强度和分辨率几何不同，不跨表列比较数值。
- 核对了两组评估刺激和 v2 OSIE/CrowdSAL 训练及开发刺激的精确输入图指纹；未做所有近重复或原始内容语义的穷举核对。SalTempto 10 条在早期实验已经使用过，是 v2 未训练的数据，但不是项目从未看过的盲测。

## 最该补的验证数据

优先建立竖屏实测小样本，而非继续用停留时长或中心十字替代目标。如果研究问题是“画面本身吸引哪里”，可在真实手机画幅**单独展示从短视频提取的第一画面**，固定展示时间并记录其画面 SHA-256；随机或平衡呈现前的注视起点，记录视口坐标转换和眼动校准质量；把首个新注视事件的纳入窗口、持续时间门槛、失效规则与评分协议提前锁定。单独展示所得结果叫做“竖屏首帧静态注视”，不叫做“自然滑动注视”。

如果另做自然滑动，记录实际帧显示和切换事件的时间戳，区分第一帧仍在显示期间的眼动、上一条留下来的注视和后续帧眼动。自然播放首帧太短、没有足够同帧点时应报告不可估，不把后续帧坐标补到首帧。保存匿名观察者/视频/试次 ID，前期拟合与独立验证按源视频分开；保留中心、DeepGaze IIE 和冻结自研模型三个对照。

## 本地复现

```powershell
# 下载 MIT 子集需已登录、具备私有仓库读权限的 HF SDK。只下载对应的竖图。
$oldPythonPath = $env:PYTHONPATH
try {
    $env:PYTHONPATH = "$env:USERPROFILE\.hf-cli\venv\Lib\site-packages"
    & .\.venv\Scripts\python.exe fetch_mit1003_portrait.py
    if ($LASTEXITCODE -ne 0) { throw "MIT1003 download failed" }
} finally {
    $env:PYTHONPATH = $oldPythonPath
}
& .\.venv\Scripts\python.exe validate_real_gaze.py --device cuda --out runs/real-gaze-reproduce
```

评分还需本机已有的 SalTempto 首窗样本、OSIE 归档、CrowdSAL manifest 与历史权重；`--mode mit` 可单独评分竖幅数据。HF 图片归档只读目录和入选成员，每张核对 ZIP CRC，完整点图归档核对 HF SHA-256。结果不包含原始图片或观察者级眼动数据；原始素材仅保留在本地研究目录，不上传或再分发。
