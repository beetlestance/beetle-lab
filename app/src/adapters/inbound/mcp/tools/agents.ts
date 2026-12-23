import { value } from '@beetle/contracts/api/caller';
import { adds, alters, given, input, reads, str, text, uuid } from './tool.js';
import type { Args, Tool } from './tool.js';

/**
 * Agents, for a token with Manage agents. There is no tool that adds one: the API answers that with the agent's
 * one-time join token, which would stay in this conversation's transcript. The person adds it in the app.
 */
const AGENT = { agentId: uuid('Agent ID, from list_agents') };
const agentParams = (args: Args) => ({ agentId: str(args, 'agentId') });

export const agentTools: readonly Tool[] = [
  {
    name: 'list_agents',
    title: 'List agents',
    description:
      'The agents of this installation with their labels, state and size. There is no tool to add one, because adding answers with a secret join token: ask the user to use Settings, Agents, Add agent.',
    needs: 'agents',
    inputSchema: input({}, []),
    annotations: reads,
    run: (lab) => value(lab.api.listAgents()),
  },
  {
    name: 'update_agent',
    title: 'Change or pause an agent',
    description:
      'Renames a remote agent, replaces its labels, or pauses it (draining true: it takes no new runs) or resumes it (false). Labels decide which runs may go to it. Sending the same values again changes nothing.',
    needs: 'agents',
    inputSchema: input(
      {
        ...AGENT,
        name: text('New name'),
        labels: { type: 'array', items: { type: 'string' }, description: 'All labels the agent is to have' },
        draining: { type: 'boolean', description: 'true pauses, false resumes' },
      },
      ['agentId'],
    ),
    annotations: { ...adds, destructiveHint: true },
    run: (lab, args) =>
      value(lab.api.patchAgent({ params: agentParams(args), body: given(args, 'name', 'labels', 'draining') })),
  },
  {
    name: 'revoke_agent',
    title: 'Revoke an agent',
    description:
      'Removes a remote agent for good: it can no longer connect, and running it again needs a new join token. Only when the user asks, after naming the agent to them.',
    needs: 'agents',
    inputSchema: input(AGENT, ['agentId']),
    annotations: alters,
    run: (lab, args) => value(lab.api.revokeAgent({ params: agentParams(args) })),
  },
];
