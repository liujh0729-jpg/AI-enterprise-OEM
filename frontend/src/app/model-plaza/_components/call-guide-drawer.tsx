"use client";

import { CopyOutlined, ExperimentOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { App, Button, Drawer, Input, Select, Space, Tag } from "antd";
import { useMemo, useState } from "react";
import type { MpMediaEstimate, MpMediaTask, MpModel } from "@enterprise/contracts";
import { modelPlazaApi } from "@/api/model-plaza";
import { Notice, PillTabs } from "@/components/ui/panel";
import { HelpTopicButton } from "@/components/ui/help-topic-button";
import {
  UNIT_LABEL,
  UNIT_TAG_COLOR,
  cacheText,
  componentText,
  discountLabel,
  effectiveText,
  hasDiscount,
  officialText,
  priceText,
  tierText,
} from "@/lib/model-plaza-pricing";

type Language = "curl" | "python" | "typescript" | "javascript";

const LANGUAGE_ITEMS = [
  { key: "curl", label: "cURL" },
  { key: "python", label: "Python" },
  { key: "typescript", label: "TypeScript" },
  { key: "javascript", label: "JavaScript" },
];

const ENDPOINT_LABEL: Record<string, string> = {
  "/chat/completions": "对话",
  "/embeddings": "向量",
  "/systemone": "类型化决策",
  "/images/generations": "文生图",
  "/images/edits": "图像编辑",
  "/audio/speech": "语音合成",
  "/audio/transcriptions": "语音识别",
  "/videos": "视频",
  "/3d/generations": "3D 生成（OEM 扩展）",
  "/media/tasks": "媒体任务（OEM 扩展）",
};

type Snippet = Record<Language, string>;

function indent(text: string, spaces: number) {
  const pad = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => (line ? pad + line : line))
    .join("\n");
}

function json(value: unknown) {
  return JSON.stringify(value, null, 2);
}

/** 各能力的请求示例：SDK 走 OpenAI 官方客户端，多模态/异步任务走 fetch。 */
/** 各端点补充说明：异步接口讲清同步 200 与异步 202（任务 id + Location + Retry-After）及查询地址。 */
const ENDPOINT_NOTE: Record<string, string> = {
  "/images/generations":
    "同步返回 200（{model, created, data:[{url, size, asset_id, expires_at}]）；返回 202 表示异步受理（{id:\"img_...\", status: SUBMITTING|QUEUED|IN_PROGRESS|SUCCEEDED|FAILED|UNKNOWN, data:[{url?, asset_id?}], created, billing_unit, actual_quantity}），按响应头 Location 或 GET {base}/images/generations/{id} 轮询。",
  "/images/edits":
    "支持 JSON（image / images URL）或 multipart 单张二进制 image；同步返回 200，返回 202 时按 Location 或 GET {base}/images/edits/{id} 轮询。",
  "/audio/speech":
    "input 1～100 个 Unicode 字符，voice 必填，response_format 当前固定为 wav（单声道 24 kHz PCM16）；成功响应是 audio/wav 二进制音频流。需要长文本时用异步任务：POST /v1/audio/speech/jobs（必带 Idempotency-Key），再 GET /v1/audio/speech/jobs/{id} 查询 WAV 地址。",
  "/audio/transcriptions":
    "上传单声道 PCM16 WAV；同步模型返回 200 {text}；funasr-c 异步返回 202 {id, status:\"queued\"}，再 GET /v1/audio/transcriptions/{id} 查询（queued / running / checking / succeeded / failed / expired）。",
  "/videos":
    "异步提交返回 200 视频对象（id、object:\"video\"、status: queued|in_progress|completed|failed、url 等），查询 GET /v1/videos/{id}、列表 GET /v1/videos、取消 DELETE /v1/videos/{id}。时长字段为 seconds（duration 为别名，只传其一），支持顶层 resolution / ratio / size；Seedance 用 metadata.resolution / metadata.ratio / metadata.content，首帧 input_reference 或 image，参考图 images，Kling 用 first_frame / last_frame。",
  "/systemone":
    "POST /v1/systemone，请求体 {model, state, questions}，响应 {model, answers, usage:{input_tokens, output_tokens}}。",
  "/3d/generations":
    "本站 OEM 自定义扩展端点，官方 AIPDD 文档未定义。",
  "/media/tasks":
    "本站 OEM 自定义扩展（火山 MediaKit / 方舟 / 豆包语音工具）。提交后返回任务 id，轮询 GET {base}/media/tasks/{id}；站内模型是同步执行，按预估 → 提交 → 轮询展示。",
};

function buildSnippets(baseUrl: string, model: string, endpoint: string): Snippet {
  const key = "$MODEL_PLAZA_API_KEY";
  const url = `${baseUrl}${endpoint}`;

  if (endpoint === "/media/tasks") {
    const payload = {
      model,
      input: { prompt: "示例输入（按媒体工具参数填写）" },
    };
    return {
      curl: `curl -X POST ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '${json(payload)}'
# 返回任务 id 后：GET ${baseUrl}/media/tasks/{id}`,
      python: `import requests

resp = requests.post(
    "${url}",
    headers={"Authorization": "Bearer ${key}"},
    json={"model": "${model}", "input": {"prompt": "示例输入"}},
)
task = resp.json()
print(task["id"], task["status"])
# 轮询 GET ${baseUrl}/media/tasks/{id}`,
      typescript: `const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    model: "${model}",
    input: { prompt: "示例输入" },
  }),
});
const task = await resp.json();
console.log(task.id, task.status);`,
      javascript: `const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    model: "${model}",
    input: { prompt: "示例输入" },
  }),
});
const task = await resp.json();
console.log(task.id, task.status);`,
    };
  }

  if (endpoint === "/chat/completions") {
    const payload = {
      model,
      messages: [{ role: "user", content: "用一句话介绍你自己。" }],
      temperature: 0.7,
      max_tokens: 1024,
      stream: false,
    };
    return {
      curl: `curl ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '${json(payload)}'`,
      python: `from openai import OpenAI

client = OpenAI(base_url="${baseUrl}", api_key="${key}")

resp = client.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": "用一句话介绍你自己。"}],
    temperature=0.7,
    max_tokens=1024,
)
print(resp.choices[0].message.content)`,
      typescript: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.MODEL_PLAZA_API_KEY!,
});

const resp = await client.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: "用一句话介绍你自己。" }],
  temperature: 0.7,
  max_tokens: 1024,
});
console.log(resp.choices[0]?.message?.content);`,
      javascript: `const OpenAI = require("openai");

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.MODEL_PLAZA_API_KEY,
});

const resp = await client.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: "用一句话介绍你自己。" }],
  temperature: 0.7,
  max_tokens: 1024,
});
console.log(resp.choices[0]?.message?.content);`,
    };
  }

  if (endpoint === "/embeddings") {
    const payload = { model, input: ["你好，世界", "第二段文本"] };
    return {
      curl: `curl ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '${json(payload)}'`,
      python: `from openai import OpenAI

client = OpenAI(base_url="${baseUrl}", api_key="${key}")

resp = client.embeddings.create(
    model="${model}",
    input=["你好，世界", "第二段文本"],
)
print(len(resp.data[0].embedding))`,
      typescript: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.MODEL_PLAZA_API_KEY!,
});

const resp = await client.embeddings.create({
  model: "${model}",
  input: ["你好，世界", "第二段文本"],
});
console.log(resp.data[0]?.embedding.length);`,
      javascript: `const OpenAI = require("openai");

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.MODEL_PLAZA_API_KEY,
});

const resp = await client.embeddings.create({
  model: "${model}",
  input: ["你好，世界", "第二段文本"],
});
console.log(resp.data[0]?.embedding.length);`,
    };
  }

  if (endpoint === "/images/generations") {
    const payload = {
      model,
      prompt: "一只在雨中的橘猫，胶片质感，暖色调",
      n: 1,
      size: "1024x1024",
    };
    return {
      curl: `curl ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '${json(payload)}'`,
      python: `from openai import OpenAI

client = OpenAI(base_url="${baseUrl}", api_key="${key}")

resp = client.images.generate(
    model="${model}",
    prompt="一只在雨中的橘猫，胶片质感，暖色调",
    n=1,
    size="1024x1024",
)
print(resp.data[0].url)`,
      typescript: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.MODEL_PLAZA_API_KEY!,
});

const resp = await client.images.generate({
  model: "${model}",
  prompt: "一只在雨中的橘猫，胶片质感，暖色调",
  n: 1,
  size: "1024x1024",
});
console.log(resp.data[0]?.url);`,
      javascript: `const OpenAI = require("openai");

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.MODEL_PLAZA_API_KEY,
});

const resp = await client.images.generate({
  model: "${model}",
  prompt: "一只在雨中的橘猫，胶片质感，暖色调",
  n: 1,
  size: "1024x1024",
});
console.log(resp.data[0]?.url);`,
    };
  }

  if (endpoint === "/images/edits") {
    return {
      curl: `curl ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -F "model=${model}" \\
  -F "prompt=把背景换成夜晚的城市" \\
  -F "image=@input.png" \\
  -F "size=1024x1024"`,
      python: `from openai import OpenAI

client = OpenAI(base_url="${baseUrl}", api_key="${key}")

with open("input.png", "rb") as image:
    resp = client.images.edit(
        model="${model}",
        image=image,
        prompt="把背景换成夜晚的城市",
        size="1024x1024",
    )
print(resp.data[0].url)`,
      typescript: `import { readFile } from "node:fs/promises";

const form = new FormData();
form.append("model", "${model}");
form.append("prompt", "把背景换成夜晚的城市");
form.append("image", new Blob([await readFile("input.png")]), "input.png");
form.append("size", "1024x1024");

const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: { Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\` },
  body: form,
});
console.log(await resp.json());`,
      javascript: `const { readFile } = require("node:fs/promises");

const form = new FormData();
form.append("model", "${model}");
form.append("prompt", "把背景换成夜晚的城市");
form.append("image", new Blob([await readFile("input.png")]), "input.png");
form.append("size", "1024x1024");

const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: { Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\` },
  body: form,
});
console.log(await resp.json());`,
    };
  }

  if (endpoint === "/audio/speech") {
    const payload = {
      model,
      input: "你好，欢迎使用模型广场。",
      voice: "zh_female_cancan_mars_bigtts",
      response_format: "wav",
    };
    return {
      curl: `curl ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '${json(payload)}' \\
  --output speech.wav`,
      python: `from openai import OpenAI

client = OpenAI(base_url="${baseUrl}", api_key="${key}")

resp = client.audio.speech.create(
    model="${model}",
    input="你好，欢迎使用模型广场。",
    voice="zh_female_cancan_mars_bigtts",
    response_format="wav",
)
resp.write_to_file("speech.wav")`,
      typescript: `import OpenAI from "openai";
import { writeFileSync } from "node:fs";

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.MODEL_PLAZA_API_KEY!,
});

const speech = await client.audio.speech.create({
  model: "${model}",
  input: "你好，欢迎使用模型广场。",
  voice: "zh_female_cancan_mars_bigtts",
  response_format: "wav",
});
writeFileSync("speech.wav", Buffer.from(await speech.arrayBuffer()));`,
      javascript: `const OpenAI = require("openai");
const { writeFileSync } = require("node:fs");

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.MODEL_PLAZA_API_KEY,
});

const speech = await client.audio.speech.create({
  model: "${model}",
  input: "你好，欢迎使用模型广场。",
  voice: "zh_female_cancan_mars_bigtts",
  response_format: "wav",
});
writeFileSync("speech.wav", Buffer.from(await speech.arrayBuffer()));`,
    };
  }

  if (endpoint === "/audio/transcriptions") {
    return {
      curl: `curl ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -F "model=${model}" \\
  -F "file=@speech.wav" \\
  -F "language=zh"`,
      python: `from openai import OpenAI

client = OpenAI(base_url="${baseUrl}", api_key="${key}")

with open("speech.wav", "rb") as audio:
    resp = client.audio.transcriptions.create(
        model="${model}",
        file=audio,
        language="zh",
    )
print(resp.text)`,
      typescript: `import { readFile } from "node:fs/promises";

const form = new FormData();
form.append("model", "${model}");
form.append("file", new Blob([await readFile("speech.wav")]), "speech.wav");
form.append("language", "zh");

const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: { Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\` },
  body: form,
});
console.log(await resp.json());`,
      javascript: `const { readFile } = require("node:fs/promises");

const form = new FormData();
form.append("model", "${model}");
form.append("file", new Blob([await readFile("speech.wav")]), "speech.wav");
form.append("language", "zh");

const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: { Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\` },
  body: form,
});
console.log(await resp.json());`,
    };
  }

  if (endpoint === "/systemone") {
    const payload = {
      model,
      state: { message: "退款申请：订单金额有误" },
      questions: {
        billing: { type: "noul", instructions: "是否与账单有关？" },
        department: {
          type: "choice",
          instructions: "应转交哪个部门？",
          options: ["billing", "shipping"],
        },
        priority: { type: "score", instructions: "紧急程度打分（0-10）" },
      },
    };
    return {
      curl: `curl ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '${json(payload)}'`,
      python: `import requests

resp = requests.post(
    "${url}",
    headers={"Authorization": "Bearer ${key}"},
    json=${indent(json(payload), 4)},
)
print(resp.json())`,
      typescript: `const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${indent(json(payload), 2)}),
});
console.log(await resp.json());`,
      javascript: `const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${indent(json(payload), 2)}),
});
console.log(await resp.json());`,
    };
  }

  if (endpoint === "/3d/generations") {
    const payload = {
      model,
      prompt: "一只低多边形风格的橘猫",
      image: "https://example.com/input.png",
    };
    return {
      curl: `curl ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '${json(payload)}'`,
      python: `import requests

resp = requests.post(
    "${url}",
    headers={"Authorization": "Bearer ${key}"},
    json=${indent(json(payload), 4)},
)
print(resp.json())`,
      typescript: `const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${indent(json(payload), 2)}),
});
console.log(await resp.json());`,
      javascript: `const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${indent(json(payload), 2)}),
});
console.log(await resp.json());`,
    };
  }

  const payload = {
    model,
    prompt: "镜头缓慢推进，雨后的城市霓虹倒影",
    seconds: 5,
    size: "1280x720",
  };
  return {
    curl: `curl ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '${json(payload)}'`,
    python: `import requests

resp = requests.post(
    "${url}",
    headers={"Authorization": "Bearer ${key}"},
    json=${indent(json(payload), 4)},
)
print(resp.json())`,
    typescript: `const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${indent(json(payload), 2)}),
});
console.log(await resp.json());`,
    javascript: `const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.MODEL_PLAZA_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${indent(json(payload), 2)}),
});
console.log(await resp.json());`,
  };
}

function defaultMediaInput(model: MpModel): string {
  const params = model.media?.inputParams ?? [];
  const body: Record<string, unknown> = {};
  if (params.includes("video_url")) body.video_url = "https://example.com/input.mp4";
  if (params.includes("audio_url")) body.audio_url = "https://example.com/input.mp3";
  if (params.includes("image_url")) body.image_url = "https://example.com/input.png";
  if (params.includes("prompt")) body.prompt = "示例输入";
  if (params.includes("resolution")) body.resolution = "1080p";
  if (params.includes("fps")) body.fps = 30;
  if (params.includes("text")) body.text = "你好，欢迎使用语音合成。";
  if (params.includes("messages"))
    body.messages = [{ role: "user", content: "你好" }];
  if (params.includes("duration")) body.duration = 5;
  if (model.media?.basis === "audio_duration" && !("duration" in body)) {
    body.duration = 60;
  }
  return JSON.stringify(body, null, 2);
}

/** 媒体工具站内执行器：预估 → 提交 → 轮询 → 展示产物与结算状态。 */
function MediaTaskPanel({ model }: { model: MpModel }) {
  const { message } = App.useApp();
  const [value, setValue] = useState(() => defaultMediaInput(model));
  const [estimate, setEstimate] = useState<MpMediaEstimate | null>(null);
  const [task, setTask] = useState<MpMediaTask | null>(null);
  const [busy, setBusy] = useState(false);

  const inputOf = () => {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  };

  const runEstimate = async () => {
    setBusy(true);
    try {
      const next = await modelPlazaApi.mediaEstimate({
        body: { modelId: model.id, input: inputOf() },
      });
      if (!next) throw new Error("预估结果为空");
      setEstimate(next);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "预估失败");
    } finally {
      setBusy(false);
    }
  };

  const poll = async (id: number) => {
    for (let index = 0; index < 40; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const next = await modelPlazaApi.mediaTask({ params: { id: String(id) } });
      if (!next) return;
      setTask(next);
      if (next.status === "SUCCEEDED" || next.status === "FAILED") return;
    }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const next = await modelPlazaApi.mediaSubmit({
        body: { modelId: model.id, input: inputOf(), callbackUrl: "" },
      });
      if (!next) throw new Error("提交结果为空");
      setTask(next);
      message.success(`任务 #${next.id} 已提交`);
      if (next.status !== "SUCCEEDED" && next.status !== "FAILED") {
        void poll(next.id);
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : "提交失败");
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    if (!task) return;
    setBusy(true);
    try {
      const next = await modelPlazaApi.mediaTask({
        params: { id: String(task.id) },
      });
      if (next) setTask(next);
    } catch (error) {
      message.error(error instanceof Error ? error.message : "刷新失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="text-12 muted" style={{ marginBottom: 6 }}>
        媒体任务（{model.provider}）：按工具参数填写 JSON，提交后自动轮询。
      </div>
      <Input.TextArea
        value={value}
        onChange={(event) => setValue(event.target.value)}
        autoSize={{ minRows: 6, maxRows: 14 }}
        className="mono"
      />
      <Space size={8} style={{ marginTop: 8 }} wrap>
        <Button onClick={() => void runEstimate()} loading={busy}>
          预估费用
        </Button>
        <Button
          type="primary"
          icon={<PlayCircleOutlined aria-hidden />}
          onClick={() => void submit()}
          loading={busy}
        >
          提交任务
        </Button>
        <Button onClick={() => void refresh()} disabled={!task || busy}>
          刷新任务
        </Button>
      </Space>
      {estimate ? (
        <div style={{ marginTop: 10 }}>
          <Notice variant="info">
            预计 {estimate.points.toFixed(4)} 积分（¥{estimate.saleRmb.toFixed(4)}，
            {estimate.quantity.toFixed(3)} {UNIT_LABEL[estimate.billingUnit]}，系数{" "}
            {estimate.coefficient}）。
            {estimate.note ? ` ${estimate.note}` : ""}
          </Notice>
        </div>
      ) : null}
      {task ? (
        <div style={{ marginTop: 10 }}>
          <Space size={6} wrap>
            <Tag>#{task.id}</Tag>
            <Tag color={task.status === "SUCCEEDED" ? "green" : task.status === "FAILED" ? "red" : "blue"}>
              {task.status}
            </Tag>
            <Tag>{task.settleState}</Tag>
            <Tag color="gold">{task.chargedPoints.toFixed(4)} 积分</Tag>
          </Space>
          {task.error ? (
            <div style={{ marginTop: 6 }}>
              <Notice variant="warn">{task.error}</Notice>
            </div>
          ) : null}
          {task.assets.length ? (
            <div style={{ marginTop: 6 }}>
              <div className="text-12 muted">产物（已转存平台资产）</div>
              {task.assets.map((asset) => (
                <div key={asset.id} className="text-12">
                  <a href={asset.url} target="_blank" rel="noreferrer">
                    {asset.name || asset.kind}
                  </a>
                </div>
              ))}
            </div>
          ) : null}
          {Object.keys(task.result).length ? (
            <pre
              className="mono"
              style={{
                marginTop: 6,
                padding: 10,
                background: "var(--bg-subtle, #f7f8fa)",
                borderRadius: 8,
                overflowX: "auto",
                fontSize: 12,
                maxHeight: 220,
              }}
            >
              {JSON.stringify(task.result, null, 2)}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 单个模型的调用说明：端点切换 + 四种语言示例 + 支持参数 + 速率限制。
 * baseURL 来自「接入方式」的站点地址，不在前端硬编码。
 */
export function CallGuideDrawer({
  model,
  baseUrl,
  onClose,
  onTrial,
}: {
  model: MpModel | null;
  baseUrl: string;
  onClose: () => void;
  /** 抽屉里直接发起在线试用（仅支持对话端点的可用模型）。 */
  onTrial?: (model: MpModel) => void;
}) {
  const { message } = App.useApp();
  const [language, setLanguage] = useState<Language>("curl");
  const [endpoint, setEndpoint] = useState("");

  const endpoints = model?.endpoints ?? [];
  const activeEndpoint = endpoint && endpoints.includes(endpoint)
    ? endpoint
    : endpoints[0] || "/chat/completions";

  const snippets = useMemo(
    () =>
      model
        ? buildSnippets(baseUrl || "", model.modelKey, activeEndpoint)
        : null,
    [activeEndpoint, baseUrl, model],
  );

  const copy = async () => {
    if (!snippets) return;
    try {
      await navigator.clipboard.writeText(snippets[language]);
      message.success("示例已复制");
    } catch {
      message.error("复制失败，请手动选择复制");
    }
  };

  /** Base URL 与 Model ID 是外部客户端（Qoder / Codex）唯一要手填的两项，单独可复制。 */
  const copyValue = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      message.success(`${label} 已复制`);
    } catch {
      message.error("复制失败，请手动选择复制");
    }
  };

  return (
    <Drawer
      open={Boolean(model)}
      size={860}
      title={model ? `调用方式 · ${model.displayName || model.modelKey}` : "调用方式"}
      onClose={onClose}
      extra={
        <Space size={8}>
          <Button icon={<CopyOutlined aria-hidden />} onClick={() => void copy()}>
            复制示例
          </Button>
          {model?.available && model.endpoints.includes("/chat/completions") && onTrial ? (
            <Button
              type="primary"
              icon={<ExperimentOutlined aria-hidden />}
              onClick={() => onTrial(model)}
            >
              在线试用
            </Button>
          ) : null}
        </Space>
      }
    >
      {model && snippets ? (
        <Space orientation="vertical" size={14} style={{ width: "100%" }}>
          <div>
            <div className="text-12 muted" style={{ marginBottom: 4 }}>
              模型标识（Model ID）
            </div>
            <Space.Compact style={{ width: "100%", maxWidth: 560 }}>
              <Input readOnly value={model.modelKey} className="mono" />
              <Button
                icon={<CopyOutlined aria-hidden />}
                onClick={() => void copyValue(model.modelKey, "Model ID")}
              >
                复制
              </Button>
            </Space.Compact>
          </div>

          {baseUrl ? (
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>Base URL</div>
              <Space.Compact style={{ width: "100%", maxWidth: 560 }}>
                <Input readOnly value={baseUrl} className="mono" />
                <Button
                  icon={<CopyOutlined aria-hidden />}
                  onClick={() => void copyValue(baseUrl, "Base URL")}
                >
                  复制
                </Button>
              </Space.Compact>
            </div>
          ) : null}

          {endpoints.length > 1 ? (
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>调用端点</div>
              <Select
                style={{ width: 280 }}
                value={activeEndpoint}
                onChange={setEndpoint}
                options={endpoints.map((item) => ({
                  value: item,
                  label: `${ENDPOINT_LABEL[item] || item}（${item}）`,
                }))}
              />
            </div>
          ) : (
            <div className="text-12 muted">
              端点：<span className="mono">{activeEndpoint}</span>
            </div>
          )}

          {model.media ? <MediaTaskPanel model={model} /> : null}

          <div>
            <PillTabs
              items={LANGUAGE_ITEMS}
              value={language}
              onChange={(key) => setLanguage(key as Language)}
              style={{ marginBottom: 10 }}
            />
            <pre
              className="mono"
              style={{
                margin: 0,
                padding: 14,
                background: "var(--bg-subtle, #f7f8fa)",
                borderRadius: 8,
                overflowX: "auto",
                fontSize: 12,
                lineHeight: 1.7,
              }}
            >
              {snippets[language]}
            </pre>
            <div className="text-12 muted" style={{ marginTop: 6 }}>
              把 <span className="mono">$MODEL_PLAZA_API_KEY</span> 换成「API Key 管理」里签发的 ek_ Key；
              所有示例都走本站 OpenAI 兼容网关，按目录价扣积分。
            </div>
            {ENDPOINT_NOTE[activeEndpoint] ? (
              <div className="text-12 muted" style={{ marginTop: 6 }}>
                {ENDPOINT_NOTE[activeEndpoint].replaceAll("{base}", baseUrl)}
              </div>
            ) : null}
          </div>

          <div>
            <div className="text-12 muted" style={{ marginBottom: 6 }}>支持的参数</div>
            <Space size={4} wrap>
              {model.params.length ? (
                model.params.map((param) => (
                  <Tag key={param} className="mono">{param}</Tag>
                ))
              ) : (
                <span className="text-12 muted">未登记</span>
              )}
            </Space>
            <div className="text-12 muted" style={{ marginTop: 6 }}>
              以上为网关透传字段，具体支持度以该模型上游为准。
            </div>
          </div>

          <div>
            <div className="text-12 muted" style={{ marginBottom: 6 }}>速率限制</div>
            <Notice variant="info">{model.rateLimit.note}</Notice>
          </div>

          <div>
            <div className="text-12 muted" style={{ marginBottom: 6 }}>计费</div>
            <Space size={6} wrap style={{ marginBottom: 6 }}>
              <Tag color={UNIT_TAG_COLOR[model.billingUnit]}>
                {UNIT_LABEL[model.billingUnit]}
              </Tag>
              {hasDiscount(model) ? (
                <Tag color="red">
                  平台折扣 {discountLabel(model.price.discountRate)}
                </Tag>
              ) : null}
            </Space>
            <div className="text-12">
              {hasDiscount(model) ? (
                <>
                  <span className="mp-price-old">{officialText(model)}</span>
                  <span className="mp-price-now">{effectiveText(model)}</span>
                </>
              ) : (
                <span>{officialText(model)}</span>
              )}
            </div>
            <div className="text-12" style={{ marginTop: 4 }}>
              实付 {priceText(model)}
            </div>
            {cacheText(model) ? (
              <div className="text-12 muted" style={{ marginTop: 4 }}>
                {cacheText(model)}
              </div>
            ) : null}
            {tierText(model) ? (
              <div className="text-12 muted" style={{ marginTop: 4 }}>
                分档：{tierText(model)}
              </div>
            ) : null}
            {componentText(model) ? (
              <div className="text-12 muted" style={{ marginTop: 4 }}>
                附加：{componentText(model)}
              </div>
            ) : null}
            <div className="text-12 muted" style={{ marginTop: 4 }}>
              计费单位与上游一致；积分按系统汇率换算，用户不可单独设置。
              命中模型且仍有额度的时长卡优先扣卡，卡未覆盖部分才扣积分。
            </div>
          </div>

          <div>
            <div className="text-12" style={{ marginBottom: 6 }}>
              外部客户端配置：在 Qoder / Codex 里填
              <b> Base URL </b>、<b>API Key</b> 与 <b>Model ID</b>（就是上面的
              Model ID），计费与站内试用同一套规则；只认 Responses 协议的客户端可直接指向
              <b> /v1/responses</b>，Anthropic Messages 协议的客户端可指向
              <b> /v1/messages</b>。
            </div>
            <HelpTopicButton topic="in-external-clients" label="在 Qoder / Codex 里怎么配" />
          </div>
        </Space>
      ) : null}
    </Drawer>
  );
}
