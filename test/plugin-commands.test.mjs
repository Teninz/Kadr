import test from 'node:test';
import assert from 'node:assert/strict';
import { arrange, controlsFor, pluginActions, readBoards, readLabels, sourceCommands, switchPlan } from '../ui/plugin-commands.js';
import { copyScene } from '../ui/scene-stages.js';
import { readObsStack } from '../ui/source-config.js';
import { hasDock, placeDock, readDockLayout, toggleCommandDock } from '../ui/dock-tree.js';

test('move and copy controls without duplication or loss on a full deck',()=>{
  const boards=readBoards({pad1:['source:a','source:b','source:b',false],pad2:null});
  assert.deepEqual(boards,{pad1:['source:a','source:b'],pad2:[]});
  arrange(boards,'source:b','pad1','pad1','source:a');
  arrange(boards,'source:b','pad1','pad2',null,true);
  assert.deepEqual(boards.pad1,['source:b','source:a']);
  arrange(boards,'source:b','pad1','pad2');
  assert.deepEqual(boards,{pad1:['source:a'],pad2:['source:b']});
  boards.pad2=Array.from({length:128},(_,i)=>'source:'+i);
  assert.equal(arrange(boards,'source:a','pad1','pad2'),false);
  assert.deepEqual(boards.pad1,['source:a']);
});

test('solo leaves shared controls on and ignores connections, commands and unassigned filters',()=>{
  const boards=readBoards({pad1:['a','shared','connect'],pad2:['b','shared','command','missing']});
  const controls=new Map(['a','b','shared','other'].map(id=>[id,{id,state:id!=='a',set(){}}]));
  controls.set('connect',{state:true});
  controls.set('command',{run:assert.fail});
  const plan=mode=>switchPlan(boards,'pad1',controls,mode).map(c=>[c.item.id,c.enabled]);
  assert.deepEqual(plan('solo'),[['a',true],['b',false]]);
  assert.deepEqual(plan('off'),[['shared',false]]);
  assert.deepEqual(plan('on'),[['a',true]]);
  boards.pad1=['command'];
  assert.deepEqual(plan('solo'),[]);
});

test('duplicate legacy filters keep unique identity after reordering and persistence',()=>{
  const filter={plugin:'obs-filters',id:'color_filter_v2',enabled:true};
  const source={id:'a',obsVideo:readObsStack([filter,filter])};
  const [first,second]=controlsFor([source],new Map());
  assert.notEqual(first.id,second.id);
  const old=source.obsVideo=readObsStack(source.obsVideo.reverse());
  first.set(false);
  assert.notEqual(source.obsVideo,old);
  assert.deepEqual(old.map(x=>x.enabled),[true,true]);
  assert.deepEqual(source.obsVideo.map(x=>x.enabled),[true,false]);
  assert.deepEqual(controlsFor([source],new Map()).map(x=>x.id),[second.id,first.id]);
});

test('source commands honor group state, visibility, URL and busy flags, and isolate results',async()=>{
  const base={name:'play',kind:8,visible:true,enabled:true};
  const properties=[{...base,kind:12,name:'group',style:2,children:[
    base,{...base,name:'url',style:1},{...base,name:'hidden',visible:false},
    {...base,kind:4,style:3,name:'play_result',label:'OK'}]}];
  const obsCommands=sourceCommands({properties});
  assert.equal(obsCommands.length,1);
  assert.equal(obsCommands[0].enabled,false);
  const calls=[];
  const one={obsCommands,async obsRequest(req){calls.push(req);return {properties};}};
  const two={...one};
  const [action]=pluginActions({id:'a'},one);
  await action.run();
  assert.equal(calls.length,0);
  one.obsCommands=sourceCommands({properties,values:{group:true}});
  const [result]=await Promise.all([action.run(),action.run()]);
  assert.deepEqual(calls,[{kind:'button',name:'play'}]);
  assert.equal(result,'OK');
  assert.deepEqual(one.lastAction,{id:'plugin-button:a:play',note:'OK'});
  assert.equal(two.lastAction,undefined);
});

test('scene copies remap labels, button and filter IDs and preserve global sound IDs',()=>{
  const pluginBoards=readBoards({pad1:['plugin-button:one:foo:bar','video:one:x','audio:default:y']});
  const pluginLabels=readLabels({'video:one:x':' Dim ',bad:'Other','audio:default:y':true});
  const copy=copyScene({sources:[{id:'one'}],outputs:[],presets:[],stages:[],pluginBoards,pluginLabels},'new');
  const id=copy.sources[0].id;
  assert.notEqual(id,'one');
  assert.deepEqual(copy.pluginBoards.pad1,['plugin-button:'+id+':foo:bar','video:'+id+':x','audio:default:y']);
  assert.deepEqual(copy.pluginLabels,{['video:'+id+':x']:'Dim'});
  assert.deepEqual(pluginLabels,{'video:one:x':'Dim'});
});

test('command docks can be moved, hidden, saved and restored',()=>{
  let layout=readDockLayout();
  for(const id of ['commands','pad1','pad2']) layout=toggleCommandDock(layout,id,true);
  layout.tree=placeDock(layout.tree,'pad1','sources','left');
  const persisted=readDockLayout(JSON.parse(JSON.stringify(layout)));
  const hidden=toggleCommandDock(persisted,'pad1',false);
  assert.equal(hasDock(hidden.tree,'pad1'),false);
  assert.equal(hasDock(hidden.tree,'pad2'),true);
  assert.deepEqual(toggleCommandDock(readDockLayout(hidden),'pad1',true).tree,persisted.tree);
});
