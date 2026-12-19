const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_DIR);
const fs = require('node:fs');
const http = require('node:http');
const mode = process.argv[2];
const host = 'http://127.0.0.1:43801';
const config = { langs: ['en-US'], processLocally: true };
const server = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/html',
    'Permissions-Policy': 'microphone=()',
  });
  res.end('<!doctype html><title>Local speech fixture</title><button id="setup">Set up English</button><input id="audio" type="file"><button id="run">Transcribe audio</button>');
});
(async () => {
  let ctx;
  try {
    await new Promise((ok, fail) => server.listen(43801, '127.0.0.1', ok).once('error', fail));
    ctx = await chromium.launchPersistentContext(process.env.PROFILE, {
      channel: 'chrome', headless: false, ignoreDefaultArgs: ['--disable-component-update'],
    });
    const page = ctx.pages()[0];
    await page.goto(host);
    const mic = await page.evaluate(async () =>
      (await navigator.permissions.query({ name: 'microphone' })).state);
    assert.equal(mic, 'denied');
    if (mode === 'setup') {
      const initial = await page.evaluate(config => {
        const S = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!S || typeof S.available !== 'function' || typeof S.install !== 'function')
          throw Error('Missing local speech APIs');
        document.querySelector('#setup').onclick = () => {
          window.installed = S.install(config);
        };
        return S.available(config);
      }, config);
      if (initial !== 'available') {
        await page.locator('#setup').click();
        assert.equal(await page.evaluate(() => Promise.race([
          window.installed, new Promise((_, fail) =>
            setTimeout(() => fail(Error('language installation timed out')), 75000)),
        ])), true);
      }
      console.log('READY_ONLINE', initial, await page.evaluate(config =>
        (window.SpeechRecognition || window.webkitSpeechRecognition).available(config), config));
      return;
    }
    assert.ok(mode === 'offline' || mode === 'online-file');
    assert.equal(await page.evaluate(config =>
      (window.SpeechRecognition || window.webkitSpeechRecognition).available(config), config), 'available');
    if (mode === 'offline') {
      const probe = await ctx.newPage();
      await assert.rejects(probe.goto('https://example.com/', { timeout: 4000 }), /ERR_|Timeout/);
      await probe.close();
    }
    await page.locator('#audio').setInputFiles(process.env.CLIP);
    await page.evaluate((single) => {
      document.querySelector('#run').onclick = () => {
        window.transcription = (async () => {
          const audio = new AudioContext({ sampleRate: 16000 });
          let dest, stopTracks;
          try {
            await audio.resume();
            const buffer = await audio.decodeAudioData(await document.querySelector('#audio').files[0].arrayBuffer());
            if (buffer.numberOfChannels !== 2) throw Error('Expected stereo fixture');
            const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
            let peakLeft = 0, peakRight = 0;
            const mono = audio.createBuffer(1, buffer.length, buffer.sampleRate);
            const samples = mono.getChannelData(0);
            for (let i = 0; i < buffer.length; i++) {
              peakLeft = Math.max(peakLeft, Math.abs(left[i]));
              peakRight = Math.max(peakRight, Math.abs(right[i]));
              samples[i] = 0.5 * (left[i] + right[i]);
            }
            if (peakLeft !== 0 || peakRight < 0.05) throw Error('Fixture is not right-only speech');
            const source = audio.createBufferSource();
            source.buffer = mono;
            dest = new MediaStreamAudioDestinationNode(audio, { channelCount: 1 });
            source.connect(dest);
            stopTracks = () => dest.stream.getTracks().forEach(t => t.stop());
            const [track] = dest.stream.getAudioTracks();
            const S = window.SpeechRecognition || window.webkitSpeechRecognition;
            const recognition = new S();
            recognition.lang = 'en-US';
            recognition.processLocally = true;
            recognition.continuous = !single;
            recognition.interimResults = true;
            const trace = [];
            const finals = new Map();
            await new Promise((done, fail) => {
              const timeout = setTimeout(() => {
                recognition.abort();
                fail(Error('Timed out waiting for recognition end: ' + trace.join(',')));
              }, 25000);
              const complete = () => { clearTimeout(timeout); done(); };
              recognition.onstart = () => { trace.push('start'); source.start(); };
              for (const eventName of ['audiostart', 'soundstart', 'speechstart', 'speechend', 'soundend', 'audioend', 'nomatch']) {
                recognition.addEventListener(eventName, () => trace.push(eventName));
              }
              recognition.onerror = (e) => { clearTimeout(timeout); fail(Error('recognition: ' + e.error)); };
              recognition.onresult = (e) => {
                for (let i = e.resultIndex; i < e.results.length; i++) {
                  if (e.results[i].isFinal) finals.set(i, e.results[i][0].transcript.trim());
                }
                trace.push([...e.results].some(r=>r.isFinal) ? 'final' : 'interim');
              };
              source.onended = () => {
                trace.push('eof');
                setTimeout(() => recognition.stop(), 1500);
              };
              recognition.onend = () => { trace.push('end'); complete(); };
              recognition.start(track);
            });
            return { trace, text: [...finals.values()].join(' ') };
          } finally {
            if (stopTracks) stopTracks();
            await audio.close();
          }
        })();
      };
    }, process.env.SINGLE === '1');
    await page.locator('#run').click();
    const r = await page.evaluate(() => window.transcription);
    console.log('RECOGNITION_RESULT', mode, JSON.stringify(r));
    assert.ok(r.trace.includes('start'));
    assert.equal(r.trace.at(-1), 'end');
    if (process.env.SINGLE === '1') {
      assert.match(r.text.toLowerCase(), /blue lantern/);
      console.log('SINGLE_PHRASE_POSITIVE_CONTROL_PASS');
      return;
    }
    assert.ok(r.trace.indexOf('eof') < r.trace.indexOf('end') && r.trace.includes('eof'));
    const words = r.text.toLowerCase().replace(/[^a-z ]+/g, '').replace(/ +/g, ' ').trim();
    assert.equal((words.match(/blue lantern/g) || []).length, 1);
    assert.equal((words.match(/purple bicycle/g) || []).length, 1);
    assert.ok(words.indexOf('blue lantern') < words.indexOf('purple bicycle'));
    console.log('OFFLINE_RIGHT_CHANNEL_FIRST_AND_LAST_PASS');
  } finally {
    if (ctx) await ctx.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
