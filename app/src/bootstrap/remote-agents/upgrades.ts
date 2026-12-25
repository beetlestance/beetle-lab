/** Decision 102: the upgrade requests of the public HTTP server, of which only the agent link's is taken. */
import { Socket } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { CONNECTION_LIMITS, refuseUpgrade } from '../../adapters/inbound/agent-link/index.js';
import type { RemoteAgents } from './index.js';

/**
 * Agents' connections count towards the server's connection limit, so it is raised by the link's own room.
 * The limit it had stays for connections that make ordinary requests.
 */
function roomForAgents(server: FastifyInstance): void {
  const limit = server.server.maxConnections;
  server.server.maxConnections = limit + CONNECTION_LIMITS.pending + CONNECTION_LIMITS.admitted;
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
/** Call once the link is configured and before the routes are registered. */
export function serveUpgrades(server: FastifyInstance, agents: RemoteAgents | undefined): void {
  if (agents?.servesWeb()) roomForAgents(server);
  server.server.on('upgrade', (request, socket, head) => {
    if (agents) agents.upgrade(request, socket, head);
    else refuseUpgrade(socket);
  });
}
