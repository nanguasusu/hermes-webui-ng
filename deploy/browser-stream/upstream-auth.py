import base64
from pathlib import Path

path = Path("/run/hermes-browser-proxy/upstream-auth.conf")
password = Path("/etc/selkies/hermes-password").read_bytes().rstrip(b"\n")
value = base64.b64encode(b"hermes:" + password).decode("ascii")
path.write_text(f'proxy_set_header Authorization "Basic {value}";\n')
