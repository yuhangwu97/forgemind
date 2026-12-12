# ForgeMind 本地向量服务

在此目录执行 `./run.sh` 可前台启动。地址为 `http://127.0.0.1:18790/v1/embeddings`，模型别名 `forge-embed`。本机免密，适用于可信的个人开发环境。进程不记录输入或请求日志，未设置开机启动。按 Ctrl+C 结束前台进程。停止向量进程后可以单独移除本目录，不影响聊天服务。

- [Qwen3-Embedding-0.6B Q8_0](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/370f27d7550e0def9b39c1f16d3fbaa13aa67728/Qwen3-Embedding-0.6B-Q8_0.gguf) 的原始大小为 639150592 字节，SHA-256 为 `06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439`。校验信息来自 [Qwen 官方模型元数据](https://huggingface.co/api/models/Qwen/Qwen3-Embedding-0.6B-GGUF?blobs=true)。
- 直接运行现有的 `../local-model/llama-b13171/llama-server`，请保留该目录中的二进制及依赖。来源见 [llama.cpp 发行包](https://github.com/ggml-org/llama.cpp/releases/tag/b13171)。
- 使用 last pooling 和 L2 归一化，输出 1024 维。单个片段最大 4096 tokens。数组批量请求时以返回的 index 对齐原文。
- 参考 [Qwen 的通用检索范例](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)，文档直接传原文，检索问题使用以下两行替换模板中的 `{query}`。

```
Instruct: Given a question, retrieve relevant passages that answer the question
Query: {query}
```

## 本机试验记录

- 单条和数组输出都是 1024 维单位向量，同一句话两种输入的余弦相似度为 1.0000。8 条各 720 汉字的随机文本请求可以正常返回。
- 本版使用问答检索指令，余弦相似度门槛为 0.42。可用 tests/semantic.py 复查合成样本，实际效果取决于资料和提问方式。
- 早期使用网页搜索指令试验时，一句答案混入 720 字的无关段落，得分可低至 0.158。只有相同主题却缺少具体答案的段落，也能得到 0.733。长文宜按语义分段并保留关键词召回。相似度仅用于相关性排序，不能保证原文可以回答问题。
