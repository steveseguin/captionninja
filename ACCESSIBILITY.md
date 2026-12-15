# Reading live captions

Open the overlay link in your browser to zoom the captions independently of the video. If captions are part of the video, ask the organizer for a separate overlay link.

## Adjust size and contrast

For white text on a solid black background, add these settings to the end of a standard overlay link that already includes `?room=`.

```text
&fontsize=48px&color=ffffff&bg=000000&bgopacity=1
```

Change `48px` to the size you prefer. If the link already includes a font size or color, edit that setting in place. In OBS, preview several lines over light and dark scenes at the final stream size.

## Plan for an event

Automatic captions can miss words or arrive late. Consider a human captioner when accuracy is critical. The standard overlay has no live region for screen readers. Test with the assistive technology your audience uses.

[Report an accessibility issue](https://github.com/steveseguin/captionninja/issues/new) with the page, browser, assistive technology and steps to reproduce it. Leave out room IDs, API keys and private captions.
