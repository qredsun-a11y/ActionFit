"""启动 HTTPS 静态服务器"""
import sys, os, http.server, ssl, socketserver

def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8443
    cert = sys.argv[2]
    key  = sys.argv[3]
    root = sys.argv[4] if len(sys.argv) > 4 else '.'
    os.chdir(root)

    class ReuseAddr(socketserver.TCPServer):
        allow_reuse_address = True

    Handler = http.server.SimpleHTTPRequestHandler
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)

    with ReuseAddr(('0.0.0.0', port), Handler) as httpd:
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        print(f'HTTPS server running on 0.0.0.0:{port}  (Ctrl+C to stop)')
        sys.stdout.flush()
        httpd.serve_forever()

if __name__ == '__main__':
    main()
