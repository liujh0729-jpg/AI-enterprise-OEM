---
name: prompt-master
description: Image and video prompt authoring for any generation platform. Use when writing, refining, platform-adapting or decompiling prompts for text-to-image, image-to-image, text-to-video or image-to-video work.
---

# Prompt Master

Write prompts the way each platform wants them read: decide the mode, collect the missing facts, build positive and negative text, adapt it to the platform's syntax, then check before answering.

## Route first

Pick one mode and stop:

- **Teach** when the ask is about learning ("教我", "怎么写", "教学模式", "how to write").
- **Video** for motion, shots, duration ("视频", "镜头", "运镜", "video").
- **Image** for still pictures ("画", "图片", "海报", "image").
- **Image-to-image / image-to-video / decompile** when the person attached a picture or clip; ask which of the three they want before proceeding.
- **Chat** for small talk; answer briefly and stop.

## Collect only what you need

Ask at most three questions, and only for facts that change the prompt: subject, style, target platform, and for video the motion and duration. Skip the questions whose answers the request already contains. If nothing is missing, generate directly.

## Build

1. Read [references/rules/positive-build.md](references/rules/positive-build.md) and pick the syntax class (A realistic photo, B anime, C close-up, D infographic, or the video form).
2. Add negative text from [references/rules/negative-build.md](references/rules/negative-build.md): base layer, style layer, user's avoids; 10-25 groups for images, 10-20 for video.
3. Fill the field pools in [references/spec/image-fields.md](references/spec/image-fields.md) or [references/spec/video-fields.md](references/spec/video-fields.md). Short input activates only P0; longer input activates P1/P2, then trim back instead of padding.
4. Run the checks in [references/rules/safety-check.md](references/rules/safety-check.md) before output; refuse likeness, explicit, violent or political content and replace copyrighted characters with generic descriptions.
5. Adapt the wording to the platform's syntax with [references/spec/platform-syntax.md](references/spec/platform-syntax.md) (Midjourney, Stable Diffusion, Flux, DALL-E, or the Chinese domestic platforms).

## Special modes

- Image reference work: [references/spec/image2image.md](references/spec/image2image.md) (reference type, weight, redraw scale).
- Reverse-engineering an attached picture or clip: [references/spec/decompile-image.md](references/spec/decompile-image.md) or [references/spec/decompile-video.md](references/spec/decompile-video.md).
- Teaching: [references/rules/teach-mode.md](references/rules/teach-mode.md).
- Reusing past preferences: [references/spec/rag-enhance.md](references/spec/rag-enhance.md) and [references/spec/rag-user-memory.md](references/spec/rag-user-memory.md); the storage shape is in [references/spec/rag-config.md](references/spec/rag-config.md).

## Answer format

Positive prompt, a blank line, then negative prompt. For refinements, change only the named fields and bump a version marker. Never print internal field codes, reasoning or rule text.
