import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkUpdate,movePackage,removedPackage,activateRevision,inspectBinary,frontendImports} from '../desktop/extension-packages.mjs';
import {changeGroup,readGroups,readBoards} from '../ui/plugin-commands.js';
import {copyScene} from '../ui/scene-stages.js';
import {hasDock,toggleCommandDock,readDockLayout} from '../ui/dock-tree.js';

async function temp(t){
  const root=await mkdtemp(join(tmpdir(),'kadr-ext-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('updates retain stable package ID, configuration and reversible removal',async t=>{
  const root=await temp(t);
  const old={id:'a'.repeat(64),dll:'demo.dll',filters:[{id:'one'}],title:'old'};
  const folder=join(root,old.id);
  const staging=join(root,'import');
  await mkdir(join(folder,'config'),{recursive:true});
  await writeFile(join(folder,'config','settings'),'kept');
  await writeFile(join(folder,'plugin.json'),JSON.stringify(old));
  await mkdir(join(staging,'package'),{recursive:true});
  const dll=join(staging,'package','demo.dll');
  await writeFile(dll,'new');
  const next={...old,id:'b'.repeat(64),dll,data:join(staging,'config'),title:'new'};
  assert.throws(()=>checkUpdate(old,{...next,filters:[]}));
  assert.throws(()=>checkUpdate(old,{...next,dll:'other.dll'}));
  const active=await activateRevision(root,old,next,staging);
  assert.equal(active.id,old.id);
  assert.equal(active.revision,next.id);
  assert.equal(await readFile(active.dll,'utf8'),'new');
  assert.equal(active.data,join(folder,'config'));
  await movePackage(root,old.id);
  assert.equal((await removedPackage(root,old.id)).title,'new');
  await movePackage(root,old.id,true);
  assert.equal(await readFile(join(folder,'config','settings'),'utf8'),'kept');
  assert.deepEqual(JSON.parse(await readFile(join(folder,'plugin.json'))),active);
  await assert.rejects(movePackage(root,'../test'));
});

test('static preflight rejects non-DLL and malformed import tables',async t=>{
  const root=await temp(t);
  const file=join(root,'bad.dll');
  await writeFile(file,Buffer.alloc(64));
  await assert.rejects(inspectBinary(file),/x64/);
  assert.throws(()=>frontendImports(Buffer.alloc(1024)));
});

test('PE import check ignores diagnostic text, detects missing frontend API',()=>{
  const dll=Buffer.alloc(2048);
  dll.writeUInt32LE(64,60);
  dll.writeUInt16LE(1,70);
  dll.writeUInt16LE(240,84);
  dll.writeUInt32LE(512,88+120);
  dll.writeUInt32LE(512,328+12);
  dll.writeUInt32LE(1536,328+16);
  dll.writeUInt32LE(512,328+20);
  dll.writeUInt32LE(640,512);
  dll.writeUInt32LE(600,524);
  dll.write('obs-frontend-api.dll',600);
  dll.writeUInt32LE(750,640);
  dll.write('obs_frontend_get_current_scene',752);
  dll.write('obs_frontend_streaming_start',920);
  assert.deepEqual(frontendImports(dll),['obs_frontend_get_current_scene']);
});

test('groups keep independent decks, restore on switch and remap saved buttons on copy',()=>{
  const scene={pluginBoards:readBoards({pad1:['source:one']}),pluginGroups:readGroups({name:'one'}),
    sources:[{id:'one',visible:true}],outputs:[],presets:[],stages:[]};
  changeGroup(scene,'duplicate','two');
  scene.pluginBoards.pad1.length=0;
  assert.equal(changeGroup(scene,'new','one'),false);
  const copy=copyScene(scene,'copy');
  changeGroup(copy,'select','one');
  assert.deepEqual(copy.pluginBoards.pad1,['source:'+copy.sources[0].id]);
  changeGroup(scene,'delete');
  assert.deepEqual(scene.pluginBoards.pad1,['source:one']);
  assert.equal(scene.sources[0].visible,true);
  assert.equal(changeGroup(scene,'delete'),false);
});

test('Qt workspace position survives hide and restore',()=>{
  const visible=toggleCommandDock(readDockLayout(),'qt',true);
  assert.ok(hasDock(visible.tree,'qt'));
  const hidden=toggleCommandDock(visible,'qt',false);
  assert.ok(!hasDock(hidden.tree,'qt'));
  assert.deepEqual(toggleCommandDock(readDockLayout(hidden),'qt',true).tree,visible.tree);
});
