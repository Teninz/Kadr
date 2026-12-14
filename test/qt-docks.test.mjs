import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {usesDockApi,parseDocks} from '../desktop/qt-docks.mjs';

test('route both dock registration APIs including names across chunk boundaries',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kadr-qt-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'fixture');
  for(const name of ['obs_frontend_add_dock_by_id','obs_frontend_add_custom_qdock']) {
    await writeFile(file,Buffer.concat([Buffer.alloc(65529),Buffer.from(name)]));
    assert.equal(await usesDockApi(file),true);
  }
  await writeFile(file,'obs_frontend_open_source_properties');
  assert.equal(await usesDockApi(file),false);
});

test('Qt discovery exposes only registered dock IDs and labels',()=>{
  assert.equal(parseDocks('teleprompter diagnostic'),undefined);
  assert.deepEqual(parseDocks('KADR_DOCK [{"id":"dock","label":"Суфлёр","data":"test"}]'),[{id:'dock',label:'Суфлёр'}]);
  for(const data of ['[]','null','[{}]','[{"id":"","label":"x"}]','[{"id":"id","label":false}]','{'])
    assert.throws(()=>parseDocks('KADR_DOCK '+data));
});
