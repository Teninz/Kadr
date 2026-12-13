import test from 'node:test';
import assert from 'node:assert/strict';
import { translations } from '../ui/language-data.js';
import { languages, language, selectLanguage, kText, kFmt } from '../ui/i18n.js';

test('interface locale is validated and can be reset to Russian', () => {
  assert.equal(language(), 'ru');
  const buttons = ['Начать запись','Start recording','録画開始','开始录制','Iniciar grabación'];
  for (const [i, id] of Object.keys(languages).entries()) {
    assert.ok(selectLanguage(id));
    assert.equal(kText(' Начать запись '), ' '+buttons[i]+' ');
    assert.equal(selectLanguage('__proto__'), false);
    assert.equal(language(), id);
    assert.equal(kText('custom_scene_01'), 'custom_scene_01');
  }
  selectLanguage('ru');
});

test('placeholders do not translate names or process replacement syntax in user input', () => {
  selectLanguage('en');
  const name = 'Настройки {1} $&';
  assert.equal(kFmt`Записывается этап «${name}» · ${'Дубль'}.`, 'Recording stage “Настройки {1} $&” · Дубль.');
  selectLanguage('ru');
});

test('every dictionary row has all languages and the original arguments', () => {
  const tokens = value => (value.match(/\{\d+\}/g) || []).sort();
  for (const [source, row] of Object.entries(translations)) {
    assert.equal(row.length,Object.keys(languages).length - 1,source);
    for(const text of row) {
      assert.ok(text.trim() && !/[А-Яа-яЁё\u0000]/.test(text),source);
      assert.deepEqual(tokens(text),tokens(source),source);
    }
  }
});
