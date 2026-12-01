# =============================================================
#  MotionFit 手机体验快速启动（HTTPS 方案）
# =============================================================
# 手机浏览器要求摄像头必须走 HTTPS 或 localhost。
# 局域网 IP（如 192.168.x.x）默认不允许 getUserMedia。
#
# 方案一：自签证书 HTTPS 服务器（推荐，3 分钟搞定）
# -------------------------------------------------------------
#   1. 安装 mkcert (一次性)
#      winget install mkcert  # 或从 https://github.com/FiloSottile/mkcert/releases 下载
#      mkcert -install          # 安装根证书
#
#   2. 生成本机 + 局域网 IP 证书
#      mkcert -key-file server-key.pem -cert-file server-cert.pem localhost 127.0.0.1 192.168.0.100
#      （把 192.168.0.100 换成你电脑的实际局域网 IP）
#
#   3. 启动 Python HTTPS 服务器（需 Python 3.7+）
#      python -m http.server 8443 --bind 0.0.0.0 --certificate server-cert.pem --key server-key.pem
#
#   4. 手机同 WiFi，浏览器访问 https://192.168.0.100:8443
#      → 首次需在"高级→继续访问"里信任自签证书
#
# 方案二：mkcert 一键脚本（本目录 run-https.ps1）
# -------------------------------------------------------------
#      直接双击运行 run-https.ps1，自动检测 IP、生成证书、启动 HTTPS
#
# 方案三：Chrome 白名单（仅限 Chrome 测试）
# -------------------------------------------------------------
#   电脑 Chrome 打开 chrome://flags/#unsafely-treat-insecure-origin-as-secure
#   把 http://192.168.0.100:8000 加进去 → Enable → 重启 Chrome
#   手机用其他浏览器则不行
#
# 方案四：云端托管（最稳）
# -------------------------------------------------------------
#   把整个 TraeGame 目录 push 到 GitHub → Netlify/Vercel 直接部署
#   自带 HTTPS，手机访问 xxx.netlify.app 即可
# =============================================================
