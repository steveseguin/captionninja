const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = fs.readFileSync(path.join(__dirname, '..', '..', 'capture-pro.html'), 'utf8');
const declaration = name => {
  const source = page.match(new RegExp('  function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}'));
  assert.ok(source, 'Capture Pro ' + name + ' exists');
  return source[0];
};

test('Capture Pro SRT uses elapsed hours when a cue spans midnight', () => {
  const output = vm.runInNewContext(['formatSrtTime', 'wrapLines', 'buildSrt'].map(declaration).join('\n') + '\nbuildSrt()', {
    cues: [
      { startMs: 86_399_999, endMs: 86_400_001, text: 'First cue' },
      { startMs: 183_845_678, endMs: 360_000_000, text: 'Later cue' }
    ],
    elSpeaker: { checked: false },
    elLineLen: { value: '42' }
  });
  assert.equal(output, '1\n23:59:59,999 --> 24:00:00,001\nFirst cue\n\n2\n51:04:05,678 --> 100:00:00,000\nLater cue\n\n');
});

test('Capture Pro SRT keeps the existing sub-day clock format', () => {
  const format = vm.runInNewContext(declaration('formatSrtTime') + '\nformatSrtTime');
  for (const ms of [0, 1, 999, 1000, 3599999, 3600000, 86399999, 1234.75]) {
    assert.equal(format(ms), new Date(ms).toISOString().slice(11, -1).replace('.', ','));
  }
});
