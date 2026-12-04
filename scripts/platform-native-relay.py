"""TLS byte relay for an explicitly selected local LAN interface in native tests.

Only the fixture's public TLS listeners are relayed. No certificate, payload,
database, or Mock administration endpoint is exposed by this helper.
"""
import ipaddress
import select
import socket
import threading


def local_lan_address(value):
    address = ipaddress.ip_address(value)
    if address.version != 4 or not address.is_private or address.is_loopback or address.is_unspecified or address.is_multicast or address.is_link_local:
        raise ValueError('native LAN address must be a private local IPv4 interface')
    with socket.socket() as probe:
        probe.bind((str(address), 0))
    return str(address)


class Relay:
    def __init__(self, address, port):
        self.closed = threading.Event()
        self.lock = threading.Lock()
        self.clients = set()
        self.slots = threading.BoundedSemaphore(32)
        self.port = port
        self.listener = socket.socket()
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.listener.bind((local_lan_address(address), port))
        self.listener.listen(32)
        self.listener.settimeout(.25)
        self.thread = threading.Thread(target=self.accept, daemon=True)
        self.thread.start()

    def accept(self):
        while not self.closed.is_set():
            try:
                client, _ = self.listener.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            if not self.slots.acquire(blocking=False):
                client.close()
                continue
            threading.Thread(target=self.transfer, args=(client,), daemon=True).start()

    def transfer(self, client):
        upstream = None
        try:
            upstream = socket.create_connection(('127.0.0.1', self.port), timeout=3)
            with self.lock:
                if self.closed.is_set():
                    return
                self.clients.update((client, upstream))
            client.settimeout(5)
            upstream.settimeout(5)
            while not self.closed.is_set():
                ready, _, _ = select.select((client, upstream), (), (), 1)
                for source in ready:
                    data = source.recv(65536)
                    if not data:
                        return
                    (upstream if source is client else client).sendall(data)
        except (OSError, ValueError):
            pass
        finally:
            with self.lock:
                for connection in (client, upstream):
                    if connection is not None:
                        self.clients.discard(connection)
                        connection.close()
            self.slots.release()

    def close(self):
        self.closed.set()
        self.listener.close()
        with self.lock:
            for connection in self.clients:
                try:
                    connection.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        self.thread.join(timeout=2)
        if self.thread.is_alive():
            raise RuntimeError('native TLS relay did not stop')
