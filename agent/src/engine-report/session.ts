import type { EngineLinkUpload } from '@beetle/contracts/engine-link';
import type { UploadBudget } from './upload.js';

/** What the agent knows about one engine's callback; in memory, rebuilt when the watch is registered. */
export class Session implements UploadBudget {
  registered = false;
  /** 0 until a token is seen, which lets a restarted agent adopt a live engine's current epoch. */
  epoch = 0;
  rotatedAt = 0;
  lastContact = 0;
  uploading = false;
  frame: Uint8Array | undefined;
  readonly uploads: EngineLinkUpload[] = [];
  /** Input objects put in the artefact store for this run, removed when it completes. */
  readonly published: string[] = [];
  completion: { exitCode: number } | undefined;
  private charged = 0;
  constructor(
    readonly name: string,
    readonly folders: Readonly<{ input: string; output: string; secrets?: string }>,
    private readonly outputBytes: number,
    readonly onLimit: () => void,
  ) {}
  remaining(): number {
    return Math.max(0, this.outputBytes - this.charged);
  }
  charge(bytes: number): void {
    this.charged += bytes;
    if (this.charged > this.outputBytes) {
      this.onLimit();
      throw new Error('budget');
    }
  }
  get uploadedBytes(): number {
    return this.charged;
  }
}
