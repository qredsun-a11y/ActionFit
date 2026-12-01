"""生成自签证书 —— Python 独立脚本"""
import sys, os, ipaddress, subprocess

def gen_openssl(ip, cert, key):
    subj = f"/C=CN/ST=Beijing/L=BJ/O=MotionFit/CN={ip}"
    alt = f"subjectAltName=IP:{ip},DNS:localhost,IP:127.0.0.1"
    subprocess.check_call(['openssl', 'genrsa', '-out', key, '2048'])
    cnf = cert + '.cnf'
    with open(cnf, 'w') as f:
        f.write(f"""[req]
distinguished_name = req_dn
x509_extensions = v3_ca
prompt = no

[req_dn]
C = CN
ST = Beijing
O = MotionFit
CN = {ip}

[v3_ca]
subjectAltName = {alt}
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
""")
    subprocess.check_call(['openssl', 'req', '-new', '-x509', '-key', key, '-out', cert, '-days', '365', '-config', cnf])
    try: os.remove(cnf)
    except: pass

def gen_crypto(ip, cert, key):
    from cryptography.hazmat.primitives import serialization, hashes
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography import x509
    from cryptography.x509.oid import NameOID
    from cryptography.hazmat.backends import default_backend
    from datetime import datetime, timedelta, timezone

    key_obj = rsa.generate_private_key(public_exponent=65537, key_size=2048, backend=default_backend())
    subject = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, ip),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, 'MotionFit'),
    ])
    alt = x509.SubjectAlternativeName([
        x509.IPAddress(ipaddress.ip_address(ip)),
        x509.DNSName('localhost'),
        x509.IPAddress(ipaddress.ip_address('127.0.0.1')),
    ])
    now = datetime.now(timezone.utc)
    cert_obj = (x509.CertificateBuilder()
        .subject_name(subject).issuer_name(subject)
        .public_key(key_obj.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(hours=1))
        .not_valid_after(now + timedelta(days=365))
        .add_extension(alt, critical=False)
        .sign(key_obj, hashes.SHA256()))

    with open(cert, 'wb') as f:
        f.write(cert_obj.public_bytes(serialization.Encoding.PEM))
    with open(key, 'wb') as f:
        f.write(key_obj.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption()))

def main():
    ip, cert, key = sys.argv[1], sys.argv[2], sys.argv[3]

    # openssl
    try:
        subprocess.run(['openssl', 'version'], check=True, capture_output=True)
        print('[cert] openssl 可用，用它生成...', flush=True)
        gen_openssl(ip, cert, key)
        print(f'[cert] 完成 -> {cert}', flush=True)
        return
    except Exception:
        pass

    # cryptography
    try:
        import cryptography  # noqa
        print('[cert] cryptography 可用，用它生成...', flush=True)
        gen_crypto(ip, cert, key)
        print(f'[cert] 完成 -> {cert}', flush=True)
        return
    except ImportError:
        pass

    # 自动安装 cryptography
    print('[cert] pip install cryptography...', flush=True)
    subprocess.check_call([sys.executable, '-m', 'pip', 'install', 'cryptography', '-q'])
    gen_crypto(ip, cert, key)
    print(f'[cert] 完成 -> {cert}', flush=True)

if __name__ == '__main__':
    main()
