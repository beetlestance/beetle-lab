/** Decision 102: the upgrade requests of the public HTTP server that the agent link takes. */
import type { IncomingMessage, Server } from 'node:http';
import { Socket } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { LINK_WEB_PATH } from '@beetle/contracts/agent-link';
import { CONNECTION_LIMITS } from '../../adapters/inbound/agent-link/index.js';
import type { RemoteAgents } from './index.js';

/** Connections that have not sent a whole request yet; a further one closes the oldest. */
const WAITING = 256;

/** Only this is taken away from ordinary HTTP; every other request that offers an upgrade is served as usual. */
export function agentUpgrade(request: IncomingMessage): boolean {
  return request.url === LINK_WEB_PATH && request.headers.upgrade?.toLowerCase() === 'websocket';
}
/** A stranger who opens connections and never finishes a request holds only so many. */
function boundWaiting(server: Server): void {
  const waiting = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    waiting.add(socket);
    socket.once('close', () => waiting.delete(socket));
    if (waiting.size <= WAITING) return;
    const [oldest] = waiting;
    waiting.delete(oldest!);
    oldest!.destroy();
  });
  server.on('request', (request: IncomingMessage) => waiting.delete(request.socket));
  server.on('upgrade', (request: IncomingMessage) => waiting.delete(request.socket));
}
/**
 * Agents' connections count towards the server's connection limit, so it is raised by the link's own room.
 * The limit it had stays for connections that make ordinary requests.
 */
function roomForAgents(server: FastifyInstance): void {
  const limit = server.server.maxConnections;
  server.server.maxConnections = limit + WAITING + CONNECTION_LIMITS.pending + CONNECTION_LIMITS.admitted;
  const clients = new Set<Socket>();
  server.addHook('onRequest', (request, reply, done) => {
    const socket = request.raw.socket;
    // An injected request (the MCP relay) has no socket of the server's.
    if (!(socket instanceof Socket) || clients.has(socket)) return done();
    if (clients.size >= limit) {
      reply.hijack();
      return void socket.destroy();
    }
    clients.add(socket);
    socket.once('close', () => clients.delete(socket));
    done();
  });
}
/**
 * Call once the link is configured and before the routes are registered. With the link not on the web address,
 * nothing is attached and the server answers as it always did.
 */
export function serveUpgrades(server: FastifyInstance, agents: RemoteAgents | undefined): void {
  if (!agents?.servesWeb()) return;
  roomForAgents(server);
  boundWaiting(server.server);
  server.server.on('upgrade', (request, socket, head) => agents.upgrade(request, socket, head));
}
