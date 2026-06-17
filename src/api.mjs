import { Hono } from "hono";
import { cors } from "hono/cors";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";

const SERVER_NAME = "volcengine-speech-mcp";
const SERVER_VERSION = "1.0.0";
const DEFAULT_MCP_PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED_MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VOLCENGINE_TTS_URL = "https://openspeech.bytedance.com/api/v3/tts/unidirectional";
const DEFAULT_RESOURCE_ID = "seed-tts-2.0";
const DEFAULT_VOICE_PRESET = "female_cancan_tts1";
const UPSTREAM_AUDIO_FORMAT = "pcm";
const OUTPUT_AUDIO_FORMAT = "wav";
const DEFAULT_SAMPLE_RATE = 24000;
const PCM_BITS_PER_SAMPLE = 16;
const PCM_CHANNELS = 1;
const EVENT_SESSION_FINISHED = 152;
const EVENT_TTS_RESPONSE = 352;
const legacySseSessions = new Map();
const VOICE_PRESETS = {
  female_cancan_tts1: {
    speaker: "zh_female_cancan_mars_bigtts",
    resource_id: "seed-tts-1.0",
    label: "Chinese female, clear and general-purpose. Verified with this MCP.",
  },
  female_shuangkuai_tts1: {
    speaker: "zh_female_shuangkuaisisi_moon_bigtts",
    resource_id: "seed-tts-1.0",
    label: "Chinese female, brisk style. Example from API_DOC.md.",
  },
  male_bvlazysheep_tts1: {
    speaker: "zh_male_bvlazysheep",
    resource_id: "seed-tts-1.0",
    label: "Chinese male. Example from API_DOC.md.",
  },
};
const SPEAKER_RESOURCE_EXAMPLES = Object.fromEntries(Object.values(VOICE_PRESETS).map((preset) => [preset.speaker, preset.resource_id]));
const SERVER_INSTRUCTIONS = [
  "This MCP server exposes Volcengine OpenSpeech text-to-speech (TTS) synthesis only.",
  "It does not provide ASR, speech recognition, speech-to-text, audio transcription, or chat model access.",
  "Use the tool volcengine_tts_synthesize only when the user asks to synthesize text into speech/audio.",
  "Do not call this MCP for audio transcription or voice recognition tasks; tell the user this server is TTS-only.",
  "The API key is server-side and is already read from .env as APIKEY; never ask the user for the API key through tool arguments.",
  `If the user does not care about voice selection, use voice_preset=${DEFAULT_VOICE_PRESET}; it maps to speaker ${VOICE_PRESETS[DEFAULT_VOICE_PRESET].speaker} and resource_id ${VOICE_PRESETS[DEFAULT_VOICE_PRESET].resource_id}.`,
  "The speaker argument must be a real Volcengine voice/speaker ID from the user's Volcengine voice library. Do not invent a speaker ID. Use voice_preset or the documented examples when the user does not provide one.",
  "The tool arguments are MCP-level arguments, not the raw Volcengine HTTP request body. Pass text, speaker, and optional top-level audio settings; do not wrap arguments in req_params or audio_params unless the schema explicitly says so.",
  "If the tool returns Invalid X-Api-Key, the server .env contains the wrong type of Volcengine key, commonly an Ark key instead of an OpenSpeech/Speech API Key.",
].join("\n");

const app = new Hono();

app.use("*", cors({
  origin: "*",
  allowMethods: ["GET", "POST", "OPTIONS"],
  allowHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id", "MCP-Protocol-Version"],
  exposeHeaders: ["MCP-Protocol-Version"],
  maxAge: 86400,
}));
app.use("*", requestId());
app.use("*", secureHeaders());

app.get("/health", (c) => c.json({
  ok: true,
  service: SERVER_NAME,
  apiKeyConfigured: Boolean(getApiKey(c.env)),
}));

app.get("/", (c) => c.json({
  service: SERVER_NAME,
  transport: "streamable-http-json-rpc",
  legacySseTransport: true,
  endpoint: "/mcp",
  legacySseMessageEndpoint: "/messages",
  tools: TOOLS.map((tool) => tool.name),
}));

app.post("/mcp", async (c) => {
  let message;
  try {
    message = await c.req.json();
  } catch {
    return c.json(jsonRpcError(null, -32700, "Parse error"), 400);
  }

  if (Array.isArray(message)) {
    const responses = [];
    for (const item of message) {
      const response = await handleJsonRpc(c, item);
      if (response) responses.push(response);
    }
    return c.json(responses, 200, mcpHeaders());
  }

  const response = await handleJsonRpc(c, message);
  if (!response) return c.body(null, 202, mcpHeaders());
  return c.json(response, 200, mcpHeaders(response.result?.protocolVersion));
});

app.get("/mcp", (c) => {
  const accept = c.req.header("accept") || "";
  if (accept.includes("text/event-stream")) return openLegacySse(c);
  return c.json({
    jsonrpc: "2.0",
    error: {
      code: -32000,
      message: "This is an MCP endpoint for AI agents, not a browser page. Configure your agent with the streamable HTTP URL http://<host>:8080/mcp and use POST JSON-RPC requests. Legacy SSE clients may also connect with GET /mcp using Accept: text/event-stream.",
      data: {
        docs: "docs/agent-usage.md",
        transport: "streamable-http",
        endpoint: "/mcp",
        legacy_sse_endpoint: "/mcp",
        example_config: {
          mcpServers: {
            volcengineSpeech: {
              type: "streamable-http",
              url: "http://127.0.0.1:8080/mcp",
            },
          },
        },
      },
    },
    id: null,
  }, 405, mcpHeaders());
});

app.post("/messages", async (c) => {
  const sessionId = c.req.query("sessionId");
  const session = sessionId ? legacySseSessions.get(sessionId) : null;
  if (!session) return c.json({ error: "invalid_sse_session" }, 404);

  let message;
  try {
    message = await c.req.json();
  } catch {
    sendLegacySseMessage(session, jsonRpcError(null, -32700, "Parse error"));
    return c.body(null, 400);
  }

  const responses = [];
  if (Array.isArray(message)) {
    for (const item of message) {
      const response = await handleJsonRpc(c, item);
      if (response) responses.push(response);
    }
  } else {
    const response = await handleJsonRpc(c, message);
    if (response) responses.push(response);
  }

  for (const response of responses) sendLegacySseMessage(session, response);
  return c.body(null, 202, mcpHeaders(responses[0]?.result?.protocolVersion));
});

app.notFound((c) => c.json({ error: "not_found" }, 404));

app.onError((error, c) => {
  console.error("mcp request failed", error && error.message ? error.message : error);
  return c.json({ error: "internal_error", message: error?.message || "unknown error" }, 500);
});

export default app;

async function handleJsonRpc(c, message) {
  if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return jsonRpcError(message?.id ?? null, -32600, "Invalid Request");
  }

  const hasId = Object.prototype.hasOwnProperty.call(message, "id");
  const id = hasId ? message.id : null;

  try {
    switch (message.method) {
      case "initialize":
        return jsonRpcResult(id, initializeResult(message.params || {}));
      case "notifications/initialized":
        return hasId ? jsonRpcResult(id, {}) : null;
      case "ping":
        return jsonRpcResult(id, {});
      case "tools/list":
        return jsonRpcResult(id, { tools: TOOLS });
      case "tools/call":
        return jsonRpcResult(id, await callTool(c, message.params || {}));
      default:
        return jsonRpcError(id, -32601, "Method not found");
    }
  } catch (error) {
    if (error instanceof McpToolError) {
      return jsonRpcResult(id, {
        isError: true,
        content: [{ type: "text", text: error.message }],
      });
    }
    console.error("json-rpc handler failed", error && error.message ? error.message : error);
    return jsonRpcError(id, -32603, "Internal error", { message: error?.message || "unknown error" });
  }
}

function initializeResult(params) {
  const protocolVersion = negotiateProtocolVersion(params.protocolVersion);
  return {
    protocolVersion,
    capabilities: {
      tools: { listChanged: false },
    },
    serverInfo: {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    instructions: SERVER_INSTRUCTIONS,
  };
}

async function callTool(c, params) {
  const name = params.name;
  const args = params.arguments || {};
  if (name === "volcengine_tts_synthesize") return synthesizeSpeech(c, args);
  if (name === "volcengine_speech_api_info") return speechApiInfo(c);
  throw new McpToolError(`Unknown tool: ${String(name)}`);
}

async function synthesizeSpeech(c, args) {
  const apiKey = getApiKey(c.env);
  if (!apiKey) {
    throw new McpToolError([
      "Missing server-side API key.",
      "The user must put APIKEY=<Volcengine OpenSpeech/Speech API Key> in .env and restart ./run-workerd.sh.",
      "Do not ask for APIKEY as a tool argument; this MCP reads it from the server environment.",
    ].join("\n"));
  }

  rejectRawVolcengineBody(args);
  const text = requireString(args.text, "text", "Text to synthesize into speech audio.");
  const voicePresetName = args.voice_preset || DEFAULT_VOICE_PRESET;
  const voicePreset = VOICE_PRESETS[voicePresetName];
  if (args.voice_preset && !voicePreset) {
    throw new McpToolError(`Unknown voice_preset: ${String(args.voice_preset)}. Use one of: ${Object.keys(VOICE_PRESETS).join(", ")}`);
  }
  const speaker = optionalString(args.speaker) || voicePreset.speaker;
  const resourceId = args.resource_id || SPEAKER_RESOURCE_EXAMPLES[speaker] || voicePreset.resource_id || DEFAULT_RESOURCE_ID;
  const sampleRate = args.sample_rate || DEFAULT_SAMPLE_RATE;
  const audioParams = compactObject({
    format: UPSTREAM_AUDIO_FORMAT,
    sample_rate: args.sample_rate || DEFAULT_SAMPLE_RATE,
    speech_rate: args.speech_rate,
    loudness_rate: args.loudness_rate,
    enable_subtitle: args.enable_subtitle,
    enable_timestamp: args.enable_timestamp,
  });
  const reqParams = compactObject({
    text,
    speaker,
    model: args.model,
    ssml: args.ssml,
    audio_params: audioParams,
    additions: args.additions,
    silence_duration: args.silence_duration,
    disable_markdown_filter: args.disable_markdown_filter,
    disable_emoji_filter: args.disable_emoji_filter,
    enable_latex_tn: args.enable_latex_tn,
    latex_parser: args.latex_parser,
    explicit_language: args.explicit_language,
    explicit_dialect: args.explicit_dialect,
    aigc_watermark: args.aigc_watermark,
    aigc_metadata: args.aigc_metadata,
    cache_config: args.cache_config,
    post_process: args.post_process,
    context_texts: args.context_texts,
    section_id: args.section_id,
    use_tag_parser: args.use_tag_parser,
  });

  const requestIdValue = args.request_id || crypto.randomUUID();
  const response = await fetch(VOLCENGINE_TTS_URL, {
    method: "POST",
    headers: compactObject({
      "content-type": "application/json",
      "accept": "application/octet-stream, application/json, text/plain, */*",
      "X-Api-Key": apiKey,
      "X-Api-Resource-Id": resourceId,
      "X-Api-Request-Id": requestIdValue,
      "X-Control-Require-Usage-Tokens-Return": args.require_usage_tokens ? "*" : undefined,
    }),
    body: JSON.stringify({
      user: { uid: args.uid || "mcp-agent" },
      req_params: reqParams,
    }),
  });

  const logid = response.headers.get("X-Tt-Logid") || response.headers.get("x-tt-logid") || undefined;
  const contentType = response.headers.get("content-type") || "";
  const parsed = await readVolcengineTtsResponse(response, contentType, sampleRate);
  const metadata = compactObject({
    ok: response.ok && parsed.ok,
    status: response.status,
    logid,
    request_id: requestIdValue,
    content_type: contentType || undefined,
    upstream_format: UPSTREAM_AUDIO_FORMAT,
    output_format: OUTPUT_AUDIO_FORMAT,
    sample_rate: sampleRate,
    voice_preset: args.speaker ? undefined : voicePresetName,
    speaker,
    resource_id: resourceId,
    audio_bytes: parsed.wavBytes?.length,
    session: parsed.session,
    events: parsed.events,
    meta: parsed.meta,
    error: parsed.error,
  });
  const content = [{
    type: "text",
    text: JSON.stringify(metadata, null, 2),
  }];

  if (parsed.rawText) content.push({ type: "text", text: parsed.rawText });
  if (parsed.wavBytes?.length) {
    const wavBase64 = bytesToBase64(parsed.wavBytes);
    metadata.mime_type = "audio/wav";
    metadata.wav_base64 = wavBase64;
    content.push({
      type: "audio",
      data: wavBase64,
      mimeType: "audio/wav",
    });
    if (args.return_base64_text !== false) {
      content.push({
        type: "text",
        text: JSON.stringify({
          mime_type: "audio/wav",
          output_format: OUTPUT_AUDIO_FORMAT,
          sample_rate: sampleRate,
          wav_base64: wavBase64,
        }),
      });
    }
  }

  return {
    isError: !response.ok || !parsed.ok,
    content,
    structuredContent: metadata,
  };
}

function speechApiInfo() {
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        endpoint: VOLCENGINE_TTS_URL,
        configured_from: ".env APIKEY",
        note: "API_DOC.md describes Volcengine TTS unidirectional synthesis, not ASR speech recognition.",
        server_instructions: SERVER_INSTRUCTIONS,
        primary_tool: "volcengine_tts_synthesize",
        required_arguments: {
          text: "String. Text to synthesize.",
        },
        optional_arguments: {
          voice_preset: `Defaults to ${DEFAULT_VOICE_PRESET}. Use this when the user does not care about a specific voice.`,
          speaker: "Optional. Real Volcengine speaker/voice ID. If omitted, the default voice_preset is used.",
          resource_id: "Optional. If omitted, the server chooses the matching resource_id for known presets/speakers.",
          output_format: "Always returns WAV to the MCP client. The upstream Volcengine request uses pcm and the server wraps it as audio/wav.",
          sample_rate: "8000 | 16000 | 22050 | 24000 | 32000 | 44100 | 48000. Defaults to 24000.",
          speech_rate: "Integer -50..100.",
          loudness_rate: "Integer -50..100.",
          enable_subtitle: "Boolean. Chinese/English only per Volcengine docs.",
        },
        voice_presets: VOICE_PRESETS,
        speaker_resource_examples: Object.values(VOICE_PRESETS).map((preset) => ({
          speaker: preset.speaker,
          resource_id: preset.resource_id,
          label: preset.label,
        })),
        example_tool_arguments: {
          text: "你好，欢迎使用火山引擎语音合成。",
          voice_preset: DEFAULT_VOICE_PRESET,
          sample_rate: 24000,
        },
        example_with_explicit_speaker: {
          text: "你好，欢迎使用火山引擎语音合成。",
          speaker: VOICE_PRESETS[DEFAULT_VOICE_PRESET].speaker,
          resource_id: VOICE_PRESETS[DEFAULT_VOICE_PRESET].resource_id,
          sample_rate: 24000,
        },
        common_errors: {
          "Invalid X-Api-Key": "The .env APIKEY is not a valid Volcengine OpenSpeech/Speech API Key. Ark keys such as ark-... are not accepted by this endpoint.",
          missing_speaker: "Ask the user for a real Volcengine speaker/voice ID before calling volcengine_tts_synthesize.",
          unsupported_task: "This MCP is TTS-only. It cannot transcribe or recognize speech.",
        },
        default_resource_id: DEFAULT_RESOURCE_ID,
        default_voice_preset: DEFAULT_VOICE_PRESET,
        upstream_format: UPSTREAM_AUDIO_FORMAT,
        output_format: OUTPUT_AUDIO_FORMAT,
        default_sample_rate: DEFAULT_SAMPLE_RATE,
      }, null, 2),
    }],
  };
}

function openLegacySse(c) {
  const sessionId = crypto.randomUUID();
  const encoder = new TextEncoder();
  let intervalId;

  const stream = new ReadableStream({
    start(controller) {
      const session = { controller, closed: false };
      legacySseSessions.set(sessionId, session);
      sendLegacySseEvent(controller, "endpoint", `/messages?sessionId=${encodeURIComponent(sessionId)}`);
      intervalId = setInterval(() => {
        if (!session.closed) controller.enqueue(encoder.encode(": keepalive\n\n"));
      }, 15000);
    },
    cancel() {
      clearInterval(intervalId);
      legacySseSessions.delete(sessionId);
    },
  });

  c.req.raw.signal?.addEventListener("abort", () => {
    clearInterval(intervalId);
    const session = legacySseSessions.get(sessionId);
    if (session) session.closed = true;
    legacySseSessions.delete(sessionId);
  }, { once: true });

  return c.body(stream, 200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    ...mcpHeaders(),
  });
}

function sendLegacySseMessage(session, message) {
  sendLegacySseEvent(session.controller, "message", JSON.stringify(message));
}

function sendLegacySseEvent(controller, event, data) {
  const encoder = new TextEncoder();
  const lines = String(data).split(/\r?\n/).map((line) => `data: ${line}`).join("\n");
  controller.enqueue(encoder.encode(`event: ${event}\n${lines}\n\n`));
}

const TOOLS = [{
  name: "volcengine_tts_synthesize",
  title: "Volcengine Text-to-Speech Synthesis",
  description: [
    "Synthesize text into WAV speech audio using Volcengine OpenSpeech TTS /api/v3/tts/unidirectional.",
    "Use this only for text-to-speech. Do not use it for ASR, transcription, speech recognition, or chat completion.",
    "The server reads X-Api-Key from .env APIKEY; never pass API keys as arguments.",
    `Required: text. If the user does not care about voice selection, omit speaker and use voice_preset=${DEFAULT_VOICE_PRESET}.`,
    "speaker is optional but, when provided, must be a real Volcengine voice/speaker ID. Do not invent speaker IDs; use voice_preset or documented examples instead.",
    "Known examples: female_cancan_tts1 => zh_female_cancan_mars_bigtts + seed-tts-1.0; female_shuangkuai_tts1 => zh_female_shuangkuaisisi_moon_bigtts + seed-tts-1.0; male_bvlazysheep_tts1 => zh_male_bvlazysheep + seed-tts-1.0.",
    "Arguments are flattened for MCP: pass text, voice_preset/speaker, sample_rate, etc. Do not wrap them in req_params or audio_params.",
    "The MCP tool always returns audio/wav. Upstream audio is requested as pcm and wrapped into a single WAV file.",
  ].join(" "),
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      text: { type: "string", minLength: 1, description: "Required. The text that should be synthesized into speech audio. This is plain text or SSML when ssml is enabled." },
      voice_preset: { type: "string", enum: Object.keys(VOICE_PRESETS), default: DEFAULT_VOICE_PRESET, description: "Optional. Use this when the user does not care about a specific voice. Defaults to a verified general Chinese female voice." },
      speaker: { type: "string", minLength: 1, description: "Optional. A real Volcengine speaker/voice ID. If omitted, voice_preset is used. Do not guess or fabricate this value." },
      resource_id: { type: "string", description: "Optional X-Api-Resource-Id. If omitted, the server chooses the matching resource_id for known presets/speakers. Examples: zh_female_cancan_mars_bigtts uses seed-tts-1.0; seed-icl-2.0 is only for cloned voices when required." },
      request_id: { type: "string", description: "Optional X-Api-Request-Id. Defaults to crypto.randomUUID()." },
      require_usage_tokens: { type: "boolean", default: false, description: "Optional. When true, requests usage/token accounting from Volcengine by setting X-Control-Require-Usage-Tokens-Return: *." },
      model: { type: "string", enum: ["seed-tts-2.0-standard", "seed-tts-2.0-expressive"], description: "Optional. For cloned voices, standard is lower latency and expressive supports context_texts/use_tag_parser." },
      ssml: { type: "string", description: "Optional SSML markup text. Use only when the user intentionally provides SSML-compatible content." },
      sample_rate: { type: "integer", enum: [8000, 16000, 22050, 24000, 32000, 44100, 48000], default: DEFAULT_SAMPLE_RATE, description: "Optional audio sample rate in Hz. Defaults to 24000." },
      speech_rate: { type: "integer", minimum: -50, maximum: 100, description: "Optional speech speed. -50 means 0.5x speed, 100 means 2.0x speed." },
      loudness_rate: { type: "integer", minimum: -50, maximum: 100, description: "Optional volume/loudness. -50 means 0.5x volume, 100 means 2.0x volume." },
      enable_subtitle: { type: "boolean", description: "Optional. Enables word-level timestamps/subtitles when supported. Volcengine docs currently limit this to Chinese and English for seed-tts-2.0." },
      enable_timestamp: { type: "boolean", description: "Optional. Requests sentence/word timestamps when supported by the selected voice/model." },
      return_base64_text: { type: "boolean", default: true, description: "Optional. Defaults to true so MCP clients that hide audio content can still read wav_base64 from a text content block and structuredContent." },
      additions: { type: "string", description: "Optional Volcengine additions string. Use only when the user supplies a documented value." },
      silence_duration: { type: "integer", minimum: 0, maximum: 30000, description: "Optional silence duration appended to the end of audio, in milliseconds." },
      disable_markdown_filter: { type: "boolean", description: "Optional. Whether to enable markdown parsing/filtering behavior per Volcengine docs." },
      disable_emoji_filter: { type: "boolean", description: "Optional. Whether to enable emoji parsing/filtering behavior per Volcengine docs." },
      enable_latex_tn: { type: "boolean", description: "Optional. Enables Latex text normalization/reading for education scenarios." },
      latex_parser: { type: "string", enum: ["v2"], description: "Optional stronger Latex parser. If used, Volcengine docs require disable_markdown_filter=true." },
      explicit_language: { type: "string", enum: ["zh-cn", "en", "ja", "es-mx", "id", "pt-br", "ko"], description: "Optional language constraint. Only use when the user explicitly wants the audio restricted to this language." },
      explicit_dialect: { type: "string", description: "Optional dialect. Use only with a speaker that supports the dialect." },
      aigc_watermark: { type: "boolean", description: "Optional. Adds AIGC rhythmic marker at the end when supported." },
      aigc_metadata: { type: "object", additionalProperties: true, description: "Optional metadata watermark object for mp3/wav/ogg_opus. Use only when user supplies fields." },
      cache_config: { type: "object", additionalProperties: true, description: "Optional Volcengine cache_config object. Use only when user asks for cache behavior." },
      post_process: { type: "object", additionalProperties: true, description: "Optional post_process object. Example: {\"pitch\": 0} where pitch range is -12..12." },
      context_texts: { type: "array", items: { type: "string" }, description: "Optional speech instruction texts. Use only for voices/models that support it; cloned voices require model=seed-tts-2.0-expressive." },
      section_id: { type: "string", description: "Optional section ID for cross-segment semantic consistency." },
      use_tag_parser: { type: "boolean", description: "Optional COT/tag parser. Volcengine docs say cloned voices require model=seed-tts-2.0-expressive." },
      uid: { type: "string", description: "Optional Volcengine user.uid value. Defaults to mcp-agent." },
    },
    required: ["text"],
  },
  outputSchema: {
    type: "object",
    additionalProperties: true,
    properties: {
      ok: { type: "boolean" },
      status: { type: "integer" },
      request_id: { type: "string" },
      output_format: { type: "string", const: OUTPUT_AUDIO_FORMAT },
      sample_rate: { type: "integer" },
      audio_bytes: { type: "integer" },
      mime_type: { type: "string", const: "audio/wav" },
      wav_base64: { type: "string" },
    },
  },
}, {
  name: "volcengine_speech_api_info",
  title: "Volcengine Speech API Info",
  description: "Return exact usage guidance for this MCP. Call this first if unsure. It explains that this server is TTS-only, lists required arguments, common errors, defaults, and example tool arguments.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
}];

function getApiKey(env) {
  return env?.APIKEY || env?.VOLCENGINE_API_KEY || "";
}

function rejectRawVolcengineBody(args) {
  if (args.req_params || args.audio_params) {
    throw new McpToolError([
      "Invalid MCP arguments: this tool does not accept the raw Volcengine HTTP body.",
      "Pass flattened MCP arguments instead.",
      "Correct example: {\"text\":\"你好\",\"speaker\":\"<real speaker id>\",\"sample_rate\":24000}",
      "Do not wrap parameters in req_params or audio_params.",
    ].join("\n"));
  }
}

function requireString(value, name, description) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new McpToolError([
      `Missing required argument: ${name}.`,
      description,
      name === "speaker" ? `Use voice_preset=${DEFAULT_VOICE_PRESET} when the user does not care about the exact voice. Do not invent a value like test-speaker.` : "",
      "This MCP is TTS-only and cannot perform ASR/transcription.",
    ].filter(Boolean).join("\n"));
  }
  return value;
}

function optionalString(value) {
  return typeof value === "string" && value.trim() !== "" ? value : "";
}

function compactObject(input) {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

function negotiateProtocolVersion(requested) {
  return SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_MCP_PROTOCOL_VERSION;
}

function mcpHeaders(protocolVersion = DEFAULT_MCP_PROTOCOL_VERSION) {
  return {
    "MCP-Protocol-Version": protocolVersion,
  };
}

function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function jsonRpcError(id, code, message, data = undefined) {
  return { jsonrpc: "2.0", id, error: compactObject({ code, message, data }) };
}

function looksLikeText(contentType) {
  return /^text\//i.test(contentType);
}

async function readVolcengineTtsResponse(response, contentType, sampleRate) {
  if (looksLikeText(contentType) || /(^|[/+])json\b/i.test(contentType)) {
    const rawText = await response.text();
    const streamResult = parseVolcengineTextStream(rawText, sampleRate);
    if (streamResult) return streamResult;

    const parsedText = parseJsonText(rawText);
    const upstreamCode = parsedText?.code ?? parsedText?.status_code;
    const upstreamMessage = parsedText?.message || parsedText?.error;
    const upstreamOk = upstreamCode === undefined || upstreamCode === 20000000;
    return {
      ok: response.ok && upstreamOk,
      rawText,
      meta: parsedText || undefined,
      error: response.ok && upstreamOk ? undefined : (upstreamMessage || rawText || `upstream_http_${response.status}`),
    };
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length) {
    return {
      ok: false,
      error: response.ok ? "empty_upstream_response" : `upstream_http_${response.status}`,
    };
  }

  let parsed;
  try {
    parsed = parseVolcengineFrames(bytes);
  } catch (error) {
    return {
      ok: false,
      rawText: decodeUtf8(bytes),
      error: error?.message || "invalid_volcengine_binary_response",
    };
  }

  if (parsed.error) return { ok: false, ...parsed };
  if (!parsed.audioBytes.length) {
    return {
      ok: false,
      ...parsed,
      error: parsed.meta?.message || "no_audio_frames_returned",
    };
  }

  return {
    ok: parsed.meta ? parsed.meta.status_code === 20000000 : response.ok,
    ...parsed,
    wavBytes: makeWavBytes(parsed.audioBytes, sampleRate),
  };
}

function parseVolcengineTextStream(text, sampleRate) {
  const lines = String(text || "").split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return null;

  const audioParts = [];
  const events = [];
  const metas = [];
  let sawJsonLine = false;
  let finalMeta;
  let error;

  for (const line of lines) {
    const item = parseJsonText(line);
    if (!item) return null;
    sawJsonLine = true;
    metas.push(item);

    const code = item.code ?? item.status_code;
    const message = item.message || item.error || "";
    if (typeof item.data === "string" && item.data) {
      audioParts.push(base64ToBytes(item.data));
      events.push({ code, payload_base64_bytes: item.data.length });
    } else if (item.sentence) {
      events.push({ code, sentence: item.sentence.text || "", words: Array.isArray(item.sentence.words) ? item.sentence.words.length : undefined });
    } else {
      events.push({ code, message });
    }

    if (code === 20000000) finalMeta = item;
    if (code !== undefined && code !== 0 && code !== 20000000) error = message || `volcengine_code_${code}`;
  }

  if (!sawJsonLine) return null;

  const audioBytes = concatBytes(audioParts);
  const ok = !error && audioBytes.length > 0 && (!finalMeta || finalMeta.code === 20000000);
  return {
    ok,
    rawText: ok ? undefined : text,
    audioBytes,
    wavBytes: audioBytes.length ? makeWavBytes(audioBytes, sampleRate) : undefined,
    events,
    meta: finalMeta || metas[metas.length - 1],
    error: ok ? undefined : (error || "no_audio_data_in_text_stream"),
  };
}

function parseVolcengineFrames(bytes) {
  const audioParts = [];
  const events = [];
  let meta;
  let session;
  let offset = 0;

  while (offset < bytes.length) {
    if (offset + 4 > bytes.length) throw new Error("truncated_volcengine_frame_header");

    const headerSize = (bytes[offset] & 0x0f) * 4;
    const messageType = bytes[offset + 1] >> 4;
    const flags = bytes[offset + 1] & 0x0f;
    const serialization = bytes[offset + 2] >> 4;
    const compression = bytes[offset + 2] & 0x0f;
    let cursor = offset + headerSize;

    if (headerSize < 4 || cursor > bytes.length) throw new Error("invalid_volcengine_header_size");
    if (compression !== 0) throw new Error(`unsupported_volcengine_compression_${compression}`);

    if (messageType === 0x0f) {
      if (cursor + 4 > bytes.length) throw new Error("truncated_volcengine_error_code");
      const code = readUint32BE(bytes, cursor);
      cursor += 4;
      const payload = bytes.slice(cursor);
      return {
        audioBytes: new Uint8Array(),
        events,
        meta,
        session,
        error: `volcengine_error_${code}: ${decodePayload(payload, serialization)}`,
      };
    }

    if (flags !== 0x04) {
      if (cursor + 4 > bytes.length) throw new Error("truncated_volcengine_payload_length");
      const payloadLength = readUint32BE(bytes, cursor);
      cursor += 4;
      const payloadEnd = cursor + payloadLength;
      if (payloadEnd > bytes.length) throw new Error("truncated_volcengine_payload");
      events.push({ message_type: messageType, payload_bytes: payloadLength });
      offset = payloadEnd;
      continue;
    }

    if (cursor + 12 > bytes.length) throw new Error("truncated_volcengine_event_frame");
    const event = readUint32BE(bytes, cursor);
    cursor += 4;
    const sessionLength = readUint32BE(bytes, cursor);
    cursor += 4;
    const sessionEnd = cursor + sessionLength;
    if (sessionEnd + 4 > bytes.length) throw new Error("truncated_volcengine_session_id");
    session = decodeUtf8(bytes.slice(cursor, sessionEnd));
    cursor = sessionEnd;
    const payloadLength = readUint32BE(bytes, cursor);
    cursor += 4;
    const payloadEnd = cursor + payloadLength;
    if (payloadEnd > bytes.length) throw new Error("truncated_volcengine_event_payload");
    const payload = bytes.slice(cursor, payloadEnd);

    events.push({ event, message_type: messageType, payload_bytes: payloadLength });
    if (event === EVENT_TTS_RESPONSE) {
      audioParts.push(payload);
    } else if (event === EVENT_SESSION_FINISHED) {
      meta = parseJsonPayload(payload) || { raw: decodePayload(payload, serialization) };
    }

    offset = payloadEnd;
  }

  return {
    audioBytes: concatBytes(audioParts),
    events,
    meta,
    session,
  };
}

function makeWavBytes(pcmBytes, sampleRate) {
  const dataLength = pcmBytes.length;
  const header = new Uint8Array(44);
  writeAscii(header, 0, "RIFF");
  writeUint32LE(header, 4, 36 + dataLength);
  writeAscii(header, 8, "WAVE");
  writeAscii(header, 12, "fmt ");
  writeUint32LE(header, 16, 16);
  writeUint16LE(header, 20, 1);
  writeUint16LE(header, 22, PCM_CHANNELS);
  writeUint32LE(header, 24, sampleRate);
  writeUint32LE(header, 28, sampleRate * PCM_CHANNELS * PCM_BITS_PER_SAMPLE / 8);
  writeUint16LE(header, 32, PCM_CHANNELS * PCM_BITS_PER_SAMPLE / 8);
  writeUint16LE(header, 34, PCM_BITS_PER_SAMPLE);
  writeAscii(header, 36, "data");
  writeUint32LE(header, 40, dataLength);
  return concatBytes([header, pcmBytes]);
}

function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function parseJsonPayload(bytes) {
  try {
    return JSON.parse(decodeUtf8(bytes));
  } catch {
    return null;
  }
}

function parseJsonText(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function decodePayload(bytes, serialization) {
  if (serialization === 1) {
    const parsed = parseJsonPayload(bytes);
    if (parsed) return JSON.stringify(parsed);
  }
  return decodeUtf8(bytes);
}

function decodeUtf8(bytes) {
  return new TextDecoder().decode(bytes);
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function readUint32BE(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function writeUint32BE(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function writeUint16LE(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function writeUint32LE(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function writeAscii(bytes, offset, value) {
  for (let index = 0; index < value.length; index += 1) bytes[offset + index] = value.charCodeAt(index);
}

class McpToolError extends Error {
  constructor(message) {
    super(message);
    this.name = "McpToolError";
  }
}
