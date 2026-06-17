# AI 智能体接入说明

这个项目提供的是 MCP 服务，用于让 AI 智能体调用火山引擎语音工具。它不是传统网页应用，也不是给浏览器直接打开的页面。

## 正确接入方式

先启动服务：

```bash
./run-workerd.sh
```

默认 MCP 地址是：

```text
http://127.0.0.1:8080/mcp
```

把这个地址加入到支持 MCP 的 AI 智能体或客户端配置中。示例配置：

```json
{
  "mcpServers": {
    "volcengineSpeech": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

如果你的客户端使用不同字段名，请选择 HTTP/Streamable HTTP 类型，并填写同一个 URL。

本服务同时兼容两类 MCP HTTP 传输：

```text
Streamable HTTP: http://127.0.0.1:8080/mcp
Legacy SSE:     http://127.0.0.1:8080/mcp
```

优先选择 Streamable HTTP。不同客户端对传输类型的命名可能不同，常见名称包括 `streamable-http`、`streamableHttp`、`http`、`remote-http`。

如果你的客户端只支持旧版 SSE，选择 `sse` 也可以，URL 仍然填写：

```text
http://127.0.0.1:8080/mcp
```

不要选择 `stdio`，这个服务不是本地标准输入输出型 MCP。

## 为什么 GET /mcp 不能直接使用

`/mcp` 是 MCP JSON-RPC 端点。MCP 客户端会使用 `POST` 请求发送 `initialize`、`tools/list` 和 `tools/call` 等 JSON-RPC 消息。

如果你在浏览器里打开：

```text
http://127.0.0.1:8080/mcp
```

浏览器发送的是 `GET` 请求，所以服务会返回提示信息，而不会展示网页。这是预期行为。

如果请求头里包含：

```text
Accept: text/event-stream
```

服务会认为这是旧版 SSE MCP 客户端，并返回 SSE 流。

## 手动验证

可以用 `curl` 模拟 MCP 客户端初始化：

```bash
curl -s http://127.0.0.1:8080/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}'
```

查看可用工具：

```bash
curl -s http://127.0.0.1:8080/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

## 当前工具

当前 `API_DOC.md` 描述的是火山引擎 TTS 语音合成接口，因此本 MCP 暴露的主要工具是：

```text
volcengine_tts_synthesize
```

## 智能体调用规则

智能体拿到 MCP 后应遵守以下规则：

1. 这个 MCP 只做 TTS 文本转语音，不做 ASR、语音识别、语音转文字或音频转录。
2. 合成语音时调用 `volcengine_tts_synthesize`。
3. `text` 是必填参数。
4. 如果用户不关心具体音色，省略 `speaker`，使用默认 `voice_preset=female_cancan_tts1`。
5. `speaker` 必须是用户火山引擎音色库里的真实音色 ID。智能体不能编造 `test-speaker`、`default`、`zh_female` 之类的值；如果用户明确要指定音色但没提供真实 ID，再询问用户。
6. `APIKEY` 是服务端环境变量，已经从 `.env` 读取。智能体不能把 API Key 当作工具参数传入，也不应该询问用户把 API Key 发给工具。
7. 工具参数是 MCP 层的扁平参数，不是火山原始 HTTP 请求体。不要传 `req_params` 或 `audio_params`。

正确参数示例：

```json
{
  "text": "你好，欢迎使用火山引擎语音合成。",
  "voice_preset": "female_cancan_tts1",
  "sample_rate": 24000
}
```

可参考的音色/资源组合：

```json
[
  {
    "voice_preset": "female_cancan_tts1",
    "speaker": "zh_female_cancan_mars_bigtts",
    "resource_id": "seed-tts-1.0"
  },
  {
    "voice_preset": "female_shuangkuai_tts1",
    "speaker": "zh_female_shuangkuaisisi_moon_bigtts",
    "resource_id": "seed-tts-1.0"
  },
  {
    "voice_preset": "male_bvlazysheep_tts1",
    "speaker": "zh_male_bvlazysheep",
    "resource_id": "seed-tts-1.0"
  }
]
```

工具返回的是 MCP 标准 `audio` content，`mimeType` 固定为 `audio/wav`。智能体不需要指定输出格式。

错误示例：

```json
{
  "req_params": {
    "text": "你好",
    "speaker": "test-speaker",
    "audio_params": {
      "format": "mp3"
    }
  }
}
```

上面的错误示例有两个问题：工具不接受 `req_params` 包装，并且 `test-speaker` 不是可信的真实音色 ID。

## 常见错误

`Invalid X-Api-Key`：

`.env` 中的 `APIKEY` 不是火山 OpenSpeech/Speech API Key。常见原因是填入了 `ark-...` 形式的方舟/豆包模型 API Key。这个 TTS 接口需要火山语音服务控制台里的 API Key。

`Unknown voice_preset`：

只能使用 MCP `tools/list` 或 `volcengine_speech_api_info` 返回的预设名称。

`resource ID is mismatched with speaker related resource`：

自定义 `speaker` 和 `resource_id` 不匹配。用户不关心音色时，省略这两个参数并使用默认预设；用户指定自有音色时，需要提供匹配的 `resource_id`。

如果要接入火山引擎 ASR 语音识别，需要先替换或补充对应的 ASR API 文档，再实现新的 MCP 工具。
