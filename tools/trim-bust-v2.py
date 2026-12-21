"""trim-bust-v2.py —— 按“下颌抛物线 + 前后分层”裁剪生成的半身像，保留完整下巴并收敛两侧长发。

坐标: node 绕 X +90°，worldY = -localZ, worldZ = localY, worldX = localX。

用法:
  python tools/trim-bust-v2.py <in.glb> <out.glb> \
      --center 0.112 --side 1.6 --back 0.35 --back-z 0.16 \
      [--hair-lift 0.18 --hair-x 0.15 --hair-y 0.24]
"""
import sys, json, struct, argparse

def read_glb(path):
    raw = open(path, 'rb').read()
    magic, ver, total = struct.unpack_from('<III', raw, 0)
    assert magic == 0x46546C67
    off = 12; jc = bc = None
    while off < total:
        clen, ctype = struct.unpack_from('<II', raw, off)
        data = raw[off+8:off+8+clen]
        if ctype == 0x4E4F534A: jc = data
        elif ctype == 0x004E4942: bc = data
        off += 8 + clen
    return json.loads(jc.decode('utf-8')), bytearray(bc)

def write_glb(path, gltf, bc):
    nj = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    nj += b' ' * ((4 - len(nj) % 4) % 4)
    bc = bytes(bc); bc += b'\x00' * ((4 - len(bc) % 4) % 4)
    total = 12 + 8 + len(nj) + 8 + len(bc)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(nj), 0x4E4F534A)); f.write(nj)
        f.write(struct.pack('<II', len(bc), 0x004E4942)); f.write(bc)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src'); ap.add_argument('dst')
    ap.add_argument('--center', type=float, default=0.112)
    ap.add_argument('--side', type=float, default=1.6)
    ap.add_argument('--back', type=float, default=0.35)
    ap.add_argument('--back-z', type=float, default=0.16)
    ap.add_argument('--back-x', type=float, default=0.0,
                    help='>0 时额外的前后切割只在 |x|<back-x 的中心区域生效，保护耳朵')
    ap.add_argument('--hair-lift', type=float, default=0.0,
                    help='>0 时把两侧低处发束顶点向上抬升并内收，形成收敛发尾')
    ap.add_argument('--hair-x', type=float, default=0.15)
    ap.add_argument('--hair-xmax', type=float, default=0.30)
    ap.add_argument('--hair-y', type=float, default=0.24)
    a = ap.parse_args()

    gltf, bc = read_glb(a.src)
    pr = gltf['meshes'][0]['primitives'][0]
    accs, bvs = gltf['accessors'], gltf['bufferViews']
    pa = accs[pr['attributes']['POSITION']]; pbv = bvs[pa['bufferView']]
    base = pbv.get('byteOffset', 0) + pa.get('byteOffset', 0); step = pbv.get('byteStride', 12)
    n = pa['count']
    ia = accs[pr['indices']]; ibv = bvs[ia['bufferView']]
    ibase = ibv.get('byteOffset', 0) + ia.get('byteOffset', 0); icnt = ia['count']
    ict = ia.get('componentType', 5125)
    ifmt = '<I' if ict == 5125 else ('<H' if ict == 5123 else '<I'); isz = 4 if ict == 5125 else 2
    idx = [struct.unpack_from(ifmt, bc, ibase + k*isz)[0] for k in range(icnt)]

    # 顶点世界坐标
    wx = [struct.unpack_from('<f', bc, base + i*step + 0)[0] for i in range(n)]
    wy = [-struct.unpack_from('<f', bc, base + i*step + 8)[0] for i in range(n)]
    wz = [struct.unpack_from('<f', bc, base + i*step + 4)[0] for i in range(n)]

    # 可选：发束抬升 + 内收（只改内存中的世界坐标，稍后回写 localZ / localY / localX）
    if a.hair_lift > 0:
        for i in range(n):
            ax = abs(wx[i]); y = wy[i]
            if ax < a.hair_x or ax > a.hair_xmax or y >= a.hair_y:
                continue
            # 越靠下、越靠外，抬升越强；顶部平滑过渡
            t = min(1.0, (a.hair_y - y) / (a.hair_y - a.center + 1e-6))
            s = t * t * (3 - 2*t) * a.hair_lift
            wy[i] = y + s
            wx[i] = wx[i] * (1 - 0.28 * s / max(a.hair_lift, 1e-6))
            # 发尾略向后收，避免抬升后穿出脸侧
            wz[i] = wz[i] - 0.20 * s / max(a.hair_lift, 1e-6)

    def cut_at(x, z):
        c = a.center + a.side * x * x
        if z < a.back_z:
            w = 1.0
            if a.back_x > 0:
                t = abs(x) / a.back_x
                w = max(0.0, 1.0 - t*t)
            c += a.back * (a.back_z - z) * w
        return c

    kept = []
    for k in range(0, len(idx), 3):
        i0, i1, i2 = idx[k], idx[k+1], idx[k+2]
        cx = (wx[i0] + wx[i1] + wx[i2]) / 3
        cy = (wy[i0] + wy[i1] + wy[i2]) / 3
        cz = (wz[i0] + wz[i1] + wz[i2]) / 3
        if cy >= cut_at(cx, cz):
            kept.extend([i0, i1, i2])

    # 回写变形后的顶点位置（local x=wx, local y=wz, local z=-wy）
    if a.hair_lift > 0:
        for i in range(n):
            struct.pack_into('<f', bc, base + i*step + 0, wx[i])
            struct.pack_into('<f', bc, base + i*step + 4, wz[i])
            struct.pack_into('<f', bc, base + i*step + 8, -wy[i])

    new_idx = struct.pack('<' + 'I'*len(kept), *kept)
    off = len(bc); bc.extend(new_idx)
    pad = (4 - len(new_idx) % 4) % 4; bc.extend(b'\x00'*pad)
    bv = {'buffer': 0, 'byteOffset': off, 'byteLength': len(new_idx), 'target': 34963}
    gltf['bufferViews'].append(bv); bi = len(gltf['bufferViews']) - 1
    accs.append({'bufferView': bi, 'componentType': 5125, 'count': len(kept), 'type': 'SCALAR'})
    pr['indices'] = len(accs) - 1
    gltf['buffers'][0]['byteLength'] = len(bc)
    write_glb(a.dst, gltf, bc)
    print(f'[trim-v2] kept {len(kept)//3}/{icnt//3} tris -> {a.dst}  center={a.center} side={a.side} back={a.back} hairLift={a.hair_lift}')

if __name__ == '__main__':
    main()
