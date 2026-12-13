import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findProfiles,parseBasic} from '../desktop/import-profiles.mjs';
import {importPlan,applyImport} from '../ui/profile-import.js';
import {projectDocks,readDockLayout,placeDock} from '../ui/dock-tree.js';

const basic='\uFEFF[Video]\nBaseCX=1920\nBaseCY=1080\nOutputCX=1280\nOutputCY=720\nFPSType=0\nFPSCommon=60\n[Audio]\nSampleRate=48000\nChannelSetup=Mono\n[Auth]\nToken=SECRET\n[SimpleOutput]\nStreamEncoder=nvenc\nRecEncoder=nvenc\nRecFormat2=hybrid_mp4\nVBitrate=6000\nABitrate=160\nRecRBTime=20\nFilePath=SECRET';
test('OBS and Streamlabs discovery returns only allowed fields and leaves live settings opt-in', async t=>{
  const root=await mkdtemp(join(tmpdir(),'kadr-import-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for(const path of ['obs-studio/basic/profiles/Video','slobs-client']) {
    await mkdir(join(root,path),{recursive:true});
    await writeFile(join(root,path,'basic.ini'),basic.replaceAll('\n','\r\n'));
    await writeFile(join(root,path,'service.json'),'{"key":"SECRET"}');
  }
  const profiles=await findProfiles(root);
  assert.equal(profiles.length,2);
  assert.match(profiles[1].label,/Streamlabs/);
  assert.ok(!JSON.stringify(profiles).includes('SECRET'));
  const {groups}=importPlan(profiles[1],'twitch');
  const video={}, output={directory:'local',encoder:'auto',rateControl:'vbr'},live={bitrate:3000,auth:'account'};
  applyImport(groups,video,output,live);
  assert.deepEqual(video,{width:1920,height:1080,outputWidth:1280,outputHeight:720,fps:60,fpsMode:'preset'});
  assert.equal(output.encoder,'h264_nvenc');assert.equal(output.directory,'local');
  assert.equal(output.replaySeconds,20);assert.equal(output.channels,1);
  assert.deepEqual(live,{bitrate:3000,auth:'account'});
  groups.find(g=>g.key==='live').selected=true;
  applyImport(groups,video,output,live);
  assert.equal(live.bitrate,6000);assert.equal(live.auth,'account');
});
test('advanced profile respects fractional FPS, quality, and destination limits',()=>{
  const result=parseBasic('[Output]\nMode=Advanced\n[Video]\nFPSType=2\nFPSNum=60000\nFPSDen=1001\nBaseCX=33\nBaseCY=44\n[AdvOut]\nRecEncoder=obs_nvenc_hevc_tex\nRecFormat=mkv\nEncoder=obs_x264');
  result.stream={bitrate:12000};
  result.record={rate_control:'CQP',cqp:21};
  const {groups,skipped}=importPlan(result,'twitch');
  const output={},video={},live={bitrate:4500};
  applyImport(groups.map(g=>({...g,selected:true})),video,output,live);
  assert.equal(live.bitrate,4500);
  assert.equal(live.encoder,'libx264');
  assert.equal(output.encoder,'hevc_nvenc');
  assert.equal(output.quality,21);
  assert.equal(video.fps,60000/1001);
  assert.equal(video.width,undefined);
  assert.equal(skipped.length,3);
});
test('compact docks only change the projection and follow the active tab',()=>{
  const layout=readDockLayout({compact:['controls','stage','unknown','controls']});
  assert.deepEqual(layout.compact,['controls']);
  const before=structuredClone(layout);
  const height=(tree,compact)=>projectDocks(tree,1820,932,compact).leaves.find(r=>r.node.panels.includes('controls')).rect.height;
  assert.ok(height(layout.tree,layout.compact)<height(layout.tree));
  assert.deepEqual(layout,before);
  const tabbed=placeDock(layout.tree,'mixer','controls','tabs');
  assert.equal(height(tabbed,layout.compact),height(tabbed));
  const all=projectDocks(layout.tree,1820,932,['scenes','controls','sources','mixer','transitions']);
  for (const {node,rect} of all.leaves) if(node.active!=='stage') assert.ok(rect.height<120);
});
