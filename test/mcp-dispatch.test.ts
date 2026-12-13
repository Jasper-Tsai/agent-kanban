import { describe, expect, it } from 'vitest';
import { handleMcpRequest, type McpDeps } from '../server/mcp.ts';

async function invoke(name: string) {
  const logs: string[] = [];
  const store = {
    listCards() { throw new Error('private fixture content'); },
  } as unknown as McpDeps['store'];
  const request = new Request('http://localhost/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
  });
  const response = await handleMcpRequest(request, { store, version: '0.0.0', log: m => logs.push(m) }, 'codex');
  return { result: (await response.json()).result, logs };
}

describe('MCP dispatch', () => {
  it('rejects non-registered names without invoking any handler', async () => {
    for (const name of ['missing_tool', 'toString', 'constructor']) {
      const { result, logs } = await invoke(name);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(name);
      expect(logs).toEqual([]);
    }
  });

  it('keeps internal exception messages out of logs and tool output', async () => {
    const { result, logs } = await invoke('kanban_list_cards');
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private fixture content');
    expect(logs).toEqual(['[mcp-error] kanban_list_cards: internal failure']);
  });
});
