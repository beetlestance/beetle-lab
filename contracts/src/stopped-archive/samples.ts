import { encodeCanonicalJson, jsonNodeCount } from '../json.js';
import { LIVE_HISTORY_BYTES } from '../api/index.js';
import type { LiveMetricHistorySample } from '../api/index.js';
import { ArchiveScanError } from './types.js';

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;
interface Entry {
  value: LiveMetricHistorySample;
  bytes: number;
  nodes: number;
}
/** Compact actual selected windows; never synthesize percentile averages or lose endpoints. */
export class HistorySamples {
  private entries: Entry[] = [];
  private bytes: number;
  private nodes: number;
  constructor(metadata: unknown) {
    try {
      this.bytes = byteLength(encodeCanonicalJson(metadata, LIVE_HISTORY_BYTES)) + 65536;
      this.nodes = jsonNodeCount(metadata);
      if (this.bytes > LIVE_HISTORY_BYTES) throw new ArchiveScanError('output_limit');
    } catch {
      throw new ArchiveScanError('output_limit');
    }
  }
  add(value: LiveMetricHistorySample): void {
    const entry = { value, bytes: byteLength(encodeCanonicalJson(value, 65536)) + 1, nodes: jsonNodeCount(value) };
    while (
      this.entries.length >= 900 ||
      this.bytes + entry.bytes > LIVE_HISTORY_BYTES ||
      this.nodes + entry.nodes > 65536
    )
      this.compact();
    this.entries.push(entry);
    this.bytes += entry.bytes;
    this.nodes += entry.nodes;
  }
  private compact(): void {
    if (this.entries.length <= 1) throw new ArchiveScanError('output_limit');
    this.entries = this.entries.filter((entry, index) => {
      if (index % 2 === 0) return true;
      this.bytes -= entry.bytes;
      this.nodes -= entry.nodes;
      return false;
    });
  }
  values(): LiveMetricHistorySample[] {
    return this.entries.map((entry) => entry.value);
  }
}
