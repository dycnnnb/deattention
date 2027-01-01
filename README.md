# DeAttention

DeAttention 研究短视频观看中的平滑退出。项目从首帧视觉注意力预测出发，进一步分析会话中的观看投入与持续浏览行为。模型输出是行为信号，不代表用户主观上想退出。

[项目主页](https://deattention.dycproject.dpdns.org/) · [短视频模拟器](https://deattention.dycproject.dpdns.org/simulator/) · [模型介绍](https://deattention.dycproject.dpdns.org/models.html)

## 目录

- [new-web](new-web/)：当前网站、短视频模拟器、眼动实验室和互动助手。
- [new-web/deploy](new-web/deploy/)：线上播放器、选片、双模型推理及影子验证逻辑。
- [model](model/)：模型训练、特征处理和离线评估脚本。
- [web](web/)：早期研究原型。

## 本地构建

使用 Node.js 24 和 npm，在仓库根目录执行：

```sh
cd new-web
npm ci
npm run test:simulator
npm run build
npm start
```

本地地址为 http://127.0.0.1:4174/ 。默认构建输出到 `new-web/dist/`，不包含研究视频。依赖授权视频、云端服务或专用模型的功能需要另行配置；本仓库不包含服务器凭据和参与者记录。

## 研究资源

[Hugging Face 模型](https://huggingface.co/dycnnnb/deattention) · [数据集](https://huggingface.co/datasets/dycnnnb/deattention) · [第三方声明](new-web/THIRD_PARTY_NOTICES.md)
