"""Scoped adapters to the installed local monitor's business APIs."""
import json
import os
from pathlib import Path
import urllib.error
import urllib.request
from mcp import tool, S, I

TOOLS = [
    tool(
        'shopping_categories',
        'Read Shopping stats category IDs, ordered name rules and their current version.',
        [],
    ),
    tool(
        'update_shopping_category',
        'Create or rename a Shopping stats category, assign a name match or remove it. '
        'Use the version from shopping_categories. Existing receipts and future purchases share the rules.',
        ['action', 'categoryId', 'text', 'version'],
        action={'type': 'string', 'enum': ['create', 'rename', 'match', 'remove_match']},
        categoryId=S, text=S, version=I,
    ),
    tool('system_status','Read current Steam Machine CPU, memory, swap and collector freshness.',[]),
    tool('database_status','List configured database connections, ownership, reachability and freshness. Does not run SQL.',[]),
    tool('air_quality','Read recent household air sensor measurements and their timestamps.',[]),
]
PATHS = {
    'shopping_categories': '/api/shopping/categories',
    'update_shopping_category': '/api/shopping/category-action',
    'system_status': '/api/snapshot',
    'database_status': '/api/dbs',
    'air_quality': '/api/air-quality?hours=1&bucket=300',
}


def invoke(name, args):
    if name != 'update_shopping_category' and args:
        raise ValueError('This read tool takes no arguments')
    port=int(os.getenv('STAPP_MONITOR_PORT','8790'))
    if not 1024<=port<=65535:raise ValueError('Invalid monitor port')
    # Fixed loopback endpoint and fixed paths; model input cannot choose a host/URL.
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    base = f'http://127.0.0.1:{port}'
    # The assistant only gets the monitor operations listed above. Bind the
    # credential to its assigned port and never pass it to a redirect target.
    config = Path(os.environ.get('XDG_CONFIG_HOME', Path.home() / '.config'))
    file = config / 'sm-manager' / 'v2' / 'assistant.json'
    credential = json.loads(file.read_text()) if file.is_file() else None

    def local(path, data=None, headers=None):
        request = urllib.request.Request(base + path, data=data, headers=headers or {})
        if credential and credential['port'] == port:
            request.add_unredirected_header('X-ST-Local', credential['token'])
        return request

    request = local(PATHS[name])
    if name == 'update_shopping_category':
        with opener.open(local(PATHS['shopping_categories']), timeout=10) as auth:
            token = json.load(auth)['token']
        request = local(
            PATHS[name], json.dumps(args).encode(),
            headers={'Content-Type': 'application/json', 'X-SM-Token': token},
        )
    try:
        with opener.open(request, timeout=10) as response:
            raw = response.read(4_000_001)
    except urllib.error.HTTPError as error:
        if name == 'update_shopping_category' and error.code in (400, 409):
            with error:
                message = json.load(error).get('error', 'Category change failed.')
            raise ValueError(message) from error
        raise
    if len(raw)>4_000_000:raise ValueError('Monitor response is too large')
    result=json.loads(raw)
    if name == 'shopping_categories':
        result.pop('token', None)
    if name=='system_status':
        result={k:result[k] for k in ('system','stale','sampled_at','updated_at','timestamp','error') if k in result}
    return result
