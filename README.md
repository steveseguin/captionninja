# CAPTION.Ninja

Add free live captions to OBS Studio, vMix or a presentation from your browser. No account or installation required.

[Start captioning](https://caption.ninja/) · [Translate live captions](https://caption.ninja/translate) · [Watch the demo](https://www.youtube.com/watch?v=v7172QO8z6c) · [Screenshot](https://user-images.githubusercontent.com/2575698/169529892-8764c5df-354c-4fad-85e5-c8ecfec4cc95.png)

TinyASR recognizes speech on your device in **73 languages**. TinyTranslate translates captions between **82 languages** without an API key. [Check your language and code](#language-support).

<a href="https://caption.ninja/"><img src="images/live-captions.png" width="560" alt="Caption.Ninja showing a Spanish translation above the original English caption"></a>

## Quick Start Guide

1. Open [Caption.Ninja](https://caption.ninja/) and allow microphone access.
2. Speak a few words and check the captions.
3. In OBS Studio, add a **Browser** source and paste the overlay URL from Caption.Ninja. Keep the capture tab open.

For on-device speech recognition, [open TinyASR](https://caption.ninja/?tinyasr) or select **TinyASR (on device)** in the toolbar after the first caption. Choose the spoken language and wait for **Listening**. The first use downloads a speech pack and voice detector from GitHub (about 34 MiB for English). Audio stays in the browser. Caption text still goes to the room relay.

Prefer to run speech recognition or caption delivery yourself?
[See the self-hosting options, workflow diagrams and capture screen](https://github.com/steveseguin/caption-local/blob/main/docs/SELF-HOSTING.md).

## How It Works

CAPTION.Ninja uses your browser's speech recognition when available. Browsers without built-in speech recognition start TinyASR automatically. If browser recognition keeps failing, select **Try TinyASR** to switch without leaving the room.

1. Your browser captures audio from your default microphone (or virtual audio device)
2. Browser-based speech recognition converts the audio to text
3. The text is sent through a websocket server to any connected overlay pages
4. Overlay pages display the text with customizable formatting

No separate app is required. Speech recognition is handled by your browser: it may use a cloud service, while Firefox 160+ uses on-device recognition. Captions are still sent through the room's websocket relay for overlays; optional translation and TTS may use separate online services.

## Browser Compatibility

Use **Google Chrome**, **Microsoft Edge**, or **Firefox 160+ on desktop** for microphone transcription. Allow microphone access when prompted. In Firefox, click **Continue** when asked to set up speech recognition and wait for the model download. Available speech recognition languages depend on the browser.

[Firefox 160 introduced on-device speech recognition in 40 languages](https://www.firefox.com/en-US/firefox/160.0/releasenotes/). In older Firefox versions without built-in speech recognition, use TinyASR. Overlay pages do not require speech recognition.

## Setting Up for Streaming

### Basic Setup

1. Open CAPTION.Ninja in Chrome, Edge, or Firefox 160+ on desktop and allow microphone access
2. Copy the overlay URL provided on the page
3. Add the overlay URL as a Browser Source in OBS Studio, vMix, or similar software
4. Customize the appearance using CSS as needed (see customization section below)

### Using with Electron Capture

For desktop applications that need captions overlay, use the Electron Capture app:
https://github.com/steveseguin/electroncapture

This allows you to pin the captions on top of other applications on your desktop.

### Show captions in chat with Social Stream Ninja

[Social Stream Ninja](https://socialstream.ninja) can post each finished caption into your Twitch, YouTube, Kick and other chats, from your own account, so what you said stays readable after the caption leaves the screen. It can also keep captions in its own dock instead. Follow the [setup guide](social-stream.md).

### Hold a button to show captions

Make Caption.Ninja listen only while you hold a Stream Deck button. Follow the [step-by-step setup guide](push-to-talk.md), with optional instructions for Streamer.bot and other controls.

## Using Non-Microphone Audio Sources

CAPTION.Ninja uses your system's default recording device. To capture audio from other sources:

### Virtual Audio Cable Method

Using a virtual audio cable allows you to route audio from any application to CAPTION.Ninja:

1. Install a virtual audio cable solution like [VB-Audio Cable](https://www.vb-audio.com/Cable/)
2. Set the virtual cable as your default recording device in your system sound settings
3. Route audio from your desired source (media player, streaming site, etc.) to the virtual cable
4. CAPTION.Ninja will now transcribe audio from any application sending to the virtual cable

This technique works for:
- YouTube or Twitch live streams
- Audio from video files
- System sounds
- Audio from other applications like Zoom or Teams
- Game audio

The virtual audio cable acts as a bridge between your audio sources and CAPTION.Ninja, effectively turning any audio into captions.

## Translation Features

CAPTION.Ninja offers multiple ways to translate content:

### Method 1: Dedicated Translation Page

On the [translation page](https://caption.ninja/translate), set **From** to the language you speak and **To** to the language your audience reads. Copy the overlay link into OBS. Keep this tab open while you speak.

- **Mozilla Bergamot** is the default. Some languages translate through English. [Check Bergamot's input and output languages](https://caption.ninja/translation-guide#bergamot).
- **TinyTranslate** translates directly between 82 languages. Choose **TinyASR (on device)** under **Speech** to transcribe locally too. [Try English speech to Spanish captions](https://caption.ninja/translate?tinyasr&tprovider=tinytranslate&lang=en-US&translate=es).

TinyTranslate downloads about 45 MiB from GitHub for the first pair and reuses the core model when you switch languages. Keep site data to reuse cached speech and translation packs. The browser runs the models locally. Sending captions to an overlay still uses the room relay.

### Method 2: Multiple Language Outputs from Single Source

A more efficient approach for multiple language support:

1. Use the standard capture page (index.html) with your preferred input language
2. Create multiple overlay pages with different target languages by adding the `&translate=XX` parameter
3. Share these overlay URLs with viewers who need different languages

Example:
```
Main Capture: https://caption.ninja/?room=abc123&lang=en-US
English Overlay: https://caption.ninja/overlay?room=abc123
Spanish Overlay: https://caption.ninja/overlay?room=abc123&translate=es
French Overlay: https://caption.ninja/overlay?room=abc123&translate=fr
German Overlay: https://caption.ninja/overlay?room=abc123&translate=de
Japanese Overlay: https://caption.ninja/overlay?room=abc123&translate=ja&tprovider=tinytranslate
```

Each viewer can open the link for their language. With a local translator, that viewer's browser downloads the packs and translates the captions.

### Method 2.5: Show Translation + Transcript in One Overlay

Prefer one browser source that shows both languages? Add `&dual=1` (or `&view=dual`) to any translated overlay URL. The translated line renders first and the original transcript appears beneath it in a compact style, so the overlay stays roughly the same height.

```
https://caption.ninja/overlay?room=abc123&translate=ja&tprovider=tinytranslate&dual=1
```

`&clear`, `&showtime`, `&maxlines`, and other history flags still apply to the combined block, and TTS continues speaking the translated text while the original is just displayed.

### Method 3: Premium/Remote Translation in Overlay

For professional-quality translation with 100+ language support, you can use Google Cloud or other remote providers directly in the overlay:

```
https://caption.ninja/overlay?room=abc123&translate=ja&googlekey=YOUR_API_KEY
```

Features:
- **Context-aware translation**: Add `&context=1` for better accuracy in conversations
- **Adjustable context size**: Use `&contextsize=5` to include more previous messages
- **Force local translation**: Add `&forcelocal=1` to use Mozilla even with API key
- **Override source language**: Use `&fromlang=es` if auto-detection isn't working

Example with all features:
```
https://caption.ninja/overlay?room=abc123&translate=ko&googlekey=KEY&context=1&contextsize=3
```

For hosted OpenAI translation, set `tmodel` to a compatible model available to your account. [OpenAI retires the default `gpt-4o-mini` on January 14, 2027](https://developers.openai.com/api/docs/deprecations). Update saved overlay links and the **Model** field on the premium translation page before then.

Example (OpenAI-compatible provider):
```
https://caption.ninja/overlay?room=abc123&translate=ja&tprovider=openai&tmodel=YOUR_MODEL&tkey=YOUR_API_KEY
```

### Translation Parameters Reference

| Parameter | Description | Example |
|-----------|-------------|---------|
| `translate=XX` or `lang=XX` or `ln=XX` | Target translation language | `&translate=es` |
| `fromlang=XX` | Override source language detection | `&fromlang=en` |
| `googlekey=KEY` or `gkey=KEY` | Google Cloud Translation API key | `&googlekey=YOUR_KEY` |
| `tprovider` | Choose tinytranslate, local (Bergamot), google, openai, anthropic or ollama | `&tprovider=tinytranslate` |
| `tkey=KEY` or `translatekey=KEY` | API key for non-Google remote providers | `&tkey=YOUR_KEY` |
| `turl=URL` | Custom API base URL for proxy/self-hosted providers | `&turl=http://127.0.0.1:11434/v1` |
| `tmodel=MODEL` | Model ID for OpenAI-compatible, Anthropic or Ollama translation | `&tmodel=YOUR_MODEL` |
| `context=1` | Enable context-aware translation | `&context=1` |
| `contextsize=N` | Number of previous messages for context (default: 2) | `&contextsize=5` |
| `forcelocal=1` | Force Mozilla translation even with API key | `&forcelocal=1` |

See the [translation guide](https://caption.ninja/translation-guide) for setup and [language codes](#language-support).

## TTS Integration

Caption.Ninja can read captions aloud using browser/system TTS or the tts.rocks engine (Kokoro, Piper, ElevenLabs, Google, OpenAI, etc.). Enable it via URL parameters; nothing changes by default.

If your overlay uses OpenAI's hosted speech models, [switch before January 6, 2027](https://developers.openai.com/api/docs/deprecations). For browser readout, keep `room` and `tts`, remove `ttsprovider=openai`, `ttslib=rocks` and the OpenAI voice and key settings, then test the updated link in OBS.

- Overlay readout: `overlay.html?room=abc123&tts=en-US`
  - Built‑in providers: `&ttsprovider=google&ttskey=YOUR_KEY`, `&ttsprovider=elevenlabs&elevenlabskey=KEY&voice11=VOICE_ID`
  - Use tts.rocks engine: `&ttslib=rocks&ttsprovider=kokoro&voicekokoro=af_aoede&korospeed=1.0`
  - Optional interim streaming: `&ttsstream=1`
- Capture readout: `index.html?room=abc123&lang=en-US&tts=en-US`
- Manual readout: `manual.html?room=abc123&tts=en-US`
- Pop‑out TTS window (tts.rocks bridge): add `&ttspopout=1` to auto‑open, or go directly:
  - `tts.rocks/caption-bridge.html?room=abc123&tts=en-US&ttsprovider=kokoro`

**OpenAI speech cutoff (January 6, 2027):** OpenAI is retiring [TTS-1, TTS-1 HD and GPT-4o mini TTS (including dated snapshots)](https://developers.openai.com/api/docs/deprecations) on its hosted `/v1/audio/speech` endpoint. The recommended Realtime model is not a drop-in replacement for the `openaimodel` URL parameter.

If your caption overlay reads aloud through hosted OpenAI, keep its room and `tts` parameters. Remove the OpenAI-specific parameters, including `openaikey`, `openaimodel`, `voiceopenai`, and `openaiendpoint`.

- **English readout:** Replace `ttsprovider=openai` with `ttsprovider=kokoro`, for example `overlay.html?room=abc123&tts=en-US&ttsprovider=kokoro`. The default Kokoro voice is English, needs no API key, and requires an initial model download.
- **Browser/system readout:** Remove `ttsprovider=openai` and `ttslib=rocks` if present. Keep the requested language, for example `overlay.html?room=abc123&tts=fr-FR`. Voice availability depends on the browser and operating system.

Replace the saved URL in your OBS Browser Source and test with a spoken caption before going live. Caption display, translation, and custom speech endpoints are not affected by this retirement.

Quick discovery (GUI):
- tts.rocks homepage now includes a “Use with Caption.Ninja” panel to generate ready‑to‑use links (Overlay, Capture, Manual, Bridge) based on your chosen engine, keys, voices, and rates.
- Voice picker and URL builder: `tts.rocks/tts.html` lists local voices and generates example URLs.

Security note: API keys in URLs are visible to anyone with the link. Prefer local/native providers when possible, or only share overlays that do not embed keys.

## Language Support

The main capture page starts in US English. Set the spoken language with `&lang=fr-FR` on the capture link. To show Japanese captions, add `&translate=ja&tprovider=tinytranslate` to the overlay link. [See the setup guide](https://caption.ninja/translation-guide#languages).

<details>
<summary>73 languages for both TinyASR speech recognition and TinyTranslate translation</summary>

| A-Z | Language and URL code |
| --- | --- |
| A | Afrikaans `af`, Albanian `sq`, Amharic `am`, Arabic `ar`, Armenian `hy`, Assamese `as`, Azerbaijani `az` |
| B | Bashkir `ba`, Belarusian `be`, Bengali (Bangla) `bn`, Bosnian `bs`, Bulgarian `bg`, Burmese `my` |
| C | Cantonese `yue`, Chinese `zh`, Croatian `hr`, Czech `cs` |
| D | Danish `da`, Dutch `nl` |
| E | English `en`, Estonian `et` |
| F | Finnish `fi`, French `fr` |
| G | Georgian `ka`, German `de`, Greek `el`, Gujarati `gu` |
| H | Hebrew `he`, Hindi `hi`, Hungarian `hu` |
| I | Icelandic `is`, Indonesian `id`, Italian `it` |
| J | Japanese `ja` |
| K | Kannada `kn`, Kazakh `kk`, Khmer `km`, Korean `ko`, Kurdish `ku`, Kyrgyz `ky` |
| L | Lao `lo`, Latvian `lv`, Lithuanian `lt` |
| M | Macedonian `mk`, Malay `ms`, Malayalam `ml`, Marathi `mr`, Mongolian `mn` |
| N | Norwegian `no` |
| O | Odia `or` |
| P | Persian `fa`, Polish `pl`, Portuguese `pt`, Punjabi `pa` |
| R | Romanian `ro`, Russian `ru` |
| S | Serbian `sr`, Sinhala `si`, Slovak `sk`, Slovenian `sl`, Spanish `es`, Swedish `sv` |
| T | Tajik `tg`, Tamil `ta`, Tatar `tt`, Telugu `te`, Thai `th`, Turkish `tr`, Turkmen `tk` |
| U | Ukrainian `uk`, Urdu `ur`, Uzbek `uz` |
| V | Vietnamese `vi` |

</details>

<details>
<summary>9 more languages for TinyTranslate only</summary>

| A-Z | Language and URL code |
| --- | --- |
| C | Catalan `ca` |
| F | Filipino (Tagalog) `tl` |
| G | Galician `gl` |
| J | Javanese `jv` |
| M | Maltese `mt` |
| N | Nepali `ne` |
| P | Pashto `ps` |
| S | Somali `so` |
| W | Welsh `cy` |

</details>

For the nine extra languages, choose **Browser speech** if your browser supports the language. You can also [type captions](https://caption.ninja/manual) and specify the source language on the overlay. For Welsh, add `&fromlang=cy`.

<details>
<summary>Mozilla Bergamot input and output languages</summary>

Bergamot translates both ways for Bulgarian `bg`, Czech `cs`, Dutch `nl`, English `en`, Estonian `et`, French `fr`, German `de`, Italian `it`, Persian `fa`, Polish `pl`, Portuguese `pt`, Russian `ru`, Spanish `es` and Ukrainian `uk`.

Catalan `ca`, Icelandic `is`, Norwegian Bokmål `nb` and Norwegian Nynorsk `nn` are input only. Use TinyTranslate for output in Catalan `ca`, Icelandic `is` or Norwegian `no`.

</details>

## Manual Text Entry Mode

For situations where automatic transcription isn't ideal, use manual text entry:
https://caption.ninja/manual.html

This lets you type captions directly, which appear on the same overlay system.

## Transcript Playlist + Credits Roll

For pre-written scripts or long transcripts, use the new playlist tools:

- transcript.html: Build a playlist of sections, edit/reorder live, and auto-play to the room.
  - Controls: Play, Pause/Resume, Restart, Prev/Next, per-section play, and a Speed slider (0.5x–2.0x).
  - Pacing: Sensible timing that slows slightly for punctuation and long numbers; editable while another section plays.
  - Optional: Toggle “Control credits overlay” to drive a rolling credits page remotely.
- overlay_roll.html: Credits-style rolling overlay that scrolls lines upward.
  - Manual speed from controller; or add `&auto=1` to auto-adjust speed by matching live STT text in the same room.
  - Appearance: Set `&fontsize=3.2` (em units) to scale the roll.

Quick start (serve over HTTP):

```
Transcript controller:
  /transcript.html?room=abc123
Credits roll overlay:
  /overlay_roll.html?room=abc123        (manual speed)
  /overlay_roll.html?room=abc123&auto=1 (auto speed from STT)
Standard captions (optional, in parallel):
  /overlay.html?room=abc123
```

Tip: You can also add `&label=Host` to tag outgoing transcript captions from the controller.

## Customizing Appearance

For a high-contrast overlay, see [Adjust size and contrast](ACCESSIBILITY.md#adjust-size-and-contrast).

### Changing Font Size and Styling

You can customize the CSS in several ways:

1. Self-host the project and edit the CSS in `overlay.html`. Keep the scripts and fonts in their original locations.
2. Use OBS Browser Source CSS overrides
3. Use the following CSS as a starting point:

```css
.output {
    margin: 0;
    background-color: #0000;
    color: white;
    font-family: Cousine, monospace;
    font-size: 3.2em;
    line-height: 1.1em;
    letter-spacing: 0.0em;
    padding: 0em;
    text-shadow: 0.05em 0.05em 0px rgb(0 0 0);
}
```

### Using Custom Fonts

For non-standard fonts, you can use Base64 encoding:

1. Use a tool like [WOFF to Base64](https://hellogreg.github.io/woff2base/) or [Transfonter](https://transfonter.org/)
2. Find a font, like [Atari ST 8x16 System Font](https://www.dafont.com/de/atari-st-8x16-system-font.font)
3. Apply the Base64 font to your OBS browser source CSS:

```css
body { 
  background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; 
}
.output{
 font-family: "Atari ST 8x16 System Font", Cousine, monospace;
}
@font-face { 
  font-family: "Atari ST 8x16 System Font";
  font-weight: 100 900;
  font-style: normal italic;
  src: url(data:application/octet-stream;base64,AAEAAAAOAIAAAwBgRkZUTWXP4NIAAIdkAAAAHEdERUYADwAeAACHRAAAAB5PUy8yY0WLpAAAAWgAAABgY21hcJmJPykAAAPUAAAD7mN2dCAANQP1AAAHxAAAAARnYXNw//8AAwAAhzwAAAAIZ2x5Zpiad3sAAAnMAAB1NGhlYWT70........AAAwBgRkZUTWIKM=);
}
```

The base64 string will be quite long, which is normal.

![image](https://user-images.githubusercontent.com/2575698/148278546-2b0e25b8-cb31-45fa-b043-937d108db76e.png)

## Additional Features

### Adding Labels

Add `&label=xxx` to the capture page to give the outbound messages a label:
```
https://caption.ninja/?room=abc123&label=steve
```

For HTML-enabled labels, add `&html` to the overlay page:
```
https://caption.ninja/?room=abc123&label=<b>steve</b>
https://caption.ninja/overlay?room=abc123&html
```

![image](https://user-images.githubusercontent.com/2575698/168219952-827734a2-75bd-45bc-9d8d-f0d7a98fe96c.png)

### Custom Term Mapping (URL-only)

For specialized vocabulary (acronyms, scientific terms), you can pass replacement and restricted-word rules directly in the capture URL.

- `map=` supports direct mappings in `from=>to` format (comma or newline separated)
- `restricted=` lists words/phrases to mask in output
- `match=` controls fallback matching mode: `phonetic` (default), `word`, or `substring`

Examples:
```
# Direct mapping list + restricted terms
https://caption.ninja/?room=abc123&map=arrow=>ARO,error=>ARO&restricted=third reich

# Translation page with direct mappings
https://caption.ninja/translate?room=abc123&map=auricle=>auricle,pinna=>pinna

# Force exact whole-word mode (disable phonetic fallback)
https://caption.ninja/?room=abc123&map=arrow=>ARO&match=word
```

Matching behavior:
- Direct mappings are always applied first.
- Phonetic/fuzzy matching is fallback-only and runs only when no direct mapping matched that word.
- Restricted words are masked after replacements.

Tip: URL-encode special characters (`>`, spaces, commas) when generating links programmatically.

### Overlay Display Control

Control how long text remains visible and how much history is kept on the overlay:

- `&showtime=MS`: inactivity-based auto-clear. After the last message, the overlay clears after MS milliseconds (default: `5000`). When new messages keep arriving, the timer resets; nothing clears until input stops.
- `&clear`: clear on every final message. Shows only the latest line. Note: Enabling “Translate with added context?” on the translate page sets a `c` flag per message that the overlay treats like `&clear`.
- `&maxlines=N`: keep only the most recent N final lines; older lines are trimmed even while new messages arrive.
- `&maxage=MS`: remove lines older than MS milliseconds, pruning continuously during live updates.
- `&intermclear=1`: hide previously finalized lines whenever interim text is streaming, freeing vertical space while still showing the in-progress sentence.

Examples:
```
.../overlay?room=abc123&clear                  # Always just the latest line
.../overlay?room=abc123&showtime=1500          # Faster inactivity clear
.../overlay?room=abc123&maxlines=3             # Keep last 3 lines while active
.../overlay?room=abc123&maxage=10000           # Drop lines older than 10s
.../overlay?room=abc123&maxlines=2&maxage=8000 # Combine both
.../overlay?room=abc123&intermclear=1          # Only show the interim/current line
```

### Overlay Style Parameters

The default overlay styling is unchanged. Add these optional URL parameters to customize the visual style in OBS, vMix, or another browser-source tool:

| Parameter | Description | Example |
|-----------|-------------|---------|
| `&nobg` / `&bg=transparent` | Remove the black caption highlight behind text. | `&nobg` |
| `&bg=COLOR` | Set the caption highlight/background color. | `&bg=rgba(0,0,0,0.6)` |
| `&color=COLOR` / `&fontcolor=COLOR` | Set caption text color. | `&color=%23fff200` |
| `&fontsize=SIZE` / `&fs=SIZE` | Set text size. Numbers up to 10 use `em`; larger numbers use `px`. | `&fontsize=4em` |
| `&scale=N` | Scale the default font size. | `&scale=1.25` |
| `&font=FAMILY` | Set the font family. URL-encode spaces or quotes as needed. | `&font=Arial,sans-serif` |
| `&fontweight=VALUE` | Set font weight. | `&fontweight=700` |
| `&lineheight=VALUE` | Set line height. | `&lineheight=1.2` |
| `&letterspacing=SIZE` | Set letter spacing. | `&letterspacing=0.04em` |
| `&pad=SIZE` / `&padding=SIZE` | Set caption text padding. | `&pad=0` |
| `&padx=SIZE` / `&pady=SIZE` | Set horizontal or vertical caption padding. | `&padx=12&pady=4` |
| `&radius=SIZE` / `&rounded=SIZE` | Round caption highlight corners. | `&radius=6` |
| `&borderwidth=SIZE&bordercolor=COLOR` | Add a border around caption text spans. | `&borderwidth=2&bordercolor=%23fff` |
| `&shadow=none` / `&noshadow` | Remove the text shadow. | `&noshadow` |
| `&shadow=VALUE` | Replace the text shadow. URL-encode spaces. | `&shadow=2px%202px%204px%20%23000` |
| `&shadowcolor=COLOR` | Keep the default shadow size but change its color. | `&shadowcolor=%23000` |
| `&outline=SIZE&outlinecolor=COLOR` | Use a simple text outline via text-shadow. | `&outline=2&outlinecolor=%23000` |
| `&align=left|center|right` | Align caption lines horizontally. | `&align=center` |
| `&valign=top|middle|bottom` | Position the overlay vertically. | `&valign=top` |
| `&topoffset=SIZE` / `&bottomoffset=SIZE` | Offset the overlay from the top or bottom. | `&bottomoffset=40` |
| `&leftoffset=SIZE` / `&rightoffset=SIZE` | Offset the overlay horizontally. | `&leftoffset=30` |
| `&nowrap` | Keep each caption on one visual line with ellipsis overflow. | `&nowrap` |
| `&uppercase` / `&lowercase` | Transform caption text case. | `&uppercase` |
| `&opacity=N` | Set overall caption opacity. `0.0` to `1.0`, or `0` to `100`. | `&opacity=0.85` |
| `&bgopacity=N` | Apply opacity to hex/rgb caption backgrounds. | `&bg=%23000&bgopacity=0.5` |
| `&labelcolor=COLOR` / `&labelbg=COLOR` | Style speaker labels when labels are present. | `&labelcolor=%23ffd500` |
| `&translationcolor=COLOR` / `&originalcolor=COLOR` | Style dual-overlay translation/original lines. | `&originalcolor=%23ccc` |
| `&css=URL` | Load an external stylesheet for advanced customization. | `&css=https://example.com/captions.css` |
| `&base64css=...` | Inject base64-encoded CSS for advanced customization. | `&base64css=I291dHB1dHt9` |

Examples:
```
.../overlay.html?room=abc123&nobg&shadow=2px%202px%204px%20%23000
.../overlay.html?room=abc123&bg=rgba(0,0,0,0.45)&radius=6&padx=12&pady=4
.../overlay.html?room=abc123&color=%23fff200&fontsize=48px&align=center
```

For vMix users who want the black text highlight removed by default, use:
```
.../vmix.html?room=abc123
```

`vmix.html` forwards to `overlay.html` with `&nobg=1` unless a background/highlight parameter is already provided. Use `&bg=black` or another `&bg=COLOR` value to restore a caption highlight on that page.

### Interim Text Handling

Browser speech recognition sometimes produces very long "interim" (non-finalized) results without breaking them into sentences. This is common when captioning talk shows, pre-recorded audio, or streams with continuous speech. The following options help manage long interim text blocks:

#### Capture Page Options (index.html & translate.html)

| Parameter | Description | Example |
|-----------|-------------|---------|
| `&autofinal=MS` | Finalize each preview after the specified time without a speech update. | `&autofinal=800` |
| `&finaldebounce=MS` | Coalesce cumulative final results before sending them to the overlay. On `translate.html`, Android defaults to 900ms and other devices default to 0; set explicitly to override. | `&finaldebounce=1200` |
| `&stallrestart=MS` | On `translate.html`, restart speech recognition after 30 seconds without results, including silence. Set the timeout in milliseconds or use `0` to disable it. | `&stallrestart=60000` |
| `&maxwords=N` | Truncate interim text to last N words | `&maxwords=50` |
| `&maxchars=N` | Truncate interim text to last N characters | `&maxchars=200` |
| `&autosplit` | Auto-finalize on sentence boundaries (. ! ?) | `&autosplit` |

When the browser identifies a Pixel phone, the main capture page waits 800 ms for an update before finalizing the opening caption. Use `&autofinal=0` to wait for browser confirmation instead. Remote microphone controls keep their own timing.

On `translate.html`, the `autofinal`, `maxwords`, `maxchars`, and `autosplit` options are also available via UI controls in the **"Interim Text Handling"** section (no URL parameters needed). `finaldebounce` is URL-only.

#### Overlay Page Options (overlay.html)

| Parameter | Description | Example |
|-----------|-------------|---------|
| `&interimmaxlines=N` | Limit interim text display to approximately N lines (by sentence or word count). Defaults to `maxlines` value if set. | `&interimmaxlines=3` |

Examples:
```
# Capture with auto-finalization after 800ms silence (recommended for talk shows)
.../index.html?room=abc123&autofinal=800

# Capture with word limit and sentence auto-split
.../index.html?room=abc123&maxwords=50&autosplit

# Translate page with interim handling (great for esports/fast speech)
.../translate?lang=en-US&translate=fr&room=abc123&autofinal=800&autosplit

# Overlay with interim-aware line limiting
.../overlay?room=abc123&maxlines=3&interimmaxlines=3

# Combine capture and overlay options for best results
# On capture page: ?room=abc123&autofinal=800&autosplit
# On overlay page: ?room=abc123&maxlines=3
```

### Customize Overlay Button

The main capture page (`index.html`) includes a **"Customize Overlay"** button that opens a modal dialog for building overlay URLs without manually editing query parameters. Options include:

- Translation language, dual-overlay mode and provider (Auto, Bergamot, TinyTranslate, Google Cloud, OpenAI-compatible, Anthropic or Ollama)
- Provider-specific translation fields (API key, optional endpoint URL, optional model)
- Display options (maxlines, showtime, clear)
- Interim text handling settings
- TTS configuration
- Live URL preview with copy button

### Build Overlay Links from translate.html

On the translate page, scroll to “Overlay link options” to customize your overlay URL. You can toggle “Clear on each final”, set `showtime`, and add `maxlines` and `maxage`. The share link at the top updates automatically; copy it into OBS/vMix.

These options work alongside TTS settings (if enabled) and translation parameters.

### Saving Transcriptions

To save the transcription:
1. Select all text (Ctrl+A)
2. Copy the selected text (Ctrl+C)
3. Paste into a text editor (Ctrl+V)

Alternatively, use the "Download transcription" button that appears during sessions.

## Capture Pages

- [Standard capture](https://caption.ninja/) uses browser speech recognition or TinyASR. Stream captions to an overlay and download the transcript as SRT.
- [Capture Pro](https://caption.ninja/capture-pro) uses browser speech recognition and adds export and editing options.
  - Pause-based segmentation (configurable threshold) for cleaner SRT cues
  - Smarter line wrapping for SRT/WebVTT
  - One-click downloads: SRT, WebVTT, Plain Text
  - Autosave + recovery of last session
  - Keyboard shortcuts: Space (pause/resume), Ctrl+S (download SRT), Ctrl+L (copy overlay URL), M (chapter mark)
  - Status indicators for recognition and overlay connection
  - Overlay link helper with one-click copy
  - Optional profanity masking

Notes:
- Mic device selection remains on the premium STT track; this page uses the system default microphone (same as `index.html`).
- TTS popout bridge is supported via `&ttspopout=1`.

## Self-Hosting

Self-hosting is possible for free:

1. Fork this Github repository
2. Use Github Pages to host the website
3. Modify the code as needed for custom styling, domain name, etc.

For private caption delivery, use the optional [Caption Ninja relay](relay/README.md).
It is a separate Node service with room-scoped viewing/publishing tokens. The
supported workflow is `capture-local.html` → `editor.html` → `overlay.html`.
These pages accept a custom relay address; the existing public relay remains the
default. The guide covers Windows/Linux setup, hosting, credentials and limits.

For self-hosted speech recognition as well, use [Caption Local](CAPTION-LOCAL.md).
The main browser-recognition page can still use a browser vendor's cloud service.
Optional translation/TTS providers are separate choices; running a private relay
does not make those cloud providers local.

Keep `tiny/`, `thirdparty/tiny/`, `thirdparty/bergamot/` and `models/` alongside the HTML files when hosting the site over HTTPS. TinyASR and TinyTranslate fetch language packs from GitHub on first use.

## Need Support?

Free support is available at https://discord.vdo.ninja

Ask for @steve for help in the #miscellaneous or #vdo-ninja-support channels.

For websocket delivery issues (for example: captions appear locally but not in room), open browser dev tools and run:
```
copyWsDebugInfo()
```
Then share that output with your bug report. It includes connection state, retry count, queued/dropped message counts, and last websocket error.

For email support: steve@seguin.email (support is limited and not guaranteed)

## Disclaimers

I am not responsible if this app fails to work, service violations, or whatever else. It is provided as-is without warranty or support. I do not take responsibility for any liability.

You are responsible for your own premium service API keys and fees.

Private data may be made available to Google, Microsoft, and other cloud providers, for the purpose of providing their services. Data is also sent over a hosted websocket channel, which can be publicly listened to by anyone if they know the session/room ID, but this hosted websocket server does not collect said messaging data -- it's just routed.

That said, things change, and problems occur, so you accept any risks to using this service.

## License

- [Cousine font license](fonts/LICENSE.txt)
- [Mozilla Bergamot and translation model notices](thirdparty/translation-NOTICE.txt)
- [TinyASR, TinyTranslate and Silero VAD notices](thirdparty/tiny/NOTICE.txt) and [Apache 2.0 license](thirdparty/tiny/LICENSE)

As per CAPTION.NInja, to keep in spirit of what Mozilla has created, the code here contributed as part of this CAPTION.Ninja project is also made available as MPL 2.0.
