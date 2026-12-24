export interface MailboxFile {
  size(): Promise<number>;
  write(bytes: Uint8Array, position: number): Promise<number>;
  close(): Promise<void>;
  /** Passes on that k6 sends no more load; only a mailbox that reaches the agent has it. */
  loadEnded?(): void;
}
