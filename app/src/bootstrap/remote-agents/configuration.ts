/** `BEETLE_AGENT_LINK_*` (decision 078). With no port set there is no listener and no join token. */
import { join } from 'node:path';
import { selectInstalledConfiguration } from '@beetle/contracts/installation-generation';
import { PrivateFileReader, nativeFiles } from '../agent-config/private-file.js';
import { receiptDigest } from '../installation-receipt.js';

export interface AgentLinkEnvironment {
  readonly BEETLE_AGENT_LINK_PORT?: string;
  /** Default 0.0.0.0. */
  readonly BEETLE_AGENT_LINK_HOST?: string;
  /** `host:port` as agents reach the listener; required when the port is set. */
  readonly BEETLE_AGENT_LINK_URL?: string;
  /** An operator-supplied certificate and key; absent, one is generated in the data root. */
  readonly BEETLE_AGENT_LINK_TLS_CERT_FILE?: string;
  readonly BEETLE_AGENT_LINK_TLS_KEY_FILE?: string;
}
export interface AgentLinkSettings {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly tlsFiles?: Readonly<{ cert: string; key: string }>;
  /** What every remote agent is configured from: the installation's engine catalogue. */
  readonly catalogue: Readonly<{ engines: unknown; minimumFreeBytes: number }>;
  /** The paths and names an agent host must share with this one. */
  readonly agentHost: Readonly<{ home: string; instance: string }>;
}
function fail(): never {
  throw new Error('Invalid agent link configuration');
}
function address(environment: AgentLinkEnvironment): Pick<AgentLinkSettings, 'host' | 'port' | 'url'> {
  const port = Number(environment.BEETLE_AGENT_LINK_PORT);
  const host = environment.BEETLE_AGENT_LINK_HOST || '0.0.0.0';
  const url = environment.BEETLE_AGENT_LINK_URL ?? '';
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail();
  if (!['127.0.0.1', '::1', '0.0.0.0', '::'].includes(host)) fail();
  if (!/^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]{1,253}):[1-9][0-9]{0,4}$/.test(url)) fail();
  return { host, port, url };
}
function tlsFiles(environment: AgentLinkEnvironment): Pick<AgentLinkSettings, 'tlsFiles'> {
  const cert = environment.BEETLE_AGENT_LINK_TLS_CERT_FILE || undefined;
  const key = environment.BEETLE_AGENT_LINK_TLS_KEY_FILE || undefined;
  if (!cert && !key) return {};
  if (!cert || !key) fail();
  return { tlsFiles: { cert, key } };
}
/** The bundled agent's configuration, as installed, holds the catalogue (decision 078). */
async function catalogue(
  configDirectory: string,
  receipt: unknown,
): Promise<Pick<AgentLinkSettings, 'catalogue' | 'agentHost'>> {
  const bytes = await new PrivateFileReader(nativeFiles).read(join(configDirectory, 'agent.json'), 131_072);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const value = (
    receipt === undefined ? JSON.parse(text) : selectInstalledConfiguration(receipt, 'agent.json', text, receiptDigest)
  ) as { engines?: unknown; minimumFreeBytes?: unknown };
  if (!Array.isArray(value.engines) || typeof value.minimumFreeBytes !== 'number') fail();
  return {
    catalogue: { engines: value.engines, minimumFreeBytes: value.minimumFreeBytes },
    agentHost: hostNames(value.engines),
  };
}
/** Export engines have no network, so the instance comes from an engine that reaches targets. */
function hostNames(engines: unknown[]): AgentLinkSettings['agentHost'] {
  type Engine = { profile?: { stagingRoot?: string; network?: { name?: string } } };
  const profiles = (engines as Engine[]).map((engine) => engine?.profile);
  const reaching = profiles.find((profile) => /^beetle-.+-targets$/.test(profile?.network?.name ?? ''));
  return {
    home: profiles[0]?.stagingRoot?.replace(/\/data\/agent\/staging$/, '') ?? '',
    instance: /^beetle-(.+)-targets$/.exec(reaching?.network?.name ?? '')?.[1] ?? '',
  };
}
export async function agentLinkSettings(
  environment: AgentLinkEnvironment,
  configDirectory: string,
  receipt: unknown,
): Promise<AgentLinkSettings | undefined> {
  if (!environment.BEETLE_AGENT_LINK_PORT) return undefined;
  return { ...address(environment), ...tlsFiles(environment), ...(await catalogue(configDirectory, receipt)) };
}
