"""APK 서명(v2)을 두 번에 나눔: 서명 키는 사무실 PC 를 떠나지 않고, 여기서는 공개 인증서와 서명값만 씀.

  python3 android/sign.py data  서명전.apk 인증서.cer 서명할것.bin      → PC 에서 서명할것.bin 을 SHA256 RSA(PKCS#1 v1.5) 로 서명
  python3 android/sign.py join  서명전.apk 인증서.cer 서명값.bin 완성.apk
"""
import hashlib
import struct
import subprocess
import sys

ALGO = 0x0103  # RSASSA-PKCS1-v1_5 + SHA2-256
MB = 1 << 20


def pre(b):
    return struct.pack('<I', len(b)) + b


def split(apk):
    end = apk.rfind(b'PK\x05\x06')
    cd = struct.unpack('<I', apk[end + 16:end + 20])[0]
    if apk[cd - 16:cd] == b'APK Sig Block 42':
        raise SystemExit('이미 서명한 파일입니다.')
    return apk[:cd], apk[cd:end], apk[end:]


def signed_data(apk, cert):
    chunks = [p[i:i + MB] for p in split(apk) for i in range(0, len(p), MB)]
    parts = b''.join(hashlib.sha256(b'\xa5' + struct.pack('<I', len(c)) + c).digest() for c in chunks)
    digest = hashlib.sha256(b'\x5a' + struct.pack('<I', len(chunks)) + parts).digest()
    return pre(pre(struct.pack('<I', ALGO) + pre(digest))) + pre(pre(cert)) + pre(b'')


def main():
    mode, apk, cert = sys.argv[1], open(sys.argv[2], 'rb').read(), open(sys.argv[3], 'rb').read()
    data = signed_data(apk, cert)
    if mode == 'data':
        open(sys.argv[4], 'wb').write(data)
        return
    sig = open(sys.argv[4], 'rb').read()
    pub = subprocess.run(['openssl', 'x509', '-inform', 'DER', '-pubkey', '-noout'], input=cert, capture_output=True, check=True).stdout
    key = subprocess.run(['openssl', 'pkey', '-pubin', '-outform', 'DER'], input=pub, capture_output=True, check=True).stdout
    signer = pre(data) + pre(pre(struct.pack('<I', ALGO) + pre(sig))) + pre(key)
    value = struct.pack('<I', 0x7109871A) + pre(pre(signer))
    pair = struct.pack('<Q', len(value)) + value
    size = struct.pack('<Q', len(pair) + 24)
    head, cd, end = split(apk)
    block = size + pair + size + b'APK Sig Block 42'
    end = end[:16] + struct.pack('<I', len(head) + len(block)) + end[20:]
    open(sys.argv[5], 'wb').write(head + block + cd + end)


main()
