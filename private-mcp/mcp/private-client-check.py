"""Standard-library MCP client acceptance test using the actual client configuration."""
import re
import json
import subprocess
import sys
from pathlib import Path

config = json.loads(Path(sys.argv[1]).read_text())['mcpServers']['ruru-private']
with subprocess.Popen([config['command'], *config['args'], '--headless'], stdin=subprocess.PIPE,
                      stdout=subprocess.PIPE, text=True) as server:
    def send(method, params, request_id=None):
        data = dict(jsonrpc='2.0', method=method, params=params)
        if request_id is not None:
            data['id'] = request_id
        server.stdin.write(json.dumps(data) + '\n')
        server.stdin.flush()
        if request_id is not None:
            reply = json.loads(server.stdout.readline())
            assert reply['id'] == request_id, reply
            return reply['result']

    hello = send('initialize', dict(protocolVersion='2025-03-26', capabilities={},
                 clientInfo=dict(name='independent-python-client', version='1')), 1)
    assert 'tools' in hello['capabilities']
    send('notifications/initialized', {})
    tools = send('tools/list', {}, 2)['tools']
    documentation = Path(__file__).with_name('README.md').read_text()
    documented = set(re.findall(r'^\| `([a-z_]+)` \|', documentation, re.MULTILINE))
    assert len(documented) == 58 and {tool['name'] for tool in tools} == documented
    response = send('tools/call', dict(name='valid_moves', arguments={'square':'e2'}), 3)
    assert not response.get('isError') and 'e4' in response['content'][0]['text'], response
    server.stdin.close()
    assert server.wait(timeout=15) == 0
    print('Independent stdio client: initialize, 58 tools, valid_moves and shutdown passed.')
