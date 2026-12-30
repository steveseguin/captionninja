# Enhanced Overlay with Multi-Provider Translation Support

The standard and enhanced overlays support local translation with Mozilla Bergamot or TinyTranslate and remote translation with Google, OpenAI-compatible endpoints and Anthropic.

For on-device speech recognition, add `&tinyasr` to the capture URL, for example `index.html?room=abc123&lang=en-US&tinyasr`. TinyASR decides when a sentence ends, so it ignores `autofinal` and `autosplit`. The room relay still carries the captions.

For direct local translation, use `overlay.html?room=abc123&translate=ja&tprovider=tinytranslate`. The overlay uses the language sent by capture. Set `&fromlang=en` to preload an English source or supply a language for captions without one.

[Look up language codes](https://caption.ninja/translation-guide#languages) for the 73 TinyASR speech languages and 82 TinyTranslate languages. Add `&dual=1` to the translated overlay to show the original text underneath.

## Features

### 1. Remote Translation Providers
- `googlekey=YOUR_API_KEY` or `gkey=YOUR_API_KEY` keeps existing Google Cloud behavior.
- `tprovider=openai` supports OpenAI-compatible APIs (OpenAI, Ollama OpenAI mode, vLLM, local proxies).
- `tprovider=anthropic` uses Anthropic's native Messages API.
- `forcelocal=1` forces local Bergamot translation even when a remote provider is configured.

### 2. Context-Aware Translation
- Add `context=1` or `fullcontext=1` to enable contextual translation.
- `contextsize=N` sets number of previous messages to include (default: `2`).

### 3. Auto-Detect Source Language
- Add `fromlang=auto` or `autodetect` to enable auto-detection.
- Auto-detect requires a remote provider.
- Bergamot and TinyTranslate need a known source language.

### 4. Additional Translation Parameters
- `tprovider=google|openai|anthropic|ollama|local|tinytranslate`
- `turl=https://your-endpoint.example` (custom base URL for remote providers)
- `tmodel=MODEL_NAME` (model id for OpenAI-compatible/Anthropic providers)
- `tkey=API_KEY` or `translatekey=API_KEY`
- `fromlang=XX` to set source language manually (for non-auto mode)
- `ttimeout=10000` lets a slow translation hold up a later finished caption for up to 10 seconds. The default is 6 seconds and the maximum is 20. If the wait expires, the overlay shows the original text and skips forwarding that caption to Streamer.bot.

### 5. Existing Overlay Parameters
- `intermclear=1` clears finished captions while interim text streams.
- `dual=1` (or `view=dual`) shows translated text above original text.

### 6. Overlay Style Parameters
- Existing overlay defaults are unchanged unless a style parameter is added.
- `nobg=1` or `bg=transparent` removes the black caption highlight.
- `bg=COLOR`, `color=COLOR`, `fontcolor=COLOR`, `fontsize=SIZE`, `scale=N`, `font=FAMILY`, `fontweight=VALUE`, `lineheight=VALUE`, and `letterspacing=SIZE` customize text appearance.
- `pad=SIZE`, `padx=SIZE`, `pady=SIZE`, `radius=SIZE`, `borderwidth=SIZE`, and `bordercolor=COLOR` customize the caption highlight box.
- `shadow=none`, `noshadow=1`, `shadow=VALUE`, `shadowcolor=COLOR`, `outline=SIZE`, and `outlinecolor=COLOR` customize text shadow/outline.
- `align=left|center|right`, `valign=top|middle|bottom`, `topoffset=SIZE`, `bottomoffset=SIZE`, `leftoffset=SIZE`, and `rightoffset=SIZE` customize placement.
- `nowrap=1`, `uppercase=1`, `lowercase=1`, `opacity=N`, `bgopacity=N`, `labelcolor=COLOR`, `labelbg=COLOR`, `translationcolor=COLOR`, and `originalcolor=COLOR` provide additional display control.
- `css=URL` and `base64css=...` allow advanced custom styles.
- `vmix.html?room=abc123` is a vMix-friendly shortcut that forwards to `overlay.html` with `nobg=1` unless a background/highlight parameter is already provided.

## Examples

On the standard `/overlay` page, `&streamerbot-action=Post+caption+to+Twitch` sends finished translations to a local Streamer.bot action. See [Post translated captions to Twitch chat](push-to-talk.md#post-translated-captions-to-twitch-chat) for the action and OBS setup.

For remote microphone control, add `&api=YOUR_PRIVATE_KEY` (VDO.Ninja API) or `&streamerbot=8080` (local Streamer.bot) to the main **capture** URL and use your translated overlay as usual. Both options start capture paused. See the [setup guide](push-to-talk.md); these are not overlay controls.

If you use `translate.html` for capture, add `&stallrestart=60000` to its URL to restart speech recognition after 60 seconds without results. The default is 30 seconds. Use `&stallrestart=0` to disable automatic restarts during silence.

### Google Cloud (Backward Compatible)
```
overlay.html?room=abc123&translate=es&googlekey=YOUR_API_KEY
```

### OpenAI-Compatible Endpoint
```
overlay.html?room=abc123&translate=es&tprovider=openai&tmodel=YOUR_MODEL&tkey=YOUR_KEY
```

### Anthropic Native Endpoint
```
overlay.html?room=abc123&translate=es&tprovider=anthropic&tmodel=claude-3-5-haiku-latest&tkey=YOUR_KEY
```

### Ollama (OpenAI-Compatible)
```
overlay.html?room=abc123&translate=es&tprovider=ollama&turl=http://127.0.0.1:11434/v1&tmodel=llama3.1
```

### Force Local Translation
```
overlay.html?room=abc123&translate=es&googlekey=KEY&forcelocal=1
```

## Backward Compatibility

All existing URLs continue to work:
- `overlay.html?room=abc&translate=es` uses local translation.
- `overlay.html?room=abc&translate=es&googlekey=KEY` uses Google translation.
- `overlay.html?room=abc&lang=fr` and `overlay.html?room=abc&ln=de` remain aliases.

## Translation Priority

1. If `forcelocal=1` -> use local Bergamot.
2. Use the selected `tprovider` if present. `tinytranslate` runs locally and `local` selects Bergamot.
3. Otherwise use Google with a Google key, an OpenAI-compatible endpoint with `turl`, or Bergamot by default.

## Notes

- Remote responses are cached for 24 hours to reduce duplicate calls.
- Auto-detect errors or provider failures surface in overlay status/console.
- If the remote provider is unreachable and local mode is active, local translation continues to work.
