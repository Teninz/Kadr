class SourceDynamics extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'gate', defaultValue: 0, automationRate: 'k-rate' },
      { name: 'floor', defaultValue: -45, automationRate: 'k-rate' },
      { name: 'reduction', defaultValue: 0, automationRate: 'k-rate' },
      { name: 'ceiling', defaultValue: 0, automationRate: 'k-rate' },
    ];
  }

  envelope = 0;
  gateGain = 1;

  process(inputs, outputs, params) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input?.length || !output?.length) return true;
    const floor = 10 ** (params.floor[0] / 20);
    const reduction = 10 ** (-params.reduction[0] / 20);
    const hardGate = params.gate[0] >= .5;
    const ceiling = params.ceiling[0];
    const attack = Math.exp(-1 / (sampleRate * .003));
    const release = Math.exp(-1 / (sampleRate * .13));
    for (let sample = 0; sample < output[0].length; sample++) {
      let peak = 0;
      for (const channel of input) peak = Math.max(peak, Math.abs(channel[sample]));
      this.envelope = Math.max(peak, this.envelope * release);
      const target = this.envelope >= floor ? 1 : hardGate ? 0 : reduction;
      this.gateGain = target + (this.gateGain - target) * (target > this.gateGain ? attack : release);
      for (let channel = 0; channel < output.length; channel++) {
        const value = (input[channel]?.[sample] ?? 0) * this.gateGain;
        output[channel][sample] = ceiling ? Math.max(-ceiling, Math.min(ceiling, value)) : value;
      }
    }
    return true;
  }
}
registerProcessor('kadr-source-dynamics', SourceDynamics);
