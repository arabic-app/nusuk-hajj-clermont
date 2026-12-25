#!/usr/bin/env python3
"""Serveur d'ingestion local pour la mise à jour Nusuk.

Écoute sur 127.0.0.1 (port 8791 par défaut).

  GET  /ping                 -> "pong"
  GET  /stats                -> compteurs des caches NDJSON
  GET  /file/<nom>           -> sert un fichier du dossier updater/ (ex. nusuk_core.js)
  POST /packages|details|flights|lists
       corps = objet JSON ou liste JSON (chaque élément doit avoir un uuid)
       -> upsert par uuid dans cache/<kind>.ndjson (pas de doublons, écriture atomique)

Usage :
    python3 updater/ingest_server.py [port]
"""
from __future__ import annotations

import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache"
CACHE.mkdir(exist_ok=True)
KINDS = ("details", "flights", "packages", "lists")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
LOCK = threading.Lock()


def load_items(path: Path) -> list:
    items = []
    if not path.is_file():
        return items
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            items.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return items


def write_items(path: Path, items: list) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text("".join(json.dumps(it, ensure_ascii=False) + "\n" for it in items), encoding="utf-8")
    os.replace(tmp, path)


def upsert(kind: str, items: list) -> tuple[int, int]:
    """Insère ou remplace les éléments par uuid. Retourne (total, ajoutés)."""
    path = CACHE / f"{kind}.ndjson"
    with LOCK:
        current = load_items(path)
        index = {}
        for i, it in enumerate(current):
            if isinstance(it, dict) and it.get("uuid"):
                index[it["uuid"]] = i
        added = 0
        for it in items:
            if not isinstance(it, dict):
                continue
            key = it.get("uuid")
            if key and key in index:
                current[index[key]] = it
            else:
                if key:
                    index[key] = len(current)
                current.append(it)
                added += 1
        write_items(path, current)
        return len(current), added


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def _send(self, code: int, payload: bytes = b"ok", ctype: str = "text/plain; charset=utf-8"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(payload)
        except BrokenPipeError:
            pass

    def _json(self, code: int, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/ping":
            self._send(200, b"pong")
            return
        if path == "/stats":
            stats = {}
            for kind in KINDS:
                rows = load_items(CACHE / f"{kind}.ndjson")
                uuids = {r.get("uuid") for r in rows if isinstance(r, dict) and r.get("uuid")}
                stats[kind] = {"lignes": len(rows), "uuids": len(uuids)}
            self._json(200, stats)
            return
        if path.startswith("/file/"):
            name = path[len("/file/"):]
            try:
                target = (ROOT / name).resolve()
            except OSError:
                self._send(400, b"bad path")
                return
            if target.parent != ROOT or not target.is_file():
                self._send(404, b"not found")
                return
            payload = target.read_bytes()
            ctype = "application/javascript; charset=utf-8" if target.suffix == ".js" else "application/octet-stream"
            self._send(200, payload, ctype)
            return
        self._send(404, b"not found")

    def do_POST(self):
        kind = self.path.strip("/").split("?")[0]
        if kind not in KINDS:
            self._send(400, b"bad kind")
            return
        try:
            n = int(self.headers.get("Content-Length", 0))
        except ValueError:
            n = 0
        raw = self.rfile.read(n) if n > 0 else b""
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            self._send(400, f"json invalide: {exc}".encode("utf-8"))
            return
        items = data if isinstance(data, list) else [data]
        try:
            total, added = upsert(kind, items)
        except Exception as exc:  # noqa: BLE001
            self._send(500, f"erreur ecriture: {exc}".encode("utf-8"))
            return
        self._send(200, f"ok {len(items)} (total {total}, ajoutes {added})".encode("utf-8"))


def main():
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"ingest server on http://127.0.0.1:{PORT}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
