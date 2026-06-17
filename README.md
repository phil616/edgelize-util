# 火山引擎语音 MCP

这是一个运行在 `workerd` 上的 MCP HTTP 服务。服务通过 `POST /mcp` 接收 JSON-RPC 请求，并把工具调用转发到 `API_DOC.md` 中描述的火山引擎语音接口。

> 注意：当前 `API_DOC.md` 描述的是 `https://openspeech.bytedance.com/api/v3/tts/unidirectional` 单向流式语音合成接口，不是 ASR 语音识别接口。因此本项目实现的 MCP 工具是 TTS 合成工具。

## 目录结构

```text
src/api.mjs       MCP HTTP 服务入口
API_DOC.md        火山引擎接口文档
config.capnp      workerd 配置，绑定 APIKEY 并 embed dist/api.mjs
run-workerd.sh    加载 .env、构建并启动 workerd
```

## 配置

复制示例文件并填入火山引擎 API Key：

```bash
cp .env.example .env
```

`.env` 内容：

```text
APIKEY=your-volcengine-api-key
```

`run-workerd.sh` 会读取 `.env` 并把 `APIKEY` 注入 `workerd`。

## 启动

首次运行先安装依赖：

```bash
npm install
```

项目根目录需要存在可执行的 `./workerd`：

```bash
./run-workerd.sh
```

服务默认监听：

```text
http://127.0.0.1:8080
```

## MCP 端点

```text
POST /mcp
```

这是给 AI 智能体调用的 MCP 端点，不是浏览器页面。如果浏览器或工具误用了 `GET /mcp`，请参考：

```text
docs/agent-usage.md
```

接入智能体时优先选择 HTTP/Streamable HTTP 类型，不要选择 stdio。服务也兼容旧版 SSE 客户端，SSE URL 同样是 `http://127.0.0.1:8080/mcp`。

支持的方法：

```text
initialize
notifications/initialized
ping
tools/list
tools/call
```

## 工具

### volcengine_tts_synthesize

调用火山引擎 `tts/unidirectional` 接口。这个工具只做 TTS 文本转语音，不做 ASR、语音识别或音频转录。

最小参数：

```json
{
  "text": "你好，欢迎使用火山引擎语音合成。"
}
```

如果用户不关心具体音色，智能体不要追问，直接省略 `speaker`，服务会使用默认预设：

```json
{
  "voice_preset": "female_cancan_tts1",
  "speaker": "zh_female_cancan_mars_bigtts",
  "resource_id": "seed-tts-1.0"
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

`speaker` 必须是火山引擎音色库里的真实音色 ID。智能体不能编造音色；如果用户提供了自己的音色 ID，也应同时提供或确认匹配的 `resource_id`。

常用可选参数：

```json
{
  "resource_id": "seed-tts-2.0",
  "sample_rate": 24000,
  "speech_rate": 0,
  "loudness_rate": 0,
  "enable_subtitle": false
}
```

工具固定返回 MCP 标准 `audio` content，`mimeType` 为 `audio/wav`。服务端按 `API_DOC.md` 的建议向上游请求 `pcm`，再合成为单个 WAV 文件返回给智能体。

### volcengine_speech_api_info

返回当前 MCP 根据 `API_DOC.md` 实现的接口地址、默认参数，以及文档类型说明。

建议智能体在不确定如何调用时先使用这个工具读取使用说明。

## 手动测试

初始化：

```bash
curl -s http://127.0.0.1:8080/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}'
```

查看工具：

```bash
curl -s http://127.0.0.1:8080/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

调用合成：

```bash
curl -s http://127.0.0.1:8080/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"volcengine_tts_synthesize","arguments":{"text":"你好","speaker":"your-speaker-id"}}}'
```

## 构建与检查

```bash
npm test
```
