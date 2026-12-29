import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { method, readEts, uiFixture } from './helpers/arkui-vm.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkdo-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'app_logs'));
  for (const file of ['arkdo.log', 'arkdo.1.log', 'arkdo.9.log', 'arkdo-log-export.txt']) {
    fs.writeFileSync(path.join(dir, 'app_logs', file), '[ArkDO][Network] OLD_PRIVATE_BODY\n');
  }
  const messages = [];
  const log = (...args) => messages.push(args.join(' '));
  const f = uiFixture({
    console: { info: log, warn: log, error: log }, hilog: { info: log, error: log },
    setTimeout: () => 0, clearTimeout() {},
    preferences: { getPreferencesSync: () => ({getSync: () => true, putSync() {}, flush() {}}) },
    fs: {
      OpenMode: { CREATE: fs.constants.O_CREAT, READ_WRITE: fs.constants.O_RDWR, APPEND: fs.constants.O_APPEND,
        TRUNC: fs.constants.O_TRUNC, READ_ONLY: fs.constants.O_RDONLY },
      openSync: (p, flags) => ({fd: fs.openSync(p,flags)}), closeSync: file => fs.closeSync(file.fd),
      statSync: key => typeof key === 'number' ? fs.fstatSync(key) : fs.statSync(key),
      writeSync: (fd,data) => fs.writeSync(fd,typeof data === 'string' ? data : Buffer.from(data)),
      readSync: (fd,buffer,o) => fs.readSync(fd,Buffer.from(buffer),0,o.length,o.offset),
      accessSync: fs.existsSync, mkdirSync: fs.mkdirSync, unlinkSync: fs.unlinkSync, renameSync: fs.renameSync,
      readTextSync: p => fs.readFileSync(p,'utf8')
    }
  });
  f.load('services/logging/FileLogger');
  f.load('services/logging/Log');
  const logger = f.run('FileLogger');
  logger.init({filesDir: dir});
  return {f, logger, output:f.run('Log'), messages, dir};
}

test('previous verbose preference and private files do not enable logging or reappear after upgrade', t => {
  const {logger,output,dir} = fixture(t);
  assert.equal(logger.isEnabled(),false);
  output.i('[ArkDO][Network] GET response status=403');
  assert.equal(logger.getTotalSizeBytes(),0);
  assert.equal(logger.tailLines(10).length,0);
  assert.equal(logger.exportToFile(),'');
  logger.clear();
  assert.equal(fs.readdirSync(path.join(dir,'app_logs')).filter(f=>f.startsWith('arkdo')).length,0);
});

test('only diagnostic summaries reach the console, buffered tail and exported file, even for malformed input', t => {
  const {logger,output,messages} = fixture(t);
  logger.setEnabled(true);
  output.i('[ArkDO][Network] GET response status=422');
  output.i('[ArkDO][Network][Body] OLD_PRIVATE_BODY');
  output.e('[ArkDO][LoginPage] load error url=https://test/?q=SEARCH_SECRET info=ERROR_SECRET');
  output.w('unexpected text\nAuthorization: SESSION_SECRET');
  output.i('[ArkDO][Network] GET response status=200\nPRIVATE_TEXT');
  output.i('[ArkDO][Network] POST start fileName=PRIVATE_NAME');
  const tail = logger.tailLines(20).join('\n');
  logger.setEnabled(false);
  output.i('[ArkDO][Network] GET response status=502');
  const text = fs.readFileSync(logger.exportToFile(),'utf8');
  for (const sink of [tail,text,messages.join('\n')]) {
    assert.match(sink,/status=422/);
    assert.doesNotMatch(sink,/PRIVATE|SECRET|Authorization|https:|fileName|\[Body\]/);
  }
  assert.doesNotMatch(text,/status=502/);
  logger.clear();
  assert.equal(logger.exportToFile(),'');
});

test('cancelling export never generates a file or opens the system share dialog', () => {
  const source=readEts('views/pages/DiagnosticsSettingsPage');
  const actions=[];
  const f=uiFixture({DialogAlignment:{Center:1},FileLogger:{getTotalSizeBytes:()=>1024,
    exportToFile(){actions.push('export');return 'report.txt';}},DownloadService:{openWithSystem(){actions.push('share');}}});
  const page=f.run(`new (class {${method(source,'confirmExportLog')}\n${method(source,'exportLog')}})()`);
  let dialog;
  page.refreshLogSize=()=>{};
  page.getUIContext=()=>({showAlertDialog(d){dialog=d;},getHostContext:()=>({})});
  page.confirmExportLog();
  dialog.primaryButton.action();
  assert.deepEqual(actions,[]);
  page.confirmExportLog();
  dialog.secondaryButton.action();
  assert.deepEqual(actions,['export','share']);
});
