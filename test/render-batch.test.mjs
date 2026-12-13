import test from 'node:test';
import assert from 'node:assert/strict';
import {batch,renderBatch} from '../ui/render-batch.js';
import {applyColorKey,pruneKeys} from '../ui/video-key.js';

test('nested renders share the current tick only, including after an error',()=>{
  let outside;
  assert.throws(()=>renderBatch(()=>{
    outside=batch;
    assert.equal(renderBatch(()=>batch),outside);
    throw Error('abort');
  }),/abort/);
  assert.equal(batch,null);
  assert.notEqual(renderBatch(()=>batch),outside);
  assert.equal(batch,null);
});

test('common chroma keys are drawn once per tick with invalidation on source and property changes',t=>{
  let draws=0,created=0,lost=0;
  const previous=globalThis.document;
  globalThis.document={createElement(){
    created++;
    return {getContext:()=>new Proxy({
      getShaderParameter:()=>true,getProgramParameter:()=>true,isContextLost:()=>false,
      getExtension:()=>({loseContext:()=>lost++}),drawArrays:()=>draws++
    },{get:(target,key)=>target[key] ?? (()=>{})})};
  }};
  t.after(()=>{
    pruneKeys(Infinity);
    if(previous===undefined)delete globalThis.document;
    else globalThis.document=previous;
  });
  const a={width:1920,height:1080},b={width:640,height:360};
  const source={id:'a',type:'camera',keyColor:'#00ff00'};
  const pip={...source,id:'b'};
  renderBatch(()=>{
    for(let i=0;i<5;i++){
      applyColorKey(a,{...source,x:i/5});
      applyColorKey(b,pip);
    }
    assert.equal(draws,2);
    applyColorKey(a,{...source,keyTolerance:.4});
    applyColorKey(b,pip);
    assert.equal(draws,4);
    applyColorKey({...a},source);
    assert.equal(draws,5);
    a.width=1280;
    applyColorKey(a,source);
    assert.equal(draws,6);
  });
  renderBatch(()=>applyColorKey(a,source));
  assert.equal(draws,7);
  assert.equal(created,2);
  pruneKeys(Infinity);
  assert.equal(lost,2);
});
