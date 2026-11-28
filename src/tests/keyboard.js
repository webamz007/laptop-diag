'use strict';
// Interactive keyboard test: the operator must type a random sequence within the time limit.
// Reads keys only; changes nothing on the machine.

const { TESTED } = require('../report');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomSequence(len) {
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}

/** Pure scoring, unit-tested: which expected keys were never typed? */
function evaluate(expected, typed) {
  const missing = [];
  const pool = typed.toUpperCase().split('');
  for (const ch of expected) {
    const i = pool.indexOf(ch);
    if (i === -1) missing.push(ch); else pool.splice(i, 1);
  }
  return { ok: missing.length === 0, missing };
}

function run({ length = 8, timeoutMs = 30000, stdin = process.stdin, stdout = process.stdout } = {}) {
  if (!stdin.isTTY) {
    return Promise.resolve({ tested: TESTED.NOT_RUN, comment: 'Keyboard test skipped: no interactive terminal' });
  }
  const expected = randomSequence(length);
  stdout.write(`\nKEYBOARD TEST: type these keys (any order): ${expected.split('').join(' ')}\n`);
  stdout.write(`You have ${timeoutMs / 1000}s. Press Ctrl+C to skip.\n> `);

  return new Promise((resolve) => {
    let typed = '';
    const finish = (result) => {
      clearTimeout(timer);
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      resolve(result);
    };
    const onData = (buf) => {
      const s = buf.toString('utf8');
      if (s === '\u0003') return finish({ tested: TESTED.NOT_RUN, comment: 'Keyboard test skipped by operator' });
      typed += s.replace(/[^\x20-\x7e]/g, '');
      stdout.write(s.replace(/[^\x20-\x7e]/g, '').toUpperCase());
      const r = evaluate(expected, typed);
      if (r.ok) finish({ tested: TESTED.WORKING, comment: `All ${length} requested keys typed correctly` });
    };
    const timer = setTimeout(() => {
      const r = evaluate(expected, typed);
      finish({ tested: TESTED.FAILED, comment: `Timed out; keys not detected: ${r.missing.join(' ')}` });
    }, timeoutMs);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

module.exports = { run, evaluate, randomSequence };
