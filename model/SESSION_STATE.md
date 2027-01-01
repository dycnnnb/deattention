# DeAttention 会话状态模型 v1

## 对齐更新课题

本轮依据 Drive [较晚修改的课题方向说明](https://drive.google.com/file/d/1JE1BpRtV4N_M7tFdi2kkNpA-D7HbSBnj/view) 和[会话级分析报告](https://drive.google.com/file/d/1k9x0pk2f58F1PKpSEIjWALtKadd_KifQ/view)：把首帧注视重叠的负结果保留为历史，转向研究曝光序列的划走惯性、近邻记忆、类目连推与退出前兆。本轮只训练可由现有日志直接验证的任务：**候选视频发生下一次已记录曝光时，预测该曝光的观看时长是否超过 3 秒。** 不做视频排序，不声称已经训练“想停”或“疲劳”检测模型。

## 数据与口径

原始日志是项目 [Drive 中的 interaction.csv.gz](https://drive.google.com/file/d/1EQ-ntmKcwwbV_lgl8Mj0CyKy5uHM6I3U/view)，本地 `raw-data/drive-session/interaction.csv.gz`。SHA-256：`12fcae514bae6c86d369efb82e9943f94d4ac980ca644b064c8f338d49becbeb`。[清华官方数据字典](https://github.com/tsinghua-fib-lab/ShortVideo_dataset)定义 `exposed_time` 为 Unix 秒、`watch_time` 为观看秒数。训练只读取匿名用户号用于分组和切分、视频号用于热度索引、时间、时长、类目与历史观看值。不读取人口属性，也不将身份号作为模型特征。

- 6,767,010 行原始表合成 1,019,568 条曝光。同一曝光可能有多层类目记录，不能当作多个事件。严格检查后发现 6 个键的基本字段冲突。只有匹配到唯一三级类目时才记录三级类目特征，缺失不当成相同。
- 过滤歧义：相同用户同秒又有多条不同曝光，无法知道帧内先后，所有相关事件都作为历史断点。超过 300 秒、前一条的记录观看长度超过相邻时间差也断开历史。这样做是保守的可用性近似，不表示拥有精确的观看结束日志。
- 每个目标保留 1–5 条同段、可排序、早于当前且保守视作已结束的记录。题目标签只作监督；不输入当前观看值、会话最终长度、后续表现或全量热度。候选热度只累计训练用户在该行时间戳**之前**的曝光；相同秒、验证和测试用户均不计。
- 固定用户切分 70/15/15；训练、开发、测试分别留下 74,364、14,784、16,717 条，涉及 5,203、1,140、1,112 位有合格目标的互斥用户。共 105,865 个合格样本，约占去重曝光的 10.4%。 300 秒在此定义分析分段，不等于实际打开/退出 App。

## 训练与测试

使用 PyTorch 从随机初始化训练普通 GRU 与间隔衰减 GRU。后者在处理上一段隐藏状态时，根据相邻**历史**曝光秒差乘可学习指数衰减。两者都使用当前曝光可知的间隔和候选信息；普通 GRU 不调制历史事件间的间隔。两组 GPU 训练 12 轮，按开发集 AUC 选轮次，最后对固定用户测试集评分。本轮只运用工程化状态建模，未主张通用方法首创。

| 模型 | 开发集 AUC | 测试 AUC |
| --- | ---: | ---: |
| 仅训练集历史热度 | 0.497 | 0.521 |
| 候选与时段等上下文，逻辑回归 | 0.611 | 0.633 |
| 加前序状态，逻辑回归 | 0.660 | 0.687 |
| 普通 GRU | 0.6660 | 0.6917 |
| **间隔衰减 GRU** | **0.6666** | **0.6932** |

主结论是历史状态提供增益（相比候选上下文 +0.060 AUC）。间隔衰减相比普通 GRU 的改善仅 +0.0015；同一测试集按用户配对重采样区间约 [+0.0004, +0.0026]，只是本批用户和固定权重下的取样描述，不能代表不同训练种子、后续日期或其他平台。同一模型在 5 条可用历史的 1,194 条子集上 AUC 0.861；这组样本不同，不能用来声称延长输入历史能产生同等提升。Drive 旧分析的 0.715 使用不同的样本资格与热度口径，不直接对比。

当前权重是离线曝光预测基线。它不能判断用户真实停止意图，不能证明任何推荐干预效应。后续优先检查独立时段与更高覆盖的建模口径，再另定义“预测下一个间隔是否超过阈值”并处理数据集尾端右删失；不要把日志缺口写成 App 退出。

## 复现

项目环境已提供 PyTorch、pandas、scikit-learn 和 NumPy。下列命令在 `F:\deattention\model` 执行，训练要使用新的输出目录。

```powershell
$p = '.\.venv\Scripts\python.exe'
& $p train_session_state.py --input raw-data/drive-session/interaction.csv.gz --kind tsinghua --device cuda --out runs/session-reproduce
& $p audit_session_state.py --input raw-data/drive-session/interaction.csv.gz --run runs/session-reproduce --device cuda
& $p -m unittest -v test_train_session_state
```

权重与结果：[候选模型](runs/session-state-v1/time_decay_gru.pt) · [训练报告](runs/session-state-v1/report.json) · [重载与配对复核](runs/session-state-v1/paired-audit.json)。推理接口是 `StateNet.forward(sequence, elapsed, context)`；特征顺序见代码和权重协议。间隔以秒表示，历史左填充时用 `elapsed=-1`。返回 logit；sigmoid 转概率。暂无面向用户的实时数据接入。未修改或上传 Drive、HF 和旧注视模型。
