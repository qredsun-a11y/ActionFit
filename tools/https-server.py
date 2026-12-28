"""启动 HTTPS 静态服务器（多线程 / HTTP/1.1 / 版本化缓存与校验）"""
import sys, os, http.server, ssl, socketserver, hashlib
from urllib.parse import urlsplit, parse_qs


class GameHTTPHandler(http.server.SimpleHTTPRequestHandler):
    """支持连接复用、ETag/304 条件请求与按版本戳分级的缓存策略。"""
    protocol_version = 'HTTP/1.1'

    def _file_path(self):
        # 剥掉 query，translate_path 只认纯路径
        return self.translate_path(urlsplit(self.path).path)

    def _etag(self, fspath):
        """用 inode 无关的 mtime_ns + 文件大小生成强校验 ETag（无需读全文件）。"""
        try:
            if os.path.isdir(fspath):
                fspath = os.path.join(fspath, 'index.html')
            st = os.stat(fspath)
            if not os.path.isfile(fspath):
                return None
            raw = f'{st.st_mtime_ns:x}-{st.st_size:x}'.encode('ascii')
            return '"' + hashlib.sha1(raw).hexdigest()[:16] + '"'
        except (OSError, ValueError):
            return None

    def _cache_control(self):
        # 带 ?v= 版本戳的资源 URL 本身随版本变化，可长期不可变缓存；
        # index.html 与无版本戳资源每次校验，避免旧版本戳残留。
        if 'v' in parse_qs(urlsplit(self.path).query, keep_blank_values=True):
            return 'public, max-age=31536000, immutable'
        return 'no-cache, must-revalidate'

    def end_headers(self):
        self.send_header('Cache-Control', self._cache_control())
        etag = self._etag(self._file_path())
        if etag:
            self.send_header('ETag', etag)
        super().end_headers()

    def send_head(self):
        etag = self._etag(self._file_path())
        inm = self.headers.get('If-None-Match')
        if etag and inm and etag in [x.strip() for x in inm.split(',')]:
            self.send_response(304)
            self.end_headers()  # 注入 Cache-Control 与 ETag
            return None
        # SimpleHTTPRequestHandler 提供准确 Content-Length 与 If-Modified-Since → 304
        return super().send_head()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8443
    cert = sys.argv[2]
    key  = sys.argv[3]
    root = sys.argv[4] if len(sys.argv) > 4 else '.'
    os.chdir(root)

    class ReuseAddr(socketserver.ThreadingTCPServer):
        allow_reuse_address = True
        daemon_threads = True
        block_on_close = False
        request_queue_size = 128  # 并发 TLS 握手不因默认 backlog=5 被拒

    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)

    with ReuseAddr(('0.0.0.0', port), GameHTTPHandler) as httpd:
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        print(f'HTTPS server running on 0.0.0.0:{port}  (threading, HTTP/1.1, Ctrl+C to stop)')
        sys.stdout.flush()
        httpd.serve_forever()


if __name__ == '__main__':
    main()
