import { describe, expect, it } from 'vitest';
import { scriptFileName } from './filename.js';

describe('scriptFileName', () => {
  it('names the script after the suite and revision', () => {
    expect(scriptFileName('steady-1.2k', 4, 'js')).toBe('steady-1.2k-r4.js');
    expect(scriptFileName('steady-1.2k', 4, 'zip')).toBe('steady-1.2k-r4.zip');
    expect(scriptFileName('steady-1.2k', undefined, 'js')).toBe('steady-1.2k.js');
  });
  it('keeps the name safe to save on any system', () => {
    expect(scriptFileName('Checkout / sale day: 1,200 rps?', 2, 'js')).toBe('Checkout-sale-day-1-200-rps-r2.js');
    expect(scriptFileName('../../etc/passwd', 1, 'js')).toBe('etc-passwd-r1.js');
    expect(scriptFileName('.hidden', 1, 'js')).toBe('hidden-r1.js');
    expect(scriptFileName('Café', 1, 'js')).toBe('Cafe-r1.js');
    expect(scriptFileName('  ***  ', 3, 'js')).toBe('suite-r3.js');
    expect(scriptFileName('x'.repeat(300), 1, 'js')).toHaveLength(96 + '-r1.js'.length);
  });
});
