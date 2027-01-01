# 竖屏首帧真人眼动 | 采集与评分

**研究对象是短视频提取出来的第一张画面，而不是播放过程。** 显示刺激是一张静态 PNG，不播放视频、不采集观看时长、不用后继帧标注。结果回答“单独展示竖屏首帧时，人第一个符合条件的新注视落在哪里”，不证明自然滑动中的眼动位置。

## 已锁定的材料

[本次实验目录](runs/portrait-human-pilot)来自私有 HF 中已校验的清华校正版首帧压缩包。527 张画面通过宽高比、亮度和对比度筛查，按固定种子抽 48 张；图片方向保持不变，用像素哈希复核来源。已选画面经过差分哈希去除近似重复，但不声称排除了内容层面的所有重复。

| 项目 | 文件 |
| --- | --- |
| 8 张练习，40 张正式刺激 | [刺激清单](runs/portrait-human-pilot/stimuli.csv)，PNG 在同级 `stimuli/` |
| 20 个匿名观察者槽位，每个槽位 48 次展示 | [排程](runs/portrait-human-pilot/schedule.csv) |
| 固定中心、只保留 v2 中心分支、自研 OSIE、自研 v2、DeepGaze IIE | 同级 `predictions.npz`，每种方法对相同 40 张首帧的预生成概率图 |
| 图像、排程、模型哈希和质量门槛 | [panel-lock.json](runs/portrait-human-pilot/panel-lock.json) |

正式刺激每张预排五个起始标记位置，各四人；每位参与者只看每个刺激一次。练习先行、正式顺序在参与者内固定随机。观察者槽位只是排程，不是已招募人数。面板 SHA-256：`143609399db85f37b07189c67d50b9455e584cde5c0cdc0e90e8181261a4be16`。收到真人记录后不要换图、调权重或改门槛；另有研究方案应新建目录、用不同来源的视频。

## 实验室怎么跑

1. 用具备眼动仪的本地呈现环境读取 `schedule.csv`，按 `participant_id` 和 `order` 展示。保持图片比例，记录实际内容矩形，不把黑边、标记或控制按钮混到图片里。不把操作者看到的预测图展示给参与者。
2. 先校准，再独立验证。正式试次先显示对应的起始标记，采集紧邻切换前的有效注视坐标。注视起点被平衡安排，不假定这会彻底消除中心偏差。建议先在实验设备上测试视觉呈现同步与校准是否可靠。PsychoPy 等可作为呈现端；本工具没有接管或验证任何硬件时钟，不能拿浏览器发出绘制请求的时间冒充帧真正出现的时间。[呈现同步参考](https://devdocs.psychopy.org/general/timing/index.html) · [眼动质量报告规范](https://link.springer.com/article/10.3758/s13428-023-02187-1)
3. 保持首帧静态显示约 1,200 ms，存下已与眼动仪时钟对齐的显示起止。用仪器的固定事件检测器导出注视起点、持续时间和屏幕像素坐标。不要把逐采样点、鼠标或摄像头猜测坐标转写成真人眼动仪事件。人工核查一次坐标方向、DPI、单位及窗口位置。
4. 在允许的研究环境中取得同意，只用匿名槽位；保持原始设备文件和清华刺激私有，不填写姓名、眼部视频或联系信息进评分文件。不把模板、合成记录或采集包未经核查公开。

### 导入字段

- [trials-template.csv](runs/portrait-human-pilot/trials-template.csv)：实测每个试次一行。ID 必须与排程相符，`stimulus_sha256` 是呈现程序读取并核验的实际 PNG 摘要。`onset_ms`、`offset_ms` 是同一眼动时钟上的显示起止毫秒。`left_px,top_px,width_px,height_px` 是屏幕上真实画面矩形，`screen_width_px,screen_height_px` 是屏幕像素尺寸。`pre_x_px,pre_y_px` 是切换前的眼动坐标，`validation_error_deg` 是独立验证的误差，单位视角度。
- [fixations-template.csv](runs/portrait-human-pilot/fixations-template.csv)：已识别的注视事件一行一个，`start_ms` 与显示时钟一致；`duration_ms` 为实际注视持续时长；`x_px,y_px` 使用屏幕左上原点，向右/下为正。`trial_id` 是关联键。跟踪无效的注视事件不导入、不插值。字段不完整的试次在导出环节单独记录，不能填假坐标或漏报失败率。
- [instrument-template.json](runs/portrait-human-pilot/instrument-template.json)：记录设备、显示与追踪时钟同步、校准验证和注视事件识别方法；四项非空，真实评分才接受。不同观看设备或条件应另作分组，不混成同一个人群估计。

## 固定评分规则

排除练习试次。画面显示须在 1,200 ± 50 ms；验证误差不超过 1°；切换前注视不得偏离目标标记超过显示画面宽度的 12%。只取在 **[120, 800) ms** 内开始、持续至少 **80 ms**、至画面消失前结束、且落在真实显示矩形中的最早事件。标记期延续过来的注视、越出画面、没有合格事件的试次不计分。数值是这轮探索性实验预先选定的门槛，不是通用生理常数。

正式图至少有 8 位观察者、至少 3 个不同起始条件，才评分；少于 24 张图达标只报告覆盖率。分数单位 bit/新注视，按图内观察者等权、再按图等权。比较自研 v2 对关闭图像分支、只使用 OSIE、DeepGaze IIE；区间按刺激配对重采样、仅描述这批参与者与刺激条件，不声称对所有用户泛化。单独汇报没有合格新注视的试次及原因。

```powershell
Set-Location F:\deattention\model
& .\.venv\Scripts\python.exe portrait_gaze_lab.py score `
  --bundle runs/portrait-human-pilot --trials recordings/trials.csv `
  --fixations recordings/fixations.csv --instrument recordings/instrument.json `
  --kind eye_tracker --out runs/portrait-human-readout
```

评分只读取锁定概率图，不读后继帧、不调用 DeepGaze 权重、不更新任何模型。正式结果会保存聚合和逐刺激分数，不写入逐人坐标。若需重建材料，用 `portrait_gaze_lab.py prepare --out runs/portrait-human-rebuild --device cuda`，避免覆盖已锁定目录。

## 验证状态

本地用 12 个虚构匿名槽位、576 个合成试次做了端到端演练，覆盖了 40 张正式刺激的评分路径；预设的校准、时长、起点、无效注视被正确排除。合成模式只输出质量和覆盖检查，**不输出模型精度**。详见[流程测试报告](runs/portrait-human-synthetic/scored/report.json)。尚未连接真人眼动仪，也没有真人评分或新权重。
