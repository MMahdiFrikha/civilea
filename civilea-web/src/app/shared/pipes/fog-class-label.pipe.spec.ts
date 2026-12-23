import { describe, expect, it } from 'vitest';
import { FogClassLabelPipe } from './fog-class-label.pipe';

describe('FogClassLabelPipe', () => {
  const pipe = new FogClassLabelPipe();

  it('formats full labels for all 4 Fog Gatekeeper classes', () => {
    expect(pipe.transform(0)).toBe('Class 0 · Safe');
    expect(pipe.transform(1)).toBe('Class 1 · Warning');
    expect(pipe.transform(2)).toBe('Class 2 · Critical Surge');
    expect(pipe.transform(3)).toBe('Class 3 · Hardware Fault');
  });

  it('formats compact labels when compact=true', () => {
    expect(pipe.transform(0, true)).toBe('Safe');
    expect(pipe.transform(2, true)).toBe('Danger');
    expect(pipe.transform(3, true)).toBe('Fault');
  });
});
