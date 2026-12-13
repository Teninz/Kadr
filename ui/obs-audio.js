class ObsAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(2048);
    this.offset = 0;
    this.queue = [];
    this.sent = 0;
    this.port.onmessage = ({data}) => {
      this.sent--;
      if (this.queue.length < 4) this.queue.push(new Float32Array(data.buffer,data.byteOffset,2048));
    };
  }
  process(inputs,outputs) {
    const [left,right=left]=inputs[0];
    const [outL,outR]=outputs[0];
    for(let i=0;i<outL.length;i++) {
      const n=this.offset;
      this.block[n]=left?.[i] ?? 0;
      this.block[n+1024]=right?.[i] ?? 0;
      if(this.current) {
        outL[i]=this.current[n];
        outR[i]=this.current[n+1024];
      }
      if (++this.offset===1024) {
        if(this.sent<5) {
          this.sent++;
          this.port.postMessage(this.block,[this.block.buffer]);
          this.block=new Float32Array(2048);
        }
        this.offset=0;
        this.current=this.queue.shift();
      }
    }
    return true;
  }
}
registerProcessor('kadr-obs-filter',ObsAudio);
