const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const context = vm.createContext({});
for (const file of ['Calculation', 'Report', 'Month', 'Runtime', 'Schedule']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, file + '.gs.txt'), 'utf8'), context);
}
const { core, report, attempts } = vm.runInContext('({ core: Commodity, report: commodityReport_(), attempts: commodityAttempts_ })', context);
const month = vm.runInContext('commodityMonth_()', context);
const date = core.day('2026-11-30');
const serial = date.serial;
const cells = entries => Object.assign([], entries);
const order = (product, marker = '', stages = ['П', 'Бачі', 'Ш']) =>
  cells({ 0: 42, 2: marker, 3: product, 4: 20, 11: stages[0], 21: stages[1], 28: stages[2] });
const task = (product, operation, quantity, shift = 1, day = serial) =>
  cells({ 1: day, 2: shift, 4: operation, 6: 42, 8: product, 15: quantity });
const client = 'ДНІПРОВУД, ПрАТ';

function input() {
  return {
    date,
    tasks: [cells({ 1: 'дата', 2: 'зміна', 4: 'операція', 6: '№ замовлення', 8: 'виріб', 15: 'факт' }),
      task('Деталь', 'Бачі', 50), task('Деталь', 'Ш', 3), task('Деталь', 'Ш', 2, 2),
      task('Деталь', 'Ш', 99, 1, serial - 1), task('Деталь', 'Ш', 99, 1, serial + 1)],
    orders: [cells({ 0: '№', 2: 'клієнт', 3: 'деталь', 4: 'к-ть', 11: 'оп.', 21: 'оп.', 28: 'оп.' }),
      [42, '', client], order('Деталь')],
    prices: [[], ['Клієнт', 'Продукція', 'Ціна, грн', 'Ціна, Євро'], ['', 'Деталь', 9], [client, 'Деталь', 20, 2]],
    matches: [['№ замовлення', 'Назва виробу', 'Клієнт для звіту/прайсу', 'Клієнт у «Замовлення»']],
    kits: [[]],
    past: []
  };
}

test('calendar validation includes month and leap boundaries', () => {
  assert.equal(core.day('2026-12-01').serial, serial + 1);
  assert.equal(core.day('2026-12-01').title, 'Товарна продукція 12.26');
  assert.equal(core.day('2028-02-29').tab, '29.02');
  assert.throws(() => core.day('2026-02-29'), { code: 'INVALID_DATE' });
});

test('both shifts are aggregated by exact final operation and date', () => {
  const result = core.calculate(input());
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].section, 1);
  assert.equal(result.quantity, 5);
  assert.equal(result.uah, 100);
  assert.equal(result.issues.length, 0);
});

test('an operation lookup error on a row with no order does not block production', () => {
  const data = input();
  const auxiliary = task('Допоміжна робота', '#N/A', 30);
  auxiliary[6] = '';
  data.tasks.push(auxiliary);
  assert.equal(core.calculate(data).quantity, 5);
  assert.equal(core.calculate(data).issues.length, 0);
  auxiliary[4] = 'Ш';
  assert.equal(core.calculate(data).issues[0].code, 'TASK_IDENTITY');
  auxiliary[4] = '#N/A';
  auxiliary[6] = 42;
  assert.equal(core.calculate(data).issues[0].code, 'TASK_IDENTITY');
});

test('preliminary uses only first shift for the report date and preserves older kit facts', () => {
  const data = kitInput();
  data.tasks.push(task('A', 'Ш', 4, 2, serial - 1));
  data.preliminary = true;
  assert.equal(core.calculate(data).quantity, 3);
  data.tasks.push(task('B', 'Ш', 2, 1));
  const result = core.calculate(data);
  assert.equal(result.rows.find(row => row.product === 'Комплект').quantity, 2);
  assert.equal(result.quantity, 5);
});

test('skip only explicit вд and block unconfirmed press units', () => {
  const data = input();
  data.orders[2][28] = '';
  assert.equal(core.calculate(data).issues[0].code, 'FINAL_OPERATION');
  data.orders[2] = order('Деталь', '', ['П', 'вд', 'вд']);
  data.tasks.push(task('Деталь', 'П', 4));
  assert.equal(core.calculate(data).issues[0].code, 'PRESS_UNITS_UNCONFIRMED');
  data.pressInPieces = [[42, 'Деталь']];
  assert.equal(core.calculate(data).quantity, 4);
});

test('refuse changed source headers and ambiguous prices', () => {
  const data = input();
  data.prices.push([client, 'Деталь', 21]);
  assert.equal(core.calculate(data).issues[0].code, 'PRICE_LOOKUP');
  data.tasks[0][15] = 'план';
  assert.throws(() => core.calculate(data), { code: 'SCHEMA_CHANGED' });
});

test('approved client overrides general price lookup for exactly one pair', () => {
  const data = input();
  data.matches.push([42, 'Деталь', 'Інший клієнт', client]);
  data.prices.push(['Інший клієнт', 'Деталь', 25]);
  assert.equal(core.calculate(data).uah, 125);
  data.matches[1][3] = 'Застарілий клієнт';
  assert.equal(core.calculate(data).issues[0].code, 'STALE_APPROVAL');
});

function kitInput() {
  const data = input();
  data.orders.push(order('A', 'к'), order('B', 'К'));
  data.tasks.push(task('A', 'Ш', 12, 1, serial - 1), task('B', 'Ш', 5, 1, serial - 1), task('B', 'Ш', 5, 2));
  data.kits.push(['Комплект'], ['', 'A', 2], ['', 'B', 1]);
  data.prices.push([client, 'Комплект', 100]);
  data.kitHistory = { 42: { month: date.month, booked: { Комплект: 2 } } };
  data.past.push({ order: '42', product: 'Комплект', quantity: 3 });
  return data;
}

test('marked parts accumulate across days and only net-new kits count', () => {
  const result = core.calculate(kitInput());
  assert.equal(result.issues.length, 0);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows.find(row => row.product === 'Комплект').quantity, 1);
  assert.equal(result.rows.some(row => ['A', 'B'].includes(row.product)), false);
});

test('shared parts, unconfirmed opening balances and later bookings block kits', () => {
  const data = kitInput();
  data.kitHistory = {};
  assert.equal(core.calculate(data).issues[0].code, 'KIT_HISTORY');
  data.kits.push(['Другий комплект'], ['', 'B', 1]);
  assert.equal(core.calculate(data).issues[0].code, 'KIT_ALLOCATION');
  const later = kitInput();
  later.laterKits = new Set(['42']);
  assert.equal(core.calculate(later).issues[0].code, 'KIT_HISTORY');
});

const logHeader = ['Дата звіту', '№ замовлення', 'Виріб (ГКД)', 'Тип невідповідності', 'Опис і пропозиція',
  'К-сть, шт.', 'Етап', 'Статус', 'Коментар оператора', 'Виявлено', 'Остання перевірка', 'Ключ', 'Джерело'];
const templateName = 'шаблон аркуша звіту';
const config = { sourceId: 'source', folderId: 'folder', apply: true, reportIds: { '2026-11': 'nov' } };
const copy = value => structuredClone(value);
const formulaGrid = () => Array.from({ length: 44 }, (_, index) =>
  cells({ 2: '=client' + index, 5: '=price', 6: '=uah', 7: '=eur', 8: '=eurTotal',
    ...([24, 41].includes(index) ? { 4: '=subtotal' } : {}) }));

function fake(data = input()) {
  const state = { dated: null, marker: null, calls: [], log: [logHeader], formulaError: false };
  const template = formulaGrid();
  const asValues = grid => {
    if (!grid) throw Error('not found');
    const values = Array.from({ length: 44 }, () => []);
    values[1][4] = grid[1][4];
    const totals = [0, 0];
    for (const number of [...Array.from({ length: 20 }, (_, index) => index + 5), ...Array.from({ length: 10 }, (_, index) => index + 32)]) {
      const row = grid[number - 1];
      if (!row[1]) continue;
      values[number - 1] = cells({ 1: row[1], 2: client, 3: row[3], 4: row[4], 5: 20, 6: row[4] * 20, 7: 2, 8: row[4] * 2 });
      totals[number < 30 ? 0 : 1] += row[4];
    }
    for (const [index, number] of [25, 42].entries()) {
      values[number - 1][4] = totals[index] * 20;
      values[number - 1][7] = totals[index] * 2;
    }
    values[43][5] = state.formulaError ? '#REF!' : (totals[0] + totals[1]) * 20;
    return values;
  };
  const io = {
    findMonth: () => 'nov',
    today: () => '2026-12-01',
    metadata: () => ({
      sheets: ['ціни', 'Комплекти', templateName, '28.11', 'LOG', 'AI_КЛІЄНТИ_ЗАМОВЛЕНЬ', 'AI_ПОГОДЖЕНІ_ВІДПОВІДНОСТІ']
        .map((title, index) => ({ title, index, sheetId: index, gridProperties: { rowCount: 1500 } }))
        .concat(state.dated ? [{ title: '30.11', sheetId: 20, index: 4 }] : []),
      markers: state.marker ? [state.marker] : []
    }),
    log: () => {},
    pause: () => {},
    hash: JSON.stringify,
    newSheetId: () => 20,
    read: (id, ranges, mode) => ranges.map(range => {
      if (id === 'source') return range.includes('Завдання') ? data.tasks : data.orders;
      const tab = range.split("'")[1];
      if (tab === templateName) return copy(template);
      if (tab === '30.11') return mode === 'FORMULA' ? copy(state.dated) : asValues(state.dated);
      if (tab === 'ціни') return data.prices;
      if (tab === 'Комплекти') return data.kits;
      if (tab === 'LOG') return state.log;
      if (tab === 'AI_КЛІЄНТИ_ЗАМОВЛЕНЬ') return [['Номер замовлення (ГКД)', 'Клієнт із ГКД'], [42, client]];
      return data.matches;
    }),
    write: (_id, changes) => {
      state.calls.push(changes);
      for (const change of changes) {
        if (change.duplicateSheet) state.dated = copy(template);
        if (change.createDeveloperMetadata) state.marker = { ...change.createDeveloperMetadata.developerMetadata, metadataId: 77 };
        if (change.updateDeveloperMetadata) state.marker.metadataValue = change.updateDeveloperMetadata.developerMetadata.metadataValue;
        if (change.updateCells) {
          const { start, rows } = change.updateCells;
          const { numberValue, stringValue } = rows[0].values[0].userEnteredValue || {};
          state.dated[start.rowIndex][start.columnIndex] = numberValue ?? stringValue ?? '';
        }
        if (change.appendCells) state.log.push(...change.appendCells.rows.map(row => row.values.map(value =>
          value.userEnteredValue?.stringValue ?? value.userEnteredValue?.numberValue ?? '')));
      }
    }
  };
  return { state, io };
}

test('missing or unapproved month stops before spreadsheet access', () => {
  const io = { findMonth: () => undefined, metadata: () => assert.fail('spreadsheet accessed') };
  assert.throws(() => report.run(core.day('2026-12-01'), config, io), { code: 'MONTH_MISSING' });
  io.findMonth = () => 'unexpected-copy';
  assert.throws(() => report.run(date, config, io), { code: 'MONTH_NOT_APPROVED' });
});

test('preview plans without writes and creation goes after the previous date', () => {
  const { state, io } = fake();
  assert.equal(report.run(date, { ...config, apply: false }, io).status, 'PREVIEW');
  assert.equal(state.calls.length, 0);
  assert.equal(report.run(date, config, io).status, 'VERIFIED');
  assert.equal(state.calls[0][0].duplicateSheet.insertSheetIndex, 4);
  assert.deepEqual(Array.from(state.calls[0].filter(change => change.updateCells), change => change.updateCells.start.columnIndex), [4, 1, 3, 4]);
});

test('retry after a lost write response reads back and does not duplicate', () => {
  const { state, io } = fake();
  const write = io.write;
  io.write = (...args) => {
    write(...args);
    throw Error('503 service unavailable');
  };
  const result = attempts(() => report.run(date, config, io), () => {}, () => {});
  assert.equal(result.status, 'VERIFIED');
  assert.equal(state.calls.length, 1);
  assert.equal(result.changed, false);
});

test('only a module-owned snapshot may be replaced after a recomputation', () => {
  const data = input();
  const { state, io } = fake(data);
  report.run(date, config, io);
  data.tasks.push(task('Деталь', 'Ш', 1, 2));
  assert.equal(report.run(date, config, io).quantity, 6);
  state.dated[31][4] = 99;
  assert.equal(report.run(date, config, io).code, 'REPORT_MANUAL_EDIT');
  assert.equal(state.dated[31][4], 99);
  assert.equal(state.calls.at(-1)[0].appendCells.sheetId, 4);
});

test('final promotes a preliminary sheet and a late preliminary run leaves it intact', () => {
  const { state, io } = fake();
  assert.equal(report.run(date, { ...config, preliminary: true }, io).quantity, 3);
  assert.match(state.marker.metadataValue, /^preliminary:/);
  assert.equal(report.run(date, config, io).quantity, 5);
  assert.equal(state.dated[31][4], 5);
  assert.equal(state.calls.length, 2);
  assert.equal(report.run(date, { ...config, preliminary: true }, io).status, 'FINAL_ALREADY_PRESENT');
  assert.equal(state.calls.length, 2);
});

test('final adopts a manually restored sheet only if it exactly verifies as first shift', () => {
  const { state, io } = fake();
  report.run(date, { ...config, preliminary: true }, io);
  state.marker = null;
  assert.equal(report.run(date, config, io).quantity, 5);
  assert.equal(state.calls.at(-1).some(request => request.duplicateSheet), false);
  assert.equal(state.calls.at(-1).some(request => request.createDeveloperMetadata), true);

  const edited = fake();
  report.run(date, { ...config, preliminary: true }, edited.io);
  edited.state.marker = null;
  edited.state.dated[31][4] = 4;
  assert.equal(report.run(date, config, edited.io).status, 'BLOCKED');
  assert.equal(edited.state.dated[31][4], 4);
});

test('preliminary refuses to alter an existing external report containing both shifts', () => {
  const { state, io } = fake();
  report.run(date, config, io);
  state.marker = null;
  assert.equal(report.run(date, { ...config, preliminary: true }, io).code, 'REPORT_LEGACY_CONFLICT');
  assert.equal(state.dated[31][4], 5);
});

test('verification errors block success and append one incident without touching operator fields', () => {
  const { state, io } = fake();
  state.formulaError = true;
  assert.equal(report.run(date, config, io).code, 'VERIFY_FAILED');
  state.log[1][7] = 'У роботі';
  state.log[1][8] = 'Перевіряю';
  assert.equal(report.run(date, config, io).status, 'BLOCKED');
  assert.equal(state.log.length, 2);
  assert.equal(state.log[1][7], 'У роботі');
  assert.equal(state.log[1][8], 'Перевіряю');
});

test('missing source date needs explicit no-work confirmation', () => {
  const data = input();
  data.tasks.splice(1);
  const { state, io } = fake(data);
  assert.equal(report.run(date, config, io).code, 'SOURCE_DATE_MISSING');
  assert.equal(report.run(date, { ...config, closedDates: [date.iso] }, io).status, 'NO_OUTPUT');
  assert.equal(state.dated, null);
});

test('the runtime refuses a missing month, alerts once and releases the lock on retries', () => {
  const settings = new Map([
    ['COMMODITY_CONFIG', JSON.stringify({ ...config, mode: 'apply', adminEmail: 'admin@example.invalid' })],
    ['COMMODITY_MANUAL_DATE', '2026-12-01']
  ]);
  const messages = [];
  const searches = [];
  let releases = 0;
  Object.assign(context, {
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => settings.get(key), setProperty: (key, value) => settings.set(key, value)
    }) },
    Utilities: { getUuid: () => 'run', formatDate: () => '2026-12-02', sleep: () => assert.fail('permanent error retried') },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => releases++ }) },
    Drive: { Files: { list: query => { searches.push(query.q); return { files: [] }; } } },
    MailApp: { sendEmail: (...message) => messages.push(message) }
  });
  const run = vm.runInContext('commodityManualFinal', context);
  assert.throws(run, { code: 'MONTH_MISSING' });
  assert.throws(run, { code: 'MONTH_MISSING' });
  assert.equal(searches.length, 2);
  assert.match(searches[0], /Товарна продукція 12\.26/);
  assert.equal(messages.length, 1);
  assert.match(messages[0][2], /MONTH_MISSING/);
  assert.equal(releases, 2);
});

function monthFixture() {
  const newDate = core.day('2026-12-01');
  const input = {
    sheets: ['ціни', 'Комплекти', 'Модель базова', templateName, 'LOG', 'AI_КЛІЄНТИ_ЗАМОВЛЕНЬ',
      'AI_ПОГОДЖЕНІ_ВІДПОВІДНОСТІ', '30.11', 'тест 30.11']
      .map((title, index) => ({ title, sheetId: index, hidden: index === 5 || index === 6, gridProperties: { rowCount: 1000 } })),
    history: [['Рішення оператора']],
    formulas: [['=B5*C5']]
  };
  const state = { previous: copy(input), draft: null, writes: [], files: new Map(), copies: 0 };
  state.files.set(date.title, { id: 'nov', name: date.title });
  const io = {
    hash: JSON.stringify,
    findFile: (_folder, name) => state.files.get(name),
    metadata: id => ({ sheets: (id === 'nov' ? state.previous : state.draft).sheets }),
    read: (id, ranges) => ranges.map(range => {
      const data = id === 'nov' ? state.previous : state.draft;
      if (range === "'LOG'!A1:M1") return [logHeader];
      if (range === "'LOG'!A2:M") return data.history;
      return data.formulas;
    }),
    copyFile: (source, _folder, name, appProperties) => {
      assert.equal(source, 'nov');
      state.copies++;
      const file = { id: 'dec', name, appProperties };
      state.draft = copy(state.previous);
      state.files.set(name, file);
      return file;
    },
    publishFile: (id, name, appProperties) => {
      assert.equal(id, 'dec');
      state.files.delete(name + ' — підготовка Apps Script');
      state.files.set(name, { id, name, appProperties });
    },
    write: (id, requests) => {
      assert.equal(id, 'dec');
      state.writes.push(requests);
      for (const request of requests) {
        if (request.deleteSheet) state.draft.sheets = state.draft.sheets.filter(sheet => sheet.sheetId !== request.deleteSheet.sheetId);
        if (request.repeatCell) state.draft.history = [];
      }
    }
  };
  return { state, io, newDate };
}

test('new month is copied, cleaned, verified and published once', () => {
  const { state, io, newDate } = monthFixture();
  assert.equal(month.prepare(newDate, { ...config, apply: false }, io).status, 'MONTH_PREVIEW');
  assert.equal(state.copies, 0);
  assert.equal(month.prepare(newDate, config, io).status, 'MONTH_CREATED');
  assert.equal(state.draft.sheets.length, 7);
  assert.equal(state.draft.sheets.filter(sheet => sheet.hidden).length, 2);
  assert.deepEqual(state.draft.history, []);
  assert.deepEqual(state.previous.history, [['Рішення оператора']]);
  assert.equal(state.previous.sheets.length, 9);
  state.draft.history.push(['Новий запис']);
  assert.equal(month.prepare(newDate, config, io).status, 'MONTH_EXISTS');
  assert.equal(state.copies, 1);
  assert.equal(state.writes.length, 1);
  assert.equal(state.draft.history.length, 1);
});

test('an interrupted cleanup resumes the same staging copy', () => {
  const { state, io, newDate } = monthFixture();
  const write = io.write;
  io.write = (...args) => {
    write(...args);
    throw Error('503 after write');
  };
  assert.equal(attempts(() => month.prepare(newDate, config, io), () => {}, () => {}).status, 'MONTH_CREATED');
  assert.equal(state.copies, 1);
  assert.equal(state.writes.length, 1);
});

test('unapproved monthly files and foreign staging copies fail closed', () => {
  const { state, io, newDate } = monthFixture();
  const stagingName = newDate.title + ' — підготовка Apps Script';
  state.files.set(stagingName, { id: 'foreign', name: stagingName });
  assert.throws(() => month.prepare(newDate, config, io), { code: 'MONTH_STAGING_CONFLICT' });
  state.files.set(newDate.title, { id: 'unapproved', name: newDate.title });
  assert.throws(() => month.prepare(newDate, config, io), { code: 'MONTH_NOT_APPROVED' });
  assert.equal(state.writes.length, 0);
});

test('a changed formula in the copy prevents publication', () => {
  const { state, io, newDate } = monthFixture();
  const write = io.write;
  io.write = (...args) => {
    write(...args);
    state.draft.formulas = [['=#REF!']];
  };
  assert.throws(() => month.prepare(newDate, config, io), { code: 'MONTH_VERIFY_FAILED' });
  assert.equal(state.files.has(newDate.title), false);
});

test('a canonical file created by another author during preparation prevents rename', () => {
  const { state, io, newDate } = monthFixture();
  const write = io.write;
  io.write = (...args) => {
    write(...args);
    state.files.set(newDate.title, { id: 'other', name: newDate.title });
  };
  assert.throws(() => month.prepare(newDate, config, io), { code: 'MONTH_PUBLISH_CONFLICT' });
  assert.equal(state.files.get(newDate.title).id, 'other');
});

test('on January 1 the daily runner still tries December after preparation fails', () => {
  const queries = [];
  Object.assign(context, {
    PropertiesService: { getScriptProperties: () => ({
      getProperty: () => JSON.stringify({ ...config, mode: 'preview' })
    }) },
    Utilities: { getUuid: () => 'run', formatDate: () => '2027-01-01' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Drive: { Files: { list: query => { queries.push(query.q); return { files: [] }; } } }
  });
  assert.throws(vm.runInContext('commodityDailyFinal', context), { code: 'MONTH_MISSING' });
  assert.deepEqual(queries.map(query => query.match(/Товарна продукція (\d\d\.\d\d)/)[1]), ['01.27', '12.26', '12.26']);
});

test('scheduled window starts at the agreed Kyiv times', () => {
  const phase = vm.runInContext('commoditySchedulePhase_', context);
  assert.equal(phase(829), null);
  assert.equal(phase(830), 'final');
  assert.equal(phase(1759), 'final');
  assert.equal(phase(1800), 'preliminary');
  assert.equal(phase(2359), 'preliminary');
  assert.equal(phase(0), null);
});

test('schedule stays off before cutover and repeats only until a run is verified', () => {
  const settings = new Map();
  let day = '2026-12-01';
  let executions = 0;
  Object.assign(context, {
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => settings.get(key), setProperty: (key, value) => settings.set(key, value)
    }) },
    Utilities: { formatDate: (_date, _zone, format) => format === 'HHmm' ? '1800' : day },
    LockService: { getUserLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    commodityDailyPreliminary: () => {
      executions++;
      if (executions === 1) throw Error('interrupted');
      return { status: 'VERIFIED' };
    }
  });
  const scheduled = vm.runInContext('commodityScheduledTick', context);
  scheduled();
  assert.equal(executions, 0);
  settings.set('COMMODITY_CUTOVER_ARMED', 'true');
  assert.throws(scheduled, /interrupted/);
  assert.equal(scheduled().status, 'VERIFIED');
  scheduled();
  assert.equal(executions, 2);
  day = '2026-12-02';
  assert.equal(scheduled().status, 'VERIFIED');
  assert.equal(executions, 3);
});
