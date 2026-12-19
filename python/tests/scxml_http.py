"""Single-message loopback Basic HTTP processor for the optional SCION case."""

from contextlib import closing, contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlencode


class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        fields = parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode())
        self.server.received = fields["_scxmleventname"][0]
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        pass


class Loopback(HTTPServer):
    @property
    def location(self):
        return f"http://127.0.0.1:{self.server_port}/"

    def exchange(self, target, event):
        assert target == self.location
        body = urlencode({"_scxmleventname": event["type"]})
        with closing(HTTPConnection("127.0.0.1", self.server_port, timeout=2)) as conn:
            conn.request("POST", "/", body, {"Content-Type": "application/x-www-form-urlencoded"})
            self.timeout = 2
            self.handle_request()
            assert conn.getresponse().status == 204
        return {"type": self.received}


@contextmanager
def processor(enabled):
    if enabled:
        with Loopback(("127.0.0.1", 0), Receiver) as server:
            yield server
    else:
        yield None
