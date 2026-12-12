# dsh-go-creative-tools

A creative-tools plugin for dsh-go: picture editing gathered in one list, opened from the 「Creative tools」 card on the new-chat page or the composer's plus panel.

Pick first, then process: local tools open the system picture picker (1–4 images), save the real output file to `~/workspace/creative-out`, and the panel shows a preview, the dimensions and a copyable path.

## Tools

| Section | Tools | Status |
|---|---|---|
| Pictures | Crop, rotate & flip, resize & compress (KB target), convert, filter, mosaic, frame, collage | On-device: sharp processes real JPEG/PNG/WebP on the phone and the result is written to disk |
| AI | Enhance, upscale | On-device: plainly labeled as local algorithms (histogram/sharpening, 2× enlarge), not a cloud model |
| AI | Cutout, ID photo, AI erase, AI expand, AI background, AI image, AI edit text | Not connected: the page says a model service is required; no run button and no charges until it is |
| Video | Text to video, image to video | Not connected: needs a model service |
| Video | Trim video | Not connected: waiting for ffmpeg in the runtime |

Without sharp (e.g. a dev machine) the plugin falls back to a pure-JavaScript PNG path — PNG input only, and anything unsupported reports it honestly.

## Billing

The plugin never touches account billing. Local tools cost nothing. Anything that needs a model goes through the host's own model service, so cost lands on the host's existing per-use metering and budget guard. Until that service is connected these tools only show an explanation and never fire a call.

## Layout

```
lib/catalog.js   the tool catalogue: sections, local/model flags, pick rules, form fields
lib/imaging.js   size read, PNG encode/decode, pure pixel ops; sharp loader
lib/run.js       the engine: sharp pipeline (preferred) and the pure-JS fallback, file writing, previews
lib/view.js      JSON views: pick → parameters → result
lib/index.js     entry: panels, actions, the file-selection callback, the model-facing creative_tool
```

## Check

```sh
node --test test/*.test.js
node ../../sdk/plugin-kit/bin/check.mjs . --load
```
