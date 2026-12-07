'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const logic = require('../shinobi-logic.js');
const dictionary = require('../i18n.js');

function setup() {
  const classes = () => {
    const values = new Set();
    return { add: value => values.add(value), remove: value => values.delete(value),
      contains: value => values.has(value), toggle: (value, on) => on ? values.add(value) : values.delete(value) };
  };
  const nodes = Object.fromEntries(['inputText', 'inputScrollHint', 'mode', 'outputText', 'resultMessage', 'copyButton', 'themeToggle']
    .map(id => [id, { value: '', textContent: '', selectionStart: 0, dataset: {}, classList: classes(),
      setAttribute() {}, querySelector: () => ({ textContent: '' }) }]));
  nodes.mode.value = 'encrypt';
  const cell = { dataset: { kana: 'あ' }, classList: classes() };
  const i18n = { language: 'ja', t(key, values = {}) {
    return dictionary[this.language][key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
  } };
  const context = vm.createContext({ ShinobiLogic: { ...logic }, I18n: i18n, setTimeout: () => 1, clearTimeout() {},
    navigator: { clipboard: { writeText: async () => {} } }, window: { isSecureContext: true },
    document: { getElementById: id => nodes[id], addEventListener() {},
      documentElement: { getAttribute: () => 'light' }, querySelector: () => null,
      querySelectorAll: selector => selector.includes('highlighted')
        ? (cell.classList.contains('highlighted') ? [cell] : []) : [cell] } });
  vm.runInContext(fs.readFileSync(require.resolve('../script.js'), 'utf8'), context);
  const run = (text, mode = 'encrypt') => {
    nodes.inputText.value = text;
    nodes.inputText.selectionStart = text.length;
    nodes.mode.value = mode;
    context.processText();
    return nodes.outputText.textContent;
  };
  return { context, nodes, cell, i18n, run };
}

for (const count of [3333, 3334, 10000]) {
  test(`UI round trip of ${count} kana without truncation`, () => {
    const app = setup(), plain = 'あ'.repeat(count);
    const cipher = app.run(plain);
    assert.equal(cipher.length, count * 3 - 1);
    assert.equal(app.run(cipher, 'decrypt'), plain);
    assert.equal(app.nodes.resultMessage.textContent, '');
    assert.ok(app.cell.classList.contains('highlighted'), 'last token beyond the old limit is highlighted');
  });
}

test('NFKC expansion: 10000 square kilogram characters produce 50000 reversible pairs', () => {
  const app = setup();
  const cipher = app.run('㌕'.repeat(10000));
  assert.equal(cipher.length, 149999);
  assert.equal(app.run(cipher, 'decrypt'), 'きろくらむ'.repeat(10000));
});

test('long inputs keep their contents and scroll horizontally across modes; short inputs wrap again', () => {
  const app = setup(), longInput = '木黒 '.repeat(5000);
  app.run(longInput, 'decrypt');
  assert.equal(app.nodes.inputText.wrap, 'off');
  assert.equal(app.nodes.inputScrollHint.hidden, false);
  app.run(longInput, 'encrypt');
  assert.equal(app.nodes.inputText.wrap, 'off');
  assert.equal(app.nodes.inputText.value, longInput);
  app.run('あ'.repeat(4001));
  assert.equal(app.nodes.inputText.wrap, 'off');
  app.run('あ'.repeat(4000));
  assert.equal(app.nodes.inputText.wrap, 'soft');
  assert.equal(app.nodes.inputScrollHint.hidden, true);
});

test('large insertions and pastes without exposed data disable wrapping before insertion', () => {
  const app = setup();
  app.run('あ');
  app.context.prepareInputDisplay({ currentTarget: app.nodes.inputText, inputType: 'insertText', data: '木黒 '.repeat(50000) });
  assert.equal(app.nodes.inputText.wrap, 'off');
  assert.equal(app.nodes.inputText.value, 'あ');
  app.run('あ');
  app.context.prepareInputDisplay({ currentTarget: app.nodes.inputText, inputType: 'insertFromPaste', data: null });
  assert.equal(app.nodes.inputText.wrap, 'off');
  app.run('い');
  assert.equal(app.nodes.inputText.wrap, 'soft');
  app.context.prepareInputDisplay({ currentTarget: app.nodes.inputText, inputType: 'insertText', data: 'う' });
  assert.equal(app.nodes.inputText.wrap, 'soft');
});

for (const [mode, text] of [['encrypt', 'あ'.repeat(10001)], ['decrypt', '木黒 '.repeat(50000) + '木']]) {
  test(`${mode} over limit clears the old result and never converts a prefix`, () => {
    const app = setup();
    app.run('あ');
    app.context.setCopyState('copied', 'msg.copied');
    assert.equal(app.run(text, mode), '');
    assert.equal(app.nodes.inputText.value, text, 'input is preserved');
    assert.equal(app.nodes.copyButton.dataset.state, 'idle');
    assert.equal(app.nodes.copyButton.disabled, true);
    assert.equal(app.cell.classList.contains('highlighted'), false);
    app.context.highlightCurrentCharacter();
    assert.equal(app.cell.classList.contains('highlighted'), false);
    assert.match(app.nodes.resultMessage.textContent, /変換していません/);
  });
}

test('ciphertext boundary accepts 150000 including whitespace and rejects 150001', () => {
  const app = setup();
  const cipher = '木黒 '.repeat(50000);
  assert.equal(app.run(cipher, 'decrypt'), 'あ'.repeat(50000));
  assert.equal(app.run(cipher + ' ', 'decrypt'), '');
});

test('supplementary characters are counted as code points', () => {
  const app = setup();
  assert.equal(app.run('😀'.repeat(9999) + 'あ'), '木黒');
  assert.equal(app.run('😀'.repeat(10000) + 'あ'), '');
});

test('future normalization expansion cannot emit ciphertext exceeding the decryption limit', () => {
  const app = setup();
  app.context.ShinobiLogic.encrypt = () => ({ cipher: '木黒 '.repeat(50000) + '木黒', seion: 'あ', skipped: [] });
  assert.equal(app.run('あ'), '');
  assert.match(app.nodes.resultMessage.textContent, /暗号文/);
  assert.equal(app.cell.classList.contains('highlighted'), false);
});

test('mode changes revalidate; language changes retain output or error; unknown tokens remain explicit', () => {
  const app = setup(), cipher = '木黒 '.repeat(5000).trim();
  assert.equal(app.run(cipher, 'decrypt'), 'あ'.repeat(5000));
  app.i18n.language = 'en';
  app.context.retranslate();
  assert.equal(app.nodes.outputText.textContent, 'あ'.repeat(5000));
  assert.equal(app.run(cipher, 'encrypt'), '');
  assert.match(app.nodes.resultMessage.textContent, /not converted/i);
  app.i18n.language = 'ja';
  app.context.retranslate();
  assert.match(app.nodes.resultMessage.textContent, /変換していません/);
  assert.equal(app.run('木黒 ZZZ', 'decrypt'), 'あ?');
  assert.match(app.nodes.resultMessage.textContent, /ZZZ/);
});

for (const outcome of ['resolve', 'reject']) {
  test(`late clipboard ${outcome} cannot overwrite an input-limit error`, async () => {
    const app = setup();
    let finish;
    app.context.navigator.clipboard.writeText = () => new Promise((resolve, reject) => {
      finish = outcome === 'resolve' ? resolve : reject;
    });
    app.run('あ');
    const copying = app.context.copyToClipboard();
    app.run('あ'.repeat(10001));
    const message = app.nodes.resultMessage.textContent;
    finish();
    await copying;
    assert.equal(app.nodes.resultMessage.textContent, message);
    assert.equal(app.nodes.copyButton.dataset.state, 'idle');
  });
}
