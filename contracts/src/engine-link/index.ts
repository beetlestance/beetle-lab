/** Wire values shared by the engine's reporting entrypoint and the agent's callback listener (decision 074). */
export const ENGINE_LINK_REPORT_URL_ENV = 'BEETLE_ENGINE_REPORT_URL';
export const ENGINE_LINK_LAUNCH_ENV = 'BEETLE_ENGINE_LAUNCH';
/** Image marker: this engine reports over HTTP instead of through staged mounts. */
export const K6_REPORT_IMAGE_ENV = 'BEETLE_K6_REPORT_V1=1';
/** Exit of the reporter when the agent cannot be reached or the engine could not renew its token. */
export const ENGINE_LINK_LOST_EXIT = 75;
/** Exit of the reporter when an upload was refused or torn; nothing partial was published. */
export const ENGINE_LINK_UPLOAD_EXIT = 76;
/** Exit of the reporter when an input file could not be trusted: refused by its store, or not the size and bytes offered. */
export const ENGINE_LINK_INPUT_EXIT = 77;
export const ENGINE_LINK_TOKEN_TTL_MS = 60_000;
export const ENGINE_LINK_RENEW_MS = 15_000;
/** The engine says k6 sends no more load. Additive: an agent that does not know the route answers 404. */
export const ENGINE_LINK_LOAD_ENDED_PATH = '/engine/v1/load-ended';
export const ENGINE_LINK_RESULT_FILE = 'engine-result.json';
export const ENGINE_LINK_MAX_FILE_BYTES = 1_073_741_824;
export const ENGINE_LINK_MAX_FILES = 256;
export const ENGINE_LINK_MAX_LIVE_BYTES = 65_536 + 128;
export const ENGINE_LINK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
export const ENGINE_LINK_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,127})?$/u;
export const ENGINE_LINK_SHA256 = /^[0-9a-f]{64}$/u;

export type EngineLinkKind = 'input' | 'secret';
/** One file the agent hands down. */
export interface EngineLinkDownload {
  readonly kind: EngineLinkKind;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  /** Present when the file waits in the artefact store: a signed read URL that needs no token (decision 044). */
  readonly url?: string;
}
/** One file the engine uploads, in the order it was sent. */
export interface EngineLinkUpload {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}
export interface EngineLinkRegistration {
  readonly token: string;
  readonly expiresInMs: number;
  readonly files: readonly EngineLinkDownload[];
}
export interface EngineLinkRenewal {
  readonly token: string;
  readonly expiresInMs: number;
}
export interface EngineLinkCompletion {
  readonly exitCode: number;
  readonly files: readonly EngineLinkUpload[];
}
