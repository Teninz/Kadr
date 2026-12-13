import test from 'node:test';
import assert from 'node:assert/strict';
import { checkedProfiles, videoArgs } from '../recording-encoders.mjs';
import { readOutput, readRecording, readPresets } from '../ui/recording-config.js';
import { encodingFor, hardware, modesFor, readEncoding, formatError } from '../ui/record-encoders.js';

const settings = {width:1920,height:1080,fps:60,bitrate:10000};
const preset = {encoder:'hevc_nvenc',rateControl:'cqp',quality:19};
test('legacy profiles, global encoding and per-canvas overrides survive reload and presets', () => {
  assert.equal(encodingFor(readOutput({}),readRecording({})).encoder,'auto');
  assert.equal(readRecording({encoder:'libx264'}).encoder,'libx264');
  assert.deepEqual(encodingFor(readOutput({}),readRecording(preset)),preset);
  const local = {encoder:'libx264',rateControl:'crf',quality:16};
  const [stored] = readPresets([{name:'QA',outputs:[local,{encoder:'auto'}]}]);
  assert.deepEqual(encodingFor(stored.outputs[0],preset),local);
  assert.equal(encodingFor(stored.outputs[1],preset).encoder,'auto');
  assert.equal(readEncoding({encoder:'constructor'}).encoder,'auto');
});
test('all supported rate modes map to FFmpeg without passing through user arguments', () => {
  assert.equal(hardware.length,9);
  for (const id of [...hardware,'libx264']) for (const mode of modesFor(id)) {
    const args = videoArgs({encoder:id,rateControl:mode,quality:20},60,6000);
    assert.deepEqual(args.slice(0,4),['-c:v',id,'-g','120']);
    if (['crf','cqp'].includes(mode)) {
      assert.ok(args.includes('20'));
      assert.ok(!args.includes('-b:v'));
    } else {
      assert.ok(args.includes('6000k'));
      assert.equal(args.includes('9000k'),mode === 'vbr');
    }
    assert.ok(!args.includes(undefined));
  }
  assert.ok(videoArgs({...preset,encoder:'hevc_qsv'},30,8000).includes('-q:v'));
  assert.ok(videoArgs({...preset,encoder:'av1_amf'},30,8000).includes('-qp_i'));
  assert.ok(videoArgs(preset,30,8000).includes('constqp'));
});
test('recording checks validate concurrent profiles, dimensions and codec/container compatibility', () => {
  const valid = {...preset,format:'mkv'};
  const check = (out,changes={}) => checkedProfiles({...settings,outputs:[out],...changes});
  assert.deepEqual(check(valid,{outputs:Array(5).fill(valid)}),Array(5).fill(preset));
  assert.deepEqual(check({format:'mp4'}),[null]);
  for (const invalid of [{encoder:'-i'},{encoder:'h264_nvenc -help'},{quality:-1},{rateControl:'crf'},{format:'flv'}])
    assert.throws(()=>check({...valid,...invalid}));
  for (const changes of [{width:641},{height:5000},{fps:0},{bitrate:1},{outputs:Array(6).fill(valid)}])
    assert.throws(()=>check(valid,changes));
  for (const format of ['mov','hls','flv','mpegts']) assert.ok(formatError('av1_qsv',format));
  for (const format of ['mkv','mp4','fragmented_mp4','hybrid_mp4']) assert.equal(formatError('av1_qsv',format),'');
});
