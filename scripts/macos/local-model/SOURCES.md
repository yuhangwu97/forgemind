# ForgeMind 的本机推理服务

在此目录执行 `./run.sh`，前台监听 `http://127.0.0.1:18789/v1`，模型别名为 `qwen-local`。无需填写密钥。本机其他程序也可调用，请仅用于可信的单用户环境。按 Ctrl+C 结束。服务不随系统启动。向量服务依赖本目录中的 llama-server，使用语义或混合检索时请保留运行库。

- [llama.cpp b13171 macOS ARM64](https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-macos-arm64.tar.gz) 的归档 SHA-256 为 `2aabc6be47f7287c30c734c6af2118a765b8e1db17bde84af3a34c134561d84b`。此处仅保留服务进程及其依赖和许可证。
- [Qwen3-0.6B Q8_0](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/23749fefcc72300e3a2ad315e1317431b06b590a/Qwen3-0.6B-Q8_0.gguf) 的 GGUF SHA-256 为 `9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031`。小模型适用于本机功能验证。请对照文档片段核实答复。
