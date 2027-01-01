# DeAttention Studio

在 `F:\deattention\web` 运行 `npm start`，打开 <http://127.0.0.1:4173/>。需要 Node.js 20+，无需安装前端依赖。`npm test` 检查视频 Range 请求解析。

工作台采用用户提供的 12 个 ShortVideo 片段。眼动可视化由 DeepGaze IIE 预先生成，并已渲染进 MP4。并排对比会从 0 秒对齐播放，播放范围取两个视频较短的时长。没有实时模型推理、实测眼动或概率图数据；不要将视频标记当作实测数据，也不要用帧图像直接计算注视重叠分数。

新增片段时，将 `video-<ID>-gaze.mp4` 和 `poster-<ID>.webp` 放进 `media/`，再将 ID 加到 `app.js` 的样本列表。

服务器部署时，使用 `PORT` 指定监听端口，默认仅监听 `127.0.0.1`，可由同机反向代理或 Cloudflare Tunnel 转发。公开视频前先确认数据、视频及衍生文件的授权；在此之前建议仅用受限访问。项目未配置 Cloudflare、未更改 DNS，也未公开发布视频。

图标源于 [Lucide](https://lucide.dev/license)。
